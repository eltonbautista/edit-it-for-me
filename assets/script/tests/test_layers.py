import json
import os
import shutil
import subprocess
import sys
from types import SimpleNamespace
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import captions  # noqa: E402
import layers  # noqa: E402
import lettering  # noqa: E402
import media  # noqa: E402
from render import Insert, Shot, corner_box, output_format, popup_box, render_picture  # noqa: E402

# shared with src/core/layers.test.ts, so the app's preview places titles as the render does
CASES = json.loads((Path(__file__).parent / "layers_cases.json").read_text(encoding="utf-8"))
SHAPES = ("9:16", "16:9", "1:1", "4:5")
LONG = "What we learned after three years of measuring the tides at Kampot harbour with a very patient team"


def layer(id="t", start=0.0, end=1.0, text="Maria Lopez", style="lower-third", subtitle=None, file="a.mp4"):
    return {"id": id, "file": file, "start": start, "end": end, "kind": "title", "text": text, "subtitle": subtitle,
            "style": style}


def write(folder: Path, found) -> None:
    (folder / "layers.json").write_text(json.dumps({"version": 1, "layers": found}), encoding="utf-8")


@pytest.mark.parametrize("case", CASES["place"], ids=lambda case: case["name"])
def test_shared_placement_cases(case):
    shots = [Shot(Path(name), start, frames) for name, start, frames in case["shots"]]
    found = [layer(id, start, end, file=name) for id, name, start, end in case["layers"]]
    assert [[p.layer["id"], p.start, p.frames] for p in layers.place(found, shots, 30)] == case["placed"]


def test_shared_cases_for_which_title_is_on_screen():
    case = CASES["onScreen"]
    placed = [layers.Placed(layer(id, style=style), start, frames) for id, style, start, frames in case["placed"]]
    found = [(start, start + length, p.layer["id"]) for styles in layers.TITLE_PLACES
             for start, length, p in layers.in_turn([p for p in placed if p.layer["style"] in styles])]
    for frame, ids in case["at"]:
        assert [id for start, end, id in found if start <= frame < end] == ids, frame


def broll(id="m", start=0.0, end=1.0, name="b.mp4", offset=0, placement="full", file="a.mp4"):
    return {"id": id, "file": file, "start": start, "end": end, "kind": "media", "media": name, "from": offset,
            "placement": placement}


def test_shared_cases_for_which_broll_is_drawn(tmp_path):
    case = CASES["inserts"]
    placed = [layers.Placed(broll(id, name=f"{id}.mp4", offset=offset, placement=placement), start, frames)
              for id, placement, offset, start, frames in case["placed"]]
    found = layers.inserts(placed, output_format("16:9", 720, 30), tmp_path, None)
    assert [[i.src.stem, i.start, i.frames, i.src_start] for i in found] == case["drawn"]


@pytest.mark.parametrize("case", CASES["corner"]["cases"], ids=lambda case: case["name"])
def test_shared_cases_for_the_corner_picture(tmp_path, monkeypatch, case):
    fmt = output_format(case["aspect"], case["resolution"], 30)
    placed = [layers.Placed(broll(placement="corner"), 0, 30)]
    if case["lowerThird"] is not None:   # the width of its text is given, whatever the fonts here are
        placed.append(layers.Placed(layer(), 0, 30))
        font = SimpleNamespace(getlength=lambda line: case["lowerThird"])
        monkeypatch.setattr(captions, "find_font", lambda size, wide=False: font)
    avoid = layers.inserts(placed, fmt, tmp_path, case["captions"])[0].avoid
    x, y, width, height = corner_box(fmt, *case["media"], avoid)
    assert [x, y, width, height] == case["box"]
    assert 0 <= x < x + width <= fmt.width and 0 <= y < y + height <= fmt.height
    for top, bottom, right in avoid:
        assert y + height <= top or y >= bottom or x >= right


@pytest.mark.parametrize("case", CASES["popup"]["cases"], ids=lambda case: case["name"])
def test_shared_cases_for_a_popup(tmp_path, monkeypatch, case):
    fmt = output_format(case["aspect"], case["resolution"], 30)
    placed = [layers.Placed(broll(name="b.png", placement="popup") | {"spot": case["spot"]}, 40, 30)]
    placed += [layers.Placed(layer(f"t{n}", text=text, subtitle=under, style=style), 0, 60)
               for n, (style, text, under) in enumerate(case["titles"])]
    if "lowerThird" in case:
        placed.append(layers.Placed(layer(), 0, 60))
        font = SimpleNamespace(getlength=lambda line: case["lowerThird"])
        monkeypatch.setattr(captions, "find_font", lambda size, wide=False: font)
    placed.append(layers.Placed(layer("gone", text=LONG, style="headline"), 0, 40))   # over by then
    popup, = layers.inserts(placed, fmt, tmp_path, case["captions"], case["short"])
    assert popup.spot == case["spot"]
    assert list(popup_box(fmt, *case["media"], popup.spot, popup.avoid)) == case["box"]


@pytest.mark.parametrize("aspect", SHAPES)
@pytest.mark.parametrize("spot", layers.SPOTS["popup"])
def test_a_popup_of_any_shape_stays_in_the_frame_and_off_the_text(tmp_path, aspect, spot):
    fmt = output_format(aspect, 720, 30)
    for position in ("bottom", "middle", "top", None):
        for title in ("headline", "hook", None):
            for short in (False, True):
                placed = [layers.Placed(broll(name="b.png", placement="popup") | {"spot": spot}, 0, 30)]
                placed += [layers.Placed(layer(text="My day", style=title), 0, 30)] if title else []
                avoid = layers.inserts(placed, fmt, tmp_path, position, short)[0].avoid
                _, first, _, height, *_ = popup_box(fmt, 1, 10_000, spot)   # all the height the spot has
                free = longest = 0
                for row in range(first, first + height):
                    free = 0 if any(top <= row < bottom for top, bottom, _ in avoid) else free + 1
                    longest = max(longest, free)
                for media_size in ((1920, 1080), (1080, 1920), (64, 64), (4000, 100)):
                    x, y, width, height = popup_box(fmt, *media_size, spot, avoid)
                    assert 0 <= x < x + width <= fmt.width and 0 <= y < y + height <= fmt.height
                    if longest > 0.12 * fmt.height:
                        assert all(y + height <= top or y >= bottom for top, bottom, _ in avoid), (position, title, avoid)


def test_a_popup_with_no_spot_goes_above_the_head(tmp_path):
    popup, = layers.inserts([layers.Placed(broll(placement="popup"), 0, 30)], output_format("9:16", 720, 30), tmp_path, None)
    assert popup.spot == "top"


@pytest.mark.parametrize("case", CASES["wrap"], ids=lambda case: case["text"][:20])
def test_shared_wrapping_cases(case):
    assert layers.wrap(case["text"], case["chars"]) == case["lines"]


def test_no_file_is_no_layers(tmp_path):
    assert layers.load(tmp_path) == []


def test_what_the_file_holds_is_given_back_whole(tmp_path):
    write(tmp_path, CASES["valid"])
    assert layers.load(tmp_path) == CASES["valid"]


@pytest.mark.parametrize("case", CASES["invalid"], ids=lambda case: case["why"])
def test_a_bad_layer_stops_the_render_and_says_which(tmp_path, case):
    write(tmp_path, [CASES["valid"][0] | {"id": "ok"}, case["layer"]])
    with pytest.raises(SystemExit, match=r"layers\.json.*layer 2"):
        layers.load(tmp_path)


@pytest.mark.parametrize("text", ["{", "[]", '{"version":2,"layers":[]}', '{"version":1}', "[" * 100000,
                                  '{"version":1,"layers":[%s]}' % ",".join(["{}"] * 501), " " * 1_000_001],
                         ids=["broken", "a list", "another version", "no layers", "nested", "too many", "too big"])
def test_a_bad_file_stops_the_render_and_is_left_alone(tmp_path, text):
    (tmp_path / "layers.json").write_text(text, encoding="utf-8")
    with pytest.raises(SystemExit, match=r"layers\.json"):
        layers.load(tmp_path)
    assert (tmp_path / "layers.json").read_text(encoding="utf-8") == text


def test_the_same_id_twice_is_refused(tmp_path):
    write(tmp_path, [layer("x"), layer("x")])
    with pytest.raises(SystemExit, match="layer 2"):
        layers.load(tmp_path)


def test_a_linked_clip_that_leads_out_of_the_folder_is_refused(tmp_path):
    folder = tmp_path / "project"
    folder.mkdir()
    (tmp_path / "outside.mp4").write_bytes(b"x")
    (folder / "a.mp4").symlink_to(tmp_path / "outside.mp4")
    write(folder, [layer()])
    with pytest.raises(SystemExit, match="outside the project folder"):
        layers.load(folder)


def placed(*found):
    return [layers.Placed(each, round(each["start"] * 30), round((each["end"] - each["start"]) * 30)) for each in found]


def box(png: Path, track):
    """Where on the frame a title image has something in it: left, top, right, bottom."""
    left, top, right, bottom = Image.open(png).getchannel("A").getbbox()
    return track.x + left, track.y + top, track.x + right, track.y + bottom


@pytest.mark.parametrize("resolution", [720, 1080, 2160])
@pytest.mark.parametrize("aspect", SHAPES)
def test_long_titles_stay_inside_the_frame_and_off_the_captions_and_each_other(tmp_path, aspect, resolution):
    fmt = output_format(aspect, resolution, 30)
    both = placed(layer("l", text=LONG, subtitle=LONG, style="lower-third"),
                  layer("h", text=LONG, subtitle=LONG, style="headline"))
    for position in ("bottom", "middle", "top", None):
        tracks = layers.title_tracks(both, fmt, "#FFD400", tmp_path, position)
        boxes = [box(track.items[0][2], track) for track in tracks]
        for left, top, right, bottom in boxes:
            assert 0 <= left < right <= fmt.width and 0 <= top < bottom <= fmt.height
        headline, third = boxes[layers.STYLES.index("headline")], boxes[layers.STYLES.index("lower-third")]
        assert headline[3] <= third[1]
        if position:
            _, height, _, y = captions.band(fmt, position)
            for _, top, _, bottom in boxes:
                assert bottom <= y or top >= y + height, (position, top, bottom, y, height)


@pytest.mark.parametrize("aspect", SHAPES)
@pytest.mark.parametrize("text, subtitle", [("How I edit", None), (LONG, LONG)])
def test_an_opening_title_stays_inside_the_frame_and_off_the_captions(tmp_path, aspect, text, subtitle):
    fmt = output_format(aspect, 720, 30)
    for position in ("bottom", "middle", "top", None):
        for short in (False, True):
            track, = layers.title_tracks(placed(layer("k", text=text, subtitle=subtitle, style="hook")), fmt, "#FFD400",
                                         tmp_path, position, short)
            left, top, right, bottom = box(track.items[0][2], track)
            assert 0 <= left < right <= fmt.width and 0 <= top < bottom <= fmt.height
            assert abs((left + right) / 2 - fmt.width / 2) <= 2
            if position:
                _, height, _, y = captions.band(fmt, position, captions.SHORT if short else captions.FULL)
                assert bottom <= y or top >= y + height, (position, short)


def test_an_opening_title_is_black_on_a_white_box_with_round_corners_as_wide_as_its_words(tmp_path):
    fmt = output_format("9:16", 720, 30)
    drawn = lambda text: layers.title_tracks(placed(layer("k", text=text, style="hook")), fmt, "#FFD400", tmp_path)[0]
    track = drawn("How I edit")
    left, top, right, bottom = box(track.items[0][2], track)
    img = np.array(Image.open(track.items[0][2]).convert("RGBA")).astype(int)
    img = img[top - track.y:bottom - track.y, left - track.x:right - track.x]
    middle = img[img.shape[0] // 2]
    assert (middle[:, 3] == 255).all() and middle[:4, :3].min() > 250 and middle[-4:, :3].min() > 250
    solid = img[img[..., 3] == 255][:, :3]
    assert (solid.max(axis=1) < 40).sum() > 200                    # the letters
    assert img[0, 0, 3] == img[0, -1, 3] == img[-1, 0, 3] == 0     # the corners
    wider = drawn("How I edit my videos")
    assert box(wider.items[0][2], wider)[0] < left


def test_a_headline_and_an_opening_title_are_never_on_at_once(tmp_path):
    both = [layers.Placed(layer("k", text="How I edit", style="hook"), 0, 60),
            layers.Placed(layer("h", text="My day", style="headline"), 20, 20)]
    tracks = layers.title_tracks(both, output_format("9:16", 720, 30), "#FFD400", tmp_path)
    assert sorted((start, frames) for track in tracks for start, frames, _ in track.items) == [(0, 20), (20, 20), (40, 20)]
    assert len(tracks) == 2


def there(top, bottom):
    """A head that is this far down the frame."""
    return 0.3, top, 0.7, bottom


def shown_while(placement="popup", start=60, frames=60, **rest):
    return layers.Placed({"id": "x", "file": "a.mp4", "start": 0, "end": 9, "kind": "media", "media": "x.png", "from": 0,
                          "placement": placement, **rest}, start, frames)


@pytest.mark.parametrize("aspect, head, position, others, low", [
    ("9:16", there(0.02, 0.48), "bottom", [], True),         # wide footage cropped to a tall frame
    ("9:16", there(0.02, 0.48), None, [], True),
    ("9:16", there(0.02, 0.48), "top", [], True),
    ("9:16", there(0.24, 0.5), "bottom", [], False),         # there is room above it
    ("9:16", there(0.17, 0.5), "bottom", [], False),         # it only meets the hair
    ("9:16", there(0.02, 0.75), "bottom", [], False),        # a face that fills the frame: over the forehead, not the mouth
    ("9:16", None, "bottom", [], False),
    ("16:9", there(0.02, 0.45), "bottom", [], True),
    ("9:16", there(0.02, 0.48), "bottom", [shown_while()], False),   # the user has put something there
    ("9:16", there(0.02, 0.48), "bottom", [shown_while("behind")], False),
    ("9:16", there(0.02, 0.48), "bottom", [shown_while(auto=True), shown_while(start=130)], True),
    ("9:16", there(0.02, 0.48), "bottom", placed(layer("name", text="Ann")), False),
])
def test_an_opening_title_goes_under_the_chin_when_it_would_be_over_the_face(tmp_path, aspect, head, position, others, low):
    fmt = output_format(aspect, 720, 30)
    first = layers.opening("How I edit all of my videos in one hour", [], 30, 300)
    found = layers.lowered(first, others, head, fmt, position, True)
    assert [(p.layer, p.start, p.frames, p.low) for p in found] == [(first[0].layer, 0, 120, low)]
    track, = layers.title_tracks(found, fmt, "#FFD400", tmp_path, position, True)
    _, top, _, bottom = box(track.items[0][2], track)
    if low:
        assert head[3] * fmt.height <= top and bottom <= fmt.height * 0.86
        if position:
            _, height, _, y = captions.band(fmt, position, captions.SHORT)
            assert bottom <= y or top >= y + height
    else:
        assert bottom < fmt.height / 2


def test_a_reel_without_an_opening_title_has_none_to_lower():
    assert layers.lowered([], [], there(0.02, 0.48), output_format("9:16", 720, 30), "bottom") == []


def test_a_title_that_is_lowered_and_one_that_is_not_have_places_of_their_own(tmp_path):
    fmt = output_format("9:16", 720, 30)
    both = [layers.Placed(layer("k", text="How I edit", style="hook"), 0, 60, low=True),
            layers.Placed(layer("h", text="My day", style="hook"), 60, 20)]
    one, other = layers.title_tracks(both, fmt, "#FFD400", tmp_path, "bottom", True)
    assert {(track.y > fmt.height / 2, *[start for start, _, _ in track.items]) for track in (one, other)} == {(True, 0), (False, 60)}


@pytest.mark.parametrize("case", CASES["opening"]["cases"], ids=lambda case: case["name"])
def test_shared_cases_for_the_opening_title(case):
    said = [captions.Word(*word) for word in case["said"]]
    found = [[p.layer["text"], p.start, p.frames] for p in layers.opening(case["hook"], said, 30, case["frames"])]
    assert found == ([case["title"]] if case["title"] else [])


@pytest.mark.parametrize("text", ["Maria", LONG])
@pytest.mark.parametrize("aspect", SHAPES)
def test_a_corner_picture_never_covers_the_captions_or_a_lower_third(tmp_path, aspect, text):
    fmt = output_format(aspect, 720, 30)
    both = placed(layer(text=text))
    for position in ("bottom", "middle", "top", None):
        x, y, width, height = corner_box(fmt, 640, 360, layers.keep_off(both, fmt, position))
        track = layers.title_tracks(both, fmt, "#FFD400", tmp_path, position)[0]
        left, top, right, bottom = box(track.items[0][2], track)
        assert x >= right or y >= bottom or y + height <= top, position
        if position:
            _, strip, _, at = captions.band(fmt, position)
            assert y >= at + strip or y + height <= at, position


def test_a_short_lower_third_does_not_move_the_corner_picture_off_the_bottom():
    fmt = output_format("16:9", 720, 30)
    bottom = corner_box(fmt, 640, 360)
    assert corner_box(fmt, 640, 360, layers.keep_off(placed(layer(text="Maria")), fmt, None)) == bottom
    assert corner_box(fmt, 640, 360, layers.keep_off(placed(layer(text=LONG)), fmt, None))[1] < bottom[1]


@pytest.mark.parametrize("text", ["Party 🎉🎉", "研究主任 王小明", "مرحبا", "𝔘𝔫𝔦𝔠𝔬𝔡𝔢 \ue000", "x" * 100, "a\x07b\ud800c"])
def test_odd_text_is_drawn_without_trouble(tmp_path, text):
    fmt = output_format("9:16", 720, 30)
    tracks = layers.title_tracks(placed(layer(text=text, subtitle=text)), fmt, "#FFD400", tmp_path, None)
    left, top, right, bottom = box(tracks[0].items[0][2], tracks[0])
    assert 0 <= left and right <= fmt.width and bottom <= fmt.height


def test_without_any_of_the_fonts_it_still_draws(tmp_path, monkeypatch):
    monkeypatch.setattr(captions, "FONTS", [])
    monkeypatch.setattr(captions, "WIDE_FONT", "/nowhere")
    tracks = layers.title_tracks(placed(layer()), output_format("9:16", 720, 30), "#FFD400", tmp_path, None)
    assert Image.open(tracks[0].items[0][2]).getchannel("A").getbbox()


def test_an_image_is_named_by_what_it_shows(tmp_path):
    fmt = output_format("16:9", 720, 30)
    first = layers.title_tracks(placed(layer()), fmt, "#FFD400", tmp_path, None)[0].items[0][2]
    again = layers.title_tracks(placed(layer("other")), fmt, "#FFD400", tmp_path, None)[0].items[0][2]
    changed = layers.title_tracks(placed(layer(text="Maria L.")), fmt, "#FFD400", tmp_path, None)[0].items[0][2]
    recoloured = layers.title_tracks(placed(layer()), fmt, "#00FF00", tmp_path, None)[0].items[0][2]
    assert first == again and first != changed and first != recoloured


def test_no_titles_give_no_tracks(tmp_path):
    fmt = output_format("16:9", 720, 30)
    other = {"id": "1", "file": "a.mp4", "start": 0, "end": 1, "kind": "broll"}
    assert layers.title_tracks([layers.Placed(other, 0, 30)], fmt, "#FFD400", tmp_path, None) == []


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")
def test_a_title_is_visible_on_exactly_its_frames(tmp_path):
    clip = tmp_path / "a.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=black:s=320x180:r=30:d=2",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(clip)], check=True)
    fmt = output_format("16:9", 720, 30)
    tracks = layers.title_tracks([layers.Placed(layer(), 7, 11)], fmt, "#FFD400", tmp_path / "cache", None)
    picture = render_picture([Shot(clip, 0, 40)], fmt, "crop", tmp_path / "cache", tracks=tracks, say=lambda _: None)
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(picture), "-vf", "extractplanes=y", "-f", "rawvideo",
                          "-pix_fmt", "gray", "-"], check=True, capture_output=True).stdout
    frames = np.frombuffer(raw, np.uint8).reshape(-1, 720, 1280)
    assert [n for n, frame in enumerate(frames) if frame.max() > 100] == list(range(7, 18))


def test_automatic_layers_are_left_out_when_popups_are_off():
    theirs, automatic = broll("mine"), broll("auto") | {"auto": True}
    assert layers.shown([theirs, automatic], "off") == [theirs]
    assert layers.shown([theirs, automatic], "above") == [theirs, automatic]


def test_camera_changes_are_never_two_at_once_and_those_that_name_no_camera_are_left_out():
    def placed(show, start, frames, kind="angle"):
        return layers.Placed({"kind": kind, "show": show}, start, frames)

    found = layers.camera_changes(
        [placed("./b.mp4", 0, 100), placed("split", 20, 30), placed("gone.mp4", 30, 100), placed("x", 0, 9, "title")],
        {"b.mp4": 1, "split": -1})

    assert found == [(0, 20, 1), (20, 30, -1), (50, 50, 1)]


@pytest.mark.skipif(not Path(lettering.EMOJI).exists(), reason="there is no font with emoji here")
@pytest.mark.parametrize("style", layers.STYLES)
def test_an_emoji_in_a_title_is_drawn_in_colour(tmp_path, style):
    fmt = output_format("9:16", 720, 30)

    def colours(text):
        layer = {"id": "a", "kind": "title", "text": text, "subtitle": None, "style": style}
        track, = layers.title_tracks([layers.Placed(layer, 0, 30)], fmt, "#0000FF", tmp_path, None)
        image = np.asarray(Image.open(track.items[0][2]).convert("RGBA")).astype(int)
        return ((image[:, :, 0] > 200) & (image[:, :, 1] < 170) & (image[:, :, 2] < 90) & (image[:, :, 3] > 200)).sum()

    assert colours("So 🔥 today") > 200 and colours("So hot today") == 0
