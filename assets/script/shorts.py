"""
shorts.py - other versions of the edit from the same footage.

A short is shorts/<name>.txt, a cut list like cuts.txt, with its options in shorts/<name>.settings.json; its render
is shorts/<name>.mp4. It shares the clips, their transcripts and layers.json with the main video. Each version keeps
its shots in a folder of its own, because a render deletes the shots it did not use; what is made from a whole clip is
shared, and kept while any version uses it.
"""
import json
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, List, Mapping, Optional, Sequence, Set

import settings
from render import CACHE, replacing

FOLDER = "shorts"
RECORD = "made.json"   # in a version's cache folder: what of the shared cache it uses, and what it was made from
# What a new short does not copy from the version it is taken from: it is tall and captioned, with nothing that would
# cut it short or lay the main edit's words over it. shortSettings in src/core/shorts.ts, pinned by tests/keep_cases.json.
OPTIONS = {"aspect": "9:16", "captions": True, "maxLength": None, "removeSilence": False, "beatSync": False,
           "cutTimes": [], "matchPacing": False, "reference": None, "voiceover": None, "voiceoverStart": 0}


def options(main: Mapping) -> dict:
    """
    A new short's options, from those of the version it is taken from. A title written for the opening of that one says
    nothing about the short, which opens with the first thing said in it.
    """
    return {**main, **OPTIONS, "hook": None if main["hook"] is None else ""}


@dataclass(frozen=True)
class Version:
    """Where one version's files are, as paths from the project folder."""
    name: Optional[str]   # None: the main video
    cuts: str
    settings: str
    output: str
    exports: str          # exports/<this>.srt, .vtt and .txt
    cache: str            # for its shots, joined picture, captions and titles


def version(name: Optional[str]) -> Version:
    if name is None:
        return Version(None, "cuts.txt", settings.SETTINGS_FILE, "reel.mp4", "reel", CACHE)
    return Version(name, f"{FOLDER}/{name}.txt", f"{FOLDER}/{name}.settings.json", f"{FOLDER}/{name}.mp4", name,
                   f"{CACHE}/{name}")


# what a render writes, apart from the videos: a project file that named one would be changed by its own render
OUTPUT_FILES = ("status.json", "style.json", "style.txt", "style-sheet.jpg")
OUTPUT_FOLDERS = ("exports", CACHE, ".reel-work")


def is_output(folder: Path, name: str) -> bool:
    """True when `name`, as a project file writes it, is something a render makes: reel.mp4, a short's video, ..."""
    try:
        parts = (folder / name).resolve().relative_to(folder.resolve()).parts
    except (OSError, ValueError, RuntimeError):
        return False   # outside the folder or no file name at all: settings.inside() says so
    if not parts:
        return False
    keys = [settings.name_key(part) for part in parts]
    if len(keys) == 1:
        return keys[0] == "reel.mp4" or keys[0] in OUTPUT_FILES
    if len(keys) == 2 and keys[0] == FOLDER and keys[1].endswith(".mp4"):
        return (folder / FOLDER / f"{Path(parts[1]).stem}.txt").is_file()   # without its cut list it is just a video
    return keys[0] in OUTPUT_FOLDERS


def listed(folder: Path, say: Callable[[str], None]) -> List[str]:
    """
    The shorts in the folder, in name order. A cut list whose name is no short's, or that is a link (as its settings
    may not be either), is left out with a note.
    """
    root = settings.own_folder(folder, FOLDER)
    names: List[str] = []
    if not root.is_dir():
        return names
    for path in sorted(root.iterdir(), key=lambda p: (settings.name_key(p.stem), p.name)):
        if path.suffix != ".txt" or path.name.startswith(".") or not (path.is_file() or path.is_symlink()):
            continue
        problem = settings.short_name_problem(path.stem, names)
        if problem is None and (path.is_symlink() or (root / f"{path.stem}.settings.json").is_symlink()):
            problem = "it, or its settings file, is a link"
        if problem:
            say(f"Note: {FOLDER}/{path.name} is left out: {problem}")
        else:
            names.append(path.stem)
    return names


def read(folder: Path, name: Optional[str]) -> dict:
    """The version's record; {} when there is none. It may come with a shared project, so check what is in it."""
    try:
        record = settings.own_folder(folder, version(name).cache) / RECORD
        if record.is_symlink():
            return {}
        data = json.loads(record.read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        return {}
    return data if isinstance(data, dict) else {}


def write(folder: Path, name: Optional[str], record: dict) -> None:
    cache = settings.own_folder(folder, version(name).cache)
    cache.mkdir(parents=True, exist_ok=True)
    with replacing(cache / RECORD) as part:
        part.write_text(json.dumps(record), encoding="utf-8")


def needed(folder: Path, name: Optional[str], uses: Sequence[str]) -> Optional[Set[str]]:
    """
    The names of the shared cache files that some version uses: `uses` for this one, the records for the others.
    None when that can't be told, so that everything is kept.
    """
    used = set(uses)
    for other in [None, *listed(folder, lambda _: None)]:
        if other == name:
            continue
        theirs = read(folder, other).get("uses")
        if isinstance(theirs, list):
            used.update(each for each in theirs if isinstance(each, str))
        elif other is None and (folder / "reel.mp4").exists():   # made before there were records
            return None
    return used


def forget(folder: Path, names: Sequence[str]) -> None:
    """Deletes the cache folders of shorts that are no longer in the folder."""
    cache = settings.own_folder(folder, CACHE)
    if not cache.is_dir():
        return
    there = {settings.name_key(name) for name in names}
    for path in cache.iterdir():
        if (path.is_dir() and not path.is_symlink() and settings.short_name_problem(path.name) is None
                and settings.name_key(path.name) not in there):
            shutil.rmtree(path, ignore_errors=True)
