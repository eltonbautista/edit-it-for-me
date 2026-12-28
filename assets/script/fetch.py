"""
fetch.py - runs yt-dlp on one link, in a process of its own, under a size and a time limit.

yt-dlp's own max_filesize is looked at only by its plain HTTP downloader, and only when the server says how big the
file is. Its HLS and DASH downloaders never look. So the limits are kept
from outside all of them: a thread watches what is in the download folder and the clock, and when either is over, or
the program that asked has gone, it kills this whole process group, ffmpeg (which joins picture and sound) included.

It also keeps the link away from this computer and the private network it is on: a shared project can name any
address, and fetching it would be a request made from your side of the router.

style.py starts it, with a process group of its own, and reads one line of JSON from it.
"""
import ipaddress
import json
import os
import re
import shutil
import signal
import socket
import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict, List
from urllib.parse import urlsplit
from urllib.request import getproxies

LOOK_EVERY = 0.2   # seconds
# set by the tests, whose server is on this machine; nothing in a project folder can set it
ALLOW_LOCAL = "REEL_TEST_ALLOW_LOCAL"


def _public(address: str) -> bool:
    ip = ipaddress.ip_address(address.split("%")[0])
    return ip.is_global and not ip.is_multicast


def refuse_private() -> List[str]:
    """
    From here on this process can't look up a host that is this computer or on a private network, so yt-dlp can't
    connect to one, whether the link names it, redirects to it or lists it as a piece of a stream. A proxy you have
    set is let through. Returns the list the refused hosts are added to. Programs that
    yt-dlp would start to download with are not held to this, so only_our_own_connections() keeps it from them.
    """
    refused: List[str] = []
    if os.environ.get(ALLOW_LOCAL):
        return refused
    look_up = socket.getaddrinfo
    proxies = {urlsplit(url if "//" in url else "//" + url).hostname
               for scheme, url in getproxies().items() if scheme != "no"}

    def checked(host, *args, **kwargs):
        found = look_up(host, *args, **kwargs)
        name = host.decode(errors="replace") if isinstance(host, bytes) else str(host)
        if name not in proxies and not all(_public(each[4][0]) for each in found):
            refused.append(name)
            raise OSError(f"{name} is this computer or on a private network")
        return found

    socket.getaddrinfo = checked
    return refused


def only_our_own_connections(yt_dlp: Any) -> None:
    """
    ffmpeg, rtmpdump and the like make their connections outside this process, where refuse_private() does not reach,
    so yt-dlp may not download with them. It has its own downloaders for ordinary, HLS and DASH streams.
    """
    from yt_dlp.downloader.external import FFmpegFD
    from yt_dlp.downloader.rtmp import RtmpFD
    from yt_dlp.downloader.rtsp import RtspFD

    def refuse(*_: Any, **__: Any) -> None:
        raise yt_dlp.utils.DownloadError("the video is streamed in a way that needs another program to fetch it")

    for downloader in (FFmpegFD, RtmpFD, RtspFD):
        downloader.real_download = refuse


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


def download(link: str, into: Path, max_bytes: int, max_duration: int, refused: List[str]) -> Dict[str, Any]:
    """`into` is where this process must be; `refused` is refuse_private()'s."""
    try:
        socket.getaddrinfo(urlsplit(link).hostname, None)   # the link's own host, which a proxy would look up itself
    except (OSError, ValueError):
        if refused:
            return {"refused": refused[0]}
    try:
        import yt_dlp
    except ImportError:
        return {"error": "missing"}
    only_our_own_connections(yt_dlp)
    options = {
        "format": "best[height<=720]/bestvideo[height<=720]+bestaudio/best",
        # no path: yt-dlp would expand "$NAME", "~" and "%(...)s" in the folder's own name
        "outtmpl": "reference.%(ext)s",
        "noplaylist": True,
        "hls_prefer_native": True,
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
        if refused:
            return {"refused": refused[0]}
        said = re.sub(r"\x1b\[[0-9;]*m", "", str(err)).strip()
        first = re.sub(r"^ERROR:\s*", "", said.splitlines()[0]) if said else type(err).__name__
        return {"error": first[:200]}
    return {"title": info.get("title") if isinstance(info, dict) else None}


def main() -> None:
    link, into, max_bytes, max_seconds, max_duration, parent = sys.argv[1:]
    if os.getpgrp() != os.getpid():
        os.setpgrp()   # the group that is killed must be ours alone
    folder = Path(into).resolve()
    os.chdir(folder)
    threading.Thread(target=_watch, args=(folder, int(max_bytes), float(max_seconds), int(parent)), daemon=True).start()
    _answer(**download(link, folder, int(max_bytes), int(max_duration), refuse_private()))


if __name__ == "__main__":
    main()
