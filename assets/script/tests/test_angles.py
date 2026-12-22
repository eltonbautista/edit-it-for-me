import json
import os
import shutil
import subprocess
import sys
import wave
from pathlib import Path

import numpy as np
import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import angles  # noqa: E402
import layers  # noqa: E402
import reframe  # noqa: E402
from angles import Angle, direct, offset  # noqa: E402
from render import Format, Panel, Shot, corner_box, panel_box, render_picture  # noqa: E402

needs_ffmpeg = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


def talk(seconds: float, seed: int) -> np.ndarray:
    """The loudness of something like speech: syllables of all lengths and strengths, with pauses, per 10 ms."""
    rng = np.random.default_rng(seed)
    out = np.full(int(seconds * 100), -60.0)
    at = 0
    while at < len(out):
        length = int(rng.integers(8, 30))
        out[at:at + length] = rng.uniform(-30, -12)
        at += length + int(rng.integers(3, 15)) + (int(rng.integers(50, 150)) if rng.random() < 0.05 else 0)
    return out


def recorded(sound: np.ndarray, start: float, seconds: float, seed: int, drift: float = 0.0, noise: float = -45.0,
             gain: float = -6.0) -> np.ndarray:
    """
    What another recorder, started `start` seconds into `sound` (negative: before it), hears of it: quieter, with its
    own noise, and by its own clock, which counts `drift` seconds more for each second.
    """
    rng = np.random.default_rng(seed)
    at = (np.arange(int(seconds * 100)) / (1 + drift) + start * 100).round().astype(int)
    out = np.full(len(at), -90.0)
    inside = (at >= 0) & (at < len(sound))
    out[inside] = sound[at[inside]] + gain
    own = noise + rng.normal(0, 1.5, len(at))
    return 10 * np.log10(10 ** (out / 10) + 10 ** (own / 10))


# ---------------------------------------------------------------- lining up

@pytest.mark.parametrize("seconds", [1.24, -3.5])
def test_the_offset_is_found_within_20_ms(seconds):
    """A camera started `seconds` earlier than the main one has that much more before the same moment."""
    heard = talk(45, 1)
    main = recorded(heard, 5, 30, 2, noise=-50, gain=0)
    other = recorded(heard, 5 - seconds, 33, 3, noise=-38, gain=-9)

    found, confidence = offset(main, other)

    assert abs(found - seconds) <= 0.02 and confidence >= angles.SURE


def test_unrelated_sound_is_not_lined_up():
    assert offset(talk(40, 1), talk(40, 2))[1] < angles.SURE
    assert offset(talk(1200, 3), talk(900, 4))[1] < angles.SURE


@pytest.mark.parametrize("drift", [0.3 / 3600, -0.3 / 3600])
def test_two_clocks_that_drift_apart_stay_within_a_frame_for_an_hour(drift):
    heard = talk(3700, 5)
    main = recorded(heard, 0, 3600, 6, noise=-50, gain=0)
    other = recorded(heard, -2.0, 3650, 7, drift=drift)

    start, found, confidence = angles.fit(main, other)

    assert confidence >= angles.SURE
    for t in (0, 1800, 3600):
        assert abs((start + found * t) - (2.0 * (1 + drift) + drift * t)) < 1 / 30


def test_places_with_no_usable_sound_are_ignored():
    heard = talk(700, 8)
    heard[10000:40000] = -90   # five minutes of nobody
    main = recorded(heard, 0, 700, 9, noise=-50, gain=0)
    other = recorded(heard, 1.5, 690, 10)
    other[50000:] = -90        # and a recorder that heard nothing for the last part

    found, confidence = offset(main, other)

    assert abs(found + 1.5) <= 0.02 and confidence >= angles.SURE


@pytest.mark.parametrize("start, seconds", [(240, 180), (-100, 400), (350, 600)])
def test_a_camera_may_cover_only_part_of_the_main_one(start, seconds):
    heard = talk(1100, 11)
    main = recorded(heard, 100, 600, 12, noise=-50, gain=0)
    other = recorded(heard, 100 + start, seconds, 13)

    found, confidence = offset(main, other)

    assert abs(found + start) <= 0.02 and confidence >= angles.SURE


def test_a_jump_that_no_steady_drift_explains_is_not_trusted():
    heard = talk(1300, 14)
    main = recorded(heard, 0, 1200, 15, noise=-50, gain=0)
    paused = np.concatenate([heard[:60000], heard[60200:]])   # the recorder was stopped for 2 s half way
    other = recorded(paused, 0, 1150, 16)

    assert offset(main, other)[1] < angles.SURE


# ---------------------------------------------------------------- which camera shows

FPS = 30
A, B = Path("/p/a.mp4"), Path("/p/b.mp4")
HOUR = 108000


def cameras(*others: Angle) -> list:
    return [Angle(A, "Ann"), *(others or [Angle(B, "Bo", frames=HOUR)])]


def said(*turns) -> list:
    """Words from (speaker, from, to) turns, a word every 0.4 s with a gap of 0.1 s."""
    out = []
    for speaker, start, end in turns:
        at = start
        while at + 0.3 <= end + 1e-9:
            out.append({"start": round(at, 3), "end": round(at + 0.3, 3), "text": "word", "speaker": speaker})
            at += 0.4
    return out


def shown(shots) -> list:
    """For each reel frame, what is on: "a", "b", "split", "corner" (or the clip's name for one with no panels)."""
    out = []
    for shot in shots:
        names = [panel.src.stem for panel in shot.panels] or [shot.src.stem]
        if len(names) == 2:
            names = ["corner" if shot.panels[1].rect[3] < 1 and shot.panels[1].rect[2] < 1 else "split"]
        out += names[:1] * shot.frames
    return out


def stretches(shots) -> list:
    """What is on, as (name, first frame, frames)."""
    out = []
    for n, name in enumerate(shown(shots)):
        if out and out[-1][0] == name:
            out[-1][2] += 1
        else:
            out.append([name, n, 1])
    return [tuple(part) for part in out]


def test_the_camera_follows_who_is_speaking_and_changes_in_the_gap_between_words():
    words = said(("Ann", 0, 3.1), ("Bo", 3.5, 6.6), ("Ann", 7.0, 10.0))

    got = direct([Shot(A, 0, 300)], words, cameras(), "speaker", FPS)

    # Ann's last word ends at 3.1 and Bo's first starts at 3.5: the change is half way
    assert stretches(got) == [("a", 0, 99), ("b", 99, 105), ("a", 204, 96)]
    assert [(s.src, s.start) for s in got] == [(A, 0), (A, 99), (A, 204)]
    assert got[0].panels == () and got[1].panels == (Panel(B, 99, (0, 0, 1, 1)),)


def test_no_picture_is_shorter_than_a_second_and_a_half():
    words = said(("Ann", 0, 4), ("Bo", 4, 4.7), ("Ann", 4.8, 8), ("Bo", 8, 12))

    got = direct([Shot(A, 0, 360)], words, cameras(), "speaker", FPS)

    assert [name for name, _, _ in stretches(got)] == ["a", "b"]
    assert min(frames for _, _, frames in stretches(got)) >= 45


def test_nobody_matched_stays_on_the_camera_showing_and_the_main_one_starts():
    words = said((None, 0, 3), ("Cy", 3, 6), ("Bo", 6, 9), (None, 9, 12), ("Cy", 12, 15))

    got = direct([Shot(A, 0, 450)], words, cameras(), "speaker", FPS)

    assert stretches(got) == [("a", 0, 176), ("b", 176, 274)]


def test_a_speaker_that_is_not_a_name_counts_as_nobody():
    words = said((["Bo"], 0, 3), (7, 3, 6), ("Bo", 6, 9))

    got = direct([Shot(A, 0, 270)], words, cameras(), "speaker", FPS)

    assert [name for name, _, _ in stretches(got)] == ["a", "b"]


def test_a_camera_that_was_not_recording_falls_back_to_the_main_one():
    words = said(("Bo", 0, 20))
    # b started 2 s into a, and stopped at 8 s of a: both fall in the middle of a shot
    other = Angle(B, "Bo", offset=-2.0, frames=180)

    got = direct([Shot(A, 0, 300)], words, cameras(other), "speaker", FPS)

    assert stretches(got) == [("a", 0, 60), ("b", 60, 180), ("a", 240, 60)]
    assert got[1].panels == (Panel(B, 0, (0, 0, 1, 1)),) and got[1].start == 60


def test_a_change_of_camera_lands_on_an_edit_cut_that_is_in_the_gap():
    """The cut is at 3 s of the reel, and Bo's first word just after: one change of picture, not two."""
    words = said(("Ann", 0, 2.7), ("Bo", 5.2, 9))

    got = direct([Shot(A, 0, 90), Shot(A, 150, 120)], words, cameras(), "speaker", FPS)

    assert stretches(got) == [("a", 0, 90), ("b", 90, 120)]


def test_the_clip_may_be_cut_in_any_order_and_used_twice_and_other_clips_show_as_they_are():
    words = said(("Ann", 0, 5), ("Bo", 5, 10))
    other = Path("/p/c.mp4")
    shots = [Shot(A, 150, 90), Shot(other, 0, 60), Shot(A, 0, 90), Shot(A, 150, 90)]

    got = direct(shots, words, cameras(), "speaker", FPS)

    assert stretches(got) == [("b", 0, 90), ("c", 90, 60), ("a", 150, 90), ("b", 240, 90)]
    assert got[1] == shots[1]


def test_a_drifting_clock_is_followed_a_frame_at_a_time():
    other = Angle(B, "Bo", offset=1.0, drift=1e-4, frames=200000)

    got = direct([Shot(A, 0, 30000)], said(("Bo", 0, 1000)), cameras(other), "speaker", FPS)

    assert len(got) > 1 and sum(shot.frames for shot in got) == 30000
    for shot in got:
        for k in (0, shot.frames - 1):
            t = (shot.start + k) / FPS
            assert abs((shot.panels[0].start + k) / FPS - (t + 1.0 + 1e-4 * t)) <= 1 / FPS


@pytest.mark.parametrize("wide, rects", [(True, [(0, 0, 0.5, 1), (0.5, 0, 0.5, 1)]),
                                         (False, [(0, 0, 1, 0.5), (0, 0.5, 1, 0.5)])])
def test_split_shows_both_side_by_side_when_wide_and_stacked_when_tall(wide, rects):
    other = Angle(B, "Bo", offset=1.0, frames=120)

    got = direct([Shot(A, 30, 150)], [], cameras(other), "split", FPS, wide)

    assert stretches(got) == [("split", 0, 60), ("a", 60, 90)]   # b stops recording at 3 s of a
    assert got[0].panels == (Panel(A, 30, rects[0]), Panel(B, 60, rects[1]))
    assert got[1].panels == ()


def test_corner_is_the_main_camera_with_the_second_small_at_the_bottom_right():
    got = direct([Shot(A, 0, 90), Shot(Path("/p/c.mp4"), 0, 30)], [], cameras(), "corner", FPS)

    assert stretches(got) == [("corner", 0, 90), ("c", 90, 30)]
    main, small = got[0].panels
    assert main == Panel(A, 0, (0, 0, 1, 1)) and small.src == B and small.rect[2:] == (0.3, 0.3)


def test_one_camera_leaves_the_shots_as_they_are():
    shots = [Shot(A, 0, 90)]
    for layout in ("auto", "speaker", "split", "corner"):
        assert direct(shots, said(("Ann", 0, 3)), cameras()[:1], layout, FPS) == shots


def test_auto_splits_the_screen_for_a_quick_back_and_forth():
    words = said(("Ann", 0, 6), ("Bo", 6, 7.6), ("Ann", 8, 9.6), ("Bo", 10, 11.6), ("Ann", 12, 13.6), ("Bo", 24, 28),
                 ("Ann", 28, 34))

    got = direct([Shot(A, 0, 34 * FPS)], words, cameras(), "auto", FPS)

    split = [(start / FPS, (start + frames) / FPS) for name, start, frames in stretches(got) if name == "split"]
    assert len(split) == 1 and abs(split[0][0] - 5.95) < 0.3 and abs(split[0][1] - 13.5) < 0.5
    assert [name for name, _, _ in stretches(got)] == ["a", "split", "a", "b", "a"]
    assert "split" not in shown(direct([Shot(A, 0, 34 * FPS)], words, cameras(), "speaker", FPS))


def test_auto_looks_at_the_listener_once_a_turn_passes_15_seconds():
    words = said(("Bo", 0, 5), ("Ann", 5, 45))

    got = direct([Shot(A, 0, 45 * FPS)], words, cameras(), "auto", FPS)

    names = stretches(got)
    assert [name for name, _, _ in names] == ["b", "a", "b", "a"]
    look_from, look = names[2][1] / FPS, names[2][2] / FPS
    assert abs(look_from - 20) < 0.5 and 2.5 <= look <= 3.0


@pytest.mark.parametrize("layout", ["auto", "speaker", "split", "corner"])
def test_no_layout_changes_the_frames_that_play(layout):
    words = said(("Ann", 0, 5), ("Bo", 5, 9), ("Ann", 9, 40))
    shots = [Shot(A, 600, 200), Shot(A, 0, 700), Shot(Path("/p/c.mp4"), 5, 20), Shot(A, 100, 33)]

    got = direct(shots, words, cameras(Angle(B, "Bo", offset=-4, drift=2e-4, frames=600)), layout, FPS)

    def footage(parts):
        return [(part.src, part.start + n) for part in parts for n in range(part.frames)]

    assert footage(got) == footage(shots)


def test_a_camera_change_wins_on_exactly_its_frames():
    words = said(("Ann", 0, 3.1), ("Bo", 3.5, 6.6), ("Ann", 7.0, 10.0))
    shots = [Shot(A, 0, 300)]

    # 20 frames, shorter than any picture the automatic choice would make, over Ann; and a split over Bo
    got = direct(shots, words, cameras(), "speaker", FPS, changes=[(30, 20, 1), (150, 60, angles.SPLIT)])

    assert stretches(got) == [("a", 0, 30), ("b", 30, 20), ("a", 50, 49), ("b", 99, 51), ("split", 150, 60),
                              ("a", 210, 90)]


@pytest.mark.parametrize("layout", ["auto", "speaker", "split", "corner"])
def test_a_camera_change_wins_in_every_layout_and_can_ask_for_the_main_camera(layout):
    got = direct([Shot(A, 0, 450)], said(("Bo", 0, 15)), cameras(), layout, FPS, changes=[(90, 60, 0)])

    assert shown(got)[89:151] != ["a"] * 62
    assert shown(got)[90:150] == ["a"] * 60


def test_a_change_to_a_camera_that_was_not_recording_shows_the_main_one():
    short = [Angle(A, "Ann"), Angle(B, "Bo", frames=60)]
    for what, name in ((1, "b"), (angles.SPLIT, "split"), (angles.CORNER, "corner")):
        got = direct([Shot(A, 0, 120)], [], short, "speaker", FPS, changes=[(30, 60, what)])
        assert stretches(got) == [("a", 0, 30), (name, 30, 30), ("a", 60, 60)]


def test_a_camera_change_does_nothing_on_other_footage():
    got = direct([Shot(A, 0, 60), Shot(Path("/p/c.mp4"), 0, 60)], [], cameras(), "speaker", FPS, changes=[(30, 60, 1)])

    assert stretches(got) == [("a", 0, 30), ("b", 30, 30), ("c", 60, 60)]


# ---------------------------------------------------------------- rendering

def ff(*args):
    subprocess.run(["ffmpeg", "-y", "-v", "error", *args], check=True, capture_output=True)


def colour(path: Path, name: str, size: str = "640x360", seconds: int = 12) -> Path:
    ff("-f", "lavfi", "-i", f"color={name}:s={size}:r=30:d={seconds}", "-c:v", "libx264", "-preset", "ultrafast",
       "-pix_fmt", "yuv420p", str(path))
    return path


def colours(path: Path, fmt: Format) -> np.ndarray:
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         check=True, capture_output=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, fmt.height, fmt.width, 3)


def named(pixel: np.ndarray) -> str:
    return "rgb"[int(np.argmax(pixel))] if pixel.max() > 100 else "-"


@needs_ffmpeg
def test_each_speaker_is_on_their_own_camera_at_the_exact_frame(tmp_path):
    main, other = colour(tmp_path / "a.mp4", "red"), colour(tmp_path / "b.mp4", "blue")
    two = [Angle(main, "Ann"), Angle(other, "Bo", offset=1.0, frames=360)]
    got = direct([Shot(main, 0, 300)], said(("Ann", 0, 3.1), ("Bo", 3.5, 6.6), ("Ann", 7.0, 10.0)), two, "speaker", FPS)
    small = Format(180, 320, 30)

    picture = render_picture(got, small, "crop", tmp_path / "cache", say=lambda _: None)

    frames = colours(picture, small)
    assert "".join(named(frame[160, 90]) for frame in frames) == "r" * 99 + "b" * 105 + "r" * 96


@needs_ffmpeg
@pytest.mark.parametrize("fit", ["crop", "blur"])
@pytest.mark.parametrize("fmt", [Format(720, 1280, 30), Format(1280, 720, 30), Format(720, 900, 30)])
def test_the_panels_sit_where_the_layout_says(tmp_path, fit, fmt):
    main, other = colour(tmp_path / "a.mp4", "red"), colour(tmp_path / "b.mp4", "blue", "360x640")
    two = [Angle(main, "Ann"), Angle(other, "Bo", frames=360)]
    wide = fmt.width >= fmt.height

    def first(layout):
        shots = direct([Shot(main, 0, 3)], [], two, layout, FPS, wide)
        return colours(render_picture(shots, fmt, fit, tmp_path / "cache", say=lambda _: None), fmt)[0]

    split = first("split")
    middle_x, middle_y = fmt.width // 2, fmt.height // 2
    ends = ((middle_y, fmt.width // 4), (middle_y, 3 * fmt.width // 4)) if wide \
        else ((fmt.height // 4, middle_x), (3 * fmt.height // 4, middle_x))
    assert [named(split[y, x]) for y, x in ends] == ["r", "b"]
    corner = first("corner")
    x, y, width, height = corner_box(fmt, fmt.width, min(fmt.width, fmt.height))
    assert named(corner[y + height // 2, x + width // 2]) == "b" and named(corner[y - 4, x + width // 2]) == "r"
    assert named(corner[middle_y // 2, middle_x]) == "r"


@needs_ffmpeg
def test_the_corner_camera_keeps_off_text_and_gives_way_to_corner_broll(tmp_path):
    from render import Insert

    main, other = colour(tmp_path / "a.mp4", "red"), colour(tmp_path / "b.mp4", "blue")
    broll = colour(tmp_path / "c.mp4", "green", "160x90")
    fmt = Format(360, 640, 30)
    shots = direct([Shot(main, 0, 10), Shot(main, 20, 10)], [],
                   [Angle(main, "Ann"), Angle(other, "Bo", frames=360)], "corner", FPS)
    avoid = ((500, 600),)

    frames = colours(render_picture(shots, fmt, "crop", tmp_path / "cache", say=lambda _: None,
                                    inserts=[Insert(5, 10, broll, 0, "corner", avoid)], avoid=avoid), fmt)

    x, y, width, height = corner_box(fmt, fmt.width, fmt.width, avoid)
    assert y + height <= 500
    top = [named(frame[y + 4, x + 4]) for frame in frames]
    assert "".join(top) == "b" * 5 + "rrrrrrrrrr" + "b" * 5   # hidden while the B-roll is up, which is shorter


@pytest.mark.parametrize("fmt, box, below", [
    (Format(1080, 1920, 30), (712, 1552, 324, 324), True),    # 9:16: square, under the captions
    (Format(1080, 1350, 30), (712, 530, 324, 324), False),    # 4:5: no room under them, so above
    (Format(1920, 1080, 30), None, False),                    # wide and square keep the frame's own shape
    (Format(1080, 1080, 30), None, False),
])
def test_the_small_camera_is_square_in_a_tall_reel_and_under_the_captions_where_it_fits(fmt, box, below):
    avoid = layers.keep_off([], fmt, "bottom")

    got = panel_box(fmt, angles.SMALL, avoid)

    assert got == (box or corner_box(fmt, fmt.width, fmt.height, avoid))
    top, bottom = avoid[0]
    assert got[1] >= bottom if below else got[1] + got[3] <= top
    assert panel_box(fmt, angles.SMALL)[2:] == got[2:]


def test_faces_are_followed_for_the_square_it_fills(monkeypatch):
    import reel

    reel._imports()
    asked = []
    monkeypatch.setattr(reframe, "crop_filter", lambda src, start, end, size, aspect, **_: asked.append(aspect))
    shots = direct([Shot(A, 0, 90)], [], cameras(), "corner", FPS)

    reel._faces(shots, Format(720, 1280, 30), {A: (1920, 1080), B: (1920, 1080)}, (), Path("/p"), print)

    assert asked == [720 / 1280, 1]


# ---------------------------------------------------------------- measuring the files

def wav(path: Path, levels: np.ndarray, seed: int) -> None:
    """A sound whose loudness is `levels`, 10 ms a value."""
    noise = np.random.default_rng(seed).uniform(-1, 1, len(levels) * 80)
    samples = noise * np.repeat(10 ** (levels / 20), 80) * 32767
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(8000)
        out.writeframes(samples.astype(np.int16).tobytes())


def camera(path: Path, levels: np.ndarray, seed: int, name: str = "red") -> Path:
    """A video of one colour that sounds like `levels`."""
    sound = path.with_suffix(".src.wav")
    wav(sound, levels, seed)
    ff("-f", "lavfi", "-i", f"color={name}:s=320x180:r=30:d={len(levels) / 100}", "-i", str(sound), "-c:v", "libx264",
       "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(path))
    sound.unlink()
    return path


@pytest.fixture
def pair(tmp_path) -> list:
    """Two recordings of one talk: b was started 1.2 s before a, and hears it more quietly, with more noise."""
    heard = talk(30, 1)
    camera(tmp_path / "a.mp4", recorded(heard, 2, 20, 2, noise=-55, gain=0), 3)
    camera(tmp_path / "b.mp4", recorded(heard, 0.8, 22, 4, noise=-40, gain=-10), 5, "blue")
    return [{"file": "a.mp4", "speaker": "Ann"}, {"file": "b.mp4", "speaker": "Bo"}]


@needs_ffmpeg
def test_two_files_are_measured_once_and_again_when_one_is_replaced(tmp_path, pair, monkeypatch):
    said_ = []
    main, other = angles.line_up(tmp_path, pair, FPS, said_.append)

    assert (main.src, main.speaker, other.src, other.speaker) == (tmp_path / "a.mp4", "Ann", tmp_path / "b.mp4", "Bo")
    assert abs(other.offset - 1.2) <= 0.03 and other.frames == 660
    assert said_ == ["Lining up the cameras: b.mp4 with a.mp4"]

    monkeypatch.setattr(angles, "loudness", lambda src: pytest.fail("measured again"))
    assert angles.line_up(tmp_path, pair, FPS, said_.append)[1].offset == other.offset
    monkeypatch.undo()

    heard = talk(30, 1)
    camera(tmp_path / "b.mp4", recorded(heard, -0.5, 22, 4, noise=-40, gain=-10), 5, "blue")
    assert abs(angles.line_up(tmp_path, pair, FPS, said_.append)[1].offset - 2.5) <= 0.03


@needs_ffmpeg
def test_a_broken_memory_of_the_offsets_is_measured_again(tmp_path, pair):
    angles.line_up(tmp_path, pair, FPS, lambda _: None)
    for text in ("{", "[1]", '{"%s": "x"}'):
        kept = tmp_path / ".reel-cache" / "angles.json"
        kept.write_text(text)

        assert abs(angles.line_up(tmp_path, pair, FPS, lambda _: None)[1].offset - 1.2) <= 0.03


@needs_ffmpeg
def test_recordings_of_different_things_stop_the_render_by_name(tmp_path, pair):
    camera(tmp_path / "b.mp4", talk(22, 99), 5)

    with pytest.raises(SystemExit, match="couldn't line up b.mp4 with a.mp4: were they recorded together?"):
        angles.line_up(tmp_path, pair, FPS, lambda _: None)


@needs_ffmpeg
def test_missing_silent_and_repeated_files_are_named(tmp_path, pair):
    def stops(second: str, message: str):
        with pytest.raises(SystemExit, match=message):
            angles.line_up(tmp_path, [pair[0], {"file": second, "speaker": None}], FPS, lambda _: None)

    stops("c.mp4", '"angles" in reel.settings.json: c.mp4 is not there')
    ff("-f", "lavfi", "-i", "color=s=320x180:d=2", "-c:v", "libx264", str(tmp_path / "mute.mp4"))
    stops("mute.mp4", "mute.mp4 has no sound")
    wav(tmp_path / "s.wav", talk(5, 1), 1)
    stops("s.wav", "s.wav is not a video")
    (tmp_path / "again.mp4").symlink_to(tmp_path / "a.mp4")
    stops("again.mp4", "again.mp4 and a.mp4 are the same file")
    stops("../a.mp4", "outside the project folder")


# ---------------------------------------------------------------- a whole render

def nothing_heard(wav):
    return []


@pytest.fixture
def project(tmp_path, pair) -> Path:
    """a.mp4 cut in two, out of order, with Ann's and Bo's words; reel.settings.json names both cameras."""
    spoken = said(("Ann", 0, 4), ("Bo", 4, 9), ("Ann", 9, 20))
    (tmp_path / "transcripts").mkdir()
    (tmp_path / "transcripts" / "a.mp4.json").write_text(json.dumps(
        {"version": 1, "clip": "a.mp4", "size": (tmp_path / "a.mp4").stat().st_size, "language": None,
         "words": spoken, "peaks": []}))
    (tmp_path / "cuts.txt").write_text("a.mp4 6 12\na.mp4 0 6\n")
    settings_(tmp_path, angles=pair, angleLayout="speaker", resolution=720)
    return tmp_path


def settings_(folder: Path, **changed) -> None:
    path = folder / "reel.settings.json"
    kept = json.loads(path.read_text()) if path.exists() else {}
    path.write_text(json.dumps({**kept, **changed}))


def made(folder: Path, say=None) -> Path:
    import reel

    return reel.run(folder, say=say or (lambda _: None), transcriber=nothing_heard)


def sound_of(path: Path) -> bytes:
    return subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-map", "0:a", "-f", "s16le", "-"], check=True,
                          capture_output=True).stdout


def seen(path: Path) -> str:
    fmt = Format(720, 1280, 30)
    return "".join(named(frame[640, 360]) for frame in colours(path, fmt))


@needs_ffmpeg
def test_a_reel_follows_the_speaker_and_sounds_the_same_as_without_cameras(project, pair):
    told = []

    output = made(project, told.append)

    frames, sound = seen(output), sound_of(output)
    # a from 6 s (Bo until 9 s, then Ann), then a from 0 (Ann until 4 s, then Bo); the changes are in the gaps,
    # and the edit cut at 6 s of the reel is not one of them
    assert frames == "b" * 86 + "r" * 213 + "b" * 61
    assert "Lining up the cameras: b.mp4 with a.mp4" in told
    settings_(project, angles=[])
    assert seen(made(project)) == "r" * 360 and sound_of(project / "reel.mp4") == sound


@needs_ffmpeg
def test_one_camera_or_none_is_the_feature_off(project):
    settings_(project, angles=[{"file": "nowhere.mp4", "speaker": "Ann"}])

    assert seen(made(project)) == "r" * 360
    assert not (project / ".reel-cache" / "angles.json").exists()


@needs_ffmpeg
def test_only_the_shots_that_change_are_encoded_again(project):
    def shots():
        return {p.name for p in (project / ".reel-cache").glob("shot-*")}

    settings_(project, angles=[])
    made(project)
    plain = shots()
    both = json.loads((project / "reel.settings.json").read_text())
    settings_(project, angles=[{"file": "a.mp4", "speaker": "Ann"}, {"file": "b.mp4", "speaker": "nobody"}])
    made(project)
    assert shots() == plain            # nobody to change to: exactly the shots of a reel with no cameras

    settings_(project, angles=[{"file": "a.mp4", "speaker": "Ann"}, {"file": "b.mp4", "speaker": "Bo"}])
    made(project)
    followed = shots()
    settings_(project, angleLayout="split")
    made(project)
    assert not shots() & followed


@needs_ffmpeg
def test_a_camera_replaced_under_its_name_is_measured_and_shown_again(project):
    made(project)
    heard = talk(30, 1)
    camera(project / "b.mp4", recorded(heard, -0.5, 22, 4, noise=-40, gain=-10), 5, "lime")
    told = []

    output = made(project, told.append)

    assert "Lining up the cameras: b.mp4 with a.mp4" in told
    assert seen(output).startswith("g")   # not the blue of the file before


@needs_ffmpeg
@pytest.mark.parametrize("broken, message", [
    ("missing", '"angles" in reel.settings.json: b.mp4 is not there'),
    ("other talk", "couldn't line up b.mp4 with a.mp4: were they recorded together?"),
    ("playlist", "b.mp4 is not a video or sound file that can be used"),
])
def test_a_camera_that_cannot_be_used_stops_the_render_before_anything_slow(project, broken, message):
    if broken == "other talk":
        camera(project / "b.mp4", talk(22, 99), 5)
    elif broken == "playlist":
        (project / "b.mp4").write_text("#EXTM3U\n#EXTINF:10,\na.mp4\n#EXT-X-ENDLIST\n")
    else:
        (project / "b.mp4").unlink()

    with pytest.raises(SystemExit, match=message.replace("?", "[?]")):
        made(project)

    assert not (project / "reel.mp4").exists() and not list((project / ".reel-cache").glob("shot-*"))
    assert json.loads((project / "status.json").read_text())["state"] == "failed"


@needs_ffmpeg
def test_other_cameras_are_left_out_of_the_first_cut_and_not_transcribed(project):
    (project / "cuts.txt").unlink()

    made(project)

    assert [line for line in (project / "cuts.txt").read_text().splitlines() if not line.startswith("#")] \
        == ["a.mp4 0 end"]
    assert sorted(p.name for p in (project / "transcripts").iterdir()) == ["a.mp4.json"]


@needs_ffmpeg
def test_it_says_when_the_cameras_cannot_change_or_one_is_cut_as_footage(project):
    settings_(project, angles=[{"file": "a.mp4", "speaker": "X"}, {"file": "b.mp4", "speaker": "Y"}])
    (project / "cuts.txt").write_text("a.mp4 0 2\nb.mp4 0 2\n")
    told = []

    made(project, told.append)

    assert any("no word in a.mp4 is by X or Y" in line for line in told)
    assert any("cuts.txt also plays b.mp4" in line for line in told)


@needs_ffmpeg
def test_the_watch_sees_a_camera_in_a_subfolder(project):
    import reel

    (project / "cams").mkdir()
    (project / "b.mp4").rename(project / "cams" / "b.mp4")
    settings_(project, angles=[{"file": "a.mp4"}, {"file": "cams/b.mp4"}])
    before = reel.snapshot(project)

    os.utime(project / "cams" / "b.mp4", (1, 1))

    assert reel.snapshot(project) != before


@needs_ffmpeg
def test_suggested_cuts_leave_the_other_cameras_out(project, capsys):
    import suggest

    (project / "cuts.txt").unlink()
    for name in ("a.mp4", "b.mp4"):   # a flat colour would be flagged as blurry
        ff("-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=4", "-c:v", "libx264", "-pix_fmt", "yuv420p",
           str(project / name))

    suggest.main([str(project)])

    out = capsys.readouterr().out
    assert "a.mp4 " in out and "b.mp4" not in out


def change(folder: Path, *found: tuple) -> None:
    """layers.json with a camera change for each (start, end, show), on a.mp4."""
    (folder / "layers.json").write_text(json.dumps({"version": 1, "layers": [
        {"id": str(n), "file": "a.mp4", "start": start, "end": end, "kind": "angle", "show": show}
        for n, (start, end, show) in enumerate(found)]}))


@needs_ffmpeg
def test_a_change_of_camera_follows_its_words_on_the_reel(project, pair):
    change(project, (7.5, 8.5, "a.mp4"), (10, 11, "b.mp4"), (1, 3, "b.mp4"))
    told = []

    frames = seen(made(project, told.append))

    # the reel is 6 to 12 s of the clip, then 0 to 6 s. Each change is on exactly its frames; what is left beside one
    # and too short to be a picture goes to the camera on its other side
    assert frames == "b" * 45 + "r" * 75 + "b" * 30 + "r" * 60 + "b" * 150
    assert not any(line.startswith("Note:") for line in told)


@needs_ffmpeg
@pytest.mark.parametrize("show, angles_, note", [
    ("c.mp4", None, "asks for c.mp4, which is not one of the cameras"),
    ("b.mp4", [], "name no cameras"),
])
def test_a_change_naming_no_camera_is_left_out_with_a_note(project, pair, show, angles_, note):
    if angles_ is not None:
        settings_(project, angles=angles_)
    without = seen(made(project))
    change(project, (1, 3, show))
    told = []

    assert seen(made(project, told.append)) == without
    assert any(line.startswith("Note:") and note in line for line in told)
    assert not any("does not draw" in line for line in told)


@needs_ffmpeg
def test_a_change_on_footage_that_is_not_the_main_camera_is_said_to_be_left_out(project):
    (project / "layers.json").write_text(json.dumps({"version": 1, "layers": [
        {"id": "1", "file": "b.mp4", "start": 1, "end": 3, "kind": "angle", "show": "a.mp4"}]}))
    told = []

    made(project, told.append)

    assert any("on b.mp4, which is not the main camera" in line for line in told)
