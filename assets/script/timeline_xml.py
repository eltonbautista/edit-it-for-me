"""
timeline_xml.py - the edit as a Final Cut 7 XML timeline (xmeml version 5), for Premiere and DaVinci Resolve.

It lists the same shots the reel was rendered from: which file, which frames of it and where they go. How a picture
is shown (crop, faces, looks, background, captions) is not carried.

Every clip item counts in the reel's frames, whatever its file's own rate is, so one shot ends on the frame where the
next begins. The file says its own rate, length and timecode; "in" and "out" count from the file's first frame.
https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/FinalCutPro_XML/
"""
import json
import math
import os
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional, Sequence, Tuple
from urllib.parse import quote

import media
import reel_maker
from layers import Placed
from render import PLACEMENTS, Format, Insert, Shot, display_size, replacing, round_half_up

HEADER = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n'
NTSC_BASES = (24, 30, 48, 60, 120)   # the rates that also come as 1000/1001 of themselves
FASTEST = 480   # no camera or screen is faster
SAMPLE_RATE = 48000                  # of the reel's sound (soundtrack.py)


@dataclass(frozen=True)
class _Source:
    """What an editor has to be told about one file."""
    path: str
    width: int                  # as shown
    height: int
    base: int                   # its frame rate, as xmeml says it: a whole number,
    ntsc: bool                  # and whether that is slowed by 1000/1001
    seconds: Optional[float]    # None: a still picture
    channels: int               # of its first sound stream; 0: no sound
    samplerate: int
    timecode: str               # of its first frame; "": it has none


@dataclass(eq=False)   # each clip is itself, however alike two are
class _Clip:
    """A clip item: `frames` reel frames from `start` of a file, from its frame `into` (in reel frames too)."""
    source: _Source
    start: int
    frames: int
    into: int
    enabled: bool = True
    channel: int = 0                                  # of the file's sound; 0: this is picture
    links: List["_Clip"] = field(default_factory=list)
    id: str = ""


def _rate_of(text: str) -> float:
    """ffprobe's "30000/1001"; 0 when it does not say."""
    top, _, bottom = text.partition("/")
    try:
        return int(top) / int(bottom or 1)
    except (ValueError, ZeroDivisionError):
        return 0.0


def _probe(path: Path, fps: int) -> _Source:
    name = os.path.abspath(path)
    if path.suffix.lower() in media.PICTURE_SUFFIXES:
        width, height = media.picture(path).size
        return _Source(name, width, height, fps, False, None, 0, 0, "")
    data = json.loads(reel_maker.run(
        ["ffprobe", "-v", "error", "-format_whitelist", media.FORMATS, "-show_entries",
         "format=duration:format_tags=timecode:stream=codec_type,width,height,duration,avg_frame_rate,r_frame_rate,"
         "channels,sample_rate:stream_tags=timecode:stream_side_data=rotation", "-of", "json", name]).stdout)
    streams = data["streams"]
    picture = next(s for s in streams if s["codec_type"] == "video")
    sound = next((s for s in streams if s["codec_type"] == "audio"), {})
    # the average, which for a variable rate is the nearest there is to one. A WebM may give none, and then 1000, which
    # is how finely its times are counted
    rates = (_rate_of(picture.get(key, "")) for key in ("avg_frame_rate", "r_frame_rate"))
    rate = next((r for r in rates if 0 < r <= FASTEST), fps)
    base = max(1, round_half_up(rate))
    ntsc = base in NTSC_BASES and abs(rate - base * 1000 / 1001) < 0.01
    codes = [each.get("tags", {}).get("timecode") for each in (data["format"], picture, *streams)]
    return _Source(name, *display_size(picture), base, ntsc,
                   float(picture.get("duration") or data["format"].get("duration") or media.length(path)),
                   int(sound.get("channels", 0)), int(sound.get("sample_rate", 0)), next(filter(None, codes), ""))


def _timecode(text: str, base: int) -> Tuple[str, int, bool]:
    """(timecode, the frame it stands for, drop frame). Drop frame skips numbers, not frames: 2 a minute at 30."""
    found = re.fullmatch(r"(\d\d):(\d\d):(\d\d)([:;.])(\d\d)", text)
    if not found:
        return "00:00:00:00", 0, False
    hours, minutes, seconds, frames = (int(found[n]) for n in (1, 2, 3, 5))
    drop = found[4] != ":"
    frame = (hours * 3600 + minutes * 60 + seconds) * base + frames
    if drop:
        whole = hours * 60 + minutes
        frame -= base // 30 * 2 * (whole - whole // 10)
    return text, frame, drop


def _clean(text: str) -> str:
    """Without what XML can't hold: control characters, and the halves of characters a file name can have."""
    return "".join(c for c in text if " " <= c <= "\ud7ff" or "\ue000" <= c <= "\ufffd" or c >= "\U00010000")


def _add(parent: ET.Element, tag: str, text: object = None) -> ET.Element:
    element = ET.SubElement(parent, tag)
    if text is not None:
        element.text = str(text)
    return element


def _add_rate(parent: ET.Element, base: int, ntsc: bool = False) -> None:
    rate = _add(parent, "rate")
    _add(rate, "timebase", base)
    _add(rate, "ntsc", "TRUE" if ntsc else "FALSE")


def _add_file(item: ET.Element, source: _Source, file_id: str, fps: int, furthest: int) -> None:
    """The whole description of a file. `furthest` is the last reel frame of it that a clip plays to."""
    file = ET.SubElement(item, "file", id=file_id)
    _add(file, "name", _clean(os.path.basename(source.path)))
    _add(file, "pathurl", "file://localhost" + quote(os.fsencode(source.path)))
    _add_rate(file, source.base, source.ntsc)
    rate = source.base * 1000 / 1001 if source.ntsc else source.base
    _add(file, "duration", max(round_half_up((source.seconds or 0) * rate), math.ceil(furthest * rate / fps - 1e-6)))
    if source.seconds is not None:
        string, frame, drop = _timecode(source.timecode, source.base)
        timecode = _add(file, "timecode")
        _add_rate(timecode, source.base, source.ntsc)
        _add(timecode, "string", string)
        _add(timecode, "frame", frame)
        _add(timecode, "displayformat", "DF" if drop else "NDF")
    holds = _add(file, "media")
    size = _add(_add(holds, "video"), "samplecharacteristics")
    _add(size, "width", source.width)
    _add(size, "height", source.height)
    if source.channels:
        audio = _add(holds, "audio")
        heard = _add(audio, "samplecharacteristics")
        _add(heard, "depth", 16)
        _add(heard, "samplerate", source.samplerate)
        _add(audio, "channelcount", source.channels)


def write(shots: Sequence[Shot], fmt: Format, titles: Sequence[Placed], output: Path,
          inserts: Sequence[Insert] = ()) -> None:
    """
    Writes `shots`, as rendered, to `output`. The first video track is what fills the frame and its sound is linked to
    it; over that are the second pictures of splits and corners, then a track for each kind of B-roll. What the reel
    shows in only part of the frame, or behind whoever talks, starts switched off, as it would cover the rest until it
    is sized. `titles` become markers.
    """
    found: dict = {}

    def source(path: Path) -> _Source:
        if path not in found:
            found[path] = _probe(path, fmt.fps)
        return found[path]

    main: List[_Clip] = []
    second: List[_Clip] = []
    sound: Tuple[List[_Clip], List[_Clip]] = ([], [])
    at = 0
    for shot in shots:
        first, *others = shot.panels or (shot,)
        pictured = _Clip(source(first.src), at, shot.frames, first.start)
        main.append(pictured)
        second += [_Clip(source(part.src), at, shot.frames, part.start, enabled=False) for part in others]
        heard = source(shot.src)   # the sound is the shot's own, whichever camera is on screen
        together = [pictured]
        for channel, track in enumerate(sound[:heard.channels], 1):
            track.append(_Clip(heard, at, shot.frames, shot.start, channel=channel))
            together.append(track[-1])
        if len(together) > 1:
            for clip in together:
                clip.links = together
        at += shot.frames

    broll: dict = {placement: [] for placement in PLACEMENTS}
    for insert in inserts:
        shown = source(insert.src)
        into, frames = 0, insert.frames
        if shown.seconds is not None:   # the reel holds a video's last frame; a timeline can only end there
            into = insert.src_start
            frames = min(frames, round_half_up(shown.seconds * fmt.fps) - into)
        if frames > 0:
            broll[insert.placement].append(_Clip(shown, insert.start, frames, into,
                                                 enabled=insert.placement == "full"))

    video = [track for track in (main, second, *broll.values()) if track]
    audio = [track for track in sound if track]
    place = {}   # each clip's (kind, track number, number in the track), counted from 1
    for kind, tracks in (("video", video), ("audio", audio)):
        for n, track in enumerate(tracks, 1):
            for m, clip in enumerate(track, 1):
                place[clip] = (kind, n, m)
                clip.id = f"clipitem-{len(place)}"
    furthest: dict = {}
    for clip in place:
        furthest[clip.source] = max(furthest.get(clip.source, 0), clip.into + clip.frames)
    file_ids: dict = {}

    root = ET.Element("xmeml", version="5")
    sequence = _add(root, "sequence")
    _add(sequence, "name", _clean(output.name.split(".")[0]))
    _add(sequence, "duration", at)
    _add_rate(sequence, fmt.fps)
    timecode = _add(sequence, "timecode")
    _add_rate(timecode, fmt.fps)
    _add(timecode, "string", "00:00:00:00")
    _add(timecode, "frame", 0)
    _add(timecode, "displayformat", "NDF")
    holds = _add(sequence, "media")

    def add_clips(parent: ET.Element, track: Sequence[_Clip]) -> None:
        for clip in track:
            item = ET.SubElement(parent, "clipitem", id=clip.id)
            _add(item, "name", _clean(os.path.basename(clip.source.path)))
            _add(item, "enabled", "TRUE" if clip.enabled else "FALSE")
            length = round_half_up((clip.source.seconds or 0) * fmt.fps)
            _add(item, "duration", max(length, furthest[clip.source]))
            _add_rate(item, fmt.fps)
            _add(item, "start", clip.start)
            _add(item, "end", clip.start + clip.frames)
            _add(item, "in", clip.into)
            _add(item, "out", clip.into + clip.frames)
            if clip.source in file_ids:
                ET.SubElement(item, "file", id=file_ids[clip.source])
            else:
                file_ids[clip.source] = f"file-{len(file_ids) + 1}"
                _add_file(item, clip.source, file_ids[clip.source], fmt.fps, furthest[clip.source])
            if clip.channel:
                track_of = _add(item, "sourcetrack")
                _add(track_of, "mediatype", "audio")
                _add(track_of, "trackindex", clip.channel)
            for other in clip.links:
                kind, number, index = place[other]
                link = _add(item, "link")
                _add(link, "linkclipref", other.id)
                _add(link, "mediatype", kind)
                _add(link, "trackindex", number)
                _add(link, "clipindex", index)
                if kind == "audio":
                    _add(link, "groupindex", 1)

    picture = _add(holds, "video")
    size = _add(_add(picture, "format"), "samplecharacteristics")
    _add_rate(size, fmt.fps)
    _add(size, "width", fmt.width)
    _add(size, "height", fmt.height)
    _add(size, "pixelaspectratio", "square")
    for track in video:
        add_clips(_add(picture, "track"), track)

    heard_in = _add(holds, "audio")
    quality = _add(_add(heard_in, "format"), "samplecharacteristics")
    _add(quality, "depth", 16)
    _add(quality, "samplerate", SAMPLE_RATE)
    for n, track in enumerate(audio, 1):
        element = _add(heard_in, "track")
        add_clips(element, track)
        _add(element, "outputchannelindex", n)

    for title in titles:
        marker = _add(sequence, "marker")
        for tag, key in (("name", "text"), ("comment", "subtitle")):
            _add(marker, tag, _clean(" ".join((title.layer.get(key) or "").split())))
        _add(marker, "in", title.start)
        _add(marker, "out", title.start + title.frames)

    ET.indent(root)
    with replacing(output) as part:
        part.write_text(HEADER + ET.tostring(root, encoding="unicode") + "\n", encoding="utf-8")
