"""
zoom.py - every other sentence is seen a little closer, so that one person talking to a camera does not look like one
long shot. It only changes what is on screen: the sound, the captions and the layers stay where they are.
"""
from dataclasses import replace
from typing import Dict, List, Mapping, Sequence, Set, Tuple

import ideas
from captions import Word
from render import Shot, round_half_up

CLOSER = 1.12     # times as large
MIDDLE = 0.38     # how far down the footage the middle of what is seen is; faces are above the middle of a picture
LEAST = 1.0       # seconds between two changes
BEFORE = 0.15     # seconds before a sentence that it may change, at most


def _changes(words: Sequence[Word], fps: int, frames: int) -> List[int]:
    """The frames of the reel at which a sentence begins, the first left out: in the silence before it."""
    out: List[int] = []
    at = 0
    before = 0.0   # when the sentence before ends
    for sentence in ideas.sentences([{"start": w.start, "end": w.end, "text": w.text, "speaker": w.speaker} for w in words]):
        begins = sentence[0]["start"]
        frame = round_half_up(max(begins - BEFORE, (before + begins) / 2) * fps)
        if frame - at >= LEAST * fps and frames - frame >= LEAST * fps:
            out.append(frame)
            at = frame
        before = sentence[-1]["end"]
    return out


def split(shots: Sequence[Shot], words: Sequence[Word], fps: int) -> Tuple[List[Shot], Set[Shot]]:
    """
    The shots, divided where a sentence begins, and those of them that are to be closer: every other sentence. `words`
    are the reel's. A shot with several cameras on screen stays as it is.
    """
    changes = _changes(words, fps, sum(shot.frames for shot in shots))
    out: List[Shot] = []
    closer: Set[Shot] = set()
    at = 0
    for shot in shots:
        end = at + shot.frames
        if shot.panels:
            out.append(shot)
        else:
            edges = [at, *(frame for frame in changes if at < frame < end), end]
            for begin, stop in zip(edges, edges[1:]):
                part = replace(shot, start=shot.start + begin - at, frames=stop - begin)
                out.append(part)
                if sum(frame <= begin for frame in changes) % 2:
                    closer.add(part)
        at = end
    return out, closer


def closer_crops(crops: Mapping, closer: Set[Shot]) -> Dict:
    """render_picture's crops, with the footage of these shots cropped once more."""
    crop = f"iw/{CLOSER}:ih/{CLOSER}:(iw-ow)/2:(ih-oh)*{MIDDLE}"
    return {**crops, **{shot: f"{crops[shot]},crop={crop}" if shot in crops else crop for shot in closer}}
