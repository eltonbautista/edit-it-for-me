"""
soundtrack.py - the clips' own sound for a reel, exact to the sample.

Each clip is decoded once to raw samples and kept in the cache folder. The reel's sound is then those samples cut
to the same shots as the picture (render.py), so the two cannot drift, with a very short fade at every jump so
that a cut never clicks.
"""
import wave
from pathlib import Path
from typing import Mapping, Sequence

import numpy as np

import reel_maker
from render import Shot, cache_name, follows, replacing

RATE = 48000
VERSION = 1             # raise when the way a clip is decoded changes
FADE = RATE * 5 // 1000   # samples in 5 ms


def clip_sound(src: Path, cache: Path) -> Path:
    """The clip's sound as raw s16le stereo 48 kHz, timed from the clip's start; empty when the clip has none."""
    cache.mkdir(parents=True, exist_ok=True)
    pcm = cache / f"{cache_name('sound', src, VERSION)}.pcm"
    if pcm.exists():
        return pcm
    with replacing(pcm) as part:
        if reel_maker.probe(src).has_audio:
            # first_pts=0 pads sound that starts late with silence; async=1 fills gaps inside it
            reel_maker.run(["ffmpeg", "-y", "-v", "error", "-i", str(src), "-map", "0:a:0",
                            "-af", f"aresample={RATE}:async=1:first_pts=0", "-ac", "2", "-f", "s16le", str(part)])
        else:
            part.write_bytes(b"")
    return pcm


def samples(pcm: Path) -> np.ndarray:
    """A clip_sound file as (samples, 2), without reading it all in."""
    if not pcm.stat().st_size:   # an empty file cannot be mapped
        return np.zeros((0, 2), np.int16)
    return np.memmap(pcm, np.int16, mode="r").reshape(-1, 2)


def assemble(shots: Sequence[Shot], fps: int, sounds: Mapping[Path, Path], output: Path) -> None:
    """Writes the wav for `shots`. `sounds` maps each clip to its clip_sound file."""
    per_frame = RATE // fps
    clips = {src: samples(pcm) for src, pcm in sounds.items()}
    ramp = (np.arange(FADE) / FADE)[:, None]
    with replacing(output) as part, wave.open(str(part), "wb") as out:
        out.setnchannels(2)
        out.setsampwidth(2)
        out.setframerate(RATE)
        for i, shot in enumerate(shots):
            piece = np.zeros((shot.frames * per_frame, 2), np.int16)   # stays silent past the clip's end
            found = clips[shot.src][shot.start * per_frame:][:len(piece)]
            piece[:len(found)] = found
            if i and not follows(shots[i - 1], shot):
                piece[:FADE] = piece[:FADE] * ramp
            if i + 1 < len(shots) and not follows(shot, shots[i + 1]):
                piece[-FADE:] = piece[-FADE:] * ramp[::-1]
            out.writeframes(piece.tobytes())
