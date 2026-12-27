"""pictures.py: a page as it looks, or a free photo, fetched into pictures/. All from a server on this machine, never the internet."""
import io
import json
import stat
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import pictures  # noqa: E402

BUSY = {"error": {"code": "cirrussearch-too-busy-error", "info": "Search is currently too busy. Please try again later."}}


def picture(colour="red", size=(1920, 1280), kind="JPEG", **options) -> bytes:
    data = io.BytesIO()
    Image.new("RGBA" if kind == "PNG" else "RGB", size, colour).save(data, kind, **options)
    return data.getvalue()


def found(index, title, licence, path, width=3000, height=2000, artist='<a href="//x.org/u">Ann &amp; Bo</a>', mime="image/jpeg"):
    return {"title": f"File:{title}", "index": index, "imageinfo": [{
        "width": width, "height": height, "mime": mime, "thumburl": path, "descriptionurl": f"https://commons.wikimedia.org/wiki/File:{index}",
        "extmetadata": {"LicenseShortName": {"value": licence}, "Artist": {"value": artist}}}]}


@pytest.fixture
def server(monkeypatch):
    """A Commons of our own: `answers` are given one after another, the last one again and again; `files` by path."""

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            path = urlsplit(self.path)
            it.asked.append((path.path, parse_qs(path.query), dict(self.headers)))
            if path.path == "/away":
                self.send_response(302)
                self.send_header("Location", "http://localhost:1/x.jpg")
                self.end_headers()
                return
            data = it.files.get(path.path)
            if path.path == "/api":
                data = json.dumps(it.answers.pop(0) if len(it.answers) > 1 else it.answers[0]).encode()
            self.send_response(200 if data is not None else 404)
            self.end_headers()
            self.wfile.write(data or b"")

        def log_message(self, *_):
            pass

    it = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    it.asked, it.files, it.answers = [], {}, [{}]
    it.base = f"http://127.0.0.1:{it.server_port}"
    threading.Thread(target=it.serve_forever, args=(0.02,), daemon=True).start()
    monkeypatch.setattr(pictures, "API", f"{it.base}/api")
    monkeypatch.setattr(pictures, "TRUSTED", (f"{it.base}/",))
    monkeypatch.setattr(pictures, "PAUSES", (0, 0))
    yield it
    it.shutdown()
    it.server_close()


@pytest.fixture
def folder(tmp_path) -> Path:
    (tmp_path / "talk").mkdir()
    return tmp_path / "talk"


def answer(server, *pages):
    server.answers = [{"query": {"pages": list(pages)}}]


def run(folder: Path, *args: str) -> None:
    pictures.main([str(folder), *args])


def refused(folder: Path, *args: str) -> str:
    before = {path: path.read_bytes() for path in folder.rglob("*") if path.is_file()}
    with pytest.raises(SystemExit) as stopped:
        run(folder, *args)
    assert {path: path.read_bytes() for path in folder.rglob("*") if path.is_file()} == before
    return str(stopped.value)


def credits(folder: Path) -> str:
    return (folder / "pictures" / "credits.txt").read_text(encoding="utf-8")


# ---------------------------------------------------------------- a photo

def test_the_first_photo_anyone_may_use_is_kept_under_the_words(server, folder, capsys):
    server.files["/b.jpg"] = picture(exif=b"Exif\0\0II*\0\x08\0\0\0\0\0")
    answer(server, found(3, "Bean.jpg", "CC BY 4.0", f"{server.base}/c.jpg"), found(2, "Espresso machine.jpg", "CC BY 2.0", f"{server.base}/b.jpg"),
           found(1, "First.jpg", "CC BY-SA 4.0", f"{server.base}/a.jpg"))
    run(folder, "--find", "espresso machine")
    path = folder / "pictures" / "espresso-machine.jpg"
    with Image.open(path) as kept:
        assert kept.size == (1920, 1280) and not kept.getexif() and "exif" not in kept.info
    assert credits(folder) == ('espresso-machine.jpg: "Espresso machine" by Ann & Bo, CC BY 2.0, '
                               "https://commons.wikimedia.org/wiki/File:2\n")
    out = capsys.readouterr().out
    assert "pictures/espresso-machine.jpg" in out and "by Ann & Bo" in out and "2. Bean, CC BY 4.0" in out and "First" not in out
    assert 'when "espresso machine" is said' in out
    path_asked, query, headers = server.asked[0]
    assert "espresso machine" in query["gsrsearch"][0] and [each[0] for each in server.asked] == ["/api", "/b.jpg"]
    assert not {"cookie", "referer", "from"} & {name.lower() for name in headers} and headers["User-Agent"] == "picture-search/1.0"


def test_a_name_that_is_never_said_is_told_of(server, folder, capsys):
    answer(server, found(1, "Red.jpg", "CC0", f"{server.base}/a.jpg"))
    server.files["/a.jpg"] = picture()
    run(folder, "--find", "NASA", "--as", "photo 2")
    out = capsys.readouterr().out
    assert "by itself when" not in out and "graphics.py" in out
    run(folder, "--find", "NASA")
    assert (folder / "pictures" / "nasa.jpg").is_file()


def test_another_of_them_can_be_picked_in_its_place(server, folder, capsys):
    server.files.update({"/a.jpg": picture("red"), "/b.png": picture((0, 0, 255, 90), (400, 900), "PNG")})
    answer(server, found(1, "Red.jpg", "CC0", f"{server.base}/a.jpg"),
           found(2, "Blue.png", "Public domain", f"{server.base}/b.png", 900, 900, "<b></b>", "image/png"))
    run(folder, "--find", "Night market", "--as", "night market")
    assert "ask" not in capsys.readouterr().out   # nothing has to be said for this one
    run(folder, "--find", "Night market", "--as", "night market", "--pick", "2")
    # it is see-through, so it is another kind of file: the one before goes, or both would come up
    assert [path.name for path in sorted((folder / "pictures").iterdir())] == ["credits.txt", "night market.png"]
    assert credits(folder) == 'night market.png: "Blue", Public domain, https://commons.wikimedia.org/wiki/File:2\n'
    assert "there are 2" in refused(folder, "--find", "Night market", "--pick", "3")


def test_a_picture_of_the_users_is_never_written_over(server, folder):
    (folder / "pictures").mkdir()
    (folder / "pictures" / "Beans.webp").write_bytes(b"mine")
    answer(server, found(1, "Red.jpg", "CC0", f"{server.base}/a.jpg"))
    assert "Beans.webp" in refused(folder, "--find", "beans") and not server.asked
    (folder / "pictures" / "credits.txt").write_text("someone wrote this\nBeans.webp is mine\n")
    assert "Beans.webp" in refused(folder, "--find", "beans")
    server.files["/a.jpg"] = picture()
    run(folder, "--find", "beans", "--as", "coffee")
    assert credits(folder).startswith("someone wrote this\nBeans.webp is mine\ncoffee.jpg: ")


def test_a_name_in_other_capitals_is_the_same_picture(server, folder):
    server.files.update({"/a.jpg": picture("red"), "/b.jpg": picture("blue")})
    answer(server, found(1, "Red.jpg", "CC0", f"{server.base}/a.jpg"), found(2, "Blue.jpg", "CC0", f"{server.base}/b.jpg"))
    run(folder, "--find", "machine", "--as", "Machine")
    run(folder, "--find", "machine", "--pick", "2")
    names = sorted(path.name for path in (folder / "pictures").iterdir())
    assert names == ["credits.txt", "machine.jpg"] and credits(folder).startswith('machine.jpg: "Blue"')
    assert credits(folder).count("\n") == 1


def test_a_list_of_whose_they_are_that_cannot_be_read_is_left_alone(server, folder):
    (folder / "pictures").mkdir()
    (folder / "pictures" / "credits.txt").write_bytes(b"caf\xe9.jpg: mine\n")
    assert "credits.txt" in refused(folder, "--find", "machine") and not server.asked


@pytest.mark.parametrize("kind", ["jpg", "png"])
def test_the_users_own_in_place_of_one_from_here_is_theirs(server, folder, kind):
    data = picture() if kind == "jpg" else picture((0, 0, 255, 90), kind="PNG")
    server.files["/a"] = data
    answer(server, found(1, "Red.jpg", "CC0", f"{server.base}/a"))
    run(folder, "--find", "machine")
    run(folder, "--find", "machine")   # one from here makes way
    mine = folder / "pictures" / f"machine.{kind}"
    Image.new("RGB", (900, 900), "green").save(mine)   # its line in credits.txt is still there
    before, asked = mine.read_bytes(), len(server.asked)
    assert "--as" in refused(folder, "--find", "machine")
    assert mine.read_bytes() == before and len(server.asked) == asked


def test_photos_that_cannot_be_used_are_left_out(server, folder):
    answer(server, found(1, "a", "CC BY-SA 4.0", "x"), found(2, "b", "GFDL", "x"), found(3, "c", "CC BY-NC 2.0", "x"),
           found(4, "d", "CC0", "x", 300, 200), found(5, "e", "CC0", "x", mime="image/svg+xml"), {"title": "File:f"},
           found(6, "g", "CC BY 4.0", "https://elsewhere.org/x.jpg"))
    assert "other words" in refused(folder, "--find", "beans")
    server.answers = [{"batchcomplete": True}]   # nothing found at all
    assert "other words" in refused(folder, "--find", "beans")


def test_when_the_search_is_busy_it_is_asked_again_and_not_for_ever(server, folder):
    server.files["/a.jpg"] = picture()
    server.answers = [BUSY, {"query": {"pages": [found(1, "Red.jpg", "CC0", f"{server.base}/a.jpg")]}}]
    run(folder, "--find", "beans")
    server.asked.clear()
    server.answers = [BUSY]
    assert "too busy" in refused(folder, "--find", "beans") and len(server.asked) == 3


@pytest.mark.parametrize("data, why", [(b"<html>", "not a picture"), (None, "404"), (picture(size=(9000, 9000)), "too large")])
def test_what_is_not_a_picture_is_not_kept(server, folder, data, why):
    if data:
        server.files["/a.jpg"] = data
    answer(server, found(1, "Red.jpg", "CC0", f"{server.base}/a.jpg"))
    assert why in refused(folder, "--find", "beans")
    assert not [path for path in folder.rglob("*") if path.is_file()]


def test_nothing_is_fetched_from_anywhere_else(server, folder, monkeypatch):
    answer(server, found(1, "Red.jpg", "CC0", f"{server.base}/away"))
    assert "localhost" in refused(folder, "--find", "beans")
    monkeypatch.setattr(pictures, "LIMIT", 1000)
    server.files["/a.jpg"] = picture()
    answer(server, found(1, "Red.jpg", "CC0", f"{server.base}/a.jpg"))
    assert "bigger" in refused(folder, "--find", "beans")


def test_a_link_in_place_of_the_folder_is_refused(server, folder, tmp_path):
    (tmp_path / "outside").mkdir()
    (folder / "pictures").symlink_to(tmp_path / "outside")
    assert "is a link" in refused(folder, "--find", "beans") and not server.asked


@pytest.mark.parametrize("name", ["", " ", "../x", "a/b", ".hidden", "a\nb", "x" * 80, "credits.txt"])
def test_a_name_that_is_no_name_is_refused(server, folder, name):
    assert "name" in refused(folder, "--find", "beans", "--as", name) and not server.asked


# ---------------------------------------------------------------- a page

class Browser:
    """Something in Chrome's place, that notes what it was asked and does as it is told."""

    def __init__(self, folder: Path) -> None:
        self.program, self.notes, self.orders = folder / "chrome", folder / "asked.json", folder / "orders.txt"
        self.does("opens")
        self.program.write_text(f"""#!{sys.executable}
import json, sys, time
from pathlib import Path
from PIL import Image
args = sys.argv[1:]
Path({str(self.notes)!r}).write_text(json.dumps(args))
does = Path({str(self.orders)!r}).read_text()
profile = Path(next(arg for arg in args if arg.startswith("--user-data-dir="))[16:])
(profile / "Default").mkdir()
if does == "hangs":
    time.sleep(60)
if does == "opens":
    out = next(arg for arg in args if arg.startswith("--screenshot="))[13:]
    Image.new("RGB", (1600, 1160), "white").save(out)
    print("<html><head><title>Figma &amp; friends\\x1b[2J</title></head></html>")
""")
        self.program.chmod(self.program.stat().st_mode | stat.S_IXUSR)

    def does(self, what: str) -> None:
        self.orders.write_text(what)

    def asked(self):
        return json.loads(self.notes.read_text()) if self.notes.exists() else None


@pytest.fixture
def chrome(tmp_path, monkeypatch) -> Browser:
    it = Browser(tmp_path)
    monkeypatch.setattr(pictures, "CHROMES", (str(it.program),))
    return it


def test_a_page_is_kept_as_it_looks_under_its_name(folder, chrome, capsys):
    run(folder, "--page", "https://www.figma.com/pricing?x=1")
    with Image.open(folder / "pictures" / "figma.png") as kept:
        assert kept.size == (1600, 1160)
    args = chrome.asked()
    profile = next(arg for arg in args if arg.startswith("--user-data-dir="))[16:]
    assert args[-1] == "https://www.figma.com/pricing?x=1" and "--headless=new" in args
    assert not Path(profile).exists() and "Google" not in profile   # a new one, and gone after
    assert credits(folder).startswith("figma.png: https://www.figma.com/pricing?x=1, ")
    out = capsys.readouterr().out
    assert '"Figma & friends[2J"' in out and "pictures/figma.png" in out


def test_a_tall_one_fills_a_tall_frame(folder, chrome):
    run(folder, "--page", "figma.com", "--tall", "--as", "the app")
    assert (folder / "pictures" / "the app.png").is_file()
    assert chrome.asked()[-1] == "https://figma.com" and "--window-size=540,960" in chrome.asked()


@pytest.mark.parametrize("url, name", [
    ("https://news.ycombinator.com/item?id=1", "ycombinator"), ("https://www.bbc.co.uk/news", "bbc"), ("http://localhost:5173/", "localhost"),
    ("http://127.0.0.1:8000/x", "page"), ("https://bücher.example/", "bücher")])
def test_a_page_is_named_after_who_it_is_of(url, name):
    assert pictures.named_after(url) == name


@pytest.mark.parametrize("url", ["file:///etc/passwd", "javascript:alert(1)", "chrome://settings", "https://", "https://me:secret@x.org/",
                                 "--utility", "https://x.org/a b", "https://x.org/\n", "ftp://x.org", "data:text/html,x", "x" * 3000])
def test_what_is_not_the_address_of_a_page_is_refused(folder, chrome, url):
    assert "address" in refused(folder, f"--page={url}")
    assert chrome.asked() is None


def test_a_page_that_does_not_open_leaves_nothing(folder, chrome, monkeypatch):
    chrome.does("nothing")
    assert "could not be opened" in refused(folder, "--page", "https://x.org")
    chrome.does("hangs")
    monkeypatch.setattr(pictures, "PATIENCE", 0.5)
    began = time.time()
    assert "could not be opened" in refused(folder, "--page", "https://x.org") and time.time() - began < 10
    monkeypatch.setattr(pictures, "CHROMES", ("/nowhere/chrome",))
    assert "Chrome" in refused(folder, "--page", "https://x.org")


def test_a_page_in_the_real_browser(folder, server):
    if pictures.chrome() is None:
        pytest.skip("no Chrome here")
    server.files["/"] = b"<title>Mine</title><body style='margin:0;background:#00ff00'><script>setTimeout(()=>document.body.style.background='#ff0000',900)</script>"
    run(folder, "--page", f"{server.base}/")
    with Image.open(folder / "pictures" / "page.png") as kept:
        assert kept.size == (1600, 1160) and kept.convert("RGB").getpixel((800, 1100)) == (255, 0, 0)   # as it is after a moment


def test_one_of_the_two_is_asked_for(folder, capsys):
    for args in ((), ("--page", "https://x.org", "--find", "beans"), ("--find", "  ")):
        refused(folder, *args)
    assert "--find" in capsys.readouterr().err
