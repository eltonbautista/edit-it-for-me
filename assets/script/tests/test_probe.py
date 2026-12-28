"""A render asks about each clip once, however many cuts it has, and again when the file changes."""
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import media  # noqa: E402,F401  (puts its probe into reel_maker)
import reel_maker  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


def make(path: Path, seconds: int) -> None:
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"testsrc2=s=160x240:d={seconds}:r=30",
                    "-pix_fmt", "yuv420p", str(path)], check=True)


@pytest.fixture
def asked(monkeypatch):
    """The files ffprobe was run on to probe them."""
    files = []
    real = reel_maker.run

    def counted(cmd):
        files.append(Path(cmd[-1]).name)
        return real(cmd)

    monkeypatch.setattr(reel_maker, "run", counted)
    return files


def lengths(folder: Path):
    return [seg.info.duration for seg in reel_maker.load_segments(folder, folder / "cuts.txt", folder / "reel.mp4")]


def test_a_clip_is_probed_once_for_all_its_cuts_and_again_when_it_changes(tmp_path, asked):
    make(tmp_path / "a.mp4", 2)
    (tmp_path / "cuts.txt").write_text("a.mp4 0 1\na.mp4 1 2\n")
    assert lengths(tmp_path) == [2, 2]
    assert asked == ["a.mp4"]
    make(tmp_path / "a.mp4", 3)   # replaced, or more of it copied in
    assert lengths(tmp_path) == [3, 3]
    assert asked == ["a.mp4"] * 2


def test_a_probe_that_failed_is_tried_again(tmp_path, monkeypatch):
    make(tmp_path / "a.mp4", 1)
    real = reel_maker.run
    monkeypatch.setattr(reel_maker, "run", lambda cmd: (_ for _ in ()).throw(RuntimeError("not yet")))
    with pytest.raises(RuntimeError, match="not yet"):
        reel_maker.probe(tmp_path / "a.mp4")
    monkeypatch.setattr(reel_maker, "run", real)
    assert reel_maker.probe(tmp_path / "a.mp4").duration == 1
