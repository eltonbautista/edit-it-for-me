#!/usr/bin/env python3
"""
pictures.py - a picture to show in a video, fetched when someone asks for it: a page as it looks, or a free photo.

  python3 pictures.py FOLDER --page https://www.figma.com   what the page looks like (--tall for one that fills a tall
                                                            frame, to go behind whoever talks)
  python3 pictures.py FOLDER --find "espresso machine"      a photo of that from Wikimedia Commons (--pick 3 for the
                                                            third of those it lists)

It is kept in FOLDER/pictures/ under the name of the page or the words, or the one given with --as. By its name it comes
up when that is said (popups.py), and graphics.py puts it on any other words. Look at it first: a page may have opened
with a notice over it, and a photo may be of something else.

Nothing runs this by itself. A page is opened by the Chrome that is installed, with no window, and with a new, empty
profile that is deleted after: it is not told who is asking. For a photo, the words and nothing else are sent to
commons.wikimedia.org. Only photos are taken that ask for nothing, or for their maker to be named; pictures/credits.txt
says whose they are.
"""
import argparse
import html
import http.client
import io
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import List, Optional, Sequence

sys.path.insert(0, str(Path(__file__).resolve().parent))
import reel  # noqa: E402

if __name__ == "__main__":
    reel.use_project_python(__file__)   # before the imports below, which need what is in .venv

from PIL import Image, PngImagePlugin  # noqa: E402

import ideas  # noqa: E402
import media  # noqa: E402
import settings  # noqa: E402
from popups import PICTURES  # noqa: E402
from render import replacing  # noqa: E402

CREDITS = f"{PICTURES}/credits.txt"
NOTE = "fetched by pictures.py"   # in a picture's file, under "comment". One without it is someone's own, and is never written over
NAME_CHARS = 60
LARGEST = 2160            # pixels, the longer side of a photo that is kept

API = "https://commons.wikimedia.org/w/api.php"
TRUSTED = ("https://commons.wikimedia.org/", "https://upload.wikimedia.org/", "https://thumb.wikimedia.org/")   # and no other
AGENT = "picture-search/1.0"
LIMIT = 40_000_000        # bytes of a photo, or an answer
PAUSES = (5, 15)          # seconds before asking again, when the search is busy
LISTED = 8                # photos named, of those found
SMALLEST = 800            # pixels, the longer side
FREE = re.compile(r"CC0|CC BY \d|Public domain|PDM|No restrictions")   # how the name of a licence begins; not BY-SA or NC
NO_NAME = re.compile(r"CC0|Public domain|PDM|No restrictions")         # those that don't ask for the maker's name

CHROMES = tuple(f"{home}/Applications/{name}.app/Contents/MacOS/{name}" for name in
                ("Google Chrome", "Chromium", "Microsoft Edge", "Brave Browser") for home in ("", str(Path.home())))
ELSEWHERE = ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser")
PATIENCE = 60             # seconds for a page to open
WAITS = 8000              # its own milliseconds, in which what comes in late does; they pass faster
SIZES = {False: (640, 464, 2.5), True: (540, 960, 2)}   # of the window, and how finely: --tall or not. Narrow: large letters
SECOND_LEVEL = {"ac", "co", "com", "edu", "gov", "net", "org"}   # "bbc.co.uk" is bbc's


@dataclass(frozen=True)
class Photo:
    title: str
    by: str
    licence: str
    page: str
    url: str

    @property
    def credit(self) -> str:
        by = f" by {self.by}" if self.by else ""
        return f'"{self.title}"{by}, {self.licence}, {self.page}'


# ---------------------------------------------------------------- where it goes

def _check_name(name: str) -> str:
    """A name for the picture, without its ending. Stops on one that is no plain file name."""
    fine = (name.strip() and len(name) <= NAME_CHARS and not name.startswith(".")
            and all(ch in " -_.&+'" or unicodedata.category(ch)[0] in "LMN" for ch in name))
    if not fine or settings.name_key(name) in ("credits", "credits.txt"):
        raise SystemExit(f'"{name}" can\'t be the picture\'s name: use letters, digits, spaces, - and _, {NAME_CHARS} at most')
    return name.strip()


def _credits(folder: Path) -> List[str]:
    path = settings.own_file(folder, CREDITS)
    try:
        return path.read_text(encoding="utf-8").splitlines() if path.is_file() else []
    except UnicodeDecodeError:
        raise SystemExit(f"{CREDITS} can't be read: it is not UTF-8 text")


def _taken(folder: Path, name: str) -> List[Path]:
    """The pictures there are under this name, whatever their kind: they would come up at the same words."""
    root = settings.own_folder(folder, PICTURES)
    return [path for path in sorted(root.iterdir()) if path.suffix.lower() in media.PICTURE_SUFFIXES
            and settings.name_key(path.stem) == settings.name_key(name)] if root.is_dir() else []


def _from_here(path: Path) -> bool:
    try:
        with Image.open(path, formats=media.PICTURE_FORMATS) as image:
            return not path.is_symlink() and image.info.get("comment") in (NOTE, NOTE.encode())
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError):
        return False


def _check_free(folder: Path, name: str) -> None:
    """Stops if there is a picture under this name that did not come from here."""
    _credits(folder)   # and if whose they are can't be kept
    for path in _taken(folder, name):
        if not _from_here(path):
            raise SystemExit(f"{PICTURES}/{path.name} is there already, and is not from here. Give another name with --as")


def _keep(folder: Path, name: str, image: Image.Image, whose: str, letters: bool = False) -> str:
    """
    Writes the picture, in place of the one from here that had its name, and whose it is. One with `letters` to read is
    kept exactly. Returns its name in the folder.
    """
    see_through = image.mode == "RGBA" and image.getextrema()[3][0] < 255
    path = settings.own_folder(folder, PICTURES) / f"{name}{'.png' if see_through or letters else '.jpg'}"
    before = _taken(folder, name)
    path.parent.mkdir(exist_ok=True)
    with replacing(path) as part:
        if path.suffix == ".png":
            note = PngImagePlugin.PngInfo()
            note.add_text("comment", NOTE)
            (image if see_through else image.convert("RGB")).save(part, optimize=True, pnginfo=note)
        else:
            image.convert("RGB").save(part, quality=90, optimize=True, comment=NOTE)
        for other in before:   # now, as "Figma.png" and "figma.png" are one file on a Mac
            other.unlink()
    gone = tuple(f"{one.name}: " for one in (path, *before))
    lines = [line for line in _credits(folder) if not line.startswith(gone)]
    with replacing(folder / CREDITS) as part:
        part.write_text("\n".join([*lines, f"{path.name}: {whose}"]) + "\n", encoding="utf-8")
    return f"{PICTURES}/{path.name}"


# ---------------------------------------------------------------- a photo

def _check_address(url: str) -> None:
    if not url.startswith(TRUSTED):
        raise ValueError(f"{url} is not at Wikimedia Commons")


class _Redirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        _check_address(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _get(url: str) -> bytes:
    _check_address(url)
    with urllib.request.build_opener(_Redirects).open(urllib.request.Request(url, headers={"User-Agent": AGENT}), timeout=60) as response:
        data = response.read(LIMIT + 1)
    if len(data) > LIMIT:
        raise ValueError("it is far bigger than it should be")
    return data


def _text(value: object, longest: int = 100) -> str:
    """What a page of Commons says of a photo, without the links in it."""
    plain = settings.printable(html.unescape(re.sub(r"<[^>]*>", "", value if isinstance(value, str) else "")))
    return plain if len(plain) <= longest else plain[:longest - 1].rstrip() + "…"


def _photo(page: dict) -> Optional[Photo]:
    """One of the photos found, or None when it can't be used."""
    try:
        info = page["imageinfo"][0]
        about = {key: value.get("value") for key, value in info["extmetadata"].items()}
        licence = _text(about.get("LicenseShortName"))
        if not (FREE.match(licence) and info["mime"] in ("image/jpeg", "image/png") and max(info["width"], info["height"]) >= SMALLEST
                and info["thumburl"].startswith(TRUSTED) and info["descriptionurl"].startswith("https://commons.wikimedia.org/")):
            return None
        title = _text(re.sub(r"^File:|\.\w{3,4}$", "", page["title"]))
        return Photo(title, _text(about.get("Artist")), licence, info["descriptionurl"], info["thumburl"])
    except (KeyError, IndexError, TypeError, AttributeError):
        return None


def search(words: str) -> List[Photo]:
    """Photos of what these words say that may be used in a video, the best first."""
    asked = {"action": "query", "format": "json", "formatversion": "2", "generator": "search", "gsrnamespace": "6", "gsrlimit": "50",
             "gsrsearch": f"{words} filetype:bitmap", "prop": "imageinfo", "iiprop": "url|extmetadata|mime|size",
             "iiurlwidth": "1600", "iiextmetadatafilter": "LicenseShortName|Artist"}
    for pause in (0, *PAUSES):
        time.sleep(pause)
        try:
            data = json.loads(_get(f"{API}?{urllib.parse.urlencode(asked)}"))
            if "error" not in data:
                pages = data.get("query", {}).get("pages", [])
                return [photo for photo in map(_photo, sorted(pages, key=lambda page: page.get("index", 0))) if photo]
        except (OSError, ValueError, http.client.HTTPException, AttributeError, TypeError) as err:
            raise SystemExit(f"Wikimedia Commons could not be asked: {err}")
    raise SystemExit("The search of Wikimedia Commons is too busy just now. Try again in a few minutes.")


def find(folder: Path, words: str, name: str, pick: int) -> None:
    photos = search(words)
    if not photos:
        raise SystemExit("No photo of that may be used freely. Try other words: fewer, or what is in the picture.")
    if pick > len(photos):
        raise SystemExit(f"--pick {pick}: there are {len(photos)}")
    photo = photos[pick - 1]
    try:
        image = media.picture(io.BytesIO(_get(photo.url)))
    except ValueError as err:
        raise SystemExit(f"What came for {photo.title} {err}")
    except (OSError, http.client.HTTPException) as err:
        raise SystemExit(f"{photo.title} could not be fetched: {err}")
    image.thumbnail((LARGEST, LARGEST))
    print(f"Kept {_keep(folder, name, image, photo.credit)}: {photo.title}")
    if not NO_NAME.match(photo.licence):
        print(f"Its maker asks to be named, so put this in the post: Photo: {photo.credit}")
    if len(photos) > 1:
        print("Others, for --pick:")
        for n, other in enumerate(photos[:max(LISTED, pick)], 1):
            if n != pick:
                print(f"  {n}. {other.title}, {other.licence}")


# ---------------------------------------------------------------- a page

def chrome() -> Optional[str]:
    """The installed browser that can take a picture of a page."""
    return next((path for path in CHROMES if os.access(path, os.X_OK)), None) or next(filter(None, map(shutil.which, ELSEWHERE)), None)


def address(text: str) -> str:
    """The address of a page as it was typed. Stops on anything else a browser would open."""
    url = text if "://" in text or ":" in text.split("/")[0].split(".")[0] else f"https://{text}"
    try:
        parts = urllib.parse.urlsplit(url)
        fine = (parts.scheme in ("http", "https") and bool(parts.hostname) and "@" not in parts.netloc and parts.port != 0
                and len(url) <= 2000 and not text.startswith("-") and not any(ch.isspace() or ch < " " for ch in url))
    except ValueError:
        fine = False
    if not fine:
        raise SystemExit(f'"{settings.shown(text)[:200]}" is not the address of a page: it begins with https:// or http://')
    return url


def named_after(url: str) -> str:
    """Who a page is of: "figma" for www.figma.com."""
    host = urllib.parse.urlsplit(url).hostname or ""
    labels = [label for label in host.split(".") if label]
    if all(label.isdigit() for label in labels) or ":" in host:
        return "page"
    if len(labels) > 1:
        labels.pop()
    if len(labels) > 1 and labels[-1] in SECOND_LEVEL:
        labels.pop()
    return labels[-1]


def _shot(program: str, url: str, tall: bool, work: Path) -> Optional[str]:
    """Takes the picture into work/page.png, and returns the page's own title. None when it did not open."""
    width, height, finely = SIZES[tall]
    (work / "profile").mkdir()
    command = [program, "--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync",
               "--mute-audio", "--hide-scrollbars", f"--user-data-dir={work / 'profile'}", f"--window-size={width},{height}",
               f"--force-device-scale-factor={finely}", f"--virtual-time-budget={WAITS}", f"--screenshot={work / 'page.png'}",
               "--dump-dom", url]   # with --dump-dom, nothing at all comes of a page that can't be reached
    with open(work / "page.html", "wb") as out:
        running = subprocess.Popen(command, stdout=out, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, start_new_session=True)
        try:
            running.wait(PATIENCE)
        except subprocess.TimeoutExpired:
            return None
        finally:   # it starts others, which are to end with it
            try:
                os.killpg(running.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
            running.wait()
    if not (work / "page.png").is_file():
        return None
    with open(work / "page.html", encoding="utf-8", errors="replace") as page:
        title = re.search(r"<title[^>]*>(.*?)</title>", page.read(LIMIT), re.S | re.I)
    return _text(title[1]) if title else ""


def page(folder: Path, url: str, name: str, tall: bool) -> None:
    program = chrome()
    if program is None:
        raise SystemExit("Google Chrome is not installed, and it is what takes a picture of a page")
    work = Path(tempfile.mkdtemp())
    try:
        title = _shot(program, url, tall, work)
        if title is None:
            raise SystemExit(f"{url} could not be opened")
        image = media.picture(work / "page.png")
    except ValueError as err:
        raise SystemExit(f"The picture of {url} {err}")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    kept = _keep(folder, name, image, f"{url}, {date.today().isoformat()}", letters=True)
    print(f'Kept {kept}: "{title}"' if title else f"Kept {kept}")


def main(argv: Optional[Sequence[str]] = None) -> None:
    p = argparse.ArgumentParser(description="Fetches a picture for a video: a page as it looks, or a free photo.")
    p.add_argument("folder", type=Path, help="the project folder")
    what = p.add_mutually_exclusive_group(required=True)
    what.add_argument("--page", metavar="ADDRESS", help="what this page looks like")
    what.add_argument("--find", metavar="WORDS", help="a photo of this from Wikimedia Commons")
    p.add_argument("--as", dest="name", metavar="NAME", help="the picture's name, without .png: it comes up when that is said")
    p.add_argument("--tall", action="store_true", help="a page that fills a tall frame")
    p.add_argument("--pick", type=int, default=1, metavar="N", help="the photo of this number, not the first")
    args = p.parse_args(argv)
    if not args.folder.is_dir():
        sys.exit(f"{args.folder} is not a folder")
    folder = args.folder.resolve()
    try:
        if args.pick < 1:
            raise SystemExit("--pick counts from 1")
        words = " ".join((args.find or "").split())
        if args.find is not None and not words:
            raise SystemExit("--find needs words")
        url = address(args.page) if args.page is not None else ""
        plain = re.sub(r"[^\w']+", "-", words.lower())[:NAME_CHARS].strip("-_") or "photo"
        name = _check_name(args.name if args.name is not None else named_after(url) if url else plain)
        _check_free(folder, name)
        if url:
            page(folder, url, name, args.tall)
        else:
            find(folder, words, name, args.pick)
        if ideas.names_of(f"{name}.png"):
            print(f'It comes up by itself when "{re.sub("[-_]+", " ", name)}" is said, if the look has graphics. '
                  "graphics.py puts it on other words.")
        else:
            print("Put it on what is said with graphics.py, or give it a name with --as to have it come up by itself.")
        print("Look at it before you use it.")
    except OSError as err:
        sys.exit(settings.no_codes(str(err)))
    except SystemExit as err:
        sys.exit(settings.no_codes(err.code) if isinstance(err.code, str) else err.code)


if __name__ == "__main__":
    main()
