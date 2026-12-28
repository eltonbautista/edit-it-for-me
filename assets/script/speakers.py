"""
speakers.py - who says each word, worked out on this machine with sherpa-onnx.

A segmentation model finds the stretches of speech and an embedding model tells the voices apart; each word then
takes the speaker of the stretch it is in. Run as a program it is only the child process of label().
"""
import argparse
import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import models

CHILD = Path(__file__).resolve()
RATE = 16000   # samples a second the models listen to

Word = Dict[str, Any]
Turn = Tuple[float, float, int]   # start, end, the detector's number for the speaker


def assign(words: Sequence[Word], turns: Sequence[Turn]) -> List[Word]:
    """
    The words with their speakers: each takes the turn it overlaps most, else the nearest. Names are "Speaker 1",
    "Speaker 2", ... in order of appearance. With only one speaker there is nobody to tell apart, so no names.
    """
    # how much the two overlap; below zero it is how far apart they are
    heard = [max(turns, key=lambda t: min(w["end"], t[1]) - max(w["start"], t[0]))[2] for w in words] if turns else []
    order = list(dict.fromkeys(heard))
    if len(order) < 2:
        return [{**word, "speaker": None} for word in words]
    return [{**word, "speaker": f"Speaker {order.index(who) + 1}"} for word, who in zip(words, heard)]


def label(sound: Path, words: List[Word], count: Optional[int]) -> List[Word]:
    """
    The words of `sound` with their speakers. `count` is how many people speak (None: work it out; 1: don't look).
    Raises RuntimeError, saying why, when it can't be done. The detection runs in a child process: its libraries
    clash with OpenCV's and Whisper's.
    """
    if count == 1 or not words:
        return words
    if importlib.util.find_spec("sherpa_onnx") is None:
        raise RuntimeError("sherpa-onnx is not installed: pip install -r assets/script/requirements.txt")
    cmd = [sys.executable, str(CHILD), str(sound), "--segmentation", str(models.fetch("segmentation")),
           "--embedding", str(models.fetch("embedding"))]
    if count:
        cmd += ["--count", str(count)]
    result = subprocess.run(cmd, capture_output=True, text=True)   # kills the child if we are stopped
    if result.returncode:
        raise RuntimeError(result.stderr.strip()[-800:] or f"speaker detection stopped with code {result.returncode}")
    try:
        turns = json.loads(result.stdout.splitlines()[-1])   # the libraries may print above it
    except (ValueError, IndexError):
        raise RuntimeError("speaker detection gave no answer")
    return assign(words, turns)


def detect(sound: Path, segmentation: str, embedding: str, count: Optional[int]) -> List[Turn]:
    """Who speaks when, in THIS process. label() runs it in a child instead."""
    import numpy as np
    import sherpa_onnx

    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", str(sound), "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"],
                         check=True, capture_output=True).stdout
    config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
        segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
            pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(model=segmentation)),
        embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=embedding),
        clustering=sherpa_onnx.FastClusteringConfig(num_clusters=count or -1, threshold=0.5),
        min_duration_on=0.3,
        min_duration_off=0.5)
    if not config.validate():
        sys.exit("the speaker models could not be loaded")
    found = sherpa_onnx.OfflineSpeakerDiarization(config).process(np.frombuffer(pcm, np.float32))
    return [(turn.start, turn.end, turn.speaker) for turn in found.sort_by_start_time()]


def main(argv: Optional[Sequence[str]] = None) -> None:
    """The child process of label(): prints the turns in one sound file, as JSON."""
    p = argparse.ArgumentParser(description="Print who speaks when in a sound file, as JSON.")
    p.add_argument("sound", type=Path)
    p.add_argument("--segmentation", required=True)
    p.add_argument("--embedding", required=True)
    p.add_argument("--count", type=int)
    args = p.parse_args(argv)
    print(json.dumps(detect(args.sound, args.segmentation, args.embedding, args.count)))


if __name__ == "__main__":
    main()
