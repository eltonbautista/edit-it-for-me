import json
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import cards  # noqa: E402
import layers  # noqa: E402
import media  # noqa: E402
from render import output_format  # noqa: E402

CASES = json.loads((Path(__file__).parent / "layers_cases.json").read_text(encoding="utf-8"))
YELLOW = "#FFD400"
SHAPES = ("9:16", "1:1", "16:9")
SAID = {
    "number": ["$10,000", "in the first month"], "words": ["Consistency", "beats talent"],
    "list": ["3 things you need", "A clear hook", "Short captions", ""], "versus": ["Expensive camera", "Good light"],
    "steps": ["Record", "Edit", "Post"], "quote": ["Just start.", "Someone"], "chat": ["Write me ten hooks", ""],
    "search": ["best free video editor"], "emoji": ["🔥", "So hot"],
}
AWFUL = [["x" * 100] * 8, ["word " * 20] * 8, ["\u0000\u202e\u200d\ufe0f", "a"], ["", "", "", "", "", "", "", "z"],
         ["夜空" * 50, "مرحبا بالعالم"], ["🔥" * 100, "🔥" * 100], ["1"], ["\u0301" * 100, "\ud800"]]


@lru_cache(maxsize=None)
def ground(fmt, unit, night):
    return np.asarray(cards._dots((fmt.width, fmt.height), unit, night).convert("RGB")).astype(int)


def of(look, lines):
    return {"look": look, "lines": lines}


def ink(card, placement, spot, fmt):
    """The box round everything on a full-frame card that is not its plain ground."""
    drawn = np.asarray(cards.picture(card, placement, spot, fmt, YELLOW).convert("RGB")).astype(int)
    unit = min(cards._space(placement, spot, fmt)[2] / 100, cards._space(placement, spot, fmt)[3] / 72)
    ys, xs = np.nonzero(np.abs(drawn - ground(fmt, unit, card["look"] in cards.AT_NIGHT)).max(axis=2) > 40)   # not a shadow
    return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1


def test_there_is_a_drawing_for_every_look():
    assert set(cards.DRAWN) == set(cards.LOOKS) == set(SAID)


@pytest.mark.parametrize("aspect", SHAPES)
@pytest.mark.parametrize("look", cards.LOOKS)
def test_the_words_are_in_the_part_of_the_frame_that_whoever_talks_leaves_free(look, aspect):
    fmt = output_format(aspect, 360, 30)
    for lines in [SAID[look], *AWFUL]:
        for placement, spot in (("behind", "left"), ("full", "")):
            left, top, right, bottom = ink(of(look, lines), placement, spot, fmt)
            x, y, width, height = cards._space(placement, spot, fmt)
            slack = 0.03 * width
            assert x - slack <= left and right <= x + width + slack, (lines, placement, spot)
            assert y - slack <= top and bottom <= y + height + slack, (lines, placement, spot)


@pytest.mark.parametrize("aspect", SHAPES)
@pytest.mark.parametrize("look", cards.LOOKS)
def test_a_popup_is_no_larger_than_its_spot_and_shown_at_its_own_size(look, aspect):
    fmt = output_format(aspect, 360, 30)
    for lines in [SAID[look], *AWFUL]:
        for spot in ("top", "right"):
            image = cards.picture(of(look, lines), "popup", spot, fmt, YELLOW)
            _, _, width, height = cards._space("popup", spot, fmt)
            assert image.width == width and image.height <= height + 1


THINGS = ["Learn", "Contribute", "Photography", "Lively atmosphere", "Storytelling", "Customers", "Discover the stories"]


@pytest.mark.parametrize("spot", ["top", "low"])
@pytest.mark.parametrize("card", [
    *(of("list", ["It's a great way to", *THINGS[:count]]) for count in (3, 4, 5, 6)), of("list", ["", *THINGS]),
    *(of(look, lines) for look, lines in SAID.items()),
], ids=lambda card: f"{card['look']}-{len(card['lines'])}")
def test_what_is_on_a_popup_can_be_read_on_a_phone(card, spot, monkeypatch):
    fmt = output_format("9:16", 1080, 30)
    sizes = {}
    write = cards.Sheet.write

    def noted(sheet, block, *args, **options):
        if any(ch.isalpha() for line in block.lines for ch in line):
            sizes[" ".join(block.lines)] = block.size
        write(sheet, block, *args, **options)

    monkeypatch.setattr(cards.Sheet, "write", noted)
    cards.picture(card, "popup", spot, fmt, YELLOW)
    assert min(sizes.values(), default=99) >= 34, sizes


def test_two_steps_are_one_above_the_other_when_that_leaves_more_room_for_a_long_word():
    fmt = output_format("9:16", 360, 30)
    short, long = (cards.picture(of("steps", ["Quant", word]), "popup", "top", fmt, YELLOW) for word in ("Boss", "Entrepreneurship"))
    row = np.asarray(short.convert("RGB")).astype(int)[short.height // 2]
    assert (row[: short.width // 2] > 250).all(axis=1).any() and (abs(row - (255, 212, 0)).max(axis=1) < 3).any()   # beside
    column = np.asarray(long.convert("RGB")).astype(int)[:, round(long.width * 0.15)]
    assert (column > 250).all(axis=1).any() and (abs(column - (255, 212, 0)).max(axis=1) < 3).any()                 # above


@pytest.mark.parametrize("look", cards.LOOKS)
def test_nothing_that_can_be_drawn_is_an_empty_card(look):
    card = of(look, ["\u0000", "\u0007\u0007"])
    assert cards.problem(card) is None
    fmt = output_format("9:16", 360, 30)
    assert cards.picture(card, "behind", "right", fmt, YELLOW).size == (fmt.width, fmt.height)
    cards.picture(card, "popup", "top", fmt, YELLOW)


def test_a_whole_frame_can_not_be_seen_through_and_a_bare_emoji_is_a_sticker():
    fmt = output_format("9:16", 360, 30)
    whole = cards.picture(of("chat", SAID["chat"]), "behind", "left", fmt, YELLOW)
    assert whole.size == (fmt.width, fmt.height) and whole.getchannel("A").getextrema() == (255, 255)
    sticker = cards.picture(of("emoji", ["🔥"]), "popup", "top", fmt, YELLOW)
    assert sticker.getpixel((2, 2))[3] == 0
    assert cards.picture(of("emoji", ["🔥", "Hot"]), "popup", "top", fmt, YELLOW).getpixel((2, 2))[3] == 255


def test_a_highlight_colour_that_can_not_be_read_is_not_used_for_words():
    sheet = cards.Sheet(100, 100, 1, "#101010", True)
    assert sheet.bright == cards.WHITE
    assert cards.Sheet(100, 100, 1, "#F6F4E0", False).bright == cards.INK
    assert cards.Sheet(100, 100, 1, YELLOW, True).bright == YELLOW
    assert cards._on(YELLOW) == cards.INK and cards._on("#202080") == cards.WHITE


@pytest.mark.parametrize("case", CASES["inks"]["cases"], ids=lambda case: case["accent"])
def test_shared_cases_for_what_words_are_written_in(case):
    assert cards._on(case["accent"]) == case["on"]
    assert cards.Sheet(100, 100, 1, case["accent"], True).bright == case["bright"]


# ---------------------------------------------------------------- the files

FMT = output_format("9:16", 360, 30)


def layer(ident="a", placement="popup", lines=("3", "tools"), **more):
    return {"id": ident, "file": "a.mp4", "start": 0, "end": 1, "kind": "media", "media": cards.name_for(ident), "from": 0,
            "placement": placement, "card": of("number", list(lines)), **more}


def draw(folder, found, fmt=FMT, accent=YELLOW, main=True):
    return cards.drawn(found, folder, folder / ".reel-cache", fmt, accent, main)


def test_a_card_is_drawn_once_where_its_layer_says(tmp_path):
    plain = {"id": "t", "kind": "title"}
    found = draw(tmp_path, [layer(), plain])
    path = tmp_path / found[0]["media"]
    assert found[0]["media"] == cards.name_for("a") and path.parent.name == "graphics" and found[1] is plain
    media.picture(path)      # what the render opens it with
    before = path.stat().st_mtime_ns
    draw(tmp_path, [layer()])
    assert path.stat().st_mtime_ns == before
    for other in ([layer(lines=("4", "tools"))], [layer(lines=("4", "tools"), placement="behind")]):
        draw(tmp_path, other)
        assert path.stat().st_mtime_ns != before
        before = path.stat().st_mtime_ns
    draw(tmp_path, [layer(lines=("4", "tools"), placement="behind", spot="left")])   # in a tall frame it looks the same
    assert path.stat().st_mtime_ns == before
    draw(tmp_path, [layer(lines=("4", "tools"), placement="behind")], accent="#00FF00")
    assert path.stat().st_mtime_ns != before
    assert len(list(path.parent.iterdir())) == 1


def test_a_picture_that_is_not_a_drawing_is_never_written_over(tmp_path):
    (tmp_path / "graphics").mkdir()
    Image.new("RGB", (30, 30), "red").save(tmp_path / "graphics" / "mine.png")
    Image.new("RGB", (30, 30), "red").save(tmp_path / "photo.png")
    (tmp_path / "graphics" / "notes.png").write_text("not a picture")
    before = {p: p.read_bytes() for p in tmp_path.rglob("*.*")}
    for name in ("graphics/mine.png", "photo.png", "graphics/notes.png", "graphics/../photo.png", "other/new.png", "graphics/a.jpg"):
        found = draw(tmp_path, [layer(media=name)])
        assert found[0]["media"].startswith(".reel-cache/card-")
    assert {p: p.read_bytes() for p in before} == before
    assert not (tmp_path / "other").exists() and not (tmp_path / "graphics" / "a.jpg").exists()


def test_nothing_is_written_through_a_link(tmp_path):
    outside, folder = tmp_path / "outside", tmp_path / "project"
    outside.mkdir(), folder.mkdir()
    (folder / "graphics").symlink_to(outside)
    with pytest.raises(SystemExit, match="graphics in the project folder is a link"):
        draw(folder, [layer()])
    assert not list(outside.iterdir())


def test_a_short_has_drawings_of_its_own(tmp_path):
    draw(tmp_path, [layer(placement="behind")])
    main = tmp_path / cards.name_for("a")
    before = main.read_bytes()
    found = draw(tmp_path, [layer(placement="behind")], output_format("16:9", 360, 30), main=False)
    assert found[0]["media"].startswith(".reel-cache/card-") and main.read_bytes() == before
    assert Image.open(tmp_path / found[0]["media"]).size == (640, 360)


def test_drawings_no_layer_shows_any_more_are_taken_away(tmp_path):
    kept, gone = layer(), layer(media=cards.name_for("b"), id="b")
    draw(tmp_path, [kept, gone])
    mine = [tmp_path / "graphics" / name for name in ("card-mine.png", "photo.png")]
    for path in mine:
        Image.new("RGB", (8, 8)).save(path)
    cards.sweep(tmp_path, [{**kept, "media": f"./{kept['media']}"}])
    assert set((tmp_path / "graphics").iterdir()) == {tmp_path / kept["media"], *mine}
    cards.sweep(tmp_path / "none", [])   # nor is a folder made for it


def test_a_layer_with_a_card_needs_no_file_before_the_render(tmp_path):
    (tmp_path / layers.FILE).write_text(json.dumps({"version": 1, "layers": [layer()]}))
    layers.check_media(tmp_path, layers.load(tmp_path))
