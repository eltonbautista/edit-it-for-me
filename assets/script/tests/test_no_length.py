"""
A browser's WebM recording says nowhere how long it is, and its frames come at uneven times. It must work wherever
a clip does.
"""
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import audiomix  # noqa: E402
import media  # noqa: E402
import reel  # noqa: E402
import reel_maker  # noqa: E402
import render  # noqa: E402
import speakers  # noqa: E402
import suggest  # noqa: E402
import summarize  # noqa: E402
import timeline_xml  # noqa: E402
import transcribe  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


def record(path: Path) -> Path:
    """
    6 s of red then blue with a tone, written as a recorder writes: into a pipe, so the length is never filled in.
    The blue half keeps only every third frame.
    """
    made = subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=red:s=180x320:r=30:d=3", "-f", "lavfi", "-i",
         "color=blue:s=180x320:r=30:d=3", "-f", "lavfi", "-i", "sine=duration=6", "-filter_complex",
         "[0][1]concat,select='lt(t,3)+not(mod(n,3))'[v]", "-map", "[v]", "-map", "2:a", "-fps_mode", "vfr",
         "-c:v", "libvpx", "-b:v", "200k", "-c:a", "libopus", "-f", "webm", "-"], check=True, capture_output=True)
    path.write_bytes(made.stdout)
    return path


@pytest.fixture(scope="module")
def recorded(tmp_path_factory) -> Path:
    path = record(tmp_path_factory.mktemp("recorded") / "camera.webm")
    said = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                          capture_output=True, text=True, check=True).stdout.strip()
    assert said == "N/A", "the fixture must be a file without a length"
    return path


@pytest.fixture
def folder(tmp_path, recorded) -> Path:
    shutil.copy(recorded, tmp_path / "camera.webm")
    return tmp_path


def six(seconds: float) -> bool:
    return seconds == pytest.approx(6, abs=0.15)


def test_the_length_is_read_from_the_last_packets(recorded):
    assert six(media.length(recorded))


def test_every_reader_of_a_length_gets_it(recorded):
    assert six(reel_maker.probe(recorded).duration)
    assert six(summarize.probe_clip(recorded)["duration"])
    assert six(suggest.analyze_clip(recorded).duration)
    assert six(timeline_xml._probe(recorded, 30).seconds)
    assert six(audiomix.duration(recorded))


def test_cuts_can_end_inside_it_and_at_its_end(folder):
    (folder / "cuts.txt").write_text("camera.webm 1 4\ncamera.webm 4 end\n")
    segments = reel_maker.load_segments(folder, folder / "cuts.txt", folder / "reel.mp4")
    assert [segment.length for segment in segments] == [pytest.approx(3), pytest.approx(2, abs=0.15)]


def test_a_summary_made_before_the_length_could_be_read_is_made_again(folder):
    clip = folder / "camera.webm"
    stale = {"file": "camera.webm", "duration": 0, "width": 180, "height": 320, "hdr": False, "hasAudio": True,
             "scenes": [], "transcript": []}
    summarize.save_cache(folder, {summarize.cache_key(clip): {"threshold": 0.4, "transcribed": False, "clip": stale}})
    assert six(summarize.run_summary(folder, 0.4, None)[0]["duration"])


@pytest.fixture
def quiet_models(monkeypatch):
    monkeypatch.setattr(transcribe, "whisper", lambda language: lambda wav: [])
    monkeypatch.setattr(speakers, "label", lambda sound, words, count: words)


def colour(video: Path, at: float) -> str:
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(at), "-i", str(video), "-frames:v", "1",
                          "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         check=True, capture_output=True).stdout
    return "red" if raw[0] > raw[2] else "blue"


def test_a_first_cut_is_made_from_it_and_rendered(folder, quiet_models):
    reel.run(folder, say=lambda _: None)
    assert "camera.webm 0 end" in (folder / "cuts.txt").read_text()
    assert six(render.last_frame_time(folder / "reel.mp4"))
    words = json.loads((folder / "transcripts" / "camera.webm.json").read_text())
    assert len(words["peaks"]) == pytest.approx(120, abs=3)   # the waveform: 20 a second


def test_a_cut_from_the_middle_shows_the_right_moment(folder, quiet_models):
    """It has no index to seek by."""
    (folder / "cuts.txt").write_text("camera.webm 4 5\ncamera.webm 1 2\n")
    reel.run(folder, say=lambda _: None)
    assert [colour(folder / "reel.mp4", at) for at in (0.1, 0.8, 1.2, 1.8)] == ["blue", "blue", "red", "red"]


def test_a_millisecond_clock_is_not_taken_for_the_frame_rate(recorded, monkeypatch):
    """A screen's recording can give no average rate, and then 1000/1, which is only how its times are counted."""
    told = {"format": {}, "streams": [{"codec_type": "video", "width": 180, "height": 320, "avg_frame_rate": "0/0",
                                       "r_frame_rate": "1000/1"}]}
    monkeypatch.setattr(reel_maker, "run", lambda cmd: subprocess.CompletedProcess(cmd, 0, json.dumps(told), ""))
    assert timeline_xml._probe(recorded, 30).base == 30
