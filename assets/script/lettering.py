"""
lettering.py - words as part of a picture: in a font that has their letters, the emoji among them in colour, and broken
into lines that fit.
"""
import unicodedata
from dataclasses import dataclass
from functools import lru_cache, partial
from typing import Callable, List, Optional, Sequence, Tuple, Union

from PIL import Image, ImageDraw, ImageFont

import captions

AVENIR = "/System/Library/Fonts/Avenir Next.ttc"
WEIGHTS = {"heavy": 8, "bold": 0, "medium": 5}   # which of its fonts
EMOJI = "/System/Library/Fonts/Apple Color Emoji.ttc"
DRAWN = 160          # pixels: the largest pictures in it. It can't be asked for a size between the few it has
EMOJI_WIDE = 1.2     # an emoji in a line of text: how wide it and the space round it are, as a share of the letters' size
EMOJI_HIGH = 1.05    # and how high it is
CAPITAL = 0.71       # how high a capital letter is, as a share of the size
LINE = 1.14          # from one line to the next
SMALLEST = 0.35      # letters shrink to this share of the size asked for; past that, words are broken and cut off
JOINER = "\u200d"    # makes one emoji of two


def _part_of_another(ch: str) -> bool:
    """Skin colours, and signs that say how the one before is drawn: they are not drawn by themselves."""
    return ch in "\ufe0e\ufe0f\u20e3" or "\U0001f3fb" <= ch <= "\U0001f3ff"


@lru_cache(maxsize=None)
def emoji(ch: str) -> Optional[Image.Image]:
    """The picture a character stands for; None when it is a letter or sign, or there is no picture of it here."""
    if unicodedata.category(ch) != "So" or captions.has_letters(ch, (AVENIR, WEIGHTS["bold"])):
        return None
    try:
        font = ImageFont.truetype(EMOJI, DRAWN)
    except OSError:
        return None
    image = Image.new("RGBA", (DRAWN, DRAWN))
    ImageDraw.Draw(image).text((0, 0), ch, font=font, embedded_color=True)
    box = image.getbbox()
    return image.crop(box) if box else None


def _runs(text: str) -> List[Union[str, Image.Image]]:
    """The text as stretches of letters and single emoji, in order. Of two emoji joined into one, the first."""
    out: List[Union[str, Image.Image]] = []
    joined = False
    for ch in text:
        after = bool(out) and not isinstance(out[-1], str)   # an emoji
        if ch == JOINER and after:
            joined = True
            continue
        if joined or _part_of_another(ch) or "\U0001f1e6" <= ch <= "\U0001f1ff":   # the letters that make a flag
            joined = False
            continue
        picture = emoji(ch)
        if picture:
            out.append(picture)
        elif out and isinstance(out[-1], str):
            out[-1] += ch
        else:
            out.append(ch)
    return out


def has_emoji(text: str) -> bool:
    return any(not isinstance(run, str) for run in _runs(text))


@dataclass(frozen=True)
class Face:
    """What a text is written with, at any size: one font for all its letters."""
    font: Callable[[int], ImageFont.FreeTypeFont]

    def length(self, line: str, size: int) -> float:
        font = self.font(size)
        return sum(font.getlength(run) if isinstance(run, str) else EMOJI_WIDE * size for run in _runs(line))

    def write(self, image: Image.Image, x: float, base: float, line: str, size: int, fill: object, stroke: int = 0,
              stroke_fill: object = None) -> None:
        """One line on an image, its letters standing on `base`."""
        font, draw = self.font(size), ImageDraw.Draw(image)
        for run in _runs(line):
            if isinstance(run, str):
                draw.text((x, base), run, font=font, fill=fill, anchor="ls", stroke_width=stroke, stroke_fill=stroke_fill)
                x += font.getlength(run)
            else:
                scale = EMOJI_HIGH * size / max(run.size)
                small = run.resize((max(1, round(run.width * scale)), max(1, round(run.height * scale))), Image.LANCZOS)
                at = round(x + (EMOJI_WIDE * size - small.width) / 2), round(base - (CAPITAL * size + small.height) / 2)
                over = Image.new("RGBA", image.size)
                over.paste(small, at)
                image.alpha_composite(over)
                x += EMOJI_WIDE * size


@lru_cache(maxsize=256)
def _font(find: Callable[[int], ImageFont.FreeTypeFont], size: int) -> ImageFont.FreeTypeFont:
    return find(size)


def face(text: str, weight: str = "bold") -> Face:
    """The font for a text: Avenir Next where it is here and has every letter, else the captions' own choice."""
    letters = "".join(run for run in _runs(text) if isinstance(run, str))
    find = captions.find_face(letters, (AVENIR, WEIGHTS[weight]))
    return Face(lambda size: _font(find, size))


@dataclass(frozen=True)
class Block:
    """A text broken into lines, at the size it fits at."""
    face: Face
    size: int
    lines: Tuple[str, ...]

    @property
    def width(self) -> float:
        return max((self.face.length(line, self.size) for line in self.lines), default=0)

    @property
    def height(self) -> int:
        """From the top of the first line's capitals to where the last line stands; what hangs below is not counted."""
        return round(self.size * (CAPITAL + LINE * (len(self.lines) - 1)))

    def write(self, image: Image.Image, x: float, y: float, fill: object, middle: bool = False) -> None:
        """With its top left corner at (x, y), or, with `middle`, each line centred on x."""
        for n, line in enumerate(self.lines):
            begin = x - self.face.length(line, self.size) / 2 if middle else x
            self.face.write(image, begin, y + self.size * (CAPITAL + LINE * n), line, self.size, fill)


def _words(text: str) -> List[Tuple[str, bool]]:
    """What a line may be broken between, each with whether a space goes before it. Some scripts have no spaces."""
    out: List[Tuple[str, bool]] = []
    for word in text.split():
        spaced = True
        for ch in word:
            if spaced or captions.separator(out[-1][0], ch) == "":
                out.append((ch, spaced))
            else:
                out[-1] = (out[-1][0] + ch, out[-1][1])
            spaced = False
    return out


def _broken(words: Sequence[Tuple[str, bool]], measure: Callable[[str], float], width: float) -> List[str]:
    """As many words on each line as fit. A word that is too long has a line to itself."""
    lines, reached = [""], 0.0
    for word, spaced in words:
        own, between = measure(word), measure(" ") if spaced else 0
        if lines[-1] and reached + between + own > width:
            lines.append(word)
            reached = own
        else:
            lines[-1] += (" " if spaced and lines[-1] else "") + word
            reached += own + (between if reached else 0)
    return lines


def fit(text: str, weight: str, width: float, height: float, most: float, lines: int = 1) -> Block:
    """
    A text as large as it can be in this space, up to `most`, in no more than so many lines of about one length. What
    does not even fit when it is small is broken in the middle of a word, and cut short.
    """
    chosen = face(text, weight)
    words = _words(text)
    size = max(1, round(most))
    least = max(1, round(most * SMALLEST))
    while True:
        measure = lru_cache(maxsize=None)(partial(chosen.length, size=size))
        found = _broken(words, measure, width)
        tall = size * (CAPITAL + LINE * (len(found) - 1))
        if len(found) <= lines and tall <= height and max(map(measure, found)) <= width:
            break
        if size <= least:
            return Block(chosen, size, tuple(_cut(text, measure, width, _room(size, height, lines))))
        size = max(least, min(size - 1, int(size * 0.95)))
    low, high = max(map(measure, (word for word, _ in words)), default=0), width
    for _ in range(8 if len(found) > 1 else 0):   # the narrowest that takes no more lines: they are about as long, then
        middle = (low + high) / 2
        if len(_broken(words, measure, middle)) == len(found):
            high = middle
        else:
            low = middle
    return Block(chosen, size, tuple(_broken(words, measure, high)))


def _room(size: int, height: float, lines: int) -> int:
    return max(1, min(lines, int((height / size - CAPITAL) / LINE) + 1))


def _cut(text: str, measure: Callable[[str], float], width: float, lines: int) -> List[str]:
    """The text broken wherever a line is full, and ended with "…" where there is more of it than room."""
    out = [""]
    for ch in " ".join(text.split()):
        if out[-1] and measure(out[-1] + ch) > width:
            if len(out) == lines:
                while out[-1] and measure(out[-1] + "…") > width:
                    out[-1] = out[-1][:-1]
                out[-1] = out[-1].rstrip() + "…"
                break
            out.append(ch.strip())
        else:
            out[-1] += ch
    return out
