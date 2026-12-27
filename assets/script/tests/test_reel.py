import json
import os
import shutil
import signal
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import applevision  # noqa: E402
import audiomix  # noqa: E402
import background  # noqa: E402
import cards  # noqa: E402
import exports  # noqa: E402
import media  # noqa: E402
import models  # noqa: E402
import reel  # noqa: E402
import reframe  # noqa: E402
import speakers  # noqa: E402
import studiosound  # noqa: E402
import suggest  # noqa: E402
import transcribe  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")

PERIOD = 0.8


@pytest.fixture(autouse=True)
def no_whisper(monkeypatch):
    """
    Every render transcribes its clips; a stand-in that hears nothing keeps real Whisper out of these tests, and
    words from a test's own transcriber are left without speakers.
    """
    monkeypatch.setattr(transcribe, "whisper", lambda language: lambda wav: [])
    monkeypatch.setattr(speakers, "label", lambda sound, words, count: words)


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
    there = {path.name for path in project.iterdir()}
    reel.run(project, say=lambda _: None)
    assert (project / "cuts.txt").read_text() == before
    assert {path.name for path in project.iterdir()} - there \
        == {"reel.mp4", ".reel-cache", "status.json", "transcripts", "exports"}
    assert [path.name for path in (project / "exports").iterdir()] == ["reel.xml"]   # no words, so no subtitles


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
    reel.run(tmp_path, {"firstCut": "highlights"}, say=say)
    assert (tmp_path / "cuts.txt").read_text().startswith("# Suggested by suggest.py")
    assert (tmp_path / "reel.mp4").exists()
    assert any("suggesting cuts" in m for m in log)


def test_a_missing_music_file_is_reported_before_anything_is_rendered(project):
    (project / "reel.settings.json").write_text(json.dumps({"music": "gone.mp3"}))
    with pytest.raises(SystemExit, match="gone.mp3"):
        reel.run(project, say=lambda _: None)
    assert not (project / "reel.mp4").exists()


def hello_there(wav):
    """A stand-in transcriber: every clip says the same two words."""
    return [{"start": 0.5, "end": 2.0, "text": "Hello there", "no_speech_prob": 0.0, "avg_logprob": -0.2,
             "compression_ratio": 1.0, "words": [{"start": 0.5, "end": 1.2, "word": " Hello"},
                                                {"start": 1.2, "end": 2.0, "word": " there"}]}]


def test_captions_come_from_the_transcripts_and_subtitle_files_are_written_either_way(project):
    log, say = messages()
    quick = {"beatSync": False, "music": "", "captions": False}
    reel.run(project, quick, say=say, transcriber=hello_there)
    srt = (project / "exports" / "reel.srt").read_text()
    assert srt.startswith("1\n00:00:00,500 --> 00:00:02,000\nHello there\n")
    timeline = ET.parse(project / "exports" / "reel.xml")
    assert int(timeline.findtext("sequence/duration")) == round(duration(project / "reel.mp4") * 30)
    assert not list((project / ".reel-cache").glob("caption-*"))
    plain = {p.name for p in (project / ".reel-cache").glob("shot-*")}

    reel.run(project, {**quick, "captions": True, "captionStyle": "highlight"}, say=say, transcriber=hello_there)
    assert any("caption(s)" in m for m in log)
    assert len(list((project / ".reel-cache").glob("caption-*"))) == 3   # one for each word said: two from a.mp4, and the second again from b.mp4
    captioned = {p.name for p in (project / ".reel-cache").glob("shot-*")}
    assert len(plain & captioned) == 1   # the cut with no words in it did not have to be encoded again

    reel.run(project, quick, say=say, transcriber=hello_there)
    assert not list((project / ".reel-cache").glob("caption-*"))


def test_captions_of_a_few_words_and_an_opening_title(project):
    long = [{"start": 0.0, "end": 3.0, "text": "This is how I edit my videos.", "no_speech_prob": 0.0,
             "avg_logprob": -0.2, "compression_ratio": 1.0,
             "words": [{"start": n * 0.4, "end": n * 0.4 + 0.4, "word": f" {word}"}
                       for n, word in enumerate("This is how I edit my videos.".split())]}]
    options = {"beatSync": False, "music": "", "captions": True, "captionLength": "short", "hook": ""}
    (project / "cuts.txt").write_text("a.mp4 0 3.3\n")
    (project / "shorts").mkdir()
    (project / "shorts" / "clip.txt").write_text("b.mp4 0 3\n")
    (project / "shorts" / "clip.settings.json").write_text(json.dumps({**options, "hook": "Watch this"}))
    for name in (None, "clip"):
        reel.run(project, None if name else options, say=lambda _: None, transcriber=lambda wav: long, short=name)
    cache = project / ".reel-cache"
    assert len(list(cache.glob("caption-*"))) == 2          # "This is how I" and "edit my videos"
    assert len(list(cache.glob("title-*"))) == len(list((cache / "clip").glob("title-*"))) == 1
    whole = (project / "exports" / "reel.srt").read_text()
    assert "This is how I edit my videos." in whole.replace("\n", " ")   # subtitle files keep whole lines
    marked = lambda name: [each.text for each in ET.parse(project / "exports" / name).iter("name")]
    assert "This is how I edit my videos" in marked("reel.xml") and "Watch this" in marked("clip.xml")


def test_captions_with_no_speech_say_so(project):
    log, say = messages()
    reel.run(project, {"captions": True}, say=say)
    assert any("no captions" in m for m in log) and (project / "reel.mp4").exists()


def test_narration_is_spoken_over_the_cuts(project):
    (project / "narration.txt").write_text("First scene here.\n-\nThird scene.\n")
    log, say = messages()
    reel.run(project, {"music": None, "beatSync": False}, say=say)
    out = project / "reel.mp4"
    assert any("narration line" in m for m in log)
    assert any("personal, non-commercial use only" in m for m in log)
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
    (with_reference / "reel.settings.json").write_text(json.dumps({"reference": "ref.mp4", "beatSync": False, "firstCut": "highlights"}))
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


# ---------------------------------------------------------------- exact timing

def solid_clip(path: Path, color: str, sound: str = "sine=frequency=200:duration=6") -> None:
    ff("-f", "lavfi", "-i", f"color=c={color}:s=360x640:r=30:d=6", "-f", "lavfi", "-i", sound,
       "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(path))


def colour_changes(video: Path):
    """The frames at which a red-and-blue reel changes colour."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(video), "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    red = [raw[i] > raw[i + 2] for i in range(0, len(raw), 3)]
    return [i for i in range(1, len(red)) if red[i] != red[i - 1]], len(red)


def test_cuts_land_on_the_planned_frame(tmp_path):
    solid_clip(tmp_path / "red.mp4", "red")
    solid_clip(tmp_path / "blue.mp4", "blue")
    cuts = [(("red.mp4", "blue.mp4")[i % 2], 0.1 + 0.21 * i, 0.31 + 0.017 * (i % 5)) for i in range(20)]
    (tmp_path / "cuts.txt").write_text("".join(f"{name} {start:.3f} {start + length:.3f}\n" for name, start, length in cuts))
    reel.run(tmp_path, say=lambda _: None)

    changes, frames = colour_changes(tmp_path / "reel.mp4")
    planned = [round(30 * sum(length for _, _, length in cuts[:i + 1])) for i in range(len(cuts))]
    assert len(changes) == len(cuts) - 1
    assert all(abs(found - at) <= 1 for found, at in zip(changes + [frames], planned))


def test_remove_pauses_keeps_narration_on_its_cut(tmp_path):
    solid_clip(tmp_path / "red.mp4", "red", "aevalsrc=0.02*sin(1256*t)*(lt(t\\,1)+gt(t\\,4)):d=6")   # 3 s of silence
    solid_clip(tmp_path / "blue.mp4", "blue", "anullsrc=r=48000:cl=mono:d=6")
    ff("-f", "lavfi", "-i", "sine=frequency=500:duration=1", str(tmp_path / "beep.wav"))
    (tmp_path / "cuts.txt").write_text("red.mp4 0 6\nblue.mp4 0 3\n")
    (tmp_path / "narration.txt").write_text("-\n@beep.wav\n")
    (tmp_path / "reel.settings.json").write_text(json.dumps({"removeSilence": True, "normalize": False}))
    reel.run(tmp_path, say=lambda _: None)

    (change,), _ = colour_changes(tmp_path / "reel.mp4")
    assert 3.0 < change / 30 < 4.0                                   # the pause is gone from the first cut
    out = tmp_path / "reel.mp4"
    assert level_at(out, change / 30 + 0.4, 0.8, 500) > level_at(out, change / 30 - 0.5, 0.7, 500) + 20
    assert level_at(out, change / 30 + 0.4, 0.8, 500) > level_at(out, change / 30 + 1.6, 1.0, 500) + 20


def test_max_length_trims_the_last_shot(project):
    reel.run(project, {"beatSync": False, "maxLength": 5.0}, say=lambda _: None)
    assert duration(project / "reel.mp4") == pytest.approx(5.0, abs=0.05)


def test_sounds_and_shots_a_render_no_longer_uses_are_deleted(project):
    reel.run(project, {"beatSync": False}, say=lambda _: None)
    cache = project / ".reel-cache"
    assert len(list(cache.glob("sound-*"))) == 2 and len(list(cache.glob("shot-*"))) == 3
    assert len(list(cache.glob("faces-*.json"))) == 2
    (project / "cuts.txt").write_text("a.mp4 0 3.3\n")
    reel.run(project, {"beatSync": False}, say=lambda _: None)
    assert len(list(cache.glob("sound-*"))) == 1 and len(list(cache.glob("shot-*"))) == 1
    assert len(list(cache.glob("faces-*.json"))) == 1


def test_face_positions_are_kept_while_face_following_is_off(project):
    reel.run(project, {"beatSync": False}, say=lambda _: None)
    reel.run(project, {"beatSync": False, "reframe": False}, say=lambda _: None)
    assert len(list((project / ".reel-cache").glob("faces-*.json"))) == 2


# ---------------------------------------------------------------- studio sound

def quietened(raw, output):
    """A stand-in for the cleaning that can be heard to have happened: it turns the clip down by 40 dB."""
    (np.fromfile(raw, np.int16) // 100).tofile(output)


@pytest.fixture
def plain(project) -> Path:
    """The project without music or evening out, so the reel's loudness is that of the clips' own sound."""
    (project / "reel.settings.json").write_text(json.dumps({"normalize": False}))
    return project


def test_studio_sound_is_off_unless_asked_for(project, monkeypatch):
    monkeypatch.setattr(studiosound, "clean", lambda raw, output: pytest.fail("cleaned"))
    reel.run(project, {"beatSync": False}, say=lambda _: None)


def test_studio_sound_cleans_each_clip_once_without_encoding_any_picture_again(plain, monkeypatch):
    project = plain
    monkeypatch.setattr(studiosound, "clean", quietened)
    reel.run(project, {"beatSync": False}, say=lambda _: None)
    cache = project / ".reel-cache"
    before = {p.name: p.stat().st_mtime_ns for p in cache.glob("shot-*")}
    loud = level(project / "reel.mp4", 0, 3)
    log, say = messages()

    reel.run(project, {"beatSync": False, "studioSound": True}, say=say)

    assert level(project / "reel.mp4", 0, 3) < loud - 30
    assert {p.name: p.stat().st_mtime_ns for p in cache.glob("shot-*")} == before
    assert [m for m in log if m.startswith("Cleaning")] == ["Cleaning the sound of a.mp4 (1 of 2)",
                                                            "Cleaning the sound of b.mp4 (2 of 2)"]
    assert len(list(cache.glob("sound-*"))) == 4   # the clips' own sound is still needed, and kept

    monkeypatch.setattr(studiosound, "clean", lambda raw, output: pytest.fail("cleaned again"))
    log.clear()
    reel.run(project, {"beatSync": False, "studioSound": True}, say=say)
    assert not any(m.startswith("Cleaning") for m in log)
    reel.run(project, {"beatSync": False}, say=say)
    assert level(project / "reel.mp4", 0, 3) == pytest.approx(loud, abs=0.5)
    assert len(list(cache.glob("sound-*"))) == 4   # switching it back on costs nothing

    (project / "cuts.txt").write_text("a.mp4 0 3.3\n")
    reel.run(project, {"beatSync": False, "studioSound": True}, say=say)
    assert len(list(cache.glob("sound-*"))) == 2


def test_a_clip_that_cannot_be_cleaned_keeps_its_own_sound_and_says_so(plain, monkeypatch):
    project = plain
    def clean(raw, output):
        raise RuntimeError("noise\nit broke")

    reel.run(project, {"beatSync": False}, say=lambda _: None)
    loud = level(project / "reel.mp4", 0, 3)
    monkeypatch.setattr(studiosound, "clean", clean)
    log, say = messages()

    reel.run(project, {"beatSync": False, "studioSound": True}, say=say)

    assert level(project / "reel.mp4", 0, 3) == pytest.approx(loud, abs=0.5)
    assert "Note: Studio Sound is not used for a.mp4: it broke" in log
    assert log[-1].endswith("Studio Sound was not used for a.mp4, b.mp4: the terminal says why")


def test_a_clip_with_no_sound_is_not_cleaned(tmp_path, monkeypatch):
    ff("-f", "lavfi", "-i", "color=s=64x64:r=30:d=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(tmp_path / "mute.mp4"))
    (tmp_path / "cuts.txt").write_text("mute.mp4 0 2\n")
    monkeypatch.setattr(studiosound, "clean", lambda raw, output: pytest.fail("cleaned"))
    log, say = messages()
    reel.run(tmp_path, {"studioSound": True}, say=say)
    assert not any("Studio" in m or m.startswith("Cleaning") for m in log)


def test_a_clip_that_cannot_be_rendered_says_why(project, monkeypatch):
    import render

    def broken(*_args, **_kwargs):
        raise RuntimeError("ffmpeg failed: boom")

    monkeypatch.setattr(render, "render_picture", broken)
    with pytest.raises(SystemExit, match="The render failed:\n.*boom"):
        reel.run(project, say=lambda _: None)
    assert not (project / ".reel-work").exists()


# ---------------------------------------------------------------- shape, size, frame rate

def picture(path: Path) -> dict:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate",
                          "-of", "json", str(path)], capture_output=True, text=True, check=True).stdout
    return json.loads(out)["streams"][0]


@pytest.mark.parametrize("aspect, size", [("9:16", (720, 1280)), ("16:9", (1280, 720)), ("1:1", (720, 720)), ("4:5", (720, 900))])
def test_each_shape_gives_its_size(tmp_path, aspect, size):
    solid_clip(tmp_path / "red.mp4", "red")
    (tmp_path / "cuts.txt").write_text("red.mp4 0 1\n")
    (tmp_path / "reel.settings.json").write_text(json.dumps({"aspect": aspect, "resolution": 720, "fps": 25}))
    reel.run(tmp_path, say=lambda _: None)
    got = picture(tmp_path / "reel.mp4")
    assert (got["width"], got["height"]) == size and got["r_frame_rate"] == "25/1"


def test_song_times_are_placed_on_the_chosen_frame_rates_frames(tmp_path):
    solid_clip(tmp_path / "red.mp4", "red")
    solid_clip(tmp_path / "blue.mp4", "blue")
    click_wav(tmp_path / "song.wav")
    (tmp_path / "cuts.txt").write_text("red.mp4 0 3\nblue.mp4 0 2\n")
    (tmp_path / "reel.settings.json").write_text(json.dumps({"music": "song.wav", "cutTimes": [2.52], "fps": 24}))
    reel.run(tmp_path, say=lambda _: None)
    (change,), _ = colour_changes(tmp_path / "reel.mp4")
    assert change == 60                                  # 2.52 s at 24 fps; counted at 30 fps first it would be frame 61


def test_beat_and_pacing_count_in_the_chosen_frame_rate(with_reference, monkeypatch):
    import beats
    import style
    counted = []

    def spying(real, at):
        def spy(*args):
            counted.append((real.__name__, args[at]))
            return real(*args)
        return spy

    monkeypatch.setattr(beats, "snap_lengths", spying(beats.snap_lengths, 2))
    monkeypatch.setattr(style, "pace_lengths", spying(style.pace_lengths, 2))
    (with_reference / "reel.settings.json").write_text(json.dumps({"reference": "ref.mp4", "music": "song.wav", "fps": 60}))
    reel.run(with_reference, say=lambda _: None)
    assert counted == [("pace_lengths", 60), ("snap_lengths", 60)]


# ---------------------------------------------------------------- the first cut

def test_the_first_cut_keeps_every_clip_whole(project):
    (project / "cuts.txt").unlink()
    for name in ("reel_before.mp4", "reel_before2.mp4", "reel_narrated.mp4", "reel_captioned.mp4"):   # earlier renders
        shutil.copy(project / "a.mp4", project / name)                 # are not footage
    (project / "reel.settings.json").write_text(json.dumps({"reference": "ref.mp4"}))
    shutil.copy(project / "a.mp4", project / "ref.mp4")               # nor is the reference
    reel.run(project, {"matchPacing": False, "beatSync": False}, say=lambda _: None)
    lines = [line for line in (project / "cuts.txt").read_text().splitlines() if not line.startswith("#")]
    assert lines == ["a.mp4 0 end", "b.mp4 0 end"]
    assert duration(project / "reel.mp4") == pytest.approx(16.0, abs=0.15)


def test_a_clip_that_cuts_txt_would_read_as_a_comment_is_left_out_and_said_so(tmp_path):
    solid_clip(tmp_path / "red.mp4", "red")
    shutil.copy(tmp_path / "red.mp4", tmp_path / "#2 take.mp4")
    log, say = messages()
    reel.run(tmp_path, say=say)
    assert "#2 take" not in (tmp_path / "cuts.txt").read_text()
    assert any("#2 take.mp4" in m and "rename" in m for m in log)
    end = status(tmp_path)["message"]                                  # the app shows only the last message
    assert end.startswith("Done: ") and "#2 take.mp4" in end and "rename" in end


def test_following_a_reference_a_first_cut_is_highlights_even_when_set_to_everything(with_reference):
    (with_reference / "cuts.txt").unlink()
    (with_reference / "reel.settings.json").write_text(json.dumps({"reference": "ref.mp4", "beatSync": False, "firstCut": "everything"}))
    reel.run(with_reference, say=lambda _: None)
    assert (with_reference / "cuts.txt").read_text().startswith("# Suggested by suggest.py")


# ---------------------------------------------------------------- transcripts

def test_the_clips_in_the_cuts_are_transcribed_before_rendering_and_only_once(project):
    shutil.copy(project / "a.mp4", project / "unused.mp4")
    log, say = messages()
    reel.run(project, {"beatSync": False}, say=say)
    assert sorted(path.name for path in (project / "transcripts").iterdir()) == ["a.mp4.json", "b.mp4.json"]
    assert [m for m in log if m.startswith("Transcribing")] == ["Transcribing 1 of 2: a.mp4", "Transcribing 2 of 2: b.mp4"]
    assert log.index("Transcribing 2 of 2: b.mp4") < log.index("Rendering 3 cuts...")
    log.clear()
    reel.run(project, {"beatSync": False}, say=say)
    assert not any(m.startswith("Transcribing") for m in log)


# ---------------------------------------------------------------- nothing outside the folder

def outside_names(project: Path, outside: Path):
    os.symlink(outside, project / "link.mp4")
    return {"up": f"../{outside.parent.name}/{outside.name}", "absolute": str(outside), "link": "link.mp4"}


PLACES = {
    "cuts.txt line 1": lambda p, name: (p / "cuts.txt").write_text(f"{name} 0 2\n"),
    '"music"': lambda p, name: (p / "reel.settings.json").write_text(json.dumps({"music": name})),
    '"voiceover"': lambda p, name: (p / "reel.settings.json").write_text(json.dumps({"voiceover": name})),
    '"reference"': lambda p, name: (p / "reel.settings.json").write_text(json.dumps({"reference": f" {name} "})),
    "narration.txt": lambda p, name: (p / "narration.txt").write_text(f"-\n@{name}\n-\n"),
}


def nothing_may_run(monkeypatch):
    def refuse(*args, **kwargs):
        raise AssertionError(f"a program was started: {args}")
    monkeypatch.setattr(subprocess, "Popen", refuse)


@pytest.mark.parametrize("how", ["up", "absolute", "link"])
@pytest.mark.parametrize("where", list(PLACES))
def test_a_file_outside_the_folder_is_refused_before_anything_runs(project, tmp_path_factory, monkeypatch, where, how):
    outside = tmp_path_factory.mktemp("elsewhere") / "x.mp4"
    shutil.copy(project / "a.mp4", outside)
    name = outside_names(project, outside)[how]
    PLACES[where](project, name)
    nothing_may_run(monkeypatch)
    with pytest.raises(SystemExit) as stop:
        reel.run(project, say=lambda _: None)
    assert where in str(stop.value) and name in str(stop.value) and "outside the project folder" in str(stop.value)
    assert not (project / "reel.mp4").exists() and not (project / ".reel-cache").exists()


@pytest.mark.parametrize("first_cut", ["everything", "highlights"])
def test_a_linked_clip_from_elsewhere_is_refused_before_a_first_cut_looks_at_it(project, tmp_path_factory, monkeypatch, first_cut):
    outside = tmp_path_factory.mktemp("elsewhere") / "x.mp4"
    shutil.copy(project / "a.mp4", outside)
    os.symlink(outside, project / "link.mp4")
    (project / "cuts.txt").unlink()
    nothing_may_run(monkeypatch)
    with pytest.raises(SystemExit, match="link.mp4 is outside the project folder"):
        reel.run(project, {"firstCut": first_cut}, say=lambda _: None)
    assert not (project / "cuts.txt").exists()


def test_cuts_rewritten_while_the_reference_is_fetched_are_checked_again(project, tmp_path_factory, monkeypatch):
    import style
    outside = tmp_path_factory.mktemp("elsewhere") / "x.mp4"
    shutil.copy(project / "a.mp4", outside)

    def slow_fetch(*_args):
        (project / "cuts.txt").write_text(f"{outside} 0 2\n")
        return {"error": "blocked"}

    monkeypatch.setattr(style, "ensure", slow_fetch)
    (project / "reel.settings.json").write_text(json.dumps({"reference": "https://example.com/v"}))
    with pytest.raises(SystemExit, match="cuts.txt line 1: .*outside the project folder"):
        reel.run(project, say=lambda _: None)
    assert not (project / "reel.mp4").exists()


def test_a_clip_in_a_subfolder_still_works(project):
    (project / "day one").mkdir()
    shutil.move(str(project / "a.mp4"), str(project / "day one" / "a.mp4"))
    (project / "cuts.txt").write_text("day one/a.mp4 0 2\n")
    reel.run(project, {"beatSync": False}, say=lambda _: None)
    assert duration(project / "reel.mp4") == pytest.approx(2.0, abs=0.15)


# ---------------------------------------------------------------- status.json

def status(folder: Path) -> dict:
    return json.loads((folder / "status.json").read_text())


def test_status_says_what_it_is_doing_and_then_that_it_is_done(project):
    seen = []
    before = time.time() * 1000
    reel.run(project, say=lambda message: seen.append((message, status(project))))
    assert all(got["state"] == "working" and got["message"] == message for message, got in seen)
    end = status(project)
    assert end["state"] == "idle" and end["message"].startswith("Done: ") and end["updated"] >= before
    assert "status.json" not in reel.snapshot(project)          # or --watch would set itself off


@pytest.mark.parametrize("error, reason", [(None, "gone.mp3"), (KeyboardInterrupt(), "The render was stopped"),
                                           (ValueError("boom"), "boom")])
def test_status_says_why_a_render_failed(project, monkeypatch, error, reason):
    if error is None:
        (project / "reel.settings.json").write_text(json.dumps({"music": "gone.mp3"}))
    else:
        import render

        def broken(*_args, **_kwargs):
            raise error

        monkeypatch.setattr(render, "render_picture", broken)
    with pytest.raises(BaseException):
        reel.run(project, say=lambda _: None)
    assert status(project)["state"] == "failed" and reason in status(project)["message"]


def test_a_long_step_keeps_the_status_fresh(tmp_path, monkeypatch):
    monkeypatch.setattr(reel, "HEARTBEAT", 0.01)
    with reel._reporting(tmp_path, lambda _: None) as say:
        say("Encoding...")
        first = status(tmp_path)["updated"]
        time.sleep(0.1)
        later = status(tmp_path)
    assert later["updated"] > first and later["message"] == "Encoding..."


# ---------------------------------------------------------------- files that are not what their name says

def playlist(folder: Path, outside_dir: Path, name: str) -> None:
    """A playlist under an ordinary name, leading to a file outside the folder."""
    outside = outside_dir / "private.ts"
    ff("-f", "lavfi", "-i", "testsrc2=s=320x180:d=2", "-f", "lavfi", "-i", "sine=duration=2", "-f", "mpegts", str(outside))
    (folder / name).write_text(f"#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n{outside}\n#EXT-X-ENDLIST\n")


@pytest.mark.parametrize("where", ["cuts.txt line 1", '"music"', '"voiceover"', "narration.txt"])
def test_a_playlist_named_by_the_project_is_refused_before_it_is_read(project, tmp_path_factory, where):
    name = "trap.mp4"
    playlist(project, tmp_path_factory.mktemp("elsewhere"), name)
    PLACES[where](project, name)
    with pytest.raises(SystemExit) as stop:
        reel.run(project, say=lambda _: None)
    assert where in str(stop.value) and f"{name} is not a video or sound file" in str(stop.value)
    assert not (project / "reel.mp4").exists() and not (project / ".reel-cache").exists()


def test_a_playlist_given_as_the_reference_is_not_measured(project, tmp_path_factory):
    playlist(project, tmp_path_factory.mktemp("elsewhere"), "ref.mp4")
    (project / "reel.settings.json").write_text(json.dumps({"reference": "ref.mp4"}))
    log, say = messages()
    reel.run(project, say=say)
    assert any("without the reference" in m and "a playlist" in m for m in log)
    assert not (project / "style-sheet.jpg").exists()


@pytest.mark.parametrize("first_cut", ["everything", "highlights"])
def test_a_first_cut_leaves_out_files_that_are_not_footage(tmp_path, first_cut):
    ff("-f", "lavfi", "-i", "testsrc2=s=640x360:d=8:r=30", "-f", "lavfi", "-i", "sine=duration=8", "-c:v", "libx264",
       "-pix_fmt", "yuv420p", "-shortest", str(tmp_path / "a.mp4"))
    shutil.copy(tmp_path / "a.mp4", tmp_path / " lead.mp4")
    shutil.copy(tmp_path / "a.mp4", tmp_path / "song.mp4")
    ff("-f", "lavfi", "-i", "sine=duration=2", "-c:a", "libopus", str(tmp_path / "voice.webm"))
    (tmp_path / "half.mp4").write_bytes(b"not a video")
    (tmp_path / "reel.settings.json").write_text(json.dumps({"music": "song.mp4", "voiceover": "voice.webm"}))
    log, say = messages()
    reel.run(tmp_path, {"firstCut": first_cut}, say=say)
    cut = [line for line in (tmp_path / "cuts.txt").read_text().splitlines() if not line.startswith("#")]
    assert cut and all(line.startswith("a.mp4 ") for line in cut)
    assert any("left out half.mp4" in m for m in log) and any("left out  lead.mp4" in m for m in log)


@pytest.mark.parametrize("line", ["a.mp4 -3 2", "a.mp4 0 -1", "a.mp4 nan end", "a.mp4 0 inf"])
def test_times_that_are_not_seconds_from_the_start_are_refused(project, line):
    (project / "cuts.txt").write_text(line + "\n")
    with pytest.raises(SystemExit, match="cuts.txt line 1: "):
        reel.run(project, say=lambda _: None)


def test_a_clip_that_could_not_be_transcribed_is_still_said_when_the_reel_is_done(project):
    def fails(_wav):
        raise RuntimeError("Whisper failed:\nno such language")

    reel.run(project, say=lambda _: None, transcriber=fails)
    end = status(project)
    assert end["state"] == "idle" and end["message"].startswith("Done: ")
    assert "No transcript for a.mp4, b.mp4" in end["message"]


# ---------------------------------------------------------------- watching the transcripts

def watched(project, during_first_render=lambda made: None, after=lambda: None, renders=3):
    """How often --watch renders, with real transcripts written by the first render."""
    made, calls, waits = {}, [], []

    def render():
        calls.append(1)
        reel.run(project, say=lambda _: None, made=made)
        if len(calls) == 1:
            during_first_render(made)

    class Quiet(Exception):
        pass

    def sleep(seconds):
        if seconds == 1.0:
            waits.append(1)
            if len(waits) == 1:
                after()
            elif len(waits) > 3:
                raise Quiet

    try:
        reel.watch(project, render, sleep=sleep, max_renders=renders, say=lambda _: None, made=made)
    except Quiet:
        pass
    return len(calls)


def correct(project):
    path = project / "transcripts" / "a.mp4.json"
    data = json.loads(path.read_text())
    data["words"] = [{"start": 1.0, "end": 1.5, "text": "corrected", "speaker": None}]
    path.write_text(json.dumps(data))


def test_the_watch_does_not_render_again_for_the_transcripts_it_wrote_itself(project):
    assert watched(project) == 1


def test_a_corrected_word_renders_again(project):
    assert watched(project, after=lambda: correct(project), renders=2) == 2


def test_a_word_corrected_while_it_renders_renders_again(project):
    assert watched(project, during_first_render=lambda _: correct(project), renders=2) == 2


# ---------------------------------------------------------------- the finished reel is in step

FLASH = "lt(mod(t+0.0001\\,1)\\,0.1)"   # a tenth of a second at the start of every second


def reel_onsets(video: Path):
    """When each flash starts and when each beep starts, in seconds, in the finished (mixed) reel."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(video), "-vf", "scale=1:1,format=gray", "-f", "rawvideo", "-"],
                         capture_output=True, check=True).stdout
    lit = np.frombuffer(raw, np.uint8) > 60
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(video), "-ac", "1", "-ar", "48000", "-f", "f32le", "-"],
                         capture_output=True, check=True).stdout
    sound = np.abs(np.frombuffer(raw, np.float32))
    loud = sound[:len(sound) // 48 * 48].reshape(-1, 48).max(axis=1) > 0.08   # a value per millisecond
    return (np.flatnonzero(lit[1:] & ~lit[:-1]) + 1) / 30, (np.flatnonzero(loud[1:] & ~loud[:-1]) + 1) / 1000


@pytest.mark.parametrize("name, late_picture, late_sound", [
    ("v.mp4", 0, 0), ("v.mts", 0, 0), ("v.mts", 0.25, 0), ("v.mts", 0, 0.25),
])
def test_picture_and_sound_are_in_step_in_the_finished_reel(tmp_path, name, late_picture, late_sound):
    ff("-f", "lavfi", "-i", f"color=black:s=360x640:r=30:d=20,drawbox=c=white:t=fill:enable='{FLASH}'",
       "-f", "lavfi", "-i", f"aevalsrc='if({FLASH}\\,0.5*sin(2*PI*1000*t)\\,0)':s=48000:d=20",
       "-c:v", "libx264", "-preset", "ultrafast", "-g", "60", "-pix_fmt", "yuv420p", "-c:a", "aac", str(tmp_path / "s.mp4"))
    # the two streams as a camera might record them: one of them starting a little after the other
    ff("-itsoffset", str(late_picture), "-i", str(tmp_path / "s.mp4"), "-itsoffset", str(late_sound), "-i",
       str(tmp_path / "s.mp4"), "-map", "0:v", "-map", "1:a", "-c", "copy", str(tmp_path / name))
    (tmp_path / "s.mp4").unlink()
    starts = [3.5, 10.4, 1.6, 15.7, 7.4]
    (tmp_path / "cuts.txt").write_text("".join(f"{name} {s} {round(s + 1.2, 1)}\n" for s in starts))
    (tmp_path / "reel.settings.json").write_text(json.dumps({"normalize": False, "resolution": 720}))
    flashes, beeps = reel_onsets(reel.run(tmp_path, say=lambda _: None))
    for onsets, late in ((flashes, late_picture), (beeps, late_sound)):
        due = [n * 1.2 + ((late - s) % 1) for n, s in enumerate(starts)]
        assert len(onsets) == len(due) and np.abs(onsets - due).max() < 0.034


def test_the_speakers_setting_reaches_the_transcript(project, monkeypatch):
    asked = []
    monkeypatch.setattr(speakers, "label", lambda sound, words, count: asked.append(count) or words)
    (project / "reel.settings.json").write_text('{"speakers": 3}')
    heard = [{"start": 0.1, "end": 0.5, "text": "hi", "words": [{"start": 0.1, "end": 0.5, "word": "hi"}]}]
    reel.run(project, {"beatSync": False, "reframe": False}, say=lambda _: None, transcriber=lambda wav: heard)
    assert set(asked) == {3}


def titles(folder: Path, *found) -> None:
    (folder / "layers.json").write_text(json.dumps({"version": 1, "layers": [
        {"id": str(n), "file": file, "start": start, "end": end, "kind": "title", "text": text, "subtitle": None,
         "style": "lower-third"} for n, (file, start, end, text) in enumerate(found)]}), encoding="utf-8")


def shots_of(folder: Path):
    return {p.name: p.stat().st_mtime_ns for p in (folder / ".reel-cache").glob("shot-*")}


def test_a_title_encodes_again_only_the_shots_it_is_on(project):
    reel.run(project)
    before = shots_of(project)
    titles(project, ("b.mp4", 1.5, 2.5, "Maria Lopez"))
    reel.run(project)
    titled = shots_of(project)
    assert len(set(before) - set(titled)) == 1 and len(set(titled) - set(before)) == 1
    titles(project, ("b.mp4", 1.5, 2.5, "Maria Lopes"))
    reel.run(project)
    assert len(set(titled) - set(shots_of(project))) == 1
    (project / "layers.json").unlink()
    reel.run(project)
    assert set(shots_of(project)) == set(before)
    assert not list((project / ".reel-cache").glob("title-*"))


def test_an_empty_layers_file_changes_nothing(project):
    reel.run(project)
    before = shots_of(project)
    titles(project)
    reel.run(project)
    assert shots_of(project) == before


def test_an_invalid_layers_file_stops_the_render_with_the_reason(project):
    (project / "layers.json").write_text('{"version": 1, "layers": [{}]}', encoding="utf-8")
    with pytest.raises(SystemExit, match="layers.json: layer 1"):
        reel.run(project)
    assert not (project / "reel.mp4").exists()
    assert "layers.json" in status(project)["message"]


def test_the_watch_notices_a_changed_layers_file(project):
    before = reel.snapshot(project)
    titles(project, ("a.mp4", 0, 1, "Hello"))
    assert reel.snapshot(project) != before


def broll(folder: Path, *found) -> None:
    (folder / "layers.json").write_text(json.dumps({"version": 1, "layers": [
        {"id": str(n), "file": file, "start": start, "end": end, "kind": "media", "media": name, "from": 0,
         "placement": placement} for n, (file, start, end, name, placement) in enumerate(found)]}), encoding="utf-8")


def sound_of(path: Path) -> bytes:
    return subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-c:a", "copy", "-f", "adts", "-"],
                          check=True, capture_output=True).stdout


def test_broll_changes_only_the_shots_it_is_on_and_never_the_sound(project):
    (project / "stills").mkdir()
    ff("-f", "lavfi", "-i", "color=red:s=200x200", "-frames:v", "1", str(project / "stills" / "logo.png"))
    reel.run(project)
    before, sound = shots_of(project), sound_of(project / "reel.mp4")
    broll(project, ("b.mp4", 1.5, 2.5, "stills/logo.png", "corner"), ("b.mp4", 3, 3.5, "a.mp4", "full"))
    reel.run(project)
    assert len(set(before) - set(shots_of(project))) == 1
    assert sound_of(project / "reel.mp4") == sound
    (project / "layers.json").unlink()
    reel.run(project)
    assert set(shots_of(project)) == set(before)


def test_the_watch_notices_a_replaced_picture_in_a_subfolder(project):
    (project / "stills").mkdir()
    broll(project, ("a.mp4", 0, 1, "stills/logo.png", "full"))
    before = reel.snapshot(project)
    (project / "stills" / "logo.png").write_bytes(b"x")
    assert reel.snapshot(project) != before


def test_missing_broll_stops_before_the_slow_work_and_says_which(project, monkeypatch):
    monkeypatch.setattr(transcribe, "ensure", lambda *a, **k: pytest.fail("it went on to transcribe"))
    broll(project, ("a.mp4", 0, 1, "gone.mp4", "full"))
    with pytest.raises(SystemExit, match="gone.mp4 is not there"):
        reel.run(project)
    assert "gone.mp4" in status(project)["message"]


@pytest.mark.parametrize("first_cut", ["everything", "highlights"])
def test_a_first_cut_leaves_the_broll_out(tmp_path, first_cut):
    for name in ("talk.mp4", "extra.mp4"):
        ff("-f", "lavfi", "-i", "testsrc2=s=320x240:d=4:r=30", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(tmp_path / name))
    (tmp_path / "reel.settings.json").write_text(json.dumps({"firstCut": first_cut}))
    broll(tmp_path, ("talk.mp4", 0, 1, "extra.mp4", "full"))
    reel.run(tmp_path, {"beatSync": False, "reframe": False}, say=lambda _: None)
    cuts = (tmp_path / "cuts.txt").read_text()
    assert "talk.mp4" in cuts and "extra.mp4" not in cuts


# ---------------------------------------------------------------- the background

@pytest.fixture
def cut_out(monkeypatch):
    """A stand-in for the background model that takes the left half of every picture for a person."""
    asked = []

    def predict(rgb):
        asked.append(1)
        answer = np.zeros((192, 192), np.float32)
        answer[:, :96] = 1
        return answer

    monkeypatch.setattr(models, "fetch", lambda name: Path("unused"))
    monkeypatch.setattr(applevision, "available", lambda: False)
    monkeypatch.setattr(background, "_predict", predict)
    return asked


def pixel(path: Path, x: int, y: int, when: float = 0) -> np.ndarray:
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(when), "-i", str(path), "-frames:v", "1", "-vf",
                          f"scale=in_color_matrix=bt709,format=rgb24,crop=1:1:{x}:{y}", "-f", "rawvideo", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).astype(int)


QUICK = {"beatSync": False, "music": "", "resolution": 720, "reframe": False}


def test_the_background_is_replaced_and_another_colour_does_not_run_the_model_again(project, cut_out):
    log, say = messages()
    reel.run(project, {**QUICK, "background": "#FF0000"}, say=say)
    assert np.abs(pixel(project / "reel.mp4", 600, 600) - (255, 0, 0)).max() <= 6
    asked = len(cut_out)
    assert asked and any(m.startswith("Cutting out the background: ") for m in log), log

    reel.run(project, {**QUICK, "background": "#0000FF"}, say=say)
    assert np.abs(pixel(project / "reel.mp4", 600, 600) - (0, 0, 255)).max() <= 6
    assert len(cut_out) == asked


def test_turning_the_background_off_reuses_the_shots_and_keeps_the_mattes(project, cut_out):
    cache = project / ".reel-cache"
    reel.run(project, QUICK, say=lambda m: None)
    plain = {p.name for p in cache.glob("shot-*")}
    reel.run(project, {**QUICK, "background": "blur"}, say=lambda m: None)
    mattes = {p.name for p in cache.glob("matte-*")}
    assert mattes and not plain & {p.name for p in cache.glob("shot-*")}

    reel.run(project, QUICK, say=lambda m: None)

    assert {p.name for p in cache.glob("shot-*")} == plain
    assert {p.name for p in cache.glob("matte-*")} == mattes   # so turning it on again costs no model
    (project / "cuts.txt").write_text("b.mp4 1 4.2\n")
    reel.run(project, QUICK, say=lambda m: None)
    assert 0 < len(list(cache.glob("matte-*"))) < len(mattes)   # a.mp4's are no longer used


def test_the_background_stretches_with_no_person_are_named_when_done(project, cut_out, monkeypatch):
    monkeypatch.setattr(background, "_predict", lambda rgb: np.zeros((192, 192), np.float32))
    log, say = messages()
    reel.run(project, {**QUICK, "background": "#FF0000"}, say=say)
    assert "No person found in a.mp4" in log[-1] and log[-1].startswith("Done: ")


VIOLET = (120, 60, 180)     # not a colour the clips have


def behind(folder: Path, **more) -> None:
    """A picture behind whoever talks in a.mp4, from 1 to 2 s of it."""
    Image.new("RGB", (720, 1280), VIOLET).save(folder / "flat.png")
    layer = {"id": "1", "kind": "media", "file": "a.mp4", "start": 1, "end": 2, "media": "flat.png", "from": 0,
             "placement": "behind", **more}
    (folder / "layers.json").write_text(json.dumps({"version": 1, "layers": [layer]}))


def test_a_picture_goes_behind_whoever_talks(project, cut_out):
    behind(project)
    log, say = messages()
    reel.run(project, QUICK, say=say)
    shown = project / "reel.mp4"
    for when, there in ((0.5, False), (1.5, True), (2.5, False)):
        flat = np.abs(pixel(shown, 100, 200, when) - VIOLET).max() <= 6
        assert flat == there, when
    # the left half of the footage stands at the right
    assert np.abs(pixel(shown, 600, 850, 1.5) - VIOLET).max() > 60
    assert np.abs(pixel(shown, 100, 850, 1.5) - VIOLET).max() <= 6
    assert any(m.startswith("Cutting out who is talking: ") for m in log), log
    asked, shots = len(cut_out), {p.name for p in (project / ".reel-cache").glob("shot-*")}
    assert asked < 60      # only what the picture is behind: 30 frames, and not the whole reel

    behind(project, spot="left")
    reel.run(project, QUICK, say=say)
    assert len(cut_out) == asked and len(shots - {p.name for p in (project / ".reel-cache").glob("shot-*")}) == 1
    assert np.abs(pixel(shown, 100, 850, 1.5) - VIOLET).max() > 60


def test_a_card_is_drawn_from_its_words_and_again_when_they_change(project, cut_out):
    def card(*lines):
        layer = {"id": "1", "kind": "media", "file": "a.mp4", "start": 1, "end": 2, "media": cards.name_for("1"), "from": 0,
                 "placement": "behind", "card": {"look": "number", "lines": list(lines)}}
        (project / "layers.json").write_text(json.dumps({"version": 1, "layers": [layer]}))

    def yellow():
        """How much of the upper part of the reel at 1.5 s is in the highlight colour."""
        raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", "1.5", "-i", str(project / "reel.mp4"), "-frames:v", "1", "-vf",
                              "scale=in_color_matrix=bt709,format=rgb24,crop=720:540:0:0", "-f", "rawvideo", "-"],
                             capture_output=True, check=True).stdout
        frame = np.frombuffer(raw, np.uint8).reshape(-1, 3).astype(int)
        return (np.abs(frame - (255, 212, 0)).max(axis=1) < 40).mean()

    card("8", "things")
    reel.run(project, QUICK, say=lambda m: None)
    eight = yellow()
    assert eight > 0.02 and (project / cards.name_for("1")).is_file()
    card("1", "things")
    reel.run(project, QUICK, say=lambda m: None)
    assert 0.005 < yellow() < 0.8 * eight


TALK = "We reached 3,000 daily active users. And now we go on to something else for a while."


def talking(text=TALK):
    """A stand-in for Whisper: every clip says this, a word every 0.3 s."""
    words = [{"start": n * 0.3, "end": n * 0.3 + 0.25, "word": f" {word}"} for n, word in enumerate(text.split())]
    return lambda wav: [{"start": 0, "end": words[-1]["end"], "text": text, "no_speech_prob": 0, "avg_logprob": -0.1,
                         "compression_ratio": 1, "words": words}]


def in_colour(path: Path, colour, when: float, part="720:540:0:0") -> float:
    """How much of a part of the reel is of a colour."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(when), "-i", str(path), "-frames:v", "1", "-vf",
                          f"scale=in_color_matrix=bt709,format=rgb24,crop={part}", "-f", "rawvideo", "-"],
                         capture_output=True, check=True).stdout
    return (np.abs(np.frombuffer(raw, np.uint8).reshape(-1, 3).astype(int) - colour).max(axis=1) < 24).mean()


NIGHT = (17, 19, 24)   # what the card of a number is on


@pytest.mark.parametrize("look", ["above", "behind"])
def test_graphics_come_up_by_themselves_on_what_is_said(project, cut_out, look):
    (project / "cuts.txt").write_text("a.mp4 0 6\n")
    log, say = messages()
    reel.run(project, {**QUICK, "popups": look}, say=say, transcriber=talking())
    layer, = json.loads((project / "layers.json").read_text())["layers"]
    assert layer["auto"] is True and layer["card"]["lines"] == ["3,000", "daily active users"]
    assert (project / layer["media"]).is_file()
    assert layer["start"] == pytest.approx(0.55)
    assert in_colour(project / "reel.mp4", NIGHT, 0.4) < 0.01 < 0.2 < in_colour(project / "reel.mp4", NIGHT, 1.2)
    assert in_colour(project / "reel.mp4", NIGHT, 5) < 0.01
    assert any("Placed 1 graphic(s)" in m for m in log), log

    reel.run(project, QUICK, say=say, transcriber=talking())   # off again: it stays in the file, unseen
    assert in_colour(project / "reel.mp4", NIGHT, 1.2) < 0.01
    assert json.loads((project / "layers.json").read_text())["layers"] == [layer]
    assert (project / layer["media"]).is_file()


def test_a_graphic_changed_in_the_app_is_drawn_into_its_new_file_and_the_old_one_goes(project):
    (project / "cuts.txt").write_text("a.mp4 0 6\n")
    options = {**QUICK, "popups": "above"}
    reel.run(project, options, say=lambda _: None, transcriber=talking())
    path = project / "layers.json"
    layer, = json.loads(path.read_text())["layers"]
    # as the app saves it: under another name, and no longer one that came by itself
    changed = {**layer, "media": "graphics/card-new.png", "card": {"look": "words", "lines": ["A lot"]}}
    del changed["auto"]
    path.write_text(json.dumps({"version": 1, "layers": [changed]}))
    reel.run(project, options, say=lambda _: None, transcriber=talking())
    assert json.loads(path.read_text())["layers"] == [changed]
    assert {file.name for file in (project / "graphics").iterdir()} == {"card-new.png", "made.json"}


def test_the_watch_does_not_render_again_for_the_graphics_it_placed_itself(project, monkeypatch):
    monkeypatch.setattr(transcribe, "whisper", lambda language: talking())
    options = {**QUICK, "music": None, "popups": "above"}
    (project / "reel.settings.json").write_text(json.dumps(options))
    (project / "shorts").mkdir()
    for name, look in (("same", "above"), ("other", "off")):
        (project / "shorts" / f"{name}.txt").write_text("b.mp4 0 3\n")
        (project / "shorts" / f"{name}.settings.json").write_text(json.dumps({**options, "popups": look}))
    made, tried, count = {}, {}, []

    def render():
        count.append([path.name for path in reel.render_all(project, say=lambda _: None, made=made, tried=tried)])

    render()
    now = reel.snapshot(project)
    assert json.loads((project / "layers.json").read_text())["layers"] and made["layers.json"] == now["layers.json"]
    render()
    assert count == [["reel.mp4", "other.mp4", "same.mp4"], []]
    assert reel.render_all(project, say=lambda _: None)[1:] == []   # nor does the next command make the shorts again

    before = reel.snapshot(project)
    Image.new("RGB", (40, 40), "red").save(project / "users.png")   # said, so it is shown from now on
    assert reel.snapshot(project) != before
    render()
    assert count[-1] == ["reel.mp4", "same.mp4"]
    assert "users.png" in {layer["media"] for layer in json.loads((project / "layers.json").read_text())["layers"]}

    (project / "users.png").unlink()   # and it is no reason to stop when it has gone
    render()
    assert {"reel.mp4", "same.mp4"} <= set(count[-1])


def test_a_look_on_the_command_is_kept_as_the_apps_button_keeps_it(project, monkeypatch, capsys):
    """Or the app would show the project without it, and while --watch runs it could not be changed there."""
    path, seen = project / "reel.settings.json", []
    path.write_text('{"fit": "blur", "later": 1}')
    monkeypatch.setenv("REEL_NO_REEXEC", "1")
    monkeypatch.setattr(reel.signal, "signal", lambda *_: None)
    monkeypatch.setattr(reel, "render_all", lambda folder, overrides: seen.append((overrides, json.loads(path.read_text()))))
    reel.main([str(project), "--look", "behind", "--no-captions"])
    (overrides, kept), = seen
    assert (kept["popups"], kept["captionLength"], kept["fit"], kept["later"]) == ("behind", "short", "blur", 1)
    assert "look" not in overrides and overrides["captions"] is False   # this one is for the one run, as it was
    assert "reel.settings.json" in capsys.readouterr().out
    before = path.stat().st_mtime_ns
    reel.main([str(project), "--look", "behind"])
    assert path.stat().st_mtime_ns == before and not capsys.readouterr().out


def test_a_picture_that_is_not_to_come_up_is_no_change(project):
    before = reel.snapshot(project)
    Image.new("RGB", (40, 40), "red").save(project / "users.png")
    assert reel.snapshot(project) == before


def test_graphics_that_come_by_themselves_never_hide_footage_nobody_is_in(project, cut_out, monkeypatch):
    monkeypatch.setattr(background, "_predict", lambda rgb: np.zeros((192, 192), np.float32))
    (project / "cuts.txt").write_text("a.mp4 0 6\n")
    log, say = messages()
    reel.run(project, {**QUICK, "popups": "behind"}, say=say, transcriber=talking())
    assert in_colour(project / "reel.mp4", NIGHT, 1.2) < 0.01
    assert any("nobody is seen" in m for m in log) and "fills the frame" not in log[-1]


def test_over_several_cameras_those_that_come_by_themselves_fill_the_frame(tmp_path):
    from layers import Placed
    from render import Format, Panel, Shot
    one, other = tmp_path / "a.mp4", tmp_path / "b.mp4"
    split = Shot(one, 0, 90, (Panel(one, 0, (0, 0, 1, 0.5)), Panel(other, 0, (0, 0.5, 1, 0.5))))
    graphic = {"id": "g", "file": "a.mp4", "start": 0, "end": 2, "kind": "media", "media": "graphics/g.png", "from": 0,
               "card": {"look": "words", "lines": ["Hi"]}, "placement": "behind", "auto": True}
    title = {"id": "t", "file": "a.mp4", "start": 0, "end": 2, "kind": "title", "text": "Hi", "style": "headline", "auto": True}
    placed = [Placed(graphic, 0, 60), Placed(title, 0, 60)]   # a mark someone gave a title means nothing
    log, say = messages()
    assert reel._over_somebody(placed, [split], tmp_path, Format(1080, 1920, 30), tmp_path, say) == placed
    assert log == []


def test_an_opening_title_keeps_off_the_face(project, monkeypatch):
    asked = []

    def head(path, seconds, size, start=0.0, cache=None):
        asked.append((path.name, start, seconds))
        return 0.3, 0.02, 0.7, 0.45

    monkeypatch.setattr(reframe, "head", head)
    (project / "cuts.txt").write_text("a.mp4 1 7\n")
    options = {**QUICK, "captions": False, "hook": "Watch this now"}
    reel.run(project, options, say=lambda _: None)
    white = lambda part: in_colour(project / "reel.mp4", (255, 255, 255), 2.0, part)
    high, low = "720:300:0:100", "720:300:0:700"
    assert asked == [("a.mp4", 1.0, 4.0)] and white(low) > 0.1 and white(high) < 0.05
    monkeypatch.setattr(reframe, "head", lambda *_, **__: None)
    reel.run(project, options, say=lambda _: None)
    assert white(high) > 0.1 and white(low) < 0.05


def test_they_wait_for_the_opening_title(project):
    (project / "cuts.txt").write_text("a.mp4 0 7\n")
    words = talking("Hello there my friends and hello. " + "So then we go on. " + "We reached 3,000 daily active users.")
    reel.run(project, {**QUICK, "popups": "above", "hook": "Watch"}, say=lambda _: None, transcriber=words)
    layer, = json.loads((project / "layers.json").read_text())["layers"]
    assert layer["start"] < 4 < layer["end"] - 1
    top = "720:200:0:200"
    assert in_colour(project / "reel.mp4", NIGHT, 3.8, top) < 0.01 < in_colour(project / "reel.mp4", NIGHT, 4.2, top)


def test_every_other_sentence_is_closer_and_the_timeline_has_the_cuts_as_they_are(project):
    (project / "cuts.txt").write_text("a.mp4 0 7\n")
    words = talking("This is what I do here. Then I say something else. And then comes the third one.")
    reel.run(project, QUICK, say=lambda _: None, transcriber=words)
    before, clips = shots_of(project), len(list(ET.parse(project / "exports" / "reel.xml").iter("clipitem")))
    reel.run(project, {**QUICK, "zoomCuts": True}, say=lambda _: None, transcriber=words)
    assert len(before) == 1 and len(shots_of(project)) == 3
    assert duration(project / "reel.mp4") == pytest.approx(7, abs=0.05)
    assert len(list(ET.parse(project / "exports" / "reel.xml").iter("clipitem"))) == clips


def test_a_picture_with_nobody_to_put_it_behind_fills_the_frame(project, cut_out, monkeypatch):
    monkeypatch.setattr(background, "_predict", lambda rgb: np.zeros((192, 192), np.float32))
    behind(project)
    log, say = messages()
    reel.run(project, QUICK, say=say)
    for at in ((100, 200), (600, 1200)):
        assert np.abs(pixel(project / "reel.mp4", *at, 1.5) - VIOLET).max() <= 6
    assert "No person found in a.mp4" in log[-1] and "fills the frame there" in log[-1]


def test_without_the_model_nothing_goes_behind_and_that_is_said_before_anything_slow(project, tmp_path, monkeypatch):
    monkeypatch.setattr(applevision, "available", lambda: False)
    monkeypatch.setattr(models, "CACHE", tmp_path / "no-models")
    behind(project)
    with pytest.raises(SystemExit, match="Nothing can be put behind whoever talks: could not download"):
        reel.run(project, QUICK, say=lambda m: None, transcriber=lambda wav: pytest.fail("transcribed"))


@pytest.mark.parametrize("name, why", [("room.png", "room.png is not there"), ("../room.png", "outside the project")])
def test_a_missing_background_picture_stops_before_anything_slow(project, cut_out, name, why):
    with pytest.raises(SystemExit, match=why):
        reel.run(project, {**QUICK, "background": name}, say=lambda m: None,
                 transcriber=lambda wav: pytest.fail("transcribed"))
    assert not (project / "reel.mp4").exists() and not (project / "transcripts").exists() and not cut_out


def test_a_model_that_cannot_be_downloaded_stops_before_anything_slow(project, tmp_path, monkeypatch):
    monkeypatch.setattr(applevision, "available", lambda: False)
    monkeypatch.setattr(models, "CACHE", tmp_path / "no-models")
    with pytest.raises(SystemExit, match="background can't be changed: could not download"):
        reel.run(project, {**QUICK, "background": "blur"}, say=lambda m: None,
                 transcriber=lambda wav: pytest.fail("transcribed"))
    assert not (project / "reel.mp4").exists() and json.loads((project / "status.json").read_text())["state"] == "failed"


# ---------------------------------------------------------------- the music start

def no_mix(monkeypatch):
    """A mix that loops an empty input never ends, so these tests must not reach it."""
    monkeypatch.setattr(audiomix, "mix", lambda *a, **k: pytest.fail("it went on to mix"))


def test_a_music_start_past_the_end_of_the_song_stops_before_anything_slow(project, monkeypatch):
    no_mix(monkeypatch)
    monkeypatch.setattr(transcribe, "ensure", lambda *a, **k: pytest.fail("it went on to transcribe"))
    (project / "reel.settings.json").write_text(json.dumps({"music": "song.wav", "musicStart": 60}))
    with pytest.raises(SystemExit, match=r'"Music starts at \(s\)" is 60, but song.wav is only 40.0 s long'):
        reel.run(project, say=lambda _: None)
    assert status(project)["state"] == "failed"


def test_a_song_with_nothing_left_after_the_start_is_never_looped(project, monkeypatch):
    no_mix(monkeypatch)
    real = audiomix.duration   # the song does not say how long it is, so only what is taken from it can tell
    monkeypatch.setattr(audiomix, "duration", lambda path: 0.0 if Path(path).name == "song.wav" else real(path))
    (project / "reel.settings.json").write_text(json.dumps({"music": "song.wav", "musicStart": 60}))
    with pytest.raises(SystemExit, match=r'nothing of song.wav left to play from "Music starts at \(s\)"'):
        reel.run(project, say=lambda _: None)


# ---------------------------------------------------------------- a cuts.txt that appears during the first cut

THEIRS = "b.mp4 1 3\n"


def writes_cuts_then(monkeypatch, project, module, name):
    """`module.name` first saves a cuts.txt, as the app or Claude would while it runs."""
    real = getattr(module, name)

    def while_saving(*args, **kwargs):
        (project / "cuts.txt").write_text(THEIRS)
        return real(*args, **kwargs)

    monkeypatch.setattr(module, name, while_saving)


@pytest.mark.parametrize("first_cut,module,name", [("highlights", suggest, "suggest_folder"), ("everything", media, "playable")])
def test_a_cuts_file_saved_during_the_first_cut_is_kept_and_rendered(project, monkeypatch, first_cut, module, name):
    (project / "cuts.txt").unlink()
    writes_cuts_then(monkeypatch, project, module, name)
    log, say = messages()
    reel.run(project, {"firstCut": first_cut, "beatSync": False}, say=say)
    assert (project / "cuts.txt").read_text() == THEIRS
    assert duration(project / "reel.mp4") == pytest.approx(2.0, abs=0.15)
    end = status(project)["message"]
    assert end.startswith("Done: ") and "cuts.txt was saved while the first cut was being made" in end
    assert "were not used" in end and "changed while rendering" not in end
    assert not any("Wrote cuts.txt" in m for m in log) and not list(project.glob("*.part*"))


def test_a_cuts_file_saved_while_nothing_could_be_suggested_is_rendered(project, monkeypatch):
    (project / "cuts.txt").unlink()

    def nothing(*args, **kwargs):
        (project / "cuts.txt").write_text(THEIRS)
        return suggest.Suggestion([], [])

    monkeypatch.setattr(suggest, "suggest_folder", nothing)
    reel.run(project, {"firstCut": "highlights", "beatSync": False}, say=lambda _: None)
    assert (project / "cuts.txt").read_text() == THEIRS


def test_the_first_cut_is_written_on_a_disk_without_hard_links(project, monkeypatch):
    (project / "cuts.txt").unlink()

    def unsupported(*args, **kwargs):
        raise OSError(45, "Operation not supported")

    monkeypatch.setattr(os, "link", unsupported)
    reel.run(project, {"firstCut": "everything", "beatSync": False}, say=lambda _: None)
    assert "a.mp4 0 end" in (project / "cuts.txt").read_text() and not list(project.glob("*.part*"))


# ---------------------------------------------------------------- edits made during the first render

def watched_from_nothing(project, monkeypatch, during=lambda: None, first_cut="everything"):
    """--watch, as main() runs it, on a folder with no cuts.txt yet; what each render made."""
    (project / "cuts.txt").unlink()
    edits = [during]

    def hear(_wav):   # the transcripts are made after cuts.txt, so this is in the middle of the first render
        if edits:
            edits.pop()()
        return []

    monkeypatch.setattr(transcribe, "whisper", lambda language: hear)
    made, tried, done, waits = {}, {}, [], []
    overrides = {"firstCut": first_cut, "beatSync": False}

    def render():
        done.append(reel.render_all(project, overrides, say=lambda _: None, made=made, tried=tried))

    class Quiet(Exception):
        pass

    def sleep(seconds):
        if seconds == 1.0:
            waits.append(1)
            if len(waits) > 3:
                raise Quiet

    try:
        reel.watch(project, render, sleep=sleep, max_renders=5, say=lambda _: None, made=made)
    except Quiet:
        pass
    return done, render


@pytest.mark.parametrize("edit", [
    lambda project: (project / "cuts.txt").write_text("a.mp4 1 3\n"),
    lambda project: (project / "reel.settings.json").write_text(json.dumps({"music": "song.wav", "maxLength": 2})),
    lambda project: (project / "layers.json").write_text(json.dumps({"version": 1, "layers": []})),
    lambda project: os.utime(project / "a.mp4", ns=(1, 1)),
], ids=["cuts", "settings", "layers", "clip"])
def test_an_edit_made_during_the_first_render_is_rendered_by_the_watch(project, monkeypatch, edit):
    done, _ = watched_from_nothing(project, monkeypatch, during=lambda: edit(project))
    assert [bool(made) for made in done] == [True, True]


def test_the_watch_does_not_render_again_for_the_first_cut_it_wrote(project, monkeypatch):
    ff("-f", "lavfi", "-i", "sine=duration=2", "-c:a", "aac", str(project / "c.mp4"))   # footage the cuts leave out
    done, render = watched_from_nothing(project, monkeypatch)
    assert [bool(made) for made in done] == [True]
    render()   # as when another version's file changes
    assert done[-1] == []


def test_the_watch_settles_after_a_cuts_file_saved_during_the_first_cut(project, monkeypatch):
    writes_cuts_then(monkeypatch, project, suggest, "suggest_folder")
    done, _ = watched_from_nothing(project, monkeypatch, first_cut="highlights")
    assert 1 <= len(done) <= 2 and (project / "cuts.txt").read_text() == THEIRS


# ---------------------------------------------------------------- what the Done message says

def editing_while_it_renders(edit):
    """A transcriber that makes `edit` once, in the middle of the render."""
    edits = [edit]

    def hear(_wav):
        if edits:
            edits.pop()()
        return []

    return hear


def test_the_done_message_says_what_changed_while_rendering(project, monkeypatch):
    def edit():
        (project / "cuts.txt").write_text("a.mp4 1 3\n")
        (project / "layers.json").write_text(json.dumps({"version": 1, "layers": []}))

    monkeypatch.setattr(transcribe, "whisper", lambda language: editing_while_it_renders(edit))
    reel.render_all(project, say=lambda _: None)
    end = status(project)["message"]
    assert end.startswith("Done: ") and "cuts.txt, layers.json changed while rendering: render again" in end


@pytest.mark.parametrize("cuts", [True, False], ids=["with cuts", "first cut"])
def test_the_done_message_says_nothing_changed_when_nothing_did(project, cuts):
    if not cuts:
        (project / "cuts.txt").unlink()
    reel.render_all(project, say=lambda _: None)
    assert "changed while rendering" not in status(project)["message"]


def test_under_the_watch_a_change_is_not_said_as_it_renders_again_itself(project, monkeypatch):
    monkeypatch.setattr(transcribe, "whisper",
                        lambda language: editing_while_it_renders(lambda: (project / "cuts.txt").write_text("a.mp4 1 3\n")))
    reel.render_all(project, say=lambda _: None, tried={})
    assert "changed while rendering" not in status(project)["message"]


def test_exports_that_cannot_be_written_do_not_fail_the_render(project):
    (project / "exports" / "reel.xml").mkdir(parents=True)
    reel.run(project, say=lambda _: None)
    end = status(project)
    assert end["state"] == "idle" and end["message"].startswith("Done: reel.mp4")
    assert "exports/reel.xml could not be written: " in end["message"] and str(project) not in end["message"]
    assert (project / "reel.mp4").is_file()


@pytest.mark.parametrize("writer,left,gone", [
    ("write_timeline", ["reel.srt", "reel.txt", "reel.vtt"], "exports/reel.xml"),
    ("write_exports", ["reel.xml"], "exports/reel.srt, .vtt and .txt"),
])
def test_an_export_of_an_earlier_edit_is_not_left_to_pass_for_this_one(project, monkeypatch, writer, left, gone):
    words = lambda _wav: [{"start": 0.5, "end": 1.5, "text": "Hello", "words": [{"start": 0.5, "end": 1.5, "word": "Hello"}],
                           "language": "en", "no_speech_prob": 0.0, "avg_logprob": -0.1, "compression_ratio": 1.0}]
    reel.run(project, say=lambda _: None, transcriber=words)
    assert sorted(f.name for f in (project / "exports").iterdir()) == ["reel.srt", "reel.txt", "reel.vtt", "reel.xml"]

    def full(*args, **kwargs):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(exports, writer, full)
    reel.run(project, say=lambda _: None)
    assert sorted(f.name for f in (project / "exports").iterdir()) == left
    assert f"{gone} could not be written: [Errno 28] No space left on device" in status(project)["message"]


# ---------------------------------------------------------------- your own reel_ files, subfolders, signals

def test_a_clip_of_your_own_named_reel_is_footage(tmp_path):
    for name, color in (("reel_01.mp4", "red"), ("reel_old.mp4", "blue")):
        solid_clip(tmp_path / name, color)
    reel.run(tmp_path, say=lambda _: None)
    cut = [line for line in (tmp_path / "cuts.txt").read_text().splitlines() if not line.startswith("#")]
    assert cut == ["reel_01.mp4 0 end", "reel_old.mp4 0 end"]


def test_the_watch_notices_a_replaced_clip_in_a_subfolder(project):
    (project / "sub").mkdir()
    shutil.copy(project / "a.mp4", project / "sub" / "c.mp4")
    (project / "cuts.txt").write_text("sub/c.mp4 0 2\n")
    before = reel.snapshot(project)
    os.utime(project / "sub" / "c.mp4", ns=(1, 1))
    assert reel.snapshot(project) != before


# a render that never ends, run as the command is
STUCK = """
import sys, time
sys.path.insert(0, sys.argv[1])
import reel
reel.use_project_python = lambda: None
def stuck(*args):
    print("ready", flush=True)
    time.sleep(60)
reel._make = stuck
reel.main([sys.argv[2]])
"""


def stuck_render(project, **kwargs):
    child = subprocess.Popen([sys.executable, "-c", STUCK, str(SCRIPT_DIR), str(project)], stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, text=True, **kwargs)
    assert child.stdout.readline() == "ready\n"
    return child


@pytest.mark.parametrize("stop", [signal.SIGTERM, signal.SIGHUP], ids=["terminated", "terminal closed"])
def test_a_render_that_is_stopped_from_outside_says_so(project, stop):
    with stuck_render(project) as child:
        child.send_signal(stop)
        child.wait(timeout=20)
    end = status(project)
    assert (end["state"], end["message"]) == ("failed", "The render was stopped")


def test_a_render_started_to_outlive_the_terminal_still_does(project):
    with stuck_render(project, preexec_fn=lambda: signal.signal(signal.SIGHUP, signal.SIG_IGN)) as child:   # nohup
        child.send_signal(signal.SIGHUP)
        time.sleep(0.5)
        assert child.poll() is None
        child.kill()
