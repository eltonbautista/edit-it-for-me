"""
What a reference link may cost: asked for once, never a live stream, and never more than the size and time limits,
whichever of yt-dlp's downloaders it goes through. Served from this machine; nothing here reaches the internet.
"""
import fcntl
import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import fetch  # noqa: E402
import style  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")

LINK = "https://example.com/v"


@pytest.fixture(autouse=True)
def new_run():
    style._failed.clear()


@pytest.fixture(autouse=True)
def local_server(monkeypatch):
    """The server here is this machine, which a link may otherwise not be."""
    monkeypatch.setenv(fetch.ALLOW_LOCAL, "1")


def counting(result):
    """A stand-in for download() that notes each call, then raises `result` or copies the file `result` in."""
    calls = []

    def fetch(link, into):
        calls.append(link)
        if isinstance(result, Exception):
            raise result
        shutil.copy(result, into / "reference.mp4")
        return into / "reference.mp4", None

    return fetch, calls


@pytest.fixture(scope="module")
def clip(tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("clip") / "clip.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x240:d=4:r=30", "-pix_fmt", "yuv420p",
                    "-c:v", "libx264", "-g", "30", str(path)], check=True, capture_output=True)
    return path


def ask(folder: Path, fetch, times: int = 3, link: str = LINK) -> dict:
    for _ in range(times):
        found = style.ensure(folder, link, lambda _: None, fetch=fetch)
    return found


def saved(folder: Path) -> dict:
    return json.loads((folder / "style.json").read_text())


# ---- asked for once

def test_a_download_that_cannot_be_read_is_not_fetched_again_even_by_a_new_run(tmp_path):
    junk = tmp_path / "junk"
    junk.write_text("not a video")
    fetch, calls = counting(junk)
    assert "delete style.json" in ask(tmp_path, fetch)["error"]
    style._failed.clear()
    assert "delete style.json" in ask(tmp_path, fetch)["error"] and len(calls) == 1


@pytest.mark.parametrize("error", [RuntimeError("it is too long"), OSError("disk full"), style.Unusable("over 300 MB")])
def test_a_download_that_cannot_be_measured_or_is_too_big_is_not_fetched_again(tmp_path, clip, monkeypatch, error):
    def broken(*_):
        raise error

    monkeypatch.setattr(style, "analyze", broken)
    fetch, calls = counting(error if isinstance(error, style.Unusable) else clip)
    assert str(error).split()[-1] in ask(tmp_path, fetch)["error"]
    style._failed.clear()
    ask(tmp_path, fetch)
    assert len(calls) == 1 and saved(tmp_path)["downloaded"]


def test_a_link_that_cannot_be_fetched_is_tried_once_a_run(tmp_path, clip):
    fetch, calls = counting(RuntimeError("Could not fetch that link (offline)."))
    error = ask(tmp_path, fetch)["error"]
    assert "offline" in error and error.count(style.AGAIN) == 1 and len(calls) == 1
    style._failed.clear()   # the command, run again
    working, again = counting(clip)
    assert "error" not in ask(tmp_path, working) and len(again) == 1


def test_another_link_is_fetched_and_the_first_one_is_still_not(tmp_path, clip):
    junk = tmp_path / "junk"
    junk.write_text("not a video")
    bad, bad_calls = counting(junk)
    good, good_calls = counting(clip)
    ask(tmp_path, bad)
    assert "error" not in ask(tmp_path, good, link=LINK + "2")
    assert saved(tmp_path)["source"] == LINK + "2"
    assert "delete style.json" in ask(tmp_path, bad)["error"]
    assert len(bad_calls) == 1 and len(good_calls) == 1
    assert saved(tmp_path)["downloaded"] and saved(tmp_path)["source"] == LINK


def test_a_new_version_of_the_breakdown_fetches_again(tmp_path, monkeypatch):
    fetch, calls = counting(style.Unusable("over 300 MB"))
    ask(tmp_path, fetch)
    style._failed.clear()
    monkeypatch.setattr(style, "VERSION", style.VERSION + 1)
    ask(tmp_path, fetch)
    assert len(calls) == 2


# ---- the limits, with yt-dlp really running

class Server:
    """Serves `folder`; `answers` replaces a path with a function of the handler. `asked` lists the paths asked for."""

    def __init__(self, folder: Path, answers=None):
        self.asked, outer = [], self

        class Handler(http.server.SimpleHTTPRequestHandler):
            def __init__(self, *args, **kwargs):
                super().__init__(*args, directory=str(folder), **kwargs)

            def log_message(self, *_):
                pass

            def do_GET(self):
                outer.asked.append(self.path)
                answer = (answers or {}).get(self.path)
                try:
                    answer(self) if answer else super().do_GET()
                except OSError:
                    pass   # the downloader was killed

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"

    def __enter__(self):
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *_):
        self.server.shutdown()
        self.server.server_close()


def endless(kind: str, pause: float = 0.01, block: int = 65536):
    """A file with no end and no stated length, sent `block` bytes each `pause` seconds."""
    def answer(handler):
        handler.send_response(200)
        handler.send_header("Content-Type", kind)
        handler.end_headers()
        while True:
            handler.wfile.write(bytes(block))
            time.sleep(pause)

    return answer


def playlist(segments: int, ended: bool = True, extra: str = ""):
    text = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n" + extra
    text += "".join(f"#EXTINF:2,\nseg{n}.ts\n" for n in range(segments)) + ("#EXT-X-ENDLIST\n" if ended else "")

    def answer(handler):
        handler.send_response(200)
        handler.send_header("Content-Type", "application/vnd.apple.mpegurl")
        handler.send_header("Content-Length", str(len(text)))
        handler.end_headers()
        handler.wfile.write(text.encode())

    return answer


DASH = """<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT40S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011">
 <Period><AdaptationSet mimeType="video/mp4"><Representation id="v" bandwidth="800000" width="160" height="240" codecs="avc1.4d401f">
  <SegmentList duration="2"><Initialization sourceURL="init.mp4"/>%s</SegmentList>
 </Representation></AdaptationSet></Period>
</MPD>"""


def fetched(tmp_path: Path, server: Server, name: str, expect: str) -> Path:
    into = tmp_path / "into"
    into.mkdir()
    with pytest.raises(RuntimeError, match=expect):
        style.download(f"{server.url}/{name}", into)
    return into


def quiet_server(server: Server) -> None:
    """Nothing is still downloading: the whole process group has gone."""
    before = len(server.asked)
    time.sleep(0.6)
    assert len(server.asked) == before


@pytest.fixture
def small_limits(monkeypatch):
    monkeypatch.setattr(style, "MAX_REFERENCE_BYTES", 2 * 1024 * 1024)
    monkeypatch.setattr(style, "FETCH_SECONDS", 20)


def test_a_file_of_unstated_size_is_stopped_at_the_size_limit(tmp_path, small_limits):
    pytest.importorskip("yt_dlp")
    with Server(tmp_path, {"/v.mp4": endless("video/mp4")}) as server:
        into = fetched(tmp_path, server, "v.mp4", "it is over 2 MB")
    assert sum(f.stat().st_size for f in into.iterdir()) < 8 * 1024 * 1024


@pytest.mark.parametrize("kind", ["hls", "dash"])
def test_a_stream_in_pieces_is_stopped_at_the_size_limit(tmp_path, small_limits, kind):
    pytest.importorskip("yt_dlp")

    def big(handler):
        handler.send_response(200)
        handler.send_header("Content-Length", str(1024 * 1024))
        handler.end_headers()
        time.sleep(0.1)
        handler.wfile.write(bytes(1024 * 1024))

    answers = {f"/seg{n}.ts": big for n in range(20)}
    answers["/init.mp4"] = big
    answers["/v.m3u8"] = playlist(20)
    (tmp_path / "v.mpd").write_text(DASH % "".join(f'<SegmentURL media="seg{n}.ts"/>' for n in range(20)))
    with Server(tmp_path, answers) as server:
        fetched(tmp_path, server, "v.m3u8" if kind == "hls" else "v.mpd", "it is over 2 MB")
        quiet_server(server)
        assert len([path for path in server.asked if path.startswith("/seg")]) < 8


def test_a_stream_only_ffmpeg_could_fetch_is_refused_and_ffmpeg_never_connects(tmp_path, clip):
    """yt-dlp would give ffmpeg what its own HLS downloader can't do (here SAMPLE-AES), out of reach of the checks."""
    pytest.importorskip("yt_dlp")
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(clip), "-c", "copy", str(tmp_path / "seg0.ts")], check=True)
    (tmp_path / "key").write_bytes(bytes(16))
    answers = {"/v.m3u8": playlist(2, extra='#EXT-X-KEY:METHOD=SAMPLE-AES,URI="key"\n')}
    with Server(tmp_path, answers) as server:
        fetched(tmp_path, server, "v.m3u8", "needs another program")
        assert not [path for path in server.asked if path.startswith(("/seg", "/key"))]


@pytest.mark.parametrize("kind", ["hls", "dash"])
def test_a_live_stream_is_refused(tmp_path, clip, kind):
    pytest.importorskip("yt_dlp")
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(clip), "-c", "copy", str(tmp_path / "seg0.ts")], check=True)
    mpd = DASH.replace('type="static" mediaPresentationDuration="PT40S"', 'type="dynamic"')
    (tmp_path / "v.mpd").write_text(mpd % '<SegmentURL media="seg0.ts"/>')
    with Server(tmp_path, {"/v.m3u8": playlist(1, ended=False)}) as server:
        into = fetched(tmp_path, server, "v.m3u8" if kind == "hls" else "v.mpd", "the video may be live")
        assert not list(into.iterdir()) and "/seg0.ts" not in server.asked


def test_a_stopped_download_leaves_nothing_in_the_project(tmp_path, small_limits):
    pytest.importorskip("yt_dlp")
    project = tmp_path / "project"
    project.mkdir()
    with Server(tmp_path, {"/v.mp4": endless("video/mp4")}) as server:
        found = style.ensure(project, f"{server.url}/v.mp4", lambda _: None)
    assert found["downloaded"] and "over 2 MB" in found["error"]
    assert sorted(p.name for p in project.iterdir()) == ["style.json"]


def test_a_killed_run_takes_its_download_and_its_folder_with_it(tmp_path):
    pytest.importorskip("yt_dlp")
    project = tmp_path / "project"
    project.mkdir()
    with Server(tmp_path, {"/v.mp4": endless("video/mp4", pause=0.1, block=188)}) as server:
        run = subprocess.Popen([sys.executable, str(SCRIPT_DIR / "style.py"), str(project), f"{server.url}/v.mp4"],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            for _ in range(200):
                if list(project.glob(".reference-*/reference*")):
                    break
                time.sleep(0.05)
            assert list(project.glob(".reference-*/reference*"))
        finally:
            run.kill()   # as a closed terminal does: nothing of style.py's own runs after this
            run.wait()
        for _ in range(100):
            if not list(project.glob(".reference-*")):
                break
            time.sleep(0.05)
        assert not list(project.glob(".reference-*"))
        quiet_server(server)


# ---- what a killed render left behind

def test_old_download_folders_are_removed(tmp_path):
    for name in (".reference-abcd1234", ".reference-empty_00"):
        (tmp_path / name).mkdir()
    (tmp_path / ".reference-abcd1234" / "reference.mp4.part").write_bytes(b"half")
    style.sweep(tmp_path)
    assert not list(tmp_path.iterdir())


def test_only_our_own_unused_folders_are_removed(tmp_path):
    project, elsewhere = tmp_path / "project", tmp_path / "elsewhere"
    project.mkdir()
    elsewhere.mkdir()
    (elsewhere / "reference.mp4").write_text("someone's")
    (project / ".reference-linked00").symlink_to(elsewhere, target_is_directory=True)
    for name, holds in ((".reference-mine1234", "holiday.mp4"), (".reference-notes", "reference.mp4"),
                        (".reference-inuse000", "reference.mp4")):
        (project / name).mkdir()
        (project / name / holds).write_text("kept")
    (project / ".reference-haslink0").mkdir()
    (project / ".reference-haslink0" / "reference.mp4").symlink_to(elsewhere / "reference.mp4")
    lock = os.open(project / ".reference-inuse000", os.O_RDONLY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX)   # a render still running
        style.sweep(project)
    finally:
        os.close(lock)
    assert len(list(project.iterdir())) == 5 and (elsewhere / "reference.mp4").read_text() == "someone's"


def test_the_folder_of_a_download_in_progress_is_locked(tmp_path, clip):
    seen = []

    def fetch(link, into):
        style.sweep(tmp_path)
        seen.append(into.is_dir())
        shutil.copy(clip, into / "reference.mp4")
        return into / "reference.mp4", None

    style.ensure(tmp_path, LINK, lambda _: None, fetch=fetch)
    assert seen == [True] and not list(tmp_path.glob(".reference-*"))


def test_where_there_are_no_locks_or_process_groups_only_links_are_refused(tmp_path, clip, monkeypatch):
    """Windows: a render must still run, and use a reference file."""
    monkeypatch.setattr(style, "fcntl", None)
    shutil.copy(clip, tmp_path / "ref.mp4")
    (tmp_path / ".reference-abcd1234").mkdir()
    style.sweep(tmp_path)
    assert (tmp_path / ".reference-abcd1234").is_dir()   # no telling whether it is in use, so it stays
    assert "error" not in style.ensure(tmp_path, "ref.mp4", lambda _: None)
    assert "Links need macOS or Linux" in style.ensure(tmp_path, LINK, lambda _: None)["error"]


# ---- a link is not let into this computer or the network it is on

def lan_refused(folder: Path, server: Server, link: str) -> str:
    found = style.ensure(folder, link, lambda _: None)
    assert server.asked == [] and "downloaded" not in found
    return found["error"]


@pytest.mark.parametrize("host", ["127.0.0.1", "localhost", "2130706433", "0.0.0.0", "[::1]", "10.1.2.3",
                                  "192.168.1.1", "169.254.169.254"])
def test_a_link_to_this_computer_or_a_private_network_is_not_fetched(tmp_path, monkeypatch, host):
    pytest.importorskip("yt_dlp")
    monkeypatch.delenv(fetch.ALLOW_LOCAL)
    with Server(tmp_path) as server:
        port = server.server.server_address[1]
        error = lan_refused(tmp_path, server, f"http://{host}:{port}/v.mp4")
    assert "this computer or a private network" in error and host.strip("[]") in error


def test_a_redirect_into_a_private_network_is_not_followed(tmp_path, monkeypatch):
    """Here 127.0.0.1 stands for a public server and 127.0.0.2 for a private one."""
    pytest.importorskip("yt_dlp")
    monkeypatch.delenv(fetch.ALLOW_LOCAL)
    monkeypatch.setattr(socket, "getaddrinfo", socket.getaddrinfo)   # put back afterwards
    monkeypatch.setattr(fetch, "_public", lambda address: address == "127.0.0.1")

    def away(handler):
        handler.send_response(302)
        handler.send_header("Location", f"http://127.0.0.2:{handler.server.server_address[1]}/secret.mp4")
        handler.end_headers()

    with Server(tmp_path, {"/v.mp4": away}) as server:
        found = fetch.download(f"{server.url}/v.mp4", tmp_path, 10_000_000, 600, fetch.refuse_private())
    assert found == {"refused": "127.0.0.2"} and "/secret.mp4" not in server.asked


def test_the_name_of_a_folder_is_not_expanded_by_the_downloader(tmp_path, clip, monkeypatch):
    pytest.importorskip("yt_dlp")
    monkeypatch.setenv("CANARY_DIR", "expanded")
    project = tmp_path / "cash $CANARY_DIR %(id)s ~"
    project.mkdir()
    shutil.copy(clip, tmp_path / "v.mp4")
    with Server(tmp_path) as server:
        found = style.ensure(project, f"{server.url}/v.mp4", lambda _: None)
    assert "error" not in found, found
    assert sorted(p.name for p in tmp_path.iterdir()) == sorted([project.name, "v.mp4"])
