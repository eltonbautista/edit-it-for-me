import json
import shutil
import subprocess
import sys
from dataclasses import replace
from pathlib import Path

import cv2
import numpy as np
import pytest
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import applevision  # noqa: E402
import background  # noqa: E402
import media  # noqa: E402
import models  # noqa: E402
import settings  # noqa: E402
from render import Backdrop, Format, Insert, Panel, Shot, render_picture  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")
needs_model = pytest.mark.skipif(not models.where("background").exists(), reason="the background model is not downloaded")

FMT = Format(320, 240, 30)
DARK, BRIGHT, GREEN = (40, 60, 80), (230, 200, 40), "#20C040"
GREEN_RGB = (32, 192, 64)


@pytest.fixture(autouse=True)
def without_vision(monkeypatch):
    """The model for every computer, or the stand-in put in its place; test_applevision.py asks the Mac's own."""
    monkeypatch.setattr(applevision, "available", lambda: False)


def ff(*args, **kwargs):
    return subprocess.run(["ffmpeg", "-y", "-v", "error", *args], check=True, capture_output=True, **kwargs)


def write(path: Path, frames, fps: int = 30, extra=()) -> Path:
    """RGB frames as a lossless bt709 video."""
    h, w = frames[0].shape[:2]
    ff("-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-r", str(fps), "-i", "-",
       "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709", *extra,
       "-c:v", "libx264", "-qp", "0", str(path), input=np.stack(frames).tobytes())
    return path


def read(path: Path, size=(320, 240)) -> np.ndarray:
    raw = ff("-i", str(path), "-vf", "scale=in_color_matrix=bt709:in_range=tv", "-f", "rawvideo", "-pix_fmt", "rgb24",
             "-").stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, size[1], size[0], 3).astype(int)


def square(x: int, w: int = 320, h: int = 240, side: int = 80, dark=DARK):
    """A frame with a bright square standing in for a person, and the matte that goes with it."""
    frame, mask = np.full((h, w, 3), dark, np.uint8), np.zeros((h, w), np.uint8)
    frame[80:80 + side, x:x + side] = BRIGHT
    mask[80:80 + side, x:x + side] = 255
    return frame, mask


def made_up(tmp: Path, masks, look: str) -> Backdrop:
    """A backdrop whose matte is written by the test, not by the model: masks[n] goes with frame n of the footage."""
    def matte(src, start, frames):
        path = tmp / f"made-{start}-{frames}-{src.stem}.mkv"
        h, w = masks[0].shape
        ff("-f", "rawvideo", "-pix_fmt", "gray", "-s", f"{w}x{h}", "-r", "30", "-i", "-", "-c:v", "ffv1", str(path),
           input=np.stack(masks[start:start + frames]).tobytes())
        return path
    return Backdrop(look, (look,), matte)


def near(found, expected, within=5):
    assert np.abs(np.asarray(found) - np.asarray(expected)).max() <= within, (found, expected)


# The reel is encoded lossily, so near an edge the person's pixels shift a little with what is behind them. A matte
# that was out of step would be off by the difference between the two, well over 100.
EDGE = 30


def inner(mask, by=4):
    return cv2.erode(mask, np.ones((2 * by + 1,) * 2, np.uint8)) > 127


def outer(mask, by=4):
    return cv2.dilate(mask, np.ones((2 * by + 1,) * 2, np.uint8)) < 128


# ---------------------------------------------------------------- the setting

@pytest.mark.parametrize("value", [None, "blur", "#20c040", "room.jpg", "sets/The Room.PNG", "a.webp"])
def test_good_background_settings_are_read(tmp_path, value):
    (tmp_path / settings.SETTINGS_FILE).write_text(json.dumps({"background": value}))
    assert settings.load(tmp_path)["background"] == value


@pytest.mark.parametrize("value", ["", "#123", "#GGGGGG", "red", "movie.mp4", "list.m3u8", "a\u0000.png", 5, True])
def test_bad_background_settings_are_refused(tmp_path, value):
    (tmp_path / settings.SETTINGS_FILE).write_text(json.dumps({"background": value}))
    with pytest.raises(SystemExit, match="background"):
        settings.load(tmp_path)


def test_background_is_off_by_default():
    assert settings.DEFAULTS["background"] is None


def test_a_picture_outside_the_folder_is_refused(tmp_path):
    folder = tmp_path / "project"
    folder.mkdir()
    Image.new("RGB", (8, 8)).save(tmp_path / "x.jpg")
    with pytest.raises(SystemExit, match="outside the project folder"):
        background.check(folder, "../x.jpg")


def test_a_missing_or_unusable_picture_is_refused(tmp_path, monkeypatch):
    with pytest.raises(SystemExit, match="room.png is not there"):
        background.check(tmp_path, "room.png")
    (tmp_path / "list.png").write_text("ffconcat version 1.0\nfile /etc/passwd\n")
    with pytest.raises(SystemExit, match="list.png is not a picture"):
        background.check(tmp_path, "list.png")
    Image.new("RGB", (100, 100)).save(tmp_path / "gif.png", format="GIF")
    with pytest.raises(SystemExit, match="gif.png is not a picture"):
        background.check(tmp_path, "gif.png")
    Image.new("RGB", (100, 100)).save(tmp_path / "big.png")
    monkeypatch.setattr(media, "MAX_PIXELS", 5000)
    with pytest.raises(SystemExit, match="big.png is too large"):
        background.check(tmp_path, "big.png")


def test_what_is_behind_is_a_word_a_colour_or_the_pictures_path(tmp_path):
    Image.new("RGB", (8, 8)).save(tmp_path / "room.png")
    assert background.check(tmp_path, None) is None
    assert background.check(tmp_path, "blur") == "blur"
    assert background.check(tmp_path, "#20C040") == "#20C040"
    assert background.check(tmp_path, "room.png") == str(tmp_path / "room.png")
    Image.new("RGB", (8, 8)).save(tmp_path / "#1 room.png")     # a picture, not a colour
    assert background.check(tmp_path, "#1 room.png") == str(tmp_path / "#1 room.png")


# ---------------------------------------------------------------- joining the picture and the background

@pytest.fixture
def moving(tmp_path):
    """30 frames of a square moving 6 px a frame, and its matte."""
    frames, masks = zip(*(square(20 + 6 * n) for n in range(30)))
    return write(tmp_path / "a.mp4", frames), list(masks)


def render(tmp_path, shots, behind=None, fmt=FMT, fit="crop", **kwargs) -> np.ndarray:
    out = render_picture(shots, fmt, fit, tmp_path / ".reel-cache", behind=behind, say=lambda message: None, **kwargs)
    return read(out, (fmt.width, fmt.height))


def test_a_colour_replaces_everything_but_the_person_on_every_frame(tmp_path, moving):
    src, masks = moving
    shots = [Shot(src, 3, 24)]
    plain = render(tmp_path, shots)

    got = render(tmp_path, shots, made_up(tmp_path, masks, GREEN))

    assert len(got) == 24
    for n, frame in enumerate(got):
        near(frame[inner(masks[3 + n])], plain[n][inner(masks[3 + n])], EDGE)
        near(frame[outer(masks[3 + n])], GREEN_RGB, EDGE)


def test_the_blur_leaves_no_halo_of_the_person_around_them(tmp_path):
    frame, mask = square(100)
    frame[:, 220:] = np.where((np.arange(100) // 2 % 2)[:, None], 200, 20)   # stripes, away from the person
    src = write(tmp_path / "a.mp4", [frame] * 6)

    got = render(tmp_path, [Shot(src, 0, 6)], made_up(tmp_path, [mask] * 6, "blur"))[3]

    near(got[inner(mask)], BRIGHT, 6)
    ring = outer(mask, 2) & ~outer(mask, 16)
    ring[:, 200:] = False
    near(got[ring], DARK, 8)                             # none of the bright square has bled out of it
    assert got[120, 240:300, 0].std() < 30               # and the stripes are smoothed away


def thirds(width=600, height=200) -> Image.Image:
    img = Image.new("RGB", (width, height), (255, 0, 0))
    img.paste((0, 255, 0), (width // 3, 0, 2 * width // 3, height))
    img.paste((0, 0, 255), (2 * width // 3, 0, width, height))
    return img


def test_a_picture_fills_the_frame_by_cropping(tmp_path, moving):
    src, masks = moving
    thirds().save(tmp_path / "room.png")

    got = render(tmp_path, [Shot(src, 0, 6)], made_up(tmp_path, masks, str(tmp_path / "room.png")))[0]

    near(got[20, 10], (255, 0, 0), 8)      # 3:1 cut to 4:3: a little of the outer thirds is left
    near(got[20, 160], (0, 255, 0), 8)
    near(got[20, 310], (0, 0, 255), 8)
    near(got[20, 50], (0, 255, 0), 8)
    near(got[120, 60], BRIGHT, 6)


def test_a_phone_picture_is_turned_the_way_it_was_taken(tmp_path, moving):
    src, masks = moving
    exif = Image.Exif()
    exif[0x0112] = 6   # to be shown turned 90 degrees clockwise
    stored = Image.new("RGB", (240, 320), (255, 0, 0))
    stored.paste((0, 0, 255), (120, 0, 240, 320))   # stored right half ends up at the bottom
    stored.save(tmp_path / "room.jpg", exif=exif, quality=95)

    got = render(tmp_path, [Shot(src, 0, 6)], made_up(tmp_path, masks, str(tmp_path / "room.jpg")))[0]

    near(got[20, 300], (255, 0, 0), 8)
    near(got[220, 300], (0, 0, 255), 8)


def test_both_cameras_of_a_split_are_replaced_and_broll_is_left_alone(tmp_path, moving):
    src, masks = moving
    other = tmp_path / "b.mp4"
    shutil.copy(src, other)
    Image.new("RGB", (100, 100), (250, 250, 250)).save(tmp_path / "card.png")
    split = Shot(src, 0, 12, (Panel(src, 0, (0.0, 0.0, 0.5, 1.0)), Panel(other, 0, (0.5, 0.0, 0.5, 1.0))))
    card = Insert(6, 6, tmp_path / "card.png", 0, "corner")

    got = render(tmp_path, [split], made_up(tmp_path, masks, GREEN), inserts=[card])

    for x in (10, 170):
        near(got[2][20, x], GREEN_RGB)
    near(got[8][200, 280], (250, 250, 250))


def test_blurred_sides_around_a_replaced_background_show_the_colour(tmp_path, moving):
    src, masks = moving
    tall = Format(240, 320, 30)
    plain = render(tmp_path, [Shot(src, 0, 6)], fmt=tall, fit="blur")

    got = render(tmp_path, [Shot(src, 0, 6)], made_up(tmp_path, masks, GREEN), fmt=tall, fit="blur")

    near(got[0][20, 120], GREEN_RGB)                    # above the fitted picture
    near(got[0][100, 10], GREEN_RGB)                    # and in it, beside the person
    near(got[0][160, 45], plain[0][160, 45], 8)         # who is where they were


def test_the_matte_is_cropped_with_its_picture(tmp_path, moving):
    src, masks = moving
    plain = render(tmp_path, [Shot(src, 0, 12)], fmt=Format(240, 240, 30), crops={Shot(src, 0, 12): "240:240:x='40+t*60':y=0"})

    got = render(tmp_path, [Shot(src, 0, 12)], made_up(tmp_path, masks, GREEN), fmt=Format(240, 240, 30),
                 crops={Shot(src, 0, 12): "240:240:x='40+t*60':y=0"})

    for before, after in zip(plain, got):
        person = (before[:, :, 0] > 150).astype(np.uint8) * 255
        near(after[inner(person)], before[inner(person)], EDGE)
        near(after[outer(person)], GREEN_RGB, EDGE)


def test_with_no_background_the_shot_keeps_its_name_and_is_not_encoded_again(tmp_path, moving):
    src, masks = moving
    render(tmp_path, [Shot(src, 0, 6)])
    before = {p.name for p in (tmp_path / ".reel-cache").glob("shot-*")}
    render(tmp_path, [Shot(src, 0, 6)], made_up(tmp_path, masks, GREEN))
    assert not before & {p.name for p in (tmp_path / ".reel-cache").glob("shot-*")}
    render(tmp_path, [Shot(src, 0, 6)])
    assert before == {p.name for p in (tmp_path / ".reel-cache").glob("shot-*")}


# ---------------------------------------------------------------- the matte

def by_green(rgb: np.ndarray) -> np.ndarray:
    """Stands in for the model: the bright square is the person."""
    return (rgb[:, :, 1] > 130).astype(np.float32)


@pytest.fixture
def seen(monkeypatch):
    """How many frames the stand-in model was asked about."""
    calls = []
    monkeypatch.setattr(background, "_predict", lambda rgb: calls.append(1) or by_green(rgb))
    return calls


def footage(tmp_path: Path, kind: str) -> Path:
    """3 s of the square moving 10 px a frame, in the ways recordings come."""
    frames = [square(10 + (10 * n) % 220)[0] for n in range(90)]
    if kind == "steady":
        return write(tmp_path / "a.mp4", frames)
    if kind == "60 fps":
        return write(tmp_path / "a.mp4", [square(10 + (10 * n) % 220)[0] for n in range(180)], fps=60)
    if kind == "uneven":   # a variable frame rate, as phones and Zoom record
        return write(tmp_path / "a.mp4", frames, extra=("-vf", "setpts='(N*3+gt(mod(N,3),0)*1.4+gt(mod(N,7),3))/90/TB',"
                                                       "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
                                                       "-fps_mode", "passthrough", "-video_track_timescale", "90000"))
    upright = write(tmp_path / "stored.mp4", [np.rot90(f).copy() for f in frames])   # turned: stored on its side
    ff("-display_rotation", "-90", "-i", str(upright), "-c", "copy", str(tmp_path / "a.mp4"))
    return tmp_path / "a.mp4"


@pytest.mark.parametrize("kind", ["steady", "60 fps", "uneven", "on its side"])
def test_the_matte_lines_up_with_its_picture_on_every_frame(tmp_path, seen, monkeypatch, kind):
    # no smoothing: each frame's matte is its own picture's
    monkeypatch.setattr(background, "HUMANSEG", replace(background.HUMANSEG, new=1.0))
    monkeypatch.setattr(background, "CHUNK", 1)     # seconds: the matte is made from several seeks
    src = footage(tmp_path, kind)
    cache = tmp_path / ".reel-cache"
    shots = [Shot(src, 40, 17), Shot(src, 7, 61)]   # mid-way, and over ranges made for the other
    plain = render(tmp_path, shots)

    behind, unfound = background.backdrop(GREEN, [(s.src, s.start, s.frames) for s in shots], 30, cache, lambda m: None)
    got = render(tmp_path, shots, behind)

    assert not unfound and len(got) == len(plain) == 78
    for n, (before, after) in enumerate(zip(plain, got)):
        person = (before[:, :, 1] > 150).astype(np.uint8) * 255
        assert person.any()
        near(after[inner(person, 5)], before[inner(person, 5)], EDGE)
        near(after[outer(person, 5)], GREEN_RGB, EDGE)


def grey(path: Path) -> np.ndarray:
    raw = ff("-i", str(path), "-f", "rawvideo", "-pix_fmt", "gray", "-").stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, background.HUMANSEG.matte, background.HUMANSEG.matte)


def test_only_footage_not_seen_before_is_given_to_the_model(tmp_path, seen):
    src = footage(tmp_path, "steady")
    cache = tmp_path / ".reel-cache"

    assert len(grey(background.matte(src, 10, 30, 30, cache))) == 30 and len(seen) == 30
    background.matte(src, 10, 30, 30, cache)
    background.matte(src, 15, 10, 30, cache)        # trimmed: nothing new
    assert len(seen) == 30
    assert len(grey(background.matte(src, 0, 60, 30, cache))) == 60 and len(seen) == 60   # both ends are new


def test_smoothing_starts_fresh_at_each_shot(tmp_path, monkeypatch):
    monkeypatch.setattr(background, "_predict", lambda rgb: np.full((192, 192), 0.7 * float(rgb[96, 96, 1] > 128), np.float32))
    frames = [np.full((240, 320, 3), 255 if n >= 5 else 0, np.uint8) for n in range(10)]
    src = write(tmp_path / "a.mp4", frames)

    whole = grey(background.matte(src, 0, 10, 30, tmp_path / "c"))
    cut = grey(background.matte(src, 5, 5, 30, tmp_path / "c"))

    assert whole[5].mean() == pytest.approx(0.64 * 255, abs=4)   # 0.6 of the new and 0.4 of the nothing before
    assert cut[0].mean() == 255                                  # nothing is carried over a cut


def test_a_microphone_leaves_no_hole_in_a_person_but_a_real_gap_stays(tmp_path, seen):
    frame, _ = square(60, side=140)
    frame[100:114, 80:94] = DARK        # a clip-on microphone: 0.3% of the picture
    frame[150:190, 140:180] = DARK      # between an arm and the body: 2%
    src = write(tmp_path / "a.mp4", [frame] * 3)

    found = grey(background.matte(src, 0, 3, 30, tmp_path / "c"))[2]

    at = lambda x, y: found[round(y / 240 * found.shape[0]), round(x / 320 * found.shape[1])]
    assert [at(x, 107) for x in range(70, 105, 3)] == [255] * 12
    assert at(160, 170) == 0 and at(20, 20) == 0


def test_a_model_that_goes_by_the_frames_before_starts_anew_on_each_stretch(tmp_path, monkeypatch):
    fed = []

    def watch():
        fed.append(0)

        def look(rgb):
            fed[-1] += 1
            return by_green(rgb)
        return look
    monkeypatch.setattr(background, "HUMANSEG", replace(background.HUMANSEG, watch=watch))
    monkeypatch.setattr(background, "CHUNK", 1)
    background.matte(footage(tmp_path, "steady"), 10, 45, 30, tmp_path / "c")
    assert fed == [30, 15]


def test_what_one_model_said_is_not_taken_for_anothers(tmp_path, seen, monkeypatch):
    src = footage(tmp_path, "steady")
    background.matte(src, 0, 12, 30, tmp_path / "c")
    monkeypatch.setattr(background, "HUMANSEG", replace(background.HUMANSEG, name="another"))
    background.matte(src, 0, 12, 30, tmp_path / "c")
    assert len(seen) == 24


def test_an_answer_that_is_not_a_square_fills_the_kept_one(tmp_path, monkeypatch):
    """The Mac's own model is shown the frame at its own shape, and answers in a shape of its own."""
    shapes = set()

    def look(rgb):
        shapes.add(rgb.shape)
        return cv2.resize(by_green(rgb), (48, 64))
    monkeypatch.setattr(background, "HUMANSEG", background.Model("own shape", 96, 160, 128, False, (0.3, 0.7), 1.0, lambda: look))
    frame, _ = square(200)
    src = write(tmp_path / "a.mp4", [frame] * 2)
    raw = ff("-i", str(background.matte(src, 0, 2, 30, tmp_path / "c")), "-f", "rawvideo", "-pix_fmt", "gray", "-").stdout
    found = np.frombuffer(raw, np.uint8).reshape(2, 128, 128)[1]
    assert shapes == {(120, 160, 3)}
    assert found[round(120 / 240 * 128), round(240 / 320 * 128)] == 255 and found[64, 20] == 0


def test_where_the_person_is_does_not_mind_the_odd_frame(tmp_path, seen):
    frames = [square(100)[0] for _ in range(24)] + [square(220)[0] for _ in range(2)]
    frames[5] = np.full((240, 320, 3), DARK, np.uint8)      # out of the picture for a moment
    src = write(tmp_path / "a.mp4", frames)

    cut, unfound = background.cutout([(src, 0, 12), (src, 12, 14)], 30, tmp_path / "c", lambda m: None)

    left, top, right, bottom = cut.box(src)
    near([left * 320, top * 240, right * 320, bottom * 240], [100, 80, 180, 160], 4)
    assert not unfound and cut.matte(src, 0, 12).exists()


def test_where_nobody_is_there_is_nobody_to_cut_out(tmp_path, seen):
    src = write(tmp_path / "a.mp4", [square(100)[0]] * 12 + [np.full((240, 320, 3), DARK, np.uint8)] * 12)
    log = []
    cut, unfound = background.cutout([(src, 0, 12), (src, 12, 12)], 30, tmp_path / "c", log.append)
    assert cut.matte(src, 12, 12) is None and cut.matte(src, 0, 12) and unfound == ["a.mp4 (0.4-0.8 s)"]
    assert any("no person found in a.mp4 (0.4-0.8 s)" in line for line in log)

    cut, _ = background.cutout([(src, 12, 12)], 30, tmp_path / "c", log.append)
    assert cut.box(src) is None and cut.box(tmp_path / "other.mp4") is None


def test_trimming_a_cut_hardly_ever_moves_the_person(tmp_path, seen):
    src = write(tmp_path / "a.mp4", [square(100 + n % 5)[0] for n in range(40)])
    boxes = {background.cutout([(src, first, 30)], 30, tmp_path / "c", lambda m: None)[0].box(src) for first in range(6)}
    assert len(boxes) == 1


def test_a_shot_with_no_person_keeps_its_picture(tmp_path, seen):
    src = write(tmp_path / "empty.mp4", [np.full((240, 320, 3), DARK, np.uint8)] * 12)
    shots = [Shot(src, 0, 12)]
    plain = render(tmp_path, shots)

    behind, unfound = background.backdrop(GREEN, [(src, 0, 12)], 30, tmp_path / ".reel-cache", lambda m: None)

    assert unfound == ["empty.mp4 (0.0-0.4 s)"] and behind.matte(src, 0, 12) is None
    near(render(tmp_path, shots, behind), plain, 0)


def test_unused_mattes_are_the_ones_not_kept(tmp_path, seen):
    src = footage(tmp_path, "steady")
    cache = tmp_path / ".reel-cache"
    background.matte(src, 0, 30, 30, cache)
    background.matte(src, 60, 30, 30, cache)
    everything = set(cache.glob("matte-*"))

    assert len(everything) == 4
    assert [p.suffix for p in background.kept([(src, 5, 10)], 30, cache)] == [".npz"]   # no matte of that stretch
    kept = background.kept([(src, 0, 30)], 30, cache)
    assert sorted(p.suffix for p in kept) == [".mkv", ".npz"] and kept < everything
    assert background.kept([(src, 0, 30)], 25, cache) == set()


def test_a_damaged_cache_file_is_made_again(tmp_path, seen):
    src = footage(tmp_path, "steady")
    background.matte(src, 0, 12, 30, tmp_path / "c")
    ranges, video = sorted((tmp_path / "c").glob("matte-*"), key=lambda p: p.suffix == ".mkv")
    ranges.write_bytes(b"not an archive")
    video.unlink()

    assert len(grey(background.matte(src, 0, 12, 30, tmp_path / "c"))) == 12 and len(seen) == 24
    video.unlink()
    background.matte(src, 0, 12, 30, tmp_path / "c")
    assert len(seen) == 24      # it was replaced, not made again each time


# ---------------------------------------------------------------- the real model

def person(cx: int, w: int = 640, h: int = 360, back=(60, 140, 60)) -> np.ndarray:
    """A drawn head, neck and shoulders in plain clothes, which the model takes for a person."""
    img = np.full((h, w, 3), back, np.uint8)
    skin, shirt, hair = (220, 175, 140), (40, 60, 110), (60, 40, 30)

    def p(x, y):
        return cx + x, y
    cv2.ellipse(img, p(0, 370), (150, 130), 0, 180, 360, shirt, -1, cv2.LINE_AA)
    cv2.rectangle(img, p(-28, 180), p(28, 255), (200, 155, 120), -1)
    cv2.ellipse(img, p(0, 125), (64, 84), 0, 0, 360, skin, -1, cv2.LINE_AA)
    cv2.ellipse(img, p(0, 90), (68, 55), 0, 180, 360, hair, -1, cv2.LINE_AA)
    for dx in (-24, 24):
        cv2.ellipse(img, p(dx, 115), (11, 6), 0, 0, 360, (240, 240, 240), -1, cv2.LINE_AA)
        cv2.circle(img, p(dx, 115), 5, (25, 35, 50), -1, cv2.LINE_AA)
        cv2.line(img, p(dx - 14, 100), p(dx + 14, 99), hair, 5, cv2.LINE_AA)
    cv2.line(img, p(0, 120), p(-7, 150), (180, 135, 100), 4, cv2.LINE_AA)
    cv2.ellipse(img, p(0, 170), (24, 10), 0, 0, 180, (170, 80, 80), -1, cv2.LINE_AA)
    return img


@needs_model
def test_the_model_keeps_a_drawn_person_and_replaces_what_is_behind_them(tmp_path):
    fmt = Format(640, 360, 30)
    centres = [240 + 5 * n for n in range(30)]
    src = write(tmp_path / "a.mp4", [person(cx) for cx in centres])
    shots = [Shot(src, 0, 30)]
    plain = render(tmp_path, shots, fmt=fmt)

    behind, unfound = background.backdrop("#C02080", [(src, 0, 30)], 30, tmp_path / ".reel-cache", lambda m: None)
    got = render(tmp_path, shots, behind, fmt=fmt)

    assert not unfound and len(got) == 30
    for cx, before, after in zip(centres, plain, got):
        face = np.abs(after - before)[120:170, cx - 30:cx + 30]
        assert face.mean() < 5 and face.max() < 40     # the lossy encoder moves a few pixels by more than others
        near(after[20, 20], (192, 32, 128))
        near(after[20, 620], (192, 32, 128))


def among_shelves(cx: int) -> np.ndarray:
    """The drawn person on a wide picture with plenty going on behind them, as a room has."""
    img = np.full((360, 640, 3), (150, 190, 160), np.uint8)
    for x in range(10, 640, 34):
        for y in (40, 130):
            colour = ((x * 7 + y) % 200 + 40, (x * 3) % 180 + 40, (y * 2 + x) % 160 + 60)
            cv2.rectangle(img, (x, y), (x + 20, y + 60), colour, -1)
    for y in (100, 190):
        cv2.rectangle(img, (0, y), (640, y + 8), (90, 60, 30), -1)
    drawn = person(cx, back=(1, 2, 3))
    on = np.any(drawn != (1, 2, 3), axis=2)
    img[on] = drawn[on]
    return img


@needs_model
@pytest.mark.parametrize("cx", [240, 400])
def test_the_shirt_is_not_seen_through_on_a_wide_picture_with_a_busy_background(tmp_path, cx):
    frame = among_shelves(cx)
    src = write(tmp_path / "a.mp4", [frame] * 6)
    shirt = cv2.erode(np.all(frame == (40, 60, 110), axis=2).astype(np.uint8), np.ones((9, 9), np.uint8)) > 0

    behind, unfound = background.backdrop("#C02080", [(src, 0, 6)], 30, tmp_path / ".reel-cache", lambda m: None)
    got = render(tmp_path, [Shot(src, 0, 6)], behind, fmt=Format(640, 360, 30))[3]

    assert not unfound
    through = np.abs(got - (40, 60, 110)).max(axis=2)[shirt] > 25   # the colour behind, or a mix with it
    assert through.mean() < 0.03
    near(got[20, 20], (192, 32, 128))
    near(got[20, 620], (192, 32, 128))
