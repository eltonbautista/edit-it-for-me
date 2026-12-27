"""
places.py - where things go on the reel's frame: a picture in the corner, a popup, and the pictures of several cameras.

All in the reel's pixels. src/core/layers.ts places the first two the same way for the app's preview, pinned by
tests/layers_cases.json: change them together.
"""
import math
from dataclasses import dataclass
from typing import Sequence, Tuple

CORNER = 0.3          # a corner picture is at most this share of the frame's width, and of its height
CORNER_MARGIN = 0.04  # from the right and the bottom: a share of the width
CORNER_GAP = 0.01     # between it and the text it keeps above: a share of the short side
WIDE = 1.2            # a frame this much wider than it is high has room beside whoever talks
# where a popup goes, by its spot: left, top, right and bottom in hundredths of a tall or square frame, then of a wide one
POPUPS = {"top": ((8, 9, 92, 43), (25, 6, 75, 48)), "low": ((10, 47, 90, 68), (25, 48, 75, 80)),
          "left": ((5, 10, 55, 44), (4, 12, 42, 78)), "right": ((45, 10, 95, 44), (58, 12, 96, 78))}
POPUP_GROWS = 3       # times its own size at most: more is a blur
POPUP_LEAST = 0.1     # of the frame's height: where the text beside it would leave less than this, it goes over the text


@dataclass(frozen=True)
class Format:
    width: int
    height: int
    fps: int


def round_half_up(x: float) -> int:
    """Halves go up, including ones that floating point puts a hair under the half."""
    return math.floor(x + 0.5 + 1e-6)


def corner_box(fmt: Format, width: float, height: float,
               avoid: Sequence[Tuple[int, int, int]] = ()) -> Tuple[int, int, int, int]:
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


def popup_box(fmt: Format, width: float, height: float, spot: str,
              avoid: Sequence[Tuple[int, int, int]] = ()) -> Tuple[int, int, int, int]:
    """
    (x, y, width, height) of a popup of this shape: fitted into the part of the frame its spot has, less the text that
    is drawn there. src/core/layers.ts does the same.
    """
    left, top, right, bottom = POPUPS[spot][fmt.width >= WIDE * fmt.height]
    x, end_x = fmt.width * left / 100, fmt.width * right / 100
    y, end_y = fmt.height * top / 100, fmt.height * bottom / 100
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
    scale = min((end_x - x) / width, (end_y - y) / height, POPUP_GROWS)
    w, h = (max(2, round_half_up(side * scale / 2) * 2) for side in (width, height))
    return (round_half_up((x + (end_x - x - w) / 2) / 2) * 2, round_half_up((y + (end_y - y - h) / 2) / 2) * 2, w, h)


def panel_box(fmt: Format, rect: Tuple[float, float, float, float],
              avoid: Sequence[Tuple[int, int, int]] = ()) -> Tuple[int, int, int, int]:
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
