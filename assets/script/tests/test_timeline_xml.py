import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import unquote

import pytest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import exports  # noqa: E402
import timeline_xml  # noqa: E402
from layers import Placed  # noqa: E402
from render import Format, Insert, Panel, Shot  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")

FMT = Format(360, 640, 30)


def ff(*args):
    subprocess.run(["ffmpeg", "-y", "-v", "error", *map(str, args)], check=True, capture_output=True)


def clip(path: Path, rate: str = "30", seconds: float = 4, channels: int = 2, extra=()) -> Path:
    sound = ["-f", "lavfi", "-i", f"sine=duration={seconds}"] if channels else []
    ff("-f", "lavfi", "-i", f"testsrc2=size=320x180:rate={rate}:duration={seconds}", *sound,
       "-c:v", "libx264", "-preset", "ultrafast", *(["-c:a", "aac", "-ac", str(channels)] if channels else []), *extra, path)
    return path


@pytest.fixture(scope="module")
def media(tmp_path_factory) -> Path:
    folder = tmp_path_factory.mktemp("media")
    clip(folder / "a.mp4")
    clip(folder / "b.mp4", rate="30000/1001", channels=1)
    clip(folder / "silent.mp4", rate="24000/1001", channels=0)
    clip(folder / "Tom & Zoë 50%.mp4", rate="25")
    clip(folder / "tc.mov", extra=["-timecode", "01:00:00:00"])
    clip(folder / "drop.mov", rate="30000/1001", extra=["-timecode", "00:01:00;02"])
    Image.new("RGB", (64, 48), "red").save(folder / "still.png")
    return folder


def written(tmp_path: Path, shots, titles=(), inserts=()) -> ET.Element:
    out = tmp_path / "reel.xml"
    timeline_xml.write(shots, FMT, titles, out, inserts)
    text = out.read_text(encoding="utf-8")
    assert text.startswith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n')
    root = ET.fromstring(text.encode("utf-8"))
    assert root.tag == "xmeml" and root.get("version") == "5"
    return root


def tracks(root: ET.Element, kind: str):
    return [track.findall("clipitem") for track in root.find(f"sequence/media/{kind}").findall("track")]


def times(item: ET.Element):
    return tuple(int(item.findtext(key)) for key in ("start", "end", "in", "out"))


def files(root: ET.Element):
    """Each file by id, from the one place it is described in full."""
    return {f.get("id"): f for f in root.iter("file") if len(f)}


def file_of(root: ET.Element, item: ET.Element) -> ET.Element:
    return files(root)[item.find("file").get("id")]


def path_of(root: ET.Element, item: ET.Element) -> str:
    url = file_of(root, item).findtext("pathurl")
    assert url.startswith("file://localhost/")
    return unquote(url[len("file://localhost"):])


def rate(element: ET.Element):
    return int(element.findtext("rate/timebase")), element.findtext("rate/ntsc")


def test_shots_follow_each_other_with_no_gap_and_play_the_frames_that_were_rendered(media, tmp_path):
    a, b = media / "a.mp4", media / "b.mp4"
    root = written(tmp_path, [Shot(a, 15, 20), Shot(b, 0, 7), Shot(a, 60, 33)])
    sequence = root.find("sequence")
    assert sequence.findtext("duration") == "60" and rate(sequence) == (30, "FALSE")
    assert sequence.findtext("media/video/format/samplecharacteristics/width") == "360"
    assert sequence.findtext("media/video/format/samplecharacteristics/height") == "640"
    (video,) = tracks(root, "video")
    assert [times(item) for item in video] == [(0, 20, 15, 35), (20, 27, 0, 7), (27, 60, 60, 93)]
    assert [path_of(root, item) for item in video] == [str(a), str(b), str(a)]
    assert [rate(item) for item in video] == [(30, "FALSE")] * 3
    assert len(files(root)) == 2   # described once, then referred to


def test_names_are_escaped_in_the_url_and_the_text(media, tmp_path):
    named = media / "Tom & Zoë 50%.mp4"
    root = written(tmp_path, [Shot(named, 0, 10)])
    item = tracks(root, "video")[0][0]
    assert item.findtext("name") == named.name
    assert path_of(root, item) == str(named)
    url = file_of(root, item).findtext("pathurl")
    assert "Tom%20%26%20Zo%C3%AB%2050%25.mp4" in url


def test_control_characters_in_a_name_do_not_break_the_xml(media, tmp_path):
    odd = media / "bad\x01\x0bname.mp4"
    shutil.copy(media / "a.mp4", odd)
    root = written(tmp_path, [Shot(odd, 0, 10)])
    item = tracks(root, "video")[0][0]
    assert item.findtext("name") == "badname.mp4" and path_of(root, item) == str(odd)


@pytest.mark.parametrize("name, expected, frames", [
    ("a.mp4", (30, "FALSE"), 120),
    ("b.mp4", (30, "TRUE"), 120),
    ("silent.mp4", (24, "TRUE"), 96),
    ("Tom & Zoë 50%.mp4", (25, "FALSE"), 100),
])
def test_a_file_has_its_own_rate_and_its_length_in_its_own_frames(media, tmp_path, name, expected, frames):
    root = written(tmp_path, [Shot(media / name, 30, 30)])
    item = tracks(root, "video")[0][0]
    described = file_of(root, item)
    assert rate(described) == expected
    assert int(described.findtext("duration")) == pytest.approx(frames, abs=1)
    assert rate(item) == (30, "FALSE") and times(item) == (0, 30, 30, 60)   # counted in the reel's frames
    assert int(item.findtext("duration")) == pytest.approx(120, abs=1)


def test_a_shot_held_past_the_end_of_its_file_stays_inside_the_length_given(media, tmp_path):
    root = written(tmp_path, [Shot(media / "a.mp4", 110, 30)])
    item = tracks(root, "video")[0][0]
    assert times(item) == (0, 30, 110, 140)
    assert int(item.findtext("duration")) >= 140 and int(file_of(root, item).findtext("duration")) >= 140


@pytest.mark.parametrize("name, expected, string, frame, display", [
    ("a.mp4", (30, "FALSE"), "00:00:00:00", "0", "NDF"),
    ("tc.mov", (30, "FALSE"), "01:00:00:00", "108000", "NDF"),
    ("drop.mov", (30, "TRUE"), "00:01:00;02", "1800", "DF"),
])
def test_a_file_keeps_its_own_timecode_and_in_counts_from_its_first_frame(media, tmp_path, name, expected, string,
                                                                          frame, display):
    root = written(tmp_path, [Shot(media / name, 30, 10)])
    item = tracks(root, "video")[0][0]
    timecode = file_of(root, item).find("timecode")
    assert rate(timecode) == expected
    assert [timecode.findtext(key) for key in ("string", "frame", "displayformat")] == [string, frame, display]
    assert times(item) == (0, 10, 30, 40)


def test_a_rotated_clip_is_given_the_size_it_is_shown_at(media, tmp_path):
    turned = tmp_path / "turned.mp4"
    ff("-display_rotation", "90", "-i", media / "a.mp4", "-c", "copy", turned)
    root = written(tmp_path, [Shot(turned, 0, 10)])
    size = file_of(root, tracks(root, "video")[0][0]).find("media/video/samplecharacteristics")
    assert (size.findtext("width"), size.findtext("height")) == ("180", "320")


def test_sound_is_linked_to_its_picture_in_stereo_or_mono_and_left_out_when_there_is_none(media, tmp_path):
    root = written(tmp_path, [Shot(media / "silent.mp4", 0, 10), Shot(media / "a.mp4", 15, 20),
                              Shot(media / "b.mp4", 30, 5)])
    (video,) = tracks(root, "video")
    left, right = tracks(root, "audio")
    assert [times(item) for item in left] == [(10, 30, 15, 35), (30, 35, 30, 35)]
    assert [times(item) for item in right] == [(10, 30, 15, 35)]   # the mono clip has one channel
    assert [item.findtext("sourcetrack/trackindex") for item in (left[0], right[0])] == ["1", "2"]
    assert [track.findtext("outputchannelindex") for track in root.find("sequence/media/audio").findall("track")] \
        == ["1", "2"]
    assert file_of(root, left[0]).findtext("media/audio/channelcount") == "2"
    assert video[0].findall("link") == []

    group = [video[1], left[0], right[0]]
    for item in group:
        links = [(link.findtext("linkclipref"), link.findtext("mediatype"), link.findtext("trackindex"),
                  link.findtext("clipindex")) for link in item.findall("link")]
        assert links == [(video[1].get("id"), "video", "1", "2"), (left[0].get("id"), "audio", "1", "1"),
                         (right[0].get("id"), "audio", "2", "1")]
    assert [link.findtext("clipindex") for link in left[1].findall("link")] == ["3", "2"]
    assert len({item.get("id") for track in tracks(root, "video") + tracks(root, "audio") for item in track}) == 6


def test_another_camera_is_its_own_clip_over_the_sound_of_the_main_one(media, tmp_path):
    main, other = media / "a.mp4", media / "b.mp4"
    shots = [Shot(main, 0, 10, (Panel(other, 40, (0, 0, 1, 1)),)),
             Shot(main, 10, 10, (Panel(main, 10, (0, 0, 1, 0.5)), Panel(other, 50, (0, 0.5, 1, 0.5))))]
    root = written(tmp_path, shots)
    first, second = tracks(root, "video")
    assert [(path_of(root, i), times(i)) for i in first] == [(str(other), (0, 10, 40, 50)), (str(main), (10, 20, 10, 20))]
    assert [(path_of(root, i), times(i), i.findtext("enabled")) for i in second] == [(str(other), (10, 20, 50, 60), "FALSE")]
    left = tracks(root, "audio")[0]
    assert [(path_of(root, i), times(i)) for i in left] == [(str(main), (0, 10, 0, 10)), (str(main), (10, 20, 10, 20))]
    assert first[0].findtext("link/linkclipref") == first[0].get("id")


def test_b_roll_is_on_tracks_above_with_no_sound_and_corner_pictures_start_switched_off(media, tmp_path):
    inserts = [Insert(5, 10, media / "b.mp4", 6, "full"), Insert(8, 20, media / "still.png", 0, "corner")]
    root = written(tmp_path, [Shot(media / "a.mp4", 0, 60)], inserts=inserts)
    _, full, corner = tracks(root, "video")
    assert [(times(i), i.findtext("enabled")) for i in full] == [((5, 15, 6, 16), "TRUE")]
    assert [(times(i), i.findtext("enabled")) for i in corner] == [((8, 28, 0, 20), "FALSE")]
    assert full[0].findall("link") == [] and len(tracks(root, "audio")[0]) == 1
    size = file_of(root, corner[0]).find("media/video/samplecharacteristics")
    assert (size.findtext("width"), size.findtext("height")) == ("64", "48")


def test_popups_and_pictures_behind_a_speaker_have_their_own_tracks_and_start_switched_off(media, tmp_path):
    still = media / "still.png"
    inserts = [Insert(0, 5, still, 0, "behind", (), "right"), Insert(5, 5, media / "b.mp4", 0, "full"),
               Insert(10, 5, still, 0, "popup", (), "top"), Insert(15, 5, still, 0, "corner")]
    root = written(tmp_path, [Shot(media / "a.mp4", 0, 60)], inserts=inserts)
    found = [[(times(i)[:2], i.findtext("enabled")) for i in track] for track in tracks(root, "video")[1:]]
    assert found == [[((0, 5), "FALSE")], [((5, 10), "TRUE")], [((10, 15), "FALSE")], [((15, 20), "FALSE")]]


def test_b_roll_shorter_than_its_place_ends_where_its_file_does(media, tmp_path):
    inserts = [Insert(0, 60, media / "a.mp4", 100, "full"), Insert(60, 30, media / "b.mp4", 200, "full")]
    root = written(tmp_path, [Shot(media / "silent.mp4", 0, 90)], inserts=inserts)
    _, broll = tracks(root, "video")
    assert [times(item) for item in broll] == [(0, 20, 100, 120)]   # the second would start past its end


def test_titles_are_markers_on_the_timeline(media, tmp_path):
    title = {"kind": "title", "text": "Ann <Lee>\x02", "subtitle": "Skipper"}
    headline = {"kind": "title", "text": "The\nriver", "subtitle": None}   # as layers.json may have it
    root = written(tmp_path, [Shot(media / "a.mp4", 0, 60)], titles=[Placed(title, 12, 30), Placed(headline, 0, 9)])
    assert [[marker.findtext(key) or "" for key in ("name", "comment", "in", "out")]
            for marker in root.findall("sequence/marker")] \
        == [["Ann <Lee>", "Skipper", "12", "42"], ["The river", "", "0", "9"]]


def test_a_failure_leaves_the_timeline_that_was_there(media, tmp_path):
    out = tmp_path / "reel.xml"
    out.write_text("old")
    with pytest.raises((OSError, RuntimeError)):
        timeline_xml.write([Shot(tmp_path / "gone.mp4", 0, 10)], FMT, [], out)
    assert out.read_text() == "old" and list(tmp_path.iterdir()) == [out]


def test_it_is_written_into_exports_and_a_link_there_is_never_written_through(media, tmp_path):
    folder, outside = tmp_path / "project", tmp_path / "outside"
    folder.mkdir()
    outside.mkdir()
    shots = [Shot(media / "a.mp4", 0, 10)]
    (folder / "exports").symlink_to(outside)
    with pytest.raises(SystemExit, match="exports"):
        exports.write_timeline(folder, shots, FMT, [], [], "reel")
    (folder / "exports").unlink()
    (folder / "exports").mkdir()
    (outside / "mine.xml").write_text("mine")
    (folder / "exports" / "teaser.xml").symlink_to(outside / "mine.xml")
    exports.write_timeline(folder, shots, FMT, [], [], "teaser")
    assert (outside / "mine.xml").read_text() == "mine"
    assert ET.parse(folder / "exports" / "teaser.xml").findtext("sequence/name") == "teaser"
