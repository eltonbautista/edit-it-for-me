"""
style.py - take a reference video apart cheaply, so your own edit can be shaped like it.

A reference is a link (YouTube, Instagram, TikTok, or any direct video link, fetched with yt-dlp at low
resolution) or a video file in the project folder. Everything is measured on this machine, from small copies of
the frames and the sound, and only a few numbers are kept:

  style.json         the breakdown (pace, tempo, loudness, look). The app shows it; reel.py uses it.
  style.txt          the same in a few plain lines: cheap for Claude to read (~300 tokens, not 30,000)
  style-sheet.jpg    twelve small frames in one picture: the only thing worth looking at to judge the mood

The downloaded copy is deleted as soon as it has been measured.

The pipeline uses the breakdown in two ways: suggest.py aims for the reference's shot lengths and reel length,
and pace_lengths() reshapes the lengths of the cuts you already have so they follow its rhythm.
"""
import argparse
import json
import math
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np

import media
import settings
from render import replacing

try:
    import fcntl   # macOS and Linux; without it there are no links (nothing to hold their limits with)
except ImportError:
    fcntl = None   # type: ignore[assignment]

STYLE_JSON = "style.json"
STYLE_TXT = "style.txt"
SHEET = "style-sheet.jpg"
VERSION = 1

MAX_REFERENCE_SECONDS = 600   # a reel reference is short: refuse anything over ten minutes
MAX_REFERENCE_BYTES = 300 * 1024 * 1024
FETCH_SECONDS = 600           # the longest a download may take
FETCH = Path(__file__).resolve().parent / "fetch.py"
SCRATCH = ".reference-"       # the folder a reference is downloaded into, and deleted with
AGAIN = "Run the command again to try once more"
SCENE_THRESHOLD = 0.3
FLASH = 0.25                  # a "shot" shorter than this is a flash or a false detection, not a shot
ON_BEAT_WINDOW = 0.08         # a cut within this many seconds of a beat counts as on the beat
SHEET_TILES = 12
TILE_WIDTH = 150
MIN_SHOT = 0.5                # pace_lengths never makes a cut shorter than this


def is_link(source: str) -> bool:
    return re.match(r"^https?://", source.strip(), re.IGNORECASE) is not None


def signature(folder: Path, source: str) -> str:
    """Changes when the reference changes: the link itself, or the file's name, size and modified time."""
    if is_link(source):
        return source.strip()
    try:
        st = (folder / source).stat()
    except OSError:
        return f"{source}|missing"
    return f"{source}|{st.st_size}|{st.st_mtime_ns}"


# ---------------------------------------------------------------- getting the video

class Unusable(RuntimeError):
    """The link gave more than a reference may be: asking for it again would only use the data again."""


def download(link: str, into: Path) -> Tuple[Path, Optional[str]]:
    """
    Fetches the link at low resolution into `into`. Returns (file, title). Raises RuntimeError with a plain message.
    fetch.py does it in a process group of its own, which it kills when the download is too big or too slow.
    """
    instead = "save the video into the project folder and name the file instead"
    if fcntl is None:
        raise RuntimeError(f"Links need macOS or Linux: {instead}")
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        child = subprocess.Popen([sys.executable, str(FETCH), link, str(into), str(MAX_REFERENCE_BYTES), str(FETCH_SECONDS),
                                  str(MAX_REFERENCE_SECONDS), str(os.getpid())], stdout=out, stderr=err,
                                 stdin=subprocess.DEVNULL, start_new_session=True)
        try:
            child.wait()
        finally:   # Ctrl+C does not reach another session, and nothing it started may outlive it
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass   # all of it has gone
            child.wait()
        out.seek(0)
        err.seek(0)
        said = out.read().decode(errors="replace").strip().splitlines()
        noise = err.read().decode(errors="replace").strip()
    answers: Dict[str, Any] = {}
    for line in said:
        try:
            answers.update(json.loads(line))
        except ValueError:
            pass
    if "over" in answers:
        raise Unusable(f"That link could not be used: {answers['over']}. Instead, {instead}")
    if "refused" in answers:
        raise RuntimeError(f"That link was not fetched: it leads to {answers['refused']}, which is this computer or "
                           f"a private network. Instead, {instead}")
    if answers.get("error") == "missing":
        raise RuntimeError("Links need yt-dlp: run  .venv/bin/pip install -r assets/script/requirements.txt  (or "
                           f"{instead})")
    if "error" in answers or "title" not in answers:
        why = answers.get("error") or noise[-200:] or "the download stopped"
        raise RuntimeError(f"Could not fetch that link ({why}). Some sites block downloads: {instead}")
    files = sorted(into.glob("reference.*"))
    if not files:
        raise RuntimeError(f"Nothing was downloaded: the video may be live, over {MAX_REFERENCE_SECONDS // 60} minutes, "
                           f"too big, or the site refused. Instead, {instead}")
    return files[0], answers["title"]


def sweep(folder: Path) -> None:
    """
    Removes the download folders that a killed run left in the project. One that a run still going is using is locked;
    a link, or a folder holding anything that was not downloaded into it, is not ours.
    """
    for path in folder.glob(SCRATCH + "*") if fcntl else ():
        if not re.fullmatch(re.escape(SCRATCH) + r"[a-z0-9_]{8}", path.name):
            continue
        try:
            held = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        except OSError:
            continue   # a link, a file, or gone
        try:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if all(each.name.startswith("reference") and each.is_file() and not each.is_symlink() for each in path.iterdir()):
                shutil.rmtree(path, ignore_errors=True)
        except OSError:
            pass   # in use
        finally:
            os.close(held)


# ---------------------------------------------------------------- measuring

def _ffmpeg_frames(path: Path, vf: str, width: int, height: int, pix_fmt: str, channels: int) -> np.ndarray:
    cmd = ["ffmpeg", "-v", "error", "-i", str(path), "-an", "-vf", vf, "-f", "rawvideo", "-pix_fmt", pix_fmt, "-"]
    raw = subprocess.run(cmd, capture_output=True).stdout
    size = width * height * channels
    count = len(raw) // size
    return np.frombuffer(raw[: count * size], dtype=np.uint8).reshape(count, height, width, channels)


def scene_times(path: Path) -> List[float]:
    """Times where the picture changes a lot, measured on a small low-rate copy so it is quick."""
    cmd = ["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-vf",
           f"fps=15,scale=256:-2,select='gt(scene,{SCENE_THRESHOLD})',showinfo", "-an", "-f", "null", "-"]
    err = subprocess.run(cmd, capture_output=True, text=True).stderr
    return [round(float(line.split("pts_time:")[1].split()[0]), 3)
            for line in err.splitlines() if "showinfo" in line and "pts_time:" in line]


def shot_lengths(cuts: Sequence[float], duration: float) -> List[float]:
    """Lengths of the shots between cuts. A flash shorter than FLASH is folded into the shot before it."""
    edges = [0.0] + [c for c in sorted(cuts) if 0.0 < c < duration] + [duration]
    merged = [edges[0]]
    for edge in edges[1:]:
        if edge - merged[-1] < FLASH and len(merged) > 1:
            merged[-1] = edge   # absorb: move the previous boundary on
        else:
            merged.append(edge)
    if len(merged) > 1 and merged[-1] - merged[-2] < FLASH:
        merged.pop(-2)
    return [round(b - a, 2) for a, b in zip(merged, merged[1:]) if b - a > 0]


def cut_times_of(lengths: Sequence[float]) -> List[float]:
    out, t = [], 0.0
    for length in lengths[:-1]:
        t += length
        out.append(t)
    return out


def loudness(path: Path) -> Optional[float]:
    """Integrated loudness in LUFS, or None when there is no sound."""
    err = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-vn", "-af", "ebur128=peak=none",
                          "-f", "null", "-"], capture_output=True, text=True).stderr
    found = re.findall(r"\n\s*I:\s*(-?[\d.]+)\s*LUFS", err)
    try:
        value = float(found[-1])
    except (IndexError, ValueError):
        return None
    return round(value, 1) if value > -70 else None


def look(path: Path) -> Dict[str, float]:
    """Average brightness and how much moves, both 0-1, from six small grey frames a second."""
    frames = _ffmpeg_frames(path, "fps=6,scale=96:72,format=gray", 96, 72, "gray", 1)[..., 0].astype(np.float32)
    if len(frames) < 2:
        return {"brightness": 0.0, "motion": 0.0}
    diffs = np.abs(np.diff(frames, axis=0)).mean(axis=(1, 2))
    return {"brightness": round(float(frames.mean() / 255), 3),
            "motion": round(float(np.median(diffs) / 255), 3)}   # the median: cuts are one-off spikes, not motion


def tempo(path: Path, cuts: Sequence[float], duration: float) -> Dict[str, Any]:
    """The music's tempo and how many of the cuts land on its beat. Both None when there is no clear beat."""
    import beats
    out: Dict[str, Any] = {"bpm": None, "onBeat": None}
    try:
        grid = beats.analyze(path, 0.0, min(duration, 60.0))
    except subprocess.CalledProcessError:
        return out
    if grid is None or not grid.clear:
        return out
    out["bpm"] = round(60.0 / grid.period, 1)
    if cuts:
        hits = 0
        for c in cuts:
            off = (c - grid.phase) % grid.period
            if min(off, grid.period - off) <= ON_BEAT_WINDOW:
                hits += 1
        out["onBeat"] = round(hits / len(cuts), 2)
    return out


def contact_sheet(path: Path, dst: Path, width: int, height: int, duration: float) -> bool:
    """One picture of SHEET_TILES frames spread over the video: the cheap way for a person (or Claude) to see the mood."""
    from PIL import Image
    tw = TILE_WIDTH
    th = max(2, int(round(tw * height / max(1, width) / 2)) * 2)
    rate = SHEET_TILES / max(duration, 1.0)
    frames = _ffmpeg_frames(path, f"fps={rate:.5f},scale={tw}:{th}", tw, th, "rgb24", 3)[:SHEET_TILES]
    if not len(frames):
        return False
    cols = 6
    rows = math.ceil(len(frames) / cols)
    sheet = Image.new("RGB", (cols * tw, rows * th), (20, 20, 20))
    for i, frame in enumerate(frames):
        sheet.paste(Image.fromarray(frame), ((i % cols) * tw, (i // cols) * th))
    with replacing(dst) as part:
        sheet.save(part, "JPEG", quality=70)
    return True


# ---------------------------------------------------------------- the breakdown

def _percentile(values: Sequence[float], q: float) -> float:
    return float(np.percentile(np.array(values, dtype=float), q))


def pace_of(lengths: Sequence[float]) -> Dict[str, Any]:
    n = len(lengths)
    if n == 0:
        return {"count": 0}
    half = max(1, n // 2)
    first, second = float(np.mean(lengths[:half])), float(np.mean(lengths[half:] or lengths[:half]))
    if n < 4 or abs(first - second) < 0.15 * max(first, second):
        trend = "steady"
    else:
        trend = "speeding up" if second < first else "slowing down"
    return {"count": n, "mean": round(float(np.mean(lengths)), 2), "median": round(float(np.median(lengths)), 2),
            "shortest": round(min(lengths), 2), "longest": round(max(lengths), 2),
            "p10": round(_percentile(lengths, 10), 2), "p90": round(_percentile(lengths, 90), 2), "trend": trend}


def shots_word(n: int) -> str:
    return f"{n} shot" if n == 1 else f"{n} shots"


def pace_word(median: float) -> str:
    return "fast" if median < 2.0 else "medium" if median <= 4.0 else "slow"


def headline(profile: Dict[str, Any]) -> str:
    """One line for the log: "fast pace, 11 shots of about 1.6 s, cuts on the beat"."""
    p, t = profile["pace"], profile["tempo"]
    if not p.get("count"):
        return "no cuts found"
    parts = [f"{pace_word(p['median'])} pace, {shots_word(p['count'])} of about {p['median']:.1f} s"]
    if t.get("onBeat") is not None:
        parts.append("cuts on the beat" if t["onBeat"] >= 0.5 else "cuts not on the beat")
    return ", ".join(parts)


def describe(profile: Dict[str, Any]) -> str:
    """The breakdown in a few plain lines (this is style.txt, and what the app shows)."""
    p, t = profile["pace"], profile["tempo"]
    shape = "vertical" if profile["height"] > profile["width"] else "landscape" if profile["width"] > profile["height"] else "square"
    name = profile.get("title") or profile["source"]
    lines = [f"Reference: {name} ({profile['duration']:.0f} s, {shape} {profile['width']}x{profile['height']})"]
    if p.get("count"):
        lines.append(f"Pace: {pace_word(p['median'])}. {shots_word(p['count'])}, usually {p['median']:.1f} s "
                     f"(from {p['shortest']:.1f} to {p['longest']:.1f} s), {p['trend']}.")
    if t["bpm"] is None:
        lines.append("Music: no clear beat, so nothing to cut to.")
    elif t["onBeat"] is None:
        lines.append(f"Music: {t['bpm']:.0f} bpm.")
    else:
        verdict = "cuts land on the beat" if t["onBeat"] >= 0.5 else "cuts do not follow the beat"
        lines.append(f"Music: {t['bpm']:.0f} bpm; {verdict} ({t['onBeat'] * 100:.0f}% of cuts on a beat).")
    s = profile["sound"]
    lines.append(f"Sound: {s['loudness']:.0f} LUFS." if s.get("loudness") is not None else "Sound: none.")
    lk = profile["look"]
    lines.append(f"Look: {'dark' if lk['brightness'] < 0.3 else 'bright' if lk['brightness'] > 0.6 else 'mid-tone'}, "
                 f"{'a lot of movement' if lk['motion'] > 0.04 else 'steady' if lk['motion'] < 0.012 else 'some movement'}.")
    # the title is a web page's words, and a shared style.json can hold anything
    return "\n".join(map(settings.printable, lines)) + "\n"


def analyze(path: Path, source: str, title: Optional[str] = None, sheet: Optional[Path] = None) -> Dict[str, Any]:
    """The breakdown of one video file."""
    import summarize
    info = summarize.probe_clip(path)
    duration = float(info["duration"])
    if duration > MAX_REFERENCE_SECONDS:
        raise RuntimeError(f"it is {duration / 60:.0f} minutes long: a reference should be a short reel (under {MAX_REFERENCE_SECONDS // 60} minutes)")
    cuts = scene_times(path)
    lengths = shot_lengths(cuts, duration)
    cuts = cut_times_of(lengths)
    profile: Dict[str, Any] = {
        "version": VERSION, "source": source, "title": title,
        "duration": round(duration, 2), "width": info["width"], "height": info["height"],
        "shots": lengths, "pace": pace_of(lengths),
        "tempo": tempo(path, cuts, duration) if info["hasAudio"] else {"bpm": None, "onBeat": None},
        "sound": {"loudness": loudness(path) if info["hasAudio"] else None},
        "look": look(path),
        "sheet": False,
    }
    if sheet is not None:
        profile["sheet"] = contact_sheet(path, sheet, info["width"], info["height"], duration)
    return profile


# ---------------------------------------------------------------- the folder

def read(folder: Path) -> Optional[Dict[str, Any]]:
    if (folder / STYLE_JSON).is_symlink():
        return None
    try:
        data = json.loads((folder / STYLE_JSON).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _write(folder: Path, profile: Dict[str, Any], signed: str) -> None:
    with replacing(folder / STYLE_JSON) as part:
        part.write_text(json.dumps({**profile, "signature": signed}, indent=1), encoding="utf-8")
    if "error" in profile:
        (folder / STYLE_TXT).unlink(missing_ok=True)
    else:
        with replacing(folder / STYLE_TXT) as part:
            part.write_text(describe(profile), encoding="utf-8")


# (folder, link) -> the breakdown that says what went wrong, for each link this run of the command has asked for and
# not measured: a link is asked for once a run, however many renders --watch makes
_failed: Dict[Tuple[str, str], Dict[str, Any]] = {}


def ensure(folder: Path, source: str, say: Callable[[str], None] = print,
           fetch: Optional[Callable[[str, Path], Tuple[Path, Optional[str]]]] = None) -> Dict[str, Any]:
    """
    The breakdown of `source` (a link or a file in the folder), reused when nothing has changed.
    Never raises: when the reference cannot be had, the result has an "error" key (also saved in style.json, so the
    app can say why) and the reel is simply made without it.
    """
    source = source.strip()
    signed = signature(folder, source)
    link = is_link(source)
    key = (str(folder.resolve()), source)
    saved = read(folder)
    if saved and saved.get("signature") == signed and saved.get("version") == VERSION:
        # "downloaded": the link was fetched and could not be used, which fetching it again would not change
        if "error" not in saved or (link and saved.get("downloaded")):
            return saved

    def fail(message: str, downloaded: bool = False) -> Dict[str, Any]:
        message = settings.printable(message)   # may hold a web site's words
        profile: Dict[str, Any] = {"version": VERSION, "source": source, "error": message}
        if downloaded:
            profile.update(downloaded=True, error=f"{message.rstrip('.')}. It is not downloaded again: change the link, "
                                                  f"or delete {STYLE_JSON} to try this one again")
        elif link:
            profile["error"] = f"{message.rstrip('.')}. {AGAIN}"
        if link:
            _failed[key] = profile
        _write(folder, profile, signed)
        return profile

    if link and key in _failed:
        _write(folder, _failed[key], signed)
        return _failed[key]
    sheet = folder / SHEET
    scratch = Path(tempfile.mkdtemp(prefix=SCRATCH, dir=folder))
    lock = os.open(scratch, os.O_RDONLY) if fcntl else None
    try:
        if lock is not None:
            fcntl.flock(lock, fcntl.LOCK_EX)   # sweep() leaves it alone until this run ends, however it ends
        title = None
        if link:
            say(f"Fetching the reference from {settings.printable(source)} (low resolution, kept only while it is measured)...")
            # kept until there is a breakdown or a better reason, so that whatever happens the link is asked for once
            _failed[key] = {"version": VERSION, "source": source, "error": f"That link could not be used. {AGAIN}"}
            try:
                video, title = (fetch or download)(source, scratch)
                title = settings.printable(str(title))[:200] if title else None
            except Unusable as err:
                return fail(str(err), downloaded=True)
            except RuntimeError as err:
                return fail(str(err))
        else:
            video = folder / source
            if not video.is_file():
                return fail(f"The reference file {source} is not in the project folder")
        if media.streams(video) is None:   # a playlist, say, which could lead anywhere
            return fail("Could not read that video (it may be damaged, or a playlist)", downloaded=link)
        say("Taking the reference apart: shots, beat, sound, look...")
        try:
            profile = analyze(video, source, title, sheet)
        except Exception as err:   # anything at all: a download that can't be measured is not fetched again
            return fail(f"Could not read that video ({err})", downloaded=link)
        if not profile["sheet"]:
            sheet.unlink(missing_ok=True)
        _write(folder, profile, signed)
        _failed.pop(key, None)
        return profile
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
        if lock is not None:
            os.close(lock)


# ---------------------------------------------------------------- using it

def cuts_on_beat(profile: Optional[Dict[str, Any]]) -> Optional[bool]:
    """True/False when the reference clearly does/doesn't cut to its music; None when that cannot be told."""
    if not profile or "error" in profile:
        return None
    share = profile.get("tempo", {}).get("onBeat")
    if share is None:
        return None
    if share >= 0.5:
        return True
    return False if share <= 0.3 else None


def suggest_range(profile: Dict[str, Any]) -> Tuple[float, float, float]:
    """(shortest shot, longest shot, reel length) for suggest.py: the reference's own p10, p90 and duration."""
    pace = profile["pace"]
    if not pace.get("count"):
        raise ValueError("the reference has no measurable shots")
    low = min(max(0.6, pace["p10"]), 1.5)
    high = min(12.0, max(low + 1.0, pace["p90"]))
    return round(low, 2), round(high, 2), float(profile["duration"])


def _resample(shots: Sequence[float], n: int) -> List[float]:
    """The reference's shots as n values with the same shape: the average of each of n equal slices of the sequence."""
    if n <= 0:
        return []
    out = []
    for i in range(n):
        a, b = i * len(shots) / n, (i + 1) * len(shots) / n
        lo, hi = int(math.floor(a)), max(int(math.ceil(b)), int(math.floor(a)) + 1)
        chunk = shots[lo:hi] or [shots[min(lo, len(shots) - 1)]]
        out.append(float(np.mean(chunk)))
    return out


def pace_lengths(written: Sequence[float], profile: Dict[str, Any], fps: float,
                 caps: Optional[Sequence[Optional[float]]] = None) -> List[float]:
    """
    Cut lengths with the reference's rhythm: the same total as `written`, spread the way the reference spreads its
    shots (slow start, quick middle, ...). A cut never runs past its footage (`caps`) or under MIN_SHOT; boundaries
    are whole frames. If a cap forces a cut shorter, the others do not stretch to fill it: the reel gets shorter.
    """
    shots = profile.get("shots") or []
    n = len(written)
    if n == 0 or not shots or fps <= 0:
        return list(written)
    shape = _resample(shots, n)
    scale = sum(written) / sum(shape)
    out: List[float] = []
    frames_done = 0
    elapsed = 0.0
    for i, weight in enumerate(shape):
        length = max(MIN_SHOT, weight * scale)
        cap = caps[i] if caps is not None else None
        if cap is not None:
            length = min(length, cap)
        elapsed += length
        frames = int(round(elapsed * fps))
        out.append(max(1, frames - frames_done) / fps)
        frames_done += max(1, frames - frames_done)
    return out


# ---------------------------------------------------------------- command line

def main(argv: Optional[Sequence[str]] = None) -> None:
    p = argparse.ArgumentParser(description="Take a reference video apart: pace, beat, sound, look.")
    p.add_argument("folder", type=Path, help="the project folder (the breakdown is written here)")
    p.add_argument("source", help="a link (YouTube, Instagram, TikTok, ...) or a video file in the folder")
    args = p.parse_args(argv)
    if not args.folder.is_dir():
        sys.exit(f"{args.folder} is not a folder")
    args.folder = args.folder.resolve()   # full paths, so no file's name is taken for a network address
    sweep(args.folder)
    profile = ensure(args.folder, args.source)
    if "error" in profile:
        sys.exit(settings.printable(str(profile["error"])))
    print(describe(profile), end="")
    print(f"Saved {STYLE_JSON}, {STYLE_TXT} and {SHEET} in {args.folder}")


if __name__ == "__main__":
    main()
