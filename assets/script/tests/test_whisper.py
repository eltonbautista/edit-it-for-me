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

# a stand-in for the package: it notes each load in LOADS, and has no copy of the model to give
FAKE = """
import os

class WhisperModel:
    def __init__(self, name, compute_type, local_files_only=False):
        with open(os.environ["LOADS"], "a") as log:
            log.write("%s %s %s\\n" % (local_files_only, os.environ.get("HF_HUB_DISABLE_TELEMETRY"),
                                       os.environ.get("HF_HUB_DISABLE_IMPLICIT_TOKEN")))
        raise OSError("offline")
"""


@pytest.fixture
def no_model(tmp_path, monkeypatch) -> Path:
    """faster_whisper replaced, here and in the child process, by one that can't get the model; returns its log."""
    (tmp_path / "faster_whisper.py").write_text(FAKE)
    loads = tmp_path / "loads"
    monkeypatch.setenv("PYTHONPATH", str(tmp_path))
    monkeypatch.setenv("LOADS", str(loads))
    monkeypatch.setenv("HF_HUB_DISABLE_TELEMETRY", "0")
    monkeypatch.setenv("HF_HUB_DISABLE_IMPLICIT_TOKEN", "0")
    monkeypatch.syspath_prepend(str(tmp_path))
    monkeypatch.delitem(sys.modules, "faster_whisper", raising=False)
    captions._no_model.clear()
    yield loads
    sys.modules.pop("faster_whisper", None)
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
    (tmp_path / "faster_whisper.py").write_text(f"""
import os, time

class WhisperModel:
    def __init__(self, name, compute_type, local_files_only=False):
        if local_files_only:
            raise OSError("not here")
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
