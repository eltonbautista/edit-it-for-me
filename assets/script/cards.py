"""
cards.py - graphics made of a few words: a number, a list, a quote, a chat.

A card is {"look": ..., "lines": [...]} on a B-roll layer in layers.json, written by popups.py, Claude or the app. The
render draws it at the reel's own size: a popup as a small card, and one behind whoever talks as a whole frame, with
the words in the part of it that they leave free.

What the lines are, by look:
  number   the number, what of
  words    what was said, a line for each part of it; the last has a marker over it
  list     its title, then the things in it. An empty one is still to come, and has its place
  versus   the one, the other
  steps    one thing after the other
  quote    what was said, by whom
  chat     what is asked, what is answered
  search   what is looked for
  emoji    the emoji, a word or two under it
"""
import hashlib
import posixpath
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Dict, List, Optional, Sequence, Tuple

from PIL import Image, ImageDraw, ImageFilter, PngImagePlugin

import lettering
import settings
from places import BEHIND, POPUPS, Box, Format, is_wide, part
from render import NIGHT, PAPER, replacing, rounded

LOOKS = ("number", "words", "list", "versus", "steps", "quote", "chat", "search", "emoji")
MAX_LINES = 8
MAX_CHARS = 100   # of a line
SPOT = {"popup": "top", "behind": "right"}   # when a layer does not say, as in layers.SPOTS
FOLDER = "graphics"   # in the project folder: the drawings of the main video, which the app shows
VERSION = 1       # raise when cards are drawn differently, so they are drawn again
# in a drawing's file: what it was made from. A picture without it is someone's own, and is never written over
NOTE = "edit-it-for-me card"

INK, GREY, FAINT, WHITE = "#15171C", "#6B7079", "#DDE0E6", "#FFFFFF"
PALE, SLATE = "#A9AFBA", "#262A33"   # grey words and a box, at night
AT_NIGHT = ("number", "quote", "chat")
EDGE = 0.06       # round the words of a popup: a share of its width
ROWS = 7          # of a list, or steps: more would be too small to read
LOW = 45          # units: a sheet that is not as high as this has little room, as under the chin of whoever talks
ALONE = ((8, 24, 92, 64), (18, 14, 82, 80))   # where the words are on a card with nobody in front, as in places.POPUPS


def problem(card: object) -> Optional[str]:
    """What is wrong with a card, or None. cardProblem in src/store/parse.ts refuses the same ones."""
    if not isinstance(card, dict):
        return '"card" must be an object, or null'
    if card.get("look") not in LOOKS:
        return f'"look" of "card" must be one of {", ".join(LOOKS)}'
    lines = card.get("lines")
    if not (isinstance(lines, list) and 0 < len(lines) <= MAX_LINES
            and all(isinstance(line, str) and len(line) <= MAX_CHARS for line in lines)
            and any(line.strip() for line in lines)):
        return f'"lines" of "card" must be 1 to {MAX_LINES} lines of at most {MAX_CHARS} characters, not all empty'
    return None


# ---------------------------------------------------------------- shapes

def _light(colour: str) -> float:
    """How light a colour looks, 0 to 1 (WCAG's relative luminance)."""
    parts = [int(colour[at:at + 2], 16) / 255 for at in (1, 3, 5)]
    r, g, b = (part / 12.92 if part <= 0.04045 else ((part + 0.055) / 1.055) ** 2.4 for part in parts)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def _contrast(one: str, other: str) -> float:
    low, high = sorted((_light(one), _light(other)))
    return (high + 0.05) / (low + 0.05)


def _on(colour: str) -> str:
    """What to write in on this colour."""
    return max((INK, WHITE), key=lambda ink: _contrast(ink, colour))


@dataclass
class Sheet:
    """What a card is drawn on, from its top left corner at (0, 0). What hangs over an edge of it is not lost."""
    width: int           # that the card's words may take, in pixels
    height: int
    unit: float          # about a hundredth of the width, which everything is measured in
    accent: str          # the project's highlight colour
    night: bool

    def __post_init__(self) -> None:
        self.margin = round(7 * self.unit)
        self.image = Image.new("RGBA", (self.width + 2 * self.margin, self.height + 2 * self.margin))

    @property
    def ink(self) -> str:
        return WHITE if self.night else INK

    @property
    def bright(self) -> str:
        """The highlight colour, for words: not where it could hardly be read."""
        return self.accent if _contrast(self.accent, NIGHT if self.night else PAPER) >= 3 else self.ink

    def box(self, x: float, y: float, width: float, height: float, radius: float, fill: str, lifted: bool = False) -> None:
        """A box with round corners; `lifted` puts a soft shadow under it."""
        w, h = max(1, round(width)), max(1, round(height))
        mask = rounded(w, h, min(radius, w / 2, h / 2))
        at = round(x) + self.margin, round(y) + self.margin
        if lifted:
            shade = Image.new("L", self.image.size)
            shade.paste(mask, (at[0], at[1] + round(self.unit * 0.6)))
            shadow = Image.new("RGBA", self.image.size)
            shadow.putalpha(shade.filter(ImageFilter.GaussianBlur(self.unit * 1.2)).point(lambda value: value * 0.16))
            self.image.alpha_composite(shadow)
        shape = Image.new("RGBA", self.image.size)
        shape.paste(Image.new("RGBA", (w, h), fill), at, mask)
        self.image.alpha_composite(shape)

    def line(self, points: Sequence[Tuple[float, float]], width: float, fill: str) -> None:
        """Drawn four times as large, for Pillow's own lines are jagged."""
        fine = Image.new("RGBA", (self.image.width * 4, self.image.height * 4))
        ImageDraw.Draw(fine).line([((x + self.margin) * 4, (y + self.margin) * 4) for x, y in points], fill=fill,
                                  width=round(width * 4), joint="curve")
        self.image.alpha_composite(fine.resize(self.image.size, Image.LANCZOS))

    def fit(self, text: str, weight: str, width: float, height: float, most: float, lines: int = 1) -> lettering.Block:
        """`most` in units, the rest in pixels."""
        return lettering.fit(text, weight, width, height, most * self.unit, lines)

    def write(self, block: lettering.Block, x: float, y: float, fill: str, middle: bool = False) -> None:
        block.write(self.image, x + self.margin, y + self.margin, fill, middle)

    def within(self, block: lettering.Block, x: float, y: float, width: float, height: float, fill: str) -> None:
        """A text in the middle of a space."""
        self.write(block, x + width / 2, y + (height - block.height) / 2, fill, middle=True)


# ---------------------------------------------------------------- the looks: each draws from the top, and says how far down

def _said(lines: Sequence[str]) -> List[str]:
    return [line for line in lines if line]


def _number(s: Sheet, lines: Sequence[str]) -> float:
    u, w = s.unit, s.width
    number, label = [*_said(lines), ""][:2]
    big = s.fit(number, "heavy", w * 0.96, s.height * (0.54 if label else 0.8), 50)
    s.write(big, w / 2, 0, s.bright, middle=True)
    if not label:
        return big.height
    y = big.height + 7 * u
    under = s.fit(label, "bold", w * 0.94, s.height - y, 8.5, 2)
    s.write(under, w / 2, y, s.ink, middle=True)
    return y + under.height


def _words(s: Sheet, lines: Sequence[str]) -> float:
    u, w = s.unit, s.width
    said = _said(lines)
    size = min(s.fit(line, "heavy", w * 0.92, s.height, 15, 3).size for line in said)   # one for all
    while True:
        blocks = [lettering.fit(line, "heavy", w * 0.92, s.height, size, 3 if len(said) == 1 else 2) for line in said]
        gap = 0.66 * size
        high = sum(block.height for block in blocks) + gap * (len(blocks) - 1) + 5 * u
        if high <= s.height or size <= 2 * u:
            break
        size = int(size * 0.95)
    y = 2.5 * u
    for n, block in enumerate(blocks):
        rows = [(text, y + row * block.size * lettering.LINE) for row, text in enumerate(block.lines)]
        # the last line has a marker over it, or the last row of the only one
        marked = (rows if len(said) > 1 else rows[-1:]) if n == len(said) - 1 else []
        for text, top in marked:
            across = block.face.length(text, block.size)
            s.box((w - across) / 2 - 2 * u, top - 0.2 * block.size, across + 4 * u, 1.14 * block.size, 1.4 * u, s.accent)
        for text, top in rows:
            s.write(lettering.Block(block.face, block.size, (text,)), w / 2, top,
                    _on(s.accent) if (text, top) in marked else s.ink, middle=True)
        y += block.height + gap
    return high


def _list(s: Sheet, lines: Sequence[str]) -> float:
    u, w = s.unit, s.width
    title, items = lines[0], list(lines[1:1 + ROWS])
    low = s.height < LOW * u     # with little height there is a smaller title, and the things are in two columns
    across = 2 if len(items) > (3 if low else 5) else 1
    x, y = w * 0.02, 0.0
    if title:
        head = s.fit(title, "heavy", w * 0.96, s.height * 0.3, 7 if low else 10, 1 if low else 2)
        s.write(head, x, 0, s.ink)
        y = head.height + (4 if low else 6) * u
    down = -(-len(items) // across)
    row, column = min(13 * u, (s.height - y) / max(1, down)), (w * 0.98 - x + 3 * u) / across
    said = [n for n, item in enumerate(items) if item]
    badge = min(8.6 * u, row * 0.76)
    for n, item in enumerate(items):
        newest = bool(said) and n == said[-1]
        left, middle = x + n % across * column, y + (n // across + 0.5) * row
        fill, ink = (s.accent, _on(s.accent)) if newest else (INK, WHITE) if item else (FAINT, GREY)
        s.box(left, middle - badge / 2, badge, badge, badge, fill)
        s.within(s.fit(str(n + 1), "heavy", badge, badge, badge / u * 0.55), left, middle - badge / 2, badge, badge, ink)
        begin, room = left + badge + 3 * u, column - badge - 6 * u
        if item:
            text = s.fit(item, "bold", room, row * 0.84, row / u * 0.52, 2)
            s.write(text, begin, middle - text.height / 2, s.ink)
        else:   # still to come
            s.box(begin, middle - 0.9 * u, room * (0.4 + 0.1 * (n % 3)), 1.8 * u, u, FAINT)
    return y + down * row


def _versus(s: Sheet, lines: Sequence[str]) -> float:
    u, w = s.unit, s.width
    gap, high, r = 2.4 * u, min(44 * u, s.height), 6.6 * u
    each = (w - gap) / 2
    free = each - (r - gap / 2)   # of the sign in the middle
    both, space = [*lines, ""][:2], (free - 6 * u, high - 8 * u)
    size = min(s.fit(line, "heavy", *space, 10.5, 3).size for line in both)
    for n, (line, fill) in enumerate(zip(both, (INK, s.accent))):
        s.box(n * (each + gap), 0, each, high, 3 * u, fill, lifted=True)
        s.within(lettering.fit(line, "heavy", *space, size, 3), n * (w - free), 0, free, high, _on(fill))
    s.box(w / 2 - r, high / 2 - r, 2 * r, 2 * r, r, PAPER)
    s.box(w / 2 - r + u, high / 2 - r + u, 2 * (r - u), 2 * (r - u), r, WHITE)
    s.within(s.fit("VS", "heavy", 2 * r, 2 * r, 5.4), w / 2 - r, high / 2 - r, 2 * r, 2 * r, INK)
    return high


def _arrow(s: Sheet, x: float, y: float, across: float, down: float) -> None:
    """From (x, y) to the right or down, as far as it says."""
    wide, head = 1.1 * s.unit, 2.5 * s.unit
    end_x, end_y = x + across, y + down
    s.line([(x, y), (end_x - (wide if across else 0), end_y - (wide if down else 0))], wide, s.ink)
    sides = [(end_x - head, end_y - head), (end_x - head, end_y + head) if across else (end_x + head, end_y - head)]
    s.line([sides[0], (end_x, end_y), sides[1]], wide, s.ink)


def _steps(s: Sheet, lines: Sequence[str]) -> float:
    """One above the other, or two beside each other when their words can be as large there."""
    u, w = s.unit, s.width
    said = _said(lines)[:ROWS]
    gap = min(8.5 * u, 0.16 * s.height)
    high = min(17 * u, (s.height - gap * (len(said) - 1)) / len(said))

    def largest(width: float, height: float, most: float, rows: int) -> int:
        return min(s.fit(line, "heavy", width - 6 * u, height * 0.8, most, rows).size for line in said)

    size, rows = largest(w * 0.88, high, min(7.5, high / u * 0.5), 2), 2
    if len(said) == 2:
        across, tall = (w - 15 * u) / 2, min(34 * u, s.height)
        other = largest(across, tall, 9.0, 3)
        if other >= size:
            return _two_steps(s, said, across, tall, other)
    for n, line in enumerate(said):
        y = n * (high + gap)
        fill = s.accent if n and n == len(said) - 1 else WHITE
        s.box(w * 0.06, y, w * 0.88, high, 3 * u, fill, lifted=True)
        s.within(lettering.fit(line, "heavy", w * 0.88 - 6 * u, high * 0.8, size, rows), w * 0.06, y, w * 0.88, high, _on(fill))
        if n:   # from the one before
            _arrow(s, w / 2, y - gap + 1.6 * u, 0, gap - 3.2 * u)
    return len(said) * (high + gap) - gap


def _two_steps(s: Sheet, said: Sequence[str], width: float, high: float, size: int) -> float:
    u = s.unit
    for n, (line, fill) in enumerate(zip(said, (WHITE, s.accent))):
        x = n * (s.width - width)
        s.box(x, 0, width, high, 3 * u, fill, lifted=True)
        s.within(lettering.fit(line, "heavy", width - 6 * u, high * 0.8, size, 3), x, 0, width, high, _on(fill))
    _arrow(s, width + 3.4 * u, high / 2, s.width - 2 * width - 6.8 * u, 0)
    return high


def _quote(s: Sheet, lines: Sequence[str]) -> float:
    u, w = s.unit, s.width
    text, by = [*_said(lines), ""][:2]
    s.write(s.fit("\u201c", "heavy", w, s.height, 34), 0, 0, s.bright)
    y = 16.5 * u      # the mark hangs from the top of its line
    said = s.fit(text, "bold", w * 0.96, s.height - y - (9 * u if by else 0), 9.5, 5)
    s.write(said, w * 0.01, y, s.ink)
    y += said.height
    if by:
        name = s.fit(by, "bold", w * 0.85, 6 * u, 5.2)
        y += 6 * u
        s.box(w * 0.01, y + name.height / 2 - 0.4 * u, 6 * u, 0.8 * u, 0.4 * u, s.bright)
        s.write(name, w * 0.01 + 8.5 * u, y, PALE)
        y += name.height
    return y + u


def _bubble(s: Sheet, text: str, y: float, room: float, mine: bool) -> float:
    """What someone wrote, at their side of a chat. Without words they are still writing."""
    u, w = s.unit, s.width
    pad, r = 4.4 * u, 4.5 * u
    fill = s.accent if mine else SLATE
    words = s.fit(text, "medium", w * 0.88 - 2 * pad, room - 2 * pad, 7.6, 5) if text else None
    across, high = (words.width, words.height) if words else (12.4 * u, 1.5 * u)
    across, high = across + 2 * pad, high + 2 * pad
    x = w - across if mine else 0
    s.box(x, y, across, high, r, fill)
    s.box(x + across - r if mine else x, y + high - r, r, r, 1.2 * u, fill)   # the corner at their side is sharper
    if words:
        s.write(words, x + pad, y + pad, _on(fill))
    for n in range(0 if words else 3):
        s.box(x + pad + 4.8 * n * u, y + high / 2 - 1.4 * u, 2.8 * u, 2.8 * u, 1.4 * u, PALE)
    return y + high


def _chat(s: Sheet, lines: Sequence[str]) -> float:
    asked, answered = lines[0], lines[1] if len(lines) > 1 else ""
    y = _bubble(s, asked, 0, s.height * 0.62, True) + 4 * s.unit if asked else 0
    return _bubble(s, answered, y, s.height - y, False)


def _search(s: Sheet, lines: Sequence[str]) -> float:
    u, w = s.unit, s.width
    high = 15 * u
    s.box(w * 0.01, 0, w * 0.98, high, high / 2, WHITE, lifted=True)
    r, x, y = 2.9 * u, 8 * u, high / 2 - 0.5 * u   # a magnifying glass
    s.line([(x + 0.7 * r, y + 0.7 * r), (x + 1.55 * r, y + 1.55 * r)], 1.2 * u, GREY)
    s.box(x - r, y - r, 2 * r, 2 * r, r, GREY)
    s.box(x - r + 0.9 * u, y - r + 0.9 * u, 2 * r - 1.8 * u, 2 * r - 1.8 * u, r, WHITE)
    text = s.fit(" ".join(_said(lines)), "medium", w * 0.95 - 15 * u, high, 6.8)
    s.write(text, 14.5 * u, (high - text.height) / 2, INK)
    s.box(15.3 * u + text.width, high / 2 - 3.6 * u, 0.5 * u, 7.2 * u, 0.2 * u, INK)
    y = high + 6.5 * u
    for n, share in enumerate((0.42, 0.86, 0.74)):   # what was found
        s.box(w * 0.05, y, w * share, 2.6 * u if n else 3.4 * u, 1.2 * u, FAINT if n else s.accent)
        y += 5 * u if n else 6 * u
    return y - 2 * u


def _emoji(s: Sheet, lines: Sequence[str]) -> float:
    u, w = s.unit, s.width
    label = " ".join(_said(lines[1:]))
    high = min(40 * u, s.height * (0.64 if label else 0.94))
    size = round(high / lettering.EMOJI_HIGH)
    sign = lettering.fit(lines[0], "heavy", w, 2 * s.height, size)
    s.within(sign, 0, 0, w, high, s.ink)
    if not label:
        return high
    y = high + 6 * u
    under = s.fit(label, "heavy", w * 0.94, s.height - y, 10, 2)
    s.write(under, w / 2, y, s.ink, middle=True)
    return y + under.height


DRAWN: Dict[str, Callable[[Sheet, Sequence[str]], float]] = {
    "number": _number, "words": _words, "list": _list, "versus": _versus, "steps": _steps, "quote": _quote, "chat": _chat,
    "search": _search, "emoji": _emoji}


# ---------------------------------------------------------------- the picture

def _space(placement: str, spot: str, fmt: Format) -> Box:
    """The part of the frame a card's words may take. One in the corner is a popup made smaller."""
    wide = is_wide(fmt)
    if placement == "full":
        found = ALONE[wide]
    elif placement == "behind":   # the same where the picture has no part of its own: some of it is behind them
        found = BEHIND.get(spot, BEHIND["right"])[wide] or BEHIND["right"][wide]
    else:
        found = POPUPS[spot if placement == "popup" else "top"][wide]
    left, top, right, bottom = part(fmt, found)
    return round(left), round(top), round(right - left), round(bottom - top)


def _dots(size: Tuple[int, int], unit: float, night: bool) -> Image.Image:
    """A frame of plain colour with a faint pattern, so that it looks like something and not like nothing."""
    image = Image.new("RGBA", size, NIGHT if night else PAPER)
    step, r = max(6, round(4.6 * unit)), max(1, round(0.32 * unit))
    tile = Image.new("RGBA", (step, step), NIGHT if night else PAPER)
    dot = Image.new("RGBA", (2 * r, 2 * r), "#23262F" if night else "#E4E1D9")
    tile.paste(dot, (step // 2 - r, step // 2 - r), rounded(2 * r, 2 * r, r))
    for y in range(0, size[1], step):
        for x in range(0, size[0], step):
            image.paste(tile, (x, y))
    return image


def _lay(under: Image.Image, over: Image.Image, x: int, y: int) -> None:
    """One picture on another, whatever sticks out of it left off."""
    whole = Image.new("RGBA", under.size)
    whole.paste(over, (x, y))
    under.alpha_composite(whole)


def picture(card: dict, placement: str, spot: str, fmt: Format, accent: str) -> Image.Image:
    """
    A card as it goes on the reel: a popup, as wide as its place and as high as it has to be, or a whole frame.
    """
    look, lines = card["look"], [settings.printable(line) for line in card["lines"]]
    x, y, width, height = _space(placement, spot, fmt)
    popup, night = placement in ("popup", "corner"), look in AT_NIGHT
    unit = min(width / 100, height / (52 if popup else 72))   # a popup is no higher than it has to be, so may be drawn larger
    edge = round(EDGE * width) if popup else 0
    sheet = Sheet(width - 2 * edge, height - 2 * edge, unit, accent, night)
    tall = min(sheet.height, max(1, round(DRAWN[look](sheet, lines)))) if any(lines) else 1   # none that can be drawn
    if popup:
        sticker = look == "emoji" and not any(lines[1:])   # needs no card under it
        out = Image.new("RGBA", (width, tall + 2 * edge), None if sticker else NIGHT if night else PAPER)
        _lay(out, sheet.image, edge - sheet.margin, edge - sheet.margin)
        return out
    out = _dots((fmt.width, fmt.height), unit, night)
    _lay(out, sheet.image, x - sheet.margin, y + (height - tall) // 2 - sheet.margin)
    return out


# ---------------------------------------------------------------- the files

def _made_from(path: Path) -> Optional[str]:
    """What the drawing in a file was made from; None: it is not one of ours."""
    try:
        with Image.open(path, formats=("PNG",)) as image:   # only what comes before the picture itself is read
            return image.info.get(NOTE)
    except (OSError, ValueError, SyntaxError):
        return None


def name_for(ident: str) -> str:
    """The file, from the project folder, that the main video's drawing for a layer of this id goes into."""
    return f"{FOLDER}/card-{hashlib.sha1(ident.encode('utf-8', 'surrogatepass')).hexdigest()[:12]}.png"


def sweep(folder: Path, found: Sequence[dict]) -> None:
    """Deletes the main video's drawings that none of these layers shows. A picture that is not one of ours stays."""
    shown = {posixpath.normpath(layer["media"]) for layer in found if layer["kind"] == "media"}
    for path in settings.own_folder(folder, FOLDER).glob("card-*.png"):
        if f"{FOLDER}/{path.name}" not in shown and not path.is_symlink() and _made_from(path) is not None:
            path.unlink()


def _may_write(folder: Path, name: str) -> Optional[Path]:
    """The file a layer names for its card, unless that would be written over something else than a drawing of ours."""
    path = Path(posixpath.normpath(name))
    if path.parts[0] != FOLDER or path.suffix.lower() != ".png":
        return None
    path = settings.own_folder(folder, FOLDER) / path.relative_to(FOLDER)
    return None if path.is_symlink() or path.exists() and _made_from(path) is None else path


def drawn(found: Sequence[dict], folder: Path, own: Path, fmt: Format, accent: str, main: bool) -> List[dict]:
    """
    The layers, the card of each drawn, and its file in "media". The drawings of the main video are where its layers
    say, for the app shows them from there. A short may be of another shape, and has its own in `own`, its cache; there
    go those too whose name is taken by a picture that is not a drawing of ours.
    """
    out = []
    for layer in found:
        if layer["kind"] != "media" or not layer.get("card"):
            out.append(layer)
            continue
        card, placement, spot = layer["card"], layer["placement"], layer.get("spot") or SPOT.get(layer["placement"], "")
        made_of = (VERSION, card["look"], card["lines"], placement, _space(placement, spot, fmt), (fmt.width, fmt.height), accent)
        made_from = hashlib.sha1(repr(made_of).encode("utf-8", "surrogatepass")).hexdigest()
        path = _may_write(folder, layer["media"]) if main else None
        path = path or own / f"card-{made_from}.png"
        if _made_from(path) != made_from:
            path.parent.mkdir(parents=True, exist_ok=True)
            note = PngImagePlugin.PngInfo()
            note.add_text(NOTE, made_from)
            with replacing(path) as part_of_it:
                picture(card, placement, spot, fmt, accent).save(part_of_it, pnginfo=note, compress_level=3)
        out.append({**layer, "media": path.relative_to(folder).as_posix()})
    return out
