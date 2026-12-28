"""A project can't use as an input what its own render makes: under --watch every render would set off the next."""
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import reel  # noqa: E402
import shorts  # noqa: E402
import transcribe  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


@pytest.fixture(autouse=True)
def no_whisper(monkeypatch):
    monkeypatch.setattr(transcribe, "whisper", lambda language: lambda wav: [])


@pytest.fixture
def project(tmp_path) -> Path:
    for name in ("a.mp4", "reel.mp4", "old reel.mp4"):   # reel.mp4: an earlier render
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x240:d=1:r=30", "-f", "lavfi",
                        "-i", "sine=duration=1", "-pix_fmt", "yuv420p", "-shortest", str(tmp_path / name)], check=True)
    (tmp_path / "cuts.txt").write_text("a.mp4 0 1\n")
    (tmp_path / "status.json").write_text("{}")
    return tmp_path


def settings_of(folder: Path, **settings) -> None:
    (folder / "reel.settings.json").write_text(json.dumps({"beatSync": False, "reframe": False, **settings}))


def refused(folder: Path) -> str:
    with pytest.raises(SystemExit) as failed:
        reel.run(folder, say=lambda _: None)
    assert "is made by the render itself" in json.loads((folder / "status.json").read_text())["message"]
    return str(failed.value)


@pytest.mark.parametrize("name", ["reel.mp4", "Reel.MP4", "./reel.mp4", "status.json", "exports/reel.srt",
                                  ".reel-cache/x.wav", "shorts/teaser.mp4", "style-sheet.jpg"])
def test_what_a_render_makes_is_told_from_the_rest(project, name):
    (project / "shorts").mkdir()
    (project / "shorts" / "teaser.txt").write_text("a.mp4 0 1\n")
    assert shorts.is_output(project, name)


@pytest.mark.parametrize("name", ["a.mp4", "old reel.mp4", "reel_old.mp4", "clips/reel.mp4", "shorts/intro.mp4",
                                  "my exports/x.wav", "../reel.mp4"])
def test_other_files_are_not(project, name):
    assert not shorts.is_output(project, name)


@pytest.mark.parametrize("key,name", [("music", "reel.mp4"), ("voiceover", "reel.mp4"), ("music", "status.json"),
                                      ("reference", "reel.mp4")])
def test_a_setting_naming_an_output_is_refused(project, key, name):
    settings_of(project, **{key: name})
    assert f'"{key}" in reel.settings.json: {name}' in refused(project)


@pytest.mark.parametrize("file,text", [("cuts.txt", "reel.mp4 0 1\n"), ("narration.txt", "@reel.mp4\n"),
                                       ("layers.json", json.dumps({"version": 1, "layers": [
                                           {"id": "1", "kind": "media", "file": "a.mp4", "start": 0, "end": 1,
                                            "media": "style-sheet.jpg", "from": 0, "placement": "full"}]}))])
def test_a_project_file_naming_an_output_is_refused(project, file, text):
    (project / file).write_text(text)
    assert f"{file}" in refused(project)


@pytest.mark.parametrize("name", ["reel.mp4", "status.json"])
def test_the_watch_does_not_set_itself_off(project, name):
    settings_of(project, music=name)
    renders = []

    class Waiting(Exception):
        pass

    def sleep(_):
        raise Waiting

    def render():
        renders.append(1)
        reel.render_all(project, say=lambda _: None)

    with pytest.raises(Waiting):
        reel.watch(project, render, sleep=sleep, max_renders=4, say=lambda _: None)
    assert len(renders) == 1


def test_an_older_render_under_another_name_can_be_used(project):
    settings_of(project, music="old reel.mp4")
    (project / "cuts.txt").write_text("old reel.mp4 0 1\n")
    reel.run(project, say=lambda _: None)
    assert json.loads((project / "status.json").read_text())["state"] == "idle"


def test_a_look_of_watch_checks_each_name_once(project, monkeypatch):
    once = reel.snapshot(project)
    (project / "cuts.txt").write_text("a.mp4 0 1\na.mp4 0 0.5\n" * 20)
    asked = []
    real = shorts.is_output
    monkeypatch.setattr(shorts, "is_output", lambda folder, name: asked.append(name) or real(folder, name))
    assert list(reel.snapshot(project)) == list(once)
    assert "a.mp4" in asked and len(asked) == len(set(asked))
