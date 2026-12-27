import json
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageCms

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import layers  # noqa: E402
import media  # noqa: E402
import render  # noqa: E402
from render import Backdrop, Format, Insert, Panel, Shot, Track, corner_box, popup_box, render_picture  # noqa: E402
from test_background import made_up  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")

FMT = Format(320, 180, 30)


def ff(*args):
    subprocess.run(["ffmpeg", "-y", "-v", "error", *args], check=True, capture_output=True)


def numbered(path: Path, frames: int, extra=()) -> Path:
    """A flat grey video whose brightness says which frame it is: 40 + 4 * (frame % 50)."""
    ff("-f", "lavfi", "-i", f"color=black:s=320x180:r=30:d={frames / 30},format=yuv420p,geq=lum=40+4*mod(N\\,50):cb=128:cr=128",
       "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-g", "45", *extra, str(path))
    return path


def number(frame: np.ndarray) -> int:
    return round((float(np.median(frame)) - 40) / 4)


def flat(path: Path, colour: str, size="320x180", seconds=3, extra=()) -> Path:
    ff("-f", "lavfi", "-i", f"color={colour}:s={size}:r=30:d={seconds}", "-c:v", "libx264", "-pix_fmt", "yuv420p",
       *extra, str(path))
    return path


@pytest.fixture(scope="module")
def black(tmp_path_factory) -> Path:
    return flat(tmp_path_factory.mktemp("black") / "main.mp4", "black")


def drawn(folder: Path, shots, inserts, fmt=FMT, fit="crop", tracks=()) -> np.ndarray:
    """The reel's brightness, frame by frame."""
    picture = render_picture(shots, fmt, fit, folder / "cache", inserts=inserts, tracks=tracks, say=lambda _: None)
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(picture), "-vf", "extractplanes=y", "-f", "rawvideo",
                          "-pix_fmt", "gray", "-"], check=True, capture_output=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, fmt.height, fmt.width)


def rgb(folder: Path, shots, inserts, fmt=FMT, fit="crop") -> np.ndarray:
    picture = render_picture(shots, fmt, fit, folder / "cache", inserts=inserts, say=lambda _: None)
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(picture), "-vf",
                          "scale=in_color_matrix=bt709:flags=accurate_rnd+full_chroma_int", "-f", "rawvideo",
                          "-pix_fmt", "rgb24", "-"], check=True, capture_output=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, fmt.height, fmt.width, 3)


def lit(frame: np.ndarray):
    """The left, top, width and height of what is not black."""
    ys, xs = np.nonzero(frame > 50)
    return int(xs.min()), int(ys.min()), int(xs.max() - xs.min()) + 1, int(ys.max() - ys.min()) + 1


def test_it_shows_on_exactly_its_frames_and_plays_on_across_a_join(tmp_path, black):
    broll = numbered(tmp_path / "b.mp4", 120)
    frames = drawn(tmp_path, [Shot(black, 0, 20), Shot(black, 45, 30)], [Insert(10, 30, broll, 63, "full")])
    assert len(frames) == 50
    assert [n for n, frame in enumerate(frames) if frame.mean() > 30] == list(range(10, 40))
    assert [number(frames[n]) for n in range(10, 40)] == [(63 + n - 10) % 50 for n in range(10, 40)]


@pytest.mark.parametrize("name", ["b.mts", "b.mkv", "b b's #2.mov"])
def test_other_containers_and_names_start_on_the_right_frame(tmp_path, black, name):
    broll = numbered(tmp_path / name, 150, extra=("-bf", "2"))
    frames = drawn(tmp_path, [Shot(black, 0, 10), Shot(black, 20, 10)], [Insert(0, 20, broll, 100, "full")])
    assert [number(frame) for frame in frames] == [(100 + n) % 50 for n in range(20)]


def test_a_variable_frame_rate_video_shows_the_frame_that_is_due(tmp_path, black):
    """Frames that last two seconds, as screen recordings have: a shot starting inside one must show it."""
    for n, grey in enumerate((60, 120, 180)):
        Image.new("L", (320, 180), grey).save(tmp_path / f"{n}.png")
    (tmp_path / "l.txt").write_text("".join(f"file {n}.png\nduration 2\n" for n in range(3)))
    ff("-f", "concat", "-i", str(tmp_path / "l.txt"), "-fps_mode", "vfr", "-c:v", "libx264", "-g", "100",
       "-pix_fmt", "yuv420p", str(tmp_path / "vfr.mp4"))
    split = [Shot(black, 0, 30), Shot(black, 40, 30), Shot(black, 0, 60)]
    frames = drawn(tmp_path, split, [Insert(0, 120, tmp_path / "vfr.mp4", 30, "full")])
    levels = [int(np.median(frame)) for frame in frames]
    # the B-roll is at frame 30 + n: the first picture until 2 s, the second until 4 s, the third after
    assert [len(set(part)) for part in (levels[:30], levels[30:90], levels[90:])] == [1, 1, 1]
    assert levels[0] < levels[30] < levels[90]   # the third shot starts inside the second picture


@pytest.mark.parametrize("offset", [0, 5, 9, 400, 10**12])
def test_a_video_that_is_too_short_holds_its_last_frame(tmp_path, black, offset):
    broll = numbered(tmp_path / "b.mp4", 10)
    frames = drawn(tmp_path, [Shot(black, 0, 30), Shot(black, 40, 20)], [Insert(0, 50, broll, offset, "full")])
    assert [number(frame) for frame in frames] == [min(offset + n, 9) for n in range(50)]


def test_a_corner_picture_sits_at_the_bottom_right(tmp_path, black):
    broll = flat(tmp_path / "w.mp4", "white", size="640x480")
    fmt = Format(640, 360, 30)
    frames = drawn(tmp_path, [Shot(black, 0, 5)], [Insert(1, 3, broll, 0, "corner")], fmt)
    x, y, width, height = corner_box(fmt, 640, 480)
    assert (width, height) == (144, 108) and x + width in (613, 614, 615) and y + height in (333, 334)
    assert lit(frames[2]) == (x, y, width, height)
    assert frames[0].max() < 50 and frames[4].max() < 50


def test_a_corner_picture_goes_over_a_full_one_and_text_over_both(tmp_path, black):
    dim, white = flat(tmp_path / "d.mp4", "0x404040"), flat(tmp_path / "w.mp4", "white")
    Image.new("RGBA", (40, 40), (0, 0, 0, 255)).save(tmp_path / "text.png")
    x, y, width, height = corner_box(FMT, 320, 180)
    track = Track(x, y, ((0, 5, tmp_path / "text.png"),))
    frames = drawn(tmp_path, [Shot(black, 0, 5)], [Insert(0, 5, white, 0, "corner"), Insert(0, 5, dim, 0, "full")],
                   tracks=[track])
    assert 60 < frames[0][20, 20] < 80                        # the full one
    assert frames[0][y + height - 2, x + width - 2] > 200     # the corner one over it
    assert frames[0][y + 2, x + 2] < 30                       # the text over that


TALL = Format(360, 640, 30)


@pytest.mark.parametrize("spot", ["top", "low", "left", "right"])
@pytest.mark.parametrize("name", ["w.png", "w.mp4"])
def test_a_popup_sits_in_its_spot_with_round_corners(tmp_path, black, name, spot):
    Image.new("RGB", (320, 180), "white").save(tmp_path / "w.png")
    flat(tmp_path / "w.mp4", "white", seconds=1)
    frames = drawn(tmp_path, [Shot(black, 0, 8)], [Insert(1, 6, tmp_path / name, 0, "popup", (), spot)], TALL)
    x, y, width, height = popup_box(TALL, 320, 180, spot)
    assert len(frames) == 8 and frames[0].max() < 50 and frames[7].max() < 50
    for frame in frames[1:7]:
        assert lit(frame) == (x, y, width, height)
        for row, column in ((y, x), (y, x + width - 1), (y + height - 1, x), (y + height - 1, x + width - 1)):
            assert frame[row, column] < 50
        assert frame[y + 12, x + 12] > 200 and frame[y + height // 2, x + 1] > 200


def test_a_popup_picture_has_a_shadow_as_wide_as_what_it_shows(tmp_path):
    flat(tmp_path / "white.mp4", "white", seconds=1)
    logo = Image.new("RGBA", (300, 200), (0, 0, 0, 0))
    logo.paste((200, 200, 200, 255), (0, 0, 150, 200))
    logo.save(tmp_path / "logo.png")
    frame = drawn(tmp_path, [Shot(tmp_path / "white.mp4", 0, 2)],
                  [Insert(0, 2, tmp_path / "logo.png", 0, "popup", (), "top")], TALL)[0]
    x, y, width, height = popup_box(TALL, 300, 200, "top")
    middle, under = y + height // 2, y + height + 3
    assert frame[under, x + width // 4] < 225             # below the part that is there
    assert frame[under, x + 3 * width // 4] > 230         # not below the part that can be seen through
    assert frame[middle, x + 3 * width // 4] > 230
    assert frame[y + height + 60, x + width // 4] > 230   # and only just below it


def test_each_kind_goes_over_the_ones_below_it(tmp_path, black):
    levels = {"behind": 50, "full": 90, "popup": 140, "corner": 220}
    for name, grey in levels.items():
        Image.new("RGB", (100, 100), (grey, grey, grey)).save(tmp_path / f"{name}.png")
    kinds = ("corner", "popup", "full", "behind")
    each = {kind: Insert(0, 2, tmp_path / f"{kind}.png", 0, kind, (), {"popup": "right", "behind": "large"}.get(kind, ""))
            for kind in kinds}
    x, y, width, height = corner_box(FMT, 100, 100)
    left, top, across, down = popup_box(FMT, 100, 100, "right")
    assert left < x < left + across and top < y < top + down   # they meet
    frame = drawn(tmp_path, [Shot(black, 0, 2)], [each[kind] for kind in kinds])[0].astype(int)
    seen = [frame[y + 6, x + width // 2], frame[top + down // 2, left + across // 2], frame[90, 20]]
    assert np.abs(np.array(seen) - [16 + 219 * levels[kind] / 255 for kind in ("corner", "popup", "full")]).max() < 6


def test_a_popup_in_another_spot_is_another_shot(tmp_path, black):
    Image.new("RGB", (64, 64), "white").save(tmp_path / "a.png")
    found = set()
    for spot in ("top", "low"):
        drawn(tmp_path, [Shot(black, 0, 2)], [Insert(0, 2, tmp_path / "a.png", 0, "popup", (), spot)], TALL)
        found |= {p.name for p in (tmp_path / "cache").glob("shot-*")}
    assert len(found) == 2


@pytest.mark.parametrize("fit, whole", [("crop", False), ("blur", True)])
def test_a_full_one_is_fitted_the_way_the_main_picture_is(tmp_path, black, fit, whole):
    picture = Image.new("RGB", (90, 160), (255, 255, 255))
    picture.paste((0, 0, 0), (0, 0, 90, 40))
    picture.save(tmp_path / "t.png")
    ff("-loop", "1", "-i", str(tmp_path / "t.png"), "-t", "1", "-r", "30", "-c:v", "libx264", "-pix_fmt", "yuv420p",
       str(tmp_path / "t.mp4"))
    for name in ("t.png", "t.mp4"):
        frame = drawn(tmp_path, [Shot(black, 0, 2)], [Insert(0, 2, tmp_path / name, 0, "full")], fit=fit)[0]
        assert frame[90, 160] > 200
        assert (frame[10, 160] < 40) == whole   # its black top is there only when all of it is shown
        assert frame[90, 10] > 60               # and beside it is the blurred copy, not the video under it


def test_see_through_parts_show_the_video(tmp_path, black):
    for name in ("logo.png", "logo.webp"):
        picture = Image.new("RGBA", (101, 77), (255, 255, 255, 0))
        picture.paste((255, 255, 255, 255), (0, 0, 50, 77))
        picture.save(tmp_path / name, lossless=True) if name.endswith("webp") else picture.save(tmp_path / name)
        frame = drawn(tmp_path, [Shot(black, 0, 2)], [Insert(0, 2, tmp_path / name, 0, "corner")])[1]
        x, y, width, height = corner_box(FMT, 101, 77)
        assert frame[y + height // 2, x + width // 4] > 200
        assert frame[y + height // 2, x + 3 * width // 4] < 30


@pytest.mark.parametrize("save", [
    lambda image, path: image.convert("P").save(path.with_suffix(".png")),
    lambda image, path: image.convert("L").save(path.with_suffix(".jpg")),
    lambda image, path: image.convert("CMYK").save(path.with_suffix(".jpeg")),
    lambda image, path: Image.fromarray(np.asarray(image.convert("L"), np.uint16) * 257).save(path.with_suffix(".png")),
], ids=["palette", "grey", "cmyk", "16 bit"])
def test_every_kind_of_picture_comes_out(tmp_path, black, save):
    save(Image.new("RGB", (101, 77), (128, 128, 128)), tmp_path / "p")
    src = next(tmp_path.glob("p.*"))
    frame = drawn(tmp_path, [Shot(black, 0, 2)], [Insert(0, 2, src, 0, "full")])[0]
    assert 105 < frame[90, 160] < 145


def test_a_photo_is_shown_the_way_up_it_was_taken(tmp_path, black):
    sideways = Image.new("RGB", (200, 100), (255, 255, 255))
    exif = Image.Exif()
    exif[0x0112] = 6   # turn a quarter clockwise to show
    sideways.save(tmp_path / "p.jpg", exif=exif)
    assert media.picture(tmp_path / "p.jpg").size == (100, 200)
    frame = drawn(tmp_path, [Shot(black, 0, 2)], [Insert(0, 2, tmp_path / "p.jpg", 0, "corner")])[0]
    assert lit(frame) == corner_box(FMT, 100, 200)


def test_a_phone_video_is_shown_the_way_up_it_was_taken(tmp_path, black):
    flat(tmp_path / "raw.mp4", "white", size="320x180")
    ff("-display_rotation", "90", "-i", str(tmp_path / "raw.mp4"), "-c", "copy", str(tmp_path / "phone.mp4"))
    frame = drawn(tmp_path, [Shot(black, 0, 2)], [Insert(0, 2, tmp_path / "phone.mp4", 0, "corner")])[0]
    assert lit(frame) == corner_box(FMT, 180, 320)


def test_pixels_that_are_not_square_keep_the_shape(tmp_path, black):
    flat(tmp_path / "wide.mp4", "white", size="90x90", extra=("-aspect", "16:9"))
    frame = drawn(tmp_path, [Shot(black, 0, 2)], [Insert(0, 2, tmp_path / "wide.mp4", 0, "corner")])[0]
    assert lit(frame) == corner_box(FMT, 160, 90)


@pytest.mark.parametrize("args", [
    ("-vf", "scale=out_color_matrix=bt601", "-pix_fmt", "yuv420p", "-colorspace", "smpte170m"),
    ("-vf", "format=rgb24", "-c:v", "png"),
    ("-vf", "scale=out_color_matrix=bt709:out_range=pc,format=yuv420p", "-color_range", "pc", "-colorspace", "bt709"),
], ids=["bt601", "rgb", "full range"])
def test_colours_come_out_right_whatever_the_video_uses(tmp_path, black, args):
    codec = () if "-c:v" in args else ("-c:v", "libx264")
    ff("-f", "lavfi", "-i", "color=0xc83c28:s=320x180:r=30:d=1", *args, *codec, str(tmp_path / "c.mov"))
    pixel = rgb(tmp_path, [Shot(black, 0, 2)], [Insert(0, 2, tmp_path / "c.mov", 0, "full")])[0][90, 160]
    assert np.abs(pixel.astype(int) - (200, 60, 40)).max() <= 6


def test_an_insert_is_encoded_again_only_when_it_or_its_file_changes(tmp_path, black):
    shots = [Shot(black, 0, 10), Shot(black, 20, 10), Shot(black, 40, 10)]
    cache = tmp_path / "cache"
    names = lambda: {p.name for p in cache.glob("shot-*")}
    drawn(tmp_path, shots, [])
    plain = names()
    Image.new("RGB", (64, 64), "white").save(tmp_path / "a.png")
    drawn(tmp_path, shots, [Insert(12, 5, tmp_path / "a.png", 0, "corner")])
    first = names()
    assert len(plain - first) == 1 and len(first - plain) == 1
    Image.new("RGB", (64, 64), "grey").save(tmp_path / "a.png")
    drawn(tmp_path, shots, [Insert(12, 5, tmp_path / "a.png", 0, "corner")])
    assert len(first - names()) == 1
    drawn(tmp_path, shots, [])
    assert names() == plain
    assert not list(cache.glob("*.png"))


def folder_with(tmp_path: Path, name: str, **layer) -> Path:
    found = {"id": "1", "file": "main.mp4", "start": 0, "end": 1, "kind": "media", "media": name, "from": 0,
             "placement": "full", **layer}
    (tmp_path / "layers.json").write_text(json.dumps({"version": 1, "layers": [found]}), encoding="utf-8")
    return tmp_path


def checked(folder: Path):
    layers.check_media(folder, layers.load(folder))


def test_a_missing_file_stops_and_is_named(tmp_path):
    with pytest.raises(SystemExit, match=r"layers\.json, layer 1: sub/gone\.mp4 is not there"):
        checked(folder_with(tmp_path, "sub/gone.mp4"))


@pytest.mark.parametrize("name, holds", [
    ("p.mp4", "#EXTM3U\n#EXTINF:1,\n/etc/hosts\n"),
    ("p.mov", "ffconcat version 1.0\nfile /etc/hosts\n"),
    ("p.png", "#EXTM3U\n#EXTINF:1,\n/etc/hosts\n"),
    ("p.jpg", '<svg xmlns="http://www.w3.org/2000/svg"/>'),
    ("p.webp", "not a picture"),
])
def test_a_file_that_is_not_what_its_name_says_is_refused(tmp_path, name, holds):
    (tmp_path / name).write_text(holds)
    with pytest.raises(SystemExit, match=name.replace(".", r"\.")):
        checked(folder_with(tmp_path, name))


def test_a_sound_file_has_no_picture_to_show(tmp_path):
    ff("-f", "lavfi", "-i", "sine=duration=1", "-c:a", "aac", str(tmp_path / "s.mp4"))
    with pytest.raises(SystemExit, match="s.mp4"):
        checked(folder_with(tmp_path, "s.mp4"))


def test_a_cut_off_picture_is_refused(tmp_path):
    Image.effect_noise((200, 200), 64).save(tmp_path / "p.png")
    (tmp_path / "p.png").write_bytes((tmp_path / "p.png").read_bytes()[:2000])
    with pytest.raises(SystemExit, match=r"p\.png"):
        checked(folder_with(tmp_path, "p.png"))


@pytest.mark.parametrize("size", [(8000, 7000), (30000, 30000)])
def test_a_picture_too_large_to_decode_safely_is_refused(tmp_path, size):
    Image.new("1", size).save(tmp_path / "huge.png")
    with pytest.raises(SystemExit, match=r"huge\.png is too large"):
        checked(folder_with(tmp_path, "huge.png"))


@pytest.mark.parametrize("name", ["out.mp4", "sub/out.mp4"])
def test_a_link_that_leads_out_of_the_folder_is_refused(tmp_path, black, name):
    folder = tmp_path / "project"
    (folder / "sub").mkdir(parents=True)
    (folder / name).symlink_to(black)
    with pytest.raises(SystemExit, match="outside the project folder"):
        checked(folder_with(folder, name))


def test_good_files_pass(tmp_path, black):
    shutil.copy(black, tmp_path / "b.MP4")
    checked(folder_with(tmp_path, "b.MP4"))
    Image.new("RGB", (8000, 6000), "white").save(tmp_path / "p.JPG")   # 48 megapixels, as a phone takes
    checked(folder_with(tmp_path, "p.JPG"))


def test_broll_lands_on_its_moment(tmp_path):
    found = [{"id": "1", "file": "a.mp4", "start": 1, "end": 3, "kind": "media", "media": "sub/b.mp4", "from": 2.5,
              "placement": "full"}]
    placed = layers.place(found, [Shot(Path("a.mp4"), 0, 45), Shot(Path("a.mp4"), 60, 60)], 30)
    assert layers.inserts(placed, FMT, tmp_path, None) == [Insert(30, 45, tmp_path / "sub/b.mp4", 75, "full")]


def test_two_full_ones_in_one_shot_with_the_blurred_fit(tmp_path, black):
    one, two = numbered(tmp_path / "a.mp4", 30), flat(tmp_path / "w.mp4", "white", size="90x160")
    frames = drawn(tmp_path, [Shot(black, 0, 20)], [Insert(0, 10, one, 0, "full"), Insert(10, 10, two, 0, "full")],
                   fit="blur")
    assert number(frames[5]) == 5 and frames[15][90, 160] > 200


@pytest.mark.parametrize("profile", ["sRGB", "not a profile"])
def test_a_colour_profile_leaves_see_through_parts_alone(tmp_path, profile):
    picture = Image.new("RGBA", (40, 40), (200, 60, 40, 0))
    picture.paste((200, 60, 40, 255), (0, 0, 20, 40))
    icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes() if profile == "sRGB" else b"x" * 200
    picture.save(tmp_path / "p.png", icc_profile=icc)
    found = media.picture(tmp_path / "p.png")
    assert found.getpixel((30, 20))[3] == 0
    assert found.getpixel((10, 20))[3] == 255 and np.abs(np.subtract(found.getpixel((10, 20))[:3], (200, 60, 40))).max() <= 2


def test_an_hdr_video_is_brought_down_to_the_reels_colours(tmp_path, black):
    ff("-f", "lavfi", "-i", "color=white:s=320x180:r=30:d=1", "-vf",
       "format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc", "-c:v", "libx264",
       "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc", str(tmp_path / "hdr.mp4"))
    assert "lut3d" in str(render._source(tmp_path / "hdr.mp4", tmp_path).colours)
    frame = drawn(tmp_path, [Shot(black, 0, 2)], [Insert(0, 2, tmp_path / "hdr.mp4", 0, "full")])[1]
    assert frame[90, 160] > 100


# ---------------------------------------------------------------- many at once

def inserts_at_once(monkeypatch) -> list:
    """How many B-roll spans each encode is given from here on."""
    found = []
    run = render._Encoders.run

    def counted(self, cmd):
        found.append(cmd[cmd.index("-filter_complex") + 1].count("eof_action=pass"))   # one for each B-roll
        return run(self, cmd)
    monkeypatch.setattr(render._Encoders, "run", counted)
    return found


@pytest.mark.parametrize("rate, name, look", [("30", "a.mp4", None), ("60", "a.mp4", "blur"), ("30000/1001", "a.mov", "#20C040")])
def test_many_spans_over_one_shot_are_a_few_to_an_encode_and_the_picture_is_the_same(tmp_path, monkeypatch, rate,
                                                                                    name, look):
    # a square that moves every frame, so that a picture, a crop or a matte a frame out of step shows
    src = tmp_path / name
    ff("-f", "lavfi", "-i", f"color=0x283C50:s=320x240:r={rate}:d=5", "-f", "lavfi", "-i", f"color=0xE6C828:s=60x60:r={rate}:d=5",
       "-filter_complex", "[0][1]overlay=x='mod(t*180,260)':y=90", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-qp", "0",
       str(src))
    other = tmp_path / "b.mp4"
    shutil.copy(src if name == "a.mp4" else numbered(tmp_path / "n.mp4", 150), other)
    (tmp_path / "broll").mkdir()
    video = numbered(tmp_path / "broll" / "v.mp4", 90)
    Image.new("RGB", (64, 48), (250, 250, 250)).save(tmp_path / "broll" / "card.png")
    Image.new("RGBA", (40, 20), (200, 30, 30, 255)).save(tmp_path / "text.png")
    masks = []
    for n in range(120):
        mask = np.zeros((240, 320), np.uint8)
        mask[60:200, (n * 6) % 240:(n * 6) % 240 + 80] = 255
        masks.append(mask)
    asked = []
    behind = None
    if look:
        made = made_up(tmp_path, masks, look)
        behind = Backdrop(look, (look,), lambda *part: asked.append(part) or made.matte(*part))
    fmt = Format(240, 240, 30)
    split = (Panel(src, 7, (0.0, 0.0, 1.0, 1.0)), Panel(other, 12, (0.66, 0.66, 0.3, 0.3)))
    shots = [Shot(src, 7, 90, split), Shot(src, 110, 6)]
    crops = {(shots[0], 0): "240:240:x='40*(1+sin(t*5))':y=0"}
    inserts = [Insert(3 + 11 * n, 5, video, 3 + 11 * n, "full") for n in range(8)]
    inserts += [Insert(6 + 25 * n, 14, tmp_path / "broll" / "card.png", 0, "corner") for n in range(3)]
    inserts.append(Insert(75, 21, video, 4, "corner"))
    tracks = [Track(10, 10, ((0, 40, tmp_path / "text.png"), (50, 46, tmp_path / "text.png")))]

    def made_with(folder):
        out = render_picture(shots, fmt, "crop", tmp_path / folder, crops, lambda _: None, tracks, inserts, behind=behind)
        raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(out), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                             check=True, capture_output=True).stdout
        return np.frombuffer(raw, np.uint8).reshape(-1, 240, 240, 3).astype(int)

    at_once = inserts_at_once(monkeypatch)
    got = made_with("split")

    assert max(at_once) <= 2 and len(got) == 96
    parts = set(asked)
    monkeypatch.setattr(render, "BROLL_AT_ONCE", 100)
    whole = made_with("whole")
    assert max(at_once) == 12                                  # the check does see them
    # the encoder differs a little where one stretch ends and the next begins; a frame out of step differs a lot
    assert max((np.abs(a - b).max(axis=2) > 60).sum() for a, b in zip(got, whole)) < 40
    assert parts == set(asked)                                 # each matte is of a whole shot: smoothing runs through
