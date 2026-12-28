import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

import models
import speakers

SCRIPT_DIR = Path(__file__).resolve().parents[1]


def words(*spans):
    return [{"start": a, "end": b, "text": "hm", "speaker": None} for a, b in spans]


def names(got):
    return [w["speaker"] for w in got]


def test_a_word_takes_the_turn_it_overlaps_most():
    got = speakers.assign(words((0.0, 1.0), (1.8, 2.6)), [(0.0, 2.0, 0), (2.0, 4.0, 1)])
    assert names(got) == ["Speaker 1", "Speaker 2"]


def test_a_word_outside_every_turn_takes_the_nearest():
    got = speakers.assign(words((0.0, 0.2), (2.0, 2.2), (2.7, 2.9), (9.0, 9.5)), [(0.5, 1.5, 0), (3.0, 4.0, 1)])
    assert names(got) == ["Speaker 1", "Speaker 1", "Speaker 2", "Speaker 2"]


def test_names_go_in_order_of_appearance_not_of_the_detectors_numbers():
    got = speakers.assign(words((0, 1), (2, 3), (4, 5), (6, 7)), [(0, 1, 7), (2, 3, 2), (4, 5, 7), (6, 7, 0)])
    assert names(got) == ["Speaker 1", "Speaker 2", "Speaker 1", "Speaker 3"]


@pytest.mark.parametrize("turns", [[], [(0, 5, 3), (5, 9, 3)]])
def test_one_speaker_is_left_without_a_name(turns):
    assert names(speakers.assign(words((0, 1), (6, 7)), turns)) == [None, None]


def test_assigning_leaves_the_words_given_alone():
    given = words((0, 1), (2, 3))
    speakers.assign(given, [(0, 1, 0), (2, 3, 1)])
    assert names(given) == [None, None]


@pytest.mark.parametrize("count, spoken", [(1, words((0, 1))), (None, [])])
def test_nothing_is_downloaded_or_run_when_there_is_nothing_to_find(monkeypatch, count, spoken):
    monkeypatch.setattr(models, "fetch", lambda name: pytest.fail("fetched"))
    assert speakers.label(Path("x.wav"), spoken, count) == spoken


def test_without_sherpa_onnx_it_says_how_to_install_it(monkeypatch):
    monkeypatch.setattr(speakers.importlib.util, "find_spec", lambda name: None)
    monkeypatch.setattr(models, "fetch", lambda name: pytest.fail("fetched"))
    with pytest.raises(RuntimeError, match="sherpa-onnx is not installed"):
        speakers.label(Path("x.wav"), words((0, 1)), None)


def child(monkeypatch, tmp_path, code):
    """Puts `code` where the detection child is, so no model is needed."""
    script = tmp_path / "child.py"
    script.write_text(code)
    monkeypatch.setattr(speakers, "CHILD", script)
    monkeypatch.setattr(speakers.importlib.util, "find_spec", lambda name: object())
    monkeypatch.setattr(models, "fetch", lambda name: tmp_path / name)


@pytest.mark.parametrize("count, told", [(None, False), (3, True)])
def test_the_count_is_passed_on_and_the_turns_are_read_back(monkeypatch, tmp_path, count, told):
    child(monkeypatch, tmp_path, "import sys\nprint('noise')\n"
          f"assert ('--count' in sys.argv) == {told}\nprint('[[0, 1, 0], [2, 3, 1]]')\n")
    assert names(speakers.label(tmp_path / "a.wav", words((0, 1), (2, 3)), count)) == ["Speaker 1", "Speaker 2"]


@pytest.mark.parametrize("code, reason", [("import sys\nsys.exit('ValueError: broken model')", "broken model"),
                                          ("import os\nos._exit(9)", "code 9"), ("print('garbled')", "no answer")])
def test_a_failed_detection_says_why(monkeypatch, tmp_path, code, reason):
    child(monkeypatch, tmp_path, code)
    with pytest.raises(RuntimeError, match=reason):
        speakers.label(tmp_path / "a.wav", words((0, 1)), None)


def test_ctrl_c_stops_the_child(tmp_path):
    started = tmp_path / "pid"
    (tmp_path / "child.py").write_text(
        "import os, signal, time\nsignal.signal(signal.SIGINT, signal.SIG_IGN)\n"   # native code does not stop for it
        f"open({str(started)!r}, 'w').write(str(os.getpid()))\ntime.sleep(60)\n")
    (tmp_path / "parent.py").write_text(
        f"import sys\nsys.path.insert(0, {str(SCRIPT_DIR)!r})\nfrom pathlib import Path\nimport models, speakers\n"
        f"speakers.CHILD = Path({str(tmp_path / 'child.py')!r})\n"
        "speakers.importlib.util.find_spec = lambda name: object()\nmodels.fetch = lambda name: Path(name)\n"
        "speakers.label(Path('a.wav'), [{'start': 0, 'end': 1}], None)\n")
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
    finally:
        parent.kill()
        if pid:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass


# ---------------------------------------------------------------- the real models

LINES = [("Samantha", "Thank you for coming in today. Can you tell me how the company started?"),
         ("Daniel", "Of course. We began in a small garage with two chairs and one very old computer."),
         ("Samantha", "That sounds like a difficult place to work. What did you make first?"),
         ("Daniel", "Our first product was a little timer for bakers, and it sold better than we expected."),
         ("Samantha", "When did you know that it was going to be a real business?"),
         ("Daniel", "Probably the day a bakery ordered fifty of them and paid us in advance.")]


def _cached() -> bool:
    return all(models.where(name).exists() for name in ("segmentation", "embedding"))


@pytest.mark.skipif(not (shutil.which("say") and shutil.which("ffmpeg") and _cached()),
                    reason="needs macOS say, ffmpeg and the cached speaker models")
def test_the_real_models_tell_two_voices_apart(tmp_path):
    spoken, parts, at = [], [], 0.0
    for n, (voice, line) in enumerate(LINES):
        part = tmp_path / f"{n}.wav"
        subprocess.run(["say", "-v", voice, "-o", str(part), "--data-format=LEI16@22050", line], check=True)
        length = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                       str(part)], capture_output=True, text=True, check=True).stdout)
        spoken += words((at + 0.2, at + length / 2), (at + length / 2, at + length - 0.2))
        parts += ["-i", str(part)]
        at += length
    sound = tmp_path / "talk.wav"
    subprocess.run(["ffmpeg", "-y", "-v", "error", *parts, "-filter_complex",
                    "".join(f"[{n}:a]" for n in range(len(LINES))) + f"concat=n={len(LINES)}:v=0:a=1", str(sound)], check=True)
    got = names(speakers.label(sound, spoken, None))
    assert got == [f"Speaker {1 + (i // 2) % 2}" for i in range(len(spoken))]
