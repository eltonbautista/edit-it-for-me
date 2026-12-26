"""
fetch.py - runs yt-dlp on one link, in a process of its own, under a size and a time limit.

yt-dlp's own max_filesize is looked at only by its plain HTTP downloader, and only when the server says how big the
file is. Its HLS and DASH downloaders, and ffmpeg when it hands a stream to that, never look. So the limits are kept
from outside all of them: a thread watches what is in the download folder and the clock, and when either is over, or
the program that asked has gone, it kills this whole process group, ffmpeg included.

style.py starts it, with a process group of its own, and reads one line of JSON from it.
"""
import json
import os
import re
import shutil
import signal
import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict

LOOK_EVERY = 0.2   # seconds


def _held(into: Path) -> int:
    """Bytes downloaded so far. A ".temp." file is made from ones already counted (picture and sound being joined)."""
    total = 0
    for path in into.iterdir():
        try:
            if ".temp." not in path.name:
                total += path.stat().st_size
        except OSError:
            pass   # renamed or deleted between being listed and being looked at
    return total


def _answer(**said: Any) -> None:
    print(json.dumps(said), flush=True)


def _watch(into: Path, max_bytes: int, max_seconds: float, parent: int) -> None:
    started = time.monotonic()
    while True:
        time.sleep(LOOK_EVERY)
        if os.getppid() != parent:   # killed, or its terminal closed: nothing is left to clear up after us
            shutil.rmtree(into, ignore_errors=True)
            break
        if _held(into) > max_bytes:
            _answer(over=f"it is over {max_bytes // (1024 * 1024)} MB")
            break
        if time.monotonic() - started > max_seconds:
            _answer(over=f"it took over {max_seconds / 60:g} minutes")
            break
    os.killpg(os.getpgrp(), signal.SIGKILL)


def download(link: str, into: Path, max_bytes: int, max_duration: int) -> Dict[str, Any]:
    try:
        import yt_dlp
    except ImportError:
        return {"error": "missing"}
    options = {
        "format": "best[height<=720]/bestvideo[height<=720]+bestaudio/best",
        "outtmpl": str(into / "reference.%(ext)s"),
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "logtostderr": True,
        "max_filesize": max_bytes,
        # a live stream has no end; "?": no stated duration passes, and style.analyze() checks
        "match_filter": yt_dlp.utils.match_filter_func(f"!is_live & duration <=? {max_duration}"),
        "merge_output_format": "mp4",
    }
    try:
        with yt_dlp.YoutubeDL(options) as ydl:
            info = ydl.extract_info(link, download=True)
    except Exception as err:   # yt-dlp raises many kinds of error for a site that says no
        said = re.sub(r"\x1b\[[0-9;]*m", "", str(err)).strip()
        first = re.sub(r"^ERROR:\s*", "", said.splitlines()[0]) if said else type(err).__name__
        return {"error": first[:200]}
    return {"title": info.get("title") if isinstance(info, dict) else None}


def main() -> None:
    link, into, max_bytes, max_seconds, max_duration, parent = sys.argv[1:]
    if os.getpgrp() != os.getpid():
        os.setpgrp()   # the group that is killed must be ours alone
    threading.Thread(target=_watch, args=(Path(into), int(max_bytes), float(max_seconds), int(parent)), daemon=True).start()
    _answer(**download(link, Path(into), int(max_bytes), int(max_duration)))


if __name__ == "__main__":
    main()
