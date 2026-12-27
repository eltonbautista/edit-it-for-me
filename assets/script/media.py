"""
media.py - which files ffmpeg may be given.

A project can come from someone else, and its files are read on this machine. Only formats that hold their own
picture and sound are opened: a playlist (HLS, ffconcat, DASH), whatever its name, can point at any file there is.
"""
import io
import json
import math
import re
import subprocess
from dataclasses import replace
from functools import lru_cache
from pathlib import Path
from typing import IO, Callable, Iterable, List, Optional, Sequence, Tuple, Union

from PIL import Image, ImageCms, ImageOps

import reel_maker
import settings

FORMATS = "mov,matroska,avi,mpegts,mp3,wav,flac,ogg,aac,aiff,caf"
# still pictures are opened by Pillow only, and only as what these names say; never SVG, which can name other files
PICTURE_SUFFIXES = (".png", ".jpg", ".jpeg", ".webp")
PICTURE_FORMATS = ("PNG", "JPEG", "WEBP")
MAX_PIXELS = 50_000_000   # a 48 megapixel phone photo fits; decoding takes 4 bytes a pixel
# what the scripts themselves make beside the clips: the reel, one kept aside (reel.py), narrated or captioned copies
RENDERS = re.compile(r"reel(_before\d*|_narrated(\.part)?|_captioned)?\.mp4")


def picture(path: Union[Path, IO[bytes]]) -> Image.Image:
    """
    A still picture as it is meant to be seen: the way up its camera held it, in sRGB, with any see-through parts.
    Raises ValueError saying what is wrong with it.
    """
    broken = "is not a picture that can be used. It may be damaged, or not what its name says."
    huge = f"is too large: pictures can have up to {MAX_PIXELS // 1_000_000} million pixels"
    try:
        with Image.open(path, formats=PICTURE_FORMATS) as opened:
            large = opened.width * opened.height > MAX_PIXELS   # before anything is decoded
            if not large:
                found = ImageOps.exif_transpose(opened)   # loads it
    except Image.DecompressionBombError:
        large = True
    except (OSError, SyntaxError, ValueError):
        raise ValueError(broken)
    if large:
        raise ValueError(huge)
    profile = found.info.get("icc_profile")
    if found.mode.startswith("I"):   # 16 bits a sample, which converting would clip to white
        found = found.point(lambda value: value * (1 / 256)).convert("L")
    if profile and found.mode in ("RGB", "RGBA", "CMYK"):   # a phone photo's wide colours, a print file's inks
        try:
            found = ImageCms.profileToProfile(found, ImageCms.ImageCmsProfile(io.BytesIO(profile)),
                                              ImageCms.createProfile("sRGB"),
                                              outputMode="RGB" if found.mode == "CMYK" else found.mode)
        except (ImageCms.PyCMSError, OSError, ValueError):
            pass   # a profile that can't be read: the numbers are used as they are
    if found.mode == "CMYK":
        found = found.convert("RGB")
    return found.convert("RGBA")


def streams(path: Path) -> Optional[List[str]]:
    """The kinds of stream ("video", "audio") in the file, or None when it is not one that may be opened."""
    out = subprocess.run(["ffprobe", "-v", "error", "-format_whitelist", FORMATS, "-show_entries", "stream=codec_type",
                          "-of", "json", "-i", str(path)], capture_output=True, text=True)
    if out.returncode:
        return None
    return [stream.get("codec_type") for stream in json.loads(out.stdout).get("streams", [])]


@lru_cache(maxsize=None)
def _length(path: str, size: int, mtime: int) -> float:
    def ask(*entries: str) -> dict:
        out = subprocess.run(["ffprobe", "-v", "error", "-format_whitelist", FORMATS, *entries, "-of", "json", "-i", path],
                             capture_output=True, text=True)
        return {} if out.returncode else json.loads(out.stdout)

    told = float(ask("-show_entries", "format=duration").get("format", {}).get("duration", 0))
    if told > 0:
        return told
    for near_end in (["-read_intervals", "999999"], []):   # seek to the last keyframe; if that finds nothing, read it all
        found = ask(*near_end, "-show_entries", "packet=pts_time,duration_time:format=start_time")
        ends = [float(p["pts_time"]) + float(p.get("duration_time", 0)) for p in found.get("packets", []) if "pts_time" in p]
        if ends:
            return max(ends) - float(found.get("format", {}).get("start_time", 0))
    return 0.0


def length(path: Path) -> float:
    """
    How many seconds the file plays for; 0 when that can't be told. A browser's WebM recording does not say, so there
    the last packets' own times are read (nothing is decoded), once until the file changes.
    """
    stat = path.stat()
    return _length(str(path), stat.st_size, stat.st_mtime_ns)


def _probe_with_length(probe: Callable[[Path], reel_maker.ClipInfo]) -> Callable[[Path], reel_maker.ClipInfo]:
    @lru_cache(maxsize=None)   # one that fails is not kept, so it is tried again
    def once(path: Path, size: int, mtime: int) -> reel_maker.ClipInfo:
        info = probe(path)
        return info if info.duration > 0 else replace(info, duration=length(path))

    def told(path: Path) -> reel_maker.ClipInfo:
        """Asked once a file until it changes: a render asks for every cut of it. The answer is shared, not to be changed."""
        stat = path.stat()
        return once(path, stat.st_size, stat.st_mtime_ns)

    return told


# reel_maker.py, which is not to be changed, reads a file without a length as 0 s long and can cut nothing from it
reel_maker.probe = _probe_with_length(reel_maker.probe)


def check(folder: Path, named: Iterable[Tuple[str, str]]) -> None:
    """
    Stops if a (name, where it is named) leads out of the folder or is not a media file. A file that is not there
    is left for the caller to report.
    """
    files = {}
    for name, where in named:   # every name is looked at before any file is opened
        files.setdefault(settings.inside(folder, name, where), (name, where))
    for path, (name, where) in files.items():
        if path.is_file() and streams(path) is None:
            raise SystemExit(f"{where}: {name} is not a video or sound file that can be used. It may be damaged, "
                             "or a playlist.")


def cut_names(cuts_file: Path) -> List[Tuple[str, str]]:
    """
    What cuts.txt names, as (name, where) for check(): reel_maker opens the files itself, so its lines are read here
    first, the way it reads them. Stops on times no cut can have.
    """
    named = []
    for n, line in enumerate(cuts_file.read_text(encoding="utf-8").splitlines(), 1):
        parts = line.strip().rsplit(maxsplit=2)
        if len(parts) != 3 or parts[0].startswith("#"):
            continue
        try:
            times = [reel_maker.parse_time(part) for part in parts[1:]]
        except ValueError:
            times = []   # reel_maker says it cannot read them
        if any(time is not None and not 0 <= time < math.inf for time in times):
            raise SystemExit(f"cuts.txt line {n}: times are counted from the start of the clip, so they can't be "
                             f"negative or endless: {line.strip()}")
        named.append((parts[0], f"cuts.txt line {n}"))
    return named


def footage(folder: Path, exclude: Sequence[str] = ()) -> List[Path]:
    """
    The clips in the folder, by name: not hidden files, not renders, not the names in `exclude`, and not an empty file,
    which is a recording going on.
    """
    return sorted(f for f in folder.iterdir()
                  if f.is_file() and f.suffix.lower() in reel_maker.VIDEO_EXTS and not f.name.startswith(".")
                  and not RENDERS.fullmatch(f.name) and f.name not in exclude
                  and f.stat().st_size)


def playable(clips: Sequence[Path], say: Callable[[str], None]) -> List[Path]:
    """The clips of a folder that a first cut or a summary can use; says why it leaves each of the others out."""
    for clip in clips:   # every name is looked at before any file is opened
        settings.inside(clip.parent, clip.name, "a clip in the folder")
    out = []
    for clip in clips:
        if clip.name.startswith("#") or clip.name[0].isspace():
            say(f"Note: left out {clip.name}: cuts.txt can't hold a name that starts with # or a space, so rename the file")
        elif "video" not in (streams(clip) or []):
            say(f"Note: left out {clip.name}: it has no picture, or it is not a video file that can be used")
        else:
            out.append(clip)
    return out
