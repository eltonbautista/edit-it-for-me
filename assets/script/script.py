#!/usr/bin/env python3
"""
script.py - the edit as numbered sentences, so that it can be read and changed without watching anything.

  python3 script.py FOLDER                       [12] 1:02.3 Jane: what is said, one sentence a line
  python3 script.py FOLDER --keep 1-5,8,12       rewrite cuts.txt from those sentences, in that order
  python3 script.py FOLDER --new-short NAME --keep 8-11
                                                 make shorts/NAME.txt from them, as "Make a short" does in the app
  python3 script.py FOLDER --where 8,12          which clip each is in, and where in the clip (for layers.json)

--short NAME works on that short instead of cuts.txt. The cut list it rewrites is kept beside it as <name>.bak.
A time is where the sentence starts in the edit as written: a render can move it (pauses taken out, cuts on the beat,
a length cap), and exports/<name>.srt has the times of the render.

A word is in a cut when the middle of it is, and a cut is divided where src/core/script.ts would divide it, so an edit
made here is the same as one made in the app.
"""
import argparse
import bisect
import json
import math
import re
import shlex
import sys
import unicodedata
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Callable, Dict, List, Mapping, Optional, Sequence, Set, Tuple

sys.path.insert(0, str(Path(__file__).resolve().parent))
import reel  # noqa: E402

if __name__ == "__main__":
    reel.use_project_python(__file__)   # before the imports below, which need what is in .venv

import captions  # noqa: E402
import media  # noqa: E402
import reel_maker  # noqa: E402
import settings  # noqa: E402
import shorts  # noqa: E402
import transcribe  # noqa: E402
from render import replacing  # noqa: E402

EPS = 1e-6              # a middle this close under a time counts as at it
MIN_CUT = 0.05          # seconds; a cut must be longer than this
SHORTEST = 6            # hundredths: the shortest piece that can be written
PAUSE_SECONDS = 1.2     # a pause this long ends a sentence that has no punctuation
SENTENCE_WORDS = 60     # and so does this many words
SENTENCE_END = re.compile(r"""[.?!…。？！]["'”’)]*$""")
TIME = re.compile(r"(\d+\.?\d*|\.\d+)")

Key = Tuple[int, int]   # (which cut, which word of the clip's transcript): one word in one place in the edit


@dataclass(frozen=True)
class Cut:
    file: str
    start: float
    end: Optional[float]
    lead: Tuple[str, ...] = ()   # the comment and blank lines above it, as written
    line: str = ""               # as written, to be written back while it still says this
    number: int = 0              # of that line


@dataclass(frozen=True)
class Said:
    cut: int
    index: int
    word: dict


@dataclass
class Sentence:
    cut: int                 # the first it is in
    at: float                # seconds into the edit
    words: List[Said]        # none: a cut in which nothing is said
    seconds: float = 0.0     # of such a cut


class Timeline:
    """One clip's words ordered by their middles, so a cut holds a run of them."""

    def __init__(self, words: Sequence[dict]) -> None:
        order = sorted(((w["start"] + w["end"]) / 2, n) for n, w in enumerate(words))
        self.mids = [mid for mid, _ in order]
        self.index = [n for _, n in order]
        self.words = [words[n] for _, n in order]

    def held(self, cut: Cut) -> range:
        first = bisect.bisect_left(self.mids, cut.start - EPS)
        return range(first, len(self.mids) if cut.end is None else bisect.bisect_left(self.mids, cut.end - EPS))


# ---------------------------------------------------------------- the cut list, as src/core/cutsFile.ts reads it

def _read_line(line: str) -> Optional[Tuple[str, float, Optional[float]]]:
    parts = line.rsplit(maxsplit=2)   # filename may contain spaces
    if len(parts) != 3:
        return None
    for time in parts[1:]:
        if time.lower() != "end" and not (len(time.split(":")) <= 3 and all(map(TIME.fullmatch, time.split(":")))):
            return None
    start, end = reel_maker.parse_time(parts[1]) or 0.0, reel_maker.parse_time(parts[2])
    if end is not None and not end - start > MIN_CUT:
        return None
    return parts[0], start, end


def parse_cuts(text: str, name: str = "cuts.txt") -> Tuple[List[Cut], List[str]]:
    """The cuts, and the comment lines after the last one. Stops at a line that is no cut."""
    rows = re.split(r"\r?\n", text)
    if rows[-1] == "":
        rows.pop()
    cuts: List[Cut] = []
    lead: List[str] = []
    for number, raw in enumerate(rows, 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            lead.append(raw)
            continue
        read = _read_line(line)
        if read is None:
            raise SystemExit(f"{name} line {number}: expected 'filename start end', the end after the start: {line}")
        cuts.append(Cut(*read, tuple(lead), raw, number))
        lead = []
    return cuts, lead


def _time(seconds: float) -> str:
    """Hundredths, or thousandths where rounding would move a time (one written by hand) and the words it holds."""
    for places in (2, 3):
        units = math.floor(seconds * 10 ** places + 0.5)
        minutes, rest = divmod(units, 60 * 10 ** places)
        if places == 3 or abs(units / 10 ** places - seconds) < EPS:
            break
    return f"{minutes}:{rest / 10 ** places:0{places + 3}.{places}f}"


def serialize(cuts: Sequence[Cut], trailing: Sequence[str], eol: str = "\n", final: bool = True) -> str:
    lines: List[str] = []
    for cut in cuts:
        lines += cut.lead
        fits = cut.line and _read_line(cut.line.strip()) == (cut.file, cut.start, cut.end)
        lines.append(cut.line if fits else
                     f"{cut.file} {_time(cut.start)} {'end' if cut.end is None else _time(cut.end)}")
    lines += trailing
    return eol.join(lines) + (eol if final and lines else "")


# ---------------------------------------------------------------- where a cut can be divided

def _hundredth(time: float) -> int:
    return math.floor((time + EPS) * 100)


def _window(timeline: Timeline, at: int) -> Tuple[int, float]:
    """The first and last hundredth a cut edge can be at to fall just before word `at`."""
    mids = timeline.mids
    return (_hundredth(mids[at - 1]) + 1 if at > 0 else 0,
            _hundredth(mids[at]) if at < len(mids) else math.inf)


def _edge(timeline: Timeline, at: int, want: float) -> float:
    """A cut edge just before word `at`, as near to `want` as cuts.txt can write it."""
    first, last = _window(timeline, at)
    return want if first > last else min(max(math.floor(want * 100 + 0.5), first), last) / 100


def _inseparable(timeline: Timeline, at: int) -> bool:
    """Words `at - 1` and `at` can't be put on two sides of a cut edge."""
    first, last = _window(timeline, at)
    return first > last


def _removed(timeline: Timeline, held: range, gone: Callable[[int], bool]) -> List[bool]:
    """Which of the words a cut holds go; words that can't be told apart go only when all of them do."""
    flags: List[bool] = []
    start = held.start
    while start < held.stop:
        end = start + 1
        while end < held.stop and _inseparable(timeline, end):
            end += 1
        flags += [all(gone(at) for at in range(start, end))] * (end - start)
        start = end
    return flags


def _divide(timeline: Timeline, cut: Cut, first: int, flags: Sequence[bool]) -> List[Cut]:
    """
    What is left of a cut without the flagged words (`flags` is one for each word it holds, from `first`), divided in
    the middle of the gap between two words. A short piece is widened as far as its words allow, and dropped if it is
    still too short.
    """
    words = timeline.words
    breaks = [first + n for n in range(1, len(flags)) if flags[n] != flags[n - 1]]
    if not breaks:
        return [] if flags and flags[0] else [cut]
    at = [first, *breaks, first + len(flags)]
    low = _edge(timeline, first, cut.start)
    high = None if cut.end is None else _edge(timeline, at[-1], cut.end)
    edges = [low, *(_edge(timeline, b, (words[b - 1]["end"] + words[b]["start"]) / 2) for b in breaks), high]

    pieces: List[Cut] = []
    for n, word in enumerate(at[:-1]):
        start, end = edges[n], edges[n + 1]
        if end is not None and math.floor((end - start) * 100 + 0.5) < SHORTEST:
            latest = min(_window(timeline, at[n + 1])[1] / 100, math.inf if high is None else high)
            end = max(end, min(latest, math.floor(start * 100 + SHORTEST + 0.5) / 100))
            earliest = max(_window(timeline, word)[0] / 100, low)
            start = min(start, max(earliest, math.floor(end * 100 - SHORTEST + 0.5) / 100))
            if end - start <= MIN_CUT + EPS:
                continue
        if not flags[word - first]:
            pieces.append(replace(cut, start=start, end=end))
    return [replace(piece, lead=() if n else cut.lead) for n, piece in enumerate(pieces)]


# ---------------------------------------------------------------- sentences

def short_of(cuts: Sequence[Cut], timelines: Mapping[str, Timeline], keys: Set[Key],
             whole: Set[int] = frozenset()) -> List[Tuple[int, Cut]]:
    """
    The cuts that play exactly the words in `keys`, and the cuts in `whole` (those without speech), in the order they
    play, each with the number of the cut it is from. The same as shortCuts in src/core/shorts.ts.
    """
    homes = {cut for cut, _ in keys}
    out: List[Tuple[int, Cut]] = []
    for n, cut in enumerate(cuts):
        if n in whole:
            out.append((n, cut))
        elif n in homes:
            timeline = timelines[cut.file]
            held = timeline.held(cut)
            flags = _removed(timeline, held, lambda at: (n, timeline.index[at]) not in keys)
            out += [(n, piece) for piece in _divide(timeline, cut, held.start, flags)]
    return out


def sentences(cuts: Sequence[Cut], timelines: Mapping[str, Timeline], clips: Mapping[str, str],
              lengths: Sequence[float]) -> List[Sentence]:
    """
    The edit a sentence at a time: one ends at closing punctuation, a change of speaker or clip, a jump back in the
    clip, a long pause, or after many words; never between words no cut could part. A cut in which nothing is said has
    a line of its own. `clips` names each cut's file however it is written.
    """
    out: List[Sentence] = []
    offset = 0.0
    last: Optional[Tuple[str, int, int, dict]] = None   # clip, place in its timeline, cut, word
    for n, (cut, length) in enumerate(zip(cuts, lengths)):
        timeline, clip = timelines[cut.file], clips[cut.file]
        held = timeline.held(cut)
        if not held:
            out.append(Sentence(n, offset, [], length))
            last = None
        for at in held:
            word = timeline.words[at]
            fresh = last is None
            if last is not None:
                before_clip, before_at, before_cut, before = last
                same_cut = before_cut == n
                fresh = not (same_cut and _inseparable(timeline, at)) and (
                    before_clip != clip or at <= before_at or before.get("speaker") != word.get("speaker")
                    or SENTENCE_END.search(before["text"]) is not None
                    or same_cut and word["start"] - before["end"] > PAUSE_SECONDS + EPS
                    or len(out[-1].words) >= SENTENCE_WORDS)
            if fresh:
                out.append(Sentence(n, offset + max(word["start"] - cut.start, 0.0), []))
            out[-1].words.append(Said(n, timeline.index[at], word))
            last = (clip, at, n, word)
        offset += length
    return out


def numbers(text: str, count: int) -> List[int]:
    """"1-5,8,3" as the sentences it names, in that order. A range counts up, and none is named twice."""
    out: List[int] = []
    for part in text.split(","):
        found = re.fullmatch(r"\s*(\d{1,18})\s*(?:-\s*(\d{1,18})\s*)?", part)
        if not found:
            raise SystemExit(f'"{text}": give the sentences as numbers and ranges, such as 1-5,8,12')
        first, last = int(found[1]), int(found[2] or found[1])
        if not (1 <= first <= count and 1 <= last <= count):
            raise SystemExit(f"{part.strip()}: there are {count} sentences, numbered from 1")
        if last < first:
            raise SystemExit(f"{part.strip()}: a range counts up (name them one by one to play them backwards)")
        for n in range(first, last + 1):
            if n in out:
                raise SystemExit(f"{text}: {n} is named twice")
            out.append(n)
    return out


def kept(cuts: Sequence[Cut], timelines: Mapping[str, Timeline], script: Sequence[Sentence],
         chosen: Sequence[int]) -> List[Tuple[int, Cut]]:
    """The cuts that play the chosen sentences in that order. Numbers that run on are taken together, as one stretch."""
    runs: List[List[int]] = []
    for n in chosen:
        if runs and n == runs[-1][-1] + 1:
            runs[-1].append(n)
        else:
            runs.append([n])
    out: List[Tuple[int, Cut]] = []
    used: Set[int] = set()
    for run in runs:
        lines = [script[n - 1] for n in run]
        keys = {(said.cut, said.index) for line in lines for said in line.words}
        for n, cut in short_of(cuts, timelines, keys, {line.cut for line in lines if not line.words}):
            out.append((n, replace(cut, lead=()) if n in used else cut))   # a cut's comment is written once
            used.add(n)
    return out


# ---------------------------------------------------------------- the project

@dataclass
class Edit:
    """One version of the edit as it was read: cuts.txt or a short's cut list, with what its clips say."""
    version: shorts.Version
    raw: bytes
    cuts: List[Cut]
    trailing: List[str]
    timelines: Dict[str, Timeline]
    sentences: List[Sentence]
    lengths: List[float]


def render_command(folder: Path) -> str:
    """The end of a message that sends the reader to the render, with the folder quoted for a terminal."""
    if any(unicodedata.category(c) == "Cc" for c in str(folder)):
        return ("no command can be given for this folder: its path has characters that can't be typed, so rename "
                "the folder")
    return f"python3 assets/script/reel.py {shlex.quote(str(folder))}"


def read(folder: Path, short: Optional[str]) -> Edit:
    if short is not None:
        names = shorts.listed(folder, lambda note: print(note, file=sys.stderr))
        if short not in names:
            raise SystemExit(f'There is no short "{short}" (there are: {", ".join(names) or "none"})')
    version = shorts.version(short)
    path = settings.own_file(folder, version.cuts)
    if not path.is_file():
        raise SystemExit(f"There is no {version.cuts}: rendering makes one: {render_command(folder)}")
    raw = path.read_bytes()
    try:
        cuts, trailing = parse_cuts(raw.decode("utf-8"), version.cuts)
    except UnicodeDecodeError:
        raise SystemExit(f"{version.cuts} is not UTF-8 text")
    if not cuts:
        raise SystemExit(f"{version.cuts} has no cuts")
    media.check(folder, [(cut.file, f"{version.cuts} line {cut.number}") for cut in cuts])

    seconds: Dict[str, float] = {}
    timelines: Dict[str, Timeline] = {}
    clips: Dict[str, str] = {}
    silent: List[str] = []
    for cut in cuts:
        if cut.file in seconds:
            continue
        if not (folder / cut.file).is_file():
            raise SystemExit(f"{version.cuts} line {cut.number}: {cut.file} is not there")
        try:
            seconds[cut.file] = reel_maker.probe(folder / cut.file).duration
        except RuntimeError as err:
            raise SystemExit(f"{version.cuts} line {cut.number}: {err}")
        data = transcribe.load(folder, cut.file)
        if data is None:
            silent.append(cut.file)
            continue
        timelines[cut.file] = Timeline(data["words"])
        clips[cut.file] = transcribe.clip_name(folder, folder / cut.file)
    if silent:
        raise SystemExit(f"No transcript for {', '.join(silent)} (or the clip has changed since). Rendering makes it: "
                         f"{render_command(folder)}")
    lengths = []
    for cut in cuts:
        end = seconds[cut.file]   # as the render does: an end past the clip's stops there
        if cut.end is not None and cut.end <= end + 0.05:
            end = cut.end
        lengths.append(max(end - cut.start, 0.0))
    return Edit(version, raw, cuts, trailing, timelines, sentences(cuts, timelines, clips, lengths), lengths)


def _stamp(seconds: float) -> str:
    tenths = math.floor(seconds * 10 + 0.5)
    return f"{tenths // 600}:{tenths % 600 / 10:04.1f}"


def told(edit: Edit, n: int) -> str:
    """The sentence of this number as it is listed."""
    sentence = edit.sentences[n - 1]
    if sentence.words:
        speaker = sentence.words[0].word.get("speaker")
        who = f"{captions.printable(speaker)}: " if isinstance(speaker, str) else ""
        said = who + words_of(sentence)
    else:
        file = captions.printable(edit.cuts[sentence.cut].file)
        said = f"(no speech, {sentence.seconds:.1f} s of {file})"
    return f"[{n}] {_stamp(sentence.at)} {said}"


def words_of(sentence: Sentence) -> str:
    return " ".join(filter(None, (captions.printable(said.word["text"]) for said in sentence.words)))


def ending(edit: Edit) -> str:
    return f"The edit ends at {_stamp(sum(edit.lengths))}."


def show(edit: Edit) -> None:
    for n in range(1, len(edit.sentences) + 1):
        print(told(edit, n))
    print(ending(edit))


def where(edit: Edit, chosen: Sequence[int]) -> None:
    """Each sentence's clip and the seconds of the clip it takes: what a layer in layers.json is placed by."""
    for n in chosen:
        sentence = edit.sentences[n - 1]
        cut = edit.cuts[sentence.cut]
        if sentence.words:
            last = sentence.words[-1]
            cut = edit.cuts[last.cut]
            start, end = sentence.words[0].word["start"], last.word["end"]
        else:
            start, end = cut.start, cut.start + sentence.seconds
        print(f"[{n}] {captions.printable(cut.file)} {start:.2f}-{end:.2f}")


def rewrite(folder: Path, edit: Edit, chosen: Sequence[int]) -> None:
    """Writes the version's cut list from the chosen sentences, keeping the one before as .bak."""
    pieces = kept(edit.cuts, edit.timelines, edit.sentences, chosen)
    new = [cut for _, cut in pieces]
    first = edit.cuts[0]
    if new and all(n for n, _ in pieces):   # the first cut's comments open the file: they stay there
        new[0] = replace(new[0], lead=first.lead + new[0].lead)
    crlf = b"\r\n" in edit.raw
    text = serialize(new, edit.trailing, "\r\n" if crlf else "\n", edit.raw.endswith(b"\n"))
    name = edit.version.cuts
    path = folder / name
    if text.encode("utf-8") == edit.raw:
        print(f"{name} already plays that: nothing written")
        return
    with replacing(path) as part:
        part.write_bytes(text.encode("utf-8"))
        if not path.is_file() or path.read_bytes() != edit.raw:
            raise SystemExit(f"{name} has changed since it was read, so it is left alone. List it again.")
        with replacing(folder / f"{name}.bak") as backup:
            backup.write_bytes(edit.raw)
    print(f"Wrote {name} ({len(new)} cut(s)). The one before is {name}.bak. The sentences have new numbers: list again.")
    plays = [(cut.file, cut.start, cut.end) for cut in new]
    if (edit.version.name is None and (folder / "narration.txt").exists()
            and plays != [(cut.file, cut.start, cut.end) for cut in edit.cuts]):
        print("narration.txt has one line for each cut, and the cuts have changed: it needs checking.")


def new_short(folder: Path, edit: Edit, name: str, chosen: Sequence[int]) -> None:
    """Makes shorts/<name>.txt and its settings by the app's rules (src/store/newShort.ts): nothing is written over."""
    problem = settings.short_name_problem(name, shorts.listed(folder, lambda _: None))
    if problem:
        raise SystemExit(f'"{name}" can\'t be the short\'s name: {problem}')
    mine = shorts.version(name)
    root = settings.own_folder(folder, shorts.FOLDER)
    # a render left from an earlier short of the name would be shown as this one's
    wanted = {settings.name_key(path) for path in (mine.settings, mine.cuts, mine.output)}
    for path in sorted(root.iterdir()) if root.is_dir() else []:
        if settings.name_key(f"{shorts.FOLDER}/{path.name}") in wanted:
            raise SystemExit(f"{shorts.FOLDER}/{path.name} is already there. Choose another name, or delete that file.")
    options = shorts.options(settings.load(folder, name=edit.version.settings))
    cuts = [cut for _, cut in kept(edit.cuts, edit.timelines, edit.sentences, chosen)]
    root.mkdir(exist_ok=True)
    try:
        with replacing(folder / mine.settings) as part:
            part.write_text(json.dumps(options, indent=2) + "\n", encoding="utf-8")
        with replacing(folder / mine.cuts) as part:   # last: a cut list is what makes it a short
            part.write_bytes(serialize(cuts, []).encode("utf-8"))
    except BaseException:
        for file in (mine.cuts, mine.settings):
            (folder / file).unlink(missing_ok=True)
        raise
    print(f"Made {mine.cuts} ({len(cuts)} cut(s)) and {mine.settings}")


def main(argv: Optional[Sequence[str]] = None) -> None:
    p = argparse.ArgumentParser(description="The edit as numbered sentences, and a new cut list from the numbers.")
    p.add_argument("folder", type=Path, help="the project folder")
    p.add_argument("--short", metavar="NAME", help="work on this short instead of cuts.txt")
    action = p.add_mutually_exclusive_group()
    action.add_argument("--keep", metavar="LIST", help="rewrite the cut list from these sentences, such as 1-5,8,12")
    action.add_argument("--where", metavar="LIST", help="show which part of which clip these sentences are")
    p.add_argument("--new-short", metavar="NAME", help="make a short from the sentences in --keep")
    args = p.parse_args(argv)
    if args.new_short is not None and args.keep is None:
        p.error("--new-short needs --keep")
    if not args.folder.is_dir():
        sys.exit(f"{args.folder} is not a folder")
    folder = args.folder.resolve()
    try:
        edit = read(folder, args.short)
        if args.where is not None:
            where(edit, numbers(args.where, len(edit.sentences)))
        elif args.keep is None:
            show(edit)
        elif args.new_short is not None:
            new_short(folder, edit, args.new_short, numbers(args.keep, len(edit.sentences)))
        else:
            rewrite(folder, edit, numbers(args.keep, len(edit.sentences)))
    except OSError as err:
        sys.exit(settings.no_codes(str(err)))
    except SystemExit as err:   # names from the project are in these messages
        sys.exit(settings.no_codes(err.code) if isinstance(err.code, str) else err.code)


if __name__ == "__main__":
    main()
