import shutil
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np
import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import suggest  # noqa: E402
from suggest import Analysis  # noqa: E402


def clip(file="a.mp4", duration=20.0, scenes=(), junk=(), sharpness=None, speech=()):
    return Analysis(file=file, duration=duration, scenes=list(scenes),
                    junk=[{"start": s, "end": e, "reason": r} for s, e, r in junk],
                    sharpness=sharpness if sharpness is not None else [100.0] * int(duration),
                    speech=list(speech))


def spans(result):
    return [(p.file, p.start, p.end) for p in result.picks]


# ---------------------------------------------------------------- the choosing

def test_one_shot_is_kept_whole_when_short_enough():
    assert spans(suggest.suggest([clip(duration=5.0)])) == [("a.mp4", 0.0, 5.0)]


def test_a_long_shot_is_cut_down_to_its_sharpest_moment():
    sharp = [10.0] * 8 + [500.0] * 6 + [10.0] * 6      # the good part is 8-14 s
    got = suggest.suggest([clip(duration=20.0, sharpness=sharp)], max_length=6.0)
    assert spans(got) == [("a.mp4", 8.0, 14.0)]


def test_scene_changes_split_a_clip_into_separate_picks():
    got = suggest.suggest([clip(duration=12.0, scenes=[4.0, 8.0])])
    assert spans(got) == [("a.mp4", 0.0, 4.0), ("a.mp4", 4.0, 8.0), ("a.mp4", 8.0, 12.0)]


def test_junk_is_never_picked_and_is_reported():
    got = suggest.suggest([clip(duration=12.0, junk=[(4.0, 8.0, "shaky")])])
    assert spans(got) == [("a.mp4", 0.0, 4.0), ("a.mp4", 8.0, 12.0)]
    assert [(s.start, s.end, s.reason) for s in got.skipped] == [(4.0, 8.0, "shaky")]


def test_pieces_too_short_to_use_are_dropped():
    got = suggest.suggest([clip(duration=10.0, junk=[(1.0, 9.0, "dark")])], min_length=1.5)
    assert got.picks == []   # 0-1 s and 9-10 s are each under 1.5 s


def test_picks_follow_the_clip_order():
    got = suggest.suggest([clip("b.mp4", 5.0), clip("a.mp4", 5.0)])
    assert [p.file for p in got.picks] == ["b.mp4", "a.mp4"]


def test_only_the_talking_is_kept_in_a_clip_that_is_mostly_quiet():
    got = suggest.suggest([clip(duration=20.0, speech=[(6.0, 9.0)])], max_length=6.0)
    assert spans(got) == [("a.mp4", 5.75, 9.25)]   # speech padded by a quarter second each side


def test_a_clip_that_is_never_quiet_is_not_trimmed_to_speech():
    got = suggest.suggest([clip(duration=5.0, speech=[(0.0, 5.0)])])
    assert spans(got) == [("a.mp4", 0.0, 5.0)]


def test_target_drops_the_weakest_picks_first_and_keeps_the_order():
    sharp_a, sharp_b, sharp_c = [300.0] * 6, [50.0] * 6, [200.0] * 6
    got = suggest.suggest([clip("a.mp4", 6.0, sharpness=sharp_a), clip("b.mp4", 6.0, sharpness=sharp_b),
                           clip("c.mp4", 6.0, sharpness=sharp_c)], target=13.0)
    assert [p.file for p in got.picks] == ["a.mp4", "c.mp4"]
    assert [s.reason for s in got.skipped] == ["over the target length"]


def test_target_never_drops_the_last_pick():
    got = suggest.suggest([clip(duration=6.0)], target=1.0)
    assert len(got.picks) == 1


def test_the_cuts_text_is_a_valid_cuts_file_with_notes():
    got = suggest.suggest([clip(duration=12.0, junk=[(4.0, 8.0, "shaky")])])
    text = suggest.format_cuts(got)
    body = [ln for ln in text.splitlines() if ln and not ln.startswith("#")]
    assert body == ["a.mp4 0.00 4.00", "a.mp4 8.00 12.00"]
    assert "# skipped a.mp4 4.0-8.0s: shaky" in text


# ---------------------------------------------------------------- on real files

pytestmark_video = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


@pytest.fixture(scope="module")
def project(tmp_path_factory) -> Path:
    """A folder with one 8 s clip: a dim detailed shot, a hard cut at 4 s to a bright one, which goes dark at 6.5 s."""
    folder = tmp_path_factory.mktemp("proj")
    rng = np.random.default_rng(5)
    img = cv2.GaussianBlur(rng.integers(0, 255, (360, 480), dtype=np.uint8), (0, 0), 1.2)
    cv2.imwrite(str(folder / "one.png"), cv2.normalize(img, None, 45, 120, cv2.NORM_MINMAX))        # a dim shot...
    cv2.imwrite(str(folder / "two.png"), cv2.normalize(255 - img, None, 150, 250, cv2.NORM_MINMAX))  # ...then a bright one
    for name in ("one", "two"):
        vf = "format=yuv420p" if name == "one" else "format=yuv420p,eq=brightness=-0.9:enable='gte(t,2.5)'"
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-loop", "1", "-framerate", "30", "-t", "4", "-i", str(folder / f"{name}.png"),
                        "-vf", vf, "-c:v", "libx264", str(folder / f"{name}.mp4")], check=True, capture_output=True)
    (folder / "list.txt").write_text(f"file '{folder}/one.mp4'\nfile '{folder}/two.mp4'\n")
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(folder / "list.txt"),
                    "-c", "copy", str(folder / "clip.mp4")], check=True, capture_output=True)
    for f in ("one.png", "two.png", "one.mp4", "two.mp4", "list.txt"):
        (folder / f).unlink()
    return folder


@pytestmark_video
def test_finds_the_scene_change_and_the_dark_part_in_a_real_clip(project):
    [a] = suggest.analyze_folder(project, say=lambda *_: None)
    assert a.file == "clip.mp4" and a.duration == pytest.approx(8.0, abs=0.2)
    assert any(abs(t - 4.0) < 0.3 for t in a.scenes)
    assert [j["reason"] for j in a.junk] == ["dark"]
    assert a.junk[0]["start"] == pytest.approx(6.5, abs=0.4)


@pytestmark_video
def test_the_analysis_is_cached_so_a_second_run_does_not_look_again(project):
    suggest.analyze_folder(project, say=lambda *_: None)
    seen = []
    suggest.analyze_folder(project, say=seen.append)
    assert seen == []
    assert (project / suggest.CACHE_NAME).exists()


@pytestmark_video
def test_write_never_replaces_an_existing_cuts_file_without_force(project, capsys):
    cuts = project / "cuts.txt"
    cuts.write_text("mine\n")
    with pytest.raises(SystemExit, match="already exists"):
        suggest.main([str(project), "--write"])
    assert cuts.read_text() == "mine\n"
    suggest.main([str(project), "--write", "--force"])
    assert cuts.read_text().startswith("# Suggested by suggest.py")
    cuts.unlink()
    suggest.main([str(project), "--write"])
    assert [ln.split()[0] for ln in cuts.read_text().splitlines() if ln and not ln.startswith("#")] == ["clip.mp4"] * 2
    cuts.unlink()
