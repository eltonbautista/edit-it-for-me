"""
transcribe.py - when each word is said, for every clip in the edit.

transcripts/<clip name>.json holds the words of one clip, timed from the clip's start, who says them
(speakers.py) and its loudness for the waveform. It is made once: after that it belongs to the app, which keeps the user's corrections in it, so it is only
made again when the clip's size changes, or when it has no words and another language has been chosen. A clip in a subfolder has its transcript in the same subfolder of
transcripts/, so two clips with the same file name stay apart.
"""
import json
import os
import tempfile
import wave
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np

import captions
import settings
import soundtrack
import speakers as voices
import studiosound
from render import CACHE, replacing

FOLDER = "transcripts"
VERSION = 1
MODEL = "small"
# Whisper tends to tidy "um" and "uh" away; a prompt that has them encourages it to keep them.
FILLERS = "Um, uh, so, like, you know, hmm. I, I was, uh, thinking, um, that..."

WINDOW = soundtrack.RATE // 100   # samples in the 10 ms one loudness value covers
PER_PEAK = 5                      # loudness windows in one waveform peak: 20 a second
CHUNK = WINDOW * 1000             # samples read at a time, so an hour of sound is never all in memory
QUIET_AT = 0.35                   # of the way from the clip's quiet level (p10) to its loud level (p90)
QUIET_RUN = 15                    # windows of quiet (0.15 s) before a word's end is trimmed
SHORTEST = 0.08                   # seconds a trimmed word keeps
LEAST = 50                        # milliseconds a word lasts at the very least, where there is room
LONG_QUIET = 100                  # windows of quiet (1 s) that part a word's sound from the word it was stuck to

Word = Dict[str, Any]


def whisper(language: Optional[str]) -> captions.Transcriber:
    """Whisper set up for transcripts. The filler prompt is English, so only English (or unknown) speech gets it."""
    return captions.make_transcriber(MODEL, language, FILLERS if language in (None, "en") else None)


def _runs(loud: np.ndarray) -> List[Tuple[int, int]]:
    """The stretches that are loud, as (first, past the last) window."""
    edges = np.flatnonzero(np.diff(np.concatenate([[0], loud.astype(np.int8), [0]])))
    return list(zip(edges[::2].tolist(), edges[1::2].tolist()))


def _displaced(words: List[Word], i: int, loud: np.ndarray) -> Tuple[float, float]:
    """
    Where word i's sound is, for the two ways Whisper has been seen to time a word away from it. Given no length: the
    sound that leads up to that moment, after the word before. Stuck on the end of the word before, with only that
    word's tail under its start and its own sound after a long quiet: the sound that runs into the next word.
    """
    start, end = words[i]["start"], words[i]["end"]
    before = words[i - 1]["end"] if i else 0.0
    first = round(start * 100)
    if end - start < 0.01:
        floor = round(before * 100)
        runs = _runs(loud[floor:first])
        if runs and first - floor - runs[-1][1] < QUIET_RUN:
            sound = (floor + runs[-1][0]) / 100
            if end - sound >= SHORTEST:
                return sound, end
    elif i and start - before < 0.01 and i + 1 < len(words) and first and loud[first - 1:first].all():
        after = words[i + 1]["start"]
        runs = _runs(loud[first:round(after * 100)])
        if len(runs) == 2:
            (begins, tail), (sound, stops) = runs
            if (begins == 0 and tail < QUIET_RUN and sound - tail >= LONG_QUIET
                    and round(after * 100) - first - stops < QUIET_RUN and stops - sound >= SHORTEST * 100):
                return (first + sound) / 100, after
    return start, end


def tighten(words: List[Word], loudness: np.ndarray) -> List[Word]:
    """
    Whisper stretches words over the silence next to them, so quiet is trimmed off both ends of each word, once a
    word timed away from its sound has been put back on it (_displaced).
    `loudness` is in dB, one value per 10 ms. A word with nothing loud in it is left alone: there is nothing to go by.
    """
    if not loudness.size:
        return words
    low, high = np.percentile(loudness, [10, 90])
    threshold = low + QUIET_AT * (high - low)
    heard = loudness >= threshold
    out = []
    for i, word in enumerate(words):
        start, end = _displaced(words, i, heard)
        first, last = round(start * 100), round(end * 100)
        loud = np.flatnonzero(heard[first:last])
        if loud.size:
            if loud[0] >= QUIET_RUN:
                start = round(min((first + loud[0]) / 100, end - SHORTEST), 3)
            if last - first - 1 - loud[-1] >= QUIET_RUN:
                end = round(max((first + loud[-1] + 1) / 100, start + SHORTEST), 3)
        out.append({**word, "start": float(start), "end": float(end)})
    return out


def spread(words: List[Word], seconds: float) -> List[Word]:
    """
    Whisper can give a word almost no length, or the same time as its neighbour, and then no cut can tell them
    apart. Each gets LEAST at least, and none overlaps another or ends after the clip does. Order stays the same.
    """
    end = round(seconds * 1000)
    least = max(1, min(LEAST, end // max(len(words), 1)))
    spans = [[round(word["start"] * 1000), round(word["end"] * 1000)] for word in words]
    after = 0
    for span in spans:          # forwards: each starts once the one before has ended, and lasts long enough
        span[0] = max(span[0], after)
        span[1] = after = max(span[1], span[0] + least)
    before = end
    for span in reversed(spans):   # backwards: what that pushed past the clip's end moves back in
        span[1] = min(span[1], before)
        span[0] = before = min(span[0], span[1] - least)
    return [{**word, "start": start / 1000, "end": stop / 1000} for word, (start, stop) in zip(words, spans)]


def clip_name(folder: Path, clip: Path) -> str:
    """The clip's path from the project folder, however cuts.txt wrote it ("./a.mp4" and "a.mp4" are one clip)."""
    name = os.path.relpath(clip, folder)
    if name.split(os.sep)[0] == "..":   # a full path that reaches the folder by another route
        name = str(clip.resolve().relative_to(folder.resolve()))
    return Path(name).as_posix()


def _path(folder: Path, name: str) -> Path:
    file = f"{FOLDER}/{name}.json"
    settings.own_folder(folder, Path(file).parent.as_posix())
    settings.own_file(folder, file)
    return settings.inside(folder, file, f"the transcript of {name}")


def _read(path: Path) -> Optional[dict]:
    """The transcript in `path`, or None when it is not one (edited by hand into something else, say)."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        whole = (data["version"] == VERSION and isinstance(data["size"], int)
                 and all(isinstance(w["text"], str) and settings.is_number(w["start"])
                         and settings.is_number(w["end"]) and w["start"] <= w["end"] for w in data["words"]))
    except (OSError, ValueError, KeyError, TypeError, RecursionError):
        return None
    return data if whole else None


def load(folder: Path, clip: str) -> Optional[dict]:
    """The transcript of `clip` (as cuts.txt names it); None if missing, unreadable or for another clip size."""
    src = settings.inside(folder, clip, "a transcript's clip")
    data = _read(_path(folder, clip_name(folder, src)))
    return data if data and src.is_file() and data["size"] == src.stat().st_size else None


def _listen_to(pcm: Path, wav: Path) -> Tuple[np.ndarray, List[int]]:
    """
    Writes the mono wav Whisper listens to, timed from the clip's start like the picture. Returns the loudness in dB
    per 10 ms and the waveform peaks, 0..100 with the clip's loudest at 100.
    """
    samples = soundtrack.samples(pcm)
    side = studiosound.cancelled_side(pcm)
    loudness: List[float] = []
    highest: List[float] = []
    with wave.open(str(wav), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(soundtrack.RATE)
        for at in range(0, len(samples), CHUNK):
            mono = studiosound.one_channel(samples[at:at + CHUNK], side)
            out.writeframes(mono.astype(np.int16).tobytes())
            whole = np.pad(mono, (0, -len(mono) % WINDOW)).reshape(-1, WINDOW)
            rms = np.sqrt(np.mean(np.square(whole / 32768), axis=1))
            loudness += (20 * np.log10(np.maximum(rms, 1 / 32768))).tolist()
            highest += np.abs(whole).max(axis=1).tolist()
    peaks = [max(highest[i:i + PER_PEAK]) for i in range(0, len(highest), PER_PEAK)]
    loudest = max(peaks, default=0) or 1
    return np.array(loudness), [round(100 * peak / loudest) for peak in peaks]


def _transcribe(folder: Path, clip: Path, name: str, language: Optional[str], transcriber: captions.Transcriber,
                say: Callable[[str], None], speakers: Optional[int]) -> dict:
    pcm = soundtrack.clip_sound(clip, folder / CACHE)
    words: List[Word] = []
    peaks: List[int] = []
    if pcm.stat().st_size:   # a clip with no sound has nothing to hear
        with tempfile.TemporaryDirectory() as tmp:
            wav = Path(tmp) / "clip.wav"
            loudness, peaks = _listen_to(pcm, wav)
            segments = transcriber(wav)
            # with no language chosen, the one Whisper heard: the app needs it to know which words are fillers
            language = language or next((s["language"] for s in segments if s.get("language")), None)
            heard = captions.words_of(segments)
            words = tighten([{"start": round(w.start, 3), "end": round(w.end, 3), "text": w.text, "speaker": None}
                             for w in heard], loudness)
            words = spread(words, loudness.size / 100)
            if words and speakers != 1:
                say(f"Finding who is speaking in {name}")
                try:
                    words = voices.label(wav, words, speakers)
                except RuntimeError as err:
                    reason = str(err).strip().splitlines()[-1]
                    say(f"Note: {name} has no speaker names: {reason}. To try again, delete {FOLDER}/{name}.json")
    return {"version": VERSION, "clip": name, "size": clip.stat().st_size, "language": language,
            "words": words, "peaks": peaks}


def ensure(folder: Path, clips: Sequence[Path], language: Optional[str], transcriber: captions.Transcriber,
           say: Callable[[str], None], made: Optional[Dict[str, int]] = None,
           speakers: Optional[int] = None) -> Dict[str, dict]:
    """
    The transcripts of `clips` by clip name, making the ones that are missing, were made from a clip of another
    size, or are empty and were made with another language than the one now chosen. A clip Whisper fails on is said and left out. Stops, rather than overwrite it, on a transcript it can't
    read: it may hold the user's corrections. `made` collects the files written here and when, so that --watch can tell
    them from the user's changes. `speakers` is how many people speak (None: work it out; 1: don't look), and only
    counts for a transcript made now: an existing one may hold the user's names.
    """
    out: Dict[str, dict] = {}
    missing: Dict[str, Tuple[Path, Path]] = {}
    for clip in clips:
        name = clip_name(folder, clip)
        path = _path(folder, name)
        data = _read(path) if path.exists() else None
        if path.exists() and data is None:
            raise SystemExit(f"{FOLDER}/{name}.json can't be read, so it has been left alone. Put it right, "
                             "or delete it to transcribe the clip again.")
        # no words and another language now chosen: Whisper may only have been unsure which one it was hearing
        retry = data and not data["words"] and language and data.get("language") != language
        if data and data["size"] == clip.stat().st_size and not retry:
            out[name] = data
        else:
            missing[name] = (clip, path)
    for n, (name, (clip, path)) in enumerate(missing.items(), 1):
        say(f"Transcribing {n} of {len(missing)}: {name}")
        try:
            data = _transcribe(folder, clip, name, language, transcriber, say, speakers)
        except RuntimeError as err:
            say(f"Note: no transcript for {name}: {str(err).strip().splitlines()[-1]}")
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        with replacing(path) as part:
            with part.open("w", encoding="utf-8") as written:
                json.dump(data, written, ensure_ascii=False)
            if made is not None:   # taken before the move, so a correction made just after is still seen
                made[path.relative_to(folder).as_posix()] = part.stat().st_mtime_ns
        out[name] = data
    return out
