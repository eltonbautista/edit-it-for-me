import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import narrate  # noqa: E402

needs_ffmpeg = pytest.mark.skipif(
    not (shutil.which("ffmpeg") and shutil.which("ffprobe")), reason="ffmpeg not installed"
)
needs_say = pytest.mark.skipif(not shutil.which("say"), reason="macOS say not available")


# ---------------------------------------------------------------- narration.txt

def test_read_lines_skips_blank_lines_and_comments(tmp_path):
    path = tmp_path / "narration.txt"
    path.write_text("# for the tunnel\nInto the dark.\n\n  Out in the sun.  \n", encoding="utf-8")
    assert narrate.read_lines(path) == ["Into the dark.", "Out in the sun."]


def test_read_lines_keeps_a_dash_as_a_silent_cut(tmp_path):
    path = tmp_path / "narration.txt"
    path.write_text("One.\n-\nThree.\n", encoding="utf-8")
    assert narrate.read_lines(path) == ["One.", "-", "Three."]


# ---------------------------------------------------------------- timing

def test_slots_start_where_the_previous_cut_ends():
    assert narrate.slots([9.4, 5.64, 4.7]) == [(0.0, 9.4), (9.4, 5.64), (15.04, 4.7)]


def test_placements_pair_lines_with_cuts_and_skip_silent_ones():
    placed = narrate.placements(["One.", "-", "Three."], [2.0, 3.0, 4.0], lead=0.3)
    assert placed == [("One.", 0.3, 2.0 - 0.6), ("Three.", 5.3, 4.0 - 0.6)]


def test_placements_refuse_a_line_count_that_does_not_match_the_cuts():
    with pytest.raises(SystemExit, match="2 lines but 3 cuts"):
        narrate.placements(["One.", "Two."], [1.0, 1.0, 1.0], lead=0.3)


def test_placements_refuse_a_cut_too_short_to_speak_in():
    with pytest.raises(SystemExit, match="line 1"):
        narrate.placements(["Too short."], [0.5], lead=0.3)


def test_faster_rate_is_none_when_the_line_already_fits():
    assert narrate.faster_rate(spoken=2.0, room=3.0, rate=175) is None


def test_faster_rate_speeds_up_in_proportion_with_a_margin():
    rate = narrate.faster_rate(spoken=4.0, room=3.0, rate=180)
    assert rate is not None and rate >= 240  # 180 * 4/3 = 240, plus a little margin


# ---------------------------------------------------------------- whole run

@pytest.fixture(scope="module")
def clip(tmp_path_factory) -> Path:
    """A 6 s clip with a quiet sine track, standing in for both a source clip and the rendered reel."""
    path = tmp_path_factory.mktemp("clips") / "clip.mp4"
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=320x240:d=6:r=30",
         "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-af", "volume=0.05",
         "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(path)],
        check=True, capture_output=True,
    )
    return path


def loudness(path: Path, start: float, length: float) -> float:
    out = subprocess.run(
        ["ffmpeg", "-hide_banner", "-ss", str(start), "-t", str(length), "-i", str(path),
         "-vn", "-af", "volumedetect", "-f", "null", "-"],
        capture_output=True, text=True,
    ).stderr
    return float(out.split("mean_volume: ")[1].split(" dB")[0])


@needs_ffmpeg
@needs_say
def test_narrates_each_cut_into_a_new_file_and_leaves_the_reel_alone(tmp_path, clip):
    shutil.copy(clip, tmp_path / "clip.mp4")
    shutil.copy(clip, tmp_path / "reel.mp4")
    (tmp_path / "cuts.txt").write_text("clip.mp4 0 3\nclip.mp4 3 6\n", encoding="utf-8")
    (tmp_path / "narration.txt").write_text("Hello there.\n-\n", encoding="utf-8")
    before = (tmp_path / "reel.mp4").read_bytes()

    narrate.main([str(tmp_path)])

    out = tmp_path / "reel_narrated.mp4"
    assert out.exists()
    assert (tmp_path / "reel.mp4").read_bytes() == before
    assert abs(narrate.duration(out) - 6.0) < 0.2
    # The audio itself lasts the whole reel, not just until the last spoken line.
    audio = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=duration",
                            "-of", "csv=p=0", str(out)], check=True, capture_output=True, text=True).stdout
    assert abs(float(audio) - 6.0) < 0.2
    # Speech in the first cut, only the quiet bed in the second (its line is "-").
    assert loudness(out, 0.3, 1.5) > loudness(out, 3.5, 2.0) + 6
