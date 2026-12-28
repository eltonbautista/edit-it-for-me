#!/usr/bin/env python3
"""
narrate.py - speak one line per cut over a rendered reel, with macOS `say`.

Run it after reel_maker.py. It reads the folder's cuts.txt (the same way reel_maker.py does) and narration.txt,
one line per cut in the same order ('#' lines and blank lines are skipped; a line that is just "-" leaves that
cut silent). Each line starts a moment after its cut does, and is sped up if it would run past the cut's end.
The reel's own audio (the music) dips under the voice. The result goes to reel_narrated.mp4: reel.mp4 is never
changed, so running this twice never doubles the voice.

Usage:
  python3 narrate.py clips/                          # clips/reel.mp4 -> clips/reel_narrated.mp4
  python3 narrate.py clips/ --voice Daniel --rate 170

Needs macOS (`say`) and ffmpeg. Everything runs on this machine.
"""
import argparse
import math
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import List, Optional, Sequence, Tuple

sys.path.insert(0, str(Path(__file__).resolve().parent))
import media  # noqa: E402
import settings  # noqa: E402
from reel_maker import load_segments  # noqa: E402  (reused so cuts.txt is read exactly as the render read it)
from render import replacing  # noqa: E402

SILENT = "-"
MAX_RATE = 260  # words per minute; faster than this stops sounding like speech
AUDIO_ARGS = ["-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "192k"]

Placement = Tuple[str, float, float]  # (text, start in the reel, seconds of room to speak in)


def read_lines(path: Path) -> List[str]:
    lines = (line.strip() for line in path.read_text(encoding="utf-8").splitlines())
    return [line for line in lines if line and not line.startswith("#")]


def recording_name(line: str) -> Optional[str]:
    """`@scene2.m4a` -> "scene2.m4a": a line that points at your own recording instead of text to speak."""
    return line[1:].strip() or None if line.startswith("@") else None


def slots(lengths: Sequence[float]) -> List[Tuple[float, float]]:
    """(start, length) of each cut in the reel: each starts where the one before it ends."""
    out, t = [], 0.0
    for length in lengths:
        out.append((round(t, 6), length))
        t += length
    return out


def placements(lines: Sequence[str], lengths: Sequence[float], lead: float) -> List[Placement]:
    """Pairs each line with its cut. The voice starts `lead` s into the cut and stops `lead` s before its end."""
    if len(lines) != len(lengths):
        sys.exit(f"narration.txt has {len(lines)} lines but {len(lengths)} cuts: write one line per cut "
                 f"(a line with just '{SILENT}' keeps a cut silent)")
    out = []
    for n, (text, (start, length)) in enumerate(zip(lines, slots(lengths)), 1):
        if text == SILENT:
            continue
        room = length - 2 * lead
        if room < 0.5:
            sys.exit(f"narration line {n}: its cut is only {length:.2f}s, too short to speak in")
        out.append((text, round(start + lead, 6), round(room, 6)))
    return out


def faster_rate(spoken: float, room: float, rate: int) -> Optional[int]:
    """The rate that makes `spoken` seconds fit in `room`, with 5% to spare. None when it already fits."""
    if spoken <= room:
        return None
    return math.ceil(rate * spoken / room * 1.05)


def duration(path: Path) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                         check=True, capture_output=True, text=True).stdout
    return float(out.strip())


def speak(text: str, dst: Path, voice: Optional[str], rate: int) -> None:
    cmd = ["say", "-o", str(dst), "-r", str(rate)]  # 22 kHz AIFF; mix() resamples it to 48 kHz
    if voice:
        cmd += ["-v", voice]
    subprocess.run(cmd + ["--", text], check=True, capture_output=True)


def speak_to_fit(n: int, text: str, room: float, dst: Path, voice: Optional[str], rate: int) -> float:
    speak(text, dst, voice, rate)
    spoken = duration(dst)
    faster = faster_rate(spoken, room, rate)
    if faster is None:
        return spoken
    if faster > MAX_RATE:
        sys.exit(f"narration line {n} takes {spoken:.1f}s but its cut has room for {room:.1f}s: shorten it")
    speak(text, dst, voice, faster)
    spoken = duration(dst)
    if spoken > room:
        sys.exit(f"narration line {n} takes {spoken:.1f}s even sped up; its cut has room for {room:.1f}s: shorten it")
    print(f"line {n}: sped up to {faster} words/min to fit")
    return spoken


def mix(reel: Path, voices: List[Tuple[Path, float]], output: Path, duck: bool) -> None:
    """Lays each voice file at its start time over the reel's audio; the video is copied untouched."""
    cmd = ["ffmpeg", "-y", "-v", "error", "-i", str(reel)]
    parts = []
    for i, (path, start) in enumerate(voices, 1):
        cmd += ["-i", str(path)]
        ms = round(start * 1000)
        parts.append(f"[{i}:a]aresample=48000,aformat=channel_layouts=stereo,adelay={ms}:all=1[v{i}]")
    joined = "".join(f"[v{i}]" for i in range(1, len(voices) + 1))
    # apad: the voice track runs on as silence, or sidechaincompress would stop the whole mix when the last line ends.
    graph = ";".join(parts) + f";{joined}amix=inputs={len(voices)}:normalize=0,loudnorm=I=-11:TP=-1.0,aresample=48000,apad"
    bed = "[0:a]aresample=48000,aformat=channel_layouts=stereo"
    if duck:
        graph += ",asplit[voice][key];" + f"{bed}[bed];[bed][key]sidechaincompress=threshold=0.03:ratio=5:attack=20:release=350[ducked];[ducked][voice]"
    else:
        graph += f"[voice];{bed}[bed];[bed][voice]"
    graph += "amix=inputs=2:duration=first:normalize=0[a]"
    cmd += ["-filter_complex", graph, "-map", "0:v", "-map", "[a]", "-c:v", "copy", *AUDIO_ARGS,
            "-movflags", "+faststart", str(output)]
    subprocess.run(cmd, check=True)


def main(argv: Optional[Sequence[str]] = None) -> None:
    p = argparse.ArgumentParser(description="Speak one line per cut over a rendered reel (macOS say).")
    p.add_argument("folder", type=Path, help="the project folder")
    p.add_argument("--cuts", type=Path, help="default: FOLDER/cuts.txt")
    p.add_argument("--narration", type=Path, help="default: FOLDER/narration.txt")
    p.add_argument("--video", type=Path, help="the rendered reel, default: FOLDER/reel.mp4")
    p.add_argument("-o", "--output", type=Path, help="default: FOLDER/reel_narrated.mp4")
    p.add_argument("--voice", help="a `say -v '?'` voice name (default: the system voice)")
    p.add_argument("--rate", type=int, default=175, help="words per minute (default 175)")
    p.add_argument("--lead", type=float, default=0.3, help="seconds between a cut starting and its line (default 0.3)")
    p.add_argument("--no-duck", dest="duck", action="store_false", help="don't lower the music under the voice")
    args = p.parse_args(argv)

    folder = args.folder.resolve()   # full paths, so no file's name is taken for a network address
    cuts = args.cuts or settings.own_file(folder, "cuts.txt")
    narration = args.narration or settings.own_file(folder, "narration.txt")
    video = args.video or folder / "reel.mp4"
    output = args.output or folder / "reel_narrated.mp4"
    for path in (cuts, narration, video):
        if not path.exists():
            sys.exit(f"{path} not found")

    media.check(folder, media.cut_names(cuts))
    if args.video is None:   # the folder's own reel.mp4, which may have come with the project
        media.check(folder, [(video.name, "the reel")])
    lengths = [seg.length for seg in load_segments(folder, cuts, video)]
    placed = placements(read_lines(narration), lengths, args.lead)
    if not placed:
        sys.exit("narration.txt has no lines to speak")

    with tempfile.TemporaryDirectory() as tmp:
        voices = []
        for n, (text, start, room) in enumerate(placed, 1):
            dst = Path(tmp) / f"line{n}.aiff"
            spoken = speak_to_fit(n, text, room, dst, args.voice, args.rate)
            print(f"line {n} at {start:5.2f}s ({spoken:.1f}s of {room:.1f}s): {settings.shown(text)}")
            voices.append((dst, start))
        with replacing(output) as part:
            mix(video, voices, part, args.duck)
    print(f"Done: {output}")


if __name__ == "__main__":
    main()
