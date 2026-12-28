"""
background.py - cuts the person out of the footage, so that what is behind them can be blurred or replaced, or a picture
put between them and it.

A person segmentation model looks at every frame, on this machine: the Mac's own (applevision.py), or a small one run
by OpenCV (PP-HumanSeg) where that is not to be had. What it says is kept in the render cache by the frames it was
asked about, so changing the background, or trimming a cut, runs it only on footage it has not seen. A shot's "matte"
is a grey video made from that, white where the person is, which render.py lays with the picture: it is decoded from
the same seek through the same filters, so the two line up.
"""
import subprocess
import time
import zipfile
import zlib
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable, Iterator, List, Optional, Sequence, Set, Tuple

import cv2
import numpy as np

import applevision
import media
import models
import settings
from render import (Backdrop, Cutout, cache_name, cached, footage_input, footage_size, keyframes, last_frame_time,
                    replacing, round_half_up, seek_frame, trimmed)

VERSION = 3          # raise when the way a matte is made changes, so it is made again
CHUNK = 10           # seconds of footage one kept file covers at most, so a long shot is never all in memory
PERSON = 0.005       # a person fills at least this share of some frame, or there is none
THREADS = 2          # for the small model: easy on a laptop
NOBODY = 0.5         # a pixel is the person when the model says so more than this
HOLE = 0.01          # a hole in a person smaller than this share of the frame is a microphone or a badge, and is filled
SLIGHT = 0.03        # a row or column of the frame with less of the person than this is not counted as where they are
USUAL = 15           # so many in a hundred frames may have an arm out further than where the person is said to be
STEADY = 0.02        # and that is said in steps of this share of the frame, so that trimming a cut seldom moves them

Part = Tuple[Path, int, int]   # (clip, first frame, frames), in frames of the reel's rate


@dataclass(frozen=True)
class Model:
    """Something that tells people from what is behind them."""
    name: str
    size: int                    # its answers are kept as squares of this size,
    shown: int                   # and the longer side of the frames it is shown is this
    matte: int                   # a matte is a square of this size, large enough for a smooth edge
    barred: bool                 # it takes squares only: a frame has grey bars beside it, and so has the answer
    edge: Tuple[float, float]    # where, on its 0 to 1, a matte starts to show and where it is solid
    new: float                   # share of a frame's own answer in its matte; the rest is the matte before it
    watch: Callable[[], Callable[[np.ndarray], np.ndarray]]   # begins a stretch of footage: what to ask of each frame


# It is unsure of clothes more than of walls, so its edge is low. Squeezed to fill the square, a wide frame would make
# people thin, and it would see through them: hence the bars.
HUMANSEG = Model("humanseg", 192, 192, 384, True, (0.1, 0.6), 0.6, lambda: _predict)
# Its outline is soft for the width of a few hairs, and the outer half of that has the colour of the room in it: a rim
# round them on another background. Steady by itself.
MACS_OWN = Model("vision", 512, 768, 512, False, (0.6, 0.97), 1.0, applevision.watch)


def _in_use() -> Model:
    return MACS_OWN if applevision.available() else HUMANSEG


def prepare() -> None:
    """Fetches what is needed to cut people out, if anything is. Raises RuntimeError when it can't be had."""
    if _in_use() is HUMANSEG:
        models.fetch("background")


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
    """How likely each pixel of a 192 x 192 frame is to be a person, 0 to 1."""
    threads = cv2.getNumThreads()
    cv2.setNumThreads(THREADS)
    try:
        net = _model()
        net.setInput(cv2.dnn.blobFromImage(rgb.astype(np.float32) / 127.5 - 1))
        return net.forward()[0, 1]
    finally:
        cv2.setNumThreads(threads)


def _shown(model: Model, src: Path) -> Tuple[int, int]:
    """Width and height of a clip's frames as the model is shown them, without any bars."""
    width, height = footage_size(src)
    return tuple(max(1, round_half_up(side * model.shown / max(width, height))) for side in (width, height))


def _inside(model: Model, src: Path) -> Tuple[slice, slice]:
    """The rows and columns of a kept answer about a clip that are the frame: all of it, unless there are bars."""
    if not model.barred:
        return slice(0, model.size), slice(0, model.size)
    w, h = _shown(model, src)
    x, y = (model.size - w) // 2, (model.size - h) // 2
    return slice(y, y + h), slice(x, x + w)


def _look(model: Model, src: Path, first: int, frames: int, fps: int) -> np.ndarray:
    """What the model says about each of these frames, as (frames, size, size) bytes."""
    seek_at = seek_frame(keyframes(src), first, fps)
    source, retime = footage_input(src, seek_at, fps, last_frame_time(src))
    width, height = _shown(model, src)
    chain = trimmed(frames, fps, first - seek_at) + [f"scale={width}:{height}:flags=area", "format=rgb24"]
    if model.barred:
        rows, columns = _inside(model, src)
        width = height = model.size
        chain.append(f"pad={width}:{height}:{columns.start}:{rows.start}:0x7F7F7F")
    process = subprocess.Popen(["ffmpeg", "-v", "error", *source, "-map", "0:v:0", "-vf", retime + ",".join(chain),
                                "-f", "rawvideo", "-"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    out = np.zeros((frames, model.size, model.size), np.uint8)
    look = model.watch()
    try:
        for n in range(frames):
            raw = process.stdout.read(width * height * 3)
            if len(raw) < width * height * 3:
                raise RuntimeError(f"{src.name}: could not read the frames to cut out the background")
            found = look(np.frombuffer(raw, np.uint8).reshape(height, width, 3))
            out[n] = np.clip(cv2.resize(found, (model.size, model.size)) * 255 + 0.5, 0, 255)
    finally:
        process.kill()
        process.wait()
    return out


# ---------------------------------------------------------------- what is kept

def _prefix(src: Path, fps: int) -> str:
    return cache_name("matte", src, VERSION, _in_use().name, fps)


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
    size = _in_use().size
    each, kind = {"answers": ((size, size), np.uint8), "person": ((), bool), "box": ((4,), np.float32)}[name]
    shape = (int(end) - int(first), *each)
    try:
        if path.is_symlink():
            raise OSError("a link")
        with np.load(path) as kept_file:
            found = kept_file[name]
    except (OSError, ValueError, KeyError, EOFError, zipfile.BadZipFile, zlib.error):
        found = None
    if found is None or found.shape != shape or found.dtype != kind:
        path.unlink(missing_ok=True)
        return None
    return found


def _people(model: Model, src: Path, answers: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """Which of these answers about a clip see a person, and where: left, top, right and bottom, 0 to 1 of the frame."""
    rows, columns = _inside(model, src)
    person, box = np.zeros(len(answers), bool), np.zeros((len(answers), 4), np.float32)
    for n, answer in enumerate(answers[:, rows, columns]):
        solid = answer > NOBODY * 255
        across, down = (np.flatnonzero(solid.mean(axis=axis) > SLIGHT) for axis in (0, 1))
        person[n] = solid.mean() >= PERSON
        if len(across) and len(down):
            height, width = solid.shape
            box[n] = across[0] / width, down[0] / height, (across[-1] + 1) / width, (down[-1] + 1) / height
    return person, box


def _keep(src: Path, first: int, end: int, fps: int, cache: Path) -> dict:
    model = _in_use()
    answers = _look(model, src, first, end - first, fps)
    person, box = _people(model, src, answers)
    found = {"answers": answers, "person": person, "box": box}
    cache.mkdir(parents=True, exist_ok=True)
    with replacing(cache / f"{_prefix(src, fps)}-{first}-{end}.npz") as part, part.open("wb") as out:
        np.savez_compressed(out, **found)
    return found


def _said(name: str, src: Path, start: int, frames: int, fps: int, cache: Path) -> Iterator[np.ndarray]:
    """What is kept about these frames under a name ("answers", "person" or "box"), a piece at a time."""
    for at, stop, first, path in _plan(src, start, frames, fps, cache):
        there = None if path is None else _load(path, name)
        if there is None:   # the model has not been asked, or, rarely, was and the file is damaged
            yield _keep(src, at, stop, fps, cache)[name]
        else:
            yield there[at - first:stop - first]


def _outline(answer: np.ndarray, model: Model) -> np.ndarray:
    """
    A matte, 0 to 1, from an answer of its size. Its edge is narrow but soft, and a small hole in the middle of a person
    is filled: what is clipped to a shirt is not the person, and the picture behind them would show through it.
    """
    low, high = model.edge
    edge = np.clip((answer - low) / (high - low), 0, 1)
    # whatever is not solid, so that what the model is only unsure of is filled too
    count, found, stats, _ = cv2.connectedComponentsWithStats((edge < 0.98).astype(np.uint8), connectivity=4)
    x, y, w, h, area = stats[1:].T
    inside = (x > 0) & (y > 0) & (x + w < edge.shape[1]) & (y + h < edge.shape[0]) & (area <= HOLE * edge.size)
    edge[np.isin(found, 1 + np.flatnonzero(inside))] = 1
    return cv2.GaussianBlur(edge, (5, 5), 0)   # an answer made larger has steps


def matte(src: Path, start: int, frames: int, fps: int, cache: Path) -> Path:
    """
    A square grey video of where the person is in frames `start` to `start + frames` of the clip: smoothed over time
    from the first of them on, so nothing is carried over from before the shot, and with a soft edge.
    """
    path = cache / f"{_prefix(src, fps)}-{start}-{start + frames}.mkv"
    if cached(path):
        return path
    cache.mkdir(parents=True, exist_ok=True)
    model = _in_use()
    rows, columns = _inside(model, src)
    size = (model.matte, model.matte)
    with replacing(path) as part:
        process = subprocess.Popen(["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "gray", "-s",
                                    "{}x{}".format(*size), "-r", str(fps), "-i", "-", "-c:v", "ffv1", str(part)],
                                   stdin=subprocess.PIPE)
        try:
            smooth: Optional[np.ndarray] = None
            for piece in _said("answers", src, start, frames, fps, cache):
                for answer in piece:
                    new = answer.astype(np.float32) / 255
                    smooth = new if smooth is None else model.new * new + (1 - model.new) * smooth
                    edge = _outline(cv2.resize(smooth[rows, columns], size, interpolation=cv2.INTER_LINEAR), model)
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
    """Whether the model sees a person in any of these frames."""
    return any(found.any() for found in _said("person", src, start, frames, fps, cache))


def kept(parts: Sequence[Part], fps: int, cache: Path) -> Set[Path]:
    """The cache files that these stretches of footage have a use for; the other mattes can go."""
    used: Set[Path] = set()
    for src, start, frames in parts:
        used |= {path for first, end, path in _ranges(src, fps, cache) if first < start + frames and end > start}
        video = cache / f"{_prefix(src, fps)}-{start}-{start + frames}.mkv"
        if cached(video):
            used.add(video)
    return used


def _seen(parts: Sequence[Part], fps: int, cache: Path, say: Callable[[str], None], doing: str,
          instead: str = "") -> Tuple[List[Part], List[str]]:
    """
    Shows the model the footage it has not seen, saying how far it is ("`doing`: 3 of 40 s ..."). Returns the stretches
    with no person in them, and their names, having said what is done there `instead`, if that is given.
    """
    parts = list(dict.fromkeys(parts))
    ahead = sum(stop - at for part in parts for at, stop, _, path in _plan(*part, fps, cache) if path is None)
    done, said = 0, float("-inf")   # the clock may start near 0
    for part in parts:
        for at, stop, _, path in _plan(*part, fps, cache):
            if path is not None:
                continue
            if time.monotonic() - said > 2:
                say(f"{doing}: {done // fps} of {ahead // fps} s of footage done (slow, once)")
                said = time.monotonic()
            _keep(part[0], at, stop, fps, cache)
            done += stop - at
    nobody = [part for part in parts if not has_person(*part, fps, cache)]
    unfound = [f"{src.name} ({start / fps:.1f}-{(start + frames) / fps:.1f} s)" for src, start, frames in nobody]
    if unfound and instead:
        say(f"Note: no person found in {', '.join(unfound)}: {instead}")
    return nobody, unfound


def empty(parts: Sequence[Part], fps: int, cache: Path, say: Callable[[str], None]) -> List[Part]:
    """The stretches of footage with no person in them."""
    return _seen(parts, fps, cache, say, "Cutting out who is talking")[0]


def backdrop(look: str, parts: Sequence[Part], fps: int, cache: Path,
             say: Callable[[str], None]) -> Tuple[Backdrop, List[str]]:
    """
    What render_picture needs to replace the background of this footage. Also returns the stretches with no person in
    them, which keep their own picture.
    """
    nobody, unfound = _seen(parts, fps, cache, say, "Cutting out the background", "the background is left as it is there")
    stat = None if look == "blur" or look.startswith("#") else Path(look).stat()   # a picture is a full path here
    made_with: Any = ("behind", VERSION, _in_use().name, look, stat and (stat.st_size, stat.st_mtime_ns))

    def of(src: Path, start: int, frames: int) -> Optional[Path]:
        return None if (src, start, frames) in nobody else matte(src, start, frames, fps, cache)

    return Backdrop(look, made_with, of), unfound


def cutout(parts: Sequence[Part], fps: int, cache: Path, say: Callable[[str], None]) -> Tuple[Cutout, List[str]]:
    """
    What render_picture needs to stand the people in this footage in front of a picture. Also returns the stretches
    with no person in them, where there is only the picture.
    """
    nobody, unfound = _seen(parts, fps, cache, say, "Cutting out who is talking", "the picture fills the frame there")
    there = [part for part in dict.fromkeys(parts) if part not in nobody]

    @lru_cache(maxsize=None)
    def box(clip: Path) -> Optional[Tuple[float, float, float, float]]:
        """The same for all of a clip, so that nobody grows or shrinks from one cut to the next."""
        found = np.concatenate([np.zeros((0, 4), np.float32),
                                *(piece for src, start, frames in there if src == clip
                                  for piece in _said("box", src, start, frames, fps, cache))])
        found = found[found[:, 2] > 0]
        if not len(found):
            return None
        near = np.round(np.percentile(found[:, :2], USUAL, axis=0) / STEADY)
        far = np.maximum(near + 1, np.round(np.percentile(found[:, 2:], 100 - USUAL, axis=0) / STEADY))
        return tuple(round(float(side) * STEADY, 3) for side in (*near, *far))

    def of(src: Path, start: int, frames: int) -> Optional[Path]:
        return None if (src, start, frames) in nobody else matte(src, start, frames, fps, cache)

    return Cutout(("cut out", VERSION, _in_use().name), of, box), unfound
