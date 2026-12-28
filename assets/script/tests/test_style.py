import functools
import http.server
import json
import shutil
import subprocess
import sys
import threading
from pathlib import Path

import numpy as np
import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import fetch  # noqa: E402
import style  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")

PERIOD = 0.8
COLOURS = ["red", "blue", "green", "white"]


def ff(*args):
    subprocess.run(["ffmpeg", "-y", "-v", "error", *args], check=True, capture_output=True)


def clicks(path: Path, first: float, seconds: float) -> None:
    sr = 22050
    rng = np.random.default_rng(1)
    x = (rng.standard_normal(int(seconds * sr)) * 0.02).astype(np.float32)
    t = first
    while t < seconds - 0.1:
        x[int(t * sr):int(t * sr) + int(0.03 * sr)] += 0.8
        t += PERIOD
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "f32le", "-ar", str(sr), "-ac", "1", "-i", "-", str(path)],
                   input=x.tobytes(), check=True)


def make_reference(path: Path, lengths, first_click=0.0, size="160x240") -> Path:
    """Solid colour shots of the given lengths over a click track."""
    inputs, labels = [], ""
    for i, length in enumerate(lengths):
        inputs += ["-f", "lavfi", "-i", f"color=c={COLOURS[i % 4]}:s={size}:d={length}:r=30"]
        labels += f"[{i}:v]"
    audio = path.with_suffix(".wav")
    clicks(audio, first_click, sum(lengths) + 1)
    ff(*inputs, "-i", str(audio), "-filter_complex", f"{labels}concat=n={len(lengths)}:v=1:a=0[v]",
       "-map", "[v]", "-map", f"{len(lengths)}:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(path))
    return path


@pytest.fixture(scope="module")
def on_beat_reference(tmp_path_factory) -> Path:
    # cuts at 1.6, 4.0, 7.2 s: all multiples of the 0.8 s beat
    return make_reference(tmp_path_factory.mktemp("ref") / "ref.mp4", [1.6, 2.4, 3.2, 1.6])


@pytest.fixture(scope="module")
def off_beat_reference(tmp_path_factory) -> Path:
    # cuts half a beat away from every click
    return make_reference(tmp_path_factory.mktemp("ref2") / "ref.mp4", [2.0, 2.4, 3.2, 1.6])


# ---- measuring

def test_a_flash_is_folded_into_the_shot_before_it():
    assert style.shot_lengths([2.0, 2.1, 5.0], 8.0) == [2.1, 2.9, 3.0]


def test_shot_lengths_of_a_video_with_no_cuts_is_one_shot():
    assert style.shot_lengths([], 7.5) == [7.5]


def test_the_pace_says_whether_the_cuts_speed_up_or_slow_down():
    assert style.pace_of([4, 4, 3, 1, 1, 1])["trend"] == "speeding up"
    assert style.pace_of([1, 1, 1, 3, 4, 4])["trend"] == "slowing down"
    assert style.pace_of([2, 2.1, 2, 2.1, 2, 2])["trend"] == "steady"
    assert style.pace_of([])["count"] == 0


def test_the_shots_of_a_real_video_are_found(on_beat_reference):
    got = style.shot_lengths(style.scene_times(on_beat_reference), 8.4)
    assert len(got) == 4
    assert got == pytest.approx([1.6, 2.4, 3.2, 1.2], abs=0.2) or got == pytest.approx([1.6, 2.4, 3.2, 1.6], abs=0.2)


def test_the_whole_breakdown_of_a_video_cut_on_the_beat(on_beat_reference, tmp_path):
    sheet = tmp_path / "sheet.jpg"
    profile = style.analyze(on_beat_reference, "ref.mp4", None, sheet)
    assert profile["pace"]["count"] == 4
    assert profile["tempo"]["bpm"] == pytest.approx(75, abs=2)
    assert profile["tempo"]["onBeat"] >= 0.9
    assert profile["width"] == 160 and profile["height"] == 240
    assert profile["sound"]["loudness"] is not None
    assert 0.0 < profile["look"]["brightness"] < 1.0
    assert profile["sheet"] and sheet.stat().st_size > 500


def test_cuts_half_a_beat_off_are_not_counted_as_on_the_beat(off_beat_reference, tmp_path):
    profile = style.analyze(off_beat_reference, "ref.mp4")
    assert profile["tempo"]["onBeat"] <= 0.3
    assert style.cuts_on_beat(profile) is False


def test_a_video_with_no_sound_has_no_tempo(tmp_path):
    silent = tmp_path / "silent.mp4"
    ff("-f", "lavfi", "-i", "color=c=red:s=160x240:d=3:r=30", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(silent))
    profile = style.analyze(silent, "silent.mp4")
    assert profile["tempo"] == {"bpm": None, "onBeat": None} and profile["sound"]["loudness"] is None
    assert "Sound: none." in style.describe(profile)


def test_the_headline_is_one_line(on_beat_reference):
    assert style.headline(style.analyze(on_beat_reference, "ref.mp4")) == "medium pace, 4 shots of about 2.0 s, cuts on the beat" or \
        style.headline(style.analyze(on_beat_reference, "ref.mp4")).startswith("medium pace, 4 shots")
    assert style.headline({"pace": {"count": 0}, "tempo": {}}) == "no cuts found"


def test_the_description_is_a_few_plain_lines(on_beat_reference):
    text = style.describe(style.analyze(on_beat_reference, "ref.mp4"))
    assert "Pace: medium. 4 shots" in text and "cuts land on the beat" in text
    assert len(text.splitlines()) <= 5


# ---- the folder

def test_a_reference_file_in_the_folder_is_measured_and_saved(on_beat_reference, tmp_path):
    shutil.copy(on_beat_reference, tmp_path / "ref.mp4")
    log = []
    profile = style.ensure(tmp_path, "ref.mp4", log.append)
    assert "error" not in profile and profile["source"] == "ref.mp4"
    saved = json.loads((tmp_path / "style.json").read_text())
    assert saved["pace"]["count"] == 4 and saved["signature"].startswith("ref.mp4|")
    assert "Reference: ref.mp4" in (tmp_path / "style.txt").read_text()
    assert (tmp_path / "style-sheet.jpg").exists()
    assert not [p for p in tmp_path.iterdir() if p.name.startswith(".reference-")]


def test_an_unchanged_reference_is_not_measured_again(on_beat_reference, tmp_path, monkeypatch):
    shutil.copy(on_beat_reference, tmp_path / "ref.mp4")
    style.ensure(tmp_path, "ref.mp4", lambda _: None)
    monkeypatch.setattr(style, "analyze", lambda *a, **k: pytest.fail("measured twice"))
    assert style.ensure(tmp_path, "ref.mp4", lambda _: None)["pace"]["count"] == 4


def test_a_changed_file_is_measured_again(on_beat_reference, off_beat_reference, tmp_path):
    shutil.copy(on_beat_reference, tmp_path / "ref.mp4")
    assert style.ensure(tmp_path, "ref.mp4", lambda _: None)["tempo"]["onBeat"] >= 0.9
    shutil.copy(off_beat_reference, tmp_path / "ref.mp4")
    assert style.ensure(tmp_path, "ref.mp4", lambda _: None)["tempo"]["onBeat"] <= 0.3


def test_a_missing_reference_file_is_an_error_in_the_json_not_a_crash(tmp_path):
    profile = style.ensure(tmp_path, "nope.mp4", lambda _: None)
    assert "nope.mp4 is not in the project folder" in profile["error"]
    assert "error" in json.loads((tmp_path / "style.json").read_text())
    assert not (tmp_path / "style.txt").exists()


def test_a_file_that_is_not_a_video_is_an_error_not_a_crash(tmp_path):
    (tmp_path / "junk.mp4").write_text("not a video")
    assert "Could not read that video" in style.ensure(tmp_path, "junk.mp4", lambda _: None)["error"]


def test_a_link_is_fetched_measured_and_the_download_deleted(on_beat_reference, tmp_path):
    seen = []

    def fake_fetch(link, into):
        seen.append(link)
        copy = into / "reference.mp4"
        shutil.copy(on_beat_reference, copy)
        return copy, "A nice reel"

    profile = style.ensure(tmp_path, " https://example.com/reel/1 ", lambda _: None, fetch=fake_fetch)
    assert seen == ["https://example.com/reel/1"] and profile["title"] == "A nice reel"
    assert sorted(p.name for p in tmp_path.iterdir()) == ["style-sheet.jpg", "style.json", "style.txt"]


def test_a_link_that_cannot_be_fetched_says_what_to_do_instead(tmp_path):
    def blocked(link, into):
        raise RuntimeError("Could not fetch that link (login required). Some sites block downloads: save the video ...")

    profile = style.ensure(tmp_path, "https://www.instagram.com/reel/abc/", lambda _: None, fetch=blocked)
    assert "login required" in profile["error"] and "error" in json.loads((tmp_path / "style.json").read_text())


def test_a_failed_link_is_tried_again_by_the_next_run(on_beat_reference, tmp_path):
    def blocked(link, into):
        raise RuntimeError("blocked")

    def works(link, into):
        shutil.copy(on_beat_reference, into / "reference.mp4")
        return into / "reference.mp4", None

    link = "https://example.com/v"
    assert "error" in style.ensure(tmp_path, link, lambda _: None, fetch=blocked)
    style._failed.clear()   # the command, run again (test_reference_fetch.py has what one run does)
    assert "error" not in style.ensure(tmp_path, link, lambda _: None, fetch=works)


def test_a_direct_video_link_is_really_downloaded_by_yt_dlp(on_beat_reference, tmp_path, monkeypatch):
    pytest.importorskip("yt_dlp")
    monkeypatch.setenv(fetch.ALLOW_LOCAL, "1")   # the server is this machine
    served = tmp_path / "served"
    served.mkdir()
    shutil.copy(on_beat_reference, served / "clip.mp4")
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(served))
    handler.log_message = lambda *a, **k: None   # type: ignore[attr-defined]
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        into = tmp_path / "into"
        into.mkdir()
        video, _ = style.download(f"http://127.0.0.1:{server.server_address[1]}/clip.mp4", into)
        assert video.exists() and video.stat().st_size > 1000
    finally:
        server.shutdown()


def test_a_dead_link_is_a_plain_message(tmp_path, monkeypatch):
    pytest.importorskip("yt_dlp")
    monkeypatch.setenv(fetch.ALLOW_LOCAL, "1")   # the server is this machine
    with pytest.raises(RuntimeError, match="Could not fetch that link.*name the file instead"):
        style.download("http://127.0.0.1:9/nothing.mp4", tmp_path)


def test_links_are_told_from_files():
    assert style.is_link("https://www.tiktok.com/@a/video/1") and style.is_link("HTTP://x.y/z.mp4")
    assert not style.is_link("my reference.mp4") and not style.is_link("httpfoo.mp4")


# ---- using the breakdown

PROFILE = {"duration": 20.0, "shots": [4.0, 3.0, 2.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0],
           "pace": {"count": 10, "p10": 1.0, "p90": 3.4, "median": 1.0}, "tempo": {"bpm": 75, "onBeat": 0.8}}


def test_suggest_range_uses_the_reference_shot_lengths_and_duration():
    assert style.suggest_range(PROFILE) == (1.0, 3.4, 20.0)


def test_suggest_range_keeps_sane_bounds():
    slow = {"duration": 60.0, "pace": {"count": 3, "p10": 9.0, "p90": 30.0}}
    low, high, target = style.suggest_range(slow)
    assert low == 1.5 and high == 12.0 and target == 60.0
    with pytest.raises(ValueError):
        style.suggest_range({"duration": 5, "pace": {"count": 0}})


def test_cuts_on_beat_needs_a_clear_answer():
    assert style.cuts_on_beat({"tempo": {"onBeat": 0.8}}) is True
    assert style.cuts_on_beat({"tempo": {"onBeat": 0.1}}) is False
    assert style.cuts_on_beat({"tempo": {"onBeat": 0.4}}) is None
    assert style.cuts_on_beat({"tempo": {"onBeat": None}}) is None
    assert style.cuts_on_beat({"error": "x"}) is None and style.cuts_on_beat(None) is None


def test_pace_lengths_keep_the_total_and_follow_the_reference_shape():
    out = style.pace_lengths([5.0] * 4, {"shots": [4.0, 4.0, 1.0, 1.0]}, fps=30)
    assert sum(out) == pytest.approx(20.0, abs=0.05)
    assert out[0] == pytest.approx(out[1]) and out[2] == pytest.approx(out[3])
    assert out[0] == pytest.approx(4 * out[2], rel=0.05)      # slow start, fast finish, like the reference


def test_pace_lengths_resample_when_there_are_fewer_cuts_than_reference_shots():
    out = style.pace_lengths([6.0, 6.0], {"shots": [4.0, 4.0, 1.0, 1.0]}, fps=30)
    assert len(out) == 2 and out[0] > out[1] and sum(out) == pytest.approx(12.0, abs=0.05)


def test_pace_lengths_never_run_past_the_footage():
    out = style.pace_lengths([5.0] * 4, {"shots": [4.0, 4.0, 1.0, 1.0]}, fps=30, caps=[3.0, None, None, 0.7])
    assert out[0] <= 3.0 + 1 / 30 and out[3] <= 0.7 + 1 / 30
    assert sum(out) < 20.0


def test_pace_lengths_are_whole_frames_and_never_tiny():
    out = style.pace_lengths([2.0] * 6, {"shots": [0.1, 0.1, 0.1, 5.0, 5.0, 5.0]}, fps=30)
    assert all(abs(x * 30 - round(x * 30)) < 1e-6 for x in out)
    assert min(out) >= style.MIN_SHOT - 1 / 30


def test_pace_lengths_without_a_usable_reference_change_nothing():
    assert style.pace_lengths([3.0, 4.0], {"shots": []}, fps=30) == [3.0, 4.0]
    assert style.pace_lengths([], {"shots": [1.0]}, fps=30) == []


def test_one_shot_is_not_shots():
    one = {"pace": {"count": 1, "median": 6.0}, "tempo": {"bpm": None, "onBeat": None}}
    assert style.headline(one) == "slow pace, 1 shot of about 6.0 s"
