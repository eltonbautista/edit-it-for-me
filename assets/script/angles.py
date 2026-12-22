"""
angles.py - several cameras on one conversation.

The first angle in the settings is the main one: cuts.txt cuts it, its sound is the reel's and its transcript says who
is speaking. The others are lined up with it by how loud their sound is from moment to moment, and direct() then says
which of them each frame of the reel shows, going by who is speaking except where the user asked for one
(layers.json). Only the picture changes: the shots it gives play the same frames of the main camera, so the sound, the
captions and everything laid over the reel stay as they are.
"""
import json
import math
import os
import subprocess
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np

import media
import settings
from render import CACHE, Panel, Shot, from_zero, last_frame_time, replacing, round_half_up

VERSION = 1              # raise when the way an offset is measured changes, so it is measured again
REMEMBERED = "angles.json"   # in the cache folder
RATE = 8000              # samples a second the loudness is taken from
STEP = 0.01              # seconds one loudness value covers

# lining up. Lengths are in loudness values, 100 a second
WINDOW = 6000            # one place that is compared; short enough for drifting clocks not to matter within it
SHORTEST = 1000          # a place in a short recording
PLACES = 12
AUDIBLE = 6.0            # dB between the quiet and the loud parts of a place with something to go by
ALIKE = 0.5              # how alike two places must be (1: the same) to be believed
RIVAL = 0.8              # and no other place may come this close to it
CERTAIN = 0.75           # alike enough for one place alone to be enough
MAX_DRIFT = 3e-4         # seconds a second: about a second an hour, far more than recorders drift
SPAN = 120.0             # seconds between places before a drift can be told from a rounding
ASTRAY = 0.05            # seconds a place may be from the steady line; further is a jump
SURE = 0.5               # confidence below this stops the render

# which camera shows. Lengths are in seconds
SHORTEST_PICTURE = 1.5
QUICK_TURNS, QUICK_WITHIN = 4, 8.0   # this many turns starting within this long: show both
LONG_TURN, LOOK = 15.0, 2.5          # after this long of one person, look at the other for this long

FULL = (0.0, 0.0, 1.0, 1.0)
BESIDE = ((0.0, 0.0, 0.5, 1.0), (0.5, 0.0, 0.5, 1.0))
STACKED = ((0.0, 0.0, 1.0, 0.5), (0.0, 0.5, 1.0, 0.5))
SMALL = (0.66, 0.66, 0.3, 0.3)       # the corner; render.py places it as it does corner B-roll
SPLIT, CORNER, AWAY = -1, -2, -3     # besides an angle's number: what a frame of the reel shows


@dataclass(frozen=True)
class Angle:
    src: Path
    speaker: Optional[str]
    offset: float = 0.0    # seconds to add to a time in the main clip to get the same moment in this one, at its start
    drift: float = 0.0     # and how many more for each second of the main clip: the two clocks differ
    frames: int = 0        # how long it recorded, in frames of the reel's rate


# ---------------------------------------------------------------- lining up

def loudness(src: Path) -> np.ndarray:
    """
    The clip's loudness in dB, a value per 10 ms from its start; empty when it has no sound. It is read in small
    pieces and only these values are kept.
    """
    options, retime = from_zero(src, audio=True)
    process = subprocess.Popen(
        ["ffmpeg", "-v", "error", *options, "-format_whitelist", media.FORMATS, "-i", str(src), "-map", "0:a:0",
         "-af", f"{retime}aresample={RATE}:async=1:first_pts=0", "-ac", "2", "-f", "s16le", "-"],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    size = round(RATE * STEP) * 2   # samples in one value, both sides
    found: List[np.ndarray] = []
    try:
        while True:
            raw = process.stdout.read(size * 2 * 1000)
            samples = np.frombuffer(raw, np.int16, count=len(raw) // (size * 2) * size).reshape(-1, size)
            if not len(samples):
                break
            power = np.mean(np.square(samples / 32768), axis=1)   # squared first: opposite sides don't cancel
            found.append(10 * np.log10(np.maximum(power, 1e-10)).astype(np.float32))
    finally:
        process.kill()
        process.wait()
    return np.concatenate(found) if found else np.zeros(0, np.float32)


def _shape(levels: np.ndarray) -> np.ndarray:
    """What two recordings of one sound share: its rises and falls, without either recorder's level or noise."""
    held = np.maximum(levels.astype(float), np.percentile(levels, 20))
    total = np.concatenate([[0.0], np.cumsum(held)])
    at = np.arange(len(held))
    low, high = np.maximum(at - 100, 0), np.minimum(at + 100, len(held))
    return held - (total[high] - total[low]) / (high - low)


def _find(piece: np.ndarray, whole: np.ndarray, spectrum: np.ndarray, size: int) -> Tuple[float, float, float]:
    """
    Where in `whole` the `piece` is heard: (position, how alike they are there, how close the next best place
    comes). The piece may hang off either end by half of itself.
    """
    n, total = len(piece), len(whole)
    lags = np.arange(-(n // 2), total - n // 2)
    first, last = np.maximum(-lags, 0), np.minimum(total - lags, n)
    mine = np.concatenate([[0.0], np.cumsum(np.square(piece))])
    theirs = np.concatenate([[0.0], np.cumsum(np.square(whole))])
    own, other = mine[last] - mine[first], theirs[lags + last] - theirs[lags + first]
    both = np.fft.irfft(spectrum * np.conj(np.fft.rfft(piece, size)), size)[lags % size]
    overlap = last - first
    heard = (own > overlap) & (other > overlap)   # 1 dB of rise and fall at the least
    alike = np.where(heard, both / np.sqrt(np.where(heard, own * other, 1.0)), 0.0)
    score = alike * np.sqrt(overlap)   # a long likeness says more than a short one
    best = int(np.argmax(score))
    if score[best] <= 0:
        return 0.0, 0.0, 1.0
    away = np.abs(lags - lags[best]) > 100
    rival = float(score[away].max(initial=0.0) / score[best])
    nudge = 0.0
    if 0 < best < len(lags) - 1:   # between two values, from the shape of the peak
        before, peak, after = alike[best - 1:best + 2]
        bend = before - 2 * peak + after
        if bend < 0:
            nudge = float(np.clip((before - after) / (2 * bend), -0.5, 0.5))
    return float(lags[best]) + nudge, float(alike[best]), rival


def fit(main: np.ndarray, other: np.ndarray) -> Tuple[float, float, float]:
    """
    (offset, drift, confidence 0-1) from each recording's loudness per 10 ms: the moment at `t` seconds of main is at
    t + offset + drift * t of other. Places all along the shorter one are looked for in the longer one, and a steady
    line is drawn through where they are found.
    """
    nothing = (0.0, 0.0, 0.0)
    if min(len(main), len(other)) < 100:
        return nothing
    main_is_longer = len(main) >= len(other)
    long, short = (main, other) if main_is_longer else (other, main)
    size = int(min(len(short), WINDOW, max(SHORTEST, len(short) // 4)))
    whole, shape = _shape(long), _shape(short)
    bins = 1 << (len(whole) + size).bit_length()
    spectrum = np.fft.rfft(whole, bins)

    found = []   # (seconds into main, seconds to add, how alike)
    usable = 0
    for start in np.linspace(0, len(short) - size, min(PLACES, len(short) // size)).astype(int):
        low, high = np.percentile(short[start:start + size], [10, 90])
        if high - low < AUDIBLE:
            continue
        usable += 1
        at, alike, rival = _find(shape[start:start + size], whole, spectrum, bins)
        if alike >= ALIKE and rival <= RIVAL:
            in_main, in_other = (at, start) if main_is_longer else (start, at)
            found.append(((in_main + size / 2) * STEP, (in_other - in_main) * STEP, alike))
    if not found or (len(found) == 1 and usable > 2 and found[0][2] < CERTAIN):
        return nothing

    times, adds, alikes = (np.array(column) for column in zip(*found))
    if np.ptp(times) >= SPAN:
        drift, start = np.polyfit(times, adds, 1)
    else:
        drift, start = 0.0, np.median(adds)
    if abs(drift) > MAX_DRIFT or np.abs(adds - start - drift * times).max() > ASTRAY:
        return float(np.median(adds)), 0.0, 0.0   # a jump: one of them stopped, or these are not the same talk
    return float(start), float(drift), float(min(np.median(alikes), 1.0))


def offset(main: np.ndarray, other: np.ndarray) -> Tuple[float, float]:
    """(seconds to add to main time to get other time, confidence 0-1), at the middle of what both recorded."""
    start, drift, confidence = fit(main, other)
    middle = (max(0.0, -start) + min(len(main) * STEP, len(other) * STEP - start)) / 2
    return start + drift * middle, confidence


def _kept(store: Path) -> Dict[str, List[float]]:
    """What earlier renders measured. The file may come with a shared project, so anything odd is not believed."""
    try:
        data = json.loads(store.read_text(encoding="utf-8"))
        return {key: value for key, value in data.items()
                if len(value) == 3 and all(settings.is_number(x) for x in value)}
    except (OSError, ValueError, AttributeError, TypeError, RecursionError):
        return {}


def line_up(folder: Path, chosen: Sequence[Dict[str, Any]], fps: int, say: Callable[[str], None]) -> List[Angle]:
    """
    The angles of the settings (two or more) measured against the first. Stops, naming the files, when one is missing,
    has no sound or picture, or can't be lined up. Each pair is measured once, until one of its files changes.
    """
    where = f'"angles" in {settings.SETTINGS_FILE}'
    names = [angle["file"] for angle in chosen]
    paths = [settings.inside(folder, name, where) for name in names]
    for n, (name, path) in enumerate(zip(names, paths)):
        if not path.is_file():
            raise SystemExit(f"{where}: {name} is not there")
        for earlier, before in zip(names, paths[:n]):
            if os.path.samefile(path, before):
                raise SystemExit(f"{where}: {name} and {earlier} are the same file")
        if "video" not in (media.streams(path) or []):
            raise SystemExit(f"{where}: {name} is not a video that can be used. It may be damaged, a playlist, or "
                             "sound only.")

    cache = folder / CACHE
    store = cache / REMEMBERED
    known = _kept(store)
    out = [Angle(paths[0], chosen[0].get("speaker"))]
    heard: Optional[np.ndarray] = None
    for angle, name, path in zip(chosen[1:], names[1:], paths[1:]):
        key = repr([VERSION] + [(str(p), p.stat().st_size, p.stat().st_mtime_ns) for p in (paths[0], path)])
        if key not in known:
            say(f"Lining up the cameras: {name} with {names[0]}")
            if heard is None:
                heard = loudness(paths[0])
            theirs = loudness(path)
            for levels, silent in ((heard, names[0]), (theirs, name)):
                if not levels.size:
                    raise SystemExit(f"{where}: {silent} has no sound, so the cameras can't be lined up")
            known[key] = list(fit(heard, theirs))
            cache.mkdir(parents=True, exist_ok=True)
            with replacing(store) as part:
                part.write_text(json.dumps(known), encoding="utf-8")
        start, drift, confidence = known[key]
        if confidence < SURE:
            raise SystemExit(f"{where}: couldn't line up {name} with {names[0]}: were they recorded together?")
        out.append(Angle(path, angle.get("speaker"), start, drift, round_half_up(last_frame_time(path) * fps) + 1))
    return out


# ---------------------------------------------------------------- which camera shows

def speaker_of(word: dict) -> Optional[str]:
    """Who a transcript says is speaking; the file may have been edited into anything."""
    found = word.get("speaker")
    return found if isinstance(found, str) else None


def _said(shots: Sequence[Shot], words: Sequence[dict], main: Path, fps: int) -> List[Tuple[float, float, Any, int]]:
    """
    The main camera's words as the reel says them, as (start, end, speaker, stretch) in reel frames. A stretch is the
    main camera's footage between other clips.
    """
    out = []
    at = stretch = 0
    for shot in shots:
        if shot.src != main:
            stretch += 1
        else:
            first, last = shot.start / fps, (shot.start + shot.frames) / fps
            mine = [w for w in words if first <= (w["start"] + w["end"]) / 2 < last]
            for word in sorted(mine, key=lambda w: w["start"]):
                out.append((at + max(word["start"] - first, 0) * fps,
                            at + min(word["end"] - first, shot.frames / fps) * fps, speaker_of(word), stretch))
        at += shot.frames
    return out


def _conversation(plan: np.ndarray, shots: Sequence[Shot], words: Sequence[dict], angles: Sequence[Angle], auto: bool,
                  fps: int) -> None:
    """Fills `plan` with the camera of whoever is talking; with `auto`, also split screens and looks at the listener."""
    said = _said(shots, words, angles[0].src, fps)
    cuts = np.cumsum([shot.frames for shot in shots]).tolist()

    def gap(i: int) -> int:
        """Where the picture can change before word i: on an edit cut there, else half way between the words."""
        after = said[i][0]
        before = said[i - 1][1] if i else 0.0
        on_cut = [cut for cut in cuts if before - 0.5 <= cut <= after + 0.5]
        return on_cut[-1] if on_cut else round_half_up((min(before, after) + after) / 2)

    def put(start: int, end: int, camera: int) -> None:
        part = plan[start:end]
        part[part != AWAY] = camera

    camera_of = {a.speaker: n for n, a in reversed(list(enumerate(angles))) if a.speaker is not None}
    turns: List[List[int]] = []   # [camera, first word, last word]
    for i, (_, _, speaker, stretch) in enumerate(said):
        camera = camera_of.get(speaker)
        if camera is None:
            continue   # nobody has a camera for this voice: the picture stays
        if turns and turns[-1][0] == camera and said[turns[-1][2]][3] == stretch:
            turns[-1][2] = i
        else:
            turns.append([camera, i, i])
    starts = [gap(first) if first else 0 for _, first, _ in turns]
    for (camera, _, _), start in zip(turns, starts):
        put(start, len(plan), camera)
    if not auto:
        return

    for t, (camera, first, last) in enumerate(turns):
        late = next((i for i in range(first, last + 1) if said[i][0] - said[first][0] >= LONG_TURN * fps), None)
        if late is None:
            continue
        begin = gap(late)
        back = next((gap(i) for i in range(late + 1, len(said)) if gap(i) >= begin + LOOK * fps),
                    begin + round_half_up(LOOK * fps))
        others = [turns[t - 1][0]] if t else []
        others += [n for n in range(len(angles)) if angles[n].speaker is not None and n != camera]
        listener = next((n for n in others if n != camera), 0 if camera else 1)
        put(begin, min(back, starts[t + 1] if t + 1 < len(turns) else len(plan)), listener)
    for t in range(len(turns) - QUICK_TURNS + 1):
        quick = turns[t:t + QUICK_TURNS]
        if said[quick[-1][1]][0] - said[quick[0][1]][0] <= QUICK_WITHIN * fps:
            put(starts[t], math.ceil(said[quick[-1][2]][1]), SPLIT)


def _no_flashes(plan: np.ndarray, can: Dict[int, np.ndarray], shortest: int, asked: np.ndarray) -> None:
    """
    Gives each picture shorter than `shortest` to the one beside it, where that camera was recording. The frames the
    user `asked` for are neither given away nor added to.
    """
    while True:
        edges = [0, *(np.flatnonzero(np.diff(plan)) + 1).tolist(), len(plan)]
        runs = list(zip(edges, edges[1:]))
        for _, i in sorted((end - start, i) for i, (start, end) in enumerate(runs) if end - start < shortest):
            start, end = runs[i]
            if plan[start] == AWAY or asked[start:end].any():
                continue
            beside = [int(plan[at]) for at in (start - 1, end) if 0 <= at < len(plan) and not asked[at]]
            camera = next((c for c in beside if c != AWAY and can[c][start:end].all()), None)
            if camera is not None:
                plan[start:end] = camera
                break
        else:
            return


def direct(shots: Sequence[Shot], words: Sequence[dict], angles: Sequence[Angle], layout: str, fps: int,
           wide: bool = False, changes: Sequence[Tuple[int, int, int]] = ()) -> List[Shot]:
    """
    The shots with the panels that show the other cameras, split where the picture changes; they play the same frames
    in the same order. `words` are the main clip's transcript words and `layout` is "auto", "speaker", "split" or
    "corner". `wide` puts a split side by side rather than stacked. `changes` are (first reel frame, frames, what) the
    user asked for, never overlapping, `what` an angle's number, SPLIT or CORNER. Clips that are not the main camera
    are left as they are.
    """
    total = sum(shot.frames for shot in shots)
    if len(angles) < 2 or not total:
        return list(shots)
    main = angles[0].src
    clip = np.concatenate([np.arange(shot.start, shot.start + shot.frames) for shot in shots])   # frame of its clip
    mine = np.concatenate([np.full(shot.frames, shot.src == main) for shot in shots])
    # for each angle, how many frames ahead of the main clip it is at each frame of the reel
    ahead = [np.floor((a.offset + a.drift * clip / fps) * fps + 0.5 + 1e-6).astype(int) for a in angles]
    can = {n: (clip + ahead[n] >= 0) & (clip + ahead[n] < a.frames) for n, a in enumerate(angles) if n}
    can[0] = mine
    can[SPLIT] = can[CORNER] = can[1]

    plan = np.where(mine, 0, AWAY)
    if layout in ("split", "corner"):
        plan[mine] = SPLIT if layout == "split" else CORNER
    else:
        _conversation(plan, shots, words, angles, layout == "auto", fps)
    asked = np.zeros(total, bool)
    for start, frames, camera in changes:
        on = mine[start:start + frames]
        plan[start:start + frames][on] = camera
        asked[start:start + frames] = on
    for camera, recording in can.items():
        if camera:
            plan[(plan == camera) & ~recording] = 0
    _no_flashes(plan, can, math.ceil(SHORTEST_PICTURE * fps), asked)

    shift = np.zeros(total, int)   # how far the other camera on screen is ahead
    for camera in can:
        if camera:
            on = plan == camera
            shift[on] = ahead[camera if camera > 0 else 1][on]
    changes = (np.flatnonzero((np.diff(plan) != 0) | (np.diff(shift) != 0)) + 1).tolist()

    out: List[Shot] = []
    at = 0
    for shot in shots:
        edges = [at, *(c for c in changes if at < c < at + shot.frames), at + shot.frames]
        for start, end in zip(edges, edges[1:]):
            camera, first = int(plan[start]), shot.start + start - at
            second = int(shift[start]) + first
            if camera > 0:
                panels: Tuple[Panel, ...] = (Panel(angles[camera].src, second, FULL),)
            elif camera == SPLIT:
                one, two = BESIDE if wide else STACKED
                panels = (Panel(main, first, one), Panel(angles[1].src, second, two))
            elif camera == CORNER:
                panels = (Panel(main, first, FULL), Panel(angles[1].src, second, SMALL))
            else:
                panels = ()
            out.append(replace(shot, start=first, frames=end - start, panels=panels))
        at += shot.frames
    return out
