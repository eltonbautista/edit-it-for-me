#!/usr/bin/env python3
"""
suggest.py - pre-fill a cut list so you only delete what you don't want.

For every clip it finds the shots (scene changes, ffmpeg), flags the junk (dark, blurry, shaky: junk.py) and the
quiet stretches, then keeps the clean part of each shot, at most --max-length seconds of its sharpest moment.
Order follows the clips. With --target the weakest picks are dropped until the reel fits.

Usage:
  python3 suggest.py clips/                      # print the suggested cuts
  python3 suggest.py clips/ --write              # write clips/cuts.txt (never over an existing file; --force to)
  python3 suggest.py clips/ --target 30
"""
import argparse
import json
import os
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import junk as junk_mod  # noqa: E402
import layers  # noqa: E402
import media  # noqa: E402
import settings  # noqa: E402
import summarize  # noqa: E402
from reel_maker import VIDEO_EXTS, Segment, probe, speech_ranges  # noqa: E402
from render import replacing  # noqa: E402

CACHE_NAME = ".analysis-cache.json"
CACHE_VERSION = 2
MIN_LENGTH = 1.5
MAX_LENGTH = 6.0
SCENE_THRESHOLD = 0.4
SPEECH_PAD = 0.25
SPEECH_COVERAGE = 0.7   # only trim to speech in a clip that is quiet for at least this much of the time


@dataclass
class Analysis:
    file: str
    duration: float
    scenes: List[float]
    junk: List[dict]                 # {"start", "end", "reason"}
    sharpness: List[float]           # mean sharpness of each second
    speech: List[Tuple[float, float]]  # the parts that are not silent
    silent_clip: bool = False

    @property
    def junk_ranges(self) -> List[junk_mod.Junk]:
        return [junk_mod.Junk(j["start"], j["end"], j["reason"]) for j in self.junk]


@dataclass
class Pick:
    file: str
    start: float
    end: float
    score: float


@dataclass
class Skipped:
    file: str
    start: float
    end: float
    reason: str


@dataclass
class Suggestion:
    picks: List[Pick] = field(default_factory=list)
    skipped: List[Skipped] = field(default_factory=list)


# ---------------------------------------------------------------- the choosing (pure, no video needed)

def _subtract(start: float, end: float, bad: List[Tuple[float, float]]) -> List[Tuple[float, float]]:
    """[start, end] minus the `bad` ranges."""
    pieces, pos = [], start
    for b0, b1 in sorted(bad):
        if b1 <= pos or b0 >= end:
            continue
        if b0 > pos:
            pieces.append((pos, b0))
        pos = max(pos, b1)
    if pos < end:
        pieces.append((pos, end))
    return pieces


def _intersect(a: List[Tuple[float, float]], b: List[Tuple[float, float]]) -> List[Tuple[float, float]]:
    out = []
    for a0, a1 in a:
        for b0, b1 in b:
            lo, hi = max(a0, b0), min(a1, b1)
            if hi > lo:
                out.append((lo, hi))
    return out


def _window_score(sharpness: List[float], start: float, end: float) -> float:
    if not sharpness:
        return 1.0
    lo = min(int(start), len(sharpness) - 1)
    hi = max(lo + 1, min(int(np.ceil(end)), len(sharpness)))
    return float(np.mean(sharpness[lo:hi]))


def _best_window(sharpness: List[float], start: float, end: float, length: float) -> Tuple[float, float]:
    """The `length`-second part of [start, end] with the highest mean sharpness (steps of half a second)."""
    if end - start <= length:
        return start, end
    best, best_score = start, -1.0
    t = start
    while t + length <= end + 1e-9:
        score = _window_score(sharpness, t, t + length)
        if score > best_score:
            best, best_score = t, score
        t += 0.5
    return best, best + length


def suggest(analyses: List[Analysis], min_length: float = MIN_LENGTH, max_length: float = MAX_LENGTH,
            target: Optional[float] = None) -> Suggestion:
    result = Suggestion()
    every = [v for clip in analyses for v in clip.sharpness]
    usual = float(np.median(every)) if every else 1.0   # picks are ranked against all the footage, not just their own clip
    for clip in analyses:
        bad = [(j["start"], j["end"]) for j in clip.junk]
        for j in clip.junk:
            result.skipped.append(Skipped(clip.file, j["start"], j["end"], j["reason"]))

        quiet_clip = False
        if clip.speech:
            covered = sum(e - s for s, e in clip.speech)
            quiet_clip = covered < SPEECH_COVERAGE * clip.duration
        talking = [(max(0.0, s - SPEECH_PAD), min(clip.duration, e + SPEECH_PAD)) for s, e in clip.speech]

        cuts = [0.0] + [t for t in clip.scenes if 0.0 < t < clip.duration] + [clip.duration]
        for a, b in zip(cuts, cuts[1:]):
            pieces = _subtract(a, b, bad)
            if quiet_clip:
                pieces = _intersect(pieces, talking)
            for p0, p1 in pieces:
                if p1 - p0 < min_length:
                    continue
                s, e = _best_window(clip.sharpness, p0, p1, max_length)
                score = _window_score(clip.sharpness, s, e) / usual if usual > 0 else 1.0
                result.picks.append(Pick(clip.file, round(s, 2), round(e, 2), round(score, 3)))

    if target is not None:
        while len(result.picks) > 1 and sum(p.end - p.start for p in result.picks) > target:
            worst = min(range(len(result.picks)), key=lambda i: result.picks[i].score)
            dropped = result.picks.pop(worst)
            result.skipped.append(Skipped(dropped.file, dropped.start, dropped.end, "over the target length"))
    return result


def format_cuts(result: Suggestion, header: str = "") -> str:
    lines = ["# Suggested by suggest.py: delete the lines you don't want, or ask Claude to rework them."]
    if header:
        lines.append(f"# {header}")
    for p in result.picks:
        lines.append(f"{p.file} {p.start:.2f} {p.end:.2f}")
    for s in sorted(result.skipped, key=lambda s: (s.file, s.start)):
        lines.append(f"# skipped {s.file} {s.start:.1f}-{s.end:.1f}s: {s.reason}")
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------- looking at the clips

def _sharpness_per_second(series: junk_mod.Series) -> List[float]:
    n = int(len(series.sharpness) // series.fps)
    if n == 0:
        return [float(series.sharpness.mean())] if len(series.sharpness) else []
    return [float(series.sharpness[i * series.fps:(i + 1) * series.fps].mean()) for i in range(n)]


def analyze_clip(path: Path) -> Analysis:
    info = summarize.probe_clip(path)
    series = junk_mod.measure(path, (info["width"], info["height"]))
    speech: List[Tuple[float, float]] = []
    if info["hasAudio"]:
        seg = Segment(path, 0.0, None, probe(path))
        speech = [(round(s, 2), round(e, 2)) for s, e in speech_ranges(seg, -35.0, 0.7)]
    return Analysis(
        file=path.name,
        duration=info["duration"],
        scenes=summarize.detect_scenes(path, SCENE_THRESHOLD),
        junk=[asdict(j) for j in junk_mod.find_junk(series)],
        sharpness=_sharpness_per_second(series),
        speech=speech,
        silent_clip=not info["hasAudio"],
    )


def _load_cache(folder: Path) -> Dict[str, dict]:
    try:
        data = json.loads((folder / CACHE_NAME).read_text(encoding="utf-8"))
        return data if data.get("version") == CACHE_VERSION else {}
    except (OSError, ValueError):
        return {}


def footage(folder: Path, exclude: Sequence[str] = ()) -> List[Path]:
    """
    The clips in the folder, by name: not hidden files, not renders, not the names in `exclude`, and not an empty file,
    which is a recording going on.
    """
    return sorted(f for f in folder.iterdir()
                  if f.is_file() and f.suffix.lower() in VIDEO_EXTS and not f.name.startswith(".")
                  and f.name != "reel.mp4" and not f.name.startswith("reel_") and f.name not in exclude
                  and f.stat().st_size)


def analyze_folder(folder: Path, say=print, exclude: Sequence[str] = ()) -> List[Analysis]:
    """Analyses of every clip in the folder (cached by file size and modified time, so a second run is instant)."""
    paths = media.playable(footage(folder, exclude), say)
    if not paths:
        raise SystemExit(f"No video clips found in {folder}")
    cache = _load_cache(folder)
    fresh: Dict[str, dict] = {}
    out: List[Analysis] = []
    for i, path in enumerate(paths, 1):
        key = summarize.cache_key(path)
        if key in cache.get("clips", {}):
            entry = cache["clips"][key]
        else:
            say(f"[{i}/{len(paths)}] looking at {path.name}")
            try:
                entry = asdict(analyze_clip(path))
            except RuntimeError as err:
                print(f"warning: skipping {path.name}: {err}", file=sys.stderr)
                continue
        fresh[key] = entry
        entry = dict(entry)
        entry["speech"] = [tuple(r) for r in entry["speech"]]
        out.append(Analysis(**entry))
    with replacing(folder / CACHE_NAME) as part:
        part.write_text(json.dumps({"version": CACHE_VERSION, "clips": fresh}), encoding="utf-8")
    return out


def suggest_folder(folder: Path, target: Optional[float] = None, say=print, min_length: float = MIN_LENGTH,
                   max_length: float = MAX_LENGTH, exclude: Sequence[str] = ()) -> Suggestion:
    """`exclude`: file names that are not footage (the reference video)."""
    return suggest(analyze_folder(folder, say, exclude), min_length=min_length, max_length=max_length, target=target)


def main(argv: Optional[List[str]] = None) -> None:
    p = argparse.ArgumentParser(description="Suggest cuts: scene detection, minus dark/blurry/shaky parts.")
    p.add_argument("folder", type=Path)
    p.add_argument("--target", type=float, help="aim for a reel of about this many seconds")
    p.add_argument("--write", action="store_true", help="write FOLDER/cuts.txt instead of printing")
    p.add_argument("--force", action="store_true", help="with --write: replace an existing cuts.txt")
    args = p.parse_args(argv)
    if not args.folder.is_dir():
        sys.exit(f"{args.folder} is not a folder")
    broll = layers.media_names(layers.load(args.folder))   # laid over the reel, so never a cut of it
    others = [os.path.normpath(a["file"]) for a in settings.load(args.folder)["angles"][1:]]   # the same talk again
    result = suggest_folder(args.folder, args.target, exclude=broll + others)
    if not result.picks:
        sys.exit("Nothing to suggest: every part of every clip was flagged. Lower the bar or pick cuts by hand.")
    text = format_cuts(result)
    if not args.write:
        print(text, end="")
        return
    out = args.folder / "cuts.txt"
    if out.exists() and not args.force:
        sys.exit(f"{out} already exists: nothing written (use --force to replace it)")
    with replacing(out) as part:
        part.write_text(text, encoding="utf-8")
    total = sum(p.end - p.start for p in result.picks)
    print(f"Wrote {out}: {len(result.picks)} cuts, {total:.0f} s")


if __name__ == "__main__":
    main()
