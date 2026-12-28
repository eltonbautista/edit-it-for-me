"""
models.py - the model files the scripts need, fetched once to ~/.cache/edit-it-for-me/.

Its own are only the files listed here, each checked against a fixed SHA-256 before it is given its name. Whisper's
model comes from huggingface.co through faster-whisper: whisper() below is the one place it is loaded. Plain standard
library at the top, so this can be used from any process.
"""
import hashlib
import http.client
import io
import os
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

BASE = "https://github.com/"
SHERPA = "k2-fsa/sherpa-onnx/releases/download/"
# pinned to the commit that last changed the file
ZOO = "opencv/opencv_zoo/raw/2027dd2f5a8a5746b5d4964900a0465afc6d3a53/models/"
CACHE = Path.home() / ".cache" / "edit-it-for-me"
LIMIT = 100_000_000   # bytes; several times the largest of them
WHISPER_SIZES = {"small": "about 480 MB"}   # said before a download; "small" is what the scripts ask for
AGAIN = "It is not downloaded again until the command is run again"
_failed: Dict[str, str] = {}   # name -> why, for the models this run could not get: they are asked for once
TRUSTED = ("https://",)   # how an address must begin, redirects included (the tests add their own server)

# name -> where it is under BASE, the one file to take when that is an archive, and that file's SHA-256
MODELS: Dict[str, Tuple[str, Optional[str], str]] = {
    "segmentation": (SHERPA + "speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2",
                     "sherpa-onnx-pyannote-segmentation-3-0/model.onnx",
                     "220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079"),
    "embedding": (SHERPA + "speaker-recongition-models/wespeaker_en_voxceleb_CAM++.onnx",   # the misspelling is theirs
                  None, "00eddc01af58afef93d870df1138e41711619b4b7c1c505b48106ee003daa833"),
    "denoiser": (SHERPA + "speech-enhancement-models/dpdfnet2_48khz_hr.onnx",
                 None, "0b399f8a58dc4d70d8cd97541f5c39869406145193b957d00a03b66070944928"),
    "background": (ZOO + "human_segmentation_pphumanseg/human_segmentation_pphumanseg_2023mar.onnx",   # Apache-2.0
                   None, "552d8a984054e59b5d773d24b9b12022b22046ceb2bbc4c9aaeaceb36a9ddf24"),
}


def where(name: str) -> Path:
    """Where the model is kept. An archive's file is named after the archive: "model.onnx" would say nothing."""
    path, member, _ = MODELS[name]
    file = path.rsplit("/", 1)[-1]
    return CACHE / (file.replace(".tar.bz2", Path(member).suffix) if member else file)


def _check(url: str) -> None:
    if not url.startswith(TRUSTED):
        raise ValueError(f"{url} is not HTTPS")


class _Redirects(urllib.request.HTTPRedirectHandler):
    """urllib would follow HTTPS to plain HTTP."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        _check(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _download(url: str) -> bytes:
    _check(url)
    data = io.BytesIO()
    with urllib.request.build_opener(_Redirects).open(url, timeout=60) as response:
        while data.tell() <= LIMIT:
            chunk = response.read(1 << 20)
            if not chunk:
                return data.getvalue()
            data.write(chunk)
    raise ValueError("it is far bigger than it should be")


def _member(archive: bytes, name: str) -> bytes:
    """One file's contents out of a .tar.bz2. Nothing is written anywhere, so no other name in it matters."""
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:bz2") as tar:
        info = tar.getmember(name)
        if not info.isfile() or info.size > LIMIT:
            raise ValueError(f"{name} in it is not the file expected")
        return tar.extractfile(info).read()


def fetch(name: str) -> Path:
    """
    The model's file, downloaded the first time. Raises RuntimeError, leaving nothing behind, if it can't be; the same
    one, without trying again, for the rest of the run.
    """
    path, member, sha = MODELS[name]
    kept = where(name)
    if kept.exists():
        return kept
    if name in _failed:
        raise RuntimeError(_failed[name])
    try:
        _fetch(path, member, sha, kept)
    except RuntimeError as err:
        _failed[name] = f"{err}. {AGAIN}"
        raise
    return kept


def _fetch(path: str, member: Optional[str], sha: str, kept: Path) -> None:
    print(f"Downloading {kept.name} (once; it is kept in {CACHE})...", flush=True)
    try:
        data = _download(BASE + path)
        if member:
            data = _member(data, member)
        if hashlib.sha256(data).hexdigest() != sha:
            raise RuntimeError(f"{kept.name} has the wrong checksum, so it was not kept")
        CACHE.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=CACHE) as tmp:   # so a stopped run never leaves half a model
            part = Path(tmp) / kept.name
            part.write_bytes(data)
            part.replace(kept)
    except (OSError, ValueError, KeyError, EOFError, tarfile.TarError, http.client.HTTPException) as err:
        raise RuntimeError(f"could not download {kept.name}: {err}")


class NoModel(RuntimeError):
    """Whisper's model is not here and could not be downloaded."""


def _missing(snapshot: str) -> bool:
    """A download that was stopped part way can leave a folder without all of the model."""
    folder = Path(snapshot)
    return not (all((folder / file).is_file() for file in ("model.bin", "config.json", "tokenizer.json"))
                and any(folder.glob("vocabulary.*")))


def whisper(name: str) -> Any:
    """
    A faster-whisper model: the copy already on this machine when there is one, asking nobody; downloaded from
    huggingface.co only when there is none, with no telemetry and without a token you may have stored (the model is
    public). `name` is a size such as "small", which stands for one repository there (Systran/faster-whisper-small):
    faster-whisper is given the copy's full path, as it would take a folder of that name, wherever the command is
    run, for the model. Raises ImportError without faster-whisper, NoModel when it can't be had or loaded.
    """
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"          # huggingface_hub reads these as it is imported
    os.environ["HF_HUB_DISABLE_IMPLICIT_TOKEN"] = "1"
    from faster_whisper import WhisperModel
    from faster_whisper.utils import download_model

    def why(err: Exception) -> str:
        said = str(err).strip()
        return (said.splitlines()[0] if said else type(err).__name__)[:200]

    try:
        try:
            found = download_model(name, local_files_only=True)
        except FileNotFoundError:   # no copy here
            found = None
        if found is None or _missing(found):
            size = WHISPER_SIZES.get(name, "hundreds of MB or more")
            print(f"Downloading the Whisper '{name}' model ({size}; once, it is kept for next time)...",
                  file=sys.stderr, flush=True)
            found = download_model(name)
    except Exception as err:   # offline, a proxy, a full disk
        raise NoModel(f"could not get the Whisper '{name}' model: {why(err)}")
    try:
        return WhisperModel(found, compute_type="int8")
    except Exception as err:   # a damaged file, too little memory: downloading it again would not be asked for
        raise NoModel(f"could not load the Whisper '{name}' model: {why(err)}. If its files are damaged, delete "
                      f"{Path(found).parent.parent} and run the command again")
