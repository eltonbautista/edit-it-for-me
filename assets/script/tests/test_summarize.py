import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import summarize  # noqa: E402

pytestmark = pytest.mark.skipif(
    not (shutil.which("ffmpeg") and shutil.which("ffprobe")), reason="ffmpeg not installed"
)


@pytest.fixture(scope="module")
def clip(tmp_path_factory) -> Path:
    """A 6 s 320x240 clip: 3 s red, then 3 s blue, with a sine audio track."""
    path = tmp_path_factory.mktemp("clips") / "red_blue.mp4"
    graph = (
        "color=c=red:s=320x240:d=3:r=30[a];color=c=blue:s=320x240:d=3:r=30[b];"
        "[a][b]concat=n=2:v=1:a=0[v];sine=frequency=440:duration=6[s]"
    )
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-filter_complex", graph, "-map", "[v]", "-map", "[s]",
         "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(path)],
        check=True, capture_output=True,
    )
    return path


@pytest.fixture
def folder(tmp_path, clip) -> Path:
    shutil.copy(clip, tmp_path / clip.name)
    return tmp_path


def test_summarize_clip_reports_basics(clip):
    info = summarize.summarize_clip(clip, 0.4, None)
    assert info["file"] == "red_blue.mp4"
    assert abs(info["duration"] - 6.0) < 0.2
    assert info["width"] == 320
    assert info["hdr"] is False
    assert info["hasAudio"] is True
    assert info["transcript"] == []


def test_summarize_clip_finds_scene_change(clip):
    info = summarize.summarize_clip(clip, 0.4, None)
    assert len(info["scenes"]) == 1
    assert abs(info["scenes"][0] - 3.0) < 0.3


def test_display_size_swaps_for_rotated_clips():
    assert summarize.display_size({"width": 1920, "height": 1080}) == (1920, 1080)
    rotated = {"width": 1920, "height": 1080, "side_data_list": [{"rotation": -90}]}
    assert summarize.display_size(rotated) == (1080, 1920)


def test_format_summary_txt():
    clip = {
        "file": "IMG_2041.MOV", "duration": 21.4, "width": 1920, "height": 1080,
        "hdr": True, "hasAudio": True, "scenes": [4.0, 9.5],
        "transcript": [{"start": 12.0, "end": 14.0, "text": "the river's on fire"}],
    }
    assert summarize.format_summary_txt([clip]) == (
        "# IMG_2041.MOV · 0:21 · 1920x1080 · HDR · audio\n"
        "scenes: 0:04 0:09\n"
        '0:12 "the river\'s on fire"'
    )


def test_format_summary_txt_omits_hdr_audio_and_empty_scenes():
    clip = {"file": "a.mp4", "duration": 5.0, "width": 320, "height": 240,
            "hdr": False, "hasAudio": False, "scenes": [], "transcript": []}
    assert summarize.format_summary_txt([clip]) == "# a.mp4 · 0:05 · 320x240"


def test_cli_no_transcript_writes_both_files(folder):
    subprocess.run([sys.executable, str(SCRIPT_DIR / "summarize.py"), str(folder), "--no-transcript"],
                   check=True, capture_output=True)
    data = json.loads((folder / "summary.json").read_text(encoding="utf-8"))
    assert data["version"] == 1
    assert [c["file"] for c in data["clips"]] == ["red_blue.mp4"]
    assert data["clips"][0]["transcript"] == []
    assert (folder / "summary.txt").read_text(encoding="utf-8").startswith("# red_blue.mp4 · 0:06")


@pytest.fixture
def scene_calls(monkeypatch):
    calls = []
    original = summarize.detect_scenes

    def counting(path, threshold):
        calls.append(threshold)
        return original(path, threshold)

    monkeypatch.setattr(summarize, "detect_scenes", counting)
    return calls


def test_cache_skips_unchanged_clip(folder, scene_calls):
    summarize.run_summary(folder, 0.4, None)
    summarize.run_summary(folder, 0.4, None)
    assert len(scene_calls) == 1


def test_cache_redoes_clip_when_threshold_changes(folder, scene_calls):
    summarize.run_summary(folder, 0.4, None)
    summarize.run_summary(folder, 0.5, None)
    assert scene_calls == [0.4, 0.5]


def test_cache_redoes_clip_when_transcript_requested_later(folder, scene_calls):
    summarize.run_summary(folder, 0.4, None)
    segments = [{"start": 1.0, "end": 2.0, "text": "hello"}]
    clips = summarize.run_summary(folder, 0.4, lambda path: segments)
    assert clips[0]["transcript"] == segments
