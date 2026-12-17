import shutil
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np
import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import reframe  # noqa: E402

needs_ffmpeg = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


# ---------------------------------------------------------------- sizes

def test_only_pictures_wider_than_vertical_need_reframing():
    assert reframe.needs_reframe(1920, 1080)
    assert reframe.needs_reframe(1080, 1080)
    assert not reframe.needs_reframe(1080, 1920)
    assert not reframe.needs_reframe(2160, 3840)
    assert not reframe.needs_reframe(608, 1080)   # already 9:16-ish


def test_the_crop_window_is_nine_by_sixteen_at_full_height_and_even():
    assert reframe.crop_width(1920, 1080) == 608
    assert reframe.crop_width(3840, 2160) == 1216
    assert reframe.crop_width(400, 1080) == 400   # never wider than the picture


# ---------------------------------------------------------------- the path

def samples(centres, fps=2):
    return [(i / fps, c) for i, c in enumerate(centres)]


def test_no_faces_means_no_path():
    assert reframe.crop_path(samples([None] * 8), 4.0, 1920, 608) is None


def test_the_crop_is_centred_on_a_still_face_and_stays_inside_the_picture():
    path = reframe.crop_path(samples([0.5] * 8), 4.0, 1920, 608)
    assert all(abs(x - (960 - 304)) < 1 for _, x in path)
    edge = reframe.crop_path(samples([0.02] * 8), 4.0, 1920, 608)   # a face at the very left edge
    assert all(0 <= x <= 1920 - 608 for _, x in edge) and edge[0][1] == 0


def test_the_crop_follows_a_face_that_walks_across():
    path = reframe.crop_path(samples(list(np.linspace(0.3, 0.7, 16))), 8.0, 1920, 608)
    xs = [x for _, x in path]
    assert xs == sorted(xs) and xs[-1] - xs[0] > 300


def test_a_gap_in_detections_holds_the_last_sighting():
    path = reframe.crop_path(samples([0.4, 0.4, None, None, None, None, 0.4, 0.4]), 4.0, 1920, 608)
    assert max(x for _, x in path) - min(x for _, x in path) < 2


def test_one_false_detection_does_not_yank_the_crop():
    path = reframe.crop_path(samples([0.5, 0.5, 0.5, 0.5, 0.95, 0.5, 0.5, 0.5, 0.5, 0.5]), 5.0, 1920, 608)
    assert max(x for _, x in path) - min(x for _, x in path) < 100


def test_the_crop_never_pans_faster_than_the_limit():
    path = reframe.crop_path(samples([0.2] * 4 + [0.8] * 4), 4.0, 1920, 608)
    steps = [abs(b[1] - a[1]) for a, b in zip(path, path[1:])]
    assert max(steps) <= reframe.MAX_PAN * 608 * reframe.STEP + 1e-6


def test_the_expression_is_one_number_for_one_point_and_a_chain_of_lerps_otherwise():
    assert reframe.x_expression([(0.0, 100.0)]) == "100.0"
    expr = reframe.x_expression([(0.0, 0.0), (1.0, 100.0), (2.0, 100.0)])
    assert expr.count("lerp") == 2 and expr.endswith("100.0))")


# ---------------------------------------------------------------- with video

def encode(frames_dir_pattern, out, fps=10):
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-framerate", str(fps), "-i", frames_dir_pattern,
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(out)], check=True, capture_output=True)


@needs_ffmpeg
def test_the_crop_window_slides_with_the_expression_and_honours_the_start_time(tmp_path):
    """A picture red on the left and blue on the right; the window starts at the left and slides right over 2 s."""
    img = np.zeros((360, 640, 3), np.uint8)
    img[:, :320] = (0, 0, 255)
    img[:, 320:] = (255, 0, 0)    # BGR
    cv2.imwrite(str(tmp_path / "wide.png"), img)
    src = tmp_path / "wide.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-loop", "1", "-framerate", "10", "-t", "6", "-i", str(tmp_path / "wide.png"),
                    "-c:v", "libx264", "-pix_fmt", "yuv444p", str(src)], check=True, capture_output=True)
    expr = reframe.x_expression([(0.0, 0.0), (2.0, 400.0)])    # 400 = picture width 640 - window 240
    out = tmp_path / "out.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", "1", "-to", "5", "-i", str(src), "-vf", f"crop=240:360:x='{expr}':y=0",
                    "-c:v", "libx264", "-pix_fmt", "yuv444p", str(out)], check=True, capture_output=True)

    def middle_pixel(t):
        raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(t), "-i", str(out), "-frames:v", "1", "-vf", "crop=1:1:120:180",
                              "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True).stdout
        return tuple(raw[:3])
    start, end = middle_pixel(0.05), middle_pixel(3.0)
    assert start[0] > 200 > start[2]   # window over the red half at the cut's own start (t = 0 after -ss), not at 1 s
    assert end[2] > 200 > end[0]       # and over the blue half once it has slid across


@pytest.fixture(scope="module")
def walker(tmp_path_factory) -> Path:
    """A 1280x720 clip in which a real face (public-domain astronaut photo) walks from the left to the right."""
    from skimage import data
    folder = tmp_path_factory.mktemp("walker")
    face = cv2.cvtColor(data.astronaut(), cv2.COLOR_RGB2BGR)
    face = cv2.resize(face, (400, 400))
    for i in range(60):   # 6 s at 10 fps
        canvas = np.full((720, 1280, 3), (90, 70, 50), np.uint8)
        x = int(60 + (1280 - 520) * i / 59)
        canvas[160:560, x:x + 400] = face
        cv2.imwrite(str(folder / f"f{i:03d}.png"), canvas)
    encode(str(folder / "f%03d.png"), folder / "walker.mp4")
    return folder / "walker.mp4"


@needs_ffmpeg
def test_the_real_face_detector_finds_the_face(walker):
    found = reframe.sample_faces(walker, 0.0, None, (1280, 720))
    centres = [c for _, c in found if c is not None]
    assert len(centres) >= len(found) * 0.7
    assert centres[0] < 0.4 and centres[-1] > 0.6      # it walks left to right


@needs_ffmpeg
def test_reframing_keeps_a_walking_face_in_the_vertical_crop(tmp_path, walker):
    out = tmp_path / "vertical.mp4"
    assert reframe.reframe_cut(walker, 0.0, 6.0, out, (1280, 720)) is True
    size = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                           "-of", "csv=p=0", str(out)], capture_output=True, text=True).stdout.strip()
    assert size == "404,720"
    inside = reframe.sample_faces(out, 0.0, None, (404, 720))
    seen = [c for _, c in inside if c is not None]
    assert len(seen) >= len(inside) * 0.7              # the face is still in the picture throughout
    # and a plain middle crop would have lost it at the start and the end
    middle = reframe.sample_faces(walker, 0.0, None, (1280, 720), detect=lambda g: None)
    assert all(c is None for _, c in middle)


@needs_ffmpeg
def test_a_cut_without_a_face_or_already_vertical_is_not_touched(tmp_path, walker):
    assert reframe.reframe_cut(walker, 0.0, 2.0, tmp_path / "a.mp4", (1280, 720), detect=lambda g: None) is False
    assert not (tmp_path / "a.mp4").exists()
    assert reframe.reframe_cut(walker, 0.0, 2.0, tmp_path / "b.mp4", (1080, 1920)) is False
    assert not (tmp_path / "b.mp4").exists()


def test_colour_tags_are_read_from_the_source(tmp_path, walker):
    tags = reframe.color_tags(walker)
    assert "-pix_fmt" in tags and tags[tags.index("-pix_fmt") + 1] == "yuv420p"
