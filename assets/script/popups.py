"""
popups.py - graphics that come up by themselves, on the words they belong to.

ideas.py finds what could be shown for what is said in a clip. Here the best of it is picked, so that graphics keep a
distance and never cover what the user has put somewhere, and written into layers.json as layers marked "auto". They
sit on moments of the clip, as every layer does, so one plan for the whole clip fits any edit of it.

A clip is planned once, and again when what its plan was made from changes: the words, the look, the pictures in the
folder. graphics/made.json remembers what was placed, so that what the user has since removed or changed is not put
back. Without a layers.json it all begins again.
"""
import bisect
import hashlib
import json
import os
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

import cards
import ideas
import layers
import media
import reframe
import settings
import shorts
from ideas import Idea
from layers import Placed
from places import Format, is_wide, on_frame
from render import replacing

RECORD = f"{cards.FOLDER}/made.json"
VERSION = 1             # raise when other graphics would be picked, so that clips are planned again
PICTURES = "pictures"   # a folder of the user's, for those who want them apart from the clips
MOST = 300              # graphics placed by themselves, in all
EARLY = 0.05            # seconds before its word that a graphic comes up
STEP = 0.4              # seconds a line of a growing list is there before the next, at least
ALONE = 1.0             # seconds whoever talks is shown without a graphic behind them, or not at all
WAITS = 2.0             # a graphic behind them stays until the next when that comes this soon after
AGAIN = 6.0             # seconds before something else about the same thing is shown
SAME = 30.0             # and before the very same graphic is
SIDES = (("right", "left", "middle"), ("right", "left"))   # where whoever talks stands, in a tall and a wide frame
TURN = 2                # graphics that they stay at one side for
LEFT = 0.6              # seconds: what a cut leaves less than this of is not shown
LEFT_OF_TITLE = 1.0     # nor what the opening title does

Span = Tuple[float, float]


@dataclass(frozen=True)
class Pace:
    """How graphics follow each other. All in seconds but `strong`."""
    shortest: float   # one is on screen, when another follows
    usual: float      # and otherwise
    longest: float
    linger: float     # after its words have been said
    apart: float      # between two
    strong: float     # how strong an idea has to be for that; a weaker one needs more room
    rare: float       # between a weaker one and any other


PACES = {"above": Pace(1.5, 2.0, 3.5, 0.5, 2.0, 2.0, 3.5), "behind": Pace(1.1, 1.8, 4.0, 0.6, 0.0, 1.5, 1.0)}
PLACEMENT = {"above": "popup", "behind": "behind"}


@dataclass(frozen=True)
class Graphic:
    start: float      # seconds into the clip
    end: float
    what: dict        # {"card": {...}} or {"media": a picture's name}
    of: int           # which idea it is of: the lines of a list that grows are of one
    strength: float


# ---------------------------------------------------------------- which, and for how long

@dataclass(frozen=True)
class Timed:
    """An idea, and when what it shows is up."""
    shows: Tuple[Tuple[float, dict], ...]
    least: float      # when it may end at the earliest
    wish: float       # and when it had better
    idea: Idea

    @property
    def start(self) -> float:
        return self.shows[0][0]


def timed(idea: Idea, pace: Pace) -> Timed:
    shows: List[Tuple[float, dict]] = []
    for at, what in idea.shows:
        at = max(0.0, at - EARLY)
        if shows and at - shows[-1][0] < STEP:   # there for too short a time to be seen
            shows[-1] = (shows[-1][0], what)
        else:
            shows.append((at, what))
    last = shows[-1][0]
    wish = min(max(last + pace.usual, idea.until + pace.linger), last + pace.longest)
    return Timed(tuple(shows), last + pace.shortest, wish, idea)


def _repeats(one: Timed, other: Timed) -> bool:
    apart, mine, theirs = abs(one.start - other.start), one.idea.about, other.idea.about
    if apart < AGAIN and mine and theirs and 2 * len(mine & theirs) >= min(len(mine), len(theirs)):
        return True
    return apart < SAME and any(what == another for _, what in one.shows for _, another in other.shows)


def choose(found: Sequence[Idea], look: str, busy: Sequence[Span] = ()) -> List[Graphic]:
    """
    The graphics for a clip, in order: the strongest ideas that keep apart from each other, are not about the same
    thing in a row, and stay clear of the moments in `busy`.
    """
    pace = PACES[look]
    taken: List[Timed] = []   # by when they start
    starts: List[float] = []
    for idea in sorted(found, key=lambda idea: (-idea.strength, idea.shows[0][0], idea.kind, repr(idea.shows))):
        one = timed(idea, pace)
        apart = pace.apart if idea.strength >= pace.strong else pace.rare
        at = bisect.bisect(starts, one.start)
        if (any(begin < one.least and end > one.start for begin, end in busy)
                or (at and one.start < taken[at - 1].least + apart)
                or (at < len(taken) and taken[at].start < one.least + apart)):
            continue
        near = bisect.bisect(starts, one.start - SAME), bisect.bisect(starts, one.start + SAME)
        if any(_repeats(one, other) for other in taken[near[0]:near[1]]):
            continue
        taken.insert(at, one)
        starts.insert(at, one.start)

    out: List[Graphic] = []
    for n, one in enumerate(taken):
        end = min([one.wish, *(begin for begin, _ in busy if begin > one.start)])
        if n + 1 < len(taken):
            after = taken[n + 1].start
            if look == "behind":
                waits = after - end < WAITS and after - one.shows[-1][0] <= pace.longest
                end = after if waits or after - end < ALONE else end
            else:
                end = min(end, max(one.least, after - pace.apart))
        ends = [start for start, _ in one.shows[1:]] + [end]
        out += [Graphic(round(start, 3), round(stop, 3), what, n, one.idea.strength)
                for (start, what), stop in zip(one.shows, ends)]
    return out


# ---------------------------------------------------------------- where

def spots(chosen: Sequence[Graphic], look: str, wide: bool, spot: str) -> List[str]:
    """
    Where each goes: popups all at `spot`; and in front of a graphic whoever talks changes sides after every few, but
    not while a list grows.
    """
    if look == "above":
        return [spot] * len(chosen)
    order = {of: n for n, of in enumerate(dict.fromkeys(graphic.of for graphic in chosen))}
    return [side(order[graphic.of], wide) for graphic in chosen]


def side(n: int, wide: bool) -> str:
    """Where whoever talks stands in front of the graphic number `n`."""
    return SIDES[wide][n // TURN % len(SIDES[wide])]


def spot_for(head: Optional[Tuple[float, float, float, float]], fmt: Format) -> str:
    """
    Where popups go for a head that is here in the frame (left, top, right, bottom, 0 to 1; None: nobody was seen).
    Above it if there is room, else below, unless that is where the mouth is.
    """
    if is_wide(fmt):
        return "left" if head and head[0] + head[2] > 1 else "right"
    if head is None or head[1] >= 0.3 or head[3] > 0.55:
        return "top"
    return "low"


def head_at(path: Path, start: float, seconds: float, info: Mapping[str, Any], fit: str, fmt: Format,
            cache: Optional[Path] = None) -> Optional[Tuple[float, float, float, float]]:
    """
    Where in the frame the head of whoever talks is in these seconds of a clip (left, top, right, bottom, 0 to 1), None
    when nobody is seen. `info` is what probe_clip says of it.
    """
    size = info["width"], info["height"]
    head = reframe.head(path, seconds, size, start=start, cache=cache)
    return head and on_frame(fmt, size, head, fit)


def room(path: Path, info: Mapping[str, Any], fit: str, fmt: Format) -> str:
    """Where popups go in a clip, so that they are not over the head of whoever talks."""
    return spot_for(head_at(path, 0.0, info["duration"], info, fit, fmt), fmt)


def settled(placed: Sequence[Placed], fps: int) -> List[Placed]:
    """
    What is on this version of the reel, without the graphics that came by themselves where the opening title is, or
    where a cut leaves only a blink of one.
    """
    titles = [p for p in placed if p.layer["kind"] == "title" and p.layer["style"] in layers.TITLE_PLACES[0]]
    out = []
    for p in placed:
        if p.layer.get("auto") is not True:
            out.append(p)
            continue
        end = p.start + p.frames
        start = max([p.start, *(t.start + t.frames for t in titles if t.start <= p.start < t.start + t.frames)])
        own = (p.layer["end"] - p.layer["start"]) * fps
        least = LEFT_OF_TITLE * fps if start > p.start else min(LEFT * fps, 0.9 * own)
        if end - start >= least:
            out.append(replace(p, start=start, frames=end - start))
    return out


# ---------------------------------------------------------------- the user's pictures

def pictures(folder: Path, s: Mapping[str, Any]) -> List[str]:
    """
    The pictures in the project folder, and in pictures/ in it, that may come up when their name is said: not those
    that have another use, and no links.
    """
    if s.get("popups", "off") == "off":
        return []
    out = []
    for place in (folder, folder / PICTURES):
        if not place.is_dir() or (place != folder and place.is_symlink()):
            continue
        out += [path.relative_to(folder).as_posix() for path in place.iterdir()
                if path.suffix.lower() in media.PICTURE_SUFFIXES and not path.name.startswith(".")
                and not path.is_symlink() and path.is_file()]
    other = os.path.normpath(s.get("background") or "")
    return sorted(name for name in out if name != other and not shorts.is_output(folder, name))


def _found(folder: Path, heard: Mapping[str, Any], names: Sequence[str], say: Callable[[str], None]) -> List[Idea]:
    """The ideas in what is said in a clip, without the pictures that can't be shown."""
    names = list(names)
    while True:
        found = ideas.found(heard["words"], names, heard.get("language") or "en")
        broken = []
        for name in dict.fromkeys(show["media"] for idea in found for _, show in idea.shows if "media" in show):
            try:
                media.picture(folder / name)
            except ValueError as err:
                say(f"Note: {name} is not shown: {err}")
                broken.append(name)
        if not broken:
            return found
        names = [name for name in names if name not in broken]


# ---------------------------------------------------------------- what was placed before

def _is_span(value: object) -> bool:
    return isinstance(value, list) and len(value) == 2 and all(map(settings.is_number, value))


def _record(folder: Path) -> Dict[str, dict]:
    """
    For each clip that was planned: what "from", in which "look", what was "placed", and what is "gone" since. It may
    have come with a shared project, so only what makes sense is kept.
    """
    settings.own_folder(folder, cards.FOLDER)
    path = settings.own_file(folder, RECORD)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        clips = data["clips"] if data["version"] == 1 else {}
        found = list(clips.items())
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError):
        return {}
    out = {}
    for name, entry in found:
        if not isinstance(entry, dict) or not isinstance(entry.get("from"), str) or entry.get("look") not in PACES:
            continue
        placed, gone = entry.get("placed"), entry.get("gone")
        if (isinstance(placed, dict) and all(map(_is_span, placed.values())) and isinstance(gone, dict)
                and all(isinstance(gone.get(look, []), list) and all(map(_is_span, gone.get(look, []))) for look in PACES)):
            out[name] = {"from": entry["from"], "look": entry["look"], "placed": placed,
                         "gone": {look: gone.get(look, []) for look in PACES}}
    return out


def _gone(entry: Optional[Mapping], there: Sequence[dict]) -> Dict[str, List[List[float]]]:
    """The moments, for each look, where the user took a graphic away or made it their own."""
    out: Dict[str, List[List[float]]] = {look: list(entry["gone"][look]) if entry else [] for look in PACES}
    if entry:
        still = {layer["id"] for layer in there if layer.get("auto") is True}
        out[entry["look"]] += [span for ident, span in entry["placed"].items() if ident not in still]
    return out


def _theirs(there: Sequence[dict], clip: str) -> List[Span]:
    """The moments of a clip where the user has put a picture or a headline."""
    return [(layer["start"], layer["end"]) for layer in there
            if layer.get("auto") is not True and layers.is_of(layer, clip)
            and (layer["kind"] == "media" or (layer["kind"] == "title" and layer["style"] in layers.TITLE_PLACES[0]))]


def _told_apart(folder: Path, names: Sequence[str]) -> List[Tuple[str, int, int]]:
    """The pictures, each told from another one put in its place. One that has just gone is left out."""
    out = []
    for name in names:
        try:
            stat = (folder / name).stat()
        except OSError:
            continue
        out.append((name, stat.st_size, stat.st_mtime_ns))
    return out


def _made_from(heard: Mapping[str, Any], files: Sequence[Tuple[str, int, int]], s: Mapping[str, Any], fmt: Format) -> str:
    look = s["popups"]
    shape = (s["aspect"], s["fit"]) if look == "above" else is_wide(fmt)   # where the head is counts for a popup only
    words = [(word["start"], word["end"], word["text"]) for word in heard["words"]]
    made_of = (VERSION, look, shape, heard.get("language"), files, words)
    return hashlib.sha1(repr(made_of).encode("utf-8", "surrogatepass")).hexdigest()


# ---------------------------------------------------------------- a plan as layers

def _weakest_out(plans: Dict[str, List[Graphic]], most: int) -> Dict[str, List[Graphic]]:
    """At most so many graphics in all, a list being all there or not at all."""
    groups = sorted({(-graphic.strength, clip, graphic.of) for clip, plan in plans.items() for graphic in plan})
    kept, count = set(), 0
    for _, clip, of in groups:
        size = sum(graphic.of == of for graphic in plans[clip])
        if count + size <= most:
            kept.add((clip, of))
            count += size
    return {clip: [graphic for graphic in plan if (clip, graphic.of) in kept] for clip, plan in plans.items()}


def _as_layers(clip: str, plan: Sequence[Graphic], look: str, places: Sequence[str], taken: set) -> List[dict]:
    out = []
    for graphic, spot in zip(plan, places):
        made_of = f"{os.path.normpath(clip)}|{look}|{graphic.start:.1f}"
        ident = "auto-" + hashlib.sha1(made_of.encode("utf-8", "surrogatepass")).hexdigest()[:10]
        while ident in taken:
            ident += "x"
        taken.add(ident)
        out.append({"id": ident, "file": clip, "start": graphic.start, "end": graphic.end, "kind": "media",
                    "media": cards.name_for(ident), "from": 0, "placement": PLACEMENT[look], "spot": spot,
                    **graphic.what, "auto": True})
    return out


def _write(folder: Path, found: Sequence[dict], record: Mapping[str, dict], made: Dict[str, int]) -> None:
    made[layers.FILE] = layers.save(folder, found)
    settings.own_folder(folder, cards.FOLDER).mkdir(exist_ok=True)
    with replacing(settings.own_file(folder, RECORD)) as part:
        part.write_text(json.dumps({"version": 1, "clips": record}, ensure_ascii=False), encoding="utf-8")


def update(folder: Path, found: Sequence[dict], clips: Mapping[str, Mapping[str, Any]], s: Mapping[str, Any], fmt: Format,
           main: bool, say: Callable[[str], None], made: Dict[str, int], room: Callable[[str], str]) -> List[dict]:
    """
    The layers this version of the edit shows, its graphics up to date. `found` are those in layers.json, `clips` the
    transcripts of its clips, and `room` says where in a clip there is room for popups. The main video's graphics are
    written into the file, and so are a short's for a clip that has none yet; a short that looks different or has
    another shape has its own, which are written nowhere. `made` gets the time of the file, as in transcribe.ensure.
    """
    look = s["popups"]
    if look == "off":
        return layers.shown(found, look)
    record = _record(folder) if (folder / layers.FILE).exists() else {}
    names = pictures(folder, s)
    files = _told_apart(folder, names)
    sources = {clip: _made_from(heard, files, s, fmt) for clip, heard in clips.items() if heard.get("words")}
    stale = [clip for clip, source in sources.items() if record.get(clip, {}).get("from") != source]
    if not stale:
        return list(found)

    found = layers.load(folder)   # again: transcribing takes minutes, in which the user may have changed something
    kept = [layer for layer in found if not (layer.get("auto") is True and any(layers.is_of(layer, clip) for clip in stale))]
    writes = [clip for clip in stale if main or clip not in record]
    others = [layer for layer in found if layer.get("auto") is True and layer not in kept
              and not any(layers.is_of(layer, clip) for clip in writes)]   # of clips this version has its own for
    gone = {clip: _gone(record.get(clip), found) for clip in stale}
    plans = {clip: choose(_found(folder, clips[clip], names, say), look,
                          [*(tuple(span) for span in gone[clip][look]), *_theirs(found, clip)]) for clip in stale}
    plans = _weakest_out(plans, max(0, min(MOST, layers.MAX_LAYERS - len(kept))))
    plans.update(_weakest_out({clip: plans[clip] for clip in writes}, max(0, layers.MAX_LAYERS - len(kept) - len(others))))
    taken = {layer["id"] for layer in kept}
    new = {clip: _as_layers(clip, plan, look, spots(plan, look, is_wide(fmt), room(clip) if plan and look == "above" else ""),
                            taken) for clip, plan in plans.items()}

    if writes and (any(new[clip] for clip in writes) or len(kept) < len(found)):
        for clip in writes:
            if new[clip]:
                say(f"Placed {len(new[clip])} graphic(s) on what is said in {clip}")
            record[clip] = {"from": sources[clip], "look": look, "gone": gone[clip],
                            "placed": {layer["id"]: [layer["start"], layer["end"]] for layer in new[clip]}}
        _write(folder, [*kept, *others, *(layer for clip in writes for layer in new[clip])], record, made)
    return [*kept, *(layer for clip in stale for layer in new[clip])]
