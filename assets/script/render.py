"""
render.py - the picture of a reel, exact to the frame.

Each run of continuous footage is one "shot", encoded on its own to a whole number of frames and kept in the cache
folder, so a second render only encodes what changed. The shots are then joined without encoding again.
soundtrack.py cuts the sound to the same shots. The look (crop, blur, HDR) is reel_maker.py's.
"""
import hashlib
import json
import math
import os
import subprocess
import threading
from bisect import bisect_right
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Callable, Iterator, List, Mapping, Optional, Sequence, Set, Tuple

from PIL import Image

import reel_maker

CACHE = ".reel-cache"   # in the project folder; safe to delete
VERSION = 4   # raise when the way a shot is encoded changes, so cached shots are made again
HDR_FILTERS = ["zscale=t=linear:npl=100", "format=gbrpf32le", "zscale=p=bt709", "tonemap=hable:desat=0",
               "zscale=t=bt709:m=bt709:r=tv", "format=yuv420p"]   # as in reel_maker.build_filters
# the reel is bt709: a picture that says it uses one of these other colour matrices has its samples converted
OTHER_MATRICES = {"smpte170m", "bt470bg", "smpte240m", "fcc", "bt2020nc", "bt2020c"}


@dataclass(frozen=True)
class Format:
    width: int
    height: int
    fps: int


@dataclass(frozen=True)
class Shot:
    src: Path
    start: int    # in output frames of the clip's own clock
    frames: int


@dataclass(frozen=True)
class Track:
    """Images drawn over the picture, all of one size with their corner at (x, y): captions, say."""
    x: int
    y: int
    items: Tuple[Tuple[int, int, Path], ...]   # (first reel frame, frames, png); in order, none overlapping


def output_format(aspect: str, resolution: int, fps: int) -> Format:
    """`aspect` like "9:16"; `resolution` is the length of the short side."""
    across, down = (int(part) for part in aspect.split(":"))
    scale = resolution / min(across, down)
    return Format(round(across * scale / 2) * 2, round(down * scale / 2) * 2, fps)


def round_half_up(x: float) -> int:
    """Halves go up, including ones that floating point puts a hair under the half."""
    return math.floor(x + 0.5 + 1e-6)


def follows(before: Shot, after: Shot) -> bool:
    """`after` carries straight on from `before` in the same clip."""
    return before.src == after.src and before.start + before.frames == after.start


def make_shots(pieces: Sequence[Tuple[Path, float, float]], fps: int) -> List[Shot]:
    """(clip, start in seconds, length in seconds) pieces as whole frames, continuous ones joined."""
    shots: List[Shot] = []
    for src, start, length in pieces:
        first = round_half_up(start * fps)
        shot = Shot(src, first, max(1, round_half_up((start + length) * fps) - first))
        if shots and follows(shots[-1], shot):
            joined = shots.pop()
            shot = Shot(src, joined.start, joined.frames + shot.frames)
        shots.append(shot)
    return shots


def cache_name(prefix: str, src: Path, *made_with: object) -> str:
    """A file name that changes when the clip or anything else it was made with does."""
    stat = src.stat()
    key = repr((str(src), stat.st_size, stat.st_mtime_ns, made_with))
    return f"{prefix}-{hashlib.sha1(key.encode('utf-8')).hexdigest()}"


@contextmanager
def replacing(path: Path) -> Iterator[Path]:
    """
    A temporary name to write to, moved to `path` only if the writing succeeds: no half-written files. Every file
    written into a project goes through this, because a link at either name is replaced, never written through.
    """
    part = path.with_name(f"{path.stem}.part{path.suffix}")
    part.unlink(missing_ok=True)
    try:
        yield part
    except BaseException:   # Ctrl+C included
        part.unlink(missing_ok=True)
        raise
    os.replace(part, path)


def _probe(src: Path, entries: str) -> dict:
    return json.loads(reel_maker.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", entries,
                                      "-of", "json", str(src)]).stdout)


@lru_cache(maxsize=None)
def _ts_start(src: Path, size: int, mtime: int) -> Optional[float]:
    found = _probe(src, "format=format_name,start_time")["format"]
    return float(found.get("start_time", 0)) if found["format_name"] == "mpegts" else None


def ts_start(src: Path) -> Optional[float]:
    """When an MPEG-TS clip (.mts from a camera) starts, by its own clock; None for any other format."""
    stat = src.stat()
    return _ts_start(src, stat.st_size, stat.st_mtime_ns)


def from_zero(src: Path, seek: float = 0.0, audio: bool = False) -> Tuple[List[str], str]:
    """
    (input options, first filters) that make ffmpeg time a stream from `seek` seconds into the file. ffmpeg does
    that by itself, except for MPEG-TS: there it counts from the first of the streams being read, which loses the
    gap when the picture or the sound starts later than the other.
    """
    zero = ts_start(src)
    if zero is None:
        return [], ""
    return ["-copyts"], f"{'a' if audio else ''}setpts=PTS-{zero + seek:.6f}/TB,"


@lru_cache(maxsize=None)
def _keyframes(src: Path, size: int, mtime: int) -> Optional[Tuple[float, ...]]:
    zero = _ts_start(src, size, mtime)
    if zero is None:
        return None
    packets = _probe(src, "packet=pts_time,flags")["packets"]   # nothing is decoded
    return tuple(sorted(float(p["pts_time"]) - zero for p in packets if "K" in p["flags"] and "pts_time" in p))


def keyframes(src: Path) -> Optional[Tuple[float, ...]]:
    """
    When the picture can be started in an MPEG-TS clip, in seconds from the start of the file; None for other
    formats, which have an index to seek by. MPEG-TS has none: a seek lands anywhere, and the picture only starts
    at the next keyframe.
    """
    stat = src.stat()
    return _keyframes(src, stat.st_size, stat.st_mtime_ns)


def seek_frame(keys: Optional[Sequence[float]], frame: int, fps: int) -> int:
    """
    The frame to seek to in order to show `frame`; the ones in between are decoded and trimmed away. Where there is
    no index that is two keyframes early, so the picture has started in time wherever the seek lands.
    """
    if keys is None:
        return frame
    before = bisect_right(keys, frame / fps)
    return int(keys[before - 2] * fps) if before >= 2 else 0


def _filters(shot: Shot, fmt: Format, fit: str, crop: str, tonemap: bool, convert: bool, skip: int) -> str:
    chain = [f"fps={fmt.fps}:start_time=0", "tpad=stop_mode=clone:stop=-1",   # hold the last frame for as long as the shot needs
             f"trim=start_frame={skip}:end_frame={skip + shot.frames}", "setpts=PTS-STARTPTS"]
    if tonemap:
        chain += HDR_FILTERS   # comes out as bt709
    elif convert:
        chain.append("scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int")
    if crop:
        chain.append(f"crop={crop}")
    w, h = fmt.width, fmt.height
    fill = f"scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h}"
    end = "setsar=1,format=yuv420p"
    if fit == "blur":
        return (f"{','.join(chain)},split[a][b];"
                f"[a]scale={w // 4}:{h // 4}:force_original_aspect_ratio=increase,"
                f"crop={w // 4}:{h // 4},boxblur=10:2,scale={w}:{h}[bg];"
                f"[b]scale={w}:{h}:force_original_aspect_ratio=decrease[fg];"
                f"[bg][fg]overlay=(W-w)/2:(H-h)/2,{end}")
    return ",".join(chain + [fill, end])


def _quoted(path: Path) -> str:
    """For ffmpeg's list file. Full paths, because it misreads relative ones when the folder's name has a "#"."""
    return "'" + str(path).replace("'", "'\\''") + "'"


def _last_frame_time(src: Path) -> float:
    """
    When the clip's last picture frame starts, in seconds from the start of the file. Its sound can run much longer,
    and not every container records how long the picture is, so this reads the frames' own times near the end.
    """
    for near_end in (["-read_intervals", "999999"], []):   # seek to the last keyframe; if that finds nothing, read it all
        out = reel_maker.run(["ffprobe", "-v", "error", *near_end, "-select_streams", "v:0", "-show_entries",
                              "packet=pts_time,dts_time:format=start_time", "-of", "json", str(src)]).stdout
        data = json.loads(out)
        times = [float(t) for t in (p.get("pts_time", p.get("dts_time")) for p in data.get("packets", [])) if t]
        if times:
            return max(times) - float(data.get("format", {}).get("start_time", 0))
    raise RuntimeError(f"{src.name} has no picture frames")


def _slice(track: Track, first: int, frames: int) -> Track:
    """The part of the track that falls in these reel frames, counted from the first of them."""
    items = []
    for start, length, png in track.items:
        begin, end = max(start - first, 0), min(start + length - first, frames)
        if begin < end:
            items.append((begin, end - begin, png))
    return Track(track.x, track.y, tuple(items))


def _image_list(track: Track, frames: int, fps: int, blank: Path, output: Path) -> None:
    """
    Writes a shot's part of a track as one video input for ffmpeg: its images, and `blank` in the gaps between them.
    ffmpeg holds the last one to the end of the shot.
    """
    entries = []
    at = 0
    for start, length, png in track.items:
        if start > at:
            entries.append((at, start, blank))
        entries.append((start, start + length, png))
        at = start + length
    if at < frames:
        entries.append((at, frames, blank))
    with replacing(output) as part:
        # without its own frame rate each image is timed in 25ths of a second, whatever its duration says.
        # format_whitelist: the names of cached images can be guessed, and a playlist under one must not be followed
        part.write_text("ffconcat version 1.0\n" + "".join(
            f"file {_quoted(png.resolve())}\noption framerate {fps}\noption format_whitelist image2,png_pipe\n"
            f"duration {round(end / fps, 6) - round(start / fps, 6):.6f}\n"
            for start, end, png in entries), encoding="utf-8")


class _Encoders:
    """The ffmpeg processes of one render, so that stopping the render can end them all."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._running: Set[subprocess.Popen] = set()
        self._stopped = False

    def run(self, cmd: List[str]) -> str:
        """reel_maker.run, for a process that stop() can end. Returns what it printed."""
        with self._lock:
            if self._stopped:
                raise RuntimeError("the render was stopped")
            process = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            self._running.add(process)
        try:
            out, err = process.communicate()
        finally:
            with self._lock:
                self._running.discard(process)
        if process.returncode:
            raise RuntimeError(f"ffmpeg failed:\n{' '.join(cmd)}\n\n{err[-2000:]}")
        return out

    def stop(self) -> None:
        """Ends what is running and lets nothing more start."""
        with self._lock:
            self._stopped = True
            for process in self._running:
                process.kill()


def _encode(shot: Shot, fps: int, seek_at: int, last: float, filters: str, tracks: Sequence[Track], output: Path,
            encoders: _Encoders) -> None:
    # a shot that starts after the picture ends seeks to just before the last frame, which is then held
    seek = max(0.0, min(seek_at / fps, last - 0.001))
    inputs: List[str] = []
    # an untagged picture would have the images converted with the wrong colour matrix: the reel is written as bt709,
    # so it is called that here (one with another matrix has been converted by now)
    options, retime = from_zero(shot.src, seek)
    graph = f"[0:v:0]{retime}{filters},setparams=colorspace=bt709[v0]"
    temporary: List[Path] = []
    try:
        for n, track in enumerate(tracks, 1):
            listing, blank = (output.with_name(f"{output.stem}.{n}.{kind}") for kind in ("txt", "png"))
            temporary += [listing, blank]
            with Image.open(track.items[0][2]) as first, replacing(blank) as part:
                Image.new("RGBA", first.size).save(part)
            _image_list(track, shot.frames, fps, blank, listing)
            inputs += ["-f", "concat", "-safe", "0", "-i", str(listing)]
            graph += (f";[{n}:v]scale=out_color_matrix=bt709:out_range=tv,format=yuva420p[o{n}];"
                      f"[v{n - 1}][o{n}]overlay={track.x}:{track.y},format=yuv420p[v{n}]")
        with replacing(output) as part:
            progress = encoders.run(["ffmpeg", "-y", "-v", "error", "-progress", "pipe:1",
                                     *options, "-ss", f"{seek:.6f}", "-i", str(shot.src), *inputs,
                                     "-filter_complex", graph, "-map", f"[v{len(tracks)}]", "-an",
                                     "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
                                     "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
                                     "-video_track_timescale", "30000", str(part)])
            made = int(progress.rsplit("frame=", 1)[1].split()[0]) if "frame=" in progress else 0
            if made != shot.frames:   # joining it would put everything after it out of step with the sound
                raise RuntimeError(f"{shot.src.name}: encoded {made} frames where {shot.frames} were planned")
    finally:
        for path in temporary:
            path.unlink(missing_ok=True)


def render_picture(shots: Sequence[Shot], fmt: Format, fit: str, cache: Path,
                   crops: Mapping[Shot, str] = {}, say: Callable[[str], None] = print,
                   tracks: Sequence[Track] = ()) -> Path:
    """
    The shots, in order, as one silent mp4 inside `cache`. `fit` is "crop" or "blur"; `crops` gives an ffmpeg crop
    to apply to a shot before it is fitted; `tracks` are drawn over the reel. Each shot gets only its own part of a
    track, so it is not encoded again when it moves. Shots in the cache that this render does not use are deleted.
    """
    cache.mkdir(parents=True, exist_ok=True)
    can_tonemap = reel_maker.has_filter("zscale")
    sources = {shot.src for shot in shots}
    hdr = {src for src in sources if reel_maker.probe(src).is_hdr}
    other = {src for src in sources
             if any(s.get("color_space") in OTHER_MATRICES for s in _probe(src, "stream=color_space")["streams"])}
    if hdr and not can_tonemap:
        say("warning: HDR clips found but this ffmpeg has no zscale filter; "
            "colours may look washed out. Install a full ffmpeg build to fix.")

    files: List[Path] = []
    missing = {}
    at = 0   # where the shot starts in the reel, in frames
    for shot in shots:
        crop = crops.get(shot, "")
        tonemap = can_tonemap and shot.src in hdr
        over = [part for part in (_slice(track, at, shot.frames) for track in tracks) if part.items]
        at += shot.frames
        drawn = [(t.x, t.y, [(start, length, png.name) for start, length, png in t.items]) for t in over]
        name = cache_name("shot", shot.src, VERSION, shot.start, shot.frames, fmt, fit, crop, tonemap, drawn)
        path = cache / f"{name}.mp4"
        files.append(path)
        if not path.exists():
            seek_at = seek_frame(keyframes(shot.src), shot.start, fmt.fps)
            filters = _filters(shot, fmt, fit, crop, tonemap, shot.src in other, shot.start - seek_at)
            missing[path] = (shot, seek_at, filters, over)

    ends = {src: _last_frame_time(src) for src in {job[0].src for job in missing.values()}}
    encoders = _Encoders()
    with ThreadPoolExecutor(max_workers=max(1, (os.cpu_count() or 2) // 2)) as pool:
        try:
            running = {pool.submit(_encode, shot, fmt.fps, seek_at, ends[shot.src], filters, over, path, encoders): shot
                       for path, (shot, seek_at, filters, over) in missing.items()}
            for done, future in enumerate(as_completed(running), 1):
                future.result()
                say(f"[{done}/{len(running)}] encoded {running[future].src.name}")
        except BaseException:   # Ctrl+C included: leaving the pool would otherwise wait for every queued shot
            encoders.stop()
            raise

    listing = cache / "shots.txt"
    with replacing(listing) as part:
        part.write_text("".join(f"file {_quoted(path.resolve())}\n" for path in files), encoding="utf-8")
    picture = cache / "picture.mp4"
    with replacing(picture) as part:
        reel_maker.run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(listing), "-c", "copy", str(part)])

    for old in set(cache.glob("shot-*")) - set(files):
        old.unlink()
    return picture
