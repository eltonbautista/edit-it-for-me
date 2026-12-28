"""
background.py - cuts the person out of the footage, so that what is behind them can be blurred or replaced.

A small person segmentation model (PP-HumanSeg, run by OpenCV on this machine) looks at every frame. What it says is
kept in the render cache by the frames it was asked about, so changing the background, or trimming a cut, runs it only
on footage it has not seen. A shot's "matte" is a grey video made from that, white where the person is, which
render.py lays with the picture: it is decoded from the same seek through the same filters, so the two line up.
"""
import subprocess
import time
import zipfile
import zlib
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable, Iterator, List, Optional, Sequence, Set, Tuple

import cv2
import numpy as np

import media
import models
import settings
from render import (Backdrop, cache_name, cached, footage_input, footage_size, keyframes, last_frame_time, replacing,
                    round_half_up, seek_frame, trimmed)

VERSION = 2          # raise when the way a matte is made changes, so it is made again
SIZE = 192           # the model looks at a square this size, with the frame in it at its own shape
MATTE = 384          # and its answer is made into a matte of this size, so that the edge can be smooth
CHUNK = 10           # seconds of footage one kept file covers at most, so a long shot is never all in memory
NEW = 0.6            # share of a frame's own answer in its matte; the rest is the matte before it
PERSON = 0.005       # a person fills at least this share of some frame, or there is none
THREADS = 2          # for the model: easy on a laptop
NOBODY = 0.5         # a pixel is the person when the model says so more than this
EDGE = 0.35          # where the matte's edge is, on the model's 0 to 1: it is unsure of clothes more than of walls

Part = Tuple[Path, int, int]   # (clip, first frame, frames), in frames of the reel's rate


def check(folder: Path, value: Optional[str]) -> Optional[str]:
    """
    The "background" setting as render.Backdrop takes it: a picture becomes its path. Stops, before anything slow, on a
    picture that is outside the folder, missing or not usable.
    """
    if value is None or value == "blur" or "." not in value:   # a colour has no dot, and a picture's name does
        return value
    where = f'"background" in {settings.SETTINGS_FILE}'
    path = settings.inside(folder, value, where)
    if not path.is_file():
        raise SystemExit(f"{where}: {value} is not there")
    try:
        media.picture(path)
    except ValueError as err:
        raise SystemExit(f"{where}: {value} {err}")
    return str(path)


@lru_cache(maxsize=None)
def _model() -> "cv2.dnn.Net":
    return cv2.dnn.readNetFromONNX(str(models.fetch("background")))


def _predict(rgb: np.ndarray) -> np.ndarray:
    """How likely each pixel of a SIZE x SIZE frame is to be a person, 0 to 1."""
    threads = cv2.getNumThreads()
    cv2.setNumThreads(THREADS)
    try:
        net = _model()
        net.setInput(cv2.dnn.blobFromImage(rgb.astype(np.float32) / 127.5 - 1))
        return net.forward()[0, 1]
    finally:
        cv2.setNumThreads(threads)


def _inside(width: int, height: int) -> Tuple[slice, slice]:
    """
    The rows and columns of the model's square that a frame of this shape fills. Squeezed to fill the square, a wide
    frame makes people thin, and the model sees through their clothes; so it has grey bars beside it instead.
    """
    scale = SIZE / max(width, height)
    w, h = (max(1, round_half_up(side * scale)) for side in (width, height))
    x, y = (SIZE - w) // 2, (SIZE - h) // 2
    return slice(y, y + h), slice(x, x + w)


def _look(src: Path, first: int, frames: int, fps: int) -> np.ndarray:
    """What the model says about each of these frames, as (frames, SIZE, SIZE) bytes."""
    seek_at = seek_frame(keyframes(src), first, fps)
    source, retime = footage_input(src, seek_at, fps, last_frame_time(src))
    rows, columns = _inside(*footage_size(src))
    chain = trimmed(frames, fps, first - seek_at) + [
        f"scale={columns.stop - columns.start}:{rows.stop - rows.start}:flags=area", "format=rgb24",
        f"pad={SIZE}:{SIZE}:{columns.start}:{rows.start}:0x7F7F7F"]
    process = subprocess.Popen(["ffmpeg", "-v", "error", *source, "-map", "0:v:0", "-vf", retime + ",".join(chain),
                                "-f", "rawvideo", "-"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    out = np.zeros((frames, SIZE, SIZE), np.uint8)
    try:
        for n in range(frames):
            raw = process.stdout.read(SIZE * SIZE * 3)
            if len(raw) < SIZE * SIZE * 3:
                raise RuntimeError(f"{src.name}: could not read the frames to cut out the background")
            found = _predict(np.frombuffer(raw, np.uint8).reshape(SIZE, SIZE, 3))
            out[n] = np.clip(found * 255 + 0.5, 0, 255)
    finally:
        process.kill()
        process.wait()
    return out


# ---------------------------------------------------------------- what is kept

def _prefix(src: Path, fps: int) -> str:
    return cache_name("matte", src, VERSION, fps)


def _ranges(src: Path, fps: int, cache: Path) -> List[Tuple[int, int, Path]]:
    """The kept answers about a clip, as (first frame, end, file)."""
    out = []
    for path in cache.glob(f"{_prefix(src, fps)}-*.npz"):
        first, end = path.stem.split("-")[-2:]
        if first.isdigit() and end.isdigit():
            out.append((int(first), int(end), path))
    return sorted(out)


def _plan(src: Path, start: int, frames: int, fps: int, cache: Path) -> Iterator[Tuple[int, int, int, Optional[Path]]]:
    """
    Frames `start` to `start + frames` as (from, to, first frame of the file, file) pieces in order; where nothing is
    kept the file is None and the model has to look at from-to.
    """
    ranges = _ranges(src, fps, cache)
    at, end = start, start + frames
    while at < end:
        covering = [(stop, first, path) for first, stop, path in ranges if first <= at < stop]
        if covering:
            stop, first, path = max(covering)
            yield at, min(stop, end), first, path
        else:
            stop = min([end, at + CHUNK * fps] + [first for first, _, _ in ranges if first > at])
            yield at, stop, at, None
        at = min(stop, end)


def _load(path: Path, name: str) -> Optional[np.ndarray]:
    """
    An array of a kept file. A file that is not what it should be (it may come with a shared project) is deleted, and
    None returned.
    """
    first, end = path.stem.split("-")[-2:]
    shape = (int(end) - int(first),) + ((SIZE, SIZE) if name == "answers" else ())
    try:
        if path.is_symlink():
            raise OSError("a link")
        with np.load(path) as kept_file:
            found = kept_file[name]
    except (OSError, ValueError, KeyError, EOFError, zipfile.BadZipFile, zlib.error):
        found = None
    if found is None or found.shape != shape or found.dtype != (np.uint8 if name == "answers" else bool):
        path.unlink(missing_ok=True)
        return None
    return found


def _people(src: Path, answers: np.ndarray) -> np.ndarray:
    """Which of these answers about a clip see a person."""
    rows, columns = _inside(*footage_size(src))
    return (answers[:, rows, columns] > NOBODY * 255).mean(axis=(1, 2)) >= PERSON


def _keep(src: Path, first: int, end: int, fps: int, cache: Path) -> np.ndarray:
    answers = _look(src, first, end - first, fps)
    cache.mkdir(parents=True, exist_ok=True)
    with replacing(cache / f"{_prefix(src, fps)}-{first}-{end}.npz") as part, part.open("wb") as out:
        np.savez_compressed(out, answers=answers, person=_people(src, answers))
    return answers


def _answers(src: Path, start: int, frames: int, fps: int, cache: Path) -> Iterator[np.ndarray]:
    """The model's answers for these frames, a piece at a time."""
    for at, stop, first, path in _plan(src, start, frames, fps, cache):
        kept = None if path is None else _load(path, "answers")
        if kept is None:
            yield _keep(src, at, stop, fps, cache)
        else:
            yield kept[at - first:stop - first]


def matte(src: Path, start: int, frames: int, fps: int, cache: Path) -> Path:
    """
    A grey video, MATTE x MATTE, of where the person is in frames `start` to `start + frames` of the clip: smoothed
    over time from the first of them on, so nothing is carried over from before the shot, and with a soft edge.
    """
    path = cache / f"{_prefix(src, fps)}-{start}-{start + frames}.mkv"
    if cached(path):
        return path
    cache.mkdir(parents=True, exist_ok=True)
    rows, columns = _inside(*footage_size(src))
    with replacing(path) as part:
        process = subprocess.Popen(["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "gray", "-s",
                                    f"{MATTE}x{MATTE}", "-r", str(fps), "-i", "-", "-c:v", "ffv1", str(part)],
                                   stdin=subprocess.PIPE)
        try:
            smooth: Optional[np.ndarray] = None
            for piece in _answers(src, start, frames, fps, cache):
                for answer in piece:
                    new = answer.astype(np.float32) / 255
                    smooth = new if smooth is None else NEW * new + (1 - NEW) * smooth
                    large = cv2.resize(smooth[rows, columns], (MATTE, MATTE), interpolation=cv2.INTER_LINEAR)
                    edge = cv2.GaussianBlur(np.clip((large - EDGE) * 2 + 0.5, 0, 1), (5, 5), 0)
                    process.stdin.write((edge * 255 + 0.5).astype(np.uint8).tobytes())
            process.stdin.close()
            if process.wait():
                raise BrokenPipeError
        except BrokenPipeError:   # ffmpeg gave up, on a full disk say
            raise RuntimeError(f"{src.name}: could not write the matte")
        finally:
            process.kill()
            process.wait()
    return path


def has_person(src: Path, start: int, frames: int, fps: int, cache: Path) -> bool:
    """Whether the model sees a person in any of these frames, which it must have been asked about."""
    for at, stop, first, path in _plan(src, start, frames, fps, cache):
        found = None if path is None else _load(path, "person")
        if found is None:
            found = _people(src, _keep(src, at, stop, fps, cache))   # rare: it was asked and the file is damaged
        if found[at - first:stop - first].any():
            return True
    return False


def kept(parts: Sequence[Part], fps: int, cache: Path) -> Set[Path]:
    """The cache files that these stretches of footage have a use for; the other mattes can go."""
    used: Set[Path] = set()
    for src, start, frames in parts:
        used |= {path for first, end, path in _ranges(src, fps, cache) if first < start + frames and end > start}
        video = cache / f"{_prefix(src, fps)}-{start}-{start + frames}.mkv"
        if cached(video):
            used.add(video)
    return used


def backdrop(look: str, parts: Sequence[Part], fps: int, cache: Path,
             say: Callable[[str], None]) -> Tuple[Backdrop, List[str]]:
    """
    Shows the model the footage it has not seen, saying how far it is, and gives render_picture what it needs. Also
    returns the stretches with no person in them, which keep their own picture.
    """
    parts = list(dict.fromkeys(parts))
    ahead = sum(stop - at for part in parts for at, stop, _, path in _plan(*part, fps, cache) if path is None)
    done, said = 0, float("-inf")   # the clock may start near 0
    for part in parts:
        for at, stop, _, path in _plan(*part, fps, cache):
            if path is not None:
                continue
            if time.monotonic() - said > 2:
                say(f"Cutting out the background: {done // fps} of {ahead // fps} s of footage done (slow, once)")
                said = time.monotonic()
            _keep(part[0], at, stop, fps, cache)
            done += stop - at
    nobody = [part for part in parts if not has_person(*part, fps, cache)]
    unfound = [f"{src.name} ({start / fps:.1f}-{(start + frames) / fps:.1f} s)" for src, start, frames in nobody]
    if unfound:
        say(f"Note: no person found in {', '.join(unfound)}: the background is left as it is there")

    stat = None if look == "blur" or look.startswith("#") else Path(look).stat()   # a picture is a full path here
    made_with: Any = ("behind", VERSION, look, stat and (stat.st_size, stat.st_mtime_ns))

    def of(src: Path, start: int, frames: int) -> Optional[Path]:
        return None if (src, start, frames) in nobody else matte(src, start, frames, fps, cache)

    return Backdrop(look, made_with, of), unfound
