"""
exports.py - what is said in the reel, as files for other places: subtitles (SRT, VTT) and a plain transcript.
"""
from pathlib import Path
from typing import Callable, List, Sequence

import settings
from captions import Caption, Word, wrap
from render import replacing

FOLDER = "exports"
SUFFIXES = (".srt", ".vtt", ".txt")


def _time(seconds: float, separator: str) -> str:
    whole, ms = divmod(int(seconds * 1000 + 0.5), 1000)
    minutes, secs = divmod(whole, 60)
    return f"{minutes // 60:02d}:{minutes % 60:02d}:{secs:02d}{separator}{ms:03d}"


def _cues(captions: Sequence[Caption], separator: str, escape: Callable[[str], str]) -> List[str]:
    return [f"{_time(c.start, separator)} --> {_time(c.end, separator)}\n" + escape("\n".join(wrap(c.text))) + "\n\n"
            for c in captions]


def _srt_text(text: str) -> str:
    """SRT can't escape anything, and players read "<" as the start of a tag and "-->" as a timing line."""
    return text.replace("-->", "→").replace("<", "‹")


def _vtt_text(text: str) -> str:
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def write_exports(folder: Path, captions: Sequence[Caption], words: Sequence[Word], stem: str = "reel") -> None:
    """Writes exports/<stem>.srt, .vtt and .txt, or takes away old ones when the reel now says nothing."""
    out = settings.own_folder(folder, FOLDER)
    names = [stem + suffix for suffix in SUFFIXES]
    if not words:
        for name in names:
            (out / name).unlink(missing_ok=True)
        return
    out.mkdir(exist_ok=True)
    srt = "".join(f"{n}\n{cue}" for n, cue in enumerate(_cues(captions, ",", _srt_text), 1))
    vtt = "WEBVTT\n\n" + "".join(_cues(captions, ".", _vtt_text))
    said = "".join(w.text + ("\n" if w.text.endswith((".", "?", "!")) else " ") for w in words)   # a sentence a line
    for name, text in zip(names, (srt, vtt, said.rstrip() + "\n")):
        with replacing(out / name) as part:
            part.write_text(text, encoding="utf-8")
