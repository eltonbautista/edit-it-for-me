#!/usr/bin/env python3
"""
captions.py - what is said, as captions on the reel; and the Whisper that hears it.

Whisper happily "hears" words in wind and engine noise, so every segment is checked before it is used: Whisper's
own confidence numbers, whether the text is mostly one writing system, and whether it has real letters at all.
The transcripts keep what survives. reel_words() picks the words the reel plays, group_words() makes captions of them,
two lines or a few words at a time (FULL, SHORT), and caption_track() draws those as images (this ffmpeg has no text
filters) for render.py.

Run as a program it is only the child process of make_transcriber().
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import unicodedata
from collections import Counter
from dataclasses import dataclass, field
from functools import lru_cache, partial
from pathlib import Path
from typing import Callable, Dict, List, Mapping, Optional, Sequence, Tuple

from PIL import Image, ImageDraw, ImageFont, features

import english
import models
from settings import printable
from render import Format, Shot, Track, cached, round_half_up, replacing

NO_SPEECH_MAX = 0.6      # Whisper's own "this is not speech" probability, which is often wrong about real talk:
SURE_LOGPROB = -0.5      # it does not count when Whisper was at least this sure of the words it heard
SURE_WORDS = 8           # and heard at least this many of them
LOGPROB_MIN = -1.0       # Whisper's average confidence in its words
COMPRESSION_MAX = 2.4    # text that repeats itself is the classic sign of a hallucination
REPEAT_MAX = 0.34        # three or more words with this few different ones is a loop, not speech
LANGUAGE_MIN = 0.5       # with no language given, and Whisper less sure than this of the one it detects, only what it is
                         # sure of counts: the rest may be noise
ALIKE = 0.75             # of the words of what was heard are in it when it is heard again: it is no translation


@dataclass(frozen=True)
class Length:
    """How much one caption holds. src/core/captions.ts has the same numbers."""
    chars: int       # on a line
    lines: int
    words: int
    seconds: float
    gap: float       # silence that ends a caption
    hold: float      # it stays until the next one when that comes this soon after it
    clauses: bool    # it ends at a comma too, and at a full stop after a single word
    size: float      # of the letters: a share of the frame's short side


FULL = Length(chars=22, lines=2, words=44, seconds=2.8, gap=0.6, hold=0, clauses=False, size=0.062)
SHORT = Length(chars=18, lines=1, words=4, seconds=1.6, gap=0.35, hold=0.5, clauses=True, size=0.085)

SENTENCE_ENDS = tuple(".?!。？！")
CLAUSE_ENDS = tuple(",;:、，；：")
OPENING_CHARS = 60       # of the opening title, when it is made from what is said
OPENING_WORDS = 3        # fewer are a greeting
OPENING_PAUSE = 1.0      # seconds of silence that end the first thing said

FONTS = [
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
    "/Library/Fonts/Arial Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
]
WIDE_FONT = "/System/Library/Fonts/Supplemental/Arial Unicode.ttf"
# (file, which of its fonts), used where they have every letter of the text
NARROW_FONT = ("/System/Library/Fonts/Avenir Next Condensed.ttc", 8)   # the heaviest: for a few large words
TITLE_FONT = ("/System/Library/Fonts/Avenir Next.ttc", 0)              # bold
ARIAL_SCRIPTS = {"LATIN", "GREEK", "CYRILLIC", "HEBREW", "ARABIC"}   # other letters need WIDE_FONT
MAX_SHOWN = 80           # characters; only a very long "word" reaches this
LOOK = 1                 # raise when captions are drawn differently, so cached images are drawn again


@dataclass
class Word:
    start: float
    end: float
    text: str
    speaker: Optional[str] = None   # who says it, when the transcript names them


@dataclass
class Caption:
    start: float
    end: float
    text: str
    words: Tuple[str, ...] = field(default=(), compare=False)   # what text was joined from: where it may wrap


Transcriber = Callable[[Path], List[dict]]


# ---------------------------------------------------------------- is this really speech?

# Japanese and Chinese text mix these freely; they count as one writing system.
_FAMILY = {"CJK": "CJK", "HIRAGANA": "CJK", "KATAKANA": "CJK", "BOPOMOFO": "CJK"}


def _script(ch: str) -> str:
    try:
        name = unicodedata.name(ch)
    except ValueError:
        return "UNKNOWN"
    if name.startswith("LATIN LETTER "):   # IPA symbols such as ʕ: not part of any language's spelling
        return "IPA"
    first = name.split()[0]
    return _FAMILY.get(first, first)


def script_mix(text: str) -> float:
    """Share of the letters that are NOT in the text's main writing system (0 = all one script)."""
    letters = [_script(c) for c in text if c.isalpha()]
    if not letters:
        return 1.0
    return 1.0 - Counter(letters).most_common(1)[0][1] / len(letters)


def repetitive(text: str) -> bool:
    words = text.lower().split()
    return len(words) >= 3 and len(set(words)) / len(words) <= REPEAT_MAX


def _sure(segment: dict, heard: int) -> bool:
    """Whether Whisper was sure of the words of a segment, and heard enough of them in that half minute."""
    return heard >= SURE_WORDS and segment.get("avg_logprob", 0.0) >= SURE_LOGPROB


def usable(segment: dict, heard: int = 0) -> bool:
    """
    Whether a Whisper segment (a dict with text and its confidence numbers) is believable speech. heard is how many
    words Whisper heard in the half minute it is from.
    """
    text = segment.get("text", "").strip()
    if not any(c.isalpha() for c in text):
        return False
    if segment.get("no_speech_prob", 0.0) > NO_SPEECH_MAX and not _sure(segment, heard):
        return False
    if segment.get("avg_logprob", 0.0) < LOGPROB_MIN:
        return False
    if segment.get("compression_ratio", 0.0) > COMPRESSION_MAX:
        return False
    if repetitive(text) or any(_script(c) == "IPA" for c in text if c.isalpha()):
        return False
    # A sentence in one writing system is speech; a second one inside it ("eat a cold紙") is Whisper making things up.
    return script_mix(text) == 0.0


# written without spaces between words, so there Whisper gives no word a leading one
UNSPACED_SCRIPTS = {"CJK", "THAI", "LAO", "MYANMAR", "KHMER", "TIBETAN"}


def _whole_words(segment: dict) -> List[Word]:
    """
    A segment's timed words. Whisper starts each with a space, and gives the rest of "o'clock" or "well-known" as a
    word without one, which is joined to the word before.
    """
    spaced = not any(_script(c) in UNSPACED_SCRIPTS for c in segment["text"] if c.isalpha())
    out: List[Word] = []
    for w in segment["words"]:
        text = w["word"].strip()
        if not text:
            continue
        if spaced and out and not w["word"][0].isspace():
            out[-1] = Word(out[-1].start, w["end"], out[-1].text + text)
        else:
            out.append(Word(w["start"], w["end"], text))
    return out


def _half_minute(segment: dict) -> Tuple:
    """Whisper judges about half a minute at a time: the segments from one have the same numbers."""
    return tuple(segment.get(key) for key in ("no_speech_prob", "avg_logprob", "compression_ratio"))


def _heard_in_each(segments: Sequence[dict]) -> Counter:
    """How many words there are in each half minute."""
    heard: Counter = Counter()
    for seg in segments:
        heard[_half_minute(seg)] += len(seg.get("words") or seg.get("text", "").split())
    return heard


def words_of(segments: Sequence[dict]) -> List[Word]:
    """The words of the usable segments, in order. A segment without word timings becomes one word per segment."""
    heard = _heard_in_each(segments)
    out: List[Word] = []
    for seg in segments:
        if not usable(seg, heard[_half_minute(seg)]):
            continue
        if seg.get("words"):
            out += _whole_words(seg)
        else:
            out.append(Word(seg["start"], seg["end"], seg["text"].strip()))
    return out


# ---------------------------------------------------------------- caption text

# the scripts written without spaces between words; the same ranges as joinWords in src/core/captions.ts
_UNSPACED = re.compile("[\u0e00-\u109f\u1780-\u17ff\u3000-\u30ff\u31f0-\u31ff\u3400-\u4dbf\u4e00-\u9fff"
                       "\uf900-\ufaff\uff00-\uff9f\U00020000-\U0003ffff]")


def separator(left: str, right: str) -> str:
    """What goes between two words: nothing where both sides of the join are written without spaces."""
    return "" if _UNSPACED.match(left[-1:]) and _UNSPACED.match(right[:1]) else " "


def join_words(words: Sequence[str]) -> str:
    out = ""
    for word in words:
        out += (separator(out, word) if out else "") + word
    return out


def wrap_words(words: Sequence[str], max_chars: int = FULL.chars,
               between: Callable[[str, str], str] = separator) -> List[List[str]]:
    """Breaks words into lines of about max_chars, balanced so two lines have similar lengths."""
    words = list(words)
    gaps = [len(between(a, b)) for a, b in zip(words, words[1:])]
    total = sum(map(len, words)) + sum(gaps)
    if total <= max_chars or len(words) < 2:
        return [words]
    split, best_gap = None, total
    first = len(words[0])   # the length of the first line; counted, not joined, so an enormous text is still quick
    for i in range(1, len(words)):
        second = total - first - gaps[i - 1]
        gap = abs(first - second)
        if max(first, second) <= max_chars * 1.25 and gap < best_gap:
            split, best_gap = i, gap
        first += gaps[i - 1] + len(words[i])
    return [words] if split is None else [words[:split], words[split:]]


def wrap(text: str, max_chars: int = FULL.chars) -> List[str]:
    """wrap_words for text as it was typed (a title): it breaks at its spaces, which stay."""
    if len(text) <= max_chars or len(text.split()) < 2:
        return [text]
    return [" ".join(line) for line in wrap_words(text.split(), max_chars, lambda a, b: " ")]


def group_words(words: Sequence[Word], length: Length = FULL) -> List[Caption]:
    """Words into captions: a caption ends at a pause, at the end of a sentence, at another speaker, or when full."""
    captions: List[Caption] = []
    current: List[Word] = []

    def flush() -> None:
        if current:
            said = tuple(w.text for w in current)
            captions.append(Caption(current[0].start, current[-1].end, join_words(said), said))
            current.clear()

    for w in words:
        if current:
            joined = join_words([x.text for x in current] + [w.text])
            too_long = len(joined) > length.chars * length.lines or len(current) == length.words
            too_slow = w.end - current[0].start > length.seconds
            paused = w.start - current[-1].end > length.gap
            sentence_over = current[-1].text.endswith((".", "?", "!")) and len(current) >= 2
            if length.clauses:
                sentence_over = (current[-1].text.endswith(SENTENCE_ENDS)
                                 or current[-1].text.endswith(CLAUSE_ENDS) and len(current) >= 2)
            another = current[-1].speaker and w.speaker and w.speaker != current[-1].speaker
            if too_long or too_slow or paused or sentence_over or another:
                flush()
        current.append(w)
    flush()
    for caption, following in zip(captions, captions[1:]):
        if 0 < following.start - caption.end <= length.hold:
            caption.end = following.start
    return captions


def without_stop(text: str) -> str:
    """
    Without the full stop or comma it ends with, as a caption of a few words and the opening title are shown. A question
    keeps its mark, and "U.S." its stops.
    """
    if re.search(r"(?:^|\s)(?:[^\W\d_]\.){2,}$", text):
        return text
    return text.rstrip(".…" + "。" + "".join(CLAUSE_ENDS)) or text


def opening(words: Sequence[Word]) -> str:
    """
    The first thing said, for the opening title: the first sentence that is more than a greeting, up to its last comma
    or word that fits when it is long. openingText in src/core/captions.ts gives the same.
    """
    first: List[str] = []   # the first sentence of all, for when none is longer
    said: List[str] = []
    before: Optional[Word] = None
    for w in words:
        if before and (before.text.endswith(SENTENCE_ENDS) or w.start - before.end > OPENING_PAUSE
                       or before.speaker and w.speaker and w.speaker != before.speaker):
            if len(said) >= OPENING_WORDS:
                break
            first, said = first or said, []
        said.append(w.text)
        before = w
    if len(said) < OPENING_WORDS:
        said = first or said
    fit = 0
    for n in range(1, len(said) + 1):
        if len(join_words(said[:n])) > OPENING_CHARS:
            break
        fit = n
    if fit == len(said):
        return without_stop(join_words(said))
    for n in range(fit, OPENING_WORDS - 1, -1):
        if said[n - 1].endswith(CLAUSE_ENDS):
            return without_stop(join_words(said[:n]))
    return join_words(said[:max(1, fit)])[:OPENING_CHARS] + "…"


# ---------------------------------------------------------------- Whisper

def whisper_segments(path: Path, model_name: str, language: Optional[str], prompt: Optional[str] = None) -> List[dict]:
    """Runs Whisper (faster-whisper, on this machine) in THIS process. make_transcriber() runs it in a child instead."""
    try:
        model = models.whisper(model_name)
    except ImportError:
        sys.exit("captions need faster-whisper: pip install -r assets/script/requirements.txt")

    def hear(language: Optional[str]) -> List[dict]:
        # hotwords, not initial_prompt: without conditioning on earlier text, initial_prompt only reaches the first 30 s
        segments, info = model.transcribe(str(path), language=language, word_timestamps=True, vad_filter=True,
                                          condition_on_previous_text=False, hotwords=prompt)
        heard = [{"start": s.start, "end": s.end, "text": s.text, "language": info.language,
                  "no_speech_prob": s.no_speech_prob, "avg_logprob": s.avg_logprob,
                  "compression_ratio": s.compression_ratio,
                  "words": [{"start": w.start, "end": w.end, "word": w.word} for w in (s.words or [])]}
                 for s in segments]
        if language is None and info.language_probability < LANGUAGE_MIN:   # noise, or someone with an accent
            count = _heard_in_each(heard)
            heard = [seg for seg in heard if _sure(seg, count[_half_minute(seg)])]
        return heard

    heard = hear(language)
    if language is None and heard and heard[0]["language"] != "en":
        said = [word.text for word in words_of(heard)]
        if english.spoken(said):   # it goes by the sound, and takes English with an accent for something else
            again = hear("en")
            if _alike(said, [word.text for word in words_of(again)]):
                return again
    return heard


def _alike(said: Sequence[str], again: Sequence[str]) -> bool:
    """
    Whether the same was heard again, but for a few words. Asked for English, Whisper translates what is in another
    language, and is just as sure of it.
    """
    one, other = Counter(map(english.plain, said)), Counter(map(english.plain, again))
    return sum((one & other).values()) >= ALIKE * sum(one.values())


NO_MODEL = 3   # the child's exit status when there is no model to hear with
_no_model: Dict[str, str] = {}   # why, for each model this run could not get: it is asked for once


def make_transcriber(model_name: str = "small", language: Optional[str] = None,
                     prompt: Optional[str] = None) -> Transcriber:
    """
    Whisper in a child process. OpenCV (used by reframe.py and junk.py) and Whisper's audio library each bundle
    the same macOS framework, and loading both in one process can crash it, so they never share one.
    """
    def transcribe(path: Path) -> List[dict]:
        if model_name in _no_model:
            raise RuntimeError(_no_model[model_name])
        cmd = [sys.executable, str(Path(__file__).resolve()), str(path), "--model", model_name]
        if language:
            cmd += ["--language", language]
        if prompt:
            cmd += ["--prompt", prompt]
        env = dict(os.environ, PYTHONWARNINGS="ignore", CT2_VERBOSE="0")
        errors = []
        with tempfile.TemporaryFile("w+") as out:
            with subprocess.Popen(cmd, stdout=out, stderr=subprocess.PIPE, text=True, env=env) as child:
                try:
                    for line in child.stderr:
                        if line.startswith("Downloading"):
                            print(line, end="", flush=True)   # as it starts, not when it is over
                        errors.append(line)
                except BaseException:   # Ctrl+C: the child goes too
                    child.kill()
                    raise
            said = "".join(errors).strip()
            if child.returncode == NO_MODEL:
                _no_model[model_name] = f"{said.splitlines()[-1]}. {models.AGAIN}"
                raise RuntimeError(_no_model[model_name])
            if child.returncode:
                raise RuntimeError(f"Whisper failed:\n{said[-800:]}")
            out.seek(0)
            return json.loads(out.read())

    return transcribe


# ---------------------------------------------------------------- the words of the reel

def reel_words(shots: Sequence[Shot], transcripts: Mapping[str, dict], fps: int) -> List[Word]:
    """
    The words the reel says, in its order and timed from its start. `transcripts` is keyed by str(shot.src). A word
    counts in the shot that holds its middle, so one that was cut out is not captioned.
    """
    words: List[Word] = []
    offset = 0
    for shot in shots:
        start, end, at = shot.start / fps, (shot.start + shot.frames) / fps, offset / fps
        heard = []
        for word in transcripts.get(str(shot.src), {}).get("words", []):
            if not start <= (word["start"] + word["end"]) / 2 < end:
                continue
            text = printable(word["text"])
            if text:
                who = word.get("speaker")
                heard.append(Word(at + max(word["start"], start) - start, at + min(word["end"], end) - start, text,
                                  who if isinstance(who, str) else None))
        words += sorted(heard, key=lambda w: w.start)
        offset += shot.frames
    return words


# ---------------------------------------------------------------- drawing

@lru_cache(maxsize=None)
def _probe(path: str, index: int) -> Optional[Tuple[ImageFont.FreeTypeFont, bytes]]:
    """A font, small, and what it draws for a letter it does not have; None when it is not on this machine."""
    try:
        font = ImageFont.truetype(path, 20, index=index)
    except OSError:
        return None
    return font, bytes(font.getmask("\U0010ffff"))


def has_letters(text: str, face: Tuple[str, int]) -> bool:
    """Whether a font is on this machine and has everything in the text."""
    probe = _probe(*face)
    return bool(probe) and all(c.isspace() or bytes(probe[0].getmask(c)) != probe[1] for c in set(text))


def find_face(text: str, face: Tuple[str, int]) -> Callable[[int], ImageFont.FreeTypeFont]:
    """
    What gives the font for a text at any size: `face` when it is here and has every letter (one it lacks would be an
    empty box), else the first of the usual ones that has, else the usual bold.
    """
    for path, index in [face, *((path, 0) for path in [*FONTS, WIDE_FONT])]:
        if has_letters(text, (path, index)):
            return lambda size: ImageFont.truetype(path, size, index=index)
    return lambda size: find_font(size, needs_wide(text))


def find_font(size: int, wide: bool = False) -> ImageFont.FreeTypeFont:
    """A bold font; `wide` puts one with Chinese, Japanese, Indian and other letters first."""
    for path in ([WIDE_FONT] if wide else []) + FONTS:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return ImageFont.load_default(size)


def needs_wide(text: str) -> bool:
    """Whether the text has letters that the usual bold fonts lack."""
    return any(c.isalpha() and _script(c) not in ARIAL_SCRIPTS for c in text)


def _shown(group: Sequence[Word]) -> List[Tuple[str, int]]:
    """The pieces of text to draw, each with the word it belongs to. Text no caption should hold is cut short."""
    pieces: List[Tuple[str, int]] = []
    room = MAX_SHOWN
    for index, word in enumerate(group):
        for piece in word.text.split():
            if len(piece) >= room:
                return pieces + [(piece[:max(0, room - 1)] + "…", index)]
            pieces.append((piece, index))
            room -= len(piece) + 1
    return pieces


def _draw(pieces: Sequence[Tuple[str, int]], lit: Optional[int], style: str, color: str, position: str,
          short_side: int, width: int, height: int, length: Length = FULL) -> Image.Image:
    """
    A transparent image of one caption: at most as many lines as `length` has, shrunk until they fit. `lit` is the word
    drawn in `color`; `position` says which edge of the image the text sits against.
    """
    said = [piece for piece, _ in pieces]
    text = join_words(said)
    lines = []
    rest = list(pieces)
    for line in wrap_words(said) if length.lines > 1 else [said]:
        lines.append(rest[:len(line)])
        del rest[:len(line)]
    joined = [join_words([piece for piece, _ in line]) for line in lines]
    face = partial(find_font, wide=needs_wide(text)) if length is FULL else find_face(text, NARROW_FONT)

    size = max(24, round(short_side * length.size))
    pad = height // 10   # room for the outline or the box round the text, above and below it
    beside, boxed = (pad, pad) if length is FULL else (short_side // 40, short_side // 50)   # and at its sides
    font = face(size)
    widest = max(font.getlength(line) for line in joined)
    while widest > width - 2 * beside and size > 1:
        size = max(1, min(size - 1, int(size * (width - 2 * beside) / widest)))
        font = face(size)
        widest = max(font.getlength(line) for line in joined)

    line_h = round(size * 1.25)
    block = line_h * len(lines)
    top = {"top": pad, "middle": (height - block) // 2, "bottom": height - pad - block}[position]
    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    look = {"font": font}
    if style == "box":
        side, above = min(size // 3, boxed), size // 8
        draw.rounded_rectangle([(width - widest) / 2 - side, top - above,
                                (width + widest) / 2 + side, top + block + above], radius=size // 4, fill=(0, 0, 0, 170))
    else:
        look.update(stroke_width=max(3, size // 9), stroke_fill=(0, 0, 0, 255))

    for row, (line, words) in enumerate(zip(joined, lines)):
        x, y = (width - font.getlength(line)) / 2, top + row * line_h
        if style != "highlight":
            draw.text((x, y), line, fill="white", **look)
            continue
        # word by word, so one can have its own colour; where Pillow shapes right-to-left text, so does the order
        first_strong = next((d for d in map(unicodedata.bidirectional, line) if d in ("L", "R", "AL")), "L")
        order = list(reversed(words) if first_strong != "L" and features.check("raqm") else words)
        for (piece, index), following in zip(order, order[1:] + [("", 0)]):
            draw.text((x, y), piece, fill=color if index == lit else "white", **look)
            x += font.getlength(piece + separator(piece, following[0]))
    return img


def edges(fmt: Format) -> Tuple[float, float]:
    """How far from the top and the bottom text keeps, as shares of the height: phone apps cover the edges."""
    return (0.12, 0.2) if fmt.height > fmt.width else (0.08, 0.08)


def band(fmt: Format, position: str, length: Length = FULL) -> Tuple[int, int, int, int]:
    """(width, height, x, y) of the strip of the frame that captions are drawn in."""
    margin = round(fmt.width * 0.05 / 2) * 2
    short_side = min(fmt.width, fmt.height)
    # the most lines a caption has and their padding, whatever this one says
    height = round(max(24, short_side * length.size) * (0.8 * length.lines)) * 2
    edge_top, edge_bottom = edges(fmt)
    y = {"top": fmt.height * edge_top, "middle": (fmt.height - height) / 2,
         "bottom": fmt.height * (1 - edge_bottom) - height}[position]
    return fmt.width - 2 * margin, height, margin, round(y / 2) * 2


def caption_track(captions: Sequence[Caption], words: Sequence[Word], style: str, position: str, color: str,
                  fmt: Format, folder: Path, length: Length = FULL) -> Optional[Track]:
    """
    The captions as images in `folder`, placed on the reel's frames. `words` are those the captions were grouped
    from, by `length`; "highlight" gets an image for each, lit until the next one is said. An image is named by what it
    shows, so the same caption is the same file from one render to the next.
    """
    if not captions:
        return None
    folder.mkdir(parents=True, exist_ok=True)
    short_side = min(fmt.width, fmt.height)
    width, height, x, y = band(fmt, position, length)

    remaining = iter(words)
    timed: List[Tuple[float, float, List[Tuple[str, int]], Optional[int]]] = []
    for caption in captions:
        group = [next(remaining)]
        while join_words([w.text for w in group]) != caption.text:
            group.append(next(remaining))
        pieces = _shown(group)
        if length is SHORT and pieces:
            pieces[-1] = (without_stop(pieces[-1][0]), pieces[-1][1])
        if style != "highlight":
            timed.append((caption.start, caption.end, pieces, None))
            continue
        starts = [caption.start] + [w.start for w in group[1:]]
        timed += [(start, end, pieces, i) for i, (start, end) in enumerate(zip(starts, starts[1:] + [caption.end]))]

    firsts = [round_half_up(start * fmt.fps) for start, *_ in timed]
    items: List[Tuple[int, int, Path]] = []
    for (start, end, pieces, lit), first, following in zip(timed, firsts, firsts[1:] + [None]):
        stop = max(first + 1, round_half_up(end * fmt.fps))
        if following is not None:
            stop = min(stop, following)   # one caption at a time
        if stop <= first:
            continue
        made_of = (LOOK, pieces, lit, style, color if style == "highlight" else None, position, short_side, width, height)
        if length is not FULL:
            made_of += (length,)
        png = folder / f"caption-{hashlib.sha1(repr(made_of).encode('utf-8')).hexdigest()}.png"
        if not cached(png):
            with replacing(png) as part:
                _draw(pieces, lit, style, color, position, short_side, width, height, length).save(part)
        items.append((first, stop - first, png))
    return Track(x, y, tuple(items))


def main(argv: Optional[Sequence[str]] = None) -> None:
    """The child process of make_transcriber(): prints what Whisper hears in one file, as JSON."""
    p = argparse.ArgumentParser(description="Print Whisper's segments for a sound or video file as JSON.")
    p.add_argument("audio", type=Path)
    p.add_argument("--language")
    p.add_argument("--model", default="small")
    p.add_argument("--prompt")
    args = p.parse_args(argv)
    try:
        heard = whisper_segments(args.audio, args.model, args.language, args.prompt)
    except models.NoModel as err:
        print(err, file=sys.stderr)
        sys.exit(NO_MODEL)
    print(json.dumps(heard))


if __name__ == "__main__":
    main()
