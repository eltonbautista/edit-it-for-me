"""
hdr.py - the colours of an HDR clip, which is what most phones film, made into those of an ordinary picture.

ffmpeg does that by itself only when it was built with zscale, which the usual ones are not, and without it a blue wall
turns purple and skin green. So it is worked out here for a grid of colours, as a table for the lut3d filter that every
ffmpeg has. The look is the one reel_maker.py has with zscale: the light as it is on a screen of 1000 nits, with Hable's
curve to fit it into what an ordinary one shows.
"""
from typing import Callable, Dict, Sequence

import numpy as np

SIZE = 33        # colours each way in the table; lut3d works out the ones between them
PEAK = 1000.0    # nits
BRIGHTNESS = (0.2627, 0.6780, 0.0593)   # what red, green and blue add to it in bt2020, the colours of HDR
TO_BT709 = ((1.6605, -0.5876, -0.0728), (-0.1246, 1.1329, -0.0083), (-0.0182, -0.1006, 1.1187))


def _sum(light: np.ndarray, weights: Sequence[float]) -> np.ndarray:
    return (light * np.array(weights)).sum(axis=-1)


def _hlg(signal: np.ndarray) -> np.ndarray:
    """ARIB STD-B67 (iPhones) keeps the light that was filmed; a screen adds contrast to it, more the brighter it can be."""
    filmed = np.where(signal <= 0.5, signal ** 2 / 3, (np.exp((signal - 0.55991073) / 0.17883277) + 0.28466892) / 12)
    return PEAK * filmed * _sum(filmed, BRIGHTNESS)[..., None] ** 0.2


def _pq(signal: np.ndarray) -> np.ndarray:
    """SMPTE ST 2084 (HDR10, and Dolby Vision on it) keeps the light of the screen."""
    root = signal ** (32 / 2523)
    return 10000 * (np.maximum(root - 3424 / 4096, 0) / (2413 / 128 - 2392 / 128 * root)) ** (16384 / 2610)


# what ffprobe calls a clip's transfer -> the light on the screen, in nits, for signals from 0 to 1: red, green and blue last
NITS: Dict[str, Callable[[np.ndarray], np.ndarray]] = {"arib-std-b67": _hlg, "smpte2084": _pq}


def _hable(light: np.ndarray) -> np.ndarray:
    return (light * (0.15 * light + 0.05) + 0.004) / (light * (0.15 * light + 0.5) + 0.06) - 0.02 / 0.3


def ordinary(signal: np.ndarray, transfer: str) -> np.ndarray:
    """The bt709 colours, from 0 to 1, to show for these signals."""
    nits = NITS[transfer](signal) / 100
    light = np.stack([_sum(nits, row) for row in TO_BT709], axis=-1)
    # by the brightest of the three, so that the colour stays what it is
    most = np.maximum(light.max(axis=-1, keepdims=True), 1e-6)
    light = np.clip(light * _hable(most) / _hable(np.array(PEAK / 100)) / most, 0, 1)
    return np.where(light < 0.018, 4.5 * light, 1.099 * light ** 0.45 - 0.099)


def table(transfer: str) -> str:
    """The .cube file of a clip's transfer."""
    steps = np.linspace(0, 1, SIZE)
    blue, green, red = np.meshgrid(steps, steps, steps, indexing="ij")   # red changes from line to line
    rows = ordinary(np.stack([red, green, blue], axis=-1), transfer).reshape(-1, 3)
    return f"LUT_3D_SIZE {SIZE}\n" + "".join(f"{r:.5f} {g:.5f} {b:.5f}\n" for r, g, b in rows.tolist())
