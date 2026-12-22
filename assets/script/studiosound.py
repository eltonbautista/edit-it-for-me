"""
studiosound.py - cleans up a clip's voices, on this machine: Studio Sound.

A 48 kHz speech model takes the noise out, a little of the original is left in so that rooms don't go dead, and
ffmpeg then cuts the rumble, evens the voice out and brings it back to the loudness it had. What comes out has exactly as many samples as what went in,
each at the same moment (the model gives its sound back without delay), so it can be cut like the clip's own.
Run as a program it is only the child process of clean().
"""
import argparse
import importlib.util
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Callable, List, Optional, Sequence

import numpy as np

import models
from render import replacing

CHILD = Path(__file__).resolve()
VERSION = 3              # raise when the way a clip is cleaned changes
RATE = 48000             # samples a second the model works at, and clip_sound writes
PIECE = RATE * 60        # samples the model is given at a time, so an hour of sound is never all in memory
OVERLAP = RATE           # samples two pieces share, faded from one into the other
TAIL = 1920              # silence after each piece: the model gives back whole 10 ms steps only
KEPT = 0.05              # share of the original left in
CANCELLED = 0.1          # the two sides mixed with less than this share of their own power have cancelled out
# gentle, and slow to act: a harder or quicker compressor turns vowels down but not "s", and the voice comes out sharper
FILTERS = "highpass=f=80,acompressor=threshold=-18dB:ratio=2:attack=40:release=300"
LIMITER = "alimiter=limit=0.95:level=false:latency=true"   # latency: its look-ahead must not move the sound
MIXED = "pan=stereo|c0=.5*c0+.5*c1|c1=.5*c0+.5*c1"   # the two sides as one, on both, as denoise() takes them


def cancelled_side(raw: Path) -> Optional[int]:
    """
    None, unless mixing the two sides of `raw` (s16le stereo) into one would all but silence it, as when one is the
    other turned upside down by a miswired lead: then the louder side, 0 or 1, to listen to by itself.
    """
    own, mixed = np.zeros(2), 0.0
    with raw.open("rb") as source:
        while True:
            chunk = np.fromfile(source, np.int16, PIECE * 2).reshape(-1, 2).astype(np.float32)
            if not len(chunk):
                break
            own += np.square(chunk, dtype=np.float64).sum(axis=0)
            mixed += np.square(chunk.mean(axis=1), dtype=np.float64).sum()
    return int(own.argmax()) if mixed < CANCELLED * own.mean() else None


def one_channel(sound: np.ndarray, side: Optional[int]) -> np.ndarray:
    """(samples, 2) as one channel: the two mixed, or the side cancelled_side() picked."""
    return sound.mean(axis=1, dtype=np.float32) if side is None else sound[:, side].astype(np.float32)


def denoise(raw: Path, output: Path, model: Callable[[np.ndarray], np.ndarray]) -> None:
    """
    Writes the sound of `raw` (s16le stereo) to `output` as mono f32le, cleaned by `model` and blended with the
    original.
    """
    total = raw.stat().st_size // 4
    side = cancelled_side(raw)
    fade = np.arange(OVERLAP, dtype=np.float32) / OVERLAP
    held = np.zeros(0, np.float32)   # the end of the piece before
    with raw.open("rb") as source, output.open("wb") as out:
        for at in range(0, total, PIECE - OVERLAP):
            source.seek(at * 4)
            original = one_channel(np.fromfile(source, np.int16, PIECE * 2).reshape(-1, 2), side) / 32768
            cleaned = model(np.pad(original, (0, TAIL)))[:len(original)]
            piece = (1 - KEPT) * cleaned + KEPT * original
            shared = len(held)
            piece[:shared] = held * (1 - fade[:shared]) + piece[:shared] * fade[:shared]
            last = at + PIECE >= total
            end = len(piece) if last else len(piece) - OVERLAP
            out.write(piece[:end].astype(np.float32).tobytes())
            held = piece[end:]
            if last:
                break


def _run(cmd: List[str]) -> str:
    """Runs a program and returns what it wrote to stderr."""
    result = subprocess.run(cmd, capture_output=True, text=True)   # kills the program if we are stopped
    if result.returncode:
        raise RuntimeError(result.stderr.strip()[-800:] or f"cleaning stopped with code {result.returncode}")
    return result.stderr


def _loudness(source: List[str], first: str = "anull") -> Optional[float]:
    """The integrated loudness of `source` (ffmpeg input options) in LUFS; None when there is too little to measure."""
    report = _run(["ffmpeg", "-hide_banner", "-nostats", *source, "-af", f"{first},ebur128=framelog=quiet", "-f", "null", "-"])
    found = float(re.findall(r"I:\s+(-?[\d.]+) LUFS", report)[-1])
    return found if found > -70 else None   # -70 is its answer for silence and for under 0.4 s


def _drop(before: Optional[float], after: Optional[float]) -> float:
    return 0.0 if before is None or after is None else before - after


def _level(raw: Path, blend: Path, levelled: Path, output: Path) -> None:
    """
    Runs `blend` (denoise's sound) through FILTERS and writes it to `output` as loud as `raw` was. The gain is what
    mixing the two sides into one and then the filters took away, so the noise that was removed is not made up for.
    """
    mono = ["-f", "f32le", "-ar", str(RATE), "-ac", "1", "-i"]
    sides = ["-f", "s16le", "-ar", str(RATE), "-ac", "2", "-i", str(raw)]
    _run(["ffmpeg", "-y", "-v", "error", *mono, str(blend), "-af", FILTERS, "-f", "f32le", str(levelled)])
    # nothing was mixed away when one side was taken by itself
    mixing = 0.0 if cancelled_side(raw) is not None else min(max(_drop(_loudness(sides), _loudness(sides, MIXED)), 0.0), 6.0)
    gain = mixing + _drop(_loudness([*mono, str(blend)]), _loudness([*mono, str(levelled)]))
    _run(["ffmpeg", "-y", "-v", "error", *mono, str(levelled),
          "-af", f"volume={gain:.2f}dB,{LIMITER},pan=stereo|c0=c0|c1=c0", "-f", "s16le", str(output)])


def clean(raw: Path, output: Path) -> None:
    """
    Writes `output`, the cleaned version of `raw`: both s16le stereo 48 kHz with the same number of samples, the two
    sides of `output` alike. Raises RuntimeError, saying why, when it can't be done, and then there is no `output`.
    The model runs in a child process: its libraries clash with OpenCV's and Whisper's.
    """
    with replacing(output) as part:
        if not raw.stat().st_size:
            part.write_bytes(b"")
            return
        if importlib.util.find_spec("sherpa_onnx") is None:
            raise RuntimeError("sherpa-onnx is not installed: pip install -r assets/script/requirements.txt")
        model = models.fetch("denoiser")
        with tempfile.TemporaryDirectory() as tmp:
            blend = Path(tmp) / "cleaned.f32"
            _run([sys.executable, str(CHILD), str(raw), str(blend), "--model", str(model)])
            _level(raw, blend, Path(tmp) / "levelled.f32", part)
        if part.stat().st_size != raw.stat().st_size:   # it would slide out of step with the picture
            raise RuntimeError("the cleaned sound came out a different length")


def main(argv: Optional[Sequence[str]] = None) -> None:
    """The child process of clean(): denoises one sound file."""
    p = argparse.ArgumentParser(description="Clean the noise off a sound file.")
    p.add_argument("raw", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("--model", required=True)
    args = p.parse_args(argv)
    import sherpa_onnx

    config = sherpa_onnx.OfflineSpeechDenoiserConfig(model=sherpa_onnx.OfflineSpeechDenoiserModelConfig(
        dpdfnet=sherpa_onnx.OfflineSpeechDenoiserDpdfNetModelConfig(model=args.model),
        num_threads=1))   # one is ten times faster than real time, and easy on a laptop
    if not config.validate():
        sys.exit("the Studio Sound model could not be loaded")
    denoiser = sherpa_onnx.OfflineSpeechDenoiser(config)
    denoise(args.raw, args.output, lambda sound: np.asarray(denoiser.run(sound, RATE).samples, np.float32))


if __name__ == "__main__":
    main()
