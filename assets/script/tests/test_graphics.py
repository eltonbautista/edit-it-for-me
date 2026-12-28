"""graphics.py: what is on screen for each sentence, and changing it by the words said."""
import io
import json
import shutil
import sys
from pathlib import Path

import pytest
from PIL import Image

import graphics
import layers
import popups
import settings
from test_script import clips, files, folder, transcript  # noqa: F401  (clips and folder are fixtures)

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")

WORDS = {"look": "words", "lines": ["Big", "news"]}


@pytest.fixture(autouse=True)
def room(monkeypatch):
    """Nobody is in the test footage, so where popups have room is told instead."""
    monkeypatch.setattr(popups, "room", lambda path, info, fit, fmt: "low")


def layer(ident, start, end, file="a.mp4", auto=True, **rest):
    return {"id": ident, "file": file, "start": start, "end": end, "kind": "media", "media": f"graphics/card-{ident}.png",
            "from": 0, "placement": "popup", "spot": "low", "card": WORDS, **({"auto": True} if auto else {}), **rest}


def put(folder: Path, *found, look="above", **options) -> None:
    (folder / layers.FILE).write_text(json.dumps({"version": 1, "later": 1, "layers": list(found)}))
    (folder / settings.SETTINGS_FILE).write_text(json.dumps({"popups": look, **options}))


def there(folder: Path):
    return json.loads((folder / layers.FILE).read_text())["layers"]


def run(folder: Path, *args: str) -> None:
    graphics.main([str(folder), *args])


def add(folder: Path, *wanted, args=()) -> list:
    """What is new in the file."""
    before = {each["id"] for each in there(folder)} if (folder / layers.FILE).exists() else set()
    (folder.parent / "wanted.json").write_text(json.dumps(list(wanted)))
    run(folder, "--add", str(folder.parent / "wanted.json"), *args)
    return [each for each in there(folder) if each["id"] not in before]


def refused(folder: Path, *args: str) -> str:
    before = files(folder)
    with pytest.raises(SystemExit) as stopped:
        run(folder, *args)
    assert files(folder) == before
    return str(stopped.value)


def not_added(folder: Path, *wanted) -> str:
    (folder.parent / "wanted.json").write_text(json.dumps(list(wanted)))
    return refused(folder, "--add", str(folder.parent / "wanted.json"))


# ---------------------------------------------------------------- the list

def test_it_lists_what_is_on_each_sentence(folder, capsys):
    title = {"id": "name", "file": "./a.mp4", "start": 0.5, "end": 3.2, "kind": "title", "text": "Ann\x1b Lee", "subtitle": "Founder",
             "style": "lower-third"}
    put(folder, title, layer("x", 2.35, 4.35, card={"look": "list", "lines": ["Tools", "Figma", "", ""]}),
        layer("y", 0.55, 2.0, "b c.mp4", auto=False, media="pictures/chart.png", card=None, placement="full", spot=None),
        layer("gone", 5.2, 5.8), layer("z", 6.0, 7.0))
    run(folder)
    assert capsys.readouterr().out == """\
[1] 0:00.5 Ann: Hello there.
      "Hello": lower-third title: Ann Lee / Founder (2.7 s, name)
[2] 0:02.0 Ann: How are you?
      "are": list "Tools": Figma / ... / ... (2.0 s, popup, x, came up by itself)
[3] 0:03.5 Bo: I am fine
[4] 0:05.0 (no speech, 1.0 s of a.mp4)
      words: Big / news (1.0 s, popup, z, came up by itself)
[5] 0:06.2 and so
      "so": pictures/chart.png (1.4 s, full, y)
[6] 0:08.5 anyway
The edit ends at 0:10.0.
"""


def test_the_opening_title_is_listed_and_what_makes_way_for_it(folder, capsys):
    put(folder, layer("x", 0.55, 2.0), layer("mine", 0.55, 2.0, auto=False, placement="corner", spot=None), layer("late", 2.35, 5.5),
        hook="")
    run(folder)
    lines = capsys.readouterr().out.splitlines()
    assert lines[1] == '      hook title: How are you? (4.0 s, the opening title, from the settings)'
    assert "not shown: a title is in its place" in next(line for line in lines if " x," in line)
    assert "not shown" not in next(line for line in lines if " mine)" in line)
    late = lines.index(next(line for line in lines if " late," in line))
    assert lines[late].startswith('      "am": ') and "(1.0 s," in lines[late]   # what is left of it once the title goes
    put(folder, hook="Watch \x07this")
    run(folder)
    assert "hook title: Watch this (4.0 s" in capsys.readouterr().out


def test_those_that_came_by_themselves_are_not_on_screen_while_that_is_off(folder, capsys):
    put(folder, layer("x", 2.35, 4.35), layer("mine", 0.5, 1.5, auto=False), look="off")
    run(folder)
    out = capsys.readouterr().out
    assert "mine)" in out and "x, came" not in out and "1 that came up by itself is not shown" in out


# ---------------------------------------------------------------- adding

def test_a_graphic_comes_up_on_its_words_where_the_others_do(folder, capsys):
    put(folder)
    new, = add(folder, {"sentence": 2, "at": "Are YOU", "card": WORDS})
    assert new == {"id": new["id"], "file": "a.mp4", "start": 2.35, "end": 4.35, "kind": "media", "media": new["media"], "from": 0,
                   "placement": "popup", "spot": "low", "card": WORDS}
    assert new["media"].startswith("graphics/card-") and layers.load(folder) == [new]
    assert json.loads((folder / layers.FILE).read_text())["later"] == 1   # what a later version keeps in the file
    out = capsys.readouterr().out
    assert "Added 1 graphic" in out and '"are": words: Big / news (2.0 s, popup' in out and "reel.py" in out


def test_without_words_it_comes_up_as_the_sentence_begins(folder):
    put(folder, look="behind")
    said, silent = add(folder, {"sentence": 5, "card": WORDS}, {"sentence": 4, "card": WORDS, "seconds": 0.7})
    if said["file"] == "a.mp4":
        said, silent = silent, said
    assert (said["file"], said["start"], said["placement"], said["spot"]) == ("b c.mp4", 0.15, "behind", "right")
    assert (silent["file"], silent["start"], silent["end"], silent["spot"]) == ("a.mp4", 6, 6.7, "right")


def test_a_picture_or_a_video_of_the_users(folder):
    (folder / "pictures").mkdir()
    Image.new("RGB", (40, 30), "red").save(folder / "pictures" / "chart.png")
    picture, video = add(folder, {"sentence": 1, "media": "pictures/chart.png", "placement": "corner"},
                         {"sentence": 6, "media": "a.mp4", "from": 2, "placement": "full", "seconds": 1})
    assert (picture["media"], picture["placement"]) == ("pictures/chart.png", "corner") and "card" not in picture
    assert (video["media"], video["from"], video["start"], video["end"]) == ("a.mp4", 2, 2.45, 3.45)


def test_a_list_grows_as_its_things_are_said(folder):
    card = {"look": "list", "lines": ["We are", "Fine", "Well"]}
    one, two = add(folder, {"sentence": 3, "at": ["I", "fine"], "card": card, "seconds": 0.65})
    assert [one["card"]["lines"], two["card"]["lines"]] == [["We are", "Fine", ""], ["We are", "Fine", "Well"]]
    assert (one["start"], one["end"], two["start"], two["end"]) == (3.45, 4.25, 4.25, 4.9)
    # words for the title too; and two things said too fast to be seen one after the other come up together
    title, both = add(folder, {"sentence": 2, "at": ["how", "are", "you"], "card": card, "placement": "corner"})
    assert title["card"]["lines"] == ["We are", "", ""] and both["card"]["lines"] == card["lines"] and both["start"] == 2.35


def test_how_long_it_stays_is_counted_in_the_edit_and_ends_where_that_leaves_the_clip(folder):
    long, last = add(folder, {"sentence": 3, "at": "am", "card": WORDS, "seconds": 1.8},
                     {"sentence": 5, "at": "so", "card": WORDS, "seconds": 30})
    assert (long["start"], long["end"]) == (3.85, 6.65)   # 1.15 s to the cut at 5, and the rest from 6 on
    assert (last["start"], last["end"]) == (0.55, 4)


def test_one_ends_when_the_next_begins(folder):
    one, two = add(folder, {"sentence": 3, "at": "fine", "card": WORDS}, {"sentence": 2, "at": "how", "card": WORDS, "seconds": 20})
    assert (one["start"], one["end"], two["start"]) == (1.95, 4.25, 4.25)


def test_what_came_by_itself_makes_way(folder, capsys):
    grows = [layer(f"list{n}", start, end, card={"look": "list", "lines": ["Tools", *"ab"[:n], *[""] * (2 - n)]})
             for n, (start, end) in enumerate([(2.6, 3.4), (3.4, 4.9)], 1)]
    put(folder, layer("before", 0.5, 2.5), *grows, layer("after", 4.9, 5.0), layer("elsewhere", 2.0, 4.0, "b c.mp4"))
    new, = add(folder, {"sentence": 2, "at": "how", "card": WORDS, "seconds": 1})
    left = {each["id"]: (each["start"], each["end"]) for each in there(folder)}
    # one that was up already ends there, and a list goes with all that it grew by
    assert left == {"before": (0.5, 1.95), "after": (4.9, 5.0), "elsewhere": (2.0, 4.0), new["id"]: (1.95, 2.95)}
    assert "2 that had come up by themselves made way" in capsys.readouterr().out


def test_one_that_has_been_there_long_enough_ends_when_another_comes_up(folder):
    put(folder, layer("next", 3.5, 4.9), layer("mine", 1.0, 2.0, "b c.mp4", auto=False))
    one, two = add(folder, {"sentence": 2, "at": "how", "card": WORDS}, {"sentence": 5, "card": WORDS, "seconds": 0.8})
    assert (one["start"], one["end"], two["end"]) == (1.95, 3.5, 0.95) and "next" in {each["id"] for each in there(folder)}
    run(folder, "--remove", one["id"])
    told, = add(folder, {"sentence": 2, "at": "how", "card": WORDS, "seconds": 2})   # it was said how long: the other makes way
    assert told["end"] == 3.95 and "next" not in {each["id"] for each in there(folder)}


def test_what_someone_put_there_is_never_touched(folder):
    put(folder, layer("mine", 2.0, 3.0, auto=False))
    assert "mine" in not_added(folder, {"sentence": 2, "at": "are", "card": WORDS})
    beside, = add(folder, {"sentence": 2, "at": "are", "card": WORDS, "placement": "behind", "seconds": 1})
    assert [each["id"] for each in there(folder)] == ["mine", beside["id"]]
    assert beside["id"] in not_added(folder, {"sentence": 2, "at": "you", "card": WORDS, "placement": "full"})   # it would hide that one


def test_whoever_talks_is_not_shown_alone_for_a_blink_between_two(folder):
    put(folder, layer("before", 0.5, 1.6, placement="behind", spot="left"), layer("after", 4.7, 5.0, placement="behind", spot="left"),
        look="behind")
    new, = add(folder, {"sentence": 2, "at": "how", "card": WORDS})
    assert (new["start"], new["end"]) == (1.95, 4.7) and there(folder)[0]["end"] == 1.95


def test_the_same_graphic_can_be_added_twice(folder):
    wanted = {"sentence": 1, "card": WORDS, "seconds": 0.7}
    add(folder, wanted, {**wanted, "placement": "corner"}, {**wanted, "sentence": 3})
    assert len({each["id"] for each in there(folder)}) == len({each["media"] for each in there(folder)}) == 3


@pytest.mark.parametrize("change, why", [
    ({"sentense": 1}, "sentense"), ({"sentence": 9}, "there are 6"), ({"sentence": "2"}, "sentence"), ({"sentence": True}, "sentence"),
    ({"at": "hallo"}, 'not said in sentence 2: How are you?'), ({"at": ""}, '"at"'), ({"at": 3}, '"at"'),
    ({"at": ["how", "are"]}, '"at"'), ({"card": None}, '"card" or "media"'), ({"media": "a.mp4"}, '"card" or "media"'),
    ({"card": {"look": "big", "lines": ["x"]}}, "must be one of number"), ({"card": {"look": "words", "lines": []}}, "lines"),
    ({"card": {"look": "list", "lines": ["Tools", "a", "b"]}, "at": ["how"]}, "2 things"),
    ({"card": {"look": "list", "lines": ["Tools", "a", "b"]}, "at": ["you", "how"]}, "not said in sentence 2 after"),
    ({"seconds": 0}, "seconds"), ({"seconds": "3"}, "seconds"), ({"seconds": 999}, "seconds"), ({"placement": "top"}, "placement"),
    ({"spot": "middle"}, "spot"), ({"card": None, "media": "none.png"}, "not there"), ({"card": None, "media": "../a.png"}, "media"),
    ({"card": None, "media": "notes.png"}, "not a picture"), ({"card": None, "media": "cuts.txt"}, "media"),
    ({"card": None, "media": "a.mp4", "from": -1}, "from"),
])
def test_a_graphic_that_makes_no_sense_is_refused_and_nothing_written(folder, change, why):
    (folder / "notes.png").write_text("not a picture")
    wanted = {"sentence": 2, "card": WORDS, **change}
    message = not_added(folder, {"sentence": 1, "card": WORDS}, {key: value for key, value in wanted.items() if value is not None})
    assert why in message and "graphic 2" in message


@pytest.mark.parametrize("nothing", [{"card": None}, {"media": None}, {"card": None, "media": None}])
def test_a_graphic_of_null_is_none(folder, nothing):
    assert 'needs a "card" or "media"' in not_added(folder, {"sentence": 1, **nothing})


@pytest.mark.parametrize("text, why", [("{", "not JSON"), ("3", "a list"), ("[3]", "graphic 1"), ("[]", "nothing"), ("[" * 9999, "not JSON")])
def test_what_is_not_a_list_of_graphics_is_refused(folder, monkeypatch, text, why):
    monkeypatch.setattr(sys, "stdin", io.StringIO(text))
    assert why in refused(folder, "--add", "-")


def test_two_too_close_to_be_seen_are_refused(folder):
    assert "graphic 1" in not_added(folder, {"sentence": 2, "at": "are", "card": WORDS}, {"sentence": 2, "at": "how", "card": WORDS, "seconds": 9},
                                    {"sentence": 2, "at": "you", "card": WORDS})
    assert "0.5 s" in not_added(folder, {"sentence": 4, "card": WORDS}, {"sentence": 3, "at": "fine", "card": WORDS, "seconds": 0.5})


def test_there_are_never_more_than_the_file_can_hold(folder):
    put(folder, *({"id": f"m{n}", "file": "x.mp4", "start": n, "end": n + 1, "kind": "angle", "show": "split"} for n in range(500)))
    assert "500" in not_added(folder, {"sentence": 1, "card": WORDS})


def test_a_file_changed_meanwhile_is_left_alone(folder, monkeypatch):
    put(folder)
    changed = json.dumps({"version": 1, "layers": [layer("mine", 7, 8, auto=False)]})

    def saved_in_the_app(*_):
        (folder / layers.FILE).write_text(changed)
        return "low"

    monkeypatch.setattr(popups, "room", saved_in_the_app)
    with pytest.raises(SystemExit, match="has changed"):
        add(folder, {"sentence": 1, "card": WORDS})
    assert (folder / layers.FILE).read_text() == changed


def test_a_short_goes_by_its_own_sentences_and_look(folder, capsys):
    put(folder)
    (folder / "shorts").mkdir()
    (folder / "shorts" / "clip.txt").write_text("b c.mp4 0 end\n")
    (folder / "shorts" / "clip.settings.json").write_text('{"popups": "behind"}')
    new, = add(folder, {"sentence": 2, "card": WORDS}, args=("--short", "clip"))
    assert (new["file"], new["start"], new["placement"]) == ("b c.mp4", 2.45, "behind")
    assert "[2] 0:02.5 anyway" in capsys.readouterr().out


# ---------------------------------------------------------------- taking away

def test_some_are_taken_away_by_their_names(folder, capsys):
    put(folder, layer("x", 0.5, 1.5), layer("mine", 2.0, 3.0, auto=False), layer("y", 3.5, 4.5))
    run(folder, "--remove", "x, mine")
    assert [each["id"] for each in there(folder)] == ["y"]
    assert "Took away 2" in capsys.readouterr().out


def test_all_that_came_by_themselves_go_at_once(folder):
    put(folder, layer("x", 0.5, 1.5), layer("mine", 2.0, 3.0, auto=False), layer("y", 3.5, 4.5, "other.mp4"))
    run(folder, "--remove", "auto")
    assert [each["id"] for each in there(folder)] == ["mine"]


def test_one_is_taken_away_for_another(folder):
    put(folder, layer("mine", 2.0, 3.0, auto=False))
    new, = add(folder, {"sentence": 2, "at": "are", "card": WORDS}, args=("--remove", "mine"))
    assert there(folder) == [new]


def test_a_name_that_is_not_there_is_refused(folder):
    put(folder, layer("x", 0.5, 1.5))
    assert "nope" in refused(folder, "--remove", "x,nope")


def test_those_taken_away_are_not_put_back(folder):
    """As when the user takes one out in the app: popups.py knows by what it had placed."""
    transcript(folder, "b c.mp4", [(0.2, 0.5, "We", None), (0.5, 0.9, "reached", None), (1.0, 1.5, "3,000", None),
                                   (1.5, 1.9, "daily", None), (1.9, 2.3, "users.", None)])
    put(folder)
    heard = json.loads((folder / "transcripts" / "b c.mp4.json").read_text())

    def plan():
        return popups.update(folder, layers.load(folder), {"b c.mp4": heard}, settings.load(folder), graphics.output_format("9:16", 720, 30),
                             True, lambda _: None, {}, lambda clip: "top")
    assert len(plan()) == 1
    run(folder, "--remove", "auto")
    heard["words"].append({"start": 3.0, "end": 3.4, "text": "Bye.", "speaker": None})   # so it is planned again
    assert plan() == []
