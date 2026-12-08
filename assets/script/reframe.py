"""
reframe.py - keep the person in frame when a landscape clip is cropped to vertical.

reel_maker.py crops to the middle of the picture. For a clip that is wider than 9:16 this module finds the
faces over the cut (OpenCV, 2 samples a second), smooths where the crop should be, and writes a copy of that
cut already cropped to 9:16 around them. reel_maker.py then renders the copy, where its own crop changes nothing.
A cut with no face in it is left alone (the middle crop stays).
"""
import subprocess
from pathlib import Path
from typing import Callable, List, Optional, Sequence, Tuple

import cv2
import numpy as np

ASPECT = 9 / 16
SAMPLE_FPS = 2
STEP = 1.0                # seconds between the crop positions the path is made of
DETECT_WIDTH = 640        # frames are looked at this wide
MAX_PAN = 0.35            # the crop never moves faster than this fraction of its own width per second
MIN_FACE = 0.04           # a face must be at least this fraction of the picture's height

Sample = Tuple[float, Optional[float]]   # (seconds into the cut, face centre x as a fraction of the picture width, or None)
Detector = Callable[[np.ndarray], Optional[float]]


def needs_reframe(width: int, height: int) -> bool:
    """Wider than 9:16 by enough that cropping throws away a real part of the picture."""
    return width / height > ASPECT * 1.15


def crop_width(width: int, height: int) -> int:
    """Width of the 9:16 window at full height (even, never wider than the picture)."""
    return min(width, int(round(height * ASPECT / 2)) * 2)


# ---------------------------------------------------------------- finding the faces

_cascade: Optional["cv2.CascadeClassifier"] = None


def face_centre(gray: np.ndarray) -> Optional[float]:
    """Centre x (0-1 of the width) of the biggest frontal face in a grey frame, or None."""
    global _cascade
    if _cascade is None:
        _cascade = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    h, w = gray.shape
    faces = _cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=5, minSize=(int(h * MIN_FACE),) * 2)
    if len(faces) == 0:
        return None
    x, _, fw, _ = max(faces, key=lambda f: f[2] * f[3])
    return float((x + fw / 2) / w)


def sample_faces(path: Path, start: float, end: Optional[float], display: Tuple[int, int],
                 detect: Detector = face_centre) -> List[Sample]:
    """Face positions through [start, end] of a clip, two samples a second."""
    w, h = display
    sw = DETECT_WIDTH
    sh = max(2, int(round(h * sw / w / 2)) * 2)
    cmd = ["ffmpeg", "-v", "error", "-ss", f"{start:.3f}"]
    if end is not None:
        cmd += ["-to", f"{end:.3f}"]
    cmd += ["-i", str(path), "-an", "-vf", f"fps={SAMPLE_FPS},scale={sw}:{sh},format=gray", "-f", "rawvideo", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    assert proc.stdout is not None
    samples: List[Sample] = []
    i = 0
    try:
        while True:
            raw = proc.stdout.read(sw * sh)
            if len(raw) < sw * sh:
                break
            samples.append((i / SAMPLE_FPS, detect(np.frombuffer(raw, dtype=np.uint8).reshape(sh, sw))))
            i += 1
    finally:
        proc.stdout.close()
        proc.wait()
    return samples


# ---------------------------------------------------------------- where the crop goes

def crop_path(samples: Sequence[Sample], duration: float, frame_w: int, crop_w: int) -> Optional[List[Tuple[float, float]]]:
    """
    Left edge of the crop window (px) at 0, 1, 2 ... seconds: follows the faces, bridges gaps by holding the
    nearest sighting, smooths out detector jitter, never pans faster than MAX_PAN, and stays inside the picture.
    None when no face was seen at all.
    """
    seen = [(t, c) for t, c in samples if c is not None]
    if not seen:
        return None
    times = np.arange(0.0, duration + STEP, STEP)
    centres = np.interp(times, [t for t, _ in seen], [c for _, c in seen]) * frame_w   # holds the ends, bridges gaps
    if len(centres) >= 3:   # median of three: a single false detection cannot yank the crop
        padded = np.concatenate([centres[:1], centres, centres[-1:]])
        centres = np.median(np.stack([padded[:-2], padded[1:-1], padded[2:]]), axis=0)
    left = np.clip(centres - crop_w / 2, 0, frame_w - crop_w)
    limit = MAX_PAN * crop_w * STEP
    for i in range(1, len(left)):
        left[i] = np.clip(left[i], left[i - 1] - limit, left[i - 1] + limit)
    return [(float(t), float(x)) for t, x in zip(times, left)]


def x_expression(path: Sequence[Tuple[float, float]]) -> str:
    """An ffmpeg expression in t for the crop's left edge, moving in straight lines between the path's points."""
    if len(path) == 1:
        return f"{path[0][1]:.1f}"
    expr = f"{path[-1][1]:.1f}"
    for (t0, x0), (t1, x1) in reversed(list(zip(path, path[1:]))):
        expr = f"if(lt(t,{t1:.3f}),lerp({x0:.1f},{x1:.1f},(t-{t0:.3f})/{t1 - t0:.3f}),{expr})"
    return expr


# ---------------------------------------------------------------- writing the cropped cut

def color_tags(path: Path) -> List[str]:
    """ffmpeg options that keep the source's colour description, so an HDR clip is still read as HDR afterwards."""
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=color_primaries,color_transfer,color_space,pix_fmt", "-of", "default=nw=1", str(path)],
                         capture_output=True, text=True).stdout
    fields = dict(line.split("=", 1) for line in out.splitlines() if "=" in line)
    args: List[str] = []
    for key, flag in (("color_primaries", "-color_primaries"), ("color_transfer", "-color_trc"), ("color_space", "-colorspace")):
        if fields.get(key) and fields[key] != "unknown":
            args += [flag, fields[key]]
    ten_bit = "10" in fields.get("pix_fmt", "")
    return args + (["-pix_fmt", "yuv420p10le", "-profile:v", "high10"] if ten_bit else ["-pix_fmt", "yuv420p"])


def reframe_cut(src: Path, start: float, end: Optional[float], dst: Path, display: Tuple[int, int],
                detect: Detector = face_centre) -> bool:
    """
    Writes dst: the cut [start, end] of src cropped to 9:16 around the faces in it. False (and no file) when the
    cut needs no reframing or has no face in it.
    """
    w, h = display
    if not needs_reframe(w, h):
        return False
    length = (end if end is not None else _duration(src)) - start
    samples = sample_faces(src, start, end, display, detect)
    cw = crop_width(w, h)
    path = crop_path(samples, length, w, cw)
    if path is None:
        return False
    cmd = ["ffmpeg", "-y", "-v", "error", "-ss", f"{start:.3f}"]
    if end is not None:
        cmd += ["-to", f"{end:.3f}"]
    cmd += ["-i", str(src), "-vf", f"crop={cw}:{h}:x='{x_expression(path)}':y=0",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "15", *color_tags(src),
            "-c:a", "aac", "-b:a", "192k", str(dst)]
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError(f"reframing {src.name} failed:\n{result.stderr.strip()[-600:]}")
    return True


def _duration(path: Path) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                         check=True, capture_output=True, text=True).stdout
    return float(out.strip())
