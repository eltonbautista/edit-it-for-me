"""A project folder can come from someone else: links in it must not lead the scripts to write or delete outside it."""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import captions  # noqa: E402
import narrate  # noqa: E402
import reel  # noqa: E402
import suggest  # noqa: E402
import summarize  # noqa: E402
import transcribe  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


@pytest.fixture(scope="module")
def clip(tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("clip") / "a.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=360x640:d=4:r=30", "-f", "lavfi",
                    "-i", "sine=frequency=300:duration=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                    "-shortest", str(path)], check=True, capture_output=True)
    return path


@pytest.fixture
def folder(tmp_path, clip, monkeypatch) -> Path:
    monkeypatch.setattr(transcribe, "whisper", lambda language: lambda wav: [])
    project = tmp_path / "project"
    project.mkdir()
    shutil.copy(clip, project / "a.mp4")
    (project / "cuts.txt").write_text("a.mp4 0 2\n")
    return project


def plant(folder: Path, *names: str) -> list:
    """A link at each of `names` in the project, each to its own file outside."""
    outside = []
    for n, name in enumerate(names):
        target = folder.parent / f"outside{n}"
        target.write_text("keep")
        (folder / name).parent.mkdir(exist_ok=True)
        os.symlink(target, folder / name)
        outside.append(target)
    return outside


def untouched(files: list) -> list:
    return [path.read_bytes() for path in files] == [b"keep"] * len(files)


def test_a_render_writes_through_no_link(folder):
    shutil.copy(folder / "a.mp4", folder / "ref.mp4")
    (folder / "reel.settings.json").write_text(json.dumps({"reference": "ref.mp4"}))
    (folder / "cuts.txt").unlink()
    outside = plant(folder, "status.part.json", "cuts.part.txt", "transcripts/a.mp4.part.json", ".reel-cache/shots.txt",
                    ".analysis-cache.json", "style.json", "style.txt", "style-sheet.jpg")
    reel.run(folder, say=lambda _: None)
    assert (folder / "reel.mp4").exists() and (folder / "style-sheet.jpg").stat().st_size > 100
    assert untouched(outside)


def test_the_summary_writes_through_no_link(folder):
    outside = plant(folder, ".summary-cache.json", "summary.json", "summary.txt")
    summarize.run_summary(folder, 0.3, None)
    assert json.loads((folder / "summary.json").read_text())["clips"] and untouched(outside)


def test_the_other_command_line_tools_write_through_no_link(folder, monkeypatch):
    (folder / "cuts.txt").unlink()
    outside = plant(folder, "cuts.txt", "a_captioned.mp4")
    suggest.main([str(folder), "--write", "--force"])
    monkeypatch.setattr(captions, "make_transcriber", lambda *_: lambda video: [])
    captions.main([str(folder / "a.mp4")])
    assert (folder / "a_captioned.mp4").stat().st_size > 100 and untouched(outside)


@pytest.mark.skipif(not shutil.which("say"), reason="macOS say not available")
def test_narrating_writes_through_no_link(folder):
    shutil.copy(folder / "a.mp4", folder / "reel.mp4")
    (folder / "narration.txt").write_text("Hi.\n")
    outside = plant(folder, "reel_narrated.mp4")
    narrate.main([str(folder)])
    assert (folder / "reel_narrated.mp4").stat().st_size > 100 and untouched(outside)


def contents(directory: Path) -> dict:
    return {str(path.relative_to(directory)): path.read_bytes() for path in directory.rglob("*") if path.is_file()}


@pytest.mark.parametrize("where", ["outside", "inside"])
@pytest.mark.parametrize("name", [".reel-cache", ".reel-work", "transcripts", "transcripts/sub"])
def test_a_linked_folder_is_refused_before_anything_in_it_is_written_or_deleted(folder, name, where):
    (folder / "sub").mkdir()
    shutil.copy(folder / "a.mp4", folder / "sub" / "b.mp4")
    (folder / "cuts.txt").write_text("a.mp4 0 2\nsub/b.mp4 0 2\n")
    other = folder / "footage" if where == "inside" else folder.parent / "elsewhere"
    other.mkdir()
    for file in ("sound-effect.wav", "shot-01.mp4", "faces-of-us.json", "shots.txt", "a.mp4.part.json"):
        (other / file).write_text("keep")
    before = contents(other)
    (folder / name).parent.mkdir(exist_ok=True)
    os.symlink(other, folder / name)
    with pytest.raises(SystemExit, match=f"{name} in the project folder is a link"):
        reel.run(folder, say=lambda _: None)
    assert contents(other) == before
    assert not (folder / "reel.mp4").exists()
    if name != "transcripts":
        assert not (folder / "transcripts" / "a.mp4.json").exists()
    assert "is a link" in json.loads((folder / "status.json").read_text())["message"]
