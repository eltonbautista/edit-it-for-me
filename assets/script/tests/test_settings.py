import json
import re
import sys
from pathlib import Path

import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import reel_maker  # noqa: E402
import settings  # noqa: E402


def test_no_file_gives_the_defaults(tmp_path):
    assert settings.load(tmp_path) == settings.DEFAULTS


def test_a_partly_filled_file_is_merged_over_the_defaults(tmp_path):
    (tmp_path / "reel.settings.json").write_text('{"music": "song.mp3", "duck": false}')
    got = settings.load(tmp_path)
    assert got["music"] == "song.mp3" and got["duck"] is False
    assert got["fit"] == "crop" and got["beatSync"] is True


def test_unknown_keys_are_ignored(tmp_path):
    (tmp_path / "reel.settings.json").write_text('{"somethingNew": 1}')
    assert settings.load(tmp_path) == settings.DEFAULTS


def test_a_wrong_type_is_refused_by_name(tmp_path):
    (tmp_path / "reel.settings.json").write_text('{"musicVolume": "loud"}')
    with pytest.raises(SystemExit, match="musicVolume"):
        settings.load(tmp_path)


def test_a_boolean_is_not_a_number(tmp_path):
    (tmp_path / "reel.settings.json").write_text('{"musicStart": true}')
    with pytest.raises(SystemExit, match="musicStart"):
        settings.load(tmp_path)


def test_broken_json_is_refused(tmp_path):
    (tmp_path / "reel.settings.json").write_text("{")
    with pytest.raises(SystemExit, match="not valid JSON"):
        settings.load(tmp_path)


def test_overrides_win_but_none_means_not_given(tmp_path):
    (tmp_path / "reel.settings.json").write_text('{"captions": false}')
    assert settings.load(tmp_path, {"captions": True, "fit": None})["captions"] is True
    assert settings.load(tmp_path, {"captions": None})["captions"] is False


@pytest.mark.parametrize("case", json.loads((Path(__file__).parent / "look_cases.json").read_text(encoding="utf-8")),
                         ids=lambda case: case["name"])
def test_a_creator_look_sets_several_options_at_once(case):
    text = settings.look_text(json.dumps(case["settings"]), case["look"])
    assert settings.parse(text) == {**settings.DEFAULTS, **case["settings"], **case["set"]}
    assert settings.look_text(text, case["look"]) is None   # it is there already


def test_a_look_changes_nothing_else_in_the_file():
    assert json.loads(settings.look_text('{"later": [1], "fit": "blur"}', "above")) == {
        "later": [1], "fit": "blur", **settings.LOOK, "popups": "above", "hook": ""}
    with pytest.raises(SystemExit, match="fit"):   # nor is one that can't be used written over
        settings.look_text('{"fit": 3}', "above")


def test_defaults_match_the_apps_defaults():
    """src/core/types.ts is the other copy of these defaults: they must not drift apart."""
    ts = (SCRIPT_DIR.parents[1] / "src" / "core" / "types.ts").read_text()
    block = ts.split("DEFAULT_SETTINGS")[1].split("}")[0]
    for key, value in settings.DEFAULTS.items():
        match = re.search(rf"\b{key}:\s*([^,\n]+)", block)
        assert match, f"{key} is missing from DEFAULT_SETTINGS in types.ts"
        ts_value = match.group(1).strip().strip("'\"")
        if isinstance(value, list):
            expected = "[]" if not value else str(value)
        elif isinstance(value, (int, float)) and not isinstance(value, bool):
            expected = str(value)
        else:
            expected = {True: "true", False: "false", None: "null"}.get(value, str(value))
        assert ts_value == expected, f"{key}: types.ts has {ts_value}, settings.py has {expected}"


def test_cut_times_and_voiceover_have_quiet_defaults():
    assert settings.DEFAULTS["cutTimes"] == [] and settings.DEFAULTS["voiceover"] is None and settings.DEFAULTS["voiceoverStart"] == 0


@pytest.mark.parametrize("bad", ['{"cutTimes": "0:12"}', '{"cutTimes": [12, "x"]}', '{"cutTimes": [-1]}', '{"voiceoverStart": -2}', '{"voiceover": 3}'])
def test_bad_cut_times_and_voiceover_are_refused(tmp_path, bad):
    (tmp_path / "reel.settings.json").write_text(bad)
    with pytest.raises(SystemExit):
        settings.load(tmp_path)


def test_changing_one_folders_cut_times_never_changes_the_defaults(tmp_path):
    got = settings.load(tmp_path)
    got["cutTimes"].append(5)
    assert settings.load(tmp_path)["cutTimes"] == []


def test_reference_and_match_pacing_defaults_and_validation(tmp_path):
    assert settings.DEFAULTS["reference"] is None and settings.DEFAULTS["matchPacing"] is True
    (tmp_path / "reel.settings.json").write_text('{"reference": "https://example.com/v", "matchPacing": false}')
    got = settings.load(tmp_path)
    assert got["reference"] == "https://example.com/v" and got["matchPacing"] is False
    (tmp_path / "reel.settings.json").write_text('{"reference": 5}')
    with pytest.raises(SystemExit, match="reference"):
        settings.load(tmp_path)


def test_shape_size_first_cut_and_language_defaults():
    got = {key: settings.DEFAULTS[key] for key in ("aspect", "resolution", "fps", "firstCut", "language")}
    assert got == {"aspect": "9:16", "resolution": 1080, "fps": 30, "firstCut": "everything", "language": None}


def test_shape_size_first_cut_and_language_are_read(tmp_path):
    (tmp_path / "reel.settings.json").write_text(
        '{"aspect": "4:5", "resolution": 2160, "fps": 24, "firstCut": "highlights", "language": "fr"}')
    got = settings.load(tmp_path)
    assert (got["aspect"], got["resolution"], got["fps"], got["firstCut"], got["language"]) == ("4:5", 2160, 24, "highlights", "fr")


@pytest.mark.parametrize("bad", ['{"aspect": "3:2"}', '{"resolution": 480}', '{"resolution": "1080"}', '{"fps": 29.97}',
                                 '{"firstCut": "all"}', '{"language": 5}'])
def test_bad_shape_size_first_cut_and_language_are_refused(tmp_path, bad):
    (tmp_path / "reel.settings.json").write_text(bad)
    with pytest.raises(SystemExit, match=bad.split('"')[1]):
        settings.load(tmp_path)


def test_caption_look_defaults_and_is_read(tmp_path):
    keys = ("captionStyle", "captionPosition", "captionColor")
    assert [settings.DEFAULTS[key] for key in keys] == ["outline", "bottom", "#FFD400"]
    (tmp_path / "reel.settings.json").write_text(
        '{"captionStyle": "box", "captionPosition": "top", "captionColor": "#00ff9A"}')
    assert [settings.load(tmp_path)[key] for key in keys] == ["box", "top", "#00ff9A"]


@pytest.mark.parametrize("bad", ['{"captionStyle": "neon"}', '{"captionPosition": "left"}', '{"captionColor": "yellow"}',
                                 '{"captionColor": "#FFD40"}', '{"captionColor": "#FFD400\\n"}', '{"captionColor": 5}'])
def test_a_bad_caption_look_is_refused(tmp_path, bad):
    (tmp_path / "reel.settings.json").write_text(bad)
    with pytest.raises(SystemExit, match=bad.split('"')[1]):
        settings.load(tmp_path)


def test_nothing_of_the_creator_look_is_on_by_default():
    keys = ("captionLength", "hook", "popups", "zoomCuts")
    assert [settings.DEFAULTS[key] for key in keys] == ["full", None, "off", False]


def test_inside_gives_the_path_of_a_file_in_the_folder(tmp_path):
    assert settings.inside(tmp_path, "sub/a b.mp4", "cuts.txt line 1") == tmp_path / "sub" / "a b.mp4"


@pytest.mark.parametrize("name", ["..", "../a.mp4", "/etc/hosts", ".", "sub/../../a.mp4"])
def test_inside_stops_at_anything_outside_the_folder_and_says_where(tmp_path, name):
    with pytest.raises(SystemExit, match="cuts.txt line 4: .*outside the project folder"):
        settings.inside(tmp_path, name, "cuts.txt line 4")


@pytest.mark.parametrize("bad", ['{"maxLength": NaN}', '{"maxLength": 1e999}', '{"maxLength": -5}', '{"maxLength": 0.001}',
                                 '{"musicVolume": NaN}', '{"silenceDb": Infinity}', '{"cutTimes": [1e999]}',
                                 '{"voiceoverStart": 1' + "0" * 400 + "}"])
def test_numbers_no_render_can_use_are_refused(bad):
    with pytest.raises(SystemExit, match="has an invalid value"):
        settings.parse(bad)


def test_no_length_limit_can_still_be_written_as_zero():
    assert settings.parse('{"maxLength": 0}')["maxLength"] == 0


def test_a_file_nested_too_deep_is_not_valid_json():
    with pytest.raises(SystemExit, match="is not valid JSON"):
        settings.parse("[" * 100000)


def test_a_language_code_is_read_in_any_case():
    assert settings.parse('{"language": " EN "}')["language"] == "en"
    assert settings.parse('{"language": ""}')["language"] is None


@pytest.mark.parametrize("bad", ["English", "e", "en-US"])
def test_a_language_written_as_a_word_says_how_to_write_it(bad):
    with pytest.raises(SystemExit, match='"language" has an invalid value: write a short code such as "en"'):
        settings.parse(json.dumps({"language": bad}))


def test_speakers_is_worked_out_unless_said(tmp_path):
    assert settings.DEFAULTS["speakers"] is None
    for value in (None, 1, 3):
        assert settings.parse(json.dumps({"speakers": value}))["speakers"] == value


@pytest.mark.parametrize("bad", ["0", "-2", "2.5", '"2"', "true"])
def test_a_bad_number_of_speakers_is_refused(bad):
    with pytest.raises(SystemExit, match='"speakers" has an invalid value'):
        settings.parse('{"speakers": %s}' % bad)


def test_no_cameras_and_an_automatic_layout_by_default():
    assert settings.DEFAULTS["angles"] == [] and settings.DEFAULTS["angleLayout"] == "auto"


def test_cameras_and_their_layout_are_read():
    text = ('{"angles": [{"file": "a.mp4", "speaker": "Speaker 1"}, {"file": "cams/b.mp4", "speaker": null}, '
            '{"file": "c.mp4"}], "angleLayout": "split"}')
    got = settings.parse(text)
    assert [a["file"] for a in got["angles"]] == ["a.mp4", "cams/b.mp4", "c.mp4"] and got["angleLayout"] == "split"


@pytest.mark.parametrize("angles", [
    {"file": "a.mp4"}, ["a.mp4"], [{}], [{"file": 3}], [{"file": ""}], [{"file": "a\0.mp4"}], [{"file": "\ud800.mp4"}],
    [{"file": "x" * 501}], [{"file": "a.mp4", "speaker": 2}], [{"file": f"{n}.mp4"} for n in range(5)],
    [{"file": "a.mp4"}, {"file": "b.mp4"}, {"file": "b.mp4"}], [{"file": "a.mp4"}, {"file": "./a.mp4"}],
])
def test_bad_cameras_are_refused(angles):
    with pytest.raises(SystemExit, match='"angles" has an invalid value'):
        settings.parse(json.dumps({"angles": angles}))


def test_a_layout_there_is_none_of_is_refused():
    with pytest.raises(SystemExit, match='"angleLayout"'):
        settings.parse('{"angleLayout": "grid"}')


@pytest.mark.parametrize("name", ["n" * 300 + ".png", "sub/" + "é" * 300 + ".mp4", "loop/a.mp4"])
def test_a_name_the_system_refuses_is_said_plainly(tmp_path, name):
    (tmp_path / "loop").symlink_to("loop")
    (tmp_path / "sub").mkdir()
    with pytest.raises(SystemExit, match="^layers.json: .* can't be used as a file name"):
        settings.inside(tmp_path, name, "layers.json")


HERE = Path(__file__).parent


def cases(name):
    return json.loads((HERE / name).read_text(encoding="utf-8"))["cases"]


@pytest.mark.parametrize("case", cases("settings_cases.json"), ids=lambda case: case["settings"])
def test_takes_and_refuses_what_the_app_does(case):
    if not case["ok"]:
        with pytest.raises(SystemExit):
            settings.parse(case["settings"])
        return
    got = settings.parse(case["settings"])
    assert all(type(got[key]) is int for key in ("resolution", "fps"))
    assert got["speakers"] is None or type(got["speakers"]) is int


@pytest.mark.parametrize("case", cases("cut_lines.json"), ids=lambda case: case["name"])
def test_reel_maker_reads_cuts_as_the_app_writes_them(tmp_path, monkeypatch, case):
    wanted = case.get("reel", case["cuts"])
    for name, _, _ in wanted or []:
        (tmp_path / name).touch()
    (tmp_path / "cuts.txt").write_bytes(case["text"].encode("utf-8"))
    monkeypatch.setattr(reel_maker, "probe", lambda path: reel_maker.ClipInfo(10000, True, False))
    if wanted is None:
        with pytest.raises(SystemExit):
            reel_maker.load_segments(tmp_path, tmp_path / "cuts.txt", tmp_path / "reel.mp4")
        return
    got = reel_maker.load_segments(tmp_path, tmp_path / "cuts.txt", tmp_path / "reel.mp4")
    assert [[s.src.relative_to(tmp_path).as_posix(), s.start, s.end] for s in got] == wanted
