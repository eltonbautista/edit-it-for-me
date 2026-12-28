import json
import shutil
import subprocess
import sys
import wave
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import captions  # noqa: E402
import models  # noqa: E402
import speakers  # noqa: E402
import transcribe  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


@pytest.fixture(autouse=True)
def no_detection(monkeypatch):
    """Words are left without speakers, so that no test here needs the models."""
    monkeypatch.setattr(speakers, "label", lambda sound, words, count: words)


def make_clip(path: Path, sound: str = "sine=frequency=300:duration=2") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    args = ["-f", "lavfi", "-i", "color=c=gray:s=160x120:r=30:d=2"]
    if sound:
        args += ["-f", "lavfi", "-i", sound, "-c:a", "aac", "-shortest"]
    subprocess.run(["ffmpeg", "-y", "-v", "error", *args, "-c:v", "libx264", "-pix_fmt", "yuv420p", str(path)],
                   check=True, capture_output=True)
    return path


def heard(*words):
    """A stand-in for Whisper that hears `words` as (start, end, text), and remembers what it was given."""
    calls = []

    def listen(wav):
        calls.append(wav.stat().st_size)
        if not words:
            return []
        return [{"start": words[0][0], "end": words[-1][1], "text": " ".join(w[2] for w in words),
                 "words": [{"start": a, "end": b, "word": f" {t}"} for a, b, t in words]}]

    listen.calls = calls
    return listen


def quiet(_):
    pass


def saved(folder: Path, name: str) -> dict:
    return json.loads((folder / "transcripts" / f"{name}.json").read_text(encoding="utf-8"))


# ---------------------------------------------------------------- tightening

def loudness_with_speech(*spans, seconds=7.0):
    out = np.full(round(seconds * 100), -60.0)
    for start, end in spans:
        out[round(start * 100):round(end * 100)] = -20.0
    return out


def word(start, end, text="and,"):
    return {"start": start, "end": end, "text": text, "speaker": None}


def test_a_word_stretched_over_a_pause_is_tightened():
    loudness = loudness_with_speech((0.0, 4.4), (6.0, 6.3))
    (got,) = transcribe.tighten([word(4.46, 6.24)], loudness)
    assert got["start"] == pytest.approx(6.0, abs=0.03) and got["end"] == 6.24
    (got,) = transcribe.tighten([word(6.0, 6.9)], loudness)
    assert got["start"] == 6.0 and got["end"] == pytest.approx(6.3, abs=0.03)


def test_tightening_leaves_short_gaps_and_keeps_a_word_long_enough():
    loudness = loudness_with_speech((0.0, 4.4), (5.0, 5.02))
    assert transcribe.tighten([word(4.3, 4.5)], loudness) == [word(4.3, 4.5)]          # 0.1 s of quiet is part of speech
    (got,) = transcribe.tighten([word(4.6, 5.02)], loudness)
    assert got["start"] == pytest.approx(4.94) and got["end"] == 5.02                  # not cut down to 0.02 s


def test_a_word_with_nothing_loud_in_it_is_left_where_whisper_put_it():
    loudness = loudness_with_speech((0.0, 4.4))
    assert transcribe.tighten([word(5.0, 5.6, "um")], loudness) == [word(5.0, 5.6, "um")]


def speech_around(*spans, seconds=7.0):
    """Loudness with enough talk before the spans for loud and quiet levels to be told apart."""
    return loudness_with_speech((0.0, 2.0), *spans, seconds=seconds)


def times_of(words, loudness):
    return [(w["start"], w["end"]) for w in transcribe.tighten(words, loudness)]


@pytest.mark.parametrize("sound_end", [5.15, 4.86], ids=["inside its sound", "just after its sound"])
def test_a_word_given_no_length_gets_the_sound_that_leads_up_to_it(sound_end):
    loudness = speech_around((4.15, 4.35), (4.53, sound_end))
    given = [word(4.15, 4.35, "uh,"), word(4.91, 4.91, "gardening")]
    assert times_of(given, loudness)[1] == (4.53, 4.91)


def test_a_word_given_no_length_takes_nothing_from_the_word_before_or_from_far_off():
    loudness = speech_around((4.0, 5.0))
    assert times_of([word(4.0, 4.91), word(4.91, 4.91)], loudness)[1] == (4.91, 4.91)
    assert times_of([word(4.0, 5.0), word(6.0, 6.0)], loudness)[1] == (6.0, 6.0)


def test_a_word_stuck_to_the_one_before_goes_to_its_sound_after_a_long_quiet():
    loudness = speech_around((2.93, 3.36), (5.9, 6.5))
    given = [word(2.93, 3.25, "well."), word(3.25, 4.33, "That"), word(6.06, 6.26, "is")]
    assert times_of(given, loudness) == [(2.93, 3.25), (5.9, 6.06), (6.06, 6.26)]


@pytest.mark.parametrize("sounds, given", [
    # its own sound is long enough to be it, whatever comes before the next word
    ([(3.0, 3.9), (6.0, 6.6)], [word(3.0, 3.4), word(3.4, 4.4), word(6.2, 6.6)]),
    # a short last word before a pause: the next word starts where its sound does
    ([(3.0, 3.5), (6.0, 6.6)], [word(3.0, 3.4), word(3.4, 3.6), word(6.0, 6.6)]),
    # a short quiet after it
    ([(3.0, 3.5), (3.9, 4.6)], [word(3.0, 3.4), word(3.4, 3.8), word(4.1, 4.6)]),
    # not touching the word before
    ([(3.0, 3.4), (3.6, 3.7), (6.0, 6.6)], [word(3.0, 3.4), word(3.6, 4.6), word(6.2, 6.6)]),
], ids=["long run", "no other sound", "short quiet", "apart"])
def test_other_words_are_not_moved_to_the_sound_before_the_next(sounds, given):
    assert times_of(given, speech_around(*sounds))[1][0] == given[1]["start"]


# ---------------------------------------------------------------- words with almost no length

def spans(words):
    return [(w["start"], w["end"]) for w in words]


def spread(*given, seconds=10.0):
    words = [word(a, b, str(i)) for i, (a, b) in enumerate(given)]
    got = transcribe.spread(words, seconds)
    assert [w["text"] for w in got] == [w["text"] for w in words]
    mids = [(a + b) / 2 for a, b in spans(got)]
    assert all(0 <= a < b <= seconds for a, b in spans(got))
    assert all(a[1] <= b[0] for a, b in zip(spans(got), spans(got)[1:]))
    assert len(set(mids)) == len(mids) and mids == sorted(mids)
    return spans(got)


def test_words_that_are_long_enough_are_not_moved():
    assert spread((0.0, 0.4), (0.4, 0.45), (2.0, 3.0)) == [(0.0, 0.4), (0.4, 0.45), (2.0, 3.0)]


def test_a_word_with_no_length_is_given_fifty_milliseconds():
    assert spread((1.0, 1.0), (2.0, 2.5)) == [(1.0, 1.05), (2.0, 2.5)]
    assert spread((1.0, 1.0), (1.0, 1.5)) == [(1.0, 1.05), (1.05, 1.5)]          # the next word makes room


def test_several_in_a_row_follow_one_another():
    assert spread((1.0, 1.0), (1.0, 1.0), (1.0, 1.0), (1.0, 2.0)) == [(1.0, 1.05), (1.05, 1.1), (1.1, 1.15), (1.15, 2.0)]


def test_at_the_end_of_the_clip_they_make_room_backwards():
    assert spread((9.0, 10.0), (10.0, 10.0), (10.0, 10.0)) == [(9.0, 9.9), (9.9, 9.95), (9.95, 10.0)]


def test_times_past_the_end_and_overlaps_are_put_right():
    assert spread((0.0, 1.0), (0.5, 1.5), (9.5, 12.0)) == [(0.0, 1.0), (1.0, 1.5), (9.5, 10.0)]


def test_a_clip_too_short_for_them_all_shares_out_what_there_is():
    spread(*[(0.0, 0.0)] * 5, seconds=0.1)


def test_words_are_spread_in_the_transcript(tmp_path):
    clip = make_clip(tmp_path / "a.mp4")
    got = transcribe.ensure(tmp_path, [clip], "en", heard((2.0, 2.0, "so"), (2.0, 2.0, "yes")), quiet)["a.mp4"]
    assert spans(got["words"]) == [(1.9, 1.95), (1.95, 2.0)]


# ---------------------------------------------------------------- who is speaking

def labeller(monkeypatch, fail=None):
    """Stands in for speaker detection; remembers what it was asked."""
    calls = []

    def label(sound, words, count):
        calls.append((sound.exists(), spans(words), count))
        if fail:
            raise RuntimeError(fail)
        return [{**w, "speaker": f"Speaker {i + 1}"} for i, w in enumerate(words)]

    monkeypatch.setattr(speakers, "label", label)
    return calls


def test_a_new_transcript_names_the_speakers_after_the_words_are_spread(tmp_path, monkeypatch):
    calls, said = labeller(monkeypatch), []
    clip = make_clip(tmp_path / "a.mp4")
    transcribe.ensure(tmp_path, [clip], "en", heard((0.5, 0.5, "so"), (1.0, 1.5, "yes")), said.append, speakers=3)
    assert [w["speaker"] for w in saved(tmp_path, "a.mp4")["words"]] == ["Speaker 1", "Speaker 2"]
    assert calls == [(True, [(0.5, 0.55), (1.0, 1.5)], 3)]
    assert said == ["Transcribing 1 of 1: a.mp4", "Finding who is speaking in a.mp4"]


def test_an_existing_transcript_is_never_relabelled(tmp_path, monkeypatch):
    clip = make_clip(tmp_path / "a.mp4")
    transcribe.ensure(tmp_path, [clip], "en", heard((0.0, 0.5, "Hello")), quiet)
    path = tmp_path / "transcripts" / "a.mp4.json"
    before, calls = path.read_bytes(), labeller(monkeypatch)
    transcribe.ensure(tmp_path, [clip], "en", heard(), quiet, speakers=2)
    assert path.read_bytes() == before and calls == []


@pytest.mark.parametrize("count, spoken", [(1, ((0.0, 0.5, "Hello"),)), (None, ())])
def test_no_detection_when_it_is_off_or_nothing_was_said(tmp_path, monkeypatch, count, spoken):
    calls, said = labeller(monkeypatch), []
    transcribe.ensure(tmp_path, [make_clip(tmp_path / "a.mp4")], "en", heard(*spoken), said.append, speakers=count)
    assert calls == [] and said == ["Transcribing 1 of 1: a.mp4"]


def test_a_failed_detection_keeps_the_transcript_and_says_so(tmp_path, monkeypatch):
    labeller(monkeypatch, fail="Traceback...\nwrong checksum")
    said = []
    transcribe.ensure(tmp_path, [make_clip(tmp_path / "a.mp4")], "en", heard((0.0, 0.5, "Hello")), said.append)
    assert saved(tmp_path, "a.mp4")["words"] == [word(0.0, 0.5, "Hello")]
    assert said[-1] == ("Note: a.mp4 has no speaker names: wrong checksum. "
                        "To try again, delete transcripts/a.mp4.json")


# ---------------------------------------------------------------- one file per clip

def test_a_transcript_holds_the_words_and_twenty_peaks_a_second(tmp_path):
    clip = make_clip(tmp_path / "a.mp4", "aevalsrc=0.5*sin(1884*t)*gt(t\\,1):d=2")
    said = []
    got = transcribe.ensure(tmp_path, [clip], "en", heard((1.0, 1.5, "Hello")), said.append)
    data = saved(tmp_path, "a.mp4")
    assert got == {"a.mp4": data}
    assert {k: data[k] for k in ("version", "clip", "size", "language")} == {
        "version": 1, "clip": "a.mp4", "size": clip.stat().st_size, "language": "en"}
    assert data["words"] == [word(1.0, 1.5, "Hello")]
    assert len(data["peaks"]) == pytest.approx(40, abs=1)
    assert max(data["peaks"][:18]) <= 2 and min(data["peaks"][22:38]) >= 90 and max(data["peaks"]) == 100
    assert said == ["Transcribing 1 of 1: a.mp4", "Finding who is speaking in a.mp4"]


def test_a_transcript_is_made_once_and_the_users_corrections_survive(tmp_path):
    clips = [make_clip(tmp_path / "a.mp4"), make_clip(tmp_path / "b.mp4")]
    transcribe.ensure(tmp_path, clips[:1], None, heard((0.0, 0.5, "Helo")), quiet)
    path = tmp_path / "transcripts" / "a.mp4.json"
    path.write_text(path.read_text().replace("Helo", "Hello"))
    listen, said = heard((0.0, 0.5, "Helo")), []
    got = transcribe.ensure(tmp_path, clips, None, listen, said.append)
    assert got["a.mp4"]["words"][0]["text"] == "Hello" and "Hello" in path.read_text()
    assert len(listen.calls) == 1 and said == ["Transcribing 1 of 1: b.mp4", "Finding who is speaking in b.mp4"]


def test_a_changed_clip_is_transcribed_again(tmp_path):
    clip = make_clip(tmp_path / "a.mp4")
    transcribe.ensure(tmp_path, [clip], None, heard((0.0, 0.5, "old")), quiet)
    make_clip(clip, "sine=frequency=900:duration=1")
    assert transcribe.load(tmp_path, "a.mp4") is None
    transcribe.ensure(tmp_path, [clip], None, heard((0.0, 0.5, "new")), quiet)
    assert transcribe.load(tmp_path, "a.mp4")["words"][0]["text"] == "new"


def test_an_empty_transcript_is_made_again_when_the_language_is_set(tmp_path):
    clip = make_clip(tmp_path / "a.mp4")
    transcribe.ensure(tmp_path, [clip], None, heard(), quiet)                       # Whisper was unsure: no words
    got = transcribe.ensure(tmp_path, [clip], "fr", heard((0.0, 0.5, "Bonjour")), quiet)["a.mp4"]
    assert got["words"][0]["text"] == "Bonjour" and got["language"] == "fr"


def test_the_language_whisper_heard_is_recorded_when_none_is_chosen(tmp_path):
    clip = make_clip(tmp_path / "a.mp4")
    listen = heard((0.0, 0.5, "Ecke"))
    got = transcribe.ensure(tmp_path, [clip], None, lambda wav: [{**s, "language": "de"} for s in listen(wav)], quiet)
    assert got["a.mp4"]["language"] == "de"


def test_each_segment_says_which_language_was_heard(monkeypatch):
    class Model:
        def transcribe(self, *_, **__):
            segment = SimpleNamespace(start=0.0, end=1.0, text="Ecke", words=[], no_speech_prob=0, avg_logprob=0,
                                      compression_ratio=1)
            return [segment], SimpleNamespace(language="de", language_probability=0.9)

    monkeypatch.setattr(models, "whisper", lambda name: Model())
    assert captions.whisper_segments(Path("a.wav"), "small", None)[0]["language"] == "de"


def whisper_writing(monkeypatch, label, **texts):
    """A stand-in for Whisper that takes everything for `label` and writes the text of the language it is asked for."""
    asked = []

    class Model:
        def transcribe(self, *_, language=None, **__):
            asked.append(language)
            words = [SimpleNamespace(start=n * 0.3, end=n * 0.3 + 0.2, word=f" {word}")
                     for n, word in enumerate(texts[language or label].split())]
            segment = SimpleNamespace(start=0.0, end=9.0, text=texts[language or label], words=words, no_speech_prob=0,
                                      avg_logprob=0, compression_ratio=1)
            return [segment], SimpleNamespace(language=language or label, language_probability=0.9)

    monkeypatch.setattr(models, "whisper", lambda name: Model())
    return asked


def test_english_with_an_accent_is_heard_again_as_english(monkeypatch):
    """Whisper names the language by the sound of it, though the words it writes down are English."""
    asked = whisper_writing(monkeypatch, "sw", sw="In May we saw the buff of a new idea, and this is what we do with it.",
                            en="In May we saw the birth of a new idea and this is what we do with it.")
    [segment] = captions.whisper_segments(Path("a.wav"), "small", None)
    assert asked == [None, "en"]
    assert segment["language"] == "en" and "birth" in segment["text"]


def test_two_languages_mixed_are_left_as_they_were_heard(monkeypatch):
    """Asked for English, Whisper would translate the other one."""
    mixed = "So this is what I use every day. Yung camera ko, it is the old one, tapos yung mic, that is from my kapatid."
    asked = whisper_writing(monkeypatch, "tl", tl=mixed, en="So this is what I use every day. My camera is the old one, "
                                                            "and then the microphone was given to me by a sister of mine.")
    [segment] = captions.whisper_segments(Path("a.wav"), "small", None)
    assert asked == [None, "en"]
    assert segment["language"] == "tl" and segment["text"] == mixed


@pytest.mark.parametrize("chosen, label, text", [
    (None, "es", "Hoy te voy a mostrar cómo he hecho mi negocio en casa."),        # another language
    (None, "en", "So this is what we do when we have a new idea."),               # English, and known to be
    ("tl", "tl", "So this is what we do when we have a new idea."),               # the user has said which it is
])
def test_nothing_is_heard_twice_without_a_reason(monkeypatch, chosen, label, text):
    asked = whisper_writing(monkeypatch, label, **{label: text})
    assert captions.whisper_segments(Path("a.wav"), "small", chosen)[0]["language"] == label
    assert asked == [chosen]


def test_a_transcript_with_words_is_kept_when_the_language_changes(tmp_path):
    clip = make_clip(tmp_path / "a.mp4")
    transcribe.ensure(tmp_path, [clip], None, heard((0.0, 0.5, "Hello")), quiet)
    listen = heard((0.0, 0.5, "Bonjour"))
    got = transcribe.ensure(tmp_path, [clip], "fr", listen, quiet)["a.mp4"]
    assert got["words"][0]["text"] == "Hello" and listen.calls == []


def test_a_clip_with_no_speech_is_not_transcribed_on_every_run(tmp_path):
    clip = make_clip(tmp_path / "a.mp4")
    listen = heard()
    for language in (None, None, "fr", "fr", "fr"):
        transcribe.ensure(tmp_path, [clip], language, listen, quiet)
    assert len(listen.calls) == 2                                                    # once, and once for the new language


@pytest.mark.parametrize("sound", ["sine=frequency=300:duration=2", ""])
def test_a_clip_without_speech_gets_an_empty_word_list(tmp_path, sound):
    clip = make_clip(tmp_path / "a.mp4", sound)
    listen = heard()
    transcribe.ensure(tmp_path, [clip], None, listen, quiet)
    assert saved(tmp_path, "a.mp4")["words"] == []
    assert len(listen.calls) == (1 if sound else 0)          # Whisper is not asked about a clip with no sound


def test_odd_file_names_work(tmp_path):
    names = ["Zoë's take #2.mp4", "b.mp4", "sub/b.mp4"]
    clips = [make_clip(tmp_path / name) for name in names]
    got = transcribe.ensure(tmp_path, clips, None, heard(), quiet)
    assert list(got) == names
    for name in names:
        assert saved(tmp_path, name)["clip"] == name and transcribe.load(tmp_path, name) == got[name]
    assert transcribe.load(tmp_path, "./b.mp4") == got["b.mp4"]
    listen = heard()
    transcribe.ensure(tmp_path, [tmp_path / "sub" / ".." / "b.mp4"], None, listen, quiet)   # the same clip, written another way
    assert listen.calls == []
    alias = tmp_path.parent / f"{tmp_path.name}-alias"
    alias.symlink_to(tmp_path)
    assert list(transcribe.ensure(tmp_path, [alias / "b.mp4"], None, listen, quiet)) == ["b.mp4"]   # a full path through a link
    assert listen.calls == []


@pytest.mark.parametrize("text", ["not json {", "[]", '{"version": 1, "size": 1}'])
def test_a_transcript_that_cannot_be_read_stops_and_is_left_alone(tmp_path, text):
    clip = make_clip(tmp_path / "a.mp4")
    (tmp_path / "transcripts").mkdir()
    path = tmp_path / "transcripts" / "a.mp4.json"
    path.write_text(text)
    assert transcribe.load(tmp_path, "a.mp4") is None
    with pytest.raises(SystemExit, match="transcripts/a.mp4.json can't be read"):
        transcribe.ensure(tmp_path, [clip], None, heard(), quiet)
    assert path.read_text() == text


def test_a_transcripts_folder_that_leads_elsewhere_is_refused(tmp_path):
    folder, elsewhere = tmp_path / "project", tmp_path / "elsewhere"
    elsewhere.mkdir()
    clip = make_clip(folder / "a.mp4")
    (folder / "transcripts").symlink_to(elsewhere)
    with pytest.raises(SystemExit, match="transcripts in the project folder is a link"):
        transcribe.ensure(folder, [clip], None, heard(), quiet)
    assert list(elsewhere.iterdir()) == []


def test_an_interrupted_write_leaves_no_partial_file(tmp_path, monkeypatch):
    clip = make_clip(tmp_path / "a.mp4")

    def interrupted(data, out, **_):
        out.write('{"version": 1, "wor')
        raise KeyboardInterrupt

    monkeypatch.setattr(transcribe.json, "dump", interrupted)
    with pytest.raises(KeyboardInterrupt):
        transcribe.ensure(tmp_path, [clip], None, heard(), quiet)
    assert list((tmp_path / "transcripts").iterdir()) == []


def test_a_clip_whisper_fails_on_is_said_and_the_others_are_still_transcribed(tmp_path):
    clips = [make_clip(tmp_path / "a.mp4"), make_clip(tmp_path / "b.mp4")]
    listen, said = heard(), []

    def fail_first(wav):
        if not said[1:]:
            raise RuntimeError("Whisper failed:\nTraceback...\nValueError: no such language")
        return listen(wav)

    got = transcribe.ensure(tmp_path, clips, "xx", fail_first, said.append)
    assert list(got) == ["b.mp4"] and not (tmp_path / "transcripts" / "a.mp4.json").exists()
    assert "Note: no transcript for a.mp4: ValueError: no such language" in said


@pytest.mark.parametrize("language, prompted", [(None, True), ("en", True), ("fr", False)])
def test_the_filler_prompt_is_only_for_english(monkeypatch, language, prompted):
    asked = []
    monkeypatch.setattr(captions, "make_transcriber", lambda *args: asked.append(args))
    transcribe.whisper(language)
    assert asked == [("small", language, transcribe.FILLERS if prompted else None)]


# ---------------------------------------------------------------- real Whisper

def _model_cached() -> bool:
    return any(Path.home().glob(".cache/huggingface/hub/models--Systran--faster-whisper-small"))


@pytest.mark.skipif(not (shutil.which("say") and _model_cached()), reason="needs macOS say and the cached Whisper model")
def test_real_whisper_keeps_fillers(tmp_path):
    speech = tmp_path / "speech.aiff"
    subprocess.run(["say", "-v", "Samantha", "-o", str(speech), "So, um, I started the company in, uh, twenty nineteen"], check=True)
    clip = tmp_path / "talk.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=gray:s=160x120:r=30:d=8", "-i", str(speech),
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(clip)], check=True, capture_output=True)
    words = transcribe.ensure(tmp_path, [clip], "en", transcribe.whisper("en"), quiet)["talk.mp4"]["words"]
    said = [w["text"].strip(",.…").lower() for w in words]
    assert "um" in said and "uh" in said


@pytest.mark.parametrize("words", [
    '[{"start": 1' + "0" * 400 + ', "end": 2' + "0" * 400 + ', "text": "x"}]',
    '[{"start": 0, "end": Infinity, "text": "x"}]',
    "[" * 100000,
])
def test_a_transcript_with_impossible_times_or_nesting_cannot_be_read(tmp_path, words):
    clip = make_clip(tmp_path / "a.mp4")
    (tmp_path / "transcripts").mkdir()
    path = tmp_path / "transcripts" / "a.mp4.json"
    path.write_text('{"version": 1, "size": %d, "words": %s}' % (clip.stat().st_size, words))
    with pytest.raises(SystemExit, match="transcripts/a.mp4.json can't be read"):
        transcribe.ensure(tmp_path, [clip], None, heard(), quiet)


def test_sides_that_cancel_each_other_out_are_still_listened_to(tmp_path):
    voice = np.round(8000 * np.sin(np.arange(48000) / 20)).astype(np.int16)
    (tmp_path / "in.pcm").write_bytes(np.stack([voice, -voice], axis=1).tobytes())

    loudness, peaks = transcribe._listen_to(tmp_path / "in.pcm", tmp_path / "out.wav")

    with wave.open(str(tmp_path / "out.wav")) as f:
        heard = np.frombuffer(f.readframes(f.getnframes()), np.int16)
    assert np.array_equal(heard, voice) and loudness.min() > -20 and max(peaks) == 100


@pytest.mark.parametrize("written, name", json.loads((Path(__file__).parent / "clip_names.json").read_text(encoding="utf-8"))["cases"])
def test_names_a_clip_as_the_app_does(tmp_path, written, name):
    if name is None:
        with pytest.raises(ValueError):
            transcribe.clip_name(tmp_path, tmp_path / written)
    else:
        assert transcribe.clip_name(tmp_path, tmp_path / written) == name
