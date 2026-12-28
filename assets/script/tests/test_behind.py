"""Pictures put behind whoever talks: they are cut out of the footage and stand in front."""
import json
import shutil
import sys
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageColor

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import layers  # noqa: E402
import render  # noqa: E402
from places import Format, behind_box, stand  # noqa: E402
from render import Cutout, Insert, Panel, Shot, output_format, render_picture, standing  # noqa: E402
from test_background import BRIGHT, DARK, inner, made_up, near, outer, read, square, write  # noqa: E402
from test_render import called  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")

CASES = json.loads((Path(__file__).parent / "layers_cases.json").read_text(encoding="utf-8"))
FMT = Format(240, 320, 30)      # tall
WIDE = Format(320, 180, 30)
BLUE = (30, 60, 200)
BOX = (100 / 320, 80 / 240, 180 / 320, 160 / 240)   # where square(100) is
# The reel is encoded lossily, and most so at the edges in the frames after a picture comes or goes. One frame out of
# step would put the person where the picture is: 200 off.
STEP = 80


def cut_out(tmp: Path, masks, box=BOX) -> Cutout:
    return Cutout(("a test's",), made_up(tmp, masks, "").matte, lambda src: box)


def drawn(tmp: Path, shots, inserts, cutout=None, fmt=FMT, fit="crop", **kwargs) -> np.ndarray:
    out = render_picture(shots, fmt, fit, tmp / ".reel-cache", inserts=inserts, cutout=cutout, say=lambda m: None, **kwargs)
    return read(out, (fmt.width, fmt.height))


@pytest.fixture
def blue(tmp_path) -> Path:
    Image.new("RGB", (240, 320), BLUE).save(tmp_path / "blue.png")
    return tmp_path / "blue.png"


def behind(src: Path, start: int, frames: int, spot="right", **more) -> Insert:
    return Insert(start, frames, src, 0, "behind", (), spot, **more)


def mask_at(place, x: int, fmt=FMT, y=80, side=80) -> np.ndarray:
    """Where a square of the footage is on the reel, once the footage is at `place`."""
    out = np.zeros((fmt.height, fmt.width), np.uint8)
    left, top = place.x + x * place.width / 320, place.y + y * place.height / 240
    out[max(0, round(top)):max(0, round(top + side * place.height / 240)),
        max(0, round(left)):max(0, round(left + side * place.width / 320))] = 255
    return out


# ---------------------------------------------------------------- where they stand

SHAPES = ("9:16", "4:5", "1:1", "16:9")
PEOPLE = {   # as they are in the footage: its size, and where in it they are
    "head and shoulders in a wide clip": ((1920, 1080), (0.27, 0.04, 0.84, 1.0)),
    "a phone held upright": ((1080, 1920), (0.0, 0.2, 1.0, 1.0)),
    "far away, all of them": ((1920, 1080), (0.45, 0.3, 0.55, 0.9)),
    "at the edge of the picture": ((1280, 720), (0.7, 0.1, 1.0, 1.0)),
}


@pytest.mark.parametrize("aspect", SHAPES)
@pytest.mark.parametrize("person", PEOPLE.values(), ids=PEOPLE)
def test_they_stand_where_the_spot_says_clear_of_the_pictures_own_part(aspect, person):
    fmt = output_format(aspect, 1080, 30)
    footage, (left, top, right, bottom) = person
    for spot in ("right", "left", "middle"):
        place = stand(fmt, footage, (left, top, right, bottom), spot)
        assert abs(place.width / place.height - footage[0] / footage[1]) < 0.02
        x, end_x = place.x + left * place.width, place.x + right * place.width
        head, foot = place.y + top * place.height, place.y + bottom * place.height
        assert head >= 0.1 * fmt.height and foot <= fmt.height + 2
        if spot == "right":
            assert fmt.width <= end_x <= fmt.width * 1.03
        elif spot == "left":
            assert -fmt.width * 0.03 <= x <= 0
        else:
            assert abs((x + end_x) / 2 - fmt.width / 2) <= 2
        own = behind_box(fmt, 100, 100, spot)
        if own:
            px, py, width, height = own
            assert px >= 0 and py >= 0 and px + width <= fmt.width and py + height <= fmt.height
            assert py + height <= head + 2 or px + width <= x + 2 or px >= end_x - 2


@pytest.mark.parametrize("case", CASES["behind"]["cases"], ids=lambda case: case["name"])
def test_shared_cases_for_a_picture_behind_them(case):
    fmt = output_format(case["aspect"], case["resolution"], 30)
    found = behind_box(fmt, *case["media"], case["spot"])
    assert (list(found) if found else None) == case["box"]


def test_they_fade_out_along_the_edges_of_the_footage_that_show(tmp_path):
    tall = output_format("9:16", 1080, 30)
    close = stand(tall, (1920, 1080), (0.27, 0.04, 0.84, 1.0), "right")     # lifted off the bottom to keep the face high
    left, top, right, bottom = close.fades
    assert close.y + close.height < tall.height and bottom > 80             # where it cuts them off, over a good bit of them
    assert right == 0                                                       # that side of the footage is out of the frame
    assert 0 < left < 30 and 0 < top < 30                                   # a hand may get there now and then

    phone = stand(tall, (1080, 1920), (0.0, 0.2, 1.0, 1.0), "right")        # near enough to the bottom to stay there
    assert phone.y + phone.height >= tall.height and phone.fades[3] == 0
    assert phone.fades[0] > 40 and phone.fades[2] == 0

    whole = stand(tall, (1920, 1080), (0.45, 0.3, 0.55, 0.9), "middle")     # all of someone: they are not cut off
    assert whole.y + 0.9 * whole.height >= tall.height - 1 and whole.fades[3] == 0


# ---------------------------------------------------------------- the picture

def test_they_stand_in_front_of_the_picture_while_it_shows_and_in_step_with_the_footage(tmp_path, blue):
    frames, masks = zip(*(square(70 + 3 * n) for n in range(24)))
    src = write(tmp_path / "a.mp4", frames)
    shots = [Shot(src, 2, 20)]
    plain = drawn(tmp_path, shots, [])

    got = drawn(tmp_path, shots, [behind(blue, 5, 9)], cut_out(tmp_path, masks))

    place = stand(FMT, (320, 240), BOX, "right")
    assert len(got) == 20
    for n in range(20):
        if not 5 <= n < 14:
            near(got[n], plain[n], STEP)
            continue
        where = mask_at(place, 70 + 3 * (n + 2))
        assert inner(where).any()
        near(got[n][inner(where)], BRIGHT, STEP)
        near(got[n][outer(where)], BLUE, STEP)


def test_a_shot_encoded_in_pieces_stays_in_step(tmp_path, blue):
    frames, masks = zip(*(square(60 + 2 * n) for n in range(60)))
    src = write(tmp_path / "a.mp4", frames)
    Image.new("RGB", (40, 40), (250, 250, 250)).save(tmp_path / "dot.png")
    dots = [Insert(n, 4, tmp_path / "dot.png", 0, "corner") for n in (8, 20, 30, 41)]
    got = drawn(tmp_path, [Shot(src, 0, 60)], [behind(blue, 4, 50, "left"), *dots], cut_out(tmp_path, masks))
    place = stand(FMT, (320, 240), BOX, "left")
    for n in range(4, 54):
        where = mask_at(place, 60 + 2 * n)
        where[200:] = 0       # a dot is over what is lower down
        near(got[n][inner(where)], BRIGHT, STEP)


def test_a_clip_is_read_once_however_many_pictures_are_put_behind_someone_in_a_shot(tmp_path, blue, monkeypatch):
    """What a picture hides is not read: a 4K clip that is open takes half a gigabyte, and three shots are made at once."""
    frames, masks = zip(*(square(60 + 2 * n) for n in range(40)))
    src = write(tmp_path / "a.mp4", frames)
    shots = [Shot(src, 0, 40)]
    plain = drawn(tmp_path, shots, [])
    opened = []
    run = render._Encoders.run
    monkeypatch.setattr(render._Encoders, "run", lambda self, cmd: opened.append(cmd.count(str(src))) or run(self, cmd))

    got = drawn(tmp_path, shots, [behind(blue, 5, 10, "left"), behind(blue, 15, 12, "right")], cut_out(tmp_path, masks))

    assert opened == [1] * 4      # before them, for each, and after them
    for part in (tmp_path / ".reel-cache").glob("shot-*.mp4"):
        assert called(part) == ["bt709"] * 3
    assert len(got) == 40
    for n in range(40):
        if 5 <= n < 27:
            where = mask_at(stand(FMT, (320, 240), BOX, "left" if n < 15 else "right"), 60 + 2 * n)
            near(got[n][inner(where)], BRIGHT, STEP)
            near(got[n][outer(where)], BLUE, STEP)
        else:
            near(got[n], plain[n], STEP)


def test_from_one_spot_to_the_next_they_slide(tmp_path, blue):
    frame, mask = square(100)
    src = write(tmp_path / "a.mp4", [frame] * 60)
    inserts = [behind(blue, 0, 20, "left"), behind(blue, 20, 30, "right", came="left"), behind(blue, 50, 10, "left")]

    got = drawn(tmp_path, [Shot(src, 0, 26), Shot(src, 26, 34)], inserts, cut_out(tmp_path, [mask] * 60))

    def middle(frame):
        ys, xs = np.nonzero((np.abs(frame - BRIGHT).max(axis=2) < 50))
        return (xs.min() + xs.max()) / 2
    at = [middle(frame) for frame in got]
    left, right = at[5], at[45]
    assert right - left > 40 and at[19] == left and abs(at[20] - left) <= 2
    assert all(b >= a - 1 for a, b in zip(at[20:30], at[21:30])) and left + 5 < at[23] < right - 1
    assert max(abs(x - right) for x in at[30:50]) <= 2      # there after 0.3 s, whatever shot that is in
    assert abs(at[50] - left) <= 2                          # and there at once when it is not said where from


def test_without_anyone_to_cut_out_there_is_only_the_picture(tmp_path, blue):
    frame, mask = square(100)
    src = write(tmp_path / "a.mp4", [frame] * 6)
    other = tmp_path / "b.mp4"
    shutil.copy(src, other)
    nobody = Cutout((), lambda *_: None, lambda src: BOX)
    split = Shot(src, 0, 6, (Panel(src, 0, (0, 0, 1, 0.5)), Panel(other, 0, (0, 0.5, 1, 0.5))))
    for shot, cutout in ((Shot(src, 0, 6), nobody), (Shot(src, 0, 6), None), (split, cut_out(tmp_path, [mask] * 6))):
        near(drawn(tmp_path, [shot], [behind(blue, 0, 6)], cutout)[3], BLUE, 8)


def test_with_one_camera_on_screen_it_is_who_is_in_that_one(tmp_path, blue):
    frame, mask = square(100)
    main = write(tmp_path / "a.mp4", [np.full((240, 320, 3), DARK, np.uint8)] * 8)
    other = write(tmp_path / "b.mp4", [frame] * 8)
    shot = Shot(main, 0, 6, (Panel(other, 2, (0, 0, 1, 1)),))
    assert standing([shot], [behind(blue, 1, 4)]) == [(other, 3, 4)]
    got = drawn(tmp_path, [shot], [behind(blue, 1, 4)], cut_out(tmp_path, [mask] * 8))[3]
    near(got[inner(mask_at(stand(FMT, (320, 240), BOX, "right"), 100))], BRIGHT, 40)


@pytest.mark.parametrize("fit", ["crop", "blur"])
def test_large_is_where_they_were(tmp_path, blue, fit):
    frames, masks = zip(*(square(60 + 5 * n) for n in range(20)))
    src = write(tmp_path / "a.mp4", frames)
    crops = {Shot(src, 0, 20): "180:240:x='40+t*60':y=0"} if fit == "crop" else {}
    plain = drawn(tmp_path, [Shot(src, 0, 20)], [], fit=fit, crops=crops)
    got = drawn(tmp_path, [Shot(src, 0, 20)], [behind(blue, 6, 10, "large")], cut_out(tmp_path, masks), fit=fit, crops=crops)
    for before, after in zip(plain[6:16], got[6:16]):
        person = (before[:, :, 0] > 150).astype(np.uint8) * 255
        middle = np.zeros_like(person)
        height = 240 if fit == "blur" else 320      # with blurred sides, only the fitted picture is the footage
        middle[(320 - height) // 2 + 30:(320 + height) // 2 - 30] = 255
        near(after[inner(person) & (middle > 0)], before[inner(person) & (middle > 0)], 30)
        near(after[outer(person)], BLUE, 40)


def test_a_cut_edge_fades_into_the_picture(tmp_path, blue):
    frame, mask = np.full((240, 320, 3), DARK, np.uint8), np.zeros((240, 320), np.uint8)
    frame[120:, 80:240], mask[120:, 80:240] = BRIGHT, 255     # down to the lower edge, and much wider than high
    src = write(tmp_path / "a.mp4", [frame] * 4)
    box = (0.25, 0.5, 0.75, 1.0)
    place = stand(FMT, (320, 240), box, "middle")
    got = drawn(tmp_path, [Shot(src, 0, 4)], [behind(blue, 0, 4, "middle")], cut_out(tmp_path, [mask] * 4, box))[2]
    end = place.y + place.height
    column = got[:, 120, 0]     # red: 230 in the person, 30 in the picture
    assert place.fades[3] >= 8 and end < 310
    assert column[end - place.fades[3] - 6] > 200 and column[end + 4] < 60
    inside = column[end - place.fades[3]:end]
    assert 80 < inside[len(inside) // 2] < 190 and all(np.diff(inside) < 12)


@pytest.mark.parametrize("name", ["w.png", "w.mp4"])
def test_a_picture_of_another_shape_is_a_card_over_a_dark_copy_of_itself(tmp_path, name):
    frame, mask = square(100)
    src = write(tmp_path / "a.mp4", [frame] * 4)
    Image.new("RGB", (320, 180), (240, 240, 240)).save(tmp_path / "w.png")
    write(tmp_path / "w.mp4", [np.full((180, 320, 3), 240, np.uint8)] * 4)
    x, y, width, height = behind_box(FMT, 320, 180, "right")
    got = drawn(tmp_path, [Shot(src, 0, 4)], [behind(tmp_path / name, 0, 4)], cut_out(tmp_path, [mask] * 4))[2]
    near(got[y + height // 2, x + width // 2], (240, 240, 240), 8)
    assert got[y, x].max() < 190 and got[y + 12, x + 12].min() > 220    # a round corner
    assert 50 < got[300, 20].mean() < 150


@pytest.mark.parametrize("drawing, ground", [((20, 20, 20), render.PAPER), ((250, 250, 250), render.NIGHT)])
def test_a_logo_has_a_plain_colour_behind_it_that_it_stands_out_from(tmp_path, drawing, ground):
    frame, mask = square(100)
    src = write(tmp_path / "a.mp4", [frame] * 4)
    logo = Image.new("RGBA", (200, 120))
    logo.paste((*drawing, 255), (60, 30, 140, 90))
    logo.save(tmp_path / "logo.png")
    x, y, width, height = behind_box(FMT, 200, 120, "right")
    got = drawn(tmp_path, [Shot(src, 0, 4)], [behind(tmp_path / "logo.png", 0, 4)], cut_out(tmp_path, [mask] * 4))[2]
    near(got[y + height // 2, x + width // 2], drawing, 8)
    near(got[y + 4, x + 4], ImageColor.getrgb(ground), 8)
    near(got[300, 20], ImageColor.getrgb(ground), 8)      # and not the room, which would show whoever talks twice


def test_only_the_shots_with_a_picture_behind_are_encoded_again_and_moving_someone_only_that_part(tmp_path, blue):
    frame, mask = square(100)
    src = write(tmp_path / "a.mp4", [frame] * 30)
    shots = [Shot(src, 0, 10), Shot(src, 15, 10)]
    names = lambda: {p.name for p in (tmp_path / ".reel-cache").glob("shot-*")}
    drawn(tmp_path, shots, [])
    plain = names()
    drawn(tmp_path, shots, [behind(blue, 12, 5)], cut_out(tmp_path, [mask] * 30))
    first = names()
    assert len(plain & first) == 1 and len(first) == 4      # a shot, and one in three: before, with and after the picture
    drawn(tmp_path, shots, [behind(blue, 12, 5)], cut_out(tmp_path, [mask] * 30, (0.2, 0.2, 0.6, 1.0)))
    assert len(first & names()) == 3
    drawn(tmp_path, shots, [])
    assert names() == plain


# ---------------------------------------------------------------- from the layers

def test_the_layers_say_where_someone_slides_from(tmp_path):
    def placed(spot, start, frames, file="a.mp4"):
        layer = {"id": f"{start}", "file": file, "start": 0, "end": 1, "kind": "media", "media": "b.png", "from": 0,
                 "placement": "behind", "spot": spot}
        return layers.Placed(layer, start, frames)
    found = layers.inserts([placed("right", 0, 10), placed("left", 10, 10), placed("left", 20, 10), placed("large", 30, 10),
                            placed(None, 40, 10), placed("left", 52, 10), placed("right", 62, 10, "b.mp4")],
                           output_format("9:16", 720, 30), tmp_path, "bottom", True)
    assert [(i.spot, i.came) for i in found] == [("right", ""), ("left", "right"), ("left", ""), ("large", ""),
                                                 ("right", ""), ("left", ""), ("right", "")]
