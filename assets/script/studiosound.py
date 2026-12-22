"""
studiosound.py - cleans up a clip's voices, on this machine: Studio Sound.

A 48 kHz speech model takes the noise out, a little of the original is left in so that rooms don't go dead, and
ffmpeg then cuts the rumble and evens the voice out. What comes out has exactly as many samples as what went in,
each at the same moment (the model gives its sound back without delay), so it can be cut like the clip's own.
Run as a program it is only the child process of clean().
"""
import argparse
import importlib.util
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Callable, List, Optional, Sequence

import numpy as np

import models
from render import replacing

CHILD = Path(__file__).resolve()
VERSION = 1              # raise when the way a clip is cleaned changes
RATE = 48000             # samples a second the model works at, and clip_sound writes
PIECE = RATE * 60        # samples the model is given at a time, so an hour of sound is never all in memory
OVERLAP = RATE           # samples two pieces share, faded from one into the other
TAIL = 1920              # silence after each piece: the model gives back whole 10 ms steps only
KEPT = 0.05              # share of the original left in
FILTERS = "highpass=f=80,deesser,acompressor=threshold=-21dB:ratio=3:attack=5:release=120"


def denoise(raw: Path, output: Path, model: Callable[[np.ndarray], np.ndarray]) -> None:
    """
    Writes the sound of `raw` (s16le stereo) to `output` as mono f32le, cleaned by `model` and blended with the
    original.
    """
    total = raw.stat().st_size // 4
    fade = np.arange(OVERLAP, dtype=np.float32) / OVERLAP
    held = np.zeros(0, np.float32)   # the end of the piece before
    with raw.open("rb") as source, output.open("wb") as out:
        for at in range(0, total, PIECE - OVERLAP):
            source.seek(at * 4)
            original = np.fromfile(source, np.int16, PIECE * 2).reshape(-1, 2).mean(axis=1, dtype=np.float32) / 32768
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


def _run(cmd: List[str]) -> None:
    result = subprocess.run(cmd, capture_output=True, text=True)   # kills the program if we are stopped
    if result.returncode:
        raise RuntimeError(result.stderr.strip()[-800:] or f"cleaning stopped with code {result.returncode}")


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
            mono = Path(tmp) / "cleaned.f32"
            _run([sys.executable, str(CHILD), str(raw), str(mono), "--model", str(model)])
            _run(["ffmpeg", "-y", "-v", "error", "-f", "f32le", "-ar", str(RATE), "-ac", "1", "-i", str(mono),
                  "-af", f"{FILTERS},pan=stereo|c0=c0|c1=c0", "-f", "s16le", str(part)])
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
