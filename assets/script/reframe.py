"""
reframe.py - keep the person in frame when a landscape clip is cropped to vertical.

Fitting a clip that is wider than the reel throws away its sides. This module finds the faces over a shot (OpenCV,
2 samples a second), smooths where the crop should be and gives ffmpeg's crop filter for it, which render.py applies
before fitting. A shot with no face in it is left alone (the middle crop stays).
"""
import json
import math
import subprocess
from pathlib import Path
from typing import Callable, List, Optional, Sequence, Tuple

import cv2
import numpy as np

from render import cache_name, cached, from_zero, keyframes, replacing, seek_frame

ASPECT = 9 / 16
SAMPLE_FPS = 2
STEP = 1.0                # seconds between the crop positions the path is made of
DETECT_WIDTH = 640        # frames are looked at this wide
MAX_PAN = 0.35            # the crop never moves faster than this fraction of its own width per second
MIN_FACE = 0.04           # a face must be at least this fraction of the picture's height
MARGIN = 5                # seconds either side of a shot that its path also looks at, so cuts close together agree
FACES_VERSION = 2         # raise when the way faces are found changes, so cached positions are looked for again

LOOKS = 8                 # moments of a clip that are looked at to say where somebody's head is
HAIR = 0.35               # of a face's height: how far the head goes on above what the detector calls a face

Sample = Tuple[float, Optional[float]]   # (seconds into the cut, face centre x as a fraction of the picture width, or None)
Detector = Callable[[np.ndarray], Optional[float]]
Box = Tuple[float, float, float, float]   # left, top, right and bottom, as shares of the picture


def needs_reframe(width: int, height: int, aspect: float = ASPECT) -> bool:
    """Wider than the reel by enough that cropping throws away a real part of the picture."""
    return width / height > aspect * 1.15


def crop_width(width: int, height: int, aspect: float = ASPECT) -> int:
    """Width of the reel-shaped window at full height (even, never wider than the picture)."""
    return min(width, int(round(height * aspect / 2)) * 2)


# ---------------------------------------------------------------- finding the faces

_cascade: Optional["cv2.CascadeClassifier"] = None


def _biggest_face(gray: np.ndarray) -> Optional[Tuple[int, int, int, int]]:
    """x, y, width and height, in pixels, of the biggest frontal face in a grey frame, or None."""
    global _cascade
    if _cascade is None:
        _cascade = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    h, w = gray.shape
    faces = _cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=5, minSize=(int(h * MIN_FACE),) * 2)
    return None if len(faces) == 0 else tuple(max(faces, key=lambda f: f[2] * f[3]))


def face_centre(gray: np.ndarray) -> Optional[float]:
    """Centre x (0-1 of the width) of the biggest frontal face in a grey frame, or None."""
    face = _biggest_face(gray)
    return None if face is None else float((face[0] + face[2] / 2) / gray.shape[1])


def face_box(gray: np.ndarray) -> Optional[Box]:
    """Where the biggest frontal face in a grey frame is, or None."""
    face = _biggest_face(gray)
    if face is None:
        return None
    (h, w), (x, y, across, down) = gray.shape, map(float, face)
    return x / w, y / h, (x + across) / w, (y + down) / h


def head_file(cache: Path, src: Path, start: float, seconds: float) -> Path:
    """Where the place of a head in this part of a clip is kept."""
    return cache / f"{cache_name('faces', src, FACES_VERSION, 'head', start, seconds)}.json"


def head(path: Path, seconds: float, display: Tuple[int, int], detect: Callable[[np.ndarray], Optional[Box]] = face_box,
         start: float = 0.0, cache: Optional[Path] = None) -> Optional[Box]:
    """
    Where the head of whoever talks usually is in these seconds of a clip, hair included: the middle of what is found at
    a few moments all through them. None when no face is found, or only once, which may be a mistake. `cache` keeps it.
    """
    store = head_file(cache, path, start, seconds) if cache else None
    if store and cached(store):
        kept = json.loads(store.read_text(encoding="utf-8"))
        return tuple(kept) if kept else None
    found = _head(path, start, seconds, display, detect)
    if store:
        store.parent.mkdir(parents=True, exist_ok=True)
        with replacing(store) as part:
            part.write_text(json.dumps(found), encoding="utf-8")
    return found


def _head(path: Path, start: float, seconds: float, display: Tuple[int, int],
          detect: Callable[[np.ndarray], Optional[Box]]) -> Optional[Box]:
    width, height = DETECT_WIDTH, max(2, round(display[1] * DETECT_WIDTH / display[0] / 2) * 2)
    found = []
    for n in range(LOOKS):
        out = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{start + seconds * (n + 0.5) / LOOKS:.3f}", "-i", str(path), "-an",
                              "-frames:v", "1", "-vf", f"scale={width}:{height},format=gray", "-f", "rawvideo", "-"],
                             capture_output=True).stdout
        if len(out) == width * height:
            found.append(detect(np.frombuffer(out, np.uint8).reshape(height, width)))
    found = [face for face in found if face is not None]
    if len(found) < 2:
        return None
    left, top, right, bottom = (float(side) for side in np.median(found, axis=0))
    return left, max(0.0, top - HAIR * (bottom - top)), right, bottom


def sample_faces(path: Path, start: float, end: Optional[float], display: Tuple[int, int],
                 detect: Detector = face_centre) -> List[Sample]:
    """Face positions through [start, end] of a clip, two samples a second."""
    w, h = display
    sw = DETECT_WIDTH
    sh = max(2, int(round(h * sw / w / 2)) * 2)
    first = round(start * SAMPLE_FPS)
    seek_at = seek_frame(keyframes(path), first, SAMPLE_FPS)   # earlier than `start` in a file with no index
    seek = start - (first - seek_at) / SAMPLE_FPS
    options, retime = from_zero(path, seek)
    cmd = ["ffmpeg", "-v", "error", *options, "-ss", f"{seek:.3f}"]
    if end is not None:
        cmd += ["-to", f"{end:.3f}"]
    cmd += ["-i", str(path), "-an", "-vf", f"{retime}fps={SAMPLE_FPS}:start_time=0,trim=start_frame={first - seek_at},scale={sw}:{sh},format=gray", "-f", "rawvideo", "-"]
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
    """
    An ffmpeg expression in t for the crop's left edge, moving in straight lines between the path's points. The tests
    on t are nested as a balanced tree, because ffmpeg refuses an expression nested more than about 100 deep.
    """
    pieces = [f"lerp({x0:.1f},{x1:.1f},(t-{t0:.3f})/{t1 - t0:.3f})" for (t0, x0), (t1, x1) in zip(path, path[1:])]
    pieces.append(f"{path[-1][1]:.1f}")   # holds after the last point

    def choose(first: int, last: int) -> str:
        if last - first == 1:
            return pieces[first]
        middle = (first + last) // 2
        return f"if(lt(t,{path[middle][0]:.3f}),{choose(first, middle)},{choose(middle, last)})"

    return choose(0, len(pieces))


# ---------------------------------------------------------------- the crop for a shot

def faces_file(cache: Path, src: Path, display: Tuple[int, int]) -> Path:
    """Where the face positions found in a clip are kept."""
    return cache / f"{cache_name('faces', src, FACES_VERSION, display)}.json"

def _face_positions(src: Path, first: int, last: int, display: Tuple[int, int], detect: Detector,
                    cache: Optional[Path]) -> List[Sample]:
    """
    Samples `first` to `last` of the clip's own timeline (sample n is at n / SAMPLE_FPS seconds), timed from the
    first one. With a cache folder, only moments that no earlier shot or render looked at are looked at now.
    """
    known = {}
    store = None
    if cache is not None:
        cache.mkdir(parents=True, exist_ok=True)
        store = faces_file(cache, src, display)
        if cached(store):
            known = {int(n): centre for n, centre in json.loads(store.read_text(encoding="utf-8")).items()}
    missing = [n for n in range(first, last) if n not in known]
    if missing:
        start = missing[0] / SAMPLE_FPS
        found = sample_faces(src, start, (missing[-1] + 1) / SAMPLE_FPS, display, detect)
        known.update(dict.fromkeys(missing))   # past the end of the picture there is no face to find
        known.update({missing[0] + i: centre for i, (_, centre) in enumerate(found)})
        if store is not None:
            with replacing(store) as part:
                part.write_text(json.dumps(known), encoding="utf-8")
    return [((n - first) / SAMPLE_FPS, known[n]) for n in range(first, last)]


def crop_filter(src: Path, start: float, end: float, display: Tuple[int, int], aspect: float,
                detect: Detector = face_centre, cache: Optional[Path] = None) -> Optional[str]:
    """
    "w:h:x='...':y=0" for ffmpeg's crop, following the faces from `start` to `end` of the clip, with t counted from
    `start`. None when the picture needs no reframing or no face is seen. `cache` keeps the face positions.
    """
    w, h = display
    if not needs_reframe(w, h, aspect):
        return None
    begin = max(0, math.floor(start) - MARGIN)   # whole seconds, so that every shot's path has the same points
    until = math.ceil(end) + MARGIN
    samples = _face_positions(src, begin * SAMPLE_FPS, until * SAMPLE_FPS, display, detect, cache)
    if not any(c is not None and start - STEP / 2 <= begin + t <= end + STEP / 2 for t, c in samples):
        return None
    cw = crop_width(w, h, aspect)
    path = crop_path(samples, until - begin, w, cw)
    assert path is not None   # a face was just seen
    path = [(t + begin - start, x) for t, x in path]
    path = [point for i, point in enumerate(path)   # only the points around the shot itself
            if (i + 1 == len(path) or path[i + 1][0] > 0) and (i == 0 or path[i - 1][0] < end - start)]
    return f"{cw}:{h}:x='{x_expression(path)}':y=0"
