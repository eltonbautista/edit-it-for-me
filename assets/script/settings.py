"""
reel.settings.json as the scripts see it. The same keys and defaults as ReelSettings in src/core/types.ts:
the app writes this file, reel.py reads it, so changing an option in the app changes the next render.
"""
import copy
import json
import posixpath
import re
import unicodedata
from pathlib import Path
from typing import Any, Dict, Optional, Sequence

SETTINGS_FILE = "reel.settings.json"

DEFAULTS: Dict[str, Any] = {
    "fit": "crop",
    "removeSilence": False,
    "silenceDb": -35,
    "minSilence": 0.7,
    "music": None,
    "musicVolume": 0.5,
    "duck": True,
    "normalize": True,
    "studioSound": False,
    "maxLength": None,
    "captions": False,
    "captionStyle": "outline",
    "captionPosition": "bottom",
    "captionColor": "#FFD400",
    "captionLength": "full",
    "beatSync": True,
    "reframe": True,
    "musicStart": 0,
    "voice": None,
    "cutTimes": [],
    "voiceover": None,
    "voiceoverStart": 0,
    "reference": None,
    "matchPacing": True,
    "aspect": "9:16",
    "resolution": 1080,
    "fps": 30,
    "firstCut": "everything",
    "language": None,
    "speakers": None,
    "angles": [],
    "angleLayout": "auto",
    "background": None,
    "hook": None,
    "popups": "off",
    "zoomCuts": False,
}

# What a creator look sets, in the app's options (src/core/look.ts) and with reel.py --look; with where the graphics go
LOOK: Dict[str, Any] = {"captions": True, "captionLength": "short", "zoomCuts": True, "removeSilence": True, "minSilence": 0.4}

MAX_ANGLES = 4   # cameras on one conversation
NAME_CHARS = 60  # of a short's name
TITLE_CHARS = 100   # in a title, and in its second line


def printable(text: str) -> str:
    """One line, without control characters (a terminal would obey them) and half characters."""
    return "".join(c for c in " ".join(text.split()) if unicodedata.category(c) not in ("Cc", "Cs"))


def no_codes(text: str) -> str:
    """Like printable(), keeping the lines and spaces as they are."""
    return "".join(c for c in text if c == "\n" or unicodedata.category(c) not in ("Cc", "Cs"))


def shown(text: str) -> str:
    """A message on one line without control characters, the spaces as they are: a file's name may have two."""
    return no_codes(text.replace("\n", " ").replace("\t", " ")).replace("\n", " ")


def name_key(name: str) -> str:
    """Two names with one key are one file on a Mac, which takes no notice of case."""
    return unicodedata.normalize("NFC", name).casefold()


def short_name_problem(name: str, others: Sequence[str] = ()) -> Optional[str]:
    """
    Why `name` can't be a short's (it names its files), or None. `others` are the names taken. src/core/shorts.ts has
    the same rule, pinned by tests/short_names.json.
    """
    if not name:
        return "give it a name"
    if name != name.strip():
        return "a name can't start or end with a space"
    if len(name) > NAME_CHARS:
        return f"a name can be {NAME_CHARS} characters at most"
    if not all(ch in " -_" or unicodedata.category(ch)[0] in "LM" or unicodedata.category(ch) == "Nd" for ch in name):
        return "a name can have only letters, digits, spaces, - and _"
    if name_key(name) == "reel":
        return '"reel" is what the main video\'s files are called'
    if name_key(name) == "chapters":
        return '"chapters" is taken by the list of chapters in exports/'
    if name_key(name) in map(name_key, others):
        return "there is already a short with that name (capitals make no difference)"
    return None


def is_number(v: Any) -> bool:
    """A number that can be worked with: not NaN, Infinity or too big for a float (all of which JSON can hold)."""
    return isinstance(v, (int, float)) and not isinstance(v, bool) and abs(v) < 1e12


def _angles(v: Any) -> bool:
    """Cameras as {"file": ..., "speaker": ...}, each file once; the first is the main one."""
    if not isinstance(v, list) or len(v) > MAX_ANGLES or not all(isinstance(a, dict) for a in v):
        return False
    for a in v:
        name, speaker = a.get("file"), a.get("speaker")
        if not (isinstance(name, str) and 0 < len(name) <= 500) or "\0" in name:
            return False
        if any("\ud800" <= ch <= "\udfff" for ch in name):   # half a surrogate pair is no name a file can have
            return False
        if speaker is not None and not isinstance(speaker, str):
            return False
    return len({posixpath.normpath(a["file"]) for a in v}) == len(v)


def _background(v: Any) -> bool:
    """None, "blur", a "#RRGGBB" colour, or the name of a picture in the folder."""
    if v is None or v == "blur":
        return True
    if not isinstance(v, str) or len(v) > 500 or "\0" in v or any("\ud800" <= ch <= "\udfff" for ch in v):
        return False
    return re.fullmatch(r"#[0-9A-Fa-f]{6}|.+\.(?i:png|jpe?g|webp)", v) is not None


VALID = {
    "fit": lambda v: v in ("crop", "blur"),
    "removeSilence": lambda v: isinstance(v, bool),
    "silenceDb": is_number,
    "minSilence": is_number,
    "music": lambda v: v is None or isinstance(v, str),
    "musicVolume": is_number,
    "duck": lambda v: isinstance(v, bool),
    "normalize": lambda v: isinstance(v, bool),
    "studioSound": lambda v: isinstance(v, bool),
    "maxLength": lambda v: v is None or is_number(v),
    "captions": lambda v: isinstance(v, bool),
    "captionStyle": lambda v: v in ("outline", "box", "highlight"),
    "captionPosition": lambda v: v in ("bottom", "middle", "top"),
    "captionColor": lambda v: isinstance(v, str) and re.fullmatch("#[0-9A-Fa-f]{6}", v) is not None,
    "captionLength": lambda v: v in ("full", "short"),
    "beatSync": lambda v: isinstance(v, bool),
    "reframe": lambda v: isinstance(v, bool),
    "musicStart": is_number,
    "voice": lambda v: v is None or isinstance(v, str),
    "cutTimes": lambda v: isinstance(v, list) and all(is_number(x) and x >= 0 for x in v),
    "voiceover": lambda v: v is None or isinstance(v, str),
    "voiceoverStart": lambda v: is_number(v) and v >= 0,
    "reference": lambda v: v is None or isinstance(v, str),
    "matchPacing": lambda v: isinstance(v, bool),
    "aspect": lambda v: v in ("9:16", "16:9", "1:1", "4:5"),
    "resolution": lambda v: is_number(v) and v in (720, 1080, 2160),
    "fps": lambda v: is_number(v) and v in (24, 25, 30, 60),
    "firstCut": lambda v: v in ("everything", "highlights"),
    "language": lambda v: v is None or isinstance(v, str) and re.fullmatch(r"\s*([A-Za-z]{2,3})?\s*", v) is not None,
    "speakers": lambda v: v is None or is_number(v) and v >= 1 and v == int(v),
    "angles": _angles,
    "angleLayout": lambda v: v in ("auto", "speaker", "split", "corner"),
    "background": _background,
    "hook": lambda v: v is None or isinstance(v, str) and len(v) <= TITLE_CHARS,
    "popups": lambda v: v in ("off", "above", "behind"),
    "zoomCuts": lambda v: isinstance(v, bool),
}

HINTS = {"background": ': write "blur", a colour such as "#20C040", a picture in the folder, or null',
         "language": ': write a short code such as "en" or "fr", or leave it empty',
         "angles": f': write up to {MAX_ANGLES} cameras as {{"file": "b.mp4", "speaker": "Speaker 2"}}, each file once'}


def parse(text: str) -> Dict[str, Any]:
    """Known keys only, merged over DEFAULTS (a partly filled file is fine). Exits with a message on a bad value."""
    try:
        data = json.loads(text)
    except (ValueError, RecursionError):   # RecursionError: nested thousands deep
        raise SystemExit(f"{SETTINGS_FILE} is not valid JSON")
    if not isinstance(data, dict):
        raise SystemExit(f"{SETTINGS_FILE} must contain a JSON object")
    merged = copy.deepcopy(DEFAULTS)
    for key, check in VALID.items():
        if key in data:
            if not check(data[key]):
                raise SystemExit(f'{SETTINGS_FILE}: "{key}" has an invalid value{HINTS.get(key, "")}')
            merged[key] = data[key]
    for key in ("resolution", "fps", "speakers"):   # 30.0 is 30 (the app can't tell them apart); the render needs ints
        if merged[key] is not None:
            merged[key] = int(merged[key])
    if merged["language"] is not None:
        merged["language"] = merged["language"].strip().lower() or None
    if merged["maxLength"] and round(merged["maxLength"] * merged["fps"]) < 1:   # 0 and null both mean no limit
        raise SystemExit(f'{SETTINGS_FILE}: "maxLength" has an invalid value')
    return merged


def inside(folder: Path, name: str, where: str) -> Path:
    """
    The path of a file a project file names. Stops, saying `where` the name is, when it leads out of the folder
    (an absolute path, "..", or a link), so a shared project can't make the scripts read other files.
    """
    path = folder / name
    try:
        outside = folder.resolve() not in path.resolve().parents
        path.stat()
    except (FileNotFoundError, NotADirectoryError):
        pass   # not there: for the caller to say
    except (OSError, RuntimeError) as err:   # too long, say, or links that go round (RuntimeError before Python 3.13)
        raise SystemExit(f"{where}: {name} can't be used as a file name: {getattr(err, 'strerror', None) or err}")
    if outside:
        raise SystemExit(f"{where}: {name} is outside the project folder. Put the file in the folder and name it there.")
    return path


def own_file(folder: Path, name: str) -> Path:
    """
    A project file the scripts read. Stops if it is a link: in a shared project it could lead to any file, and what
    is in it could be printed or go into the reel.
    """
    path = folder / name
    if path.is_symlink():
        raise SystemExit(f"{name} is a link. Put the file itself in the folder.")
    return path


def own_folder(folder: Path, name: str) -> Path:
    """
    A folder the scripts write and delete files in, such as ".reel-cache". Stops if it, or a folder on the way to
    it, is a link: the files at the other end could be anyone's.
    """
    path = folder
    for part in Path(name).parts:
        path = path / part
        if path.is_symlink():
            raise SystemExit(f"{path.relative_to(folder).as_posix()} in the project folder is a link. "
                             "Remove the link: files are written and deleted in that folder.")
    return path


def look_text(text: str, popups: str) -> Optional[str]:
    """
    What to write for a creator look, "above" or "behind", over a settings file that says `text`; None when it has the
    look already. An opening title the user has written stays, and so does all else in the file.
    """
    settings = parse(text)
    look = {**LOOK, "popups": popups, "hook": settings["hook"] or ""}
    if {**settings, **look} == settings:
        return None
    return json.dumps({**json.loads(text), **look}, ensure_ascii=False, indent=2) + "\n"


def load(folder: Path, overrides: Optional[Dict[str, Any]] = None, name: str = SETTINGS_FILE) -> Dict[str, Any]:
    """The settings in `name` (defaults when there is no such file), then any command-line overrides on top."""
    path = own_file(folder, name)
    settings = parse(path.read_text(encoding="utf-8")) if path.exists() else copy.deepcopy(DEFAULTS)
    return {**settings, **{key: value for key, value in (overrides or {}).items() if value is not None}}
