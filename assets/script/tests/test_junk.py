import shutil
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np
import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import junk  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")

SIZE = (640, 480)


@pytest.fixture(scope="module")
def texture(tmp_path_factory) -> Path:
    """A detailed still picture (smoothed noise), the stand-in for a scene with something to look at."""
    rng = np.random.default_rng(3)
    img = rng.integers(0, 255, (SIZE[1], SIZE[0]), dtype=np.uint8)
    img = cv2.GaussianBlur(img, (0, 0), 1.2)
    img = cv2.normalize(img, None, 40, 220, cv2.NORM_MINMAX)
    path = tmp_path_factory.mktemp("tex") / "tex.png"
    cv2.imwrite(str(path), img)
    return path


def make_clip(texture: Path, out: Path, vf: str, seconds: int = 6) -> Path:
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-loop", "1", "-framerate", "30", "-t", str(seconds), "-i", str(texture),
                    "-vf", vf + ",format=yuv420p", "-c:v", "libx264", str(out)], check=True, capture_output=True)
    return out


def junk_of(clip: Path):
    return junk.find_junk(junk.measure(clip, SIZE))


def test_a_steady_clear_clip_has_no_junk(tmp_path, texture):
    clip = make_clip(texture, tmp_path / "ok.mp4", "crop=480:360:80:60")
    assert junk_of(clip) == []


def test_finds_a_dark_stretch(tmp_path, texture):
    clip = make_clip(texture, tmp_path / "dark.mp4", "crop=480:360:80:60,eq=brightness=-0.9:enable='between(t,2,4)'")
    found = junk_of(clip)
    assert [j.reason for j in found] == ["dark"]
    assert found[0].start == pytest.approx(2.0, abs=0.35) and found[0].end == pytest.approx(4.0, abs=0.35)


def test_finds_a_blurry_stretch_but_not_as_dark(tmp_path, texture):
    clip = make_clip(texture, tmp_path / "blur.mp4", "crop=480:360:80:60,boxblur=14:enable='between(t,2,4)'")
    found = junk_of(clip)
    assert [j.reason for j in found] == ["blurry"]
    assert found[0].start == pytest.approx(2.0, abs=0.35) and found[0].end == pytest.approx(4.0, abs=0.35)


def test_finds_a_shaky_stretch(tmp_path, texture):
    shake = "crop=480:360:x='80+if(between(t,2,4),(random(1)-0.5)*60,0)':y='60+if(between(t,2,4),(random(2)-0.5)*60,0)'"
    found = junk_of(make_clip(texture, tmp_path / "shake.mp4", shake))
    assert [j.reason for j in found] == ["shaky"]
    assert found[0].start == pytest.approx(2.0, abs=0.5) and found[0].end == pytest.approx(4.0, abs=0.5)


def test_a_smooth_pan_is_not_shaky(tmp_path, texture):
    pan = "crop=400:300:x='20+t*35':y=90"
    assert junk_of(make_clip(texture, tmp_path / "pan.mp4", pan)) == []


def test_a_scene_cut_does_not_make_neighbouring_footage_shaky(tmp_path, texture):
    other = np.flipud(cv2.imread(str(texture), cv2.IMREAD_GRAYSCALE)).copy()
    cv2.imwrite(str(tmp_path / "other.png"), other)
    a = make_clip(texture, tmp_path / "a.mp4", "crop=480:360:80:60", 3)
    b = make_clip(tmp_path / "other.png", tmp_path / "b.mp4", "crop=480:360:80:60", 3)
    (tmp_path / "list.txt").write_text(f"file '{a}'\nfile '{b}'\n")
    joined = tmp_path / "joined.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(tmp_path / "list.txt"),
                    "-c", "copy", str(joined)], check=True, capture_output=True)
    assert junk_of(joined) == []


def test_flagged_ranges_that_touch_are_merged_and_tiny_ones_dropped():
    flags = np.array([0, 1, 1, 0, 1, 1, 0, 0, 0, 0, 0, 1, 0, 0], dtype=bool)
    found = junk._tidy(junk._ranges(flags, 10, "dark"))
    assert [(j.start, j.end) for j in found] == [(0.1, 0.6)]   # 0.3 s gap merged; the lone 0.1 s one is dropped


def test_overlaps():
    ranges = [junk.Junk(2.0, 4.0, "dark")]
    assert junk.overlaps(3.0, 5.0, ranges) and junk.overlaps(0.0, 2.5, ranges)
    assert not junk.overlaps(0.0, 2.0, ranges) and not junk.overlaps(4.0, 6.0, ranges)


def test_no_frames_means_no_junk():
    empty = junk.Series(10, np.zeros(0), np.zeros(0), np.zeros(0), np.zeros(0))
    assert junk.find_junk(empty) == []


def test_a_jump_the_tracker_was_unsure_about_is_not_called_shake():
    n = 30
    series = junk.Series(10, np.full(n, 120.0), np.full(n, 500.0), np.full(n, 9.0), np.full(n, 0.1))
    assert junk.find_junk(series) == []
    series.response[:] = 0.6
    assert [j.reason for j in junk.find_junk(series)] == ["shaky"]


def test_a_soft_scene_among_sharp_ones_is_not_blurry_just_for_being_soft():
    # sharp, then a long calm low-detail stretch (a tunnel): soft relative to the clip, but steady and not out of focus
    sharp = np.concatenate([np.full(30, 1200.0), np.full(70, 350.0)])
    series = junk.Series(10, np.full(100, 110.0), sharp, np.zeros(100), np.ones(100))
    assert junk.find_junk(series) == []
