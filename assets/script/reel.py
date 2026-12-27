#!/usr/bin/env python3
"""
reel.py - one command from a folder of clips to a finished reel.

  python3 reel.py FOLDER            render once
  python3 reel.py FOLDER --watch    leave it running: it re-renders whenever cuts.txt, reel.settings.json,
                                    narration.txt, layers.json, a transcript, a short or the clips change (the app
                                    shows each new reel.mp4)
  python3 reel.py FOLDER --look above     the look of a talking video by a creator: captions of a few words, pauses out,
                                    and graphics that come up by themselves on what is said, above whoever talks
  python3 reel.py FOLDER --look behind    the same with the graphics behind them: they are cut out of the footage
                                    (the look is kept in reel.settings.json, as its button in the app does)

It reads everything from the folder, so there is nothing to type:
  reel.settings.json   the options set in the app (fit, music, captions, beat sync, reframe, ...)
  cuts.txt             which parts of which clips (made for you from the footage if it is missing)
  narration.txt        optional voiceover, one line per cut, spoken with macOS `say`
  layers.json          titles, lower thirds, B-roll and changes of camera, each on a moment of a clip (layers.py;
                       added in the app), and the graphics that are placed by themselves (popups.py)
  shorts/              other versions from the same footage (shorts.py): each is rendered after reel.mp4, when
                       something it is made from has changed

With several cameras named in the settings ("angles"), the first is the one cuts.txt cuts; the others are lined up
with it by their sound and the picture changes between them (angles.py).

Steps: make a first cut if there is none (every clip whole, or suggested highlights) -> snap cuts to the music's
beat -> take out pauses -> transcribe the clips and tell the speakers apart (transcribe.py and speakers.py, once
each) -> place graphics on what is said (popups.py) -> pick the camera for each moment -> follow faces in landscape clips
-> draw captions from the transcripts, the titles and the graphics (cards.py) -> render (render.py, soundtrack.py,
and studiosound.py when Studio Sound is on)
-> mix music and narration -> reel.mp4, and in exports/ the words as subtitle files and the edit as a timeline for
Premiere and DaVinci Resolve. Your cuts.txt is never changed by the beat snapping: the snapped
timings are used for the render only.
.reel-cache/ keeps what has been encoded and decoded, so the next render only does what changed. A short's shots are
in a folder of their own in it, so that no version's render deletes another's.
status.json says what the render is doing, for the app.
"""
import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, suppress
from dataclasses import replace
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, Optional, Sequence, Tuple

sys.path.insert(0, str(Path(__file__).resolve().parent))
import settings as project  # noqa: E402  (standard library only, so it can be imported before the re-run under .venv)

try:
    import fcntl   # macOS and Linux; without it two renders of one folder are not kept apart
except ImportError:
    fcntl = None   # type: ignore[assignment]

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_DIR = SCRIPT_DIR.parent.parent
WORK = ".reel-work"
OUTPUT = "reel.mp4"
STATUS = "status.json"   # not in WATCHED: every render writes it, so --watch would set itself off
HEARTBEAT = 60.0         # seconds; the app takes a "working" older than ten minutes for a command that has gone
WATCHED = ("cuts.txt", "reel.settings.json", "narration.txt", "layers.json")   # plus the files the settings name


def use_project_python(script: str = __file__) -> None:
    """Re-run under the repo's .venv (it has numpy, OpenCV, Pillow and Whisper) when there is one and it is not active."""
    venv = REPO_DIR / ".venv"
    python = venv / "bin" / "python"
    if python.exists() and Path(sys.prefix).resolve() != venv.resolve() and not os.environ.get("REEL_NO_REEXEC"):
        os.execv(str(python), [str(python), str(Path(script).resolve()), *sys.argv[1:]])


def _imports():
    """The heavy modules, imported only when a reel is made (so the re-exec above can happen first)."""
    sys.path.insert(0, str(SCRIPT_DIR))
    try:
        import angles, audiomix, background, beats, captions, cards, exports, layers, media, models, narrate, popups, reframe, render, settings, shorts, soundtrack, style, suggest, transcribe, zoom  # noqa: F401
        import reel_maker, summarize  # noqa: F401
    except ImportError as err:
        sys.exit(f"{err}. One-time setup: python3 -m venv .venv && .venv/bin/pip install -r assets/script/requirements.txt")
    return sys.modules


def _trimmed(shots: Sequence, frames: int) -> List:
    """The shots, cut off after `frames` frames."""
    out = []
    for shot in shots:
        if frames <= 0:
            break
        out.append(replace(shot, frames=min(shot.frames, frames)))
        frames -= shot.frames
    return out


def _replace_text(path: Path, text: str) -> None:
    """Writes a file the app reads, so that it never sees half of one."""
    from render import replacing   # here, so that reel.py can re-run under .venv before importing anything

    with replacing(path) as part:
        part.write_text(text, encoding="utf-8")


def _create(path: Path, text: str) -> Optional[int]:
    """
    _replace_text, but only where there is no file yet: when the one written was last changed, or None when there
    already is one, which is left as it is.
    """
    part = path.with_name(f"{path.stem}.part{path.suffix}")
    part.unlink(missing_ok=True)
    try:
        part.write_text(text, encoding="utf-8")
        written = part.stat().st_mtime_ns
        try:
            os.link(part, path)   # the whole file at once, and never over another
        except FileExistsError:
            return None
        except OSError:   # a disk without hard links
            if os.path.lexists(path):
                return None
            os.replace(part, path)
        return written
    finally:
        part.unlink(missing_ok=True)


def _stop(number: int, frame: Any) -> None:
    raise KeyboardInterrupt


def _why(err: BaseException) -> str:
    """The reason a render failed, for people: never empty, and with what a program that failed said."""
    if isinstance(err, KeyboardInterrupt):
        return "The render was stopped"
    if isinstance(err, subprocess.CalledProcessError):
        said = err.stderr.decode(errors="replace") if isinstance(err.stderr, bytes) else err.stderr or ""
        program = err.cmd if isinstance(err.cmd, str) else str(err.cmd[0])
        return project.no_codes(f"{Path(program).name} failed: {said.strip()[-1200:] or f'exit status {err.returncode}'}")
    return project.no_codes(str(err)) or type(err).__name__


def _private(text: str, folder: Path) -> str:
    """`text` without the project's path or your home folder's: status.json may be sent on with the folder."""
    text = text.replace(f"{folder}{os.sep}", "").replace(str(folder), "the project folder")
    return text.replace(str(Path.home()), "~")


@contextmanager
def _alone(folder: Path, say: Callable[[str], None], wait: bool) -> Iterator[None]:
    """
    One render of a folder at a time: they share .reel-work and write the same files. The lock is on the folder
    itself and goes when the process does, however it ends. A second render stops, or with `wait` waits its turn.
    """
    if fcntl is None:
        yield
        return
    held = os.open(folder, os.O_RDONLY)
    try:
        try:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if not wait:
                sys.exit("Another render of this folder is running (with --watch, perhaps). Wait for it to finish, "
                         "then run the command again.")
            say("Waiting for another render of this folder to finish...")
            fcntl.flock(held, fcntl.LOCK_EX)
        except OSError:
            pass   # a disk that can't lock: render as before
        yield
    finally:
        os.close(held)


@contextmanager
def _reporting(folder: Path, say: Callable[[str], None]) -> Iterator[Callable[[str], None]]:
    """
    Gives a `say` that also puts each message in status.json, which ends up "idle", or "failed" with the reason.
    The time in it is refreshed while the render runs, so a long step does not look like a command that has gone.
    """
    status = {"state": "working", "message": "Reading the project..."}
    lock = threading.Lock()
    finished = threading.Event()

    def write(**changes: str) -> None:
        with lock:
            if "message" in changes:
                changes["message"] = _private(changes["message"], folder)
            status.update(changes)
            _replace_text(folder / STATUS, json.dumps({**status, "updated": int(time.time() * 1000)}))

    def tell(message: str) -> None:
        message = project.shown(message)   # names in it come from the project, which may be someone else's
        write(message=message)
        say(message)

    def beat() -> None:
        while not finished.wait(HEARTBEAT):
            write()

    write()
    heart = threading.Thread(target=beat, daemon=True)
    heart.start()
    try:
        yield tell
        write(state="idle")
    except BaseException as err:   # sys.exit and Ctrl+C included
        write(state="failed", message=_why(err))
        raise
    finally:
        finished.set()
        heart.join()


def _folder(folder: Path) -> Path:
    if not folder.is_dir():
        sys.exit(f"{folder} is not a folder")
    return folder.resolve()   # full paths, so ffmpeg can never take a file's name for a protocol


def run(folder: Path, overrides: Optional[Dict[str, Any]] = None, say: Callable[[str], None] = print,
        transcriber: Optional[Callable] = None, made: Optional[Dict[str, int]] = None,
        short: Optional[str] = None) -> Path:
    """
    Makes FOLDER/reel.mp4, or the short of that name, keeping status.json up to date. `transcriber` replaces Whisper
    (for tests). `made` collects the watched files this render wrote (see transcribe.ensure).
    """
    folder = _folder(folder)
    with _alone(folder, say, wait=False), _reporting(folder, say) as tell:
        if short is not None:
            m = _imports()
            problem = m["settings"].short_name_problem(short)
            if problem:
                sys.exit(f'"{short}" is not the name of a short: {problem}')
            if not (folder / m["shorts"].version(short).cuts).is_file():
                sys.exit(f"{m['shorts'].version(short).cuts} is not there")
        inputs = _inputs(folder, short, overrides)
        return _version(folder, overrides, tell, transcriber, made, short, inputs, f'Short "{short}"' if short else "")


def _for(short: Optional[str], text: str) -> str:
    """A message about a short names its own files, not the main video's."""
    if short is None:
        return text
    mine = _imports()["shorts"].version(short)
    for theirs, ours in ((_imports()["settings"].SETTINGS_FILE, mine.settings), ("cuts.txt", mine.cuts)):
        # its own file's name may end in the main one's ("my cuts.txt"), so what already names it is left alone
        text = ours.join(part.replace(theirs, ours) for part in text.split(ours))
    return text


def _version(folder: Path, overrides: Optional[Dict[str, Any]], say: Callable[[str], None],
             transcriber: Optional[Callable], made: Optional[Dict[str, int]], short: Optional[str],
             inputs: Dict[str, Any], label: str, found: Optional[Dict[str, int]] = None) -> Path:
    """Makes one version, its messages headed `label`, and notes what a short was made from."""
    shorts = _imports()["shorts"]
    made = {} if made is None else made

    def tell(message: str) -> None:
        say(f"{label}: {_for(short, message)}" if label else message)

    try:
        output = _make(folder, overrides, tell, transcriber, made, short, found)
    except (SystemExit, subprocess.CalledProcessError) as err:   # the second's own message leaves out what was said
        sys.exit(_for(short, _why(err)))
    if inputs["files"].get(shorts.version(short).cuts) is None:   # there was no cuts.txt: it says what is used now
        # what was there before keeps the time it had then, so that a change made during the render is still seen
        inputs["files"] = {name: inputs["files"].get(name, when)
                           for name, when in _inputs(folder, short, overrides)["files"].items()}
    # what it wrote itself (the first cuts.txt, transcripts) is not a change to render again for
    inputs["files"].update({name: when for name, when in made.items() if name in inputs["files"]})
    if short is not None:
        shorts.write(folder, short, {**shorts.read(folder, short), "inputs": inputs})
    return output


def render_all(folder: Path, overrides: Optional[Dict[str, Any]] = None, say: Callable[[str], None] = print,
               transcriber: Optional[Callable] = None, made: Optional[Dict[str, int]] = None,
               tried: Optional[Dict[Optional[str], Tuple[Dict[str, Any], str]]] = None) -> List[Path]:
    """
    The main video, then the shorts in name order, and what was made. A short is made again only when something it is
    made from has changed. `tried`, for --watch, holds what each version was last made from and why that failed: then
    the main video, too, is only made again after a change. A version that fails doesn't stop the others; they are all
    named at the end. While another render of the folder runs, this one waits for it when watching and stops when not.
    """
    folder = _folder(folder)
    with _alone(folder, say, wait=tried is not None):
        return _render_all(folder, overrides, say, transcriber, made, tried)


def _render_all(folder: Path, overrides: Optional[Dict[str, Any]], say: Callable[[str], None],
                transcriber: Optional[Callable], made: Optional[Dict[str, int]],
                tried: Optional[Dict[Optional[str], Tuple[Dict[str, Any], str]]]) -> List[Path]:
    m = _imports()
    shorts = m["shorts"]
    notes: List[str] = []
    try:
        names = shorts.listed(folder, notes.append)
        shorts.forget(folder, names)
    except (Exception, SystemExit):
        with _reporting(folder, say):
            raise   # so that the app says why, too
    made = {} if made is None else made   # one for all: a short plays transcripts the main video wrote

    todo: List[Tuple[Optional[str], Dict[str, Any]]] = []
    failed: List[str] = []
    for name in [None, *names]:
        inputs = _inputs(folder, name, overrides)
        if tried is not None and name in tried and tried[name][0] == inputs:
            if tried[name][1]:
                failed.append(tried[name][1])
            continue
        if name is not None and shorts.read(folder, name).get("inputs") == inputs \
                and (folder / shorts.version(name).output).is_file():
            continue
        todo.append((name, inputs))
    if not todo:
        return []

    out: List[Path] = []
    last: List[str] = []   # what each version said last
    done: List[Dict[str, Any]] = []   # what each was made from
    found: Dict[str, int] = {}   # a cuts.txt saved by someone else during its first cut, as it was rendered
    with _reporting(folder, say) as tell:
        for note in notes:
            tell(note)
        for name, inputs in todo:
            label = f'Short "{name}"' if name else "Main video" if names else ""
            said: List[str] = []

            def heard(message: str) -> None:
                said[:] = [message]
                tell(message)

            try:
                out.append(_version(folder, overrides, heard, transcriber, made, name, inputs, label, found))
                done.append(inputs)
                last += said
                reason = ""
            except (Exception, SystemExit) as err:
                reason = f"{label} was not rendered: {_for(name, _why(err))}" if label else _why(err)
                failed.append(reason)
                if not names:
                    if tried is not None:
                        tried[name] = (inputs, reason)
                    raise   # the only version there is: fail as it always has
            if tried is not None:
                tried[name] = (inputs, reason)
            if reason:
                say(reason)
        if failed:
            sys.exit("; ".join(failed))
        # --watch renders a change made during the render by itself
        changed = [] if tried is not None else _changed(folder, done, {**made, **found})
        if changed:
            last.append(f"{', '.join(changed)} changed while rendering: render again")
        if notes or len(last) > 1:   # the app shows one message, so it gets every version's last one
            tell(" · ".join(notes + last))
    return out


def _named(folder: Path, s: Dict[str, Any], main: bool) -> List[str]:
    """
    The files these settings and layers.json name, and for the main video the recordings in narration.txt and the
    reference. `s` is {} while the settings are being written.
    """
    m = _imports()
    names = [s[key] for key in ("music", "voiceover", "background") if s.get(key)]
    names += [angle["file"] for angle in s.get("angles", [])]
    names += m["popups"].pictures(folder, s)   # any of them may come up when its name is said
    try:
        names += m["layers"].media_names(m["layers"].shown(m["layers"].load(folder), s.get("popups", "off")))
    except (SystemExit, OSError):
        pass   # being written right now, or not valid: the render says so
    if not main:
        return names
    reference = s.get("reference")
    if reference and not m["style"].is_link(reference):
        names.append(reference)
    try:
        if not (folder / "narration.txt").is_symlink():   # a link is not read: the render says so
            lines = m["narrate"].read_lines(folder / "narration.txt")
            names += [name for name in map(m["narrate"].recording_name, lines) if name]
    except (OSError, ValueError):
        pass   # no narration.txt, or not text: the render says so
    return names


def _settings(folder: Path, file: str, overrides: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    try:
        return _imports()["settings"].load(folder, overrides, file)
    except (SystemExit, OSError, ValueError):
        return {}   # a settings file being edited right now may be half-written: the next look will see it whole


def _footage(folder: Path) -> List[str]:
    return sorted(f.name for f in folder.iterdir()
                  if f.is_file() and f.suffix.lower() in {".mp4", ".mov", ".m4v", ".mkv", ".avi", ".webm", ".mts"}
                  and f.name != OUTPUT and not f.name.startswith(".")
                  and f.stat().st_size)   # empty: a recording going on


def _sources(folder: Path, names: Sequence[str]) -> List[str]:
    """The names that are not the render's own work: watching one of those would set it off again and again."""
    # each once: a clip is named by every cut of it, and --watch looks at all of them every second
    return [name for name in dict.fromkeys(names) if not _imports()["shorts"].is_output(folder, name)]


def _stamps(folder: Path, names: Sequence[str]) -> Dict[str, Optional[int]]:
    out: Dict[str, Optional[int]] = {}
    for name in names:
        try:
            out[name] = (folder / name).stat().st_mtime_ns
        except (OSError, ValueError):
            out[name] = None
    return out


def _cut_clips(cuts_file: Path) -> List[str]:
    """The clips a cut list names."""
    lines = cuts_file.read_text(encoding="utf-8").splitlines()
    parts = [line.strip().rsplit(maxsplit=2) for line in lines]
    return [os.path.normpath(p[0]) for p in parts if len(p) == 3 and not p[0].startswith("#")]


def _changed(folder: Path, versions: Sequence[Dict[str, Any]], seen: Dict[str, int]) -> List[str]:
    """
    The files of these versions that are not as they were rendered. `seen` has the times of those the render wrote or
    first read after it began.
    """
    names = set()
    for inputs in versions:
        files = inputs["files"]
        now = _stamps(folder, list(files))
        names.update(name for name in files if now[name] != seen.get(name, files[name]))
    return sorted(names)


def _inputs(folder: Path, short: Optional[str], overrides: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Everything one version is made from: when each of its files last changed, the command's options, and the way the
    renderer encodes. A file shared with other versions counts for each that uses it.
    """
    m = _imports()
    mine = m["shorts"].version(short)
    s = _settings(folder, mine.settings, overrides)
    if short is not None:
        s.pop("reference", None)
    try:
        clips = _cut_clips(folder / mine.cuts)
    except (OSError, ValueError):
        clips = _footage(folder)   # no cut list yet: the first one is made from all of it
    names = [mine.cuts, mine.settings, "layers.json", *_named(folder, s, short is None), *clips]
    names += [f"{m['transcribe'].FOLDER}/{clip}.json" for clip in clips]
    if short is None:
        names.append("narration.txt")
    options = sorted((key, value) for key, value in (overrides or {}).items() if value is not None)
    return {"made_with": repr((m["render"].VERSION, options)), "files": _stamps(folder, _sources(folder, names))}


def _refuse_outputs(folder: Path, named: Sequence[Tuple[str, str]]) -> None:
    """Stops if the project names something the render makes: every render would change its own input, for ever."""
    for name, where in named:
        if _imports()["shorts"].is_output(folder, name):
            sys.exit(f"{where}: {name} is made by the render itself, so it can't be used as an input. To use an earlier "
                     "render, copy it under another name and name the copy.")


def _check_names(folder: Path, s: Dict[str, Any], clips: Sequence[Path], cuts_file: Path,
                 narration_file: Optional[Path], overlays: Sequence[dict]) -> None:
    """
    Stops, before anything is opened, downloaded or rendered, if the project names a file outside its folder, one
    that the render makes, or one that is not media. `clips` is the footage a first cut would look at (empty when there is a cuts.txt).
    """
    m = _imports()
    settings, style, narrate, media = m["settings"], m["style"], m["narrate"], m["media"]
    for clip in clips:
        settings.inside(folder, clip.name, "a clip in the folder")
    reference = (s["reference"] or "").strip()   # style.ensure strips it too, and checks what the file holds
    if reference and not style.is_link(reference):
        settings.inside(folder, reference, f'"reference" in {settings.SETTINGS_FILE}')
    named = [(s[key], f'"{key}" in {settings.SETTINGS_FILE}') for key in ("music", "voiceover") if s[key]]
    named += [(angle["file"], f'"angles" in {settings.SETTINGS_FILE}') for angle in _cameras(s)]
    if not s["voiceover"] and narration_file and narration_file.exists():
        named += [(name, "narration.txt") for name in map(narrate.recording_name, narrate.read_lines(narration_file)) if name]
    if cuts_file.exists():
        named += media.cut_names(cuts_file)
    others = [(name, m["layers"].FILE) for name in m["layers"].media_names(overlays)]
    others += [(s[key], f'"{key}" in {settings.SETTINGS_FILE}') for key in ("background",) if s[key]]
    if reference and not style.is_link(reference):
        others.append((reference, f'"reference" in {settings.SETTINGS_FILE}'))
    _refuse_outputs(folder, named + others)
    media.check(folder, named)


def _cameras(s: Dict[str, Any]) -> List[Dict[str, Any]]:
    """The angles of the settings, the main one first; none when there is only one, as there is nothing to change to."""
    return s["angles"] if len(s["angles"]) > 1 else []


def _camera_picks(folder: Path, s: Dict[str, Any], overlays: Sequence[dict], cameras: Sequence,
                  say: Callable[[str], None]) -> Dict[str, int]:
    """
    What each "show" of a change of camera in layers.json stands for, for angles.direct. Says which changes are left
    out: there are no cameras, the one named is not among them, or it sits on footage that is not the main camera's.
    """
    m = _imports()
    angles, layers = m["angles"], m["layers"]
    changes = [layer for layer in overlays if layer["kind"] == "angle"]
    if not cameras:
        if changes:
            say(f"Note: {layers.FILE} changes camera, but the settings name no cameras: those changes are left out")
        return {}
    picks = {os.path.normpath(angle["file"]): n for n, angle in enumerate(_cameras(s))}
    picks.update(split=angles.SPLIT, corner=angles.CORNER)
    main = m["transcribe"].clip_name(folder, cameras[0].src)
    for show in sorted({os.path.normpath(layer["show"]) for layer in changes} - set(picks)):
        say(f"Note: {layers.FILE} asks for {show}, which is not one of the cameras: that change is left out")
    for name in sorted({os.path.normpath(layer["file"]) for layer in changes} - {os.path.normpath(main)}):
        say(f"Note: {layers.FILE} changes camera on {name}, which is not the main camera: that change is left out")
    return picks


def _faces(shots: Sequence, fmt, sizes: Dict[Path, Tuple[int, int]], avoid: Sequence[Tuple[int, int, int]], cache: Path,
           say: Callable[[str], None]) -> Dict:
    """render_picture's crops: each thing on screen that is cropped, a whole shot or one panel, follows its faces."""
    m = _imports()
    reframe, render = m["reframe"], m["render"]
    crops: Dict = {}
    for shot in shots:
        for n, part in enumerate(shot.panels or (shot,)):
            width, height = render.panel_box(fmt, part.rect, avoid)[2:] if shot.panels else (fmt.width, fmt.height)
            start, end = part.start / fmt.fps, (part.start + shot.frames) / fmt.fps
            crop = reframe.crop_filter(part.src, start, end, sizes[part.src], width / height, cache=cache)
            if crop:
                say(f"Following the face in {part.src.name} ({start:.1f}-{end:.1f} s)")
                crops[(shot, n) if shot.panels else shot] = crop
    return crops


def _over_somebody(placed: Sequence, pictured: Sequence, folder: Path, fmt, cache: Path, say: Callable[[str], None]) -> List:
    """
    What is laid over the reel, without the graphics that came by themselves to go behind whoever talks, where nobody
    is seen: there they would hide the footage. One the user has put there fills the frame, and so does any over
    several cameras at once.
    """
    m = _imports()
    parts = {n: m["render"].standing(pictured, m["layers"].inserts([p], fmt, folder, None)) for n, p in enumerate(placed)
             if p.layer.get("auto") is True and p.layer.get("placement") == "behind"}
    empty = set(m["background"].empty([part for each in parts.values() for part in each], fmt.fps, cache, say)) if parts else set()
    alone = {n for n, each in parts.items() if each and empty.issuperset(each)}
    if alone:
        names = sorted({placed[n].layer["file"] for n in alone})
        say(f"Note: nobody is seen in {', '.join(names)} where {len(alone)} graphic(s) would go behind them, so those are left out")
    return [p for n, p in enumerate(placed) if n not in alone]


def _every_clip(folder: Path, clips: Sequence[Path], say: Callable[[str], None]) -> str:
    """A cuts.txt that plays each clip whole, for editing down by hand."""
    usable = _imports()["media"].playable(clips, say)
    if not usable:
        sys.exit("No video clips found in the folder")
    return "\n".join(["# Every clip, whole: take out what you don't want."]
                     + [f"{clip.name} 0 end" for clip in usable]) + "\n"


def _sounds(folder: Path, sources: Sequence[Path], cache: Path, studio: bool,
            say: Callable[[str], None]) -> Tuple[Dict[Path, Path], List[str]]:
    """
    Each clip's sound for the reel, cleaned up when `studio` is on, and the names of the clips that could not be
    cleaned, which keep their own sound.
    """
    m = _imports()
    soundtrack, clip_name = m["soundtrack"], m["transcribe"].clip_name
    sounds = {src: soundtrack.clip_sound(src, cache) for src in sources}
    voiced = [src for src in sources if studio and sounds[src].stat().st_size]
    todo = [src for src in voiced if not soundtrack.clean_file(src, cache).exists()]
    failed = []
    for src in voiced:
        name = clip_name(folder, src)
        if src in todo:
            say(f"Cleaning the sound of {name} ({todo.index(src) + 1} of {len(todo)})")
        try:
            sounds[src] = soundtrack.clip_sound(src, cache, clean=True)
        except (RuntimeError, OSError) as err:
            say(f"Note: Studio Sound is not used for {name}: {str(err).strip().splitlines()[-1]}")
            failed.append(name)
    return sounds, failed


def _marked(video: Path) -> bool:
    """Whether a render wrote this video: each writes audiomix.MADE into it, which stays with any copy of the file."""
    m = _imports()
    out = subprocess.run(["ffprobe", "-v", "error", "-format_whitelist", m["media"].FORMATS, "-show_entries",
                          "format_tags=comment", "-of", "default=nw=1:nk=1", "-i", str(video)],
                         capture_output=True, text=True, errors="replace")
    return out.stdout.strip() == m["audiomix"].MADE


def _keep_aside(video: Path) -> Path:
    """Renames a video to a free name beside it, such as reel_before.mp4, and returns that."""
    n = 1
    while True:
        aside = video.with_name(f"{video.stem}_before{n if n > 1 else ''}{video.suffix}")
        # nor a name that is a short's: in shorts/, "x.txt" makes "x.mp4" that short's render
        if not os.path.lexists(aside) and not os.path.lexists(aside.with_suffix(".txt")):
            video.rename(aside)
            return aside
        n += 1


def _make(folder: Path, overrides: Optional[Dict[str, Any]], say: Callable[[str], None],
          transcriber: Optional[Callable], made: Optional[Dict[str, int]], short: Optional[str],
          found_cuts: Optional[Dict[str, int]] = None) -> Path:
    m = _imports()
    media = m["media"]
    audiomix, beats, captions, narrate, reframe = m["audiomix"], m["beats"], m["captions"], m["narrate"], m["reframe"]
    style, render, soundtrack, transcribe, exports = m["style"], m["render"], m["soundtrack"], m["transcribe"], m["exports"]
    settings, suggest, reel_maker, summarize = m["settings"], m["suggest"], m["reel_maker"], m["summarize"]
    layers, cards, angles, background = m["layers"], m["cards"], m["angles"], m["background"]
    shorts, popups, zoom = m["shorts"], m["popups"], m["zoom"]
    started = time.time()
    mine = shorts.version(short)
    for name in (mine.cache, shorts.FOLDER, WORK, transcribe.FOLDER, exports.FOLDER, cards.FOLDER):
        settings.own_folder(folder, name)
    for name in (mine.cuts, "narration.txt"):   # the settings, layers.json and transcripts are checked where read
        settings.own_file(folder, name)
    style.sweep(folder)   # what a killed render left of a downloaded reference

    s = settings.load(folder, overrides, mine.settings)
    if short is not None:
        s["reference"] = None   # the reference is the main video's, and so is the style.json made from it
    fmt = render.output_format(s["aspect"], s["resolution"], s["fps"])
    cuts_file = folder / mine.cuts
    output = folder / mine.output
    narration_file = folder / "narration.txt" if short is None else None   # a line for each of the main video's cuts
    overlays = layers.load(folder)   # now, so that a bad file stops the render before the slow work
    not_footage = layers.not_footage(s, overlays)
    clips = [] if cuts_file.exists() else media.footage(folder, not_footage)
    _check_names(folder, s, clips, cuts_file, narration_file, overlays)
    layers.check_media(folder, overlays)
    look = background.check(folder, s["background"])
    in_front = s["popups"] == "behind" or any(layer["kind"] == "media" and layer["placement"] == "behind"
                                              for layer in layers.shown(overlays, s["popups"]))
    if look or in_front:
        try:
            background.prepare()
        except RuntimeError as err:
            sys.exit(f"The background can't be changed: {err}" if look else
                     f"Nothing can be put behind whoever talks: {err}")
    if any(layer["kind"] not in ("title", "media", "angle") for layer in overlays):
        say(f"Note: {layers.FILE} has layers of a kind this version does not draw; they are left out")

    # 0. the reference: a video whose edit yours should resemble
    profile = None
    if s["reference"]:
        found = style.ensure(folder, s["reference"], say)
        if "error" in found:
            say(f"Note: making the reel without the reference. {found['error']}")
        else:
            profile = found
            say("Reference: " + style.headline(found))

    # 1. cuts
    follow_reference = profile is not None and bool(s["matchPacing"])
    # whole clips reshaped to a reference's rhythm make a poor reel, so following one always starts from highlights
    left_out: List[str] = []   # the first cut's notes on the clips it could not use, for the Done message
    theirs = ""   # said when a cuts.txt was saved while the first cut was being made

    def first_cut_say(message: str) -> None:
        if message.startswith("Note: left out "):
            left_out.append(message)
        say(message)

    if not cuts_file.exists():
        if s["firstCut"] == "everything" and not follow_reference:
            say("No cuts.txt yet: starting with every clip, whole")
            text, wrote = _every_clip(folder, clips, first_cut_say), ""
        else:
            say("No cuts.txt yet: suggesting cuts from the footage (scene changes, minus dark, blurry and shaky parts)")
            low, high = suggest.MIN_LENGTH, suggest.MAX_LENGTH
            target = s["maxLength"]
            if follow_reference:
                try:
                    low, high, ref_length = style.suggest_range(profile)
                    target = target if target is not None else ref_length
                    say(f"Aiming for the reference's shot lengths ({low:g}-{high:g} s) and length ({target:.0f} s)")
                except ValueError:
                    pass
            found = suggest.suggest_folder(folder, target=target, say=first_cut_say, min_length=low, max_length=high,
                                             exclude=not_footage)
            if not found.picks and not cuts_file.exists():
                sys.exit("Could not suggest any cuts: every part of every clip was flagged. Write cuts.txt by hand.")
            text = suggest.format_cuts(found)
            wrote = f"Wrote cuts.txt with {len(found.picks)} cuts: delete the ones you don't want"
        written = _create(cuts_file, text)   # looking at the footage takes minutes: one may have been saved by now
        if written is None:
            left_out.clear()
            theirs = ("cuts.txt was saved while the first cut was being made, so it was kept and the suggested cuts "
                      "were not used")
            say("Note: " + theirs)
            if found_cuts is not None:
                found_cuts[mine.cuts] = cuts_file.stat().st_mtime_ns
        else:
            if made is not None:
                made[mine.cuts] = written
            if wrote:
                say(wrote)

    _refuse_outputs(folder, media.cut_names(cuts_file))
    media.check(folder, media.cut_names(cuts_file))   # again: it may have been rewritten while the reference was fetched
    segments = reel_maker.load_segments(folder, cuts_file, output)
    # before anything slow, so that cameras that can't be lined up stop the render at once
    cameras = angles.line_up(folder, _cameras(s), fmt.fps, say) if _cameras(s) else []
    lengths = [seg.length for seg in segments]
    if follow_reference:
        caps = [seg.info.duration - seg.start for seg in segments]
        lengths = style.pace_lengths(lengths, profile, fmt.fps, caps)
        say(f"Cut lengths reshaped to the reference's rhythm (reel {sum(lengths):.1f} s)")

    # 2. music, and the beat
    music = None
    music_from = 0.0
    if s["cutTimes"] and not s["music"]:
        sys.exit("cutTimes are song times, so they need music (set \"music\" in reel.settings.json)")
    if s["music"]:
        song = folder / s["music"]
        if not song.exists():
            sys.exit(f"The music file {s['music']} is not there (\"music\" in reel.settings.json)")
        music_from = float(s["musicStart"])
        length = audiomix.duration(song)
        if 0 < length <= music_from:
            sys.exit(f'"Music starts at (s)" is {music_from:g}, but {s["music"]} is only {length:.1f} s long')
        caps = [seg.info.duration - seg.start for seg in segments]
        if s["cutTimes"]:
            try:
                lengths = beats.manual_lengths(lengths, s["cutTimes"], music_from, fmt.fps, caps)
            except ValueError as err:
                sys.exit(f"cutTimes in {settings.SETTINGS_FILE}: {err}")
            say(f"Cuts placed at your {len(s['cutTimes'])} song time(s) (reel {sum(lengths):.1f} s)")
        elif s["beatSync"] and follow_reference and style.cuts_on_beat(profile) is False:
            say("The reference does not cut to its beat, so the cuts are not snapped to this song's beat either")
        elif s["beatSync"]:
            grid = beats.analyze(song, start=music_from)
            if grid is not None and grid.clear:
                music_from += grid.phase   # start the song exactly on a beat, so the reel's first frame is beat 0
                lengths = beats.snap_lengths(lengths, grid.period, fmt.fps, caps)
                say(f"Beat: {60 / grid.period:.0f} bpm. Every cut now ends on a beat (reel {sum(lengths):.1f} s)")
            else:
                say("No clear beat in the music: the cuts are left as written")
        music = song

    # 3. the pieces of footage each cut plays, without its pauses when those are to go
    pieces = [[(seg.src, seg.start, length)] for seg, length in zip(segments, lengths)]
    if s["removeSilence"]:
        def spoken_parts(seg, length):
            if not seg.info.has_audio:
                return [(seg.src, seg.start, length)]
            cut = reel_maker.Segment(seg.src, seg.start, seg.start + length, seg.info)
            return [(seg.src, seg.start + a, b - a)
                    for a, b in reel_maker.speech_ranges(cut, float(s["silenceDb"]), float(s["minSilence"]))]

        with ThreadPoolExecutor() as pool:
            pieces = list(pool.map(spoken_parts, segments, lengths))
    lengths = [sum(shot.frames for shot in render.make_shots(cut, fmt.fps)) / fmt.fps for cut in pieces]   # as they will play

    # 4. narration: check it fits before spending time rendering
    voices: List = []
    spoken = None
    recording = None
    if s["voiceover"]:
        recording = folder / s["voiceover"]
        if not recording.is_file():
            sys.exit(f"The voiceover file {s['voiceover']} is not there (\"voiceover\" in reel.settings.json)")
        if narration_file and narration_file.exists():
            say("Using your voiceover file; narration.txt is ignored")
    elif narration_file and narration_file.exists():
        spoken = narrate.placements(narrate.read_lines(narration_file), lengths, 0.3)
        for text, _, _ in spoken:
            name = narrate.recording_name(text)
            if text.startswith("@") and not name:
                sys.exit("narration.txt has a line that is just '@': write the recording's file name after it, like @scene2.m4a")
            if name:
                media.check(folder, [(name, "narration.txt")])   # again, like cuts.txt
            if name and not (folder / name).is_file():
                sys.exit(f"narration.txt points at the recording {name}, which is not there")

    # 5. who says what when: slow the first time, so only after everything that could stop the render
    listen = transcriber or transcribe.whisper(s["language"])
    used_clips = list(dict.fromkeys(seg.src for seg in segments))
    transcripts = transcribe.ensure(folder, used_clips, s["language"], listen, say, made, s["speakers"])
    unheard = [name for name in (transcribe.clip_name(folder, src) for src in used_clips) if name not in transcripts]
    by_clip = {str(src): transcripts.get(transcribe.clip_name(folder, src), {}) for src in used_clips}
    if cameras:
        # cuts.txt may write the main camera's name another way than the settings do
        main = next((src for src in used_clips if os.path.samefile(src, cameras[0].src)), cameras[0].src)
        cameras[0] = replace(cameras[0], src=main)
        for other in cameras[1:]:
            if any(os.path.samefile(src, other.src) for src in used_clips):
                say(f"Note: cuts.txt also plays {other.src.name}, another camera: those cuts are shown as footage of "
                    "their own")
        speakers = [camera.speaker for camera in cameras if camera.speaker is not None]
        heard = {angles.speaker_of(word) for word in by_clip.get(str(main), {}).get("words", [])}
        if s["angleLayout"] in ("auto", "speaker") and not heard.intersection(speakers):
            who = " or ".join(speakers) or "a speaker named in \"angles\""
            say(f"Note: the camera does not change: no word in {main.name} is by {who}")
    picks = _camera_picks(folder, s, overlays, cameras, say)

    # Renders are marked (_marked) from the version whose record says "tags". A folder rendered before that has
    # a record or a joined picture without it, and its video is taken to be the render's: asked before either is made.
    record = shorts.read(folder, short)
    unmarked = not record.get("tags") and (bool(record) or (folder / mine.cache / "picture.mp4").is_file())
    tags = {} if unmarked else {"tags": True}
    shorts.write(folder, short, {**record, **tags})

    def room(clip: str) -> str:
        return popups.room(folder / clip, summarize.probe_clip(folder / clip), s["fit"], fmt)

    work = folder / WORK
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir()
    try:
        shots = render.make_shots([piece for cut in pieces for piece in cut], fmt.fps)
        if s["maxLength"]:
            shots = _trimmed(shots, round(s["maxLength"] * fmt.fps))
        cache = folder / render.CACHE   # what is made from a whole clip, shared by every version
        own = folder / mine.cache       # this version's shots, joined picture and drawn text
        words = captions.reel_words(shots, by_clip, fmt.fps)
        cues = captions.group_words(words)   # the subtitle files' too, whatever the picture shows
        few = s["captionLength"] == "short"
        try:
            # 6. pick the camera for each moment, follow faces, then render the picture and the clips' own sound
            named = [replace(shot, src=Path(transcribe.clip_name(folder, shot.src))) for shot in shots]
            overlays = popups.update(folder, overlays, transcripts, s, fmt, short is None, say, {} if made is None else made, room)
            overlays = cards.drawn(overlays, folder, own, fmt, s["captionColor"], short is None)
            if short is None:
                cards.sweep(folder, layers.load(folder))   # the app draws nothing: one changed there has a new name
            captions_at = s["captionPosition"] if s["captions"] else None
            first = layers.opening(s["hook"], words, fmt.fps, sum(shot.frames for shot in shots))
            others, head, looked = layers.place(overlays, named, fmt.fps), None, []
            if first and not cameras:   # who is on screen under the opening title, so that it keeps off their face
                looked = [(shots[0].src, shots[0].start / fmt.fps, min(first[0].frames, shots[0].frames) / fmt.fps)]
                head = popups.head_at(*looked[0], summarize.probe_clip(shots[0].src), s["fit"], fmt, cache)
            placed = popups.settled([*layers.lowered(first, others, head, fmt, captions_at, few), *others], fmt.fps)
            pictured = shots   # what is on screen; the sound, the captions and the layers go by `shots`
            if cameras:
                words_said = by_clip.get(str(cameras[0].src), {}).get("words", [])
                pictured = angles.direct(shots, words_said, cameras, s["angleLayout"], fmt.fps, fmt.width >= fmt.height,
                                         layers.camera_changes(placed, picks))
            as_cut = pictured   # for the timeline
            closer = set()
            if s["zoomCuts"]:
                pictured, closer = zoom.split(pictured, words, fmt.fps)
            placed = _over_somebody(placed, pictured, folder, fmt, cache, say)
            probed = {src: summarize.probe_clip(src) for src in
                      {part.src for shot in pictured for part in (shot, *shot.panels)}}
            sizes = {src: (info["width"], info["height"]) for src, info in probed.items()}   # as displayed
            track = None
            if s["captions"]:
                length = captions.SHORT if few else captions.FULL
                seen = captions.group_words(words, length)
                say(f"Drawing {len(seen)} caption(s)" if seen else "No speech in the transcripts, so no captions")
                track = captions.caption_track(seen, words, s["captionStyle"], s["captionPosition"], s["captionColor"],
                                               fmt, own, length)
            titles = layers.title_tracks(placed, fmt, s["captionColor"], own, captions_at, few)
            inserts = layers.inserts(placed, fmt, folder, captions_at, few)
            tracks = titles + ([track] if track else [])
            avoid = layers.keep_off(placed, fmt, captions_at, few)
            crops = _faces(pictured, fmt, sizes, avoid, cache, say) if s["reframe"] else {}
            crops = zoom.closer_crops(crops, closer)
            # everything on screen that comes from the footage: its whole shot, or each panel of it
            parts = [(part.src, part.start, shot.frames) for shot in pictured for part in (shot.panels or (shot,))]
            behind, unfound = background.backdrop(look, parts, fmt.fps, cache, say) if look else (None, [])
            standing = render.standing(pictured, inserts)   # and what whoever talks is cut out of, to be in front
            cutout, missing = background.cutout(standing, fmt.fps, cache, say) if standing else (None, [])
            say(f"Rendering {len(segments)} cuts...")
            video = render.render_picture(pictured, fmt, s["fit"], own, crops, say, tracks, inserts, avoid, behind, cutout)
            sources = list(dict.fromkeys(shot.src for shot in shots))
            sounds, uncleaned = _sounds(folder, sources, cache, s["studioSound"], say)
            sound = work / "sound.wav"
            soundtrack.assemble(shots, fmt.fps, sounds, sound)
            # the clips' own and cleaned sound are both kept, so switching Studio Sound costs nothing the second time
            used = {*(soundtrack.clip_sound(src, cache) for src in sources),
                    *(soundtrack.clean_file(src, cache) for src in sources),
                    *(reframe.faces_file(cache, src, size) for src, size in sizes.items()),
                    *(reframe.head_file(cache, *at) for at in looked)}
            # with the background off too, so turning it on costs less
            used |= background.kept([*parts, *standing], fmt.fps, cache)
            drawn = {png for each in tracks for _, _, png in each.items}
            drawn |= {insert.src for insert in inserts}
            for unused in {*own.glob("caption-*.png"), *own.glob("title-*.png"), *own.glob("card-*.png")} - drawn:
                unused.unlink()
            uses = sorted(path.name for path in used)
            needed = shorts.needed(folder, short, uses)
            shorts.write(folder, short, {"uses": uses, **tags})
            if needed is not None:   # decoded sound is 690 MB an hour
                for unused in [*cache.glob("sound-*.pcm"), *cache.glob("faces-*.json"), *cache.glob("matte-*.*")]:
                    if unused.name not in needed:
                        unused.unlink()
        except RuntimeError as err:
            sys.exit(f"The render failed:\n{str(err)[-1200:]}")

        # 7. narration voices
        if spoken:
            say(f"Adding {len(spoken)} narration line(s)...")
            if any(not narrate.recording_name(text) for text, _, _ in spoken):
                say("Note: macOS voices are licensed for personal, non-commercial use only. For a video that earns money "
                    "or is for a business, use your own recording (a voiceover file, or @file in narration.txt)")
            for n, (text, start, room) in enumerate(spoken, 1):
                name = narrate.recording_name(text)
                if name:
                    length = audiomix.duration(folder / name)
                    if length > room:
                        say(f"Note: {name} runs {length:.1f} s but its cut has {room:.1f} s: it will carry on into the next cut")
                    voices.append((folder / name, start))
                    continue
                dst = work / f"line{n}.aiff"
                narrate.speak_to_fit(n, text, room, dst, s["voice"], 175)
                voices.append((dst, start))

        if recording is not None:
            say(f"Laying {recording.name} over the reel at {float(s['voiceoverStart']):g} s")
            voices.append((recording, float(s["voiceoverStart"])))

        # 8. the soundtrack
        music_file = None
        if music is not None:
            music_file = work / "music.wav"
            reel_len = sum(lengths) + 5
            subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", f"{music_from:.3f}", "-t", f"{reel_len:.3f}", "-i", str(music),
                            "-vn", "-c:a", "pcm_s16le", str(music_file)], check=True, capture_output=True)
            if not audiomix.duration(music_file):   # the mix loops the music, and would loop nothing for ever
                sys.exit(f'There is nothing of {s["music"]} left to play from "Music starts at (s)" '
                         f'({float(s["musicStart"]):g}): lower it')
        say("Mixing the sound...")
        final = work / "final.mp4"
        audiomix.mix(video, sound, final, music=music_file, music_volume=float(s["musicVolume"]), duck=bool(s["duck"]),
                     voices=voices, normalize=bool(s["normalize"]))
        moved = ""
        if (output.is_file() or output.is_symlink()) and not (unmarked or (not output.is_symlink() and _marked(output))):
            aside = _keep_aside(output).relative_to(folder).as_posix()
            moved = (f". The {mine.output} that was there was not made by this render, so it was not written over: "
                     f"it is now {aside}")
            say("Note: " + moved[2:])
        os.replace(final, output)   # the app never sees a half-written reel
        if unmarked:
            shorts.write(folder, short, {**shorts.read(folder, short), "tags": True})
        unwritten = ""
        stem = f"{exports.FOLDER}/{mine.exports}"
        for named, suffixes, write in (
                (f"{stem}.srt, .vtt and .txt", exports.SUFFIXES,
                 lambda: exports.write_exports(folder, cues, words, mine.exports)),
                (f"{stem}.xml", (".xml",),
                 lambda: exports.write_timeline(folder, as_cut, fmt, [p for p in placed if p.layer["kind"] == "title"],
                                                inserts, mine.exports))):
            try:
                write()
            except Exception as err:   # the video is made by now: this is said, and does not fail the render
                unwritten += f". {named} could not be written: {_why(err)}"
                for suffix in suffixes:   # one left from an earlier edit would pass for this one's
                    with suppress(OSError):
                        (folder / f"{stem}{suffix}").unlink()
    finally:
        shutil.rmtree(work, ignore_errors=True)

    missed = f". No transcript for {', '.join(unheard)}: the terminal says why" if unheard else ""
    if uncleaned:
        missed += f". Studio Sound was not used for {', '.join(uncleaned)}: the terminal says why"
    if unfound:
        missed += f". No person found in {', '.join(unfound)}: the background is left as it is there"
    if missing:
        missed += f". No person found in {', '.join(missing)}: a picture put behind them fills the frame there"
    missed += unwritten + "".join(f". {note}" for note in [*left_out, theirs] if note)
    say(f"Done: {mine.output} ({audiomix.duration(output):.1f} s) in {time.time() - started:.0f} s{moved}{missed}")
    return output


# ---------------------------------------------------------------- watching

def snapshot(folder: Path, overrides: Optional[Dict[str, Any]] = None) -> Dict[str, Optional[int]]:
    """
    When each file that affects the reel or a short was last changed (None = missing): the clips, cuts, settings,
    narration, music and transcripts. `overrides` are the options of the command.
    """
    shorts = _imports()["shorts"]
    names = [*WATCHED, *_named(folder, _settings(folder, _imports()["settings"].SETTINGS_FILE, overrides), True)]
    cut_lists = ["cuts.txt"]
    try:
        for name in shorts.listed(folder, lambda _: None):
            mine = shorts.version(name)
            names += [mine.cuts, mine.settings, *_named(folder, _settings(folder, mine.settings, overrides), False)]
            cut_lists.append(mine.cuts)
    except SystemExit:
        pass   # shorts/ is a link: the render says so
    names += _footage(folder)
    for cuts in cut_lists:   # their clips can be in subfolders
        try:
            names += _cut_clips(folder / cuts)
        except (OSError, ValueError):
            pass   # not there, or being written: the look at the cut list itself sees that
    names += sorted(f.relative_to(folder).as_posix() for f in (folder / _imports()["transcribe"].FOLDER).rglob("*.json")
                    if not f.name.endswith(".part.json"))
    return _stamps(folder, _sources(folder, names))


def watch(folder: Path, render: Callable[[], Any], interval: float = 1.0, settle: float = 2.0,
          sleep: Callable[[float], None] = time.sleep, max_renders: Optional[int] = None,
          say: Callable[[str], None] = print, made: Optional[Dict[str, int]] = None,
          overrides: Optional[Dict[str, Any]] = None) -> None:
    """
    Renders now, then again each time something that affects the reel changes (once it has stopped changing).
    `made` is where `render` notes the watched files it writes itself, which are not changes to render again for.
    """
    made = {} if made is None else made
    renders = 0
    seen = snapshot(folder, overrides)
    while True:
        made.clear()
        try:
            render()
        except SystemExit as err:
            say(f"Not rendered: {_why(err)}")
        except Exception as err:  # a failed render must not end the watch
            say(f"Render failed: {_why(err)}")
        renders += 1
        if max_renders is not None and renders >= max_renders:
            return
        now = snapshot(folder, overrides)
        seen.update(made)
        if now == seen:   # nothing changed while it rendered: wait for something to
            say("Waiting for changes to cuts.txt, the settings, narration.txt, the titles and B-roll, the music, the "
                "transcripts, the shorts or the clips (Ctrl+C to stop)")
            while now == seen:
                sleep(interval)
                now = snapshot(folder, overrides)
        while True:   # wait until it has stopped changing (an editor saving, Claude writing a file)
            sleep(settle)
            again = snapshot(folder, overrides)
            if again == now:
                break
            now = again
        seen = now
        say("Change seen: rendering again")


def _keep_look(folder: Path, look: str) -> None:
    path = project.own_file(folder, project.SETTINGS_FILE)
    text = project.look_text(path.read_text(encoding="utf-8") if path.exists() else "{}", look)
    if text is not None:
        _replace_text(path, text)
        print(f"Kept the look in {project.SETTINGS_FILE}: change it in the app, under Look")


def main(argv: Optional[Sequence[str]] = None) -> None:
    use_project_python()
    sys.stdout.reconfigure(line_buffering=True)   # progress shows live even when piped to a file or another program
    p = argparse.ArgumentParser(description="One command from a folder of clips to a finished reel.")
    p.add_argument("folder", type=Path, help="the project folder")
    p.add_argument("--watch", action="store_true", help="keep running and re-render whenever something changes")
    p.add_argument("--look", choices=("above", "behind"),
                   help="captions of a few words, pauses out, and graphics that come up by themselves on what is said: "
                        "above whoever talks, or behind them; kept in reel.settings.json")
    p.add_argument("--captions", action=argparse.BooleanOptionalAction, default=None, help="burn captions in")
    p.add_argument("--beat-sync", dest="beatSync", action=argparse.BooleanOptionalAction, default=None,
                   help="snap cuts to the music's beat")
    p.add_argument("--reframe", action=argparse.BooleanOptionalAction, default=None,
                   help="follow faces when cropping landscape clips to vertical")
    p.add_argument("--music", help="music file inside the folder (overrides reel.settings.json)")
    p.add_argument("--music-start", dest="musicStart", type=float, help="seconds into the song to start from")
    p.add_argument("--voice", help="macOS say voice for narration.txt")
    p.add_argument("--reference", help="a link or a video file in the folder whose edit yours should resemble")
    p.add_argument("--voiceover", help="an audio file in the folder (your own voice, another tool's voice) laid over the reel")
    args = p.parse_args(argv)
    overrides = {k: getattr(args, k) for k in ("captions", "beatSync", "reframe", "music", "musicStart", "voice", "voiceover", "reference")}
    for name in ("SIGTERM", "SIGHUP"):   # kill, or a closed terminal: stop as Ctrl+C does, so that status.json says so
        number = getattr(signal, name, None)
        if number is not None and signal.getsignal(number) != signal.SIG_IGN:   # ignored: started with nohup
            signal.signal(number, _stop)

    if args.look and args.folder.is_dir():
        _keep_look(args.folder, args.look)
    if args.watch:
        made: Dict[str, int] = {}
        tried: Dict = {}
        try:
            watch(args.folder, lambda: render_all(args.folder, overrides, made=made, tried=tried), made=made,
                  overrides=overrides)
        except KeyboardInterrupt:
            print("\nStopped.")
    else:
        render_all(args.folder, overrides)


if __name__ == "__main__":
    main()
