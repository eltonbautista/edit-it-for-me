"""
places.py - where things go on the reel's frame: a picture in the corner, a popup, whoever talks in front of a picture,
and the pictures of several cameras.

All in the reel's pixels. src/core/layers.ts places the first two the same way for the app's preview, pinned by
tests/layers_cases.json: change them together.
"""
import math
from dataclasses import dataclass
from typing import Optional, Sequence, Tuple

Box = Tuple[int, int, int, int]   # x, y, width, height

CORNER = 0.3          # a corner picture is at most this share of the frame's width, and of its height
CORNER_MARGIN = 0.04  # from the right and the bottom: a share of the width
CORNER_GAP = 0.01     # between it and the text it keeps above: a share of the short side
WIDE = 1.2            # a frame this much wider than it is high has room beside whoever talks
# where a popup goes, by its spot: left, top, right and bottom in hundredths of a tall or square frame, then of a wide one
POPUPS = {"top": ((8, 9, 92, 43), (25, 6, 75, 48)), "low": ((8, 50, 92, 72), (25, 48, 75, 80)),
          "left": ((5, 10, 55, 44), (4, 12, 42, 78)), "right": ((45, 10, 95, 44), (58, 12, 96, 78))}
POPUP_GROWS = 3       # times its own size at most: more is a blur
POPUP_LEAST = 0.1     # of the frame's height: where the text beside it would leave less than this, it goes over the text
# The part of the frame a picture behind whoever talks has to itself, by where they stand; as POPUPS. None: there is no
# such part, and it fills the frame.
BEHIND = {"right": ((6, 7, 94, 43), (4, 8, 54, 78)), "left": ((6, 7, 94, 43), (46, 8, 96, 78)),
          "middle": ((6, 7, 94, 43), None)}
SAME_SHAPE = 1.15     # a picture this near the frame's shape fills it too: hardly any of it is lost
# how large whoever talks is in front of one, at most: shares of the width and the height of a tall frame, then a wide one
STANDS = ((0.66, 0.56), (0.44, 0.86))
# How far down a tall frame their head is where the footage has too little of them to reach the bottom of it. They stay
# at the bottom when that puts it only this much lower.
LIFTED, HARDLY = 0.47, 0.06
STAND_GROWS = 1.5     # times the size at which the footage would fill the frame, at most: more is a blur
STAND_OUT = 0.02      # so much of the width is the side they stand at out of the frame
AT_EDGE = 0.02        # someone this near an edge of the footage, as a share of it, is cut off there
# how much of them fades out, sideways and up and down, along an edge of the footage that shows: where it cuts them off,
FADES = (0.06, 0.06, 0.06, 0.14)
FADE = 0.03           # and where only a hand gets that far now and then


@dataclass(frozen=True)
class Format:
    width: int
    height: int
    fps: int


@dataclass(frozen=True)
class Place:
    """Where the whole picture of some footage goes for whoever is in it to stand at a spot. Much of it may be outside."""
    x: int
    y: int
    width: int
    height: int
    fades: Tuple[int, int, int, int]   # how far in from its left, top, right and bottom they fade out; 0: it isn't seen


def is_wide(fmt: Format) -> bool:
    return fmt.width >= WIDE * fmt.height


def round_half_up(x: float) -> int:
    """Halves go up, including ones that floating point puts a hair under the half."""
    return math.floor(x + 0.5 + 1e-6)


def on_frame(fmt: Format, footage: Tuple[int, int], box: Tuple[float, float, float, float],
             fit: str) -> Tuple[float, float, float, float]:
    """
    Where something that is here in footage of this size (left, top, right, bottom, 0 to 1) is in the frame: the footage
    fills it ("crop") or is all in it ("blur").
    """
    across, down = footage[0] / fmt.width, footage[1] / fmt.height
    scale = 1 / (min if fit == "crop" else max)(across, down)
    sizes = across * scale, down * scale
    left, top, right, bottom = (min(1.0, max(0.0, 0.5 + (side - 0.5) * sizes[n % 2])) for n, side in enumerate(box))
    return left, top, right, bottom


def corner_box(fmt: Format, width: float, height: float, avoid: Sequence[Tuple[int, int, int]] = ()) -> Box:
    """
    (x, y, width, height) of a corner picture of this shape: at the bottom right, or as far up from there as it takes
    to clear the strips in `avoid`, where captions and lower thirds are drawn. A strip starts at the left, so one that
    ends before the picture does is beside it and not in its way. src/core/layers.ts does the same.
    """
    scale = min(fmt.width * CORNER / width, fmt.height * CORNER / height)
    w, h = (max(2, round_half_up(side * scale / 2) * 2) for side in (width, height))
    margin = round_half_up(fmt.width * CORNER_MARGIN)
    gap = round_half_up(min(fmt.width, fmt.height) * CORNER_GAP)
    bottom = fmt.height - margin
    left = (fmt.width - margin - w) // 2 * 2
    for top, end, right in sorted(avoid, reverse=True):   # the lowest first
        if right + gap > left and bottom > top and bottom - h < end:
            bottom = top - gap
    return left, max(margin, bottom - h) // 2 * 2, w, h


def part(fmt: Format, hundredths: Tuple[int, int, int, int]) -> Tuple[float, float, float, float]:
    """Left, top, right and bottom of a part of the frame."""
    left, top, right, bottom = hundredths
    return fmt.width * left / 100, fmt.height * top / 100, fmt.width * right / 100, fmt.height * bottom / 100


def _middle_of(x: float, y: float, end_x: float, end_y: float, width: float, height: float) -> Box:
    """Something of this shape as large as it can be between these, but not much larger than it is."""
    scale = min((end_x - x) / width, (end_y - y) / height, POPUP_GROWS)
    w, h = (max(2, round_half_up(side * scale / 2) * 2) for side in (width, height))
    return (round_half_up((x + (end_x - x - w) / 2) / 2) * 2, round_half_up((y + (end_y - y - h) / 2) / 2) * 2, w, h)


def popup_box(fmt: Format, width: float, height: float, spot: str,
              avoid: Sequence[Tuple[int, int, int]] = ()) -> Box:
    """
    (x, y, width, height) of a popup of this shape: fitted into the part of the frame its spot has, less the text that
    is drawn there. src/core/layers.ts does the same.
    """
    x, y, end_x, end_y = part(fmt, POPUPS[spot][is_wide(fmt)])
    gap = min(fmt.width, fmt.height) * CORNER_GAP
    space = (y, end_y)
    for begin, end, reach in avoid:
        if reach <= x or end + gap <= y or begin - gap >= end_y:
            continue
        if begin + end < y + end_y:
            y = end + gap
        else:
            end_y = begin - gap
    if end_y - y < POPUP_LEAST * fmt.height:
        y, end_y = space
    return _middle_of(x, y, end_x, end_y, width, height)


def behind_box(fmt: Format, width: float, height: float, spot: str) -> Optional[Box]:
    """(x, y, width, height) of a picture of this shape behind someone standing at `spot`; None: it fills the frame."""
    own = BEHIND.get(spot, (None, None))[is_wide(fmt)]
    alike = (width * fmt.height) / (height * fmt.width)
    if own is None or 1 / SAME_SHAPE <= alike <= SAME_SHAPE:
        return None
    return _middle_of(*part(fmt, own), width, height)


def stand(fmt: Format, footage: Tuple[int, int], person: Tuple[float, float, float, float], spot: str) -> Place:
    """
    Where footage of this size goes for the person in it (left, top, right, bottom, 0 to 1) to stand at `spot`: "right",
    "left" or "middle". They are as large, and as far down, at each of them.
    """
    left, top, right, bottom = person
    wide = is_wide(fmt)
    scale = min(STANDS[wide][0] * fmt.width / ((right - left) * footage[0]),
                STANDS[wide][1] * fmt.height / ((bottom - top) * footage[1]),
                STAND_GROWS * max(fmt.width / footage[0], fmt.height / footage[1]))
    w, h = (max(2, round_half_up(side * scale / 2) * 2) for side in footage)
    across, down = (right - left) * w, (bottom - top) * h
    begins = {"right": fmt.width * (1 + STAND_OUT) - across, "left": -fmt.width * STAND_OUT,
              "middle": (fmt.width - across) / 2}[spot]
    head = fmt.height - down
    cut = (left < AT_EDGE, top < AT_EDGE, right > 1 - AT_EDGE, bottom > 1 - AT_EDGE)
    if cut[3] and not wide and head > (LIFTED + HARDLY) * fmt.height:
        head = LIFTED * fmt.height
    x = round_half_up((begins - left * w) / 2) * 2
    y = math.ceil((head - top * h) / 2) * 2   # never a hair above the bottom of the frame
    seen = (x > 0, y > 0, x + w < fmt.width, y + h < fmt.height)
    fades = tuple(round_half_up(size * (most if off else FADE)) if edge else 0
                  for edge, off, most, size in zip(seen, cut, FADES, (across, down, across, down)))
    return Place(x, y, w, h, fades)


def panel_box(fmt: Format, rect: Tuple[float, float, float, float],
              avoid: Sequence[Tuple[int, int, int]] = ()) -> Box:
    """
    (x, y, width, height) of a panel. A corner one is placed and kept clear of text like corner B-roll. It has the
    frame's shape, but is square in a tall reel: a tall one can't fit under the captions, and would go up over the face.
    """
    x, y, across, down = rect
    if across < 1 and down < 1 and x and y:
        return corner_box(fmt, fmt.width, min(fmt.width, fmt.height), avoid)
    left, top = round_half_up(x * fmt.width / 2) * 2, round_half_up(y * fmt.height / 2) * 2
    return (left, top, round_half_up((x + across) * fmt.width / 2) * 2 - left,
            round_half_up((y + down) * fmt.height / 2) * 2 - top)
