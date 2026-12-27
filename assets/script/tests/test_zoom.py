"""zoom.py: every other sentence a little closer."""
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import render  # noqa: E402
import zoom  # noqa: E402
from captions import Word  # noqa: E402
from render import Panel, Shot  # noqa: E402
from test_ideas import said  # noqa: E402

FPS = 30
A, B = Path("a.mp4"), Path("b.mp4")


def words(text):
    return [Word(word["start"], word["end"], word["text"]) for word in said(text)]


# every sentence is 5 words, 1.5 s; the first word of the second begins at 1.5 s
FOUR = words("This is what I do. Then I say something else. And then comes the third. That is all of it.")


def frames(shots):
    """The frames of its clip that each frame of the reel shows."""
    return [(shot.src, shot.start + n) for shot in shots for n in range(shot.frames)]


def test_every_other_sentence_is_closer_and_not_a_frame_is_lost():
    shots = [Shot(A, 30, 180)]
    split, closer = zoom.split(shots, FOUR, FPS)
    assert frames(split) == frames(shots)
    assert [shot.frames for shot in split] == [44, 45, 45, 46]   # each begins in the silence before its first word
    assert [shot in closer for shot in split] == [False, True, False, True]


def test_a_cut_does_not_change_whose_turn_it_is():
    shots = [Shot(A, 0, 60), Shot(B, 300, 120)]
    split, closer = zoom.split(shots, FOUR, FPS)
    assert frames(split) == frames(shots)
    assert [(shot.src, shot.frames, shot in closer) for shot in split] == [
        (A, 44, False), (A, 16, True), (B, 29, True), (B, 45, False), (B, 46, True)]


def test_short_sentences_share_a_picture():
    split, closer = zoom.split([Shot(A, 0, 300)], words("Yes. No. Maybe so. It is what it is my friend. Right."), FPS)
    assert all(shot.frames >= zoom.LEAST * FPS for shot in split) and len(closer) == 1


def test_nothing_is_closer_without_words_or_with_several_cameras_on_screen():
    shots = [Shot(A, 0, 300)]
    assert zoom.split(shots, [], FPS) == (shots, set())
    panels = (Panel(A, 0, (0, 0, 1, 0.5)), Panel(B, 0, (0, 0.5, 1, 0.5)))
    double = [Shot(A, 0, 180, panels)]
    assert zoom.split(double, FOUR, FPS) == (double, set())


@pytest.mark.parametrize("crop", ["", "202:360:x='100.0':y=0"])
def test_a_closer_shot_shows_less_of_the_picture(tmp_path, crop):
    """A grid of dots, so that how far apart they are says how close it is."""
    source = tmp_path / "dots.mp4"
    render.reel_maker.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i",
                           "color=black:s=640x360:r=30:d=2,geq=lum='255*lt(mod(X,40),6)*lt(mod(Y,40),6)':cb=128:cr=128",
                           "-pix_fmt", "yuv420p", str(source)])
    fmt = render.output_format("9:16", 720, FPS)
    shot = Shot(source, 0, 10)
    shares = []
    for crops in ({shot: crop} if crop else {}, zoom.closer_crops({shot: crop} if crop else {}, {shot})):
        video = render.render_picture([shot], fmt, "crop", tmp_path / f"cache{len(shares)}", crops)
        raw = render.reel_maker.subprocess.run(["ffmpeg", "-v", "error", "-i", str(video), "-frames:v", "1", "-f", "rawvideo",
                                                "-pix_fmt", "gray", "-"], capture_output=True, check=True).stdout
        frame = np.frombuffer(raw, np.uint8).reshape(fmt.height, fmt.width)
        rows = np.flatnonzero(np.diff((frame.max(axis=1) > 128).astype(int)) == 1)   # where a row of dots begins
        shares.append(float(np.median(np.diff(rows))))
    assert shares[1] / shares[0] == pytest.approx(zoom.CLOSER, abs=0.02)
