import json
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import reel  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")

PERIOD = 0.8


def ff(*args):
    subprocess.run(["ffmpeg", "-y", "-v", "error", *args], check=True, capture_output=True)


def duration(path: Path) -> float:
    return float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                                capture_output=True, text=True, check=True).stdout)


def level(path: Path, start: float, length: float) -> float:
    err = subprocess.run(["ffmpeg", "-hide_banner", "-ss", str(start), "-t", str(length), "-i", str(path), "-vn",
                          "-af", "volumedetect", "-f", "null", "-"], capture_output=True, text=True).stderr
    return float(err.split("mean_volume: ")[1].split(" dB")[0])


def level_at(path: Path, start: float, length: float, hz: int) -> float:
    """Loudness of just one pitch, so a test tone can be found inside a mix."""
    err = subprocess.run(["ffmpeg", "-hide_banner", "-ss", str(start), "-t", str(length), "-i", str(path), "-vn",
                          "-af", f"bandpass=f={hz}:width_type=h:w=40,volumedetect", "-f", "null", "-"], capture_output=True, text=True).stderr
    return float(err.split("mean_volume: ")[1].split(" dB")[0])


def click_wav(path: Path, period=PERIOD, first=0.3, seconds=40) -> None:
    sr = 22050
    rng = np.random.default_rng(1)
    x = (rng.standard_normal(seconds * sr) * 0.02).astype(np.float32)
    t = first
    while t < seconds - 0.1:
        x[int(t * sr):int(t * sr) + int(0.03 * sr)] += 0.8
        t += period
    ff("-f", "f32le", "-ar", str(sr), "-ac", "1", "-i", "-", str(path)) if False else subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-f", "f32le", "-ar", str(sr), "-ac", "1", "-i", "-", str(path)],
        input=x.tobytes(), check=True)


@pytest.fixture
def project(tmp_path) -> Path:
    """Two 8 s landscape clips with a quiet hum, a click-track song, and cuts that are not on the beat."""
    for name, color in (("a.mp4", "blue"), ("b.mp4", "green")):
        ff("-f", "lavfi", "-i", f"testsrc2=s=640x360:d=8:r=30", "-f", "lavfi", "-i", "sine=frequency=200:duration=8",
           "-af", "volume=0.05", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(tmp_path / name))
    click_wav(tmp_path / "song.wav")
    (tmp_path / "cuts.txt").write_text("a.mp4 0 3.3\nb.mp4 1 4.2\na.mp4 4 6.9\n")
    (tmp_path / "reel.settings.json").write_text(json.dumps({"music": "song.wav", "musicVolume": 1.0, "duck": False}))
    return tmp_path


def messages():
    log = []
    return log, log.append


def test_one_call_makes_the_reel_with_music_and_cuts_on_the_beat(project):
    log, say = messages()
    out = reel.run(project, say=say)
    assert out == project / "reel.mp4" and out.exists()
    total = duration(out)
    assert abs(total / PERIOD - round(total / PERIOD)) < 0.08          # the whole reel is a whole number of beats
    assert level(out, 3, 2) > level(project / "a.mp4", 3, 2) + 8       # the song is clearly in the mix
    assert any("Beat:" in m and "75 bpm" in m for m in log)


def test_the_users_cuts_file_is_never_changed_and_nothing_is_left_behind(project):
    before = (project / "cuts.txt").read_text()
    reel.run(project, say=lambda _: None)
    assert (project / "cuts.txt").read_text() == before
    assert not (project / ".reel-work").exists()


def test_without_beat_sync_the_cuts_are_left_as_written(project):
    reel.run(project, {"beatSync": False}, say=lambda _: None)
    assert duration(project / "reel.mp4") == pytest.approx(3.3 + 3.2 + 2.9, abs=0.15)


def test_beat_sync_can_be_turned_off_in_the_settings_file(project):
    (project / "reel.settings.json").write_text(json.dumps({"music": "song.wav", "beatSync": False}))
    reel.run(project, say=lambda _: None)
    assert duration(project / "reel.mp4") == pytest.approx(9.4, abs=0.15)


def test_with_no_cuts_file_it_suggests_cuts_writes_them_and_renders(tmp_path):
    ff("-f", "lavfi", "-i", "testsrc2=s=640x360:d=8:r=30", "-f", "lavfi", "-i", "sine=frequency=200:duration=8",
       "-af", "volume=0.05", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(tmp_path / "a.mp4"))
    log, say = messages()
    reel.run(tmp_path, say=say)
    assert (tmp_path / "cuts.txt").read_text().startswith("# Suggested by suggest.py")
    assert (tmp_path / "reel.mp4").exists()
    assert any("suggesting cuts" in m for m in log)


def test_a_missing_music_file_is_reported_before_anything_is_rendered(project):
    (project / "reel.settings.json").write_text(json.dumps({"music": "gone.mp3"}))
    with pytest.raises(SystemExit, match="gone.mp3"):
        reel.run(project, say=lambda _: None)
    assert not (project / "reel.mp4").exists()


def test_captions_from_a_stand_in_transcriber_are_burned_in(project):
    def transcribe(_):
        return [{"start": 0.5, "end": 2.0, "text": "Hello there", "no_speech_prob": 0.0, "avg_logprob": -0.2,
                 "compression_ratio": 1.0, "words": [{"start": 0.5, "end": 1.2, "word": " Hello"}, {"start": 1.2, "end": 2.0, "word": " there"}]}]
    log, say = messages()
    plain = reel.run(project, {"beatSync": False}, say=say)
    shutil.copy(plain, project / "plain.mp4")
    reel.run(project, {"beatSync": False, "captions": True}, say=say, transcriber=transcribe)
    assert any("caption(s) burned in" in m for m in log)

    def frame(path):
        raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", "1.0", "-i", str(path), "-frames:v", "1", "-f", "rawvideo",
                              "-pix_fmt", "gray", "-"], capture_output=True, check=True).stdout
        return np.frombuffer(raw, np.uint8).astype(int)
    assert np.abs(frame(project / "reel.mp4") - frame(project / "plain.mp4")).sum() > 50_000


@pytest.mark.skipif(not shutil.which("say"), reason="macOS say not available")
def test_narration_is_spoken_over_the_cuts(project):
    (project / "narration.txt").write_text("First scene here.\n-\nThird scene.\n")
    log, say = messages()
    reel.run(project, {"music": None, "beatSync": False}, say=say)
    out = project / "reel.mp4"
    assert any("narration line" in m for m in log)
    assert level(out, 0.4, 1.5) > level(project / "a.mp4", 0.4, 1.5) + 8


def test_a_narration_with_the_wrong_number_of_lines_stops_early_and_says_so(project):
    (project / "narration.txt").write_text("Only one line.\n")
    with pytest.raises(SystemExit, match="1 lines but 3 cuts"):
        reel.run(project, say=lambda _: None)
    assert not (project / "reel.mp4").exists()


# ---------------------------------------------------------------- watching

def test_cut_times_place_the_cuts_where_the_user_says_not_on_the_grid(project):
    (project / "reel.settings.json").write_text(json.dumps({"music": "song.wav", "cutTimes": [2.5, 6.1], "musicVolume": 1.0, "duck": False}))
    log, say = messages()
    reel.run(project, say=say)
    assert duration(project / "reel.mp4") == pytest.approx(6.1 + 2.9, abs=0.15)   # 2.5 + 3.6 + last cut as written
    assert any("Cuts placed at your 2 song time" in m for m in log) and not any("Beat:" in m for m in log)


def test_cut_times_are_song_times_so_music_start_shifts_the_reel(project):
    (project / "reel.settings.json").write_text(json.dumps({"music": "song.wav", "musicStart": 10, "cutTimes": [12.0]}))
    reel.run(project, say=lambda _: None)
    assert duration(project / "reel.mp4") == pytest.approx(2.0 + 3.2 + 2.9, abs=0.15)


def test_bad_cut_times_stop_before_rendering_and_say_why(project):
    (project / "reel.settings.json").write_text(json.dumps({"music": "song.wav", "cutTimes": [30.0]}))
    with pytest.raises(SystemExit, match="Cut 1 would run"):
        reel.run(project, say=lambda _: None)
    assert not (project / "reel.mp4").exists() and not (project / ".reel-work").exists()


def test_cut_times_without_music_are_refused(project):
    (project / "reel.settings.json").write_text(json.dumps({"cutTimes": [2.0]}))
    with pytest.raises(SystemExit, match="need music"):
        reel.run(project, say=lambda _: None)


def test_a_voiceover_file_is_laid_over_the_reel_at_its_start_time(project):
    ff("-f", "lavfi", "-i", "sine=frequency=500:duration=2", str(project / "me.wav"))
    (project / "reel.settings.json").write_text(json.dumps({"voiceover": "me.wav", "voiceoverStart": 3.0}))
    log, say = messages()
    reel.run(project, say=say)
    out = project / "reel.mp4"
    assert any("me.wav" in m and "3 s" in m for m in log)
    assert level_at(out, 3.3, 1.5, 500) > level_at(out, 0.3, 1.5, 500) + 20      # the voice is there only from 3 s


def test_a_voiceover_file_replaces_narration_txt(project):
    ff("-f", "lavfi", "-i", "sine=frequency=500:duration=1", str(project / "me.wav"))
    (project / "narration.txt").write_text("Only one line.\n")           # wrong length: would stop a render
    (project / "reel.settings.json").write_text(json.dumps({"voiceover": "me.wav"}))
    log, say = messages()
    reel.run(project, say=say)
    assert any("narration.txt is ignored" in m for m in log) and (project / "reel.mp4").exists()


def test_a_missing_voiceover_file_is_reported_before_rendering(project):
    with pytest.raises(SystemExit, match="voiceover file .*nope.wav is not there"):
        reel.run(project, {"voiceover": "nope.wav"}, say=lambda _: None)
    assert not (project / "reel.mp4").exists()


def test_a_narration_line_can_point_at_your_own_recording_for_that_cut(project):
    ff("-f", "lavfi", "-i", "sine=frequency=500:duration=1.5", str(project / "scene2.wav"))
    (project / "narration.txt").write_text("-\n@scene2.wav\n-\n")
    reel.run(project, {"music": None, "beatSync": False}, say=lambda _: None)
    out = project / "reel.mp4"
    # cut 2 starts at 3.3 s: the recording starts 0.3 s into it
    assert level_at(out, 3.8, 1.0, 500) > level_at(out, 0.5, 1.0, 500) + 12
    assert level_at(out, 3.8, 1.0, 500) > level_at(out, 6.5, 1.0, 500) + 12


def test_a_recording_that_does_not_exist_is_reported_before_rendering(project):
    (project / "narration.txt").write_text("-\n@nope.wav\n-\n")
    with pytest.raises(SystemExit, match="recording .*nope.wav, which is not there"):
        reel.run(project, {"music": None}, say=lambda _: None)
    assert not (project / "reel.mp4").exists()


def test_a_recording_longer_than_its_cut_gets_a_warning(project):
    ff("-f", "lavfi", "-i", "sine=frequency=500:duration=6", str(project / "long.wav"))
    (project / "narration.txt").write_text("-\n@long.wav\n-\n")
    log, say = messages()
    reel.run(project, {"music": None, "beatSync": False}, say=say)
    assert any("long.wav runs 6.0 s" in m for m in log)


@pytest.mark.skipif(not shutil.which("say"), reason="macOS say not available")
def test_recordings_and_spoken_lines_mix_in_one_narration_file(project):
    ff("-f", "lavfi", "-i", "sine=frequency=500:duration=1.5", str(project / "scene2.wav"))
    (project / "narration.txt").write_text("First scene here.\n@scene2.wav\n-\n")
    log, say = messages()
    reel.run(project, {"music": None, "beatSync": False}, say=say)
    assert any("2 narration line" in m for m in log)


def test_the_watch_notices_a_changed_recording_named_in_narration_txt(project):
    ff("-f", "lavfi", "-i", "sine=duration=1", str(project / "scene2.wav"))
    (project / "narration.txt").write_text("-\n@scene2.wav\n-\n")
    assert "scene2.wav" in reel.snapshot(project)


# ---- a reference video

@pytest.fixture
def with_reference(project):
    import test_style
    test_style.make_reference(project / "ref.mp4", [1.6, 2.4, 3.2, 1.6])           # cuts on its 0.8 s beat
    return project


def test_a_reference_reshapes_the_cut_lengths_but_keeps_the_reel_length(with_reference):
    (with_reference / "reel.settings.json").write_text(json.dumps({"reference": "ref.mp4", "beatSync": False}))
    before = (with_reference / "cuts.txt").read_text()
    log, say = messages()
    reel.run(with_reference, say=say)
    assert any(m.startswith("Reference: ") and "4 shots" in m for m in log)
    assert any("reshaped to the reference's rhythm" in m for m in log)
    assert duration(with_reference / "reel.mp4") == pytest.approx(9.4, abs=0.2)
    assert (with_reference / "cuts.txt").read_text() == before                      # your cuts.txt is never rewritten
    assert (with_reference / "style.json").exists() and (with_reference / "style-sheet.jpg").exists()


def test_match_pacing_can_be_switched_off_and_the_reference_is_then_only_measured(with_reference):
    (with_reference / "reel.settings.json").write_text(json.dumps({"reference": "ref.mp4", "beatSync": False, "matchPacing": False}))
    log, say = messages()
    reel.run(with_reference, say=say)
    assert not any("reshaped" in m for m in log)
    assert duration(with_reference / "reel.mp4") == pytest.approx(9.4, abs=0.15)


def test_a_reference_that_cannot_be_had_does_not_stop_the_reel(project):
    (project / "reel.settings.json").write_text(json.dumps({"reference": "nope.mp4", "beatSync": False}))
    log, say = messages()
    reel.run(project, say=say)
    assert (project / "reel.mp4").exists()
    assert any("without the reference" in m and "nope.mp4 is not in the project folder" in m for m in log)


def test_with_no_cuts_the_suggestion_aims_for_the_reference_and_never_uses_it_as_footage(with_reference):
    (with_reference / "cuts.txt").unlink()
    (with_reference / "reel.settings.json").write_text(json.dumps({"reference": "ref.mp4", "beatSync": False}))
    log, say = messages()
    reel.run(with_reference, say=say)
    cuts = (with_reference / "cuts.txt").read_text()
    assert "ref.mp4" not in "".join(line for line in cuts.splitlines() if not line.startswith("#"))
    assert any("Aiming for the reference's shot lengths" in m for m in log)


def test_a_reference_that_ignores_the_beat_stops_the_cuts_snapping_to_it(project):
    import test_style
    test_style.make_reference(project / "ref.mp4", [2.0, 2.4, 3.2, 1.6])           # cuts half a beat off its clicks
    (project / "reel.settings.json").write_text(json.dumps({"reference": "ref.mp4", "music": "song.wav"}))
    log, say = messages()
    reel.run(project, say=say)
    assert any("does not cut to its beat" in m for m in log) and not any(m.startswith("Beat:") for m in log)


def test_a_reference_that_cuts_on_the_beat_leaves_beat_snapping_on(with_reference):
    (with_reference / "reel.settings.json").write_text(json.dumps({"reference": "ref.mp4", "music": "song.wav"}))
    log, say = messages()
    reel.run(with_reference, say=say)
    assert any(m.startswith("Beat:") for m in log)


def test_the_watch_follows_a_reference_file_but_not_a_link(project):
    (project / "ref.mp4").write_bytes(b"x")
    (project / "reel.settings.json").write_text(json.dumps({"reference": "ref.mp4"}))
    assert "ref.mp4" in reel.snapshot(project)
    (project / "reel.settings.json").write_text(json.dumps({"reference": "https://example.com/v"}))
    assert not any(name.startswith("http") for name in reel.snapshot(project))


def test_the_watch_notices_a_changed_voiceover_file(project):
    ff("-f", "lavfi", "-i", "sine=duration=1", str(project / "me.wav"))
    (project / "reel.settings.json").write_text(json.dumps({"voiceover": "me.wav"}))
    assert "me.wav" in reel.snapshot(project)


def test_a_snapshot_changes_when_the_cuts_the_settings_or_a_clip_change(project):
    first = reel.snapshot(project)
    (project / "cuts.txt").write_text("a.mp4 0 2\n")
    second = reel.snapshot(project)
    assert second != first
    shutil.copy(project / "a.mp4", project / "c.mp4")
    assert reel.snapshot(project) != second
    assert "reel.mp4" not in reel.snapshot(project)


def test_the_watch_renders_first_then_again_after_a_change_has_settled(project):
    renders = []
    clock = {"n": 0}
    messages_ = []

    def sleep(_):
        clock["n"] += 1
        if clock["n"] == 2:                       # while waiting after the first render: cuts.txt is saved...
            (project / "cuts.txt").write_text("a.mp4 0 2\n")
        if clock["n"] == 3:                       # ...and saved again before things have settled
            (project / "cuts.txt").write_text("a.mp4 0 3\n")

    reel.watch(project, lambda: renders.append(clock["n"]), sleep=sleep, max_renders=2, say=messages_.append)
    assert len(renders) == 2 and renders[1] > renders[0]
    assert any("Change seen" in m for m in messages_)


def test_an_edit_made_during_a_render_triggers_the_next_one_without_waiting(project):
    calls = []

    def render():
        calls.append(1)
        if len(calls) == 1:
            (project / "cuts.txt").write_text("a.mp4 0 2\n")   # changed while rendering

    waits = []
    reel.watch(project, render, sleep=waits.append, max_renders=2, say=lambda _: None)
    assert len(calls) == 2
    assert reel.WATCHED  # and it never sat in the "waiting for changes" loop with interval sleeps
    assert waits.count(1.0) == 0


def test_a_failing_render_does_not_end_the_watch(project):
    calls = []

    def render():
        calls.append(1)
        raise RuntimeError("boom") if len(calls) == 1 else SystemExit("still broken")

    log = []
    touched = []

    def sleep(_):
        if not touched:                      # one edit, made while waiting, then quiet so the watch can settle
            touched.append(1)
            (project / "cuts.txt").write_text("a.mp4 0 2\n")

    reel.watch(project, render, sleep=sleep, max_renders=2, say=log.append)
    assert len(calls) == 2
    assert any("Render failed: boom" in m for m in log) and any("Not rendered: still broken" in m for m in log)


# ---------------------------------------------------------------- picture delay

def colour_reel(tmp_path, boundaries, late=0.0):
    """A 320x240 video with hard colour changes at `boundaries` seconds (+ late), 30 fps."""
    colours = ["red", "green", "blue", "yellow", "white"]
    parts, last = [], 0.0
    for i, b in enumerate(boundaries + [boundaries[-1] + 2]):
        end = b + (late if i < len(boundaries) else 0)
        parts.append(f"color=c={colours[i % 5]}:s=320x240:d={end - last:.3f}:r=30")
        last = end
    inputs = []
    for p in parts:
        inputs += ["-f", "lavfi", "-i", p]
    concat = "".join(f"[{i}:v]" for i in range(len(parts))) + f"concat=n={len(parts)}:v=1:a=0[v]"
    out = tmp_path / "colours.mp4"
    ff(*inputs, "-filter_complex", concat, "-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(out))
    return out


def test_the_picture_delay_is_measured_from_where_the_cuts_really_land(tmp_path):
    video = colour_reel(tmp_path, [3.0, 6.0, 9.0], late=0.06)
    delay = reel.picture_delay(video, [3.0, 3.0, 3.0, 2.0])
    assert delay == pytest.approx(0.06, abs=0.04)


def test_with_no_visible_cuts_the_constant_start_delay_is_used(tmp_path):
    ff("-f", "lavfi", "-i", "color=c=red:s=320x240:d=6:r=30", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(tmp_path / "flat.mp4"))
    assert reel.picture_delay(tmp_path / "flat.mp4", [3.0, 3.0]) == reel.VIDEO_START


def test_the_music_is_delayed_to_match_the_late_picture():
    from audiomix import build_graph
    assert "adelay=60:all=1,volume=" in build_graph(0, True, 0.5, False, 8.0, 1.5, music_delay_ms=60)
    assert "adelay" not in build_graph(0, True, 0.5, False, 8.0, 1.5)
