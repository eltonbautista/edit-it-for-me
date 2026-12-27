#!/usr/bin/env python3
"""
graphics.py - what is on screen while each sentence is said, and changing it by the words, without watching anything.

  python3 graphics.py FOLDER                  the edit as script.py numbers it, and under each sentence what is on it
  python3 graphics.py FOLDER --add FILE       puts graphics on the words they belong to (FILE "-" reads what is typed)
  python3 graphics.py FOLDER --remove ID,ID   takes some away; "auto" is all those that came up by themselves

--short NAME goes by the sentences of that short. A graphic sits on the footage all the same (layers.py), so it shows in
every version that has the words. With both --remove and --add, the one is done before the other, or neither.

FILE is JSON, a list of graphics, each of them an object with
  "sentence"    its number in the list above
  "at"          words of it: the graphic comes up as they are said, and without them as the sentence begins. For a "list"
                card this may be a list too, with words for each thing in it, which then grows as they are said
  "card"        {"look": ..., "lines": [...]}, which the render draws: cards.py says what the lines are for each look
  "media"       or, instead of a card, a picture or a video in the project folder; "from" is where the video starts
  "seconds"     how long it stays, and without it as long as one that comes up by itself
  "placement"   "popup", "behind", "full" or "corner", and without it where the project has its graphics
  "spot"        as in layers.json, and without it where there is room

One that came up by itself makes way for these. One that someone put there never does: that one is taken away first.
"""
import argparse
import hashlib
import json
import sys
from dataclasses import dataclass
from itertools import accumulate
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

sys.path.insert(0, str(Path(__file__).resolve().parent))
import reel  # noqa: E402

if __name__ == "__main__":
    reel.use_project_python(__file__)   # before the imports below, which need what is in .venv

import cards  # noqa: E402
import layers  # noqa: E402
import popups  # noqa: E402
import render  # noqa: E402
import script  # noqa: E402
import settings  # noqa: E402
import summarize  # noqa: E402
import transcribe  # noqa: E402
from captions import Word, printable  # noqa: E402
from ideas import Idea  # noqa: E402
from places import is_wide  # noqa: E402
from render import output_format  # noqa: E402

KEYS = ("sentence", "at", "card", "media", "from", "seconds", "placement", "spot")
LONGEST = 60.0          # seconds a graphic may be told to stay
BEFORE = 1.0            # one that came up by itself less than this before a new one makes way for it, and does not just end
# those that share a place on screen, or hide each other
PLACES = {"popup": "popup", "corner": "corner", "full": "all of it", "behind": "all of it"}
AROUND = ".,!?;:…\"'“”‘’()[]«»¿¡-–—"   # is left out when words are compared, round them


@dataclass
class New:
    """A graphic that is to be added. Times are seconds of its clip."""
    where: str                    # "graphic 3", for what is said about it
    clip: str
    cut: int                      # the one in which the last of it comes up
    timed: popups.Timed           # what is shown from when
    seconds: Optional[float]
    placement: str
    spot: Optional[str]
    offset: float                 # into a video
    end: float = 0.0

    @property
    def start(self) -> float:
        return self.timed.shows[0][0]

    @property
    def last(self) -> float:
        return self.timed.shows[-1][0]


# ---------------------------------------------------------------- what is there

def _clips(folder: Path, edit: script.Edit) -> List[str]:
    """The clip of each cut, as layers name it."""
    return [transcribe.clip_name(folder, folder / cut.file) for cut in edit.cuts]


def _shown(layer: dict) -> str:
    if layer["kind"] == "title":
        return f'{layer["style"]} title: ' + " / ".join(printable(text) for text in (layer["text"], layer.get("subtitle")) if text)
    if not layer.get("card"):
        return printable(layer["media"])
    look, lines = layer["card"]["look"], [printable(line) for line in layer["card"]["lines"]]
    if look == "list":   # its title, and "..." for what is still to come
        title, *lines = lines
        look += f' "{title}"' if title else ""
    return f"{look}: " + " / ".join(line or "..." for line in lines)


def on_screen(folder: Path, edit: script.Edit, found: Sequence[dict], s: Dict[str, Any]) -> Dict[int, List[str]]:
    """
    A line for each title, picture and graphic on this version of the edit, by the sentence in which it comes up: the
    opening title too, for which some that came up by themselves make way.
    """
    clips, fps = _clips(folder, edit), s["fps"]
    begins = [0.0, *accumulate(edit.lengths)]
    said: List[Tuple[Word, int]] = []   # as the edit has them, and the sentence each is in
    for n, sentence in enumerate(edit.sentences, 1):
        for one in sentence.words:
            at = begins[one.cut] - edit.cuts[one.cut].start
            said.append((Word(at + one.word["start"], at + one.word["end"], printable(one.word["text"]), one.word.get("speaker")), n))
    shots = render.make_shots([(Path(clip), cut.start, length) for clip, cut, length in zip(clips, edit.cuts, edit.lengths)], fps)
    first = layers.opening(s["hook"], [word for word, _ in said], fps, sum(shot.frames for shot in shots))
    placed = [*first, *layers.place([layer for layer in found if layer["kind"] in ("title", "media")], shots, fps)]
    seen = {(id(each.layer), each.start + each.frames): each for each in popups.settled(placed, fps)}
    out: Dict[int, List[str]] = {}
    for each in sorted(placed, key=lambda each: each.start):
        shown = seen.get((id(each.layer), each.start + each.frames))
        layer, start, end = each.layer, (shown or each).start / fps, (each.start + each.frames) / fps
        word, n = next(((word.text, n) for word, n in said if start <= (word.start + word.end) / 2 < end), ("", 0))
        if not n:   # on no word at all: in the sentence, or the silence, that is on then
            n = max((n for n, sentence in enumerate(edit.sentences, 1) if sentence.at <= start + 1 / fps), default=1)
        about = [f"{end - start:.1f} s"]
        if each in first:
            word, about = "", [*about, "the opening title, from the settings"]
        else:
            about += [*([layer["placement"]] if layer["kind"] == "media" else []), printable(layer["id"]),
                      *(["came up by itself"] if layer.get("auto") is True else [])]
        if not shown:
            above = any(title.start <= each.start < title.start + title.frames for title in placed
                        if title.layer["kind"] == "title" and title.layer["style"] in layers.TITLE_PLACES[0])
            about.append(f"not shown: {'a title is in its place' if above else 'the cut leaves a blink of it'}")
        on = f'"{word}": ' if word else ""
        out.setdefault(n, []).append(f"      {on}{_shown(layer)} ({', '.join(about)})")
    return out


def show(folder: Path, edit: script.Edit, s: Dict[str, Any], only: Optional[Sequence[int]] = None) -> None:
    """Prints the sentences, or only some of them, and what is on each."""
    found = layers.load(folder)
    drawn = layers.shown(found, s["popups"])
    there = on_screen(folder, edit, drawn, s)
    for n in range(1, len(edit.sentences) + 1):
        if only is None or n in only:
            print("\n".join([script.told(edit, n), *there.get(n, [])]))
    if only is None:
        print(script.ending(edit))
        if len(drawn) < len(found):
            print(f"{len(found) - len(drawn)} that came up by itself is not shown" if len(found) - len(drawn) == 1 else
                  f"{len(found) - len(drawn)} that came up by themselves are not shown", 'while "popups" is off in the settings.')


# ---------------------------------------------------------------- what is to be added

def _plain(text: str) -> List[str]:
    return [word.strip(AROUND) or word for word in text.casefold().split()]


def _find(sentence: script.Sentence, text: str, after: int) -> Optional[Tuple[int, int]]:
    """The first and the last word of a sentence that say `text`, from its word number `after` on."""
    wanted = _plain(text)
    said = [(n, part) for n, one in enumerate(sentence.words) for part in _plain(one.word["text"])]
    for i, (n, _) in enumerate(said):
        if n >= after and [part for _, part in said[i:i + len(wanted)]] == wanted:
            return n, said[i + len(wanted) - 1][0]
    return None


def _moments(edit: script.Edit, number: int, at: Sequence[str]) -> List[Tuple[float, int, float]]:
    """For each of the words in `at`: when they begin, the cut that is in, and when they end. For none, the sentence."""
    sentence = edit.sentences[number - 1]
    if not sentence.words:
        if at:
            raise SystemExit(f'nothing is said in sentence {number}, so leave out "at"')
        start = edit.cuts[sentence.cut].start
        return [(start + popups.EARLY, sentence.cut, start)]
    out: List[Tuple[float, int, float]] = []
    after = 0
    for text in at or [None]:
        found = (0, 0) if text is None else _find(sentence, text, after)
        if found is None:
            late = f' after "{printable(at[len(out) - 1])}"' if out else ""
            raise SystemExit(f'"{printable(text)}" is not said in sentence {number}{late}: {script.words_of(sentence)}')
        first, last = (sentence.words[n] for n in found)
        out.append((first.word["start"], first.cut, last.word["end"]))
        after = found[1] + 1
    return out


def _growing(card: dict, times: Sequence[float]) -> List[Tuple[float, dict]]:
    """A list as it grows: with words for each thing in it, or for its title too."""
    title, *things = card["lines"]
    if len(times) not in (len(things), len(things) + 1):
        raise SystemExit(f'"at" has {len(times)} for {len(things)} things: give words for each, or for the title and each')
    out = []
    for n, time in enumerate(times, 1 + len(things) - len(times)):
        out.append((time, {"card": {**card, "lines": [title, *things[:n], *[""] * (len(things) - n)]}}))
    return out


def _read(folder: Path, edit: script.Edit, clips: Sequence[str], wanted: object, where: str, usual: str) -> New:
    """What a graphic in the list means. Stops, saying what is wrong with it."""
    if not isinstance(wanted, dict):
        raise SystemExit("it is not an object")
    for key in wanted:
        if key not in KEYS:
            raise SystemExit(f'"{printable(key)}" is not one of {", ".join(KEYS)}')
    number, count = wanted.get("sentence"), len(edit.sentences)
    if not (isinstance(number, int) and not isinstance(number, bool) and 1 <= number <= count):
        raise SystemExit(f'"sentence" must be the number of one: there are {count}')
    if (wanted.get("card") is None) == (wanted.get("media") is None):
        raise SystemExit('it needs a "card" or "media", and not both')
    seconds = wanted.get("seconds")
    if seconds is not None and not (settings.is_number(seconds) and 0 < seconds <= LONGEST):
        raise SystemExit(f'"seconds" must be more than 0, and {LONGEST:g} at most')
    at, card, placement = wanted.get("at"), wanted.get("card"), wanted.get("placement", usual)
    several = isinstance(at, list)
    texts = at if several else [] if at is None else [at]
    if not all(isinstance(text, str) and _plain(text) for text in texts) or several and not texts:
        raise SystemExit('"at" must be words of the sentence')
    problem = layers.problem({"id": "new", "file": "clip", "start": 0, "end": 1, "kind": "media", "from": wanted.get("from", 0),
                              "media": cards.name_for("new") if card is not None else wanted["media"], "card": card,
                              "placement": placement,
                              "spot": wanted.get("spot")})
    if problem:
        raise SystemExit(problem)
    if several and not (card and card["look"] == "list"):
        raise SystemExit('"at" can only be a list for a card that is a "list"')
    if not card:
        layers.check_file(folder, wanted["media"], '"media"')

    moments = _moments(edit, number, texts)
    what = {"card": card} if card else {"media": wanted["media"]}
    shows = _growing(card, [start for start, _, _ in moments]) if several else [(moments[0][0], what)]
    timed = popups.timed(Idea("chosen", 0, tuple(shows), moments[-1][2], frozenset()),
                         popups.PACES["behind" if placement == "behind" else "above"])
    return New(where, clips[moments[-1][1]], moments[-1][1], timed, seconds, placement, wanted.get("spot"), wanted.get("from", 0))


def _after(edit: script.Edit, clips: Sequence[str], cut: int, at: float, seconds: float) -> float:
    """The moment of the clip that is on `seconds` later in the edit, or the last one before the edit leaves the clip."""
    left = seconds
    for n in range(cut, len(edit.cuts)):
        start, end = edit.cuts[n].start, edit.cuts[n].start + edit.lengths[n]
        if n > cut and (clips[n] != clips[cut] or start < at):
            break
        start = max(start, at)
        if end - start >= left:
            return start + left
        left -= max(0.0, end - start)
        at = max(at, end)
    return at


def _ends(edit: script.Edit, clips: Sequence[str], new: Sequence[New]) -> None:
    """Gives each its end: after its time, or when the next in its place comes up. Stops where that leaves one too short."""
    for one in new:
        one.end = _after(edit, clips, one.cut, one.last, one.seconds if one.seconds is not None else one.timed.wish - one.last)
    for one in new:
        for other in new:
            if other is one or other.clip != one.clip or PLACES[other.placement] != PLACES[one.placement]:
                continue
            if one.start <= other.start < one.last + popups.LEFT and (one.start, one.where) < (other.start, other.where):
                raise SystemExit(f"{one.where}: {other.where} comes up too soon after it for it to be seen")
            if one.start < other.start < one.end:
                one.end = other.start
    for one in new:
        if one.end - one.last < popups.LEFT - 1e-6:
            raise SystemExit(f"{one.where}: it would be there for only {one.end - one.last:.1f} s: choose earlier words, or more "
                             '"seconds"')


# ---------------------------------------------------------------- among what is there

def _with_its_list(gone: Sequence[dict], auto: Sequence[dict]) -> List[dict]:
    """Of those that came up by themselves, a list that grows is one after another: all of it goes when one does."""
    def growing(layer: dict) -> bool:
        return (layer.get("card") or {}).get("look") == "list"

    out = list(gone)
    for one in out:   # which gets longer meanwhile
        if growing(one):
            out += [other for other in auto if other not in out and growing(other) and layers.same_clip(one, other)
                    and (abs(other["start"] - one["end"]) < 0.01 or abs(one["start"] - other["end"]) < 0.01)]
    return out


def _made_room(found: Sequence[dict], new: Sequence[New]) -> Tuple[List[dict], int]:
    """The layers there are, those that came up by themselves out of the way of the new ones, and how many are gone."""
    auto = [layer for layer in found if layer.get("auto") is True and layer["kind"] == "media"]
    gone: List[dict] = []
    ends: Dict[str, float] = {}
    for one in new:
        there = [layer for layer in found if layer["kind"] == "media" and layers.is_of(layer, one.clip)
                 and (layer.get("auto") is True or PLACES[layer["placement"]] == PLACES[one.placement])]
        if one.seconds is None:   # it has been there long enough when these come up
            one.end = min([one.end, *(layer["start"] for layer in there if layer["start"] >= one.timed.least)])
        for layer in there:
            if not (layer["start"] < one.end and layer["end"] > one.start):
                continue
            if layer.get("auto") is not True:
                raise SystemExit(f'{one.where}: {_shown(layer)} is there already. Take that one away first (--remove '
                                 f'{printable(layer["id"])}), or choose other words')
            if layer["start"] > one.start - BEFORE:
                gone.append(layer)
            else:
                ends[layer["id"]] = min(one.start, ends.get(layer["id"], one.start))
    out = {layer["id"] for layer in _with_its_list(gone, auto)}
    return [{**layer, "end": ends.get(layer["id"], layer["end"])} for layer in found if layer["id"] not in out], len(out)


def _made(new: Sequence[New], taken: set, spots: Callable[[New, int], Optional[str]]) -> List[dict]:
    """The new ones as layers. `spots` says where each goes, given how many behind whoever talks came before it."""
    out, behind = [], 0
    for one in new:
        spot = one.spot or spots(one, behind)
        behind += one.placement == "behind"
        ends = [start for start, _ in one.timed.shows[1:]] + [one.end]
        for (start, what), end in zip(one.timed.shows, ends):
            made_of = json.dumps([one.clip, one.placement, round(start, 2), what], sort_keys=True)
            ident = "graphic-" + hashlib.sha1(made_of.encode("utf-8", "surrogatepass")).hexdigest()[:10]
            while ident in taken:
                ident += "x"
            taken.add(ident)
            out.append({"id": ident, "file": one.clip, "start": round(start, 3), "end": round(end, 3), "kind": "media",
                        "media": what.get("media") or cards.name_for(ident), "from": one.offset, "placement": one.placement,
                        **({"spot": spot} if spot else {}), **({"card": what["card"]} if "card" in what else {})})
    return out


def _without_blinks(found: Sequence[dict], new: Sequence[dict], fixed: set) -> None:
    """
    Whoever talks is not shown alone for just a moment between a new graphic behind them and another: the one before
    stays until then, unless it is someone's, or in `fixed`: it was said how long it is to stay.
    """
    behind = sorted((layer for layer in (*found, *new) if layer["kind"] == "media" and layer["placement"] == "behind"),
                    key=lambda layer: layer["start"])
    ours = {layer["id"] for layer in new}
    longest = popups.PACES["behind"].longest
    for n, one in enumerate(behind):
        after = next((other for other in behind[n + 1:] if layers.same_clip(one, other)), None)
        if after is None or one["id"] not in ours and not (after["id"] in ours and one.get("auto") is True) or one["id"] in fixed:
            continue
        alone = after["start"] - one["end"]
        if 0 < alone < popups.ALONE or 0 < alone < popups.WAITS and after["start"] - one["start"] <= longest:
            one["end"] = after["start"]


def change(folder: Path, edit: script.Edit, s: Dict[str, Any], remove: Sequence[str], wanted: Optional[object]) -> None:
    """Takes graphics away, then adds those that are wanted: both are written, or nothing is."""
    before = layers.load(folder)
    found = before
    if remove:
        there = {layer["id"] for layer in found}
        for ident in remove:
            if ident != "auto" and ident not in there:
                raise SystemExit(f'There is no "{printable(ident)}" in {layers.FILE}')
        found = [layer for layer in found if layer["id"] not in remove and not ("auto" in remove and layer.get("auto") is True)]
    taken_away, made_way, layered = len(before) - len(found), 0, []
    if wanted is not None:
        fmt = output_format(s["aspect"], s["resolution"], s["fps"])
        clips = _clips(folder, edit)
        if not isinstance(wanted, list):
            raise SystemExit("What to add must be a list of graphics")
        new: List[New] = []
        for n, each in enumerate(wanted, 1):
            try:
                new.append(_read(folder, edit, clips, each, f"graphic {n}", popups.PLACEMENT.get(s["popups"], "popup")))
            except SystemExit as err:
                raise SystemExit(f"graphic {n}: {err}")
        if not new:
            raise SystemExit("There is nothing in the list to add")
        new.sort(key=lambda one: (one.cut, one.start))
        _ends(edit, clips, new)
        found, made_way = _made_room(found, new)
        rooms: Dict[str, str] = {}

        def spot(one: New, n: int) -> Optional[str]:
            if one.placement == "behind":
                return popups.side(n, is_wide(fmt))
            if one.placement == "popup":
                if one.clip not in rooms:
                    rooms[one.clip] = popups.room(folder / one.clip, summarize.probe_clip(folder / one.clip), s["fit"], fmt)
                return rooms[one.clip]
            return None

        layered = _made(new, {layer["id"] for layer in found}, spot)
        starts = {(one.clip, round(one.last, 3)) for one in new if one.seconds is not None}
        _without_blinks(found, layered, {layer["id"] for layer in layered if (layer["file"], layer["start"]) in starts})
        if len(found) + len(layered) > layers.MAX_LAYERS:
            raise SystemExit(f"{layers.FILE} holds {layers.MAX_LAYERS} at most, and there are {len(found)}")
    if layers.load(folder) != before:
        raise SystemExit(f"{layers.FILE} has changed meanwhile, so it is left alone. List it again.")
    layers.save(folder, [*found, *layered])
    if taken_away:
        print(f"Took away {taken_away}.")
    if layered:
        way = "" if not made_way else f"; {made_way} that had come up by {'itself' if made_way == 1 else 'themselves'} made way"
        print(f"Added {len(wanted)} graphic{'' if len(wanted) == 1 else 's'}{way}:")   # type: ignore[arg-type]
        show(folder, edit, s, sorted({each["sentence"] for each in wanted}))   # type: ignore[union-attr]
    print(f"To see it on the video, render: {script.render_command(folder)}")


def _typed(source: str) -> object:
    """What is to be added, from a file or from what is typed."""
    try:
        text = sys.stdin.read(layers.MAX_BYTES) if source == "-" else Path(source).read_text(encoding="utf-8")
        return json.loads(text)
    except (ValueError, RecursionError) as err:
        raise SystemExit(f"What to add is not JSON: {err}")


def main(argv: Optional[Sequence[str]] = None) -> None:
    p = argparse.ArgumentParser(description="What is on screen for each sentence, and changing it by the words said.")
    p.add_argument("folder", type=Path, help="the project folder")
    p.add_argument("--short", metavar="NAME", help="go by this short instead of the main video")
    p.add_argument("--remove", metavar="LIST", help='take these away: names from the list, or "auto" for all that came by themselves')
    p.add_argument("--add", metavar="FILE", help="put these graphics on their words: JSON, from a file or - for what is typed")
    args = p.parse_args(argv)
    if not args.folder.is_dir():
        sys.exit(f"{args.folder} is not a folder")
    folder = args.folder.resolve()
    try:
        wanted = _typed(args.add) if args.add is not None else None
        remove = [ident.strip() for ident in (args.remove or "").split(",") if ident.strip()]
        edit = script.read(folder, args.short)
        s = settings.load(folder, name=edit.version.settings)
        if wanted is None and args.remove is None:
            show(folder, edit, s)
        else:
            change(folder, edit, s, remove, wanted)
    except OSError as err:
        sys.exit(settings.no_codes(str(err)))
    except SystemExit as err:   # names from the project are in these messages
        sys.exit(settings.no_codes(err.code) if isinstance(err.code, str) else err.code)


if __name__ == "__main__":
    main()
