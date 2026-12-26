"""A recording going on is in the folder as an empty file: it is not footage yet, and must not set off a render."""
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import reel  # noqa: E402
import suggest  # noqa: E402
import summarize  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


@pytest.fixture
def folder(tmp_path) -> Path:
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=180x320:r=30:d=2",
                    str(tmp_path / "a.mp4")], check=True, capture_output=True)
    return tmp_path


def test_it_does_not_count_as_a_change(folder):
    before = reel.snapshot(folder)
    (folder / "camera.mp4").touch()
    assert reel.snapshot(folder) == before
    (folder / "camera.mp4").write_bytes(b"recorded")
    assert reel.snapshot(folder) != before


def test_it_is_not_in_a_first_cut_or_a_summary(folder, capsys):
    (folder / "camera.mp4").touch()
    assert [path.name for path in suggest.footage(folder)] == ["a.mp4"]
    assert [clip["file"] for clip in summarize.run_summary(folder, 0.4, None)] == ["a.mp4"]
    assert "camera.mp4" not in capsys.readouterr().out   # nothing to tell anyone about
