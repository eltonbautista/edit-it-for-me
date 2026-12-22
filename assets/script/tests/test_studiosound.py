import os
import shutil
import signal
import subprocess
import sys
import time
import tracemalloc
import wave
from pathlib import Path

import numpy as np
import pytest

import models
import studiosound
from studiosound import RATE, clean

SCRIPT_DIR = Path(__file__).resolve().parents[1]

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


def raw_file(path: Path, left: np.ndarray, right: np.ndarray = None) -> Path:
    """Sound as clip_sound keeps it: s16le stereo 48 kHz. Takes -1..1."""
    both = np.stack([left, left if right is None else right], axis=1)
    np.round(np.clip(both, -1, 1) * 32767).astype(np.int16).tofile(path)
    return path


def sides(path: Path):
    got = np.fromfile(path, np.int16).reshape(-1, 2) / 32768
    return got[:, 0], got[:, 1]


def tone(n: int, hz: float = 440, level: float = 0.05) -> np.ndarray:
    return level * np.sin(2 * np.pi * hz * np.arange(n) / RATE)


def left_over(folder: Path, output: str = "out.pcm"):
    return sorted(p.name for p in folder.iterdir() if p.name.startswith(output.split(".")[0]))


# ---------------------------------------------------------------- the pieces, without the model

def steps(sound: np.ndarray) -> np.ndarray:
    """A stand-in for the model that changes nothing, and like it gives back whole 10 ms steps only."""
    return sound[:len(sound) // 480 * 480]


@pytest.mark.parametrize("n", [1, 100, 24000, RATE * 60, RATE * 60 + 1, RATE * 119 + 7, RATE * 130 + 123])
def test_every_sample_stays_where_it_was_whatever_the_length(tmp_path, n):
    voice = np.random.default_rng(1).uniform(-0.5, 0.5, n)
    raw = raw_file(tmp_path / "in.pcm", voice)

    studiosound.denoise(raw, tmp_path / "out.f32", steps)

    got = np.fromfile(tmp_path / "out.f32", np.float32)
    assert len(got) == n
    assert np.abs(got - np.fromfile(raw, np.int16)[::2] / 32768).max() < 1e-6


def test_pieces_are_faded_into_each_other(tmp_path):
    raw = raw_file(tmp_path / "in.pcm", np.zeros(RATE * 130))
    calls = []

    def level(sound):   # each piece comes back at its own level, as a model might differ at a piece's edge
        calls.append(len(sound))
        return np.full(len(sound), 0.2 * len(calls), np.float32)

    studiosound.denoise(raw, tmp_path / "out.f32", level)

    got = np.fromfile(tmp_path / "out.f32", np.float32)
    assert len(calls) == 3 and max(calls) <= RATE * 60 + studiosound.TAIL
    assert np.abs(np.diff(got)).max() < 0.2 / (RATE - 1) * 1.01


def test_the_two_sides_are_mixed_into_one(tmp_path):
    a, b = tone(RATE, 300), tone(RATE, 700)
    studiosound.denoise(raw_file(tmp_path / "in.pcm", a, b), tmp_path / "out.f32", steps)
    assert np.abs(np.fromfile(tmp_path / "out.f32", np.float32) - (a + b) / 2).max() < 1e-4


def test_a_little_of_the_original_is_kept(tmp_path):
    a = tone(RATE)
    studiosound.denoise(raw_file(tmp_path / "in.pcm", a), tmp_path / "out.f32", np.zeros_like)
    assert np.abs(np.fromfile(tmp_path / "out.f32", np.float32) - 0.05 * a).max() < 1e-4


def test_a_long_clip_is_never_all_in_memory(tmp_path):
    raw = tmp_path / "in.pcm"
    with open(raw, "wb") as f:
        f.truncate(RATE * 600 * 4)   # ten minutes: 115 MB as it stands, 230 MB as numbers
    tracemalloc.start()
    try:
        studiosound.denoise(raw, tmp_path / "out.f32", steps)
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert peak < 80e6
    assert (tmp_path / "out.f32").stat().st_size == RATE * 600 * 4


# ---------------------------------------------------------------- the child process

def child(monkeypatch, tmp_path, code):
    """Puts `code` where the cleaning child is, so no model is needed."""
    script = tmp_path / "child.py"
    script.write_text(code)
    monkeypatch.setattr(studiosound, "CHILD", script)
    monkeypatch.setattr(studiosound.importlib.util, "find_spec", lambda name: object())
    monkeypatch.setattr(models, "fetch", lambda name: tmp_path / name)


def test_no_sound_stays_no_sound_without_a_model(tmp_path, monkeypatch):
    monkeypatch.setattr(models, "fetch", lambda name: pytest.fail("fetched"))
    (tmp_path / "in.pcm").write_bytes(b"")
    clean(tmp_path / "in.pcm", tmp_path / "out.pcm")
    assert (tmp_path / "out.pcm").read_bytes() == b""


def test_without_sherpa_onnx_it_says_how_to_install_it(tmp_path, monkeypatch):
    monkeypatch.setattr(studiosound.importlib.util, "find_spec", lambda name: None)
    monkeypatch.setattr(models, "fetch", lambda name: pytest.fail("fetched"))
    with pytest.raises(RuntimeError, match="sherpa-onnx is not installed"):
        clean(raw_file(tmp_path / "in.pcm", tone(100)), tmp_path / "out.pcm")
    assert left_over(tmp_path) == []


def test_a_model_that_cannot_be_downloaded_says_so(tmp_path, monkeypatch):
    monkeypatch.setattr(studiosound.importlib.util, "find_spec", lambda name: object())
    monkeypatch.setattr(models, "CACHE", tmp_path / "empty")
    with pytest.raises(RuntimeError, match="could not download"):
        clean(raw_file(tmp_path / "in.pcm", tone(100)), tmp_path / "out.pcm")
    assert left_over(tmp_path) == []


@pytest.mark.parametrize("code, reason", [("import sys\nsys.exit('ValueError: broken model')", "broken model"),
                                          ("import os\nos._exit(9)", "code 9")])
def test_a_failed_cleaning_says_why_and_leaves_nothing_that_looks_finished(tmp_path, monkeypatch, code, reason):
    child(monkeypatch, tmp_path, code)
    with pytest.raises(RuntimeError, match=reason):
        clean(raw_file(tmp_path / "in.pcm", tone(100)), tmp_path / "out.pcm")
    assert left_over(tmp_path) == []


def test_ctrl_c_stops_the_child_and_leaves_no_file(tmp_path):
    started = tmp_path / "pid"
    raw_file(tmp_path / "in.pcm", tone(100))
    (tmp_path / "child.py").write_text(
        "import os, signal, time\nsignal.signal(signal.SIGINT, signal.SIG_IGN)\n"   # native code does not stop for it
        f"open({str(started)!r}, 'w').write(str(os.getpid()))\ntime.sleep(60)\n")
    (tmp_path / "parent.py").write_text(
        f"import sys\nsys.path.insert(0, {str(SCRIPT_DIR)!r})\nfrom pathlib import Path\nimport models, studiosound\n"
        f"studiosound.CHILD = Path({str(tmp_path / 'child.py')!r})\n"
        "studiosound.importlib.util.find_spec = lambda name: object()\nmodels.fetch = lambda name: Path(name)\n"
        f"studiosound.clean(Path({str(tmp_path / 'in.pcm')!r}), Path({str(tmp_path / 'out.pcm')!r}))\n")
    parent = subprocess.Popen([sys.executable, str(tmp_path / "parent.py")], stderr=subprocess.DEVNULL)
    pid = None
    try:
        for _ in range(200):
            if started.exists() and started.read_text():
                pid = int(started.read_text())
                break
            time.sleep(0.05)
        assert pid, "the child never started"
        parent.send_signal(signal.SIGINT)
        parent.wait(timeout=10)
        with pytest.raises(ProcessLookupError):
            os.kill(pid, 0)
        assert left_over(tmp_path) == []
    finally:
        parent.kill()
        if pid:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass


# ---------------------------------------------------------------- the level, with a child that only mixes the sides

MIXES = f"""import sys
sys.path.insert(0, {str(SCRIPT_DIR)!r})
from pathlib import Path
import studiosound
studiosound.denoise(Path(sys.argv[1]), Path(sys.argv[2]), lambda sound: sound[:len(sound) // 480 * 480])
"""


def loudness(path: Path) -> float:
    """Integrated loudness of a clip_sound file, in LUFS."""
    report = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-f", "s16le", "-ar", str(RATE), "-ac", "2", "-i", str(path),
                             "-af", "ebur128=framelog=quiet", "-f", "null", "-"], capture_output=True, text=True, check=True).stderr
    return float(report.rsplit("I:", 1)[1].split()[0])


@pytest.mark.parametrize("level", [0.01, 0.2, 0.99], ids=["quiet", "normal", "loud"])
@pytest.mark.parametrize("one_side", [False, True], ids=["both sides", "one side"])
def test_the_voice_comes_out_as_loud_as_it_went_in(tmp_path, monkeypatch, level, one_side):
    child(monkeypatch, tmp_path, MIXES)
    voice = tone(RATE * 6, 300, level) * np.where(np.arange(RATE * 6) // RATE % 2, 1.0, 0.3)   # loud and soft by turns
    raw = raw_file(tmp_path / "in.pcm", voice, np.zeros(len(voice)) if one_side else None)

    clean(raw, tmp_path / "out.pcm")

    assert loudness(tmp_path / "out.pcm") == pytest.approx(loudness(raw), abs=1.5)
    assert np.abs(sides(tmp_path / "out.pcm")[0]).max() < 0.999


@pytest.mark.parametrize("n", [1, 700, RATE * 2])
def test_digital_silence_stays_silent(tmp_path, monkeypatch, n):
    child(monkeypatch, tmp_path, MIXES)
    clean(raw_file(tmp_path / "in.pcm", np.zeros(n)), tmp_path / "out.pcm")
    got = sides(tmp_path / "out.pcm")[0]
    assert len(got) == n and not got.any()


# ---------------------------------------------------------------- the real model

needs_model = pytest.mark.skipif(not (models.where("denoiser").exists() and shutil.which("say")),
                                 reason="needs macOS say and the cached Studio Sound model")


def said(tmp_path: Path, voice: str, line: str) -> np.ndarray:
    path = tmp_path / "said.wav"
    subprocess.run(["say", "-v", voice, "-o", str(path), "--data-format=LEI16@48000", line], check=True)
    with wave.open(str(path)) as w:
        return np.frombuffer(w.readframes(w.getnframes()), np.int16) / 32768


def pink(n: int, level: float) -> np.ndarray:
    spectrum = np.fft.rfft(np.random.default_rng(3).standard_normal(n))
    noise = np.fft.irfft(spectrum / np.sqrt(np.arange(len(spectrum)) + 1), n)
    return noise * level / noise.std()


def db(sound: np.ndarray) -> float:
    return 10 * np.log10(np.mean(np.square(sound)) + 1e-20)


def band(sound: np.ndarray, low: int, high: int = RATE) -> float:
    """The energy between two pitches, in dB."""
    power = np.abs(np.fft.rfft(sound)) ** 2
    pitch = np.fft.rfftfreq(len(sound), 1 / RATE)
    return 10 * np.log10(power[(pitch >= low) & (pitch < high)].sum())


def lag(a: np.ndarray, b: np.ndarray, most: int = RATE // 10) -> int:
    """How many samples later `b` is than `a`."""
    size = 1 << int(np.ceil(np.log2(len(a) + len(b))))
    match = np.fft.irfft(np.fft.rfft(b, size) * np.conj(np.fft.rfft(a, size)), size)
    return int(np.argmax(np.concatenate([match[-most:], match[:most + 1]]))) - most


@needs_model
@pytest.mark.parametrize("peak", [0.07, None, 0.99], ids=["quiet", "as said", "loud"])
@pytest.mark.parametrize("speaker", ["Samantha", "Daniel"])
def test_noise_goes_and_the_voice_keeps_its_place_level_and_tone(tmp_path, speaker, peak):
    lines = ["Thank you for coming in today.", "She sells six sea shells, and Sam sees the sunset.", "What did you make first?"]
    gap = np.zeros(RATE * 3 // 2)
    parts = [gap]
    for line in lines:
        parts += [said(tmp_path, speaker, line), gap]
    voice = np.concatenate(parts)
    noise = pink(len(voice), 0.01)
    if peak:
        scale = peak / np.abs(voice).max()
        voice, noise = voice * scale, noise * scale
    noisy = voice + noise
    raw = raw_file(tmp_path / "in.pcm", noisy)

    clean(raw, tmp_path / "out.pcm")

    got, right = sides(tmp_path / "out.pcm")
    assert len(got) == len(voice) and np.array_equal(got, right)
    assert abs(lag(voice, got)) < 0.002 * RATE
    at = 0
    for part in parts:
        if part is gap:
            middle = slice(at + RATE // 5, at + len(gap) - RATE // 5)
            assert db(noisy[middle]) - db(got[middle]) >= 18
        at += len(part)
    assert loudness(tmp_path / "out.pcm") == pytest.approx(loudness(raw), abs=1.5)
    assert np.abs(got).max() < 0.999
    # against the voice before any noise or filters: not sharper, and "s" not dulled
    assert band(got, 8000) == pytest.approx(band(voice, 8000), abs=3)
    assert -1.5 < band(got, 4000, 8000) - band(voice, 4000, 8000) < 3


@needs_model
def test_a_long_clip_has_no_jump_where_its_pieces_meet(tmp_path):
    n = RATE * 130
    voice = said(tmp_path, "Samantha", "We began in a small garage with two chairs and one very old computer.")
    speech = np.tile(voice, n // len(voice) + 1)[:n]

    clean(raw_file(tmp_path / "in.pcm", speech + pink(n, 0.01)), tmp_path / "out.pcm")

    got = sides(tmp_path / "out.pcm")[0]
    assert len(got) == n
    for edge in (59, 60, 118, 119):   # where a piece starts and where the one before it ends
        second = slice(edge * RATE - RATE // 2, edge * RATE + RATE // 2)
        assert abs(lag(speech[second], got[second], 480)) < 0.002 * RATE
        at_edge = np.abs(np.diff(got[edge * RATE - 48:edge * RATE + 48])).max()
        assert at_edge <= np.abs(np.diff(got[second])).max()


@needs_model
def test_two_voices_on_two_sides_are_both_still_there(tmp_path):
    a = said(tmp_path, "Samantha", "Can you tell me how the company started?")
    b = said(tmp_path, "Daniel", "We began in a small garage with two chairs.")
    left = np.concatenate([a, np.zeros(len(b))])
    right = np.concatenate([np.zeros(len(a)), b])

    clean(raw_file(tmp_path / "in.pcm", left, right), tmp_path / "out.pcm")

    got = sides(tmp_path / "out.pcm")[0]
    assert db(got[:len(a)]) > -40 and db(got[len(a):]) > -40


@needs_model
@pytest.mark.parametrize("sound", [np.zeros(RATE * 2), tone(1, level=0.5), tone(700, level=0.5)], ids=["silence", "1", "700"])
def test_silence_and_a_scrap_of_sound_keep_their_length(tmp_path, sound):
    clean(raw_file(tmp_path / "in.pcm", sound), tmp_path / "out.pcm")
    got = sides(tmp_path / "out.pcm")[0]
    assert len(got) == len(sound) and (sound.any() or not got.any())


@needs_model
def test_full_scale_sound_does_not_clip(tmp_path):
    loud = np.sign(tone(RATE * 2, 150, 1.0))
    clean(raw_file(tmp_path / "in.pcm", loud), tmp_path / "out.pcm")
    assert np.abs(sides(tmp_path / "out.pcm")[0]).max() < 0.999


# ---------------------------------------------------------------- sides that cancel each other out

@pytest.mark.parametrize("other", [-1.0, -0.8], ids=["inverted", "inverted and quieter"])
def test_sides_that_cancel_each_other_out_are_heard_by_the_louder_one(tmp_path, other):
    a = tone(RATE * 130)
    studiosound.denoise(raw_file(tmp_path / "in.pcm", a, other * a), tmp_path / "out.f32", steps)
    assert np.abs(np.fromfile(tmp_path / "out.f32", np.float32) - a).max() < 1e-4


def test_a_cancelling_recording_comes_out_as_loud_as_it_went_in(tmp_path, monkeypatch):
    child(monkeypatch, tmp_path, MIXES)
    a = tone(RATE * 4, level=0.2)
    raw = raw_file(tmp_path / "in.pcm", a, -a)
    clean(raw, tmp_path / "out.pcm")
    left, right = sides(tmp_path / "out.pcm")
    assert np.array_equal(left, right) and np.abs(left).max() > 0.1
    assert loudness(tmp_path / "out.pcm") == pytest.approx(loudness(raw), abs=1)
