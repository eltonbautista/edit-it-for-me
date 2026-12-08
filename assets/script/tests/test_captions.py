import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import captions  # noqa: E402
from captions import Caption, Word  # noqa: E402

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


# ---------------------------------------------------------------- caption text

def test_short_text_stays_on_one_line_and_longer_text_splits_in_two_balanced_lines():
    assert captions.wrap("Hello there") == ["Hello there"]
    lines = captions.wrap("We slip into the dark tunnel under the gate")
    assert len(lines) == 2 and abs(len(lines[0]) - len(lines[1])) <= 8


def w(text, start, end):
    return Word(start, end, text)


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
        assert c.end - c.start <= captions.MAX_SECONDS + 0.01
        assert len(c.text) <= captions.MAX_CHARS * captions.MAX_LINES


def test_nothing_in_nothing_out():
    assert captions.group_words([]) == []


# ---------------------------------------------------------------- drawing

def test_a_caption_image_is_transparent_with_white_text_inside_the_picture_width(tmp_path):
    img = captions.render_png("We slip into the dark tunnel", tmp_path / "c.png", 1080)
    assert img.mode == "RGBA" and img.width <= 1080 and (tmp_path / "c.png").exists()
    alpha = np.array(img)[:, :, 3]
    assert alpha[0, 0] == 0 and alpha.max() == 255
    rgb = np.array(img)[:, :, :3][alpha == 255]
    assert (rgb.min(axis=1) > 240).any()   # white text pixels
    assert (rgb.max(axis=1) < 15).any()    # and the dark outline


@pytest.fixture(scope="module")
def plain_video(tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("cap") / "plain.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x303030:s=360x640:d=4:r=30",
                    "-f", "lavfi", "-i", "sine=frequency=300:duration=4", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-shortest", str(path)], check=True, capture_output=True)
    return path


def frame(path: Path, t: float) -> np.ndarray:
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(t), "-i", str(path), "-frames:v", "1", "-f", "rawvideo",
                          "-pix_fmt", "gray", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(640, 360)


@needs_ffmpeg
def test_captions_appear_only_while_they_are_spoken_and_in_the_lower_part(tmp_path, plain_video):
    out = tmp_path / "out.mp4"
    captions.burn(plain_video, [Caption(1.0, 2.5, "Hello there")], out, (360, 640))
    during, before, after = frame(out, 1.7), frame(out, 0.5), frame(out, 3.3)
    assert (during > 200).sum() > 200                       # white text pixels
    assert (before > 200).sum() == 0 and (after > 200).sum() == 0
    ys = np.where((during > 200).any(axis=1))[0]
    assert ys.min() > 640 * 0.55 and ys.max() < 640 * 0.9   # in the lower part, clear of the very bottom


@needs_ffmpeg
def test_the_sound_and_length_are_untouched(tmp_path, plain_video):
    out = tmp_path / "out.mp4"
    captions.burn(plain_video, [Caption(0.5, 1.5, "One"), Caption(2.0, 3.0, "Two")], out, (360, 640))
    dur = lambda p, s: float(subprocess.run(["ffprobe", "-v", "error", "-select_streams", s, "-show_entries", "stream=duration",
                                            "-of", "csv=p=0", str(p)], capture_output=True, text=True).stdout)
    assert abs(dur(out, "v") - 4.0) < 0.15 and abs(dur(out, "a") - dur(plain_video, "a")) < 0.1


@needs_ffmpeg
def test_with_no_captions_the_video_is_copied_as_is(tmp_path, plain_video):
    out = tmp_path / "out.mp4"
    captions.burn(plain_video, [], out, (360, 640))
    assert out.read_bytes() == plain_video.read_bytes()


@needs_ffmpeg
def test_more_captions_than_one_pass_holds_all_still_appear(tmp_path, plain_video, monkeypatch):
    monkeypatch.setattr(captions, "BATCH", 2)
    out = tmp_path / "out.mp4"
    caps = [Caption(0.2 + i * 0.7, 0.8 + i * 0.7, f"Line {i}") for i in range(5)]
    captions.burn(plain_video, caps, out, (360, 640))
    for c in caps:
        assert (frame(out, (c.start + c.end) / 2) > 200).sum() > 100


@needs_ffmpeg
def test_the_whole_chain_with_a_stand_in_transcriber_drops_noise_and_keeps_speech(tmp_path, plain_video):
    def transcribe(_):
        return [seg("We slip into the tunnel.", words=[{"start": 0.5, "end": 1.0, "word": " We"},
                                                      {"start": 1.0, "end": 1.6, "word": " slip"},
                                                      {"start": 1.6, "end": 2.4, "word": " into"},
                                                      {"start": 2.4, "end": 3.0, "word": " the"},
                                                      {"start": 3.0, "end": 3.5, "word": " tunnel."}]),
                seg("ඓ අකායකස 작은 කිරැවහ", start=0.1, end=0.4)]
    got = captions.caption_video(plain_video, tmp_path / "out.mp4", (360, 640), transcribe)
    assert [c.text for c in got][0].startswith("We slip")
    assert all("ඓ" not in c.text for c in got)


# ---------------------------------------------------------------- real Whisper

def _model_cached() -> bool:
    return any(Path.home().glob(".cache/huggingface/hub/models--Systran--faster-whisper-small"))


@needs_ffmpeg
@pytest.mark.skipif(not (shutil.which("say") and _model_cached()), reason="needs macOS say and the cached Whisper model")
def test_real_whisper_captions_real_speech_and_nothing_for_a_hum(tmp_path, plain_video):
    speech = tmp_path / "speech.aiff"
    subprocess.run(["say", "-v", "Samantha", "-o", str(speech), "We slip into the dark tunnel and paddle toward the light."], check=True)
    video = tmp_path / "talk.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x303030:s=360x640:d=6:r=30", "-i", str(speech),
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(video)], check=True, capture_output=True)
    heard = captions.caption_video(video, tmp_path / "talk_c.mp4", (360, 640), captions.make_transcriber("small", "en"))
    text = " ".join(c.text for c in heard).lower()
    assert "tunnel" in text and "light" in text
    hum = captions.caption_video(plain_video, tmp_path / "hum_c.mp4", (360, 640), captions.make_transcriber("small", None))
    assert hum == []
