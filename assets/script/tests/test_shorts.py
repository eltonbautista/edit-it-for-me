"""Shorts: shorts/<name>.txt beside the main cuts.txt, each rendered with its own settings into its own cache."""
import json
import shutil
from pathlib import Path

import pytest

import reel
import settings
import shorts
import transcribe
from test_reel import duration, ff, no_whisper  # noqa: F401  (no_whisper: no real Whisper here either)

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")

CASES = json.loads(Path(__file__).with_name("short_names.json").read_text(encoding="utf-8"))
SMALL = {"resolution": 720, "fps": 24, "reframe": False}


@pytest.mark.parametrize("case", CASES["names"], ids=lambda case: repr(case["name"]))
def test_names_are_those_the_app_accepts(case):
    assert (settings.short_name_problem(case["name"]) is None) == case["ok"]


@pytest.mark.parametrize("case", CASES["taken"], ids=lambda case: repr(case["name"]))
def test_a_name_differing_only_in_case_is_the_same_name(case):
    assert (settings.short_name_problem(case["name"], case["others"]) is None) == case["ok"]


def short(folder: Path, name: str, cuts: str, **options) -> None:
    (folder / "shorts").mkdir(exist_ok=True)
    (folder / "shorts" / f"{name}.txt").write_text(cuts, encoding="utf-8")
    (folder / "shorts" / f"{name}.settings.json").write_text(json.dumps({**SMALL, **options}), encoding="utf-8")


@pytest.fixture(scope="module")
def clips(tmp_path_factory) -> Path:
    folder = tmp_path_factory.mktemp("clips")
    for name, hz in (("a.mp4", 200), ("b.mp4", 300)):
        ff("-f", "lavfi", "-i", "testsrc2=s=320x180:r=24:d=6", "-f", "lavfi", "-i", f"sine=frequency={hz}:duration=6",
           "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
           str(folder / name))
    return folder


@pytest.fixture
def folder(tmp_path, clips) -> Path:
    for name in ("a.mp4", "b.mp4"):
        shutil.copy2(clips / name, tmp_path / name)
    (tmp_path / "cuts.txt").write_text("a.mp4 0 2\nb.mp4 0 1\n")
    (tmp_path / "reel.settings.json").write_text(json.dumps(SMALL))
    short(tmp_path, "teaser", "a.mp4 1 2\n", captions=True)
    short(tmp_path, "b only", "b.mp4 2 3.5\n")
    return tmp_path


def words(wav):
    return [{"start": 0, "end": 6, "avg_logprob": -0.1, "compression_ratio": 1.0, "no_speech_prob": 0.0, "text": "one two",
             "words": [{"start": 1.1, "end": 1.4, "word": " one", "probability": 0.9},
                       {"start": 2.1, "end": 2.4, "word": " two", "probability": 0.9}]}]


def render(folder: Path, **more):
    log = []
    made = reel.render_all(folder, say=log.append, transcriber=words, **more)
    return made, log


def shot_files(cache: Path):
    return {path.name: path.stat().st_mtime_ns for path in cache.glob("shot-*.mp4")}


def status(folder: Path) -> dict:
    return json.loads((folder / "status.json").read_text(encoding="utf-8"))


def test_it_renders_the_main_video_then_each_short_by_name_into_its_own_files(folder):
    before = (folder / "cuts.txt").read_text()
    made, log = render(folder)
    assert made == [folder / "reel.mp4", folder / "shorts" / "b only.mp4", folder / "shorts" / "teaser.mp4"]
    assert [duration(path) for path in made] == pytest.approx([3, 1.5, 1], abs=0.1)
    assert (folder / "cuts.txt").read_text() == before
    cache = folder / ".reel-cache"
    assert [len(shot_files(cache / part)) for part in ("", "b only", "teaser")] == [2, 1, 1]
    assert {"reel.srt", "reel.xml", "teaser.srt", "teaser.vtt", "teaser.txt", "teaser.xml"} <= {p.name for p in (folder / "exports").iterdir()}
    assert any(line.startswith('Short "teaser": Rendering 1 cuts') for line in log)
    assert any(line.startswith("Main video: ") for line in log)
    assert status(folder)["state"] == "idle" and "teaser.mp4" in status(folder)["message"]


def test_run_makes_one_short(folder):
    assert reel.run(folder, say=lambda _: None, transcriber=words, short="teaser") == folder / "shorts" / "teaser.mp4"
    assert not (folder / "reel.mp4").exists()
    with pytest.raises(SystemExit, match="shorts/gone.txt is not there"):
        reel.run(folder, say=lambda _: None, transcriber=words, short="gone")
    with pytest.raises(SystemExit, match="letters"):
        reel.run(folder, say=lambda _: None, transcriber=words, short="../cuts")


def test_only_the_short_that_changed_is_rendered_again(folder):
    render(folder)
    cache = folder / ".reel-cache"
    main = shot_files(cache)
    other = (folder / "shorts" / "b only.mp4").stat().st_mtime_ns
    short(folder, "teaser", "a.mp4 1 2.5\n", captions=True)
    made, _ = render(folder)
    assert made == [folder / "reel.mp4", folder / "shorts" / "teaser.mp4"]   # the main video's shots are all there
    assert shot_files(cache) == main
    assert (folder / "shorts" / "b only.mp4").stat().st_mtime_ns == other
    assert render(folder)[0] == [folder / "reel.mp4"]


def test_a_short_whose_render_was_deleted_is_made_again(folder):
    render(folder)
    (folder / "shorts" / "teaser.mp4").unlink()
    assert folder / "shorts" / "teaser.mp4" in render(folder)[0]


def test_no_version_deletes_what_another_needs(folder):
    """The main video plays both clips, each short one of them: every render leaves the others' files."""
    short(folder, "b only", "b.mp4 2 3.5\n", reframe=True, aspect="9:16")
    render(folder)
    cache = folder / ".reel-cache"
    def shared():
        return {path.name for pattern in ("sound-*.pcm", "faces-*.json") for path in cache.glob(pattern)}
    kept = shared()
    assert len(list(cache.glob("sound-*.pcm"))) == 2 and len(list(cache.glob("faces-*.json"))) == 1
    for name in ("teaser", None, "b only"):
        reel.run(folder, say=lambda _: None, transcriber=words, short=name)
        assert shared() == kept
    # once no version plays b.mp4, its sound goes
    (folder / "cuts.txt").write_text("a.mp4 0 2\n")
    short(folder, "b only", "a.mp4 2 3.5\n")
    render(folder)
    assert len(list(cache.glob("sound-*.pcm"))) == 1 and not list(cache.glob("faces-*.json"))


def test_a_short_that_fails_is_named_and_the_others_still_render(folder):
    short(folder, "broken", "gone.mp4 0 1\n")
    with pytest.raises(SystemExit, match='Short "broken" was not rendered: .*gone.mp4'):
        render(folder)
    assert (folder / "reel.mp4").exists() and (folder / "shorts" / "teaser.mp4").exists()
    assert status(folder)["state"] == "failed" and 'Short "broken"' in status(folder)["message"]


def test_a_problem_with_a_shorts_settings_names_its_file(folder):
    (folder / "shorts" / "teaser.settings.json").write_text('{"fit": "squash"}')
    with pytest.raises(SystemExit, match='shorts/teaser.settings.json: "fit"'):
        render(folder)


def test_a_failing_main_video_does_not_stop_the_shorts(folder):
    (folder / "cuts.txt").write_text("gone.mp4 0 1\n")
    with pytest.raises(SystemExit, match="Main video was not rendered"):
        render(folder)
    assert (folder / "shorts" / "teaser.mp4").exists()


def test_a_bad_name_or_a_link_in_shorts_is_left_out_with_a_note(folder, tmp_path_factory):
    (folder / "shorts" / "reel.txt").write_text("a.mp4 0 1\n")
    (folder / "shorts" / "a.b.txt").write_text("a.mp4 0 1\n")
    outside = tmp_path_factory.mktemp("outside") / "cuts.txt"
    outside.write_text("a.mp4 0 1\n")
    (folder / "shorts" / "linked.txt").symlink_to(outside)
    made, log = render(folder)
    assert len(made) == 3
    for name in ("reel.txt", "a.b.txt", "linked.txt"):
        assert any(f"shorts/{name} is left out" in line for line in log)
    assert "shorts/reel.txt is left out" in status(folder)["message"]
    assert not (folder / "shorts" / "linked.mp4").exists()


def test_a_shorts_folder_that_is_a_link_is_refused(tmp_path, clips):
    shutil.copy2(clips / "a.mp4", tmp_path / "a.mp4")
    (tmp_path / "elsewhere").mkdir()
    (tmp_path / "shorts").symlink_to(tmp_path / "elsewhere")
    with pytest.raises(SystemExit, match="shorts in the project folder is a link"):
        render(tmp_path)
    assert status(tmp_path)["state"] == "failed"


def test_narration_and_the_reference_go_with_the_main_video_only(folder):
    (folder / "narration.txt").write_text("@gone.wav\n\n")
    (folder / "shorts" / "teaser.settings.json").write_text(json.dumps({**SMALL, "reference": "gone.mp4"}))
    with pytest.raises(SystemExit) as failed:
        render(folder)
    assert "Main video was not rendered" in str(failed.value) and "Short" not in str(failed.value)
    assert not (folder / "style.json").exists()


def test_a_deleted_shorts_cache_goes_at_the_next_render(folder):
    render(folder)
    for suffix in ("txt", "settings.json", "mp4"):
        (folder / "shorts" / f"teaser.{suffix}").unlink()
    render(folder)
    assert not (folder / ".reel-cache" / "teaser").exists() and (folder / ".reel-cache" / "b only").is_dir()


def test_a_folder_without_shorts_keeps_the_cache_it_had(folder):
    shutil.rmtree(folder / "shorts")
    reel.run(folder, say=lambda _: None, transcriber=words)
    before = shot_files(folder / ".reel-cache")
    made, log = render(folder)
    assert made == [folder / "reel.mp4"] and shot_files(folder / ".reel-cache") == before
    assert not any("Main video" in line for line in log)


def test_a_short_named_like_cache_files_does_not_break_the_cleaning(folder):
    short(folder, "shot-1", "a.mp4 3 4\n")
    short(folder, "sound-x", "a.mp4 4 5\n")
    render(folder)
    assert render(folder)[0] == [folder / "reel.mp4"]


def test_the_watch_renders_the_versions_that_changed_and_no_others(folder):
    tried, made, log = {}, {}, []

    def once():
        made.clear()
        return reel.render_all(folder, say=log.append, transcriber=words, made=made, tried=tried)

    assert len(once()) == 3
    assert once() == []
    short(folder, "teaser", "a.mp4 1 3\n")
    assert once() == [folder / "shorts" / "teaser.mp4"]
    transcript = folder / "transcripts" / "b.mp4.json"
    transcript.write_text(transcript.read_text(encoding="utf-8").replace("one", "won"), encoding="utf-8")
    assert once() == [folder / "reel.mp4", folder / "shorts" / "b only.mp4"]
    (folder / "layers.json").write_text(json.dumps({"version": 1, "layers": []}))
    assert len(once()) == 3
    (folder / "cuts.txt").write_text("a.mp4 0 3\n")
    assert once() == [folder / "reel.mp4"]


def test_the_watch_keeps_saying_a_short_is_broken_without_rendering_it_again(folder):
    short(folder, "broken", "gone.mp4 0 1\n")
    tried = {}
    with pytest.raises(SystemExit):
        render(folder, tried=tried)
    before = status(folder)
    assert render(folder, tried=tried)[0] == [] and status(folder) == before
    (folder / "cuts.txt").write_text("a.mp4 0 3\n")
    log = []
    with pytest.raises(SystemExit, match="broken"):
        reel.render_all(folder, say=log.append, transcriber=words, tried=tried)
    assert any("Rendering" in line for line in log) and not any(line.startswith('Short "broken": ') for line in log)


def test_the_watch_looks_at_the_shorts(folder):
    before = reel.snapshot(folder)
    assert "shorts/teaser.txt" in before and "shorts/teaser.mp4" not in before
    short(folder, "teaser", "a.mp4 1 3\n")
    assert reel.snapshot(folder) != before
    short(folder, "new", "a.mp4 0 1\n")
    assert "shorts/new.txt" in reel.snapshot(folder)


@pytest.mark.parametrize("name", ["my reel", "my cuts", "teaser"])
def test_a_message_names_a_shorts_files_once(name):
    said = reel._for(name, f'reel.settings.json: bad, and cuts.txt line 1')
    assert said == f"shorts/{name}.settings.json: bad, and shorts/{name}.txt line 1"
    assert reel._for(name, said) == said
