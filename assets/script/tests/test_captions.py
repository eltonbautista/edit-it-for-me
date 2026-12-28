import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import captions  # noqa: E402
import exports  # noqa: E402
from captions import Caption, Word  # noqa: E402
from render import Format, Shot, render_picture  # noqa: E402

needs_ffmpeg = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


def seg(text, start=0.0, end=2.0, no_speech=0.05, logprob=-0.3, compression=1.2, words=None):
    return {"start": start, "end": end, "text": text, "no_speech_prob": no_speech, "avg_logprob": logprob,
            "compression_ratio": compression, "words": words or []}


# ---------------------------------------------------------------- what counts as speech

def test_ordinary_confident_speech_is_usable():
    assert captions.usable(seg("We slip into the dark tunnel."))


@pytest.mark.parametrize("bad", [
    seg("Thank you.", no_speech=0.9),                                   # Whisper itself says it is not speech
    seg("Thank you.", logprob=-1.6),                                    # it was not confident
    seg("la la la la la la la la", compression=3.1),                    # repeating itself
    seg("ʕ ʕ ʕ ʕ ʕ ʕ ʕ ʕ"),                                              # no real letters
    seg("   "),
    seg("Today we are going to eat a cold紙."),                         # one stray character from another script
    seg("ඓ අකායකස 작은 කිරැවහamientos්ද ඕ වනීම්ව"),                       # the Sinhala/Korean noise from the real boat clip
])
def test_noise_that_whisper_heard_as_words_is_refused(bad):
    assert not captions.usable(bad)


def test_accented_and_foreign_spelled_words_in_the_same_script_are_fine():
    assert captions.usable(seg("We ate bánh mì by the river today and it was great"))
    assert captions.usable(seg("Мы приехали вечером"))
    assert captions.usable(seg("今日は天気がいいですね"))   # Japanese mixes kanji and kana freely


def test_script_mix_is_zero_for_one_script_and_one_for_no_letters():
    assert captions.script_mix("hello world") == 0.0
    assert captions.script_mix("!!! ...") == 1.0
    assert 0.2 < captions.script_mix("hello 紙紙紙") < 0.7


def test_words_come_only_from_usable_segments_and_fall_back_to_the_segment_when_untimed():
    segs = [seg("good morning", words=[{"start": 0.0, "end": 0.5, "word": " good"}, {"start": 0.5, "end": 1.0, "word": " morning"}]),
            seg("ʕ ʕ ʕ", start=3, end=4),
            seg("later on", start=5, end=6.5)]
    got = captions.words_of(segs)
    assert [(w.text, w.start) for w in got] == [("good", 0.0), ("morning", 0.5), ("later on", 5)]


def test_half_a_minute_whisper_doubts_but_hears_clearly_keeps_its_words():
    """
    Real talk: Whisper gave thirty seconds of it a 0.72 chance of being no speech at all, and got every word right.
    It judges half a minute at a time, so the short sentence in there has the same numbers.
    """
    heard = dict(no_speech=0.72, logprob=-0.22, compression=1.81)
    segs = [seg("Okay.", start=27.0, end=27.4, **heard),
            seg("So have your AI pull the last ten videos that did well.", start=27.6, end=31.0, **heard)]
    assert " ".join(w.text for w in captions.words_of(segs)) == "Okay. So have your AI pull the last ten videos that did well."


@pytest.mark.parametrize("text, logprob", [
    ("Thank you.", -0.2),                                                            # what it hears in noise is short
    ("So have your AI pull the last ten videos that did well for you.", -0.7),       # or it is guessing
])
def test_half_a_minute_whisper_doubts_with_little_in_it_or_guessed_stays_out(text, logprob):
    assert captions.words_of([seg(text, no_speech=0.72, logprob=logprob)]) == []


def pieces(*words):
    """Whisper's words as it gives them, one every half second."""
    return [{"start": i * 0.5, "end": (i + 1) * 0.5, "word": word} for i, word in enumerate(words)]


@pytest.mark.parametrize("given, said", [
    ((" ten", " o", "'clock"), ["ten", "o'clock"]),
    ((" a", " well", "-known", " face"), ["a", "well-known", "face"]),
])
def test_a_piece_whisper_gives_without_a_space_is_part_of_the_word_before(given, said):
    got = captions.words_of([seg("".join(given), words=pieces(*given))])
    assert [w.text for w in got] == said


def test_a_joined_word_starts_with_its_first_piece_and_ends_with_its_last():
    got = captions.words_of([seg("ten o'clock", words=pieces(" ten", " o", "'clock"))])
    assert (got[1].start, got[1].end) == (0.5, 1.5)


@pytest.mark.parametrize("given", [
    ("今日", "は", "いい", "天気", "です"),
    ("วัน", "นี้", "อากาศ", "ดี"),
])
def test_scripts_written_without_spaces_keep_their_words_apart(given):
    got = captions.words_of([seg("".join(given), words=pieces(*given))])
    assert [w.text for w in got] == list(given)


def test_the_first_word_of_a_segment_is_never_joined_to_the_segment_before():
    got = captions.words_of([seg("good", words=pieces(" good")), seg("morning", words=pieces("morning"))])
    assert [w.text for w in got] == ["good", "morning"]


# ---------------------------------------------------------------- caption text

def test_short_text_stays_on_one_line_and_longer_text_splits_in_two_balanced_lines():
    assert captions.wrap("Hello there") == ["Hello there"]
    lines = captions.wrap("We slip into the dark tunnel under the gate")
    assert len(lines) == 2 and abs(len(lines[0]) - len(lines[1])) <= 8


def w(text, start, end):
    return Word(start, end, text)


# shared with src/core/captions.test.ts, so the app's preview groups and wraps as the render does
CASES = json.loads((Path(__file__).parent / "caption_cases.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES["group"], ids=lambda case: case["name"])
def test_shared_grouping_cases(case):
    found = captions.group_words([Word(start, end, text, *who) for text, start, end, *who in case["words"]])
    assert [[c.text, c.start, c.end] for c in found] == case["captions"]


@pytest.mark.parametrize("case", CASES["short"], ids=lambda case: case["name"])
def test_shared_cases_for_a_few_words_at_a_time(case):
    found = captions.group_words([Word(start, end, text) for text, start, end in case["words"]], captions.SHORT)
    assert [[c.text, c.start, c.end] for c in found] == case["captions"]


@pytest.mark.parametrize("text, shown", CASES["stops"])
def test_shared_cases_for_the_stop_a_short_caption_is_shown_without(text, shown):
    assert captions.without_stop(text) == shown


@pytest.mark.parametrize("case", CASES["opening"], ids=lambda case: case["name"])
def test_shared_cases_for_the_opening_title(case):
    assert captions.opening([Word(start, end, text, *who) for text, start, end, *who in case["words"]]) == case["text"]


@pytest.mark.parametrize("case", CASES["wrap"], ids=lambda case: case["text"][:20])
def test_shared_wrapping_cases(case):
    assert captions.wrap(case["text"]) == case["lines"]


@pytest.mark.parametrize("case", CASES["wrapWords"], ids=lambda case: case["words"][0])
def test_shared_wrapping_of_words(case):
    assert [captions.join_words(line) for line in captions.wrap_words(case["words"])] == case["lines"]


def test_words_are_grouped_and_a_pause_starts_a_new_caption():
    words = [w("hello", 0.0, 0.4), w("there", 0.4, 0.8), w("again", 2.0, 2.4), w("friend", 2.4, 2.8)]
    got = captions.group_words(words)
    assert [(c.text, c.start, c.end) for c in got] == [("hello there", 0.0, 0.8), ("again friend", 2.0, 2.8)]


def test_a_caption_ends_at_the_end_of_a_sentence():
    words = [w("It", 0, 0.2), w("is", 0.2, 0.4), w("done.", 0.4, 0.7), w("Next", 0.7, 0.9), w("one", 0.9, 1.1)]
    assert [c.text for c in captions.group_words(words)] == ["It is done.", "Next one"]


def test_a_caption_is_never_longer_than_a_few_seconds_or_two_lines():
    words = [w(f"word{i}", i * 0.5, i * 0.5 + 0.45) for i in range(20)]
    for c in captions.group_words(words):
        assert c.end - c.start <= captions.FULL.seconds + 0.01
        assert len(c.text) <= captions.FULL.chars * captions.FULL.lines


def test_nothing_in_nothing_out():
    assert captions.group_words([]) == []


# ---------------------------------------------------------------- the words of the reel

A, B = Path("a.mp4"), Path("b.mp4")


def said(*words):
    """A transcript holding (text, start, end) words."""
    return {"words": [{"text": text, "start": start, "end": end} for text, start, end in words]}


def texts(words):
    return [word.text for word in words]


def test_a_deleted_word_is_not_captioned():
    transcript = {str(A): said(("keep", 0.0, 0.5), ("um", 0.5, 1.0), ("this", 1.0, 1.5))}
    got = captions.reel_words([Shot(A, 0, 15), Shot(A, 30, 15)], transcript, 30)   # "um" is cut out
    assert [(w.text, w.start, w.end) for w in got] == [("keep", 0.0, 0.5), ("this", 0.5, 1.0)]


def test_a_word_counts_when_its_middle_is_in_the_shot_and_is_clipped_to_it():
    transcript = {str(A): said(("early", 0.0, 0.9), ("mostly", 0.8, 1.4), ("late", 1.9, 2.5))}
    got = captions.reel_words([Shot(A, 30, 30)], transcript, 30)   # the clip's second second
    assert [(w.text, w.start, w.end) for w in got] == [("mostly", 0.0, pytest.approx(0.4))]


def test_words_follow_the_order_of_the_reel_not_of_the_clips():
    transcripts = {str(A): said(("first", 0.0, 0.5), ("second", 1.0, 1.5)), str(B): said(("other", 0.0, 0.5))}
    got = captions.reel_words([Shot(A, 30, 30), Shot(B, 0, 30), Shot(A, 0, 30)], transcripts, 30)
    assert [(w.text, w.start) for w in got] == [("second", 0.0), ("other", 1.0), ("first", 2.0)]
    assert captions.group_words(got)[0].text == "second other first"


def test_each_word_keeps_who_says_it():
    transcript = {str(A): {"words": [{"start": 0.0, "end": 0.5, "text": "Hi.", "speaker": "Jane"},
                                     {"start": 0.5, "end": 1.0, "text": "Hello.", "speaker": 7}]}}   # edited by hand
    assert [w.speaker for w in captions.reel_words([Shot(A, 0, 30)], transcript, 30)] == ["Jane", None]


def test_a_corrected_word_is_captioned_as_corrected():
    transcript = {str(A): said(("Katharine", 0.0, 0.5), ("  ", 0.5, 0.6), ("New\nYork\x00", 0.6, 1.0))}
    got = captions.reel_words([Shot(A, 0, 30)], transcript, 30)
    assert texts(got) == ["Katharine", "New York"]   # as typed, on one line, and an emptied word shows nothing


def test_a_clip_without_a_transcript_still_takes_its_time():
    got = captions.reel_words([Shot(B, 0, 30), Shot(A, 0, 30)], {str(A): said(("hi", 0.0, 0.5))}, 30)
    assert [(w.text, w.start) for w in got] == [("hi", 1.0)]


# ---------------------------------------------------------------- drawing

TALL = Format(360, 640, 30)


def track(tmp_path, words, style="outline", position="bottom", color="#FFD400", fmt=TALL, length=captions.FULL):
    return captions.caption_track(captions.group_words(words, length), words, style, position, color, fmt,
                                  tmp_path / "cache", length)


def image(png: Path) -> np.ndarray:
    return np.array(Image.open(png).convert("RGBA")).astype(int)


def yellow(rgba: np.ndarray) -> np.ndarray:
    r, g, b = rgba[..., 0], rgba[..., 1], rgba[..., 2]
    return (r > 200) & (g > 150) & (b < 90) & (rgba[..., 3] > 200)


def test_an_outline_caption_is_white_with_a_dark_outline_on_a_clear_background(tmp_path):
    (_, _, png), = track(tmp_path, [w("Hello", 0, 0.5), w("there", 0.5, 1)]).items
    rgba = image(png)
    assert rgba[0, 0, 3] == 0 and rgba[..., 3].max() == 255
    solid = rgba[rgba[..., 3] == 255][:, :3]
    assert (solid.min(axis=1) > 240).any() and (solid.max(axis=1) < 15).any()


def test_a_box_caption_is_white_on_a_see_through_dark_box(tmp_path):
    (_, _, png), = track(tmp_path, [w("Hello", 0, 0.5), w("there", 0.5, 1)], style="box").items
    rgba = image(png)
    boxed = (rgba[..., 3] > 100) & (rgba[..., 3] < 230) & (rgba[..., :3].max(axis=2) < 10)
    assert boxed.sum() > 500 and (rgba[rgba[..., 3] == 255][:, :3].min(axis=1) > 240).any()


def test_highlight_colours_the_spoken_word(tmp_path):
    made = track(tmp_path, [w("Hello", 0.0, 0.4), w("there", 0.6, 1.0)], style="highlight")
    assert [(first, frames) for first, frames, _ in made.items] == [(0, 18), (18, 12)]   # lit until the next word
    one, two = (image(png) for _, _, png in made.items)
    middle = one.shape[1] // 2
    assert yellow(one)[:, :middle].sum() > 50 and yellow(one)[:, middle:].sum() == 0
    assert yellow(two)[:, middle:].sum() > 50 and yellow(two)[:, :middle].sum() == 0


def test_highlight_uses_the_chosen_colour(tmp_path):
    (_, _, png), = track(tmp_path, [w("Hello", 0, 1)], style="highlight", color="#00ff00").items
    solid = image(png)[image(png)[..., 3] == 255][:, :3]
    assert ((solid[:, 1] > 240) & (solid[:, 0] < 20) & (solid[:, 2] < 20)).sum() > 50


def test_highlight_lays_right_to_left_words_from_the_right(tmp_path, monkeypatch):
    monkeypatch.setattr(captions.features, "check", lambda _: True)   # a Pillow that shapes right-to-left text
    made = track(tmp_path, [w("שלום", 0.0, 0.5), w("חבר", 0.5, 1.0)], style="highlight")
    first = image(made.items[0][2])
    assert yellow(first)[:, first.shape[1] // 2:].sum() > 20 and yellow(first)[:, :first.shape[1] // 2 - 20].sum() == 0


@pytest.mark.parametrize("text", [
    "x" * 400, "Donaudampfschifffahrtsgesellschaftskapitän", "WWWWWWWWWWWWWWWWWWWWWW WWWWWWWWWWWWWWWWWWWWWW",
    "שלום חבר, מה שלומך היום", "مرحبا بكم في البرنامج", "Å̂̂̂̂̂̂̂ 🎉 'quoted' \\ 100% {x} <b> -->", " ".join(["so"] * 300),
])
@pytest.mark.parametrize("style", ["outline", "box", "highlight"])
@pytest.mark.parametrize("length", [captions.FULL, captions.SHORT], ids=["full", "short"])
def test_odd_and_very_long_text_stays_inside_the_frame(tmp_path, text, style, length):
    made = captions.caption_track([Caption(0, 1, text)], [Word(0, 1, text)], style, "bottom", "#FFD400", TALL,
                                  tmp_path / "cache", length)
    alpha = image(made.items[0][2])[..., 3]
    assert alpha.max() > 0 and not alpha[:, 0].any() and not alpha[:, -1].any()
    assert made.x >= 0 and made.y >= 0 and made.x + alpha.shape[1] <= 360 and made.y + alpha.shape[0] <= 640


@pytest.mark.skipif(not Path("/System/Library/Fonts/Supplemental/Arial Unicode.ttf").exists(), reason="needs a wide font")
def test_japanese_is_drawn_with_letters_not_empty_boxes(tmp_path):
    one = track(tmp_path, [w("天気", 0, 1)]).items[0][2]
    two = track(tmp_path, [w("人口", 0, 1)]).items[0][2]
    assert not np.array_equal(image(one), image(two))


def test_an_image_is_named_by_what_it_shows(tmp_path):
    name = lambda **kwargs: track(tmp_path, [w("Hello", 0, 1)], **kwargs).items[0][2].name
    plain = name()
    assert name() == plain and name(color="#00FF00") == plain   # the colour is only the highlight's
    assert len({plain, name(style="box"), name(position="top"), name(fmt=Format(640, 360, 30)),
                name(style="highlight"), name(style="highlight", color="#00FF00")}) == 6


def drawn_rows(png: Path) -> np.ndarray:
    """Which rows of a caption's image have white letters."""
    rgba = image(png)
    return np.where(((rgba[..., 3] == 255) & (rgba[..., :3].min(axis=2) > 240)).any(axis=1))[0]


def test_a_few_words_at_a_time_are_one_line_of_larger_letters(tmp_path):
    words = [w("I", 0, 0.2), w("use", 0.2, 0.4), w("it", 0.4, 0.6), w("here", 0.6, 1)]
    full, short = (track(tmp_path, words, length=length).items[0][2] for length in (captions.FULL, captions.SHORT))
    rows = drawn_rows(short)
    assert np.ptp(rows) > 1.15 * np.ptp(drawn_rows(full))
    assert len(rows) == np.ptp(rows) + 1   # no gap between two lines


def test_a_few_words_never_become_two_lines(tmp_path):
    text = "WWWWWWWWWWWWW WWWWWWWWWWWWWW"   # one "word" of a corrected transcript, too long for a line
    made = captions.caption_track([Caption(0, 1, text)], [Word(0, 1, text)], "outline", "bottom", "#FFD400", TALL,
                                  tmp_path / "cache", captions.SHORT)
    rows = drawn_rows(made.items[0][2])
    assert len(rows) == np.ptp(rows) + 1


@pytest.mark.parametrize("style", ["outline", "highlight"])
def test_a_few_words_are_shown_without_their_full_stop(tmp_path, style):
    names = lambda last, length: [png.name for _, _, png in
                                  track(tmp_path, [w("It", 0, 0.5), w(last, 0.5, 1)], style, length=length).items]
    assert names("works.", captions.SHORT) == names("works", captions.SHORT)
    assert names("works.", captions.FULL) != names("works", captions.FULL)
    assert names("works?", captions.SHORT) != names("works", captions.SHORT)


def test_captions_that_overlap_in_time_never_overlap_on_screen(tmp_path):
    words = [w("One.", 0.0, 1.2), w("two.", 0.9, 1.0), w("Three.", 0.95, 2.0)]
    made = captions.caption_track([Caption(x.start, x.end, x.text) for x in words], words, "outline", "bottom",
                                  "#FFD400", TALL, tmp_path / "cache")
    spans = [(first, first + frames) for first, frames, _ in made.items]
    assert spans == [(0, 27), (27, 29), (29, 60)]


def test_no_captions_make_no_track(tmp_path):
    assert captions.caption_track([], [], "outline", "bottom", "#FFD400", TALL, tmp_path / "cache") is None


# ---------------------------------------------------------------- on the picture

@pytest.fixture(scope="module")
def dark(tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("cap") / "dark.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x303030:s=360x640:d=4:r=30",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(path)], check=True, capture_output=True)
    return path


def rendered(tmp_path, shots, fmt, tracks) -> np.ndarray:
    """Every frame of the picture, as RGB."""
    picture = render_picture(shots, fmt, "crop", tmp_path / "cache", say=lambda _: None, tracks=tracks)
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(picture), "-vf", "scale=in_color_matrix=bt709", "-f",
                          "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, fmt.height, fmt.width, 3).astype(int)


def lit(frames: np.ndarray):
    """Which frames have white caption text."""
    return [i for i, frame in enumerate(frames) if (frame.min(axis=2) > 200).sum() > 50]


@needs_ffmpeg
@pytest.mark.parametrize("fit", ["crop", "blur"])
@pytest.mark.parametrize("fps", [24, 30])
def test_captions_show_on_the_exact_frames(tmp_path, dark, fps, fit):
    fmt = Format(360, 640, fps)
    at = lambda first, end: (first / fps, end / fps)
    words = [w("One.", *at(5, 11)), w("Two.", *at(11, 12)), w("Three.", *at(30, fps * 2))]
    captioned = [Caption(x.start, x.end, x.text) for x in words]
    made = captions.caption_track(captioned, words, "outline", "bottom", "#FFD400", fmt, tmp_path / "cache")
    picture = render_picture([Shot(dark, 0, fps * 2)], fmt, fit, tmp_path / "cache", say=lambda _: None, tracks=[made])
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(picture), "-f", "rawvideo", "-pix_fmt", "gray", "-"],
                         capture_output=True, check=True).stdout
    frames = np.frombuffer(raw, np.uint8).reshape(-1, 640, 360)
    assert len(frames) == fps * 2
    assert [i for i, frame in enumerate(frames) if (frame > 200).sum() > 50] == [*range(5, 12), *range(30, fps * 2)]


@needs_ffmpeg
def test_a_caption_that_spans_two_shots_continues(tmp_path, dark):
    words = [w("Hello", 0.5, 1.0), w("there", 1.0, 1.5)]
    made = track(tmp_path, words)
    frames = rendered(tmp_path, [Shot(dark, 0, 30), Shot(dark, 60, 30)], TALL, [made])
    assert lit(frames) == list(range(15, 45))


@needs_ffmpeg
def test_a_shot_that_moves_is_not_encoded_again_and_a_new_look_is(tmp_path, dark):
    cache = tmp_path / "cache"
    render = lambda shots, made: render_picture(shots, TALL, "crop", cache, say=lambda _: None, tracks=[made])
    shot_files = lambda: {p.name for p in cache.glob("shot-*")}
    one, two = Shot(dark, 0, 30), Shot(dark, 60, 30)
    render([one, two], track(tmp_path, [w("First.", 0.2, 0.4), w("Next.", 1.2, 1.4)]))
    before = shot_files()
    render([two, one], track(tmp_path, [w("Next.", 0.2, 0.4), w("First.", 1.2, 1.4)]))
    assert shot_files() == before and len(before) == 2   # no lists or blank images left behind either
    render([two, one], track(tmp_path, [w("Next.", 0.2, 0.4), w("First.", 1.2, 1.4)], style="box"))
    assert not shot_files() & before


@needs_ffmpeg
def test_two_tracks_are_both_drawn(tmp_path, dark):
    low = track(tmp_path, [w("Low", 0, 0.5)])
    high = track(tmp_path, [w("High", 0, 0.5)], position="top")
    frame = rendered(tmp_path, [Shot(dark, 0, 30)], TALL, [low, high])[0]
    rows = np.where((frame.min(axis=2) > 200).any(axis=1))[0]
    assert rows.min() < 200 and rows.max() > 440


@needs_ffmpeg
def test_the_highlight_colour_reaches_the_picture_in_the_reels_colour_space(tmp_path, dark):
    made = track(tmp_path, [w("Hello", 0, 1)], style="highlight")
    picture = render_picture([Shot(dark, 0, 30)], TALL, "crop", tmp_path / "cache", say=lambda _: None, tracks=[made])
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(picture), "-frames:v", "1", "-vf", "extractplanes=y",
                          "-f", "rawvideo", "-pix_fmt", "gray", "-"], capture_output=True, check=True).stdout
    brightness = np.bincount(np.frombuffer(raw, np.uint8), minlength=256)
    # #FFD400 is 193 in bt709, as the reel is tagged, and 188 had it been converted with the older bt601
    assert brightness[192:195].sum() > 100 > brightness[187:190].sum()


@needs_ffmpeg
def test_each_position(tmp_path, dark):
    rows = {}
    for position in ("top", "middle", "bottom"):
        made = track(tmp_path, [w("Hello", 0, 1)], position=position)
        frame = rendered(tmp_path, [Shot(dark, 0, 30)], TALL, [made])[0]
        ys = np.where((frame.min(axis=2) > 200).any(axis=1))[0]
        rows[position] = (ys.min(), ys.max())
    assert 0.08 * 640 < rows["top"][0] and rows["top"][1] < 0.3 * 640
    assert 0.45 * 640 < (sum(rows["middle"]) / 2) < 0.55 * 640
    assert 0.65 * 640 < rows["bottom"][0] and rows["bottom"][1] < 0.82 * 640   # clear of the very bottom


# ---------------------------------------------------------------- subtitle files

def test_srt_and_vtt_are_well_formed(tmp_path):
    words = [w("Hello", 0.0, 0.5), w("there.", 0.5, 1.2), w("Now", 3661.0, 3661.5), w("go.", 3661.5, 3662.0005)]
    exports.write_exports(tmp_path, captions.group_words(words), words)
    read = lambda name: (tmp_path / "exports" / name).read_text(encoding="utf-8")
    assert read("reel.srt") == ("1\n00:00:00,000 --> 00:00:01,200\nHello there.\n\n"
                                "2\n01:01:01,000 --> 01:01:02,001\nNow go.\n\n")
    assert read("reel.vtt") == ("WEBVTT\n\n00:00:00.000 --> 00:00:01.200\nHello there.\n\n"
                                "01:01:01.000 --> 01:01:02.001\nNow go.\n\n")
    assert read("reel.txt") == "Hello there.\nNow go.\n"


def test_words_that_look_like_markup_do_not_break_the_subtitle_files(tmp_path):
    words = [w("a-->b", 0.0, 0.5), w("<i>&", 0.5, 1.0)]
    exports.write_exports(tmp_path, captions.group_words(words), words)
    read = lambda name: (tmp_path / "exports" / name).read_text(encoding="utf-8")
    assert read("reel.srt").splitlines()[2] == "a→b ‹i>&"
    assert read("reel.vtt").splitlines()[3] == "a--&gt;b &lt;i&gt;&amp;"
    assert read("reel.txt") == "a-->b <i>&\n"


def test_with_no_words_old_subtitle_files_go_and_other_exports_stay(tmp_path):
    words = [w("Hello", 0.0, 0.5)]
    exports.write_exports(tmp_path, captions.group_words(words), words)
    (tmp_path / "exports" / "chapters.txt").write_text("0:00 Start")
    exports.write_exports(tmp_path, [], [])
    assert [p.name for p in (tmp_path / "exports").iterdir()] == ["chapters.txt"]


def test_with_no_words_no_exports_folder_is_made(tmp_path):
    exports.write_exports(tmp_path, [], [])
    assert not (tmp_path / "exports").exists()


def test_a_linked_exports_folder_is_refused_and_a_linked_file_is_replaced(tmp_path):
    words = [w("Hello", 0.0, 0.5)]
    outside, folder = tmp_path / "outside", tmp_path / "project"
    outside.mkdir()
    folder.mkdir()
    (folder / "exports").symlink_to(outside)
    with pytest.raises(SystemExit, match="exports"):
        exports.write_exports(folder, captions.group_words(words), words)
    assert not list(outside.iterdir())
    (folder / "exports").unlink()
    (folder / "exports").mkdir()
    (outside / "mine.txt").write_text("mine")
    (folder / "exports" / "reel.txt").symlink_to(outside / "mine.txt")
    exports.write_exports(folder, captions.group_words(words), words)
    assert (outside / "mine.txt").read_text() == "mine" and (folder / "exports" / "reel.txt").read_text() == "Hello\n"


# ---------------------------------------------------------------- real Whisper

def _model_cached() -> bool:
    return any(Path.home().glob(".cache/huggingface/hub/models--Systran--faster-whisper-small"))


@pytest.mark.skipif(not (shutil.which("say") and _model_cached()), reason="needs macOS say and the cached Whisper model")
def test_real_whisper_hears_real_speech_and_nothing_in_a_hum(tmp_path):
    speech, hum = tmp_path / "speech.aiff", tmp_path / "hum.wav"
    subprocess.run(["say", "-v", "Samantha", "-o", str(speech), "We slip into the dark tunnel and paddle toward the light."], check=True)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=300:duration=4", str(hum)],
                   check=True, capture_output=True)
    heard = captions.words_of(captions.make_transcriber("small", "en")(speech))
    text = " ".join(word.text for word in heard).lower()
    assert "tunnel" in text and "light" in text
    assert captions.words_of(captions.make_transcriber("small", None)(hum)) == []


def test_wrapping_an_enormous_text_does_not_stall():
    began = time.monotonic()
    captions.wrap("w " * 200000)
    assert time.monotonic() - began < 2
