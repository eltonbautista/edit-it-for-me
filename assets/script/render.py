"""
render.py - the picture of a reel, exact to the frame.

Each run of continuous footage is one "shot", encoded on its own to a whole number of frames and kept in the cache
folder, so a second render only encodes what changed. The shots are then joined without encoding again.
soundtrack.py cuts the sound to the same shots. The look (crop, blur, HDR) is reel_maker.py's. hdr.py has the colours of
HDR clips.
"""
import hashlib
import json
import math
import os
import re
import subprocess
import threading
from bisect import bisect_right
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from functools import lru_cache, partial
from pathlib import Path
from typing import Callable, Iterator, List, Mapping, Optional, Sequence, Set, Tuple

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps, ImageStat

import hdr
import media
import reel_maker
from places import Box, Format, Place, behind_box, corner_box, panel_box, popup_box, round_half_up, stand

CACHE = ".reel-cache"   # in the project folder; safe to delete
VERSION = 8   # raise when the way a shot is encoded changes, so cached shots are made again
# the reel is bt709: a picture that says it uses one of these other colour matrices has its samples converted
OTHER_MATRICES = {"smpte170m", "bt470bg", "smpte240m", "fcc", "bt2020nc", "bt2020c"}
TO_BT709 = "scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int"
PLACEMENTS = ("behind", "full", "popup", "corner")   # of B-roll, lowest first
POPUP_LOOK = 1        # raise when popups are drawn differently, so the shots that have one are made again
BEHIND_LOOK = 1       # and the same for whoever talks in front of a picture
ROUND = 0.028         # the radius of a popup's corners, and how soft its shadow is: shares of the short side
SHADOW = 0.012
DIMMED = 0.45         # how bright the blurred copy is that fills the frame round a picture of another shape
PAPER, NIGHT = "#F6F4EF", "#111318"   # what is behind a picture that can be seen through: light or dark, to stand out
SLIDE = 0.3           # seconds in which whoever talks gets from one spot to the next
# the most B-roll spans one encode is given: ffmpeg holds frames of each, about 150 MB a span at 1080p
BROLL_AT_ONCE = 2
# Each encode holds about 1 GB at 1080p with every thread ffmpeg would take. So few run at once, each on a few threads:
# about 2 GB for them all instead of 5.5 on twelve cores, with less work for the processor, in about the same time.
CORES_PER_ENCODE = 4
ENCODE_THREADS = 4    # for libx264
FILTER_THREADS = 2
# For each clip that is read. ffmpeg would take one a core, and hold a picture for each: 1.3 GB for one 4K clip from a
# phone, and 0.8 GB with this.
DECODE_THREADS = 4


@dataclass(frozen=True)
class Panel:
    """Part of the frame that shows another footage, or the shot's own, while a shot plays (angles.py)."""
    src: Path
    start: int    # in output frames of this clip's own clock
    rect: Tuple[float, float, float, float]   # x, y, width, height as shares of the frame; one small both ways: a corner


@dataclass(frozen=True)
class Shot:
    src: Path
    start: int    # in output frames of the clip's own clock
    frames: int
    panels: Tuple[Panel, ...] = ()   # what is on screen instead of the clip, when not the clip itself


@dataclass(frozen=True)
class Track:
    """Images drawn over the picture, all of one size with their corner at (x, y): captions, say."""
    x: int
    y: int
    items: Tuple[Tuple[int, int, Path], ...]   # (first reel frame, frames, png); in order, none overlapping


@dataclass(frozen=True)
class Backdrop:
    """What goes behind the people in the footage, in place of what was there (background.py makes one)."""
    look: str                 # "blur", "#RRGGBB", or the path of a picture
    made_with: object         # for a shot's name: it changes when what is put behind does
    # (clip, first frame, frames) -> a grey video of where the person is; None: nobody, so the picture is kept
    matte: Callable[[Path, int, int], Optional[Path]]


@dataclass(frozen=True)
class Cutout:
    """The people in the footage, to stand in front of a picture put behind them (background.py makes one)."""
    made_with: object         # for a shot's name
    # (clip, first frame, frames) -> a grey video of where the person is; None: nobody, so the picture is all there is
    matte: Callable[[Path, int, int], Optional[Path]]
    # where in a clip they are: left, top, right and bottom, 0 to 1; None: there is nobody in all of it
    box: Callable[[Path], Optional[Tuple[float, float, float, float]]]


@dataclass(frozen=True)
class Insert:
    """B-roll laid over the picture for `frames` reel frames from `start`: a video, or a still picture."""
    start: int
    frames: int
    src: Path
    src_start: int    # the frame of the B-roll, at the reel's frame rate, that is shown at `start`
    placement: str    # one of PLACEMENTS
    avoid: Tuple[Tuple[int, int, int], ...] = ()   # (top, bottom, right) of the text a corner picture or popup keeps off
    # where a popup goes, or whoever talks in front of it. This and the next are left out of the text shots are named by,
    # which is as it was before there were spots; what there is of them is added to it
    spot: str = field(default="", repr=False)
    came: str = field(default="", repr=False)    # the spot they slide from, when it is another
    since: int = field(default=0, repr=False)    # frames of it that are over: _part cuts it up


def display_size(stream: dict) -> Tuple[int, int]:
    """Width and height as the clip is shown: phone clips stored sideways carry a rotation flag."""
    width, height = int(stream["width"]), int(stream["height"])
    for side_data in stream.get("side_data_list", []):
        if "rotation" in side_data and abs(int(side_data["rotation"])) % 180 == 90:
            return height, width
    return width, height


def footage_size(src: Path) -> Tuple[int, int]:
    """Width and height of a clip's picture, as it is shown."""
    return display_size(_probe(src, "stream=width,height:stream_side_data=rotation")["streams"][0])


def output_format(aspect: str, resolution: int, fps: int) -> Format:
    """`aspect` like "9:16"; `resolution` is the length of the short side."""
    across, down = (int(part) for part in aspect.split(":"))
    scale = resolution / min(across, down)
    return Format(round(across * scale / 2) * 2, round(down * scale / 2) * 2, fps)


def rounded(width: int, height: int, radius: float) -> Image.Image:
    """A mask of a rectangle with round corners, their edges smooth."""
    fine = 4   # drawn this much larger: Pillow's own corners are jagged
    mask = Image.new("L", (width * fine, height * fine), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, width * fine - 1, height * fine - 1], round(radius * fine), fill=255)
    return mask.resize((width, height), Image.BOX)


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


def cached(path: Path) -> bool:
    """A cache file that can be used. A link is not one (a shared project may hold any): it is made again."""
    return path.is_file() and not path.is_symlink()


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
def _container(src: Path, size: int, mtime: int) -> Tuple[str, float]:
    found = _probe(src, "format=format_name,start_time")["format"]
    return found["format_name"], float(found.get("start_time", 0))


def ts_start(src: Path) -> Optional[float]:
    """When an MPEG-TS clip (.mts from a camera) starts, by its own clock; None for any other format."""
    stat = src.stat()
    name, start = _container(src, stat.st_size, stat.st_mtime_ns)
    return start if name == "mpegts" else None


def own_clock(src: Path, seek: float) -> List[str]:
    """
    -copyts, which an MPEG-TS input needs (from_zero), holds for every input of a command. These input options give a
    video of another format, read beside one, the times it has without it.
    """
    if ts_start(src) is not None:
        return []
    stat = src.stat()
    return ["-itsoffset", f"{-(_container(src, stat.st_size, stat.st_mtime_ns)[1] + seek):.6f}"]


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
    name, zero = _container(src, size, mtime)
    if name != "mpegts":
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


def _fitted(fmt: Format, fit: str) -> str:
    """The filters that make a picture of any shape the reel's size."""
    w, h = fmt.width, fmt.height
    if fit == "blur":
        return (f"split[a][b];"
                f"[a]scale={w // 4}:{h // 4}:force_original_aspect_ratio=increase,"
                f"crop={w // 4}:{h // 4},boxblur=10:2,scale={w}:{h}[bg];"
                f"[b]scale={w}:{h}:force_original_aspect_ratio=decrease[fg];"
                f"[bg][fg]overlay=(W-w)/2:(H-h)/2")
    return f"scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h}"


def trimmed(frames: int, fps: int, skip: int) -> List[str]:
    """The filters that take `frames` frames at the reel's rate, after `skip`; a matte has to take the same ones."""
    return [f"fps={fps}:start_time=0", "tpad=stop_mode=clone:stop=-1",   # hold the last frame for as long as the shot needs
            f"trim=start_frame={skip}:end_frame={skip + frames}", "setpts=PTS-STARTPTS"]


def _in_a_filter(path: Path) -> str:
    """A path as the value of a filter's option. ffmpeg reads it twice: as part of the graph, and then as an option."""
    return re.sub(r"([\\'\[\],;])", r"\\\1", re.sub(r"([\\':])", r"\\\1", str(path)))


def _to_bt709(stream: dict, cache: Path) -> List[str]:
    """
    The filters that give a video the reel's colours, by what ffprobe says of its picture; none when it has them. The
    table an HDR one needs is written into `cache`.
    """
    transfer = stream.get("color_transfer")
    if transfer in hdr.NITS:
        table = cache / f"hdr-{transfer}.cube"
        with replacing(table) as part:
            part.write_text(hdr.table(transfer), encoding="ascii")
        return ["scale=in_color_matrix=bt2020:out_range=pc:flags=accurate_rnd+full_chroma_int", "format=gbrp16le",
                f"lut3d=file={_in_a_filter(table.resolve())}:interp=tetrahedral",
                "setparams=color_primaries=bt709:color_trc=bt709", TO_BT709, "format=yuv420p"]
    # RGB and palette pictures say "gbr" or nothing, and would be turned into bt601 numbers without being told
    yuv = stream.get("pix_fmt", "").startswith(("yuv", "nv", "p0", "gray"))
    return [TO_BT709] if not yuv or stream.get("color_space") in OTHER_MATRICES else []


def _cropped(crop: str, since: int) -> str:
    """
    The crop as a filter before the next one, or nothing. Its expression counts time from the start of the shot, so a
    part of a shot that starts `since` frames into it is timed from there while it is cropped.
    """
    if not crop:
        return ""
    if not since:
        return f"crop={crop},"
    return f"setpts=PTS+{since},crop={crop},setpts=PTS-{since},"


def _shaped(fmt: Format, fit: str, crop: str, since: int) -> str:
    return _cropped(crop, since) + f"{_fitted(fmt, fit)},setsar=1,format=yuv420p"


def _masked(matte: int, frames: int, fps: int) -> str:
    """What the filters for a matte, input number `matte`, begin with: it is timed as the footage is."""
    return f"[{matte}:v]trim=end_frame={frames},settb=1/{fps},setpts=N"


def _lifted_out(n: int, matte: int, decoded: List[str], frames: int, fmt: Format, fit: str, crop: str, since: int,
                size: Tuple[int, int]) -> str:
    """
    The filters that leave only the people of the footage, where they are in the reel and transparent all round. To be
    laid in the middle of the frame. `size` is the footage's own.
    """
    w, h = fmt.width, fmt.height
    if fit == "blur":   # no blurred sides: they were background too
        fitted = f"scale={w}:{h}:force_original_aspect_ratio=decrease"
    else:
        fitted = f"scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h}"
    return (",".join(decoded + [f"format=yuva420p[a{n}]"]) +
            f";{_masked(matte, frames, fmt.fps)},scale={size[0]}:{size[1]},format=gray[k{n}]"
            f";[a{n}][k{n}]alphamerge,{_cropped(crop, since)}{fitted}")


def _in_view(size: Tuple[int, int], place: Place, xs: Sequence[int], fmt: Format) -> Tuple[Box, Box]:
    """
    The part of some footage at a place that comes into the frame, as (x, y, width, height) in the footage and in the
    place. `xs` are where the place is while it shows. Someone far away is a small part of the footage, which would be
    huge if it were all made as large as they are.
    """
    grown = place.width / size[0], place.height / size[1]
    begin = max(0, -max(xs)), max(0, -place.y)
    end = min(place.width, fmt.width - min(xs)), min(place.height, fmt.height - place.y)
    # in even numbers of the footage's pixels, and then of the reel's, so that a matte cut the same way stays on it
    first = [int(at / by) // 2 * 2 for at, by in zip(begin, grown)]
    last = [min(side, math.ceil(at / by / 2) * 2) for at, by, side in zip(end, grown, size)]
    near, far = ([round_half_up(at * by / 2) * 2 for at, by in zip(ends, grown)] for ends in (first, last))
    return ((*first, last[0] - first[0], last[1] - first[1]),
            (*near, max(2, far[0] - near[0]), max(2, far[1] - near[1])))


def _stood(n: int, matte: int, decoded: List[str], frames: int, fmt: Format, size: Tuple[int, int], place: Place,
           xs: Sequence[int]) -> str:
    """The filters that leave only the people of the footage, as large as they are at a place, and transparent all round."""
    (left, top, across, down), (_, _, width, height) = _in_view(size, place, xs, fmt)
    cut = f"crop={across}:{down}:{left}:{top}"
    ramps = [f"(1-cos(PI*clip(({at}+0.5)/{far},0,1)))/2"
             for at, far in zip(("X", "Y", f"{width - 1}-X", f"{height - 1}-Y"), place.fades) if far]
    soft = ""
    if ramps:   # drawn once: blend holds it
        soft = (f"[j{n}];color=black:s={width}x{height}:r={fmt.fps},trim=end_frame=1,format=gray,"
                f"geq=lum='255*{'*'.join(ramps)}'[r{n}];[j{n}][r{n}]blend=all_mode=multiply")
    return (",".join(decoded + [cut, f"scale={width}:{height}", f"setsar=1,format=yuva420p[a{n}]"]) +
            f";{_masked(matte, frames, fmt.fps)},scale={size[0]}:{size[1]},{cut},scale={width}:{height},format=gray{soft}"
            f"[k{n}];[a{n}][k{n}]alphamerge")


def _replaced(n: int, decoded: List[str], frames: int, fmt: Format, fit: str, crop: str, since: int, look: str,
              size: Tuple[int, int], matte: int, still: int) -> str:
    """
    Like the plain chain of a view, with the background replaced: `matte` and `still` are the inputs with the person's
    matte and, for a colour or a picture, what goes behind. `size` is the footage's own.
    """
    width, height = size
    if look == "blur":
        mask = f"{_masked(matte, frames, fmt.fps)},scale={width}:{height},format=gray"
        # blurred in the footage itself, so it is cropped and fitted as before. Only what is behind goes into the
        # blur (the person, and a little around them, is left out and the rest is weighed up again), or their
        # colours would spread round them as a halo
        small = f"scale={max(2, width // 4)}:{max(2, height // 4)}"
        return (",".join(decoded + ["format=yuv420p", f"split[a{n}][b{n}]"]) +
                f";{mask},split[k{n}][l{n}]"
                f";[b{n}]{small}:in_color_matrix=bt709,format=gbrp[c{n}]"
                f";[l{n}]{small},dilation,dilation,negate[h{n}]"
                f";[c{n}][h{n}]alphamerge,premultiply=inplace=1,gblur=sigma={max(2.0, min(size) / 160):.2f},"
                f"unpremultiply=inplace=1,format=gbrp,scale={width}:{height}:out_color_matrix=bt709,format=yuv420p[g{n}]"
                f";[a{n}][k{n}]alphamerge[f{n}]"
                f";[g{n}][f{n}]overlay,{_shaped(fmt, fit, crop, since)}")
    # a colour or a picture fills the frame and stays put, so it goes on after the crop, which the person goes through
    # together with their matte
    return (_lifted_out(n, matte, decoded, frames, fmt, fit, crop, since, size) + f"[f{n}]"
            f";[{still}:v]trim=end_frame=1,loop=loop=-1:size=1,settb=1/{fmt.fps},setpts=N,"
            f"scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[g{n}]"
            f";[g{n}][f{n}]overlay=(W-w)/2:(H-h)/2:shortest=1,setsar=1,format=yuv420p")


def _behind_still(look: str, size: Tuple[int, int]) -> Image.Image:
    """The colour, or the picture cropped to fill, at the size of the space it goes in."""
    if look.startswith("#"):
        return Image.new("RGB", size, look)
    canvas = Image.new("RGBA", size, "black")   # shows through a see-through picture
    canvas.alpha_composite(ImageOps.fit(media.picture(Path(look)), size, Image.LANCZOS))
    return canvas.convert("RGB")


@dataclass(frozen=True)
class _Source:
    """What has to be known about a B-roll video to lay it over the picture."""
    width: int          # as shown: turned the way the phone was held, with square pixels
    height: int
    last: float         # when its last frame starts
    colours: Tuple[str, ...]   # the filters that make them the reel's


def _source(src: Path, cache: Path) -> _Source:
    stream = _probe(src, "stream=width,height,sample_aspect_ratio,color_space,color_transfer,pix_fmt:"
                         "stream_side_data=rotation")["streams"][0]
    across, down = (int(part) for part in (stream.get("sample_aspect_ratio", "0:1").split(":")))
    square = {**stream, "width": round_half_up(stream["width"] * across / down) if across else stream["width"]}
    width, height = display_size(square)
    return _Source(width, height, last_frame_time(src), tuple(_to_bt709(stream, cache)))


def _seeking(src: Path, options: Sequence[str], seek: float) -> List[str]:
    """
    ffmpeg's input for a video from `seek` seconds. -noaccurate_seek keeps the frames before that, timed as negative,
    so the fps filter knows which frame is showing at the seek point even when that frame started long before.
    """
    return [*options, "-threads", str(DECODE_THREADS), "-noaccurate_seek", "-ss", f"{seek:.6f}", "-i", str(src)]


def footage_input(src: Path, seek_at: int, fps: int, last: float, copied: bool = False) -> Tuple[List[str], str]:
    """
    (ffmpeg input, first filters) for footage from frame `seek_at` on; `last` is when its last frame starts. A shot
    that starts after the picture ends seeks to just before that frame, which is then held. `copied`: the command has
    -copyts, for this input or another.
    """
    seek = max(0.0, min(seek_at / fps, last - 0.001))
    options, retime = from_zero(src, seek)
    if copied:
        options = options + own_clock(src, seek)
    return _seeking(src, options, seek), retime


def _video_insert(n: int, insert: Insert, source: _Source, fmt: Format, fit: str,
                  copied: bool) -> Tuple[List[str], str, Tuple[int, int]]:
    """
    (ffmpeg input, filters that end in [i<n>], where to lay it) for a B-roll video as input number `n`.
    """
    # past the end the last frame is held: there is no need to seek or count beyond a little past it
    end = round_half_up(source.last * fmt.fps)
    first = min(insert.src_start, end + fmt.fps)
    seek_at = min(seek_frame(keyframes(insert.src), first, fmt.fps), int(source.last * fmt.fps))
    seek = seek_at / fmt.fps
    options, retime = from_zero(insert.src, seek)
    if copied:
        options = options + own_clock(insert.src, seek)
    chain = [f"{retime}fps={fmt.fps}:start_time=0", "tpad=stop_mode=clone:stop=-1",
             f"trim=start_frame={first - seek_at}:end_frame={first - seek_at + insert.frames}", "setpts=PTS-STARTPTS",
             *source.colours, "scale=trunc(iw*sar/2)*2:ih"]   # square pixels, as it is shown
    x, y, done = 0, 0, "setsar=1,format=yuv420p,setparams=colorspace=bt709"
    if insert.placement == "corner":
        x, y, width, height = corner_box(fmt, source.width, source.height, insert.avoid)
        chain.append(f"scale={width}:{height},{done}")
    elif insert.placement == "popup":
        x, y, width, height = popup_box(fmt, source.width, source.height, insert.spot, insert.avoid)
        chain.append(f"scale={width}:{height},{done}{_round_corners(n, fmt, width, height)}")
    elif insert.placement == "behind":
        card = behind_box(fmt, source.width, source.height, insert.spot)
        if card is None:
            chain.append(f"{_fitted(fmt, 'crop')},{done}")
        else:   # as _scene() draws a picture
            across, down, width, height = card
            w, h = fmt.width // 4, fmt.height // 4
            dim = ":".join(f"{plane}={dark}+(val-{dark})*{DIMMED}" for plane, dark in (("y", 16), ("u", 128), ("v", 128)))
            chain.append(f"format=yuv420p,split[b{n}][c{n}]"
                         f";[b{n}]scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},boxblur=10:2,"
                         f"lutyuv={dim},scale={fmt.width}:{fmt.height},{done}[g{n}]"
                         f";[c{n}]scale={width}:{height},{done}{_round_corners(n, fmt, width, height)}[d{n}]"
                         f";[g{n}][d{n}]overlay={across}:{down},format=yuv420p")
    else:
        chain.append(f"{_fitted(fmt, fit)},{done}")
    chain.append(f"setpts=PTS+{insert.start}[i{n}]")
    inputs = _seeking(insert.src, [*options, "-format_whitelist", media.FORMATS], seek)
    return inputs, f"[{n}:v:0]" + ",".join(chain), (x, y)


def _radius(fmt: Format, width: int, height: int) -> float:
    """Of the corners of a popup of this size."""
    return min(min(fmt.width, fmt.height) * ROUND, min(width, height) / 4)


def _round_corners(n: int, fmt: Format, width: int, height: int) -> str:
    """The filters that round off a video's corners, to follow others: for input number `n`."""
    radius = _radius(fmt, width, height)
    across, down = (f"max(abs({at}-{(side - 1) / 2})-{side / 2 - radius:.2f}\\,0)"
                    for at, side in (("X", width), ("Y", height)))
    # one frame, as rounded() draws it, which alphamerge holds for as long as the video runs
    return (f",format=yuva420p[a{n}];color=black:s={width}x{height}:r={fmt.fps},trim=end_frame=1,format=gray,"
            f"geq=lum=255*clip({radius:.2f}+0.5-hypot({across}\\,{down})\\,0\\,1)[m{n}];[a{n}][m{n}]alphamerge")


def _raised(picture: Image.Image, fmt: Format) -> Tuple[Image.Image, int]:
    """
    A popup's picture with its corners rounded and a soft shadow under what there is of it (a logo can be seen
    through), and how much wider that makes it on each side.
    """
    solid = ImageChops.multiply(picture.getchannel("A"), rounded(*picture.size, _radius(fmt, *picture.size)))
    picture.putalpha(solid)
    soft = min(fmt.width, fmt.height) * SHADOW
    margin = round(soft * 1.5) * 2   # even, as the corner of what is laid over a video has to be
    shade = Image.new("L", (picture.width + 2 * margin, picture.height + 2 * margin))
    shade.paste(solid, (margin, margin + round(soft / 2)))
    canvas = Image.new("RGBA", shade.size)
    canvas.putalpha(shade.filter(ImageFilter.GaussianBlur(soft)).point(lambda value: value * 0.45))
    canvas.alpha_composite(picture, (margin, margin))
    return canvas, margin


def _blurred(picture: Image.Image, fmt: Format) -> Image.Image:
    """A picture that fills the frame, out of focus."""
    small = ImageOps.fit(picture, (fmt.width // 4, fmt.height // 4))
    return small.filter(ImageFilter.BoxBlur(10)).filter(ImageFilter.BoxBlur(10)).resize((fmt.width, fmt.height))


def ground(picture: Image.Image) -> Optional[str]:
    """The colour to put behind a picture that can be seen through: one that what there is of it stands out from."""
    solid = picture.getchannel("A")
    if solid.getextrema()[0] == 255:
        return None
    return PAPER if ImageStat.Stat(picture.convert("L"), solid.point(lambda a: 255 * (a > 127))).mean[0] < 128 else NIGHT


def _scene(found: Image.Image, fmt: Format, spot: str) -> Image.Image:
    """
    A picture put behind whoever talks: it fills the frame, or where it has another shape is a card, clear of them,
    over a dark blurred copy of itself. A logo, which can be seen through, has a plain colour behind it.
    """
    size, plain, card = (fmt.width, fmt.height), ground(found), behind_box(fmt, *found.size, spot)
    if plain:
        canvas = Image.new("RGBA", size, plain)
    else:
        canvas = _blurred(found, fmt).point(lambda value: value * DIMMED) if card else Image.new("RGBA", size)
        canvas.putalpha(255)
    if card is None:
        canvas.alpha_composite(ImageOps.fit(found, size, Image.LANCZOS))
    else:
        x, y, width, height = card
        image, margin = _raised(found.resize((width, height), Image.LANCZOS), fmt)
        whole = Image.new("RGBA", size)   # its shadow may go over the edge of the frame
        whole.paste(image, (x - margin, y - margin))
        canvas.alpha_composite(whole)
    return canvas


def _still(insert: Insert, fmt: Format, fit: str) -> Tuple[Image.Image, Tuple[int, int]]:
    """A B-roll picture at the size it shows, and where to lay it."""
    found = media.picture(insert.src)
    if insert.placement == "behind":
        return _scene(found, fmt, insert.spot), (0, 0)
    if insert.placement == "corner":
        x, y, width, height = corner_box(fmt, *found.size, insert.avoid)
        return found.resize((width, height), Image.LANCZOS), (x, y)
    if insert.placement == "popup":
        x, y, width, height = popup_box(fmt, *found.size, insert.spot, insert.avoid)
        image, margin = _raised(found.resize((width, height), Image.LANCZOS), fmt)
        return image, (x - margin, y - margin)
    size = (fmt.width, fmt.height)
    if fit != "blur":
        return ImageOps.fit(found, size, Image.LANCZOS), (0, 0)
    canvas = _blurred(found, fmt)
    scale = min(fmt.width / found.width, fmt.height / found.height)
    front = found.resize((max(1, round(found.width * scale)), max(1, round(found.height * scale))), Image.LANCZOS)
    canvas.alpha_composite(front, ((fmt.width - front.width) // 2, (fmt.height - front.height) // 2))
    return canvas, (0, 0)


def _quoted(path: Path) -> str:
    """For ffmpeg's list file. Full paths, because it misreads relative ones when the folder's name has a "#"."""
    return "'" + str(path).replace("'", "'\\''") + "'"


def last_frame_time(src: Path) -> float:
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


def _part(inserts: Sequence[Insert], first: int, frames: int) -> List[Insert]:
    """The part of each insert that falls in these frames, timed from the first of them."""
    out = []
    for insert in inserts:
        begin, end = max(insert.start - first, 0), min(insert.start + insert.frames - first, frames)
        if begin < end:
            moving = insert.src.suffix.lower() not in media.PICTURE_SUFFIXES
            over = first + begin - insert.start
            out.append(replace(insert, start=begin, frames=end - begin, since=insert.since + over,
                               src_start=insert.src_start + over if moving else 0))
    return out


def _in_full(insert: Insert) -> Insert:
    """A picture there is nobody to stand in front of is like any that fills the frame."""
    return replace(insert, placement="full", spot="", came="") if insert.placement == "behind" else insert


def _alone(shot: Shot) -> Optional[Panel]:
    """The footage that has the whole frame during a shot; None when several cameras share it."""
    whole = (0, 0, 1, 1)
    panels = shot.panels or (Panel(shot.src, shot.start, whole),)
    return panels[0] if len(panels) == 1 and panels[0].rect == whole else None


def standing(shots: Sequence[Shot], inserts: Sequence[Insert]) -> List[Tuple[Path, int, int]]:
    """(clip, first frame, frames) of the footage whose people stand in front of a picture: what has to be cut out."""
    behind = [insert for insert in inserts if insert.placement == "behind"]
    out = []
    at = 0
    for shot in shots:
        on = _alone(shot)
        if on:
            out += [(on.src, on.start + part.start, part.frames) for part in _part(behind, at, shot.frames)]
        at += shot.frames
    return out


def _stretches(frames: int, under: Sequence[Insert], cut_out: bool) -> List[Tuple[int, int]]:
    """
    (first, end) of the stretches a shot is encoded in, each with no more than BROLL_AT_ONCE spans of B-roll, parting
    where one more starts. One stretch, the whole shot, unless there are many, or whoever talks is `cut_out` to stand in
    front of pictures: each of those is a stretch, as the footage it hides then does not have to be read.
    """
    edges = {edge for insert in under if cut_out and insert.placement == "behind"
             for edge in (insert.start, insert.start + insert.frames)}
    out = []
    at = 0
    while at < frames:
        ahead = sorted(max(insert.start, at) for insert in under if insert.start + insert.frames > at)
        end = min(at_most for at_most in (*ahead[BROLL_AT_ONCE:], *edges, frames) if at_most > at)
        out.append((at, end))
        at = end
    return out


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


@dataclass(frozen=True)
class _View:
    """One footage on screen through a shot, and the part of the frame it fills."""
    src: Path
    seek_at: int
    filters: Callable[[int, int], str]   # given the numbers of its matte and still inputs, when it has them
    box: Tuple[int, int, int, int]
    matte: Optional[Path] = None
    still: Optional[Path] = None
    matte_from: int = 0   # the matte's frame that goes with the first one: the matte is of the whole shot


@dataclass(frozen=True)
class _Front:
    """Whoever talks, cut out of the footage, through the part of a shot in which a picture is put behind them."""
    src: Path
    seek_at: int
    filters: Callable[[int, int], str]   # given the numbers of its footage and matte inputs
    where: str                           # the options of the overlay that lays it
    matte: Path
    matte_from: int


@dataclass(frozen=True)
class _Stand:
    """Where whoever talks stands in front of an insert, or the part of one that is in a shot."""
    src: Path
    first: int                 # the footage they are cut out of: for as much of the insert as is in the whole shot
    frames: int
    place: Optional[Place]     # None: where they are without it
    slide: Optional[Tuple[int, int]] = None   # the x they come from, and how many frames ago they left it

    def xs(self) -> Tuple[int, ...]:
        return (self.place.x, *([self.slide[0]] if self.slide else []))

    def where(self, start: int, size: Tuple[int, int], fmt: Format) -> str:
        """The options of the overlay that lays them, from frame `start` on: `size` is the footage's own."""
        if not self.place:
            return "(W-w)/2:(H-h)/2"
        _, (x, y, _, _) = _in_view(size, self.place, self.xs(), fmt)
        x, y = x + self.place.x, y + self.place.y
        if not self.slide:
            return f"{x}:{y}"
        came, over = self.slide   # fast at first. By t: n may be a frame ahead
        gone = f"(t*{fmt.fps}{over - start:+d})/{round_half_up(SLIDE * fmt.fps)}"
        return f"x='{x}{came - self.place.x:+d}*pow(1-clip({gone},0,1),3)':y={y}"


def _stand(insert: Insert, on: Panel, first: int, frames: int, size: Tuple[int, int],
           person: Tuple[float, float, float, float], fmt: Format) -> _Stand:
    """For an insert "behind" the people of the footage `on`, of which `first` and `frames` are cut out."""
    if insert.spot == "large":
        return _Stand(on.src, first, frames, None)
    place = stand(fmt, size, person, insert.spot)
    slide = None
    if insert.came and insert.since < round_half_up(SLIDE * fmt.fps):
        slide = stand(fmt, size, person, insert.came).x, insert.since
    return _Stand(on.src, first, frames, place, slide)


def _matte_input(matte: Path, first: int, fps: int) -> List[str]:
    # half a frame early, as the matte's times are rounded to the millisecond
    seek = ["-ss", f"{(first - 0.5) / fps:.6f}"] if first else []
    return [*seek, "-format_whitelist", "matroska", "-i", str(matte)]


def _views(views: Sequence[_View], lasts: Mapping[Path, float], fmt: Format, hidden: Sequence[Insert],
           copied: bool) -> Tuple[List[str], int, str]:
    """
    (ffmpeg inputs, how many they are, filter graph that ends in [v0]) for what a shot shows under everything else:
    its own picture, or panels, the later ones over the first. A corner panel is not drawn while `hidden`, the corner
    B-roll, is up.
    """
    inputs: List[str] = []
    chains = []
    used = len(views)   # the footage comes first, then the mattes and what goes behind
    extra: List[str] = []
    for n, view in enumerate(views):
        source, retime = footage_input(view.src, view.seek_at, fmt.fps, lasts[view.src], copied)
        inputs += source
        matte = still = 0
        if view.matte:
            matte, used = used, used + 1
            extra += _matte_input(view.matte, view.matte_from, fmt.fps)
        if view.still:
            still, used = used, used + 1
            extra += ["-f", "image2", "-pattern_type", "none", "-framerate", str(fmt.fps), "-i", str(view.still)]
        # an untagged picture would have the images converted with the wrong colour matrix: the reel is written as
        # bt709, so it is called that here (one with another matrix has been converted by now)
        chains.append(f"[{n}:v:0]{retime}{view.filters(matte, still)},setparams=colorspace=bt709")
    inputs += extra
    if len(views) == 1:
        return inputs, used, f"{chains[0]}[v0]"
    graph = ";".join(f"{chain}[p{n}]" for n, chain in enumerate(chains))
    graph += f";[p0]pad={fmt.width}:{fmt.height}:0:0[c0]"
    for n, view in enumerate(views[1:], 1):
        x, y, width, height = view.box
        off = ""
        if hidden and width < fmt.width and height < fmt.height:
            spans = "+".join(f"between(n,{i.start},{i.start + i.frames - 1})" for i in hidden)
            off = f":enable='not({spans})'"
        graph += f";[c{n - 1}][p{n}]overlay={x}:{y}{off},format=yuv420p[c{n}]"
    return inputs, used, graph + f";[c{len(views) - 1}]null[v0]"


def _encode(shot: Shot, fmt: Format, views: Sequence[_View], lasts: Mapping[Path, float], fit: str,
            under: Sequence[Tuple[Insert, Optional[_Source], Optional[_Front]]], tracks: Sequence[Track],
            output: Path, encoders: _Encoders) -> None:
    """
    `under` are the shot's B-roll, lowest first, each with what is known of it (None: a still picture) and who stands in
    front of it. Without `views` the lowest is the picture that the rest is laid on.
    """
    fps = fmt.fps
    # one MPEG-TS video puts -copyts on the whole command
    copied = any(ts_start(src) is not None
                 for src in [part.src for part in (*views, *(front for *_, front in under if front))] +
                 [insert.src for insert, source, _ in under if source])
    # n counts the inputs, and layer what has been laid over the first picture
    inputs, n, chains, layer = [], 0, [], 0
    if views:
        inputs, n, graph = _views(views, lasts, fmt, [insert for insert, *_ in under if insert.placement == "corner"], copied)
        chains.append(graph)
    temporary: List[Path] = []
    try:
        for insert, source, front in under:
            if source:
                options_in, chain, (x, y) = _video_insert(n, insert, source, fmt, fit, copied)
            else:
                still = output.with_name(f"{output.stem}.{n}.png")
                temporary.append(still)
                image, (x, y) = _still(insert, fmt, fit)
                with replacing(still) as part:
                    image.save(part, compress_level=1)
                options_in = ["-f", "image2", "-pattern_type", "none", "-loop", "1", "-framerate", str(fps),
                              "-i", str(still)]
                # ffmpeg places a picture's colour samples as the footage under it has them. The lowest has none under it:
                # it gets them where nearly all footage does, to the left
                left = "" if n else ":out_h_chr_pos=0:out_v_chr_pos=128"
                chain = (f"[{n}:v]trim=end_frame={insert.frames},scale=out_color_matrix=bt709:out_range=tv{left},"
                         f"format=yuva420p,setpts=PTS+{insert.start}[i{n}]")
            inputs += options_in
            chains.append(chain)
            chains.append(f"[v{layer}][i{n}]overlay={x}:{y}:eof_action=pass,format=yuv420p[v{layer + 1}]" if n else
                          f"[i{n}]format=yuv420p,setparams=colorspace=bt709[v{layer + 1}]")
            n, layer = n + 1, layer + 1
            if front:
                options_in, retime = footage_input(front.src, front.seek_at, fps, lasts[front.src], copied)
                inputs += options_in + _matte_input(front.matte, front.matte_from, fps)
                chains.append(f"[{n}:v:0]{retime}{front.filters(n, n + 1)},setpts=PTS+{insert.start}[p{n}]")
                chains.append(f"[v{layer}][p{n}]overlay={front.where}:eof_action=pass,format=yuv420p[v{layer + 1}]")
                n, layer = n + 2, layer + 1
        for track in tracks:
            listing, blank = (output.with_name(f"{output.stem}.{n}.{kind}") for kind in ("txt", "png"))
            temporary += [listing, blank]
            try:
                with Image.open(track.items[0][2], formats=("PNG",)) as first:
                    size = first.size
            except OSError:
                raise RuntimeError(f"a saved caption or title in {CACHE} is damaged: delete the {CACHE} folder in the "
                                   "project folder and run the command again")
            with replacing(blank) as part:
                Image.new("RGBA", size).save(part)
            _image_list(track, shot.frames, fps, blank, listing)
            inputs += ["-f", "concat", "-safe", "0", "-i", str(listing)]
            chains.append(f"[{n}:v]scale=out_color_matrix=bt709:out_range=tv,format=yuva420p[o{n}]")
            chains.append(f"[v{layer}][o{n}]overlay={track.x}:{track.y},format=yuv420p[v{layer + 1}]")
            n, layer = n + 1, layer + 1
        # ffmpeg 9 writes into the file what the frames say, and older ones what the options say
        chains.append(f"[v{layer}]setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709[out]")
        with replacing(output) as part:
            progress = encoders.run(["ffmpeg", "-y", "-v", "error", "-progress", "pipe:1",
                                     "-filter_complex_threads", str(FILTER_THREADS),
                                     *inputs,
                                     "-filter_complex", ";".join(chains), "-map", "[out]", "-an",
                                     # not the clip's place, date or title: the shot may be sent on with the folder
                                     "-map_metadata", "-1", "-map_chapters", "-1",
                                     "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-threads", str(ENCODE_THREADS),
                                     "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
                                     # both: each file's length is joined onto the next, and by default the file's is
                                     # written to the millisecond, which adds up over many shots
                                     "-video_track_timescale", "30000", "-movie_timescale", "30000", str(part)])
            made = int(progress.rsplit("frame=", 1)[1].split()[0]) if "frame=" in progress else 0
            if made != shot.frames:   # joining it would put everything after it out of step with the sound
                raise RuntimeError(f"{shot.src.name}: encoded {made} frames where {shot.frames} were planned")
    finally:
        for path in temporary:
            path.unlink(missing_ok=True)


def render_picture(shots: Sequence[Shot], fmt: Format, fit: str, cache: Path,
                   crops: Mapping[object, str] = {}, say: Callable[[str], None] = print,
                   tracks: Sequence[Track] = (), inserts: Sequence[Insert] = (),
                   avoid: Sequence[Tuple[int, int, int]] = (), behind: Optional[Backdrop] = None,
                   cutout: Optional[Cutout] = None) -> Path:
    """
    The shots, in order, as one silent mp4 inside `cache`. `fit` is "crop" or "blur"; `crops` gives an ffmpeg crop
    to apply to a shot before it is fitted; `inserts` are B-roll laid over it, in the order of PLACEMENTS, and
    `tracks` are drawn over those. `crops` is keyed by the shot, or by (shot, panel number) for a shot with panels;
    a corner panel keeps off the strips in `avoid`. Each shot gets only its own part of a track or an insert, so it
    is not encoded again when they change elsewhere. `behind` replaces the background of the footage, not of B-roll.
    `cutout` has the people who stand in front of a picture put "behind" them; without them it is as a "full" one.
    Shots in the cache that this render does not use are deleted.
    """
    cache.mkdir(parents=True, exist_ok=True)
    colours = {src: _to_bt709(_probe(src, "stream=pix_fmt,color_space,color_transfer")["streams"][0], cache)
               for src in {part.src for shot in shots for part in (shot.panels or (shot,))}}
    inserts = sorted(inserts, key=lambda insert: PLACEMENTS.index(insert.placement))   # keeps the order within each
    files: List[Path] = []
    missing = {}
    stills: dict = {}   # what goes behind, drawn once for each size it is needed at
    people = {}         # who can stand in front of a picture: (size of the footage, where in it they are), by clip
    for src in {src for src, _, _ in standing(shots, inserts)} if cutout else ():
        person = cutout.box(src)
        if person:
            people[src] = footage_size(src), person
    behinds = [insert for insert in inserts if insert.placement == "behind"]
    # (shot, frames into it, the frames to encode) of each file: a shot with much B-roll is several, so that no
    # encode has too many inputs. Only the picture is cut there: the matte and the crop are still the shot's.
    jobs = []
    at = 0   # where the shot starts in the reel, in frames
    for shot in shots:
        on = _alone(shot)
        for since, end in _stretches(shot.frames, _part(inserts, at, shot.frames), on is not None and on.src in people):
            panels = tuple(replace(panel, start=panel.start + since) for panel in shot.panels)
            jobs.append((shot, since, replace(shot, start=shot.start + since, frames=end - since, panels=panels),
                         at + since))
        at += shot.frames
    for whole, since, shot, at in jobs:
        over = [part for part in (_slice(track, at, shot.frames) for track in tracks) if part.items]
        under = _part(inserts, at, shot.frames)   # timed from the start of what is encoded
        drawn = [(t.x, t.y, [(start, length, png.name) for start, length, png in t.items]) for t in over]
        on = _alone(whole)
        stands: List[Optional[_Stand]] = [None] * len(under)   # who stands in front of each of them
        for n, insert in enumerate(under):
            if insert.placement == "behind" and on and on.src in people:
                # the matte is of the whole shot's part, whatever stretches it is encoded in
                part = next(part for part in _part(behinds, at - since, whole.frames)
                            if part.start <= since + insert.start < part.start + part.frames)
                stands[n] = _stand(insert, on, on.start + part.start, part.frames, *people[on.src], fmt)
        under = [insert if stood else _in_full(insert) for insert, stood in zip(under, stands)]
        # the B-roll file's size and time, so that another one put under its name is noticed
        laid = [(i, i.src.stat().st_size, i.src.stat().st_mtime_ns, *([i.spot, POPUP_LOOK] if i.placement == "popup" else []),
                 *([i.spot, BEHIND_LOOK, cutout.made_with, stood] if stood else []))
                for i, stood in zip(under, stands)]
        seen = []   # (footage, first frame, box, crop) of each thing on screen
        for n, part in enumerate(shot.panels or (shot,)):
            key = (whole, n) if shot.panels else whole
            box = panel_box(fmt, part.rect, avoid) if shot.panels else (0, 0, fmt.width, fmt.height)
            seen.append((part.src, part.start, box, crops.get(key, "")))
        # panels with their files' size and time, so that another camera file under the same name is noticed
        panels = [(str(src), src.stat().st_size, src.stat().st_mtime_ns, *rest) for src, *rest in seen] \
            if shot.panels else []
        crop = "" if shot.panels else seen[0][3]
        filmed = [src for src, *_ in seen] + [i.src for i in under if i.src.suffix.lower() not in media.PICTURE_SUFFIXES]
        # MPEG-TS beside another format used to start that one in the wrong place: such a shot is made again
        mixed = len({ts_start(src) is None for src in filmed}) > 1
        name = cache_name("shot", shot.src, VERSION, shot.start, shot.frames, fmt, fit, crop, drawn,
                          *([laid] if laid else []), *([panels] if panels else []),
                          *([behind.made_with] if behind else []), *(["own clocks"] if mixed else []),
                          *([(since, whole.frames)] if shot.frames < whole.frames else []))
        path = cache / f"{name}.mp4"
        files.append(path)
        if not cached(path):
            fronts: List[Optional[_Front]] = []
            for n, (insert, stood) in enumerate(zip(under, stands)):
                matte = cutout.matte(stood.src, stood.first, stood.frames) if stood else None
                if matte is None:
                    under[n] = _in_full(insert)
                    fronts.append(None)
                    continue
                src, first, _, crop = seen[0]
                first += insert.start
                seek_at = seek_frame(keyframes(src), first, fmt.fps)
                decoded = trimmed(insert.frames, fmt.fps, first - seek_at) + colours[src]
                size, _ = people[src]
                if stood.place:
                    filters = partial(_stood, decoded=decoded, frames=insert.frames, fmt=fmt, size=size, place=stood.place,
                                      xs=stood.xs())
                else:
                    filters = partial(_lifted_out, decoded=decoded, frames=insert.frames, fmt=fmt, fit=fit, crop=crop,
                                      since=since + insert.start, size=size)
                fronts.append(_Front(src, seek_at, filters, stood.where(insert.start, size, fmt), matte, first - stood.first))
            # nothing of the footage is seen under a picture that someone stands in front of: it is not read for that
            hidden = bool(fronts and fronts[0]) and under[0].frames == shot.frames
            views = []
            for i, (src, first, box, crop) in enumerate([] if hidden else seen):
                seek_at = seek_frame(keyframes(src), first, fmt.fps)
                space = Format(box[2], box[3], fmt.fps)
                decoded = trimmed(shot.frames, fmt.fps, first - seek_at) + colours[src]
                matte = behind.matte(src, first - since, whole.frames) if behind else None
                if matte is None:
                    plain = f"{','.join(decoded)},{_shaped(space, fit, crop, since)}"
                    views.append(_View(src, seek_at, lambda *_, plain=plain: plain, box))
                    continue
                still = None
                if behind.look != "blur":
                    still = stills.get(box[2:])
                    if still is None:
                        still = stills[box[2:]] = cache / f"behind-{box[2]}x{box[3]}.png"
                        with replacing(still) as part:
                            _behind_still(behind.look, box[2:]).save(part, compress_level=1)
                replaced = partial(_replaced, i, decoded, shot.frames, space, fit, crop, since, behind.look, footage_size(src))
                views.append(_View(src, seek_at, replaced, box, matte, still, since))
            missing[path] = (shot, views, under, over, fronts)

    videos = {i.src for job in missing.values() for i in job[2] if i.src.suffix.lower() not in media.PICTURE_SUFFIXES}
    sources_of = {src: _source(src, cache) for src in videos}
    ends = {src: last_frame_time(src) for src in {part.src for _, views, _, _, fronts in missing.values()
                                                  for part in (*views, *filter(None, fronts))}}
    encoders = _Encoders()
    with ThreadPoolExecutor(max_workers=max(1, (os.cpu_count() or 1) // CORES_PER_ENCODE)) as pool:
        try:
            running = {pool.submit(_encode, shot, fmt, views, ends, fit,
                                   [(i, sources_of.get(i.src), front) for i, front in zip(under, fronts)],
                                   over, path, encoders): shot
                       for path, (shot, views, under, over, fronts) in missing.items()}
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
    listing.unlink()   # it holds full paths, which say whose computer this is

    for made in (*stills.values(), *cache.glob("hdr-*.cube")):
        made.unlink(missing_ok=True)
    for old in set(cache.glob("shot-*.*")) - set(files):   # not a short's folder, which has no dot
        old.unlink()
    return picture
