"""
layers.py - what is laid over the reel, from layers.json: titles, lower thirds and B-roll; and which camera a moment
is to show, when the user has said (angles.py).

A layer sits on a moment of a clip, not of the reel, so it follows that footage when the edit moves it and goes when
it is cut out. The app (or Claude) writes the file; it is only read here. It draws the titles with Pillow, like the
captions, and render.py lays them and the B-roll over the shots they fall in. src/core/layers.ts places them the same way for the app's
preview: change them together.
"""
import hashlib
import json
import os
import posixpath
from dataclasses import dataclass, replace
from functools import partial
from pathlib import Path
from typing import List, Mapping, Optional, Sequence, Tuple

from PIL import Image, ImageDraw

import captions
import cards
import lettering
import media
import reel_maker
import settings
from places import POPUPS, Format, round_half_up
from render import PLACEMENTS, cached, Insert, Shot, Track, replacing, rounded

FILE = "layers.json"
MAX_BYTES = 1_000_000
MAX_LAYERS = 500
MAX_TEXT = settings.TITLE_CHARS   # in a title, and in its second line
MIN_SECONDS = 0.1     # less than this left of a layer at the edge of a cut is not shown
STYLES = ("headline", "lower-third", "hook")
TITLE_PLACES = (("headline", "hook"), ("lower-third",))   # the styles that share a place, so only one of them shows
# where a popup goes, and where whoever talks stands in front of a picture put behind them; the first when none is said
SPOTS = {"popup": tuple(POPUPS), "behind": ("right", "left", "middle", "large")}
MEDIA_SUFFIXES = (*media.PICTURE_SUFFIXES, *reel_maker.VIDEO_EXTS)
RENDERED = "reel.mp4"             # never B-roll: each render would change what the next one is made from

# For each style, the size of each line as a share of the frame's short side and how many characters one holds.
LOOKS = {"headline": ((0.07, 20), (0.04, 32)), "lower-third": ((0.052, 26), (0.036, 36)),
         "hook": ((0.058, 24), (0.04, 32))}
# beside the text and above and below it, as its box has them: shares of the short side
PAD_X = {"headline": 0.025, "lower-third": 0.025, "hook": 0.04}
PAD_Y = {"headline": 0.008, "lower-third": 0.015, "hook": 0.022}
HOOK_SECONDS = 4.0    # how long the opening title stays
HOOK_RADIUS = 0.025   # of its box's corners
COVERED = 0.25        # of a head, hair included: a title at the top that is over more of it than this hides the face
RULE = 0.012          # the accent: how wide the lower third's bar is, how tall the headline's rule
RULE_WIDTH = 0.2      # how long the headline's rule is
GAP = 0.01            # between a title and the captions it moves out of the way of
LINE = 1.25
LOOK = 1              # raise when titles are drawn differently, so cached images are drawn again


@dataclass(frozen=True)
class Placed:
    layer: dict
    start: int      # reel frames
    frames: int
    low: bool = False   # a title that is under the chin of whoever talks instead of near the top


# ---------------------------------------------------------------- reading

def _text(value: object, longest: int) -> bool:
    return isinstance(value, str) and 0 < len(value) <= longest


def _in_folder(name: object) -> bool:
    """A plain name that stays in the project folder. Half a surrogate pair is no name a file can have."""
    if not _text(name, 500) or "\0" in name or any("\ud800" <= ch <= "\udfff" for ch in name):
        return False
    plain = posixpath.normpath(name)
    return not (plain in (".", "..") or plain.startswith(("/", "../")))


def problem(layer: object) -> Optional[str]:
    """What is wrong with a layer, or None. parseLayers in src/store/parse.ts refuses the same ones."""
    if not isinstance(layer, dict):
        return "it is not an object"
    if not _text(layer.get("id"), 100):
        return '"id" must be some text'
    if not _in_folder(layer.get("file")):
        return '"file" must name a clip in the project folder'
    start, end = layer.get("start"), layer.get("end")
    if not (settings.is_number(start) and settings.is_number(end) and 0 <= start < end):
        return '"start" and "end" must be seconds in the clip, the end after the start'
    if not _text(layer.get("kind"), 40):
        return '"kind" must say what it is'
    if layer["kind"] == "title":
        text, subtitle = layer.get("text"), layer.get("subtitle")
        if not (_text(text, MAX_TEXT) and text.strip()):
            return f'"text" must be 1 to {MAX_TEXT} characters'
        if subtitle is not None and not (isinstance(subtitle, str) and len(subtitle) <= MAX_TEXT):
            return f'"subtitle" must be at most {MAX_TEXT} characters, or null'
        if layer.get("style") not in STYLES:
            return f'"style" must be one of {", ".join(STYLES)}'
    if layer["kind"] == "media":
        name, offset = layer.get("media"), layer.get("from")
        if not (_in_folder(name) and name.lower().endswith(MEDIA_SUFFIXES)
                and posixpath.normpath(name).lower() != RENDERED):
            return '"media" must name a video or a .png, .jpg or .webp picture in the project folder'
        if not (settings.is_number(offset) and offset >= 0):
            return '"from" must be seconds into the B-roll, 0 or more'
        placement, spot = layer.get("placement"), layer.get("spot")
        if placement not in PLACEMENTS:
            return f'"placement" must be one of {", ".join(PLACEMENTS)}'
        if placement in SPOTS and spot is not None and spot not in SPOTS[placement]:
            return f'"spot" of a "{placement}" must be one of {", ".join(SPOTS[placement])}, or null'
        if layer.get("card") is not None:
            return cards.problem(layer["card"])
    if layer["kind"] == "angle" and not _in_folder(layer.get("show")):
        return '"show" must be a camera\'s file, "split" or "corner"'
    return None


def load(folder: Path) -> List[dict]:
    """The layers of the project, none when there is no layers.json. Stops, saying why, when it is not valid."""
    path = settings.own_file(folder, FILE)
    if not path.exists():
        return []
    if path.stat().st_size > MAX_BYTES:
        raise SystemExit(f"{FILE} is too big to be a list of layers")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, RecursionError):
        raise SystemExit(f"{FILE} is not valid JSON")
    found = data.get("layers") if isinstance(data, dict) and data.get("version") == 1 else None
    if not isinstance(found, list) or len(found) > MAX_LAYERS:
        raise SystemExit(f'{FILE} must hold "version": 1 and a list of at most {MAX_LAYERS} "layers"')
    ids = set()
    for n, layer in enumerate(found, 1):
        wrong = problem(layer)
        if wrong is None and layer["id"] in ids:
            wrong = '"id" is used twice'
        if wrong:
            raise SystemExit(f"{FILE}: layer {n}: {wrong}")
        ids.add(layer["id"])
        for key in ("file", "media") if layer["kind"] == "media" else ("file",):
            settings.inside(folder, layer[key], f"{FILE}, layer {n}")
    return found


def save(folder: Path, found: Sequence[dict]) -> int:
    """Writes the layers, with what else a later version keeps in the file, and returns the time it has then."""
    path = settings.own_file(folder, FILE)
    rest = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    with replacing(path) as part:
        part.write_text(json.dumps({**rest, "version": 1, "layers": found}, ensure_ascii=False, indent=2) + "\n",
                        encoding="utf-8")
        return part.stat().st_mtime_ns


def is_of(layer: Mapping, clip: str) -> bool:
    """Whether it sits on this clip, however either is written."""
    return os.path.normpath(layer["file"]) == os.path.normpath(clip)


def same_clip(one: Mapping, other: Mapping) -> bool:
    return is_of(one, other["file"])


def shown(found: Sequence[dict], popups: str) -> List[dict]:
    """The layers to draw: without those placed automatically (popups.py) when that is off. They stay in the file."""
    return [layer for layer in found if popups != "off" or layer.get("auto") is not True]


def spot_of(layer: dict) -> str:
    """Where a popup goes, or whoever talks in front of the picture; "" for B-roll that has no such choice."""
    spots = SPOTS.get(layer["placement"])
    return (layer.get("spot") or spots[0]) if spots else ""


def media_names(found: Sequence[dict]) -> List[str]:
    """The B-roll files the layers show, as paths from the project folder: not the cards, which the render draws."""
    return list(dict.fromkeys(posixpath.normpath(layer["media"]) for layer in found
                              if layer["kind"] == "media" and not layer.get("card")))


def not_footage(s: Mapping, found: Sequence[dict]) -> List[str]:
    """
    The names the settings and these layers put to another use than footage: the reference, the song and the voiceover,
    B-roll (laid over the reel, never cut into it) and the other cameras (the same talk as the main one).
    """
    names = [os.path.normpath(s[key]) for key in ("reference", "music", "voiceover") if s.get(key)]
    return names + media_names(found) + [os.path.normpath(angle["file"]) for angle in s.get("angles", [])[1:]]


def check_media(folder: Path, found: Sequence[dict]) -> None:
    """
    Stops, naming the file, if B-roll is missing or can't be used: before anything slow, and before ffmpeg or Pillow
    is given a file a shared project chose. A picture that was placed by itself is looked at by popups.py.
    """
    seen = set()
    for n, layer in enumerate(found, 1):
        if (layer["kind"] != "media" or layer["media"] in seen or layer.get("card")   # the render draws a card
                or layer.get("auto") is True):
            continue
        seen.add(layer["media"])
        check_file(folder, layer["media"], f"{FILE}, layer {n}")


def check_file(folder: Path, name: str, where: str) -> None:
    """Stops, saying `where` it is named, if this is not a picture or video in the folder that can be used."""
    path = settings.inside(folder, name, where)
    if not path.is_file():
        raise SystemExit(f"{where}: {name} is not there")
    if path.suffix.lower() in media.PICTURE_SUFFIXES:
        try:
            media.picture(path)
        except ValueError as err:
            raise SystemExit(f"{where}: {name} {err}")
    elif "video" not in (media.streams(path) or []):
        raise SystemExit(f"{where}: {name} is not a video that can be used. It may be damaged, a playlist, or "
                         "sound only.")


# ---------------------------------------------------------------- where they land

def place(layers: Sequence[dict], shots: Sequence[Shot], fps: int) -> List[Placed]:
    """
    Where each layer shows on the reel. The shots' `src` names each clip as layers do, from the project folder. A
    moment with a word or a pause taken out of it is still one stretch of the reel; footage that is there twice gives
    two.
    """
    out: List[Placed] = []
    for layer in layers:
        name = os.path.normpath(layer["file"])
        first = round_half_up(layer["start"] * fps)
        last = max(first + 1, round_half_up(layer["end"] * fps))
        stretches: List[List[int]] = []   # [first reel frame, the one after, the clip frame it has reached]
        at = 0
        for shot in shots:
            begin, end = max(first, shot.start), min(last, shot.start + shot.frames)
            if begin < end and os.path.normpath(str(shot.src)) == name:
                reel = at + begin - shot.start
                before = stretches[-1] if stretches else None
                if before and before[1] == reel and before[2] <= begin:
                    before[1:] = [reel + end - begin, end]
                else:
                    stretches.append([reel, reel + end - begin, end])
            at += shot.frames
        enough = min(round_half_up(MIN_SECONDS * fps), last - first)
        out += [Placed(layer, start, stop - start) for start, stop, _ in stretches if stop - start >= enough]
    return out


def in_turn(placed: Sequence[Placed]) -> List[Tuple[int, int, Placed]]:
    """
    (first frame, frames, title) for titles that share a place on screen, so never two at once: the latest to start
    is shown, and when it ends the one before comes back.
    """
    edges = sorted({edge for p in placed for edge in (p.start, p.start + p.frames)})
    out: List[Tuple[int, int, Placed]] = []
    for start, end in zip(edges, edges[1:]):
        on = [p for p in placed if p.start <= start < p.start + p.frames]
        if not on:
            continue
        top = sorted(on, key=lambda p: p.start)[-1]   # sorted keeps the file's order for those that start together
        if out and out[-1][2] is top and out[-1][0] + out[-1][1] == start:
            out[-1] = (out[-1][0], end - out[-1][0], top)
        else:
            out.append((start, end - start, top))
    return out


def camera_changes(placed: Sequence[Placed], picks: Mapping[str, int]) -> List[Tuple[int, int, int]]:
    """
    (first frame, frames, what) for the changes of camera the user asked for, never two at once: the latest to start
    wins, as with titles. `picks` says what each "show" stands for; a change it has no entry for is left out.
    """
    mine = [p for p in placed if p.layer["kind"] == "angle" and posixpath.normpath(p.layer["show"]) in picks]
    return [(start, frames, picks[posixpath.normpath(p.layer["show"])]) for start, frames, p in in_turn(mine)]


def _length(short: bool) -> captions.Length:
    return captions.SHORT if short else captions.FULL


def keep_off(placed: Sequence[Placed], fmt: Format, captions_at: Optional[str],
             short: bool = False) -> List[Tuple[int, int, int]]:
    """
    (top, bottom, right) of the text that is drawn low enough for a picture in the corner to meet it: the captions,
    as wide as they can be, and the widest of the lower thirds. `short` is for captions of a few words at a time.
    """
    strips = []
    if captions_at:
        width, height, x, y = captions.band(fmt, captions_at, _length(short))
        strips.append((y, y + height, x + width))
    third = [_lines(p.layer) for p in placed
             if p.layer["kind"] == "title" and p.layer["style"] == "lower-third" and _lines(p.layer)]
    if third:
        short_side = min(fmt.width, fmt.height)
        width, _, x, _ = captions.band(fmt, captions_at or "bottom")
        y = _title_top("lower-third", fmt, captions_at, short)
        widest = max(_measured(lines, "lower-third", short_side)[2] for lines in third)
        box = round(short_side * RULE) + 2 * round(short_side * PAD_X["lower-third"]) + round(widest)   # as _draw does
        strips.append((y, y + _height("lower-third", short_side), x + min(width, box)))
    return strips


def _beside(popup: Placed, placed: Sequence[Placed], fmt: Format, captions_at: Optional[str],
            short: bool) -> List[Tuple[int, int, int]]:
    """What a popup keeps off, as in keep_off: the captions, and every title there is while it shows."""
    meanwhile = [p for p in placed if p.start < popup.start + popup.frames and popup.start < p.start + p.frames]
    strips = keep_off(meanwhile, fmt, captions_at, short)
    short_side = min(fmt.width, fmt.height)
    depths = [_depth([level for _, level in _lines(p.layer)], p.layer["style"], short_side) for p in meanwhile
              if p.layer["kind"] == "title" and p.layer["style"] != "lower-third" and _lines(p.layer)]
    if depths:
        width, _, x, _ = captions.band(fmt, "top")
        y = _title_top("headline", fmt, captions_at, short)
        strips.append((y, y + max(depths), x + width))
    return strips


def inserts(placed: Sequence[Placed], fmt: Format, folder: Path, captions_at: Optional[str],
            short: bool = False) -> List[Insert]:
    """
    The B-roll for render.py, lowest first. Of two in the same place at once the latest to start is shown, and the
    one before it comes back, having played on meanwhile. The captions are at `captions_at`; `short` is for those of a
    few words at a time.
    """
    strips = tuple(keep_off(placed, fmt, captions_at, short))
    out: List[Insert] = []
    for placement in PLACEMENTS:
        mine = [p for p in placed if p.layer["kind"] == "media" and p.layer["placement"] == placement]
        before = (0, "", "")   # of the one before: the frame it ends at, its clip, and its spot
        for start, frames, p in in_turn(mine):
            into = round_half_up(p.layer["from"] * fmt.fps) + start - p.start
            avoid = {"corner": strips, "popup": _beside(p, placed, fmt, captions_at, short)}.get(placement, ())
            spot, clip = spot_of(p.layer), os.path.normpath(p.layer["file"])
            # whoever talks slides from one spot to another, as long as they stand in front of a picture all the while
            slides = placement == "behind" and before[:2] == (start, clip) and spot not in (before[2], "large")
            came = before[2] if slides and before[2] != "large" else ""
            out.append(Insert(start, frames, folder / p.layer["media"], into, placement, tuple(avoid), spot, came))
            before = (start + frames, clip, spot)
    return out


# ---------------------------------------------------------------- drawing

def wrap(text: str, chars: int) -> List[str]:
    """At most two lines of about `chars`, longer when the text needs it, rather than one very long one."""
    return captions.wrap(text, max(chars, (len(text) + 1) // 2))


def _lines(layer: dict) -> List[Tuple[str, int]]:
    """The lines of a title, each with 0 for the title or 1 for the second line."""
    out: List[Tuple[str, int]] = []
    for level, key in enumerate(("text", "subtitle")):
        text = captions.printable(layer.get(key) or "")
        if text:
            out += [(line, level) for line in wrap(text, LOOKS[layer["style"]][level][1])]
    return out


def _measured(lines: Sequence[Tuple[str, int]], style: str, short_side: int,
              sizes: Optional[Sequence[int]] = None) -> Tuple[lettering.Face, List[int], float]:
    """(font, sizes, width of the widest line) of a title's lines, at its style's own sizes unless others are given."""
    text = "".join(line for line, _ in lines)
    sizes = list(sizes or (round(short_side * size) for size, _ in LOOKS[style]))
    if style == "hook":
        face = lettering.face(text)
    else:
        face = lettering.Face(partial(captions.find_font, wide=captions.needs_wide(text)))
    return face, sizes, max(face.length(line, sizes[level]) for line, level in lines)


def _draw(lines: Sequence[Tuple[str, int]], style: str, color: str, short_side: int, width: int,
          height: int) -> Image.Image:
    """A transparent image of one title, shrunk until it fits. It sits at the bottom left, or the top middle."""
    third, hook = style == "lower-third", style == "hook"
    pad_x, pad_y, rule = (round(short_side * share) for share in (PAD_X[style], PAD_Y[style], RULE))
    room = width - 2 * pad_x - (rule if third else 0)
    face, sizes, widest = _measured(lines, style, short_side)
    while widest > room and max(sizes) > 1:
        factor = room / widest
        face, sizes, widest = _measured(lines, style, short_side,
                                        [max(1, min(size - 1, int(size * factor))) for size in sizes])

    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    text_height = sum(round(sizes[level] * LINE) for _, level in lines)
    y = height - text_height - pad_y if third else pad_y
    if third:
        right = rule + 2 * pad_x + round(widest)
        draw.rectangle([0, y - pad_y, right - 1, height - 1], fill=(0, 0, 0, 170))
        draw.rectangle([0, y - pad_y, rule - 1, height - 1], fill=color)
    if hook:
        across, down = round(widest) + 2 * pad_x, text_height + 2 * pad_y
        img.paste("white", ((width - across) // 2, 0), rounded(across, down, short_side * HOOK_RADIUS))
        y += round(sizes[0] * 0.05)   # letters sit high in their line
    for line, level in lines:
        size = sizes[level]
        middle, base = (width - face.length(line, size)) / 2, y + face.font(size).getmetrics()[0]
        if third:
            face.write(img, rule + pad_x, base, line, size, "white")
        elif hook:
            face.write(img, middle, base, line, size, ("black", "#555555")[level])
        else:
            face.write(img, middle, base, line, size, "white", max(2, size // 9), (0, 0, 0, 255))
        y += round(size * LINE)
    if style == "headline":
        half = round(short_side * RULE_WIDTH) // 2
        draw.rectangle([width // 2 - half, y + rule, width // 2 + half, y + 2 * rule - 1], fill=color)
    return img


def _depth(levels: Sequence[int], style: str, short_side: int) -> int:
    """How high a title is, with a line for each of `levels`: 0 for the title's own size, 1 for the second line's."""
    text = sum(round(round(short_side * LOOKS[style][level][0]) * LINE) for level in levels)
    pad = round(short_side * PAD_Y[style])
    rule = 2 * round(short_side * RULE) if style == "headline" else 0
    return text + 2 * pad + rule


def _height(style: str, short_side: int) -> int:
    """Room for the tallest title of a style: two lines of each size. The images of a track must all be one size."""
    return _depth((0, 0, 1, 1), style, short_side)


def _title_top(style: str, fmt: Format, captions_at: Optional[str], short: bool = False, low: bool = False) -> int:
    """
    Where the titles of a style are drawn: a headline or hook near the top, unless it is to be `low`, and a lower third
    near the bottom. Where the captions are (`captions_at`, their position), the title that wants the same place moves
    next to them.
    """
    short_side = min(fmt.width, fmt.height)
    top_edge, bottom_edge = captions.edges(fmt)
    _, caption_height, _, caption_y = captions.band(fmt, captions_at or "bottom", _length(short))
    gap = round(short_side * GAP)
    if style != "lower-third" and not low:
        y = fmt.height * top_edge
        if captions_at == "top":
            y = caption_y + caption_height + gap
    else:
        height = _height(style, short_side)
        y = fmt.height * (1 - bottom_edge) - height
        if captions_at == "bottom":
            y = caption_y - gap - height
    return int(y) // 2 * 2


def opening(hook: Optional[str], words: Sequence[captions.Word], fps: int, frames: int) -> List[Placed]:
    """The title over the first seconds of a reel of this many frames: `hook`, or when it is blank the first thing said."""
    text = "" if hook is None else captions.printable(hook) or captions.opening(words)
    if not text:
        return []
    layer = {"id": "hook", "kind": "title", "text": text, "subtitle": None, "style": "hook"}
    return [Placed(layer, 0, min(frames, round_half_up(HOOK_SECONDS * fps)))]


def lowered(first: Sequence[Placed], others: Sequence[Placed], head: Optional[Tuple[float, float, float, float]],
            fmt: Format, captions_at: Optional[str], short: bool = False) -> List[Placed]:
    """
    The opening title, under the chin of whoever talks if it would be over their face at the top. `head` is where theirs
    is in the frame meanwhile (left, top, right, bottom, 0 to 1). It stays at the top where there is no room below
    either, or where the user has put something: `others` are all else there is.
    """
    if not first or head is None:
        return list(first)
    title, = first
    top, bottom = head[1] * fmt.height, head[3] * fmt.height
    depth = _depth([level for _, level in _lines(title.layer)], "hook", min(fmt.width, fmt.height))
    hidden = _title_top("hook", fmt, captions_at, short) + depth - top
    taken = any(p.start < title.frames and p.layer.get("auto") is not True
                and (p.layer["kind"] == "media" or p.layer.get("style") == "lower-third") for p in others)
    room = bottom <= _title_top("hook", fmt, captions_at, short, low=True)
    return [replace(title, low=hidden > COVERED * (bottom - top) and room and not taken)]


def title_tracks(placed: Sequence[Placed], fmt: Format, color: str, folder: Path,
                 captions_at: Optional[str] = None, short: bool = False) -> List[Track]:
    """
    The titles as images in `folder`, a track for each style and place, by _title_top, so that they and the captions (at
    `captions_at`, `short` for a few words at a time) never cover each other. An image is named by what it shows.
    """
    short_side = min(fmt.width, fmt.height)
    titled = [p for p in placed if p.layer["kind"] == "title" and _lines(p.layer)]
    turns = [turn for styles in TITLE_PLACES for turn in in_turn([p for p in titled if p.layer["style"] in styles])]
    tracks: List[Track] = []
    for style, low in ((style, low) for style in STYLES for low in (False, True)):
        mine = [turn for turn in turns if (turn[2].layer["style"], turn[2].low) == (style, low)]
        if not mine:
            continue
        folder.mkdir(parents=True, exist_ok=True)
        width, _, x, _ = captions.band(fmt, captions_at or "bottom")
        height = _height(style, short_side)
        items = []
        for start, frames, p in mine:
            lines = _lines(p.layer)
            emoji = ["emoji"] if any(lettering.has_emoji(line) for line, _ in lines) else []   # they were empty boxes
            made_of = (LOOK, lines, style, color, short_side, width, height, *emoji)
            png = folder / f"title-{hashlib.sha1(repr(made_of).encode('utf-8')).hexdigest()}.png"
            if not cached(png):
                with replacing(png) as part:
                    _draw(lines, style, color, short_side, width, height).save(part)
            items.append((start, frames, png))
        tracks.append(Track(x, _title_top(style, fmt, captions_at, short, low), tuple(items)))
    return tracks
