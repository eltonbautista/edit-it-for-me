"""popups.py: which graphics go on screen by themselves, when, where, and what the user did with them since."""
import json
import sys
from pathlib import Path

import pytest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import cards  # noqa: E402
import ideas  # noqa: E402
import layers  # noqa: E402
import places  # noqa: E402
import popups  # noqa: E402
import settings  # noqa: E402
from ideas import Idea  # noqa: E402
from layers import Placed  # noqa: E402
from places import Format  # noqa: E402
from test_ideas import said  # noqa: E402

CASES = json.loads((Path(__file__).parent / "layers_cases.json").read_text(encoding="utf-8"))
TALL, WIDE = Format(1080, 1920, 30), Format(1920, 1080, 30)
CLIP = "talk.mp4"
TALK = ("We reached 3,000 daily active users last week. | | | It cost me five hundred dollars and a lot of sleep to get "
        "there. | | | Ask ChatGPT to write you ten hooks. | | | There are three outcomes. You either quit, it gets easier, or "
        "you get better. | | | | | And that is about it for today my friends.")


def idea(start, strength=3.0, until=None, about="", then=()):
    """An idea with a picture at `start`, and more of them at the times in `then`."""
    shows = tuple((at, {"card": {"look": "words", "lines": [f"at {at:g}"]}}) for at in (start, *then))
    return Idea("words", strength, shows, until or shows[-1][0] + 0.5, frozenset(about.split() or [f"{start:g}"]))


def spans(found, look="above", **options):
    return [(round(g.start, 2), round(g.end, 2)) for g in popups.choose(found, look, **options)]


# ---------------------------------------------------------------- which, and for how long

def test_a_graphic_comes_up_a_moment_before_its_word_and_stays_long_enough_to_read():
    (start, end), = spans([idea(5.0, until=5.3)])
    assert start == pytest.approx(4.95) and 1.5 <= end - start <= 2.5


def test_a_graphic_stays_while_its_words_are_said_but_not_for_ever():
    assert spans([idea(5.0, until=7.0)])[0][1] >= 7.0
    start, end = spans([idea(5.0, until=30.0)])[0]
    assert end - start <= 4


def test_nothing_comes_up_before_the_clip_begins():
    assert spans([idea(0.0)])[0][0] == 0


@pytest.mark.parametrize("look", popups.PACES)
def test_of_two_at_once_the_stronger_is_shown(look):
    assert [start for start, _ in spans([idea(5.0, 2.1), idea(5.4, 3.0)], look)] == [5.35]


def test_above_the_head_graphics_keep_apart():
    got = spans([idea(at) for at in (5.0, 6.0, 7.0, 8.0, 9.0, 10.0)])
    assert len(got) == 2 and got[1][0] - got[0][1] >= 1.5


def test_behind_whoever_talks_one_graphic_follows_another():
    got = spans([idea(at) for at in (5.0, 7.0, 9.0)], "behind")
    assert [start for start, _ in got] == [4.95, 6.95, 8.95]
    assert got[0][1] == got[1][0] and got[1][1] == got[2][0]


def test_whoever_talks_is_never_alone_for_just_a_blink():
    for apart in (1.3, 1.8, 2.4, 3.0, 3.6, 4.2, 5.0, 6.0):
        (_, end), (start, _) = spans([idea(5.0, until=5.4), idea(5.0 + apart)], "behind")
        assert start == end or start - end >= 1.0 - 1e-6, apart


def test_a_weak_idea_only_fills_a_long_gap():
    assert spans([idea(5.0), idea(9.0, 1.1), idea(40.0, 1.1)]) == spans([idea(5.0), idea(40.0, 1.1)])


def test_a_list_is_shown_whole_or_not_at_all():
    row = idea(5.0, then=(5.5, 6.5))
    got = popups.choose([row], "above")
    assert [round(g.start, 2) for g in got] == [4.95, 5.45, 6.45]
    assert all(a.end == b.start for a, b in zip(got, got[1:])) and got[-1].end - got[-1].start >= 1.5
    assert popups.choose([row], "above", busy=[(6.6, 7.0)]) == []


def test_pictures_that_follow_too_fast_to_be_seen_are_passed_over():
    got = popups.choose([idea(5.0, then=(5.1, 6.5))], "behind")
    assert [g.what["card"]["lines"] for g in got] == [["at 5.1"], ["at 6.5"]] and round(got[0].start, 2) == 4.95


def test_nothing_is_placed_where_the_user_has_put_something():
    assert spans([idea(5.0), idea(9.0)], busy=[(5.5, 6.0)]) == spans([idea(9.0)])
    (_, end), = spans([idea(5.0, until=8.0)], busy=[(6.8, 9.0)])
    assert end == 6.8


def test_the_same_thing_is_not_shown_twice_in_a_row():
    assert len(spans([idea(5.0, about="factory"), idea(9.0, about="same factory")], "behind")) == 1
    assert len(spans([idea(5.0, about="factory"), idea(60.0, about="factory")], "behind")) == 2
    # one word of several is not the same thing
    assert len(spans([idea(5.0, about="good clothing brand"), idea(9.0, about="big brand factory")], "behind")) == 2


def test_a_graphic_waits_for_the_next_one_rather_than_leave_a_short_gap():
    (_, end), (start, _) = spans([idea(5.0, until=5.4), idea(8.4)], "behind")
    assert end == start and end - 4.95 <= popups.PACES["behind"].longest
    (_, end), (start, _) = spans([idea(5.0, until=5.4), idea(10.0)], "behind")
    assert start - end > 2


@pytest.mark.parametrize("look", popups.PACES)
def test_a_real_talk_gets_graphics_all_along_and_always_the_same_ones(look):
    found = ideas.found(said(TALK))
    got = popups.choose(found, look)
    assert got == popups.choose(list(reversed(found)), look)
    lines = [g.what["card"]["lines"][0] for g in got]
    assert "3,000" in lines and "Write you ten hooks" in lines and "3 outcomes" in lines
    assert all(b.start >= a.end for a, b in zip(got, got[1:]))


# ---------------------------------------------------------------- where

def head(top, bottom, middle=0.5):
    return (middle - 0.15, top, middle + 0.15, bottom)


@pytest.mark.parametrize("fmt, found, spot", [
    (TALL, head(0.42, 0.62), "top"), (TALL, head(0.12, 0.34), "low"), (TALL, None, "top"),
    (TALL, head(0.2, 0.9), "top"),   # a face that fills the frame: over the forehead rather than the mouth
    (WIDE, head(0.1, 0.4, 0.3), "right"), (WIDE, head(0.1, 0.4, 0.7), "left"), (WIDE, None, "right"),
])
def test_a_popup_goes_where_the_head_is_not(fmt, found, spot):
    assert popups.spot_for(found, fmt) == spot


@pytest.mark.parametrize("footage, fmt, fit, box, seen", [
    ((1080, 1920), TALL, "crop", (0.2, 0.3, 0.6, 0.5), (0.2, 0.3, 0.6, 0.5)),
    ((1920, 1080), TALL, "crop", (0.4, 0.3, 0.6, 0.5), (0.184, 0.3, 0.816, 0.5)),      # its sides are cut off
    ((1080, 1920), Format(1080, 1080, 30), "crop", (0, 0.25, 1, 0.5), (0, 0.056, 1, 0.5)),   # and here top and bottom
    ((1920, 1080), TALL, "blur", (0, 0, 1, 1), (0, 0.342, 1, 0.658)),                  # whole, in the middle
])
def test_where_something_in_the_footage_is_in_the_frame(footage, fmt, fit, box, seen):
    assert places.on_frame(fmt, footage, box, fit) == pytest.approx(seen, abs=0.001)


def test_whoever_talks_moves_to_another_side_now_and_then():
    got = popups.choose([idea(at) for at in range(5, 29, 3)], "behind")
    assert popups.spots(got, "behind", False, "") == ["right", "right", "left", "left", "middle", "middle", "right", "right"]
    assert popups.spots(got, "behind", True, "") == ["right", "right", "left", "left"] * 2
    assert set(popups.spots(got, "above", False, "low")) == {"low"}


def test_they_stay_where_they_are_while_a_list_grows():
    got = popups.choose([idea(5.0), idea(8.0, then=(9.0, 10.0, 11.0)), idea(14.0)], "behind")
    assert popups.spots(got, "behind", False, "") == ["right"] * 5 + ["left"]


# ---------------------------------------------------------------- the file

def options(look="above", **changes):
    return {**settings.DEFAULTS, "popups": look, **changes}


def talk(text=TALK, language="en"):
    return {CLIP: {"words": said(text), "language": language}}


@pytest.fixture
def folder(tmp_path):
    (tmp_path / CLIP).write_bytes(b"footage")
    return tmp_path


def update(folder, look="above", clips=None, fmt=TALL, main=True, made=None, spot="top", told=None, **changes):
    """As the render does it: the layers of this version."""
    return popups.update(folder, layers.load(folder), clips or talk(), options(look, **changes), fmt, main,
                         told.append if told is not None else lambda _: None, {} if made is None else made, lambda _: spot)


def in_file(folder):
    return layers.load(folder)


def lines_of(found):
    return [layer["card"]["lines"] for layer in found if layer.get("card")]


def write(folder, found):
    (folder / layers.FILE).write_text(json.dumps({"version": 1, "layers": found}), encoding="utf-8")


def test_graphics_are_written_as_layers_anyone_can_change(folder):
    made = {}
    got = update(folder, made=made)
    assert got == in_file(folder) and len(got) > 4
    for layer in got:
        assert layer["auto"] is True and layer["file"] == CLIP and layer["kind"] == "media"
        assert (layer["placement"], layer["spot"]) == ("popup", "top")
        assert layer["media"] == cards.name_for(layer["id"])
    assert made[layers.FILE] == (folder / layers.FILE).stat().st_mtime_ns   # or --watch would render again


def test_off_places_nothing_and_shows_none_of_those_there_are(folder):
    assert update(folder, "off") == [] and not (folder / layers.FILE).exists()
    placed = update(folder)
    assert update(folder, "off") == [] and in_file(folder) == placed


def test_nothing_is_written_when_nothing_has_changed(folder):
    first = update(folder)
    before = (folder / layers.FILE).stat().st_mtime_ns
    made = {}
    assert update(folder, made=made) == first and made == {}
    assert (folder / layers.FILE).stat().st_mtime_ns == before


def test_what_the_user_took_away_stays_away(folder):
    first = update(folder)
    write(folder, first[1:])
    assert update(folder) == first[1:]
    # also when the graphics are made again, because a word was put right
    again = update(folder, clips=talk(TALK.replace("today", "now")))
    assert lines_of([first[0]])[0] not in lines_of(again) and len(again) >= len(first) - 1


def test_what_the_user_changed_is_theirs(folder):
    first = update(folder)
    mine = {**first[1], "card": {"look": "number", "lines": ["$500", "well spent"]}}
    del mine["auto"]
    write(folder, [first[0], mine, *first[2:]])
    again = update(folder, clips=talk(TALK.replace("today", "now")))
    assert mine in again and sum(layer["start"] < mine["end"] and layer["end"] > mine["start"] for layer in again) == 1


def test_the_layers_of_the_user_are_kept_and_not_covered(folder):
    title = {"id": "t", "file": CLIP, "start": 0, "end": 2, "kind": "title", "text": "Hi", "subtitle": None, "style": "lower-third"}
    mine = {"id": "b", "file": CLIP, "start": 0.2, "end": 4, "kind": "media", "media": "a.png", "from": 0, "placement": "full"}
    (folder / layers.FILE).write_text(json.dumps({"version": 1, "layers": [title, mine], "mine": "too"}))
    got = update(folder)
    assert got[:2] == [title, mine] and all(layer["start"] >= 4 for layer in got[2:])
    assert json.loads((folder / layers.FILE).read_text())["mine"] == "too"


def test_another_look_puts_others_in_their_place(folder):
    update(folder)
    got = update(folder, "behind")
    assert {layer["placement"] for layer in got} == {"behind"} and got == in_file(folder)
    assert {layer["spot"] for layer in got} > {"right", "left"}


def test_a_short_with_the_same_look_shows_those_there_are(folder):
    first = update(folder)
    write(folder, first[1:])
    assert update(folder, main=False) == first[1:]


def test_a_short_that_is_different_has_its_own_and_changes_nothing(folder):
    first = update(folder)
    write(folder, first[1:])
    before = (folder / layers.FILE).read_text()
    wide = update(folder, main=False, fmt=WIDE, aspect="16:9", spot="right")
    assert {layer["spot"] for layer in wide} == {"right"} and lines_of(wide) == lines_of(first[1:])
    assert {layer["placement"] for layer in update(folder, "behind", main=False)} == {"behind"}
    assert (folder / layers.FILE).read_text() == before


def test_a_short_may_be_the_first_to_have_any(folder):
    got = update(folder, main=False)
    assert got and got == in_file(folder)
    assert update(folder, "off") == []


def test_with_the_file_gone_it_begins_again(folder):
    first = update(folder)
    write(folder, first[1:])
    (folder / layers.FILE).unlink()
    assert update(folder) == first


@pytest.mark.parametrize("record", ["", "[]", "{}", '{"version": 1, "clips": []}', '{"version": 1, "clips": {"talk.mp4": 5}}',
                                    '{"version": 1, "clips": {"talk.mp4": {"placed": [1], "gone": {"above": ["x", [1]]}}}}',
                                    '{"version": 9, "clips": {}}', "[" * 100000])
def test_a_record_that_is_none_is_not_believed(folder, record):
    first = update(folder)
    (folder / popups.RECORD).write_text(record)
    assert lines_of(update(folder)) == lines_of(first)


def test_a_record_that_is_a_link_is_not_read_or_written(folder, tmp_path_factory):
    update(folder)
    elsewhere = tmp_path_factory.mktemp("elsewhere") / "file"
    elsewhere.write_text("mine")
    (folder / popups.RECORD).unlink()
    (folder / popups.RECORD).symlink_to(elsewhere)
    with pytest.raises(SystemExit):
        update(folder, "behind")
    assert elsewhere.read_text() == "mine"


def test_there_are_never_more_than_the_file_can_hold(folder):
    mine = [{"id": f"m{n}", "file": "other.mp4", "start": n, "end": n + 1, "kind": "angle", "show": "split"} for n in range(490)]
    write(folder, mine)
    text = " | | | | | | | ".join(f"We reached {n},000 daily users." for n in range(1, 60))
    got = update(folder, clips=talk(text))
    assert len(got) == layers.MAX_LAYERS and in_file(folder) == got


def test_a_short_leaves_the_file_with_no_more_than_it_can_hold(folder):
    """The graphics of a clip that the short has its own for stay in the file too, next to those of a new clip."""
    first = update(folder)
    mine = [{"id": f"m{n}", "file": "other.mp4", "start": n, "end": n + 1, "kind": "angle", "show": "split"}
            for n in range(layers.MAX_LAYERS - len(first) - 2)]
    write(folder, [*mine, *first])
    update(folder, "behind", clips={**talk(), "new.mp4": talk()[CLIP]}, main=False)
    assert len(json.loads((folder / layers.FILE).read_text())["layers"]) <= layers.MAX_LAYERS
    assert in_file(folder)[:len(mine)] == mine


def test_a_short_has_its_own_also_when_the_file_is_full(folder):
    """They are written nowhere, so what is in the file takes no room from them."""
    first = update(folder)
    mine = [{"id": f"m{n}", "file": "other.mp4", "start": n, "end": n + 1, "kind": "angle", "show": "split"}
            for n in range(layers.MAX_LAYERS - len(first))]
    write(folder, [*mine, *first])
    got = update(folder, "behind", main=False)
    assert got[:len(mine)] == mine and len(got) > len(mine)
    assert in_file(folder) == [*mine, *first]


def test_it_says_what_it_did(folder):
    told = []
    got = update(folder, told=told)
    assert len(told) == 1 and str(len(got)) in told[0] and CLIP in told[0]


# ---------------------------------------------------------------- the user's own pictures

def picture(folder, name, size=(40, 30)):
    path = folder / name
    path.parent.mkdir(exist_ok=True)
    Image.new("RGB", size, "red").save(path)


def test_a_picture_in_the_folder_is_shown_when_its_name_is_said(folder):
    picture(folder, "pictures/dashboard.png")
    picture(folder, "sleep.jpg")
    got = update(folder, clips=talk("This is the dashboard we built. | | | | It cost a lot of sleep."))
    assert [layer["media"] for layer in got] == ["pictures/dashboard.png", "sleep.jpg"]
    assert all("card" not in layer for layer in got)


def test_pictures_that_have_another_use_or_can_not_be_used_are_left_alone(folder):
    for name in ("room.png", "graphics/graphic.png", ".hidden.png", "style-sheet.jpg"):
        picture(folder, name)
    (folder / "broken.png").write_bytes(b"not a picture")
    (folder / "linked.png").symlink_to(folder / "room.png")
    assert popups.pictures(folder, options(background="room.png")) == ["broken.png"]
    told = []
    got = update(folder, clips=talk("The room is broken. | | | The style sheet is linked."), told=told, background="room.png")
    assert not any(layer["media"].endswith(("broken.png", "room.png", "linked.png")) for layer in got)
    assert any("broken.png" in message for message in told)


def test_a_new_picture_is_used_at_the_next_render(folder):
    clips = talk("This is the dashboard we built.")
    assert not any("card" not in layer for layer in update(folder, clips=clips))
    picture(folder, "dashboard.png")
    assert [layer["media"] for layer in update(folder, clips=clips)] == ["dashboard.png"]


def test_a_picture_that_is_damaged_later_comes_up_no_more(folder):
    """Nobody asked for it by name, so it is no reason to stop a render."""
    picture(folder, "dashboard.png")
    clips = talk("This is the dashboard we built.")
    assert [layer["media"] for layer in update(folder, clips=clips)] == ["dashboard.png"]
    (folder / "dashboard.png").write_bytes((folder / "dashboard.png").read_bytes()[:40])
    told = []
    assert "dashboard.png" not in [layer["media"] for layer in update(folder, clips=clips, told=told)]
    assert any("dashboard.png" in message for message in told)


def test_a_picture_that_goes_while_they_are_looked_at_stops_nothing(folder, monkeypatch):
    monkeypatch.setattr(popups, "pictures", lambda *_: ["dashboard.png"])
    told = []
    got = update(folder, clips=talk("This is the dashboard we built."), told=told)
    assert "dashboard.png" not in [layer["media"] for layer in got]
    assert any("dashboard.png" in message for message in told)


# ---------------------------------------------------------------- in one version of the edit

def one(ident, what, auto, start, frames, seconds):
    media = what in ("popup", "behind")
    return Placed({"id": ident, "auto": auto, "kind": "media" if media else "title",
                   "placement" if media else "style": what, "start": 0, "end": seconds}, start, frames)


@pytest.mark.parametrize("case", CASES["settled"]["cases"], ids=lambda case: case["name"])
def test_shared_cases_for_what_is_left_of_the_graphics_in_an_edit(case):
    got = popups.settled([one(*each) for each in case["placed"]], 30)
    assert [[p.layer["id"], p.start, p.frames] for p in got] == case["settled"]
