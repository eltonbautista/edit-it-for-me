"""
junk.py - find the parts of a clip nobody wants in a reel: very dark, blurry or shaky stretches.

measure() decodes the clip small (10 frames a second, 320 px wide, grey) and records per frame how bright it is,
how sharp it is (variance of the Laplacian) and how far the picture jumped sideways beyond the camera's smooth
motion (a pan is fine, a wobble is not). find_junk() turns those numbers into time ranges with a reason.
"""
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator, List, Optional, Tuple

import cv2
import numpy as np

FPS = 10
WIDTH = 320

DARK_BELOW = 30.0      # mean brightness out of 255
BLUR_LOCAL = 0.35      # a frame much softer than the footage around it (1.5 s either side) is blurry...
BLUR_CLIP = 0.12       # ...or much softer than the clip as a whole (catches a long out-of-focus stretch)...
BLUR_NEEDS = 40.0      # ...but only where there is enough detail for "usual sharpness" to mean something
BLUR_FLOOR = 6.0       # below this a frame is blurry whatever the rest of the clip looks like
SHAKE_PX = 2.5         # median wobble over a second, in pixels of the 320 px wide picture
TRACK_OK = 0.3         # phase-correlation confidence needed to believe a measured jump (moving subjects lower it)
MIN_RANGE = 0.5        # shorter stretches are not worth flagging
MERGE_GAP = 0.3        # flagged stretches closer than this are one


@dataclass
class Junk:
    start: float
    end: float
    reason: str  # "dark", "blurry" or "shaky"


@dataclass
class Series:
    fps: float
    brightness: np.ndarray
    sharpness: np.ndarray
    jitter: np.ndarray  # px of sideways/vertical jump beyond the smooth motion, one value per frame
    response: np.ndarray  # how confident each jump measurement is (0-1)


def frames(path: Path, size: Tuple[int, int], fps: int = FPS) -> Iterator[np.ndarray]:
    """Grey frames (height x width, uint8) of the clip at `fps`."""
    width, height = size
    cmd = ["ffmpeg", "-v", "error", "-i", str(path), "-an", "-vf", f"fps={fps},scale={width}:{height},format=gray",
           "-f", "rawvideo", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    assert proc.stdout is not None
    size_bytes = width * height
    try:
        while True:
            raw = proc.stdout.read(size_bytes)
            if len(raw) < size_bytes:
                break
            yield np.frombuffer(raw, dtype=np.uint8).reshape(height, width)
    finally:
        proc.stdout.close()
        proc.wait()


def scaled_size(display: Tuple[int, int]) -> Tuple[int, int]:
    """320 px wide, height in proportion (even)."""
    w, h = display
    return WIDTH, max(2, int(round(h * WIDTH / w / 2)) * 2)


def measure(path: Path, display: Tuple[int, int]) -> Series:
    """Per-frame brightness, sharpness and jitter of a clip whose picture is `display` (width, height) pixels."""
    size = scaled_size(display)
    window = cv2.createHanningWindow(size, cv2.CV_32F)
    bright: List[float] = []
    sharp: List[float] = []
    shifts: List[Tuple[float, float]] = []
    confidence: List[float] = []
    prev: Optional[np.ndarray] = None
    for frame in frames(path, size):
        bright.append(float(frame.mean()))
        sharp.append(float(cv2.Laplacian(frame, cv2.CV_64F).var()))
        cur = frame.astype(np.float32)
        if prev is not None:
            (dx, dy), response = cv2.phaseCorrelate(prev, cur, window)
            shifts.append((dx, dy))
            confidence.append(float(response))
        else:
            shifts.append((0.0, 0.0))
            confidence.append(0.0)
        prev = cur
    moves = np.array(shifts, dtype=np.float64).reshape(-1, 2)
    return Series(FPS, np.array(bright), np.array(sharp), _wobble(moves), np.array(confidence))


def _wobble(moves: np.ndarray) -> np.ndarray:
    """
    Each frame's jump minus the typical (median) jump around it, about a second wide: a smooth pan cancels out,
    wobble does not, and a single huge jump (a scene cut) cannot drag its neighbours' "typical" jump with it.
    """
    if len(moves) == 0:
        return np.zeros(0)
    smooth = np.stack([_rolling_median(moves[:, c], FPS) for c in range(2)], axis=1)
    return np.hypot(*(moves - smooth).T)


def _rolling_median(values: np.ndarray, width: int) -> np.ndarray:
    if len(values) == 0:
        return values
    pad = np.pad(values, (width // 2, width - 1 - width // 2), mode="edge")
    return np.array([np.median(pad[i:i + width]) for i in range(len(values))])


def _ranges(flags: np.ndarray, fps: float, reason: str) -> List[Junk]:
    out: List[Junk] = []
    i, n = 0, len(flags)
    while i < n:
        if flags[i]:
            j = i
            while j < n and flags[j]:
                j += 1
            out.append(Junk(round(i / fps, 2), round(j / fps, 2), reason))
            i = j
        else:
            i += 1
    return out


def _tidy(ranges: List[Junk]) -> List[Junk]:
    merged: List[Junk] = []
    for r in sorted(ranges, key=lambda r: r.start):
        if merged and merged[-1].reason == r.reason and r.start - merged[-1].end <= MERGE_GAP:
            merged[-1] = Junk(merged[-1].start, max(merged[-1].end, r.end), r.reason)
        else:
            merged.append(r)
    return [r for r in merged if r.end - r.start >= MIN_RANGE]


def find_junk(series: Series, dark_below: float = DARK_BELOW, shake_px: float = SHAKE_PX) -> List[Junk]:
    """Time ranges (seconds from the clip's start) that are very dark, blurry or shaky."""
    if len(series.brightness) == 0:
        return []
    fps = series.fps
    dark = series.brightness < dark_below

    usual = float(np.median(series.sharpness))
    nearby = _rolling_median(series.sharpness, int(3 * fps))
    blurry = series.sharpness < BLUR_FLOOR
    if usual > BLUR_NEEDS:
        blurry = blurry | (series.sharpness < BLUR_CLIP * usual)
    blurry = blurry | ((nearby > BLUR_NEEDS) & (series.sharpness < BLUR_LOCAL * nearby))
    blurry = blurry & ~dark  # a dark frame is flat because it is dark: report that, not blur

    wobble = np.where(series.response >= TRACK_OK, series.jitter, 0.0)  # an unsure measurement is no evidence
    shaky = (_rolling_median(wobble, int(fps)) > shake_px) & ~dark  # a nearly black picture has nothing to track
    return _tidy(_ranges(dark, fps, "dark") + _ranges(blurry, fps, "blurry") + _ranges(shaky, fps, "shaky"))


def overlaps(start: float, end: float, junk: List[Junk]) -> bool:
    return any(j.start < end and start < j.end for j in junk)
