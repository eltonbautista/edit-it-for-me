"""Whisper's model: the copy on this machine first, asking nobody; one that can't be had is asked for once a run."""
import os
import shutil
import subprocess
import sys
import threading
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import captions  # noqa: E402
import models  # noqa: E402

# a stand-in for the package: it notes each look for the model in LOADS, and has no copy of it to give
FAKE = "class WhisperModel:\n    def __init__(self, *_, **__):\n        raise AssertionError('there is no model')\n"
FAKE_UTILS = """
import os

def download_model(name, local_files_only=False):
    with open(os.environ["LOADS"], "a") as log:
        log.write("%s %s %s\\n" % (local_files_only, os.environ.get("HF_HUB_DISABLE_TELEMETRY"),
                                   os.environ.get("HF_HUB_DISABLE_IMPLICIT_TOKEN")))
    raise FileNotFoundError("not here") if local_files_only else OSError("offline")
"""


def stand_in(tmp_path: Path, utils: str) -> None:
    package = tmp_path / "faster_whisper"
    package.mkdir()
    (package / "__init__.py").write_text(FAKE)
    (package / "utils.py").write_text(utils)


def forget_it() -> None:
    for name in ("faster_whisper", "faster_whisper.utils"):
        sys.modules.pop(name, None)


@pytest.fixture
def no_model(tmp_path, monkeypatch) -> Path:
    """faster_whisper replaced, here and in the child process, by one that can't get the model; returns its log."""
    stand_in(tmp_path, FAKE_UTILS)
    loads = tmp_path / "loads"
    monkeypatch.setenv("PYTHONPATH", str(tmp_path))
    monkeypatch.setenv("LOADS", str(loads))
    monkeypatch.setenv("HF_HUB_DISABLE_TELEMETRY", "0")
    monkeypatch.setenv("HF_HUB_DISABLE_IMPLICIT_TOKEN", "0")
    monkeypatch.syspath_prepend(str(tmp_path))
    for name in ("faster_whisper", "faster_whisper.utils"):
        monkeypatch.delitem(sys.modules, name, raising=False)
    captions._no_model.clear()
    yield loads
    forget_it()
    captions._no_model.clear()


def test_the_copy_here_is_tried_first_with_no_telemetry_and_no_token(no_model, capsys):
    with pytest.raises(models.NoModel, match="could not get the Whisper 'small' model: offline"):
        models.whisper("small")
    assert no_model.read_text().splitlines() == ["True 1 1", "False 1 1"]
    assert "about 480 MB" in capsys.readouterr().err


def test_a_model_that_cannot_be_had_is_asked_for_once_a_run(no_model, tmp_path, capsys):
    hear = captions.make_transcriber("small", "en")
    for _ in range(3):
        with pytest.raises(RuntimeError, match="offline.*not downloaded again until the command is run again"):
            hear(tmp_path / "a.wav")
    assert len(no_model.read_text().splitlines()) == 2
    assert capsys.readouterr().out.count("Downloading the Whisper 'small' model (about 480 MB") == 1


def test_the_size_is_said_before_the_download_starts(tmp_path, monkeypatch, capsys):
    """The stand-in's download waits for this process to have printed the line that announces it."""
    go = tmp_path / "go"
    stand_in(tmp_path, f"""
import os, time

def download_model(name, local_files_only=False):
    if local_files_only:
        raise FileNotFoundError("not here")
    for _ in range(200):
        if os.path.exists({str(go)!r}):
            raise OSError("announced")
        time.sleep(0.05)
    raise OSError("nothing was said first")
""")
    monkeypatch.setenv("PYTHONPATH", str(tmp_path))
    captions._no_model.clear()
    real_print = print

    def printed(*args, **kwargs):
        if args and str(args[0]).startswith("Downloading"):
            go.write_text("")
        real_print(*args, **kwargs)

    monkeypatch.setattr("builtins.print", printed)
    with pytest.raises(RuntimeError, match="announced"):
        captions.make_transcriber("small")(tmp_path / "a.wav")
    captions._no_model.clear()


@contextmanager
def listener():
    """Stands where huggingface.co would be, and as a proxy; yields its address and what was asked of it."""
    asked = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def handle_one_request(self):
            self.raw_requestline = self.rfile.readline(65537)
            if self.raw_requestline:
                asked.append(self.raw_requestline.decode(errors="replace").strip())
            self.close_connection = True

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{server.server_port}", asked
    finally:
        server.shutdown()
        server.server_close()


CACHED = Path.home() / ".cache" / "huggingface" / "hub" / "models--Systran--faster-whisper-small"


@pytest.mark.skipif(not (CACHED.is_dir() and shutil.which("ffmpeg")), reason="Whisper's small model is not downloaded")
def test_a_cached_model_is_loaded_without_a_single_request(tmp_path):
    """What summarize.py and captions.py run, in a process of their own, with every way out leading to the listener."""
    sound = tmp_path / "hum.wav"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "sine=duration=1", str(sound)], check=True)
    with listener() as (address, asked):
        env = {key: value for key, value in os.environ.items() if not key.upper().endswith("_PROXY")
               and key not in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE")}
        env.update(HF_ENDPOINT=address, HTTP_PROXY=address, HTTPS_PROXY=address, ALL_PROXY=address)
        for code in ("import summarize, pathlib; summarize.make_whisper_transcriber('small')(pathlib.Path(%r))",
                     "import captions, pathlib; captions.whisper_segments(pathlib.Path(%r), 'small', 'en')"):
            subprocess.run([sys.executable, "-c", code % str(sound)], cwd=SCRIPT_DIR, env=env, check=True,
                           capture_output=True)
        assert asked == []


# ---- the real package, with a model cache of the test's own and a listener where huggingface.co would be

def load_in(folder: Path, cache: Path, address: str) -> "subprocess.CompletedProcess":
    """models.whisper("small") in a process of its own, run in `folder`."""
    env = {key: value for key, value in os.environ.items() if not key.upper().endswith("_PROXY")
           and key not in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE")}
    env.update(HF_ENDPOINT=address, HF_HUB_CACHE=str(cache), HF_HUB_DISABLE_XET="1", PYTHONPATH=str(SCRIPT_DIR))
    return subprocess.run([sys.executable, "-c", "import models; models.whisper('small')"], cwd=folder, env=env,
                          capture_output=True, text=True, timeout=120)


def kept(cache: Path, *files: str) -> Path:
    """A copy of the model in `cache` with these files, none of which is a model."""
    repo = cache / "models--Systran--faster-whisper-small"
    snapshot = repo / "snapshots" / ("0" * 40)
    snapshot.mkdir(parents=True)
    (repo / "refs").mkdir()
    (repo / "refs" / "main").write_text("0" * 40)
    for name in files:
        (snapshot / name).write_text("not a model")
    return repo


def test_a_folder_named_like_the_model_is_not_taken_for_it(tmp_path):
    pytest.importorskip("faster_whisper")
    for name in ("small", "Systran/faster-whisper-small"):
        (tmp_path / name).mkdir(parents=True)
        (tmp_path / name / "model.bin").write_text("CANARY")
    with listener() as (address, asked):
        done = load_in(tmp_path, tmp_path / "cache", address)
    assert "NoModel: could not get the Whisper 'small' model" in done.stderr and "Downloading" in done.stderr
    assert asked and "Systran/faster-whisper-small" in asked[0]


def test_a_damaged_copy_is_reported_not_downloaded_again(tmp_path):
    pytest.importorskip("faster_whisper")
    repo = kept(tmp_path / "cache", "model.bin", "config.json", "tokenizer.json", "vocabulary.txt")
    with listener() as (address, asked):
        done = load_in(tmp_path, tmp_path / "cache", address)
    assert "could not load the Whisper 'small' model" in done.stderr and f"delete {repo}" in done.stderr
    assert asked == [] and "Downloading" not in done.stderr


def test_a_download_stopped_part_way_counts_as_no_copy(tmp_path):
    pytest.importorskip("faster_whisper")
    kept(tmp_path / "cache", "config.json")
    with listener() as (address, asked):
        done = load_in(tmp_path, tmp_path / "cache", address)
    assert "Downloading" in done.stderr and asked
