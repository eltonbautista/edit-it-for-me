"""A render that fails gives its real reason, in the terminal and in status.json."""
import json
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import reel  # noqa: E402

FFMPEG = subprocess.CalledProcessError(1, ["ffmpeg", "-i", "song.mp3"], stderr=b"Invalid data found\n")
ERRORS = [(SystemExit("clip c.mp4 is not there"), "clip c.mp4 is not there"),
          (RuntimeError("the encoder gave up"), "the encoder gave up"),
          (ValueError(), "ValueError"),
          (FFMPEG, "ffmpeg failed: Invalid data found")]


def project(folder: Path, shorts: bool) -> Path:
    (folder / "cuts.txt").write_text("a.mp4 0 1\n")
    if shorts:
        (folder / "shorts").mkdir()
        (folder / "shorts" / "teaser.txt").write_text("a.mp4 0 1\n")
    return folder


def failing(monkeypatch, error: BaseException) -> None:
    def make(*_):
        raise error

    monkeypatch.setattr(reel, "_make", make)


def status(folder: Path) -> dict:
    return json.loads((folder / "status.json").read_text())


@pytest.mark.parametrize("shorts", [False, True], ids=["one version", "several"])
@pytest.mark.parametrize("error,reason", ERRORS, ids=["exit", "error", "no message", "ffmpeg"])
def test_a_failed_render_gives_its_reason(tmp_path, monkeypatch, shorts, error, reason):
    failing(monkeypatch, error)
    with pytest.raises((SystemExit, type(error))) as failed:
        reel.render_all(project(tmp_path, shorts), say=lambda _: None)
    said = f"{type(failed.value).__name__} {failed.value}"
    assert reason in said and reason in status(tmp_path)["message"] and status(tmp_path)["state"] == "failed"
    if shorts:
        assert f"Main video was not rendered: {reason}" in str(failed.value)
        assert f'Short "teaser" was not rendered: {reason}' in status(tmp_path)["message"]


@pytest.mark.parametrize("shorts", [False, True], ids=["one version", "several"])
@pytest.mark.parametrize("error,reason", ERRORS, ids=["exit", "error", "no message", "ffmpeg"])
def test_the_watch_says_why_a_render_failed(tmp_path, monkeypatch, shorts, error, reason):
    folder, log, tried = project(tmp_path, shorts), [], {}
    failing(monkeypatch, error)
    reel.watch(folder, lambda: reel.render_all(folder, say=log.append, tried=tried), max_renders=1, say=log.append)
    assert reason in log[-1] and log[-1].startswith(("Not rendered: ", "Render failed: "))
    assert reason in status(folder)["message"] and status(folder)["state"] == "failed"


@pytest.mark.parametrize("name", ["narration.txt", "reel.settings.json"])
def test_an_unreadable_project_file_is_the_reason_given_and_does_not_end_the_watch(tmp_path, name):
    folder, log = project(tmp_path, False), []
    (folder / name).write_bytes(b"\xff\xfe\x00 not text")
    reel.watch(folder, lambda: reel.render_all(folder, say=log.append), max_renders=1, say=log.append)
    assert "codec can't decode" in log[-1] and "codec can't decode" in status(folder)["message"]
