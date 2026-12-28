"""script.py: the edit as numbered sentences, and a new cut list from the numbers."""
import json
import shutil
from pathlib import Path

import pytest

import script
import settings
import shorts
from test_reel import ff

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")

CASES = json.loads(Path(__file__).with_name("keep_cases.json").read_text(encoding="utf-8"))

CUTS = "# the talk\na.mp4 0 5\n# a pause\na.mp4 6 7\nb c.mp4 0:00.00 end\n"
ANN = [(0.5, 0.9, "Hello", "Ann"), (1.0, 1.5, "there.", "Ann"), (2.0, 2.3, "How", "Ann"), (2.4, 2.6, "are", "Ann"),
       (2.7, 3.0, "you?", "Ann"), (3.5, 3.8, "I", "Bo"), (3.9, 4.2, "am", "Bo"), (4.3, 4.8, "fine", "Bo")]
BO = [(0.2, 0.5, "and", None), (0.6, 0.9, "so", None), (2.5, 2.9, "anyway", None)]
LISTING = """\
[1] 0:00.5 Ann: Hello there.
[2] 0:02.0 Ann: How are you?
[3] 0:03.5 Bo: I am fine
[4] 0:05.0 (no speech, 1.0 s of a.mp4)
[5] 0:06.2 and so
[6] 0:08.5 anyway
The edit ends at 0:10.0.
"""


def transcript(folder: Path, clip: str, words) -> None:
    (folder / "transcripts").mkdir(exist_ok=True)
    (folder / "transcripts" / f"{clip}.json").write_text(json.dumps({
        "version": 1, "clip": clip, "size": (folder / clip).stat().st_size, "language": "en", "peaks": [],
        "words": [{"start": a, "end": b, "text": text, "speaker": who} for a, b, text, who in words]}))


@pytest.fixture(scope="module")
def clips(tmp_path_factory) -> Path:
    folder = tmp_path_factory.mktemp("clips")
    for name, seconds in (("a.mp4", 8), ("b c.mp4", 4)):
        ff("-f", "lavfi", "-i", f"testsrc2=s=160x90:r=24:d={seconds}", "-c:v", "libx264", "-preset", "ultrafast",
           "-pix_fmt", "yuv420p", str(folder / name))
    return folder


@pytest.fixture
def folder(tmp_path, clips) -> Path:
    project = tmp_path / "Tom's talk"
    project.mkdir()
    for name, words in (("a.mp4", ANN), ("b c.mp4", BO)):
        shutil.copy2(clips / name, project / name)
        transcript(project, name, words)
    (project / "cuts.txt").write_text(CUTS)
    return project


def run(folder: Path, *args: str) -> None:
    script.main([str(folder), *args])


def listing(folder: Path, capsys, *args: str) -> str:
    capsys.readouterr()
    run(folder, *args)
    return capsys.readouterr().out


def files(folder: Path):
    return {path.relative_to(folder).as_posix(): path.read_bytes() for path in folder.rglob("*") if path.is_file()}


def refused(folder: Path, *args: str) -> str:
    before = files(folder)
    with pytest.raises(SystemExit) as stopped:
        run(folder, *args)
    assert files(folder) == before
    return str(stopped.value)


def cuts(folder: Path) -> str:
    return (folder / "cuts.txt").read_text()


def test_it_numbers_the_sentences_with_their_times_in_the_edit(folder, capsys):
    assert listing(folder, capsys) == LISTING


def test_times_are_of_the_edit_not_of_the_clips(folder, capsys):
    (folder / "cuts.txt").write_text("a.mp4 3.2 5\na.mp4 0 1.8\n")
    assert listing(folder, capsys) == ("[1] 0:00.3 Bo: I am fine\n[2] 0:02.3 Ann: Hello there.\n"
                                       "The edit ends at 0:03.6.\n")


def test_words_with_no_punctuation_are_broken_at_pauses_and_by_length(folder, capsys):
    transcript(folder, "a.mp4", [(n / 20, n / 20 + 0.04, f"w{n}", None) for n in range(70)])
    (folder / "cuts.txt").write_text("a.mp4 0 end\n")
    lines = listing(folder, capsys).splitlines()
    assert len(lines) == 3 and lines[0].endswith(f"w{script.SENTENCE_WORDS - 1}") and "w60 w61" in lines[1]


def test_keeping_every_sentence_in_order_changes_nothing(folder, capsys):
    out = listing(folder, capsys, "--keep", "1-6")
    assert cuts(folder) == CUTS and not (folder / "cuts.txt.bak").exists() and "nothing written" in out


def test_keep_takes_the_sentences_in_the_new_order_and_keeps_the_old_list(folder, capsys):
    run(folder, "--keep", "3,1,5-6")
    assert cuts(folder) == "# the talk\na.mp4 0:03.25 0:05.00\na.mp4 0:00.00 0:01.75\nb c.mp4 0:00.00 end\n"
    assert (folder / "cuts.txt.bak").read_text() == CUTS
    assert listing(folder, capsys).startswith("[1] 0:00.3 Bo: I am fine\n[2] 0:02.3 Ann: Hello there.\n[3] 0:03.7 and so")


def test_a_cut_without_speech_is_kept_when_it_is_named(folder):
    run(folder, "--keep", "4,2")
    assert cuts(folder) == "# a pause\na.mp4 6 7\n# the talk\na.mp4 0:01.75 0:03.25\n"


def test_the_first_cuts_comment_stays_at_the_top_when_it_is_dropped(folder):
    run(folder, "--keep", "5-6")
    assert cuts(folder) == "# the talk\nb c.mp4 0:00.00 end\n"


@pytest.mark.parametrize("keep, why", [
    ("", "give the sentences"), ("1,,2", "give the sentences"), ("one", "give the sentences"),
    ("7", "there are 6"), ("0", "there are 6"), ("1-999999999999", "there are 6"),
    ("3-1", "counts up"), ("1-3,2", "2 is named twice"),
])
def test_a_bad_list_is_refused_and_nothing_written(folder, keep, why):
    assert why in refused(folder, "--keep", keep)


def test_a_clip_with_no_transcript_says_how_to_make_one(folder):
    (folder / "transcripts" / "b c.mp4.json").unlink()
    why = refused(folder, "--keep", "1")
    assert "b c.mp4" in why and "reel.py" in why


@pytest.mark.parametrize("line, why", [
    ("a.mp4 0\n", "line 1"), ("a.mp4 nan 2\n", "line 1"), ("a.mp4 2 2\n", "line 1"),
    ("../a.mp4 0 2\n", "outside the project folder"), ("gone.mp4 0 2\n", "not there"), ("", "no cuts"),
])
def test_a_cut_list_it_cannot_use_is_refused(folder, line, why):
    (folder / "cuts.txt").write_text(line)
    assert why in refused(folder, "--keep", "1")


def test_a_cut_list_that_is_a_link_is_refused(folder, tmp_path):
    (tmp_path / "other.txt").write_text(CUTS)
    (folder / "cuts.txt").unlink()
    (folder / "cuts.txt").symlink_to(tmp_path / "other.txt")
    assert "link" in refused(folder, "--keep", "1")


def test_a_cut_list_changed_meanwhile_is_left_alone(folder, monkeypatch):
    theirs = "a.mp4 0 1.8\n"
    real = script.serialize

    def meanwhile(*args):
        (folder / "cuts.txt").write_text(theirs)
        return real(*args)

    monkeypatch.setattr(script, "serialize", meanwhile)
    with pytest.raises(SystemExit, match="changed"):
        run(folder, "--keep", "2")
    assert cuts(folder) == theirs and sorted(p.name for p in folder.glob("cuts*")) == ["cuts.txt"]


def test_windows_line_endings_are_kept(folder):
    (folder / "cuts.txt").write_bytes(b"a.mp4 0 5\r\n")
    run(folder, "--keep", "2")
    assert (folder / "cuts.txt").read_bytes() == b"a.mp4 0:01.75 0:03.25\r\n"


def test_narration_is_to_be_checked_when_the_cuts_change(folder, capsys):
    (folder / "narration.txt").write_text("one\ntwo\nthree\n")
    assert "narration.txt" not in listing(folder, capsys, "--keep", "1-6")
    assert "narration.txt" in listing(folder, capsys, "--keep", "1-3")
    assert (folder / "narration.txt").read_text() == "one\ntwo\nthree\n"


def test_where_gives_the_clip_and_its_seconds(folder, capsys):
    assert listing(folder, capsys, "--where", "2,4") == "[2] a.mp4 2.00-3.00\n[4] a.mp4 6.00-7.00\n"


def test_a_new_short_is_made_like_the_apps(folder, capsys):
    (folder / "reel.settings.json").write_text(json.dumps({"aspect": "16:9", "music": None, "maxLength": 30}))
    run(folder, "--new-short", "Big idea", "--keep", "2")
    assert (folder / "shorts" / "Big idea.txt").read_text() == "# the talk\na.mp4 0:01.75 0:03.25\n"
    made = settings.load(folder, name="shorts/Big idea.settings.json")
    assert (made["aspect"], made["captions"], made["maxLength"]) == ("9:16", True, None)
    assert cuts(folder) == CUTS and listing(folder, capsys, "--short", "Big idea").startswith("[1] 0:00.3 Ann: How")


def test_a_short_is_rewritten_beside_its_backup_which_is_not_a_short(folder):
    run(folder, "--new-short", "Big idea", "--keep", "1-3")
    old = (folder / "shorts" / "Big idea.txt").read_text()
    run(folder, "--short", "Big idea", "--keep", "2")
    assert (folder / "shorts" / "Big idea.txt.bak").read_text() == old
    assert (folder / "shorts" / "Big idea.txt").read_text() != old and cuts(folder) == CUTS
    assert shorts.listed(folder, pytest.fail) == ["Big idea"]


@pytest.mark.parametrize("name, why", [
    ("reel", "main video"), ("chapters", "chapters"), ("../x", "letters"), ("TEASER", "already"), ("left", "left.mp4"),
])
def test_a_new_short_never_writes_over_anything(folder, name, why):
    run(folder, "--new-short", "teaser", "--keep", "1")
    (folder / "shorts" / "left.mp4").write_bytes(b"old")
    assert why in refused(folder, "--new-short", name, "--keep", "2")


def test_a_short_that_cannot_be_written_leaves_nothing_behind(folder, monkeypatch):
    real = script.replacing

    def fails(path):
        if path.suffix == ".txt":
            raise OSError("disk full")
        return real(path)

    monkeypatch.setattr(script, "replacing", fails)
    with pytest.raises(SystemExit, match="disk full"):
        run(folder, "--new-short", "teaser", "--keep", "1")
    assert list((folder / "shorts").iterdir()) == []


def test_a_short_that_is_not_there_or_leads_out_is_refused(folder, tmp_path):
    assert "no short" in refused(folder, "--short", "teaser")
    (folder / "shorts").symlink_to(tmp_path)
    assert "link" in refused(folder, "--new-short", "teaser", "--keep", "1")


@pytest.mark.parametrize("case", CASES["selections"], ids=lambda case: "+".join(case["words"]))
def test_a_short_of_these_words_is_what_the_app_would_make(case):
    found, _ = script.parse_cuts(CASES["cuts"])
    timelines = {clip: script.Timeline([{"start": a, "end": b, "text": t} for a, b, t in words])
                 for clip, words in CASES["transcripts"].items()}
    chosen = {(n, timelines[c.file].index[at]) for n, c in enumerate(found) for at in timelines[c.file].held(c)
              if timelines[c.file].words[at]["text"] in case["words"]}
    pieces = script.short_of(found, timelines, chosen)
    assert script.serialize([cut for _, cut in pieces], []) == case["short"]


def test_a_shorts_options_are_the_apps():
    assert shorts.OPTIONS == CASES["shortSettings"]
    for main, hook in CASES["shortHooks"]:
        assert shorts.options({**script.settings.DEFAULTS, "hook": main}) \
            == {**script.settings.DEFAULTS, **shorts.OPTIONS, "hook": hook}
