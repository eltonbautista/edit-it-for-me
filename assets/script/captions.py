#!/usr/bin/env python3
"""
captions.py - transcribe what is said with Whisper and burn it into the video as subtitles.

Whisper happily "hears" words in wind and engine noise, so every segment is checked before it is used: Whisper's
own confidence numbers, whether the text is mostly one writing system, and whether it has real letters at all.
What survives is grouped into short two-line captions, drawn as images (this ffmpeg has no text filters) and
overlaid on the picture. The sound is untouched.

Usage:
  python3 captions.py reel.mp4 -o reel_captioned.mp4 [--language en] [--model small]
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile
import unicodedata
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Dict, List, Optional, Sequence

from PIL import Image, ImageDraw, ImageFont

NO_SPEECH_MAX = 0.6      # Whisper's own "this is not speech" probability
LOGPROB_MIN = -1.0       # Whisper's average confidence in its words
COMPRESSION_MAX = 2.4    # text that repeats itself is the classic sign of a hallucination
REPEAT_MAX = 0.34        # three or more words with this few different ones is a loop, not speech
LANGUAGE_MIN = 0.5       # with no language given, Whisper must be at least this sure of the one it detects

MAX_CHARS = 22           # per caption line
MAX_LINES = 2
MAX_SECONDS = 2.8
MAX_GAP = 0.6            # silence that ends a caption

FONTS = [
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
    "/Library/Fonts/Arial Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
]
BATCH = 40               # captions overlaid per ffmpeg pass


@dataclass
class Word:
    start: float
    end: float
    text: str


@dataclass
class Caption:
    start: float
    end: float
    text: str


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


def usable(segment: dict) -> bool:
    """Whether a Whisper segment (a dict with text and its confidence numbers) is believable speech."""
    text = segment.get("text", "").strip()
    if not any(c.isalpha() for c in text):
        return False
    if segment.get("no_speech_prob", 0.0) > NO_SPEECH_MAX:
        return False
    if segment.get("avg_logprob", 0.0) < LOGPROB_MIN:
        return False
    if segment.get("compression_ratio", 0.0) > COMPRESSION_MAX:
        return False
    if repetitive(text) or any(_script(c) == "IPA" for c in text if c.isalpha()):
        return False
    # A sentence in one writing system is speech; a second one inside it ("eat a cold紙") is Whisper making things up.
    return script_mix(text) == 0.0


def words_of(segments: Sequence[dict]) -> List[Word]:
    """The words of the usable segments, in order. A segment without word timings becomes one word per segment."""
    out: List[Word] = []
    for seg in segments:
        if not usable(seg):
            continue
        timed = seg.get("words") or []
        if timed:
            out += [Word(w["start"], w["end"], w["word"].strip()) for w in timed if w["word"].strip()]
        else:
            out.append(Word(seg["start"], seg["end"], seg["text"].strip()))
    return out


# ---------------------------------------------------------------- caption text

def wrap(text: str, max_chars: int = MAX_CHARS) -> List[str]:
    """Breaks text into lines of about max_chars, balanced so two lines have similar lengths."""
    words = text.split()
    if len(text) <= max_chars or len(words) < 2:
        return [text]
    best, best_gap = [text], len(text)
    for i in range(1, len(words)):
        a, b = " ".join(words[:i]), " ".join(words[i:])
        gap = abs(len(a) - len(b))
        if max(len(a), len(b)) <= max_chars * 1.25 and gap < best_gap:
            best, best_gap = [a, b], gap
    return best


def group_words(words: Sequence[Word], max_chars: int = MAX_CHARS, max_lines: int = MAX_LINES,
                max_seconds: float = MAX_SECONDS, max_gap: float = MAX_GAP) -> List[Caption]:
    """Words into captions: a caption ends at a pause, at the end of a sentence, or when it is full."""
    captions: List[Caption] = []
    current: List[Word] = []

    def flush() -> None:
        if current:
            captions.append(Caption(current[0].start, current[-1].end, " ".join(w.text for w in current)))
            current.clear()

    for w in words:
        if current:
            joined = " ".join(x.text for x in current) + " " + w.text
            too_long = len(joined) > max_chars * max_lines
            too_slow = w.end - current[0].start > max_seconds
            paused = w.start - current[-1].end > max_gap
            sentence_over = current[-1].text.endswith((".", "?", "!")) and len(current) >= 2
            if too_long or too_slow or paused or sentence_over:
                flush()
        current.append(w)
    flush()
    return captions


# ---------------------------------------------------------------- Whisper

def whisper_segments(path: Path, model_name: str, language: Optional[str], prompt: Optional[str] = None) -> List[dict]:
    """Runs Whisper (faster-whisper, on this machine) in THIS process. make_transcriber() runs it in a child instead."""
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        sys.exit("captions need faster-whisper: pip install -r assets/script/requirements.txt")
    try:
        model = WhisperModel(model_name, compute_type="int8", local_files_only=True)
    except Exception:
        print(f"Downloading the Whisper '{model_name}' model (once; it is kept for next time)...", file=sys.stderr)
        model = WhisperModel(model_name, compute_type="int8")
    # hotwords, not initial_prompt: without conditioning on earlier text, initial_prompt only reaches the first 30 s
    segments, info = model.transcribe(str(path), language=language, word_timestamps=True, vad_filter=True,
                                      condition_on_previous_text=False, hotwords=prompt)
    if language is None and info.language_probability < LANGUAGE_MIN:
        return []   # Whisper could not even tell what language it is: there is no speech to caption
    return [{"start": s.start, "end": s.end, "text": s.text, "no_speech_prob": s.no_speech_prob,
             "avg_logprob": s.avg_logprob, "compression_ratio": s.compression_ratio,
             "words": [{"start": w.start, "end": w.end, "word": w.word} for w in (s.words or [])]}
            for s in segments]


def make_transcriber(model_name: str = "small", language: Optional[str] = None,
                     prompt: Optional[str] = None) -> Transcriber:
    """
    Whisper in a child process. OpenCV (used by reframe.py and junk.py) and Whisper's audio library each bundle
    the same macOS framework, and loading both in one process can crash it, so they never share one.
    """
    def transcribe(path: Path) -> List[dict]:
        cmd = [sys.executable, str(Path(__file__).resolve()), "--segments-json", str(path), "--model", model_name]
        if language:
            cmd += ["--language", language]
        if prompt:
            cmd += ["--prompt", prompt]
        env = dict(os.environ, PYTHONWARNINGS="ignore", CT2_VERBOSE="0")
        result = subprocess.run(cmd, capture_output=True, text=True, env=env)
        if result.returncode:
            raise RuntimeError(f"Whisper failed:\n{result.stderr.strip()[-800:]}")
        for line in result.stderr.splitlines():
            if line.startswith("Downloading"):
                print(line)
        return json.loads(result.stdout)

    return transcribe


# ---------------------------------------------------------------- drawing

def find_font(size: int) -> ImageFont.FreeTypeFont:
    for path in FONTS:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return ImageFont.load_default(size)


def render_png(text: str, path: Path, picture_width: int) -> Image.Image:
    """A transparent image holding the caption (white, thick dark outline), sized for a picture this wide."""
    size = max(24, round(picture_width * 0.062))
    font = find_font(size)
    stroke = max(3, size // 9)
    lines = wrap(text)
    probe = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    boxes = [probe.textbbox((0, 0), line, font=font, stroke_width=stroke) for line in lines]
    line_h = max(b[3] - b[1] for b in boxes) + size // 5
    width = max(b[2] - b[0] for b in boxes) + 2 * stroke + 8
    img = Image.new("RGBA", (width, line_h * len(lines) + 2 * stroke), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    for i, (line, box) in enumerate(zip(lines, boxes)):
        x = (width - (box[2] - box[0])) // 2 - box[0]
        draw.text((x, i * line_h + stroke - box[1] + stroke), line, font=font, fill="white",
                  stroke_width=stroke, stroke_fill=(0, 0, 0, 255))
    img.save(path)
    return img


def burn(video: Path, captions: Sequence[Caption], output: Path, picture: Sequence[int],
         lift: float = 0.2) -> None:
    """Writes `output`: `video` with the captions overlaid (in the lower part, `lift` of the height above the bottom)."""
    if not captions:
        if video != output:
            output.write_bytes(video.read_bytes())
        return
    pw, ph = picture
    with tempfile.TemporaryDirectory() as tmp:
        current = video
        for b, first in enumerate(range(0, len(captions), BATCH)):
            batch = captions[first:first + BATCH]
            pngs = []
            for i, cap in enumerate(batch):
                png = Path(tmp) / f"c{b}_{i:03d}.png"
                pngs.append((render_png(cap.text, png, pw), png))
            cmd = ["ffmpeg", "-y", "-v", "error", "-i", str(current)]
            for _, png in pngs:
                cmd += ["-i", str(png)]
            chain, last = [], "0:v"
            for i, ((img, _), cap) in enumerate(zip(pngs, batch), 1):
                y = int(ph * (1 - lift)) - img.height
                chain.append(f"[{last}][{i}:v]overlay=x=(W-w)/2:y={y}:enable='between(t,{cap.start:.3f},{cap.end:.3f})'[o{i}]")
                last = f"o{i}"
            final = output if first + BATCH >= len(captions) else Path(tmp) / f"pass{b}.mp4"
            cmd += ["-filter_complex", ";".join(chain), "-map", f"[{last}]", "-map", "0:a?", "-c:v", "libx264",
                    "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "copy", str(final)]
            result = subprocess.run(cmd, capture_output=True, text=True)
            if result.returncode:
                raise RuntimeError(f"burning captions failed:\n{result.stderr.strip()[-600:]}")
            current = final


def caption_video(video: Path, output: Path, picture: Sequence[int], transcribe: Transcriber) -> List[Caption]:
    """Transcribes `video`'s sound and burns the believable speech into a copy at `output`. Returns the captions."""
    captions = group_words(words_of(transcribe(video)))
    burn(video, captions, output, picture)
    return captions


def main(argv: Optional[Sequence[str]] = None) -> None:
    p = argparse.ArgumentParser(description="Burn Whisper captions into a video.")
    p.add_argument("video", type=Path)
    p.add_argument("-o", "--output", type=Path, help="default: VIDEO_captioned.mp4 next to it")
    p.add_argument("--language", help="e.g. en (default: Whisper decides, and no captions if it is unsure)")
    p.add_argument("--model", default="small", help="Whisper model size (default small)")
    p.add_argument("--segments-json", action="store_true", help=argparse.SUPPRESS)   # used by make_transcriber
    p.add_argument("--prompt", help=argparse.SUPPRESS)   # used by make_transcriber
    args = p.parse_args(argv)
    if args.segments_json:
        print(json.dumps(whisper_segments(args.video, args.model, args.language, args.prompt)))
        return
    if not args.video.exists():
        sys.exit(f"{args.video} not found")
    out = args.output or args.video.with_name(args.video.stem + "_captioned.mp4")
    size = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                           "-of", "csv=p=0", str(args.video)], check=True, capture_output=True, text=True).stdout.strip()
    pw, ph = (int(v) for v in size.split(","))
    from render import replacing   # here, so the Whisper child process loads no more than it needs

    with replacing(out) as part:
        captions = caption_video(args.video, part, (pw, ph), make_transcriber(args.model, args.language))
    print(f"{len(captions)} caption(s) -> {out}" if captions else f"No believable speech found: copied to {out} unchanged")


if __name__ == "__main__":
    main()
