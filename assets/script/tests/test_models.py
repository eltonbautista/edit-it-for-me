import functools
import hashlib
import io
import tarfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import pytest

import models

WEIGHTS = b"the weights" * 100
SHA = hashlib.sha256(WEIGHTS).hexdigest()


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


@pytest.fixture
def server(tmp_path, monkeypatch):
    """A file server standing in for the release page; yields the folder it serves."""
    served = tmp_path / "served"
    served.mkdir()
    http = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(served)))
    threading.Thread(target=http.serve_forever, daemon=True).start()
    monkeypatch.setattr(models, "BASE", f"http://127.0.0.1:{http.server_port}/")
    monkeypatch.setattr(models, "CACHE", tmp_path / "home" / "cache")
    yield served
    http.shutdown()
    http.server_close()


def archive(path, members):
    with tarfile.open(path, "w:bz2") as tar:
        for name, data in members.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))


def offer(monkeypatch, path, member=None, sha=SHA):
    monkeypatch.setitem(models.MODELS, "test", (path, member, sha))


def cached():
    return sorted(p.name for p in models.CACHE.glob("*"))


def test_a_model_is_downloaded_once_and_kept(server, monkeypatch):
    (server / "a.onnx").write_bytes(WEIGHTS)
    offer(monkeypatch, "a.onnx")
    got = models.fetch("test")
    assert got == models.CACHE / "a.onnx" and got.read_bytes() == WEIGHTS and cached() == ["a.onnx"]
    (server / "a.onnx").unlink()
    assert models.fetch("test") == got


def test_a_wrong_checksum_leaves_nothing_behind(server, monkeypatch):
    (server / "a.onnx").write_bytes(WEIGHTS + b"tampered")
    offer(monkeypatch, "a.onnx")
    with pytest.raises(RuntimeError, match="checksum"):
        models.fetch("test")
    assert cached() == []


def test_only_the_named_member_is_taken_from_an_archive(server, monkeypatch, tmp_path):
    archive(server / "seg.tar.bz2", {"../evil": b"no", "seg/model.onnx": WEIGHTS, "seg/other": b"no"})
    offer(monkeypatch, "seg.tar.bz2", "seg/model.onnx")
    got = models.fetch("test")
    assert got == models.CACHE / "seg.onnx" and got.read_bytes() == WEIGHTS and cached() == ["seg.onnx"]
    assert not list(tmp_path.rglob("evil")) and not list(tmp_path.rglob("other"))


@pytest.mark.parametrize("members", [{"seg/else": WEIGHTS}, None])
def test_a_download_that_is_not_what_was_expected_says_so(server, monkeypatch, members):
    if members is None:
        (server / "seg.tar.bz2").write_bytes(b"<html>not an archive</html>")
    else:
        archive(server / "seg.tar.bz2", members)
    offer(monkeypatch, "seg.tar.bz2", "seg/model.onnx")
    with pytest.raises(RuntimeError, match="could not download"):
        models.fetch("test")
    assert cached() == []


def test_a_failed_download_says_so_and_leaves_nothing(server, monkeypatch):
    offer(monkeypatch, "missing.onnx")
    with pytest.raises(RuntimeError, match="could not download"):
        models.fetch("test")
    assert cached() == []


def test_a_download_far_too_big_is_given_up(server, monkeypatch):
    (server / "a.onnx").write_bytes(WEIGHTS)
    offer(monkeypatch, "a.onnx")
    monkeypatch.setattr(models, "LIMIT", 100)
    with pytest.raises(RuntimeError, match="could not download"):
        models.fetch("test")
    assert cached() == []
