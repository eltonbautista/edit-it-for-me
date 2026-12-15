"""
beats.py - find the beat of a song and snap cuts to it.

find_grid() reads the song's pulse as (period, phase): beats fall at phase + k * period.
snap_lengths() moves each cut's end to the nearest beat, in whole video frames, so the render does not drift
away from the music (a beat is rarely a whole number of frames long).
"""
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Sequence

import numpy as np

SAMPLE_RATE = 22050
HOP_S = 0.005        # resolution of the onset curve
MIN_PERIOD = 0.55    # 109 bpm: a cut shorter than this is too quick to be useful
MAX_PERIOD = 1.10    # 55 bpm
MIN_STRENGTH = 3.5   # beats must hit onsets at least this many times the average (noise alone reaches ~2.5; music 5+)


@dataclass
class Grid:
    period: float    # seconds between beats
    phase: float     # seconds from the start of the analysed audio to the first beat
    strength: float  # how much louder the onsets are on the beats than elsewhere (1 = no beat at all)

    @property
    def clear(self) -> bool:
        return self.strength >= MIN_STRENGTH


def decode(path: Path, start: float = 0.0, seconds: float = 45.0) -> np.ndarray:
    """Mono samples (float32, 22.05 kHz) of `seconds` of the song from `start`."""
    cmd = ["ffmpeg", "-v", "error", "-ss", f"{start:.3f}", "-t", f"{seconds:.3f}", "-i", str(path),
           "-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "f32le", "-"]
    raw = subprocess.run(cmd, check=True, capture_output=True).stdout
    return np.frombuffer(raw, dtype=np.float32)


def onset_curve(samples: np.ndarray, sample_rate: int = SAMPLE_RATE) -> np.ndarray:
    """How much louder each 5 ms slice is than the one 15 ms before it (only rises count)."""
    hop = int(sample_rate * HOP_S)
    n = len(samples) // hop
    if n < 20:
        return np.zeros(0)
    env = np.abs(samples[: n * hop]).reshape(n, hop).mean(axis=1)
    padded = np.concatenate([env[:1], env, env[-1:]])
    smooth = (padded[:-2] + padded[1:-1] + padded[2:]) / 3
    rise = np.zeros(n)
    rise[3:] = np.maximum(0.0, smooth[3:] - smooth[:-3])
    return rise


def _phase_scores(onset: np.ndarray, period: float, step: float):
    """Every phase tried for this period with the onset energy its beats capture: (phases, totals, beats counted)."""
    n = len(onset)
    phases = np.arange(0.0, period, step)
    ks = np.arange(0, int((n * HOP_S) / period) + 1)
    idx = np.rint((phases[:, None] + ks[None, :] * period) / HOP_S).astype(int)
    valid = idx < n
    hits = np.where(valid, onset[np.minimum(idx, n - 1)], 0.0)
    return phases, hits.sum(axis=1), np.maximum(valid.sum(axis=1), 1)


def _run_around(scores: np.ndarray, best: int, circular: bool) -> List[int]:
    """Indices of the unbroken run of scores within 3% of the best one, around `best` (not other, separate peaks)."""
    floor, n = 0.97 * scores[best], len(scores)
    run = [0]
    for sign in (1, -1):
        step = 1
        while step < n:
            j = best + sign * step
            if circular:
                j %= n
            elif not 0 <= j < n:
                break
            if scores[j] < floor:
                break
            run.append(sign * step)
            step += 1
    return sorted(run)


def _best_phase(onset: np.ndarray, period: float, step: float):
    """(phase, total energy, mean per beat) of the best phase. A plateau of equally good phases gives its middle."""
    phases, totals, counts = _phase_scores(onset, period, step)
    best = int(np.argmax(totals))
    offsets = _run_around(totals, best, circular=True)
    phase = float((phases[best] + step * (min(offsets) + max(offsets)) / 2) % period)
    return phase, float(totals[best]), float(totals[best] / counts[best])


def _middle_of_best(candidates):
    """The period in the middle of the unbroken run scoring within 3% of the best (ties must not favour either end)."""
    scores = np.array([score for score, _ in candidates])
    best = int(np.argmax(scores))
    run = _run_around(scores, best, circular=False)
    lo, hi = candidates[best + min(run)][1], candidates[best + max(run)][1]
    return float((lo + hi) / 2)


def find_grid(onset: np.ndarray) -> Optional[Grid]:
    """The beat grid of an onset curve, or None when the audio is too short or silent."""
    if len(onset) < 400 or onset.mean() <= 0:
        return None
    coarse = [(_best_phase(onset, p, HOP_S)[1], p) for p in np.arange(MIN_PERIOD, MAX_PERIOD, 0.002)]
    period = _middle_of_best(coarse)
    fine = [(_best_phase(onset, p, HOP_S)[1], p) for p in np.arange(period - 0.004, period + 0.0041, 0.0002)]
    period = _middle_of_best(fine)
    phase, _, mean_hit = _best_phase(onset, period, HOP_S / 2)
    return Grid(period=round(period, 4), phase=round(phase, 4), strength=round(mean_hit / float(onset.mean()), 2))


def analyze(path: Path, start: float = 0.0, seconds: float = 45.0) -> Optional[Grid]:
    """The beat grid of the song from `start` seconds in. `phase` counts from `start`."""
    return find_grid(onset_curve(decode(path, start, seconds)))


def snap_lengths(lengths: Sequence[float], period: float, fps: float,
                 max_lengths: Optional[Sequence[Optional[float]]] = None) -> List[float]:
    """
    Cut lengths moved so every cut ENDS on a beat (the reel starts on beat 0), each at least one beat long.
    A cut's end goes to the beat nearest to where it would have ended on the original timeline, so the whole
    reel stays about as long as asked. `max_lengths[i]` caps cut i (the footage it has left, None = no cap): a cut
    never runs past it, it falls back to an earlier beat. Boundaries are rounded to whole frames and the lengths
    are their differences, so rounding error never builds up from one cut to the next.
    """
    if period <= 0 or fps <= 0:
        raise ValueError("period and fps must be positive")
    out: List[float] = []
    prev_beats = 0
    prev_frames = 0
    elapsed = 0.0
    for i, length in enumerate(lengths):
        elapsed += length
        beats = max(prev_beats + 1, int(round(elapsed / period)))
        cap = max_lengths[i] if max_lengths is not None else None
        if cap is not None:
            while beats > prev_beats + 1 and (beats - prev_beats) * period > cap:
                beats -= 1
        frames = int(round(beats * period * fps))
        out.append((frames - prev_frames) / fps)
        prev_beats, prev_frames = beats, frames
    return out


def manual_lengths(lengths: Sequence[float], cut_times: Sequence[float], music_from: float, fps: float,
                   max_lengths: Optional[Sequence[Optional[float]]] = None, min_length: float = 0.3) -> List[float]:
    """
    Cut lengths for cuts the user placed by hand. `cut_times[i]` is the moment IN THE SONG (seconds) where cut i
    ends and the next one starts; the reel begins at `music_from`. Cuts beyond the list keep their written length.
    Boundaries are rounded to whole frames and lengths are their differences (no drift). Raises ValueError, in
    plain words, when the times cannot work: out of order, too close together, or longer than the footage.
    """
    if len(cut_times) > len(lengths):
        raise ValueError(f"{len(cut_times)} cut times but only {len(lengths)} cuts: each time is where one cut ends")
    out = list(lengths)
    prev_time = music_from
    prev_frames = 0
    for i, at in enumerate(cut_times):
        if at - prev_time < min_length:
            where = "the music's start" if i == 0 else f"cut time {i}"
            raise ValueError(f"Cut time {i + 1} ({at:g} s) is too close to {where} ({prev_time:g} s): cuts need at least {min_length:g} s")
        frames = int(round((at - music_from) * fps))
        length = (frames - prev_frames) / fps
        cap = max_lengths[i] if max_lengths is not None else None
        if cap is not None and length > cap + 1e-6:
            raise ValueError(f"Cut {i + 1} would run {length:.2f} s (song time {prev_time:g} to {at:g}) but its clip only has {cap:.2f} s left after its start")
        out[i] = length
        prev_time, prev_frames = at, frames
    return out
