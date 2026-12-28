"""HDR clips, which is what most phones film, brought down to the colours of an ordinary picture."""
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import hdr  # noqa: E402
from render import Format, Insert, Shot, render_picture  # noqa: E402

HLG, PQ = "arib-std-b67", "smpte2084"
FMT = Format(320, 180, 30)
# Bars of a picture, as signals from 0 to 1, and as they are to be in the reel. The last two are the same red and skin in
# both: (190, 40, 40) and (194, 150, 130) of an ordinary picture, with its white at 203 nits
BARS = {
    HLG: [((0.5, 0.5, 0.5), (104, 104, 104)), ((0.75, 0.75, 0.75), (182, 182, 182)),
          ((0.585, 0.227, 0.150), (141, 9, 9)), ((0.613, 0.530, 0.450), (144, 103, 85))],
    PQ: [((0.38, 0.38, 0.38), (73, 73, 73)), ((0.58, 0.58, 0.58), (182, 182, 182)),
         ((0.464, 0.293, 0.232), (141, 9, 9)), ((0.494, 0.458, 0.426), (144, 103, 85))],
}


@pytest.mark.parametrize("transfer, signal, nits", [
    # ITU-R BT.2408, table 1: a grey card and the white of an ordinary picture; and what the top is for either
    (HLG, 0.38, 26), (HLG, 0.75, 203), (HLG, 1.0, 1000),
    (PQ, 0.38, 26), (PQ, 0.58, 203), (PQ, 0.7518, 1000), (PQ, 1.0, 10000),
])
def test_how_bright_a_signal_is(transfer, signal, nits):
    assert hdr.NITS[transfer](np.array([[signal] * 3]))[0] == pytest.approx([nits] * 3, rel=0.03)


@pytest.mark.parametrize("transfer", [HLG, PQ])
def test_the_table_goes_from_black_to_white_and_greys_stay_grey(transfer):
    size, *rows = hdr.table(transfer).splitlines()
    n = int(size.split()[1])
    rows = np.array([[float(v) for v in row.split()] for row in rows])
    assert rows.shape == (n ** 3, 3) and rows.min() == 0 and rows.max() == 1
    greys = rows[[i * (n * n + n + 1) for i in range(n)]]
    assert np.ptp(greys, axis=1).max() < 0.002 and (np.diff(greys[:, 0]) >= 0).all()
    assert rows[n - 1].argmax() == 0 and rows[(n - 1) * n * n].argmax() == 2      # red runs fastest, and blue slowest


def filmed(path: Path, transfer: str) -> Path:
    """A second of the bars, in 10 bits, as a phone stores it."""
    signal = np.repeat([[colour for colour, _ in BARS[transfer]]], 180, axis=0).repeat(80, axis=1).astype(float)
    red, green, blue = np.moveaxis(signal, -1, 0)
    y = 0.2627 * red + 0.6780 * green + 0.0593 * blue
    planes = 64 + 876 * y, 512 + 896 * (blue - y)[::2, ::2] / 1.8814, 512 + 896 * (red - y)[::2, ::2] / 1.4746
    raw = b"".join(np.round(plane).astype("<u2").tobytes() for plane in planes)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "yuv420p10le", "-s", "320x180", "-r", "30",
                    "-i", "-", "-vf", f"setparams=color_primaries=bt2020:color_trc={transfer}:colorspace=bt2020nc:range=tv",
                    "-c:v", "libx264", "-qp", "4", "-color_primaries", "bt2020", "-color_trc", transfer, "-colorspace",
                    "bt2020nc", str(path)], input=raw * 30, check=True, capture_output=True)
    return path


def shown(picture: Path) -> np.ndarray:
    """The middle of each bar in a frame of the reel, as it is seen."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", "0.1", "-i", str(picture), "-frames:v", "1", "-vf",
                          "scale=in_color_matrix=bt709,format=rgb24", "-f", "rawvideo", "-"], check=True, capture_output=True)
    frame = np.frombuffer(raw.stdout, np.uint8).reshape(180, 320, 3).astype(int)
    return np.array([np.median(frame[70:110, 80 * n + 25:80 * n + 55], axis=(0, 1)) for n in range(4)])


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")
@pytest.mark.parametrize("transfer", [HLG, PQ])
@pytest.mark.parametrize("as_broll", [False, True], ids=["footage", "B-roll"])
def test_an_hdr_clip_has_ordinary_colours_in_the_reel(tmp_path, transfer, as_broll):
    # the table's path is in ffmpeg's graph, where most of these mean something
    folder = tmp_path / "it's [1], a; b: c=d\\e 100%"
    folder.mkdir()
    clip = filmed(folder / "phone.mp4", transfer)
    plain = folder / "plain.png"
    Image.new("RGB", (320, 180), "black").save(plain)
    if as_broll:
        dark = folder / "dark.mp4"
        subprocess.run(["ffmpeg", "-v", "error", "-loop", "1", "-r", "30", "-i", str(plain), "-t", "1", "-pix_fmt", "yuv420p",
                        str(dark)], check=True, capture_output=True)
        shots, inserts = [Shot(dark, 0, 10)], [Insert(0, 10, clip, 0, "full")]
    else:
        shots, inserts = [Shot(clip, 0, 10)], []
    said = []
    picture = render_picture(shots, FMT, "crop", folder / ".reel-cache", inserts=inserts, say=said.append)
    assert np.abs(shown(picture) - [colour for _, colour in BARS[transfer]]).max() <= 5
    assert not [line for line in said if "warning" in line]
    assert not list((folder / ".reel-cache").glob("*.cube"))      # it is made for a render, and gone after it
