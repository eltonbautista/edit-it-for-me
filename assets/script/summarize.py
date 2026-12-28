#!/usr/bin/env python3
"""
summarize.py - write a short text summary of a folder of clips for Claude to read.

Step 1 of the reel workflow: this runs locally (ffmpeg, optional Whisper), so Claude can pick the best
moments from a few hundred tokens of text instead of watching footage. It writes two files into the folder:

  summary.txt   compact text, one block per clip: name, length, size, HDR/audio flags,
                scene-change times and a timestamped transcript of what you say
  summary.json  the same data, structured, for the Edit It For Me app

Requirements: Python 3.8+, ffmpeg (includes ffprobe) on your PATH, and for transcripts
  pip install faster-whisper     (or pass --no-transcript)

Examples
  python summarize.py clips/
  python summarize.py clips/ --no-transcript --scene-threshold 0.3
"""

import argparse
import json
import sys
from pathlib import Path
from typing import Callable, Dict, List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parent))
import reel  # noqa: E402

if __name__ == "__main__":
    reel.use_project_python(__file__)   # before the imports below, which need what is in .venv

import layers  # noqa: E402
import media  # noqa: E402
import models  # noqa: E402
import settings  # noqa: E402
from reel_maker import HDR_TRANSFERS, run  # noqa: E402
from render import display_size, replacing  # noqa: E402

SUMMARY_VERSION = 1
CACHE_NAME = ".summary-cache.json"

Transcriber = Callable[[Path], List[dict]]


# ---------------------------------------------------------------- probing

def probe_clip(path: Path) -> dict:
    out = run(["ffprobe", "-v", "error",
               "-show_entries",
               "format=duration:stream=codec_type,width,height,color_transfer:stream_side_data=rotation",
               "-of", "json", str(path)]).stdout
    data = json.loads(out)
    streams = data.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    if video is None:
        raise RuntimeError(f"{path.name} has no video stream")
    width, height = display_size(video)
    return {
        "duration": round(float(data["format"].get("duration") or media.length(path)), 2),
        "width": width,
        "height": height,
        "hdr": video.get("color_transfer") in HDR_TRANSFERS,
        "hasAudio": any(s.get("codec_type") == "audio" for s in streams),
    }


def detect_scenes(path: Path, threshold: float) -> List[float]:
    """Times (seconds) where the picture changes a lot between frames."""
    cmd = ["ffmpeg", "-hide_banner", "-nostats", "-i", str(path),
           "-vf", f"select='gt(scene,{threshold})',showinfo", "-an", "-f", "null", "-"]
    times = []
    for line in run(cmd).stderr.splitlines():
        if "showinfo" in line and "pts_time:" in line:
            times.append(round(float(line.split("pts_time:")[1].split()[0]), 2))
    return times


def make_whisper_transcriber(model_name: str) -> Transcriber:
    """Whisper is imported and the model loaded only when a clip actually needs transcribing."""
    holder: Dict[str, object] = {}

    def transcribe(path: Path) -> List[dict]:
        if "model" not in holder:
            try:
                holder["model"] = models.whisper(model_name)
            except ImportError:
                sys.exit("faster-whisper is not installed. Run: pip install faster-whisper "
                         "(or pass --no-transcript to skip transcripts).")
            except models.NoModel as err:
                sys.exit(f"{err} (or pass --no-transcript to skip transcripts).")
        segments, _ = holder["model"].transcribe(str(path))  # type: ignore[attr-defined]
        return [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()}
                for s in segments]

    return transcribe


def summarize_clip(path: Path, scene_threshold: float, transcribe: Optional[Transcriber]) -> dict:
    info = probe_clip(path)
    return {
        "file": path.name,
        **info,
        "scenes": detect_scenes(path, scene_threshold),
        "transcript": transcribe(path) if transcribe and info["hasAudio"] else [],
    }


# ---------------------------------------------------------------- text output

def fmt_time(seconds: float) -> str:
    whole = int(seconds)
    return f"{whole // 60}:{whole % 60:02d}"


def format_summary_txt(clips: List[dict]) -> str:
    blocks = []
    for clip in clips:
        head = [clip["file"], fmt_time(clip["duration"]), f"{clip['width']}x{clip['height']}"]
        if clip["hdr"]:
            head.append("HDR")
        if clip["hasAudio"]:
            head.append("audio")
        lines = ["# " + " · ".join(head)]
        if clip["scenes"]:
            lines.append("scenes: " + " ".join(fmt_time(t) for t in clip["scenes"]))
        lines += [f'{fmt_time(seg["start"])} "{seg["text"]}"' for seg in clip["transcript"]]
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks)


# ---------------------------------------------------------------- cache and run

def cache_key(path: Path) -> str:
    stat = path.stat()
    return f"{path.name}:{stat.st_size}:{stat.st_mtime_ns}"


def load_cache(folder: Path) -> dict:
    if (folder / CACHE_NAME).is_symlink():
        return {}
    try:
        return json.loads((folder / CACHE_NAME).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def save_cache(folder: Path, cache: dict) -> None:
    with replacing(folder / CACHE_NAME) as part:
        part.write_text(json.dumps(cache), encoding="utf-8")


def clips_of(folder: Path) -> List[Path]:
    """
    The footage, as reel.py sees it: not renders, nor what the settings or layers.json name as something else. A file
    of those that can't be read is warned about and left out of the reckoning.
    """
    def read(load, without):
        try:
            return load(folder)
        except (SystemExit, OSError, ValueError) as err:
            print(f"warning: {err}", file=sys.stderr)
            return without

    s = read(settings.load, settings.DEFAULTS)
    return media.footage(folder, layers.not_footage(s, read(layers.load, [])))


def run_summary(folder: Path, scene_threshold: float, transcribe: Optional[Transcriber]) -> List[dict]:
    paths = media.playable(clips_of(folder), lambda note: print(settings.shown(note)))
    if not paths:
        sys.exit(f"No video clips found in {folder}")

    cache, fresh, clips = load_cache(folder), {}, []
    for i, path in enumerate(paths, 1):
        key = cache_key(path)
        entry = cache.get(key)
        # A cached clip is reused only if it was made with the same threshold and transcript choice.
        if (entry and entry.get("threshold") == scene_threshold and entry.get("transcribed") == (transcribe is not None)
                and entry["clip"]["duration"]):   # 0: made before a recording's length could be read
            clip = entry["clip"]
        else:
            try:
                clip = summarize_clip(path, scene_threshold, transcribe)
            except RuntimeError as err:
                print(settings.shown(f"warning: skipping {path.name}: {err}"), file=sys.stderr)
                continue
        fresh[key] = {"threshold": scene_threshold, "transcribed": transcribe is not None, "clip": clip}
        clips.append(clip)
        print(settings.shown(f"[{i}/{len(paths)}] {path.name}"))

    save_cache(folder, fresh)
    summary = json.dumps({"version": SUMMARY_VERSION, "clips": clips}, indent=2, ensure_ascii=False)
    for name, text in (("summary.json", summary), ("summary.txt", format_summary_txt(clips))):
        with replacing(folder / name) as part:
            part.write_text(text + "\n", encoding="utf-8")
    return clips


def main() -> None:
    p = argparse.ArgumentParser(description="Write summary.txt and summary.json for a folder of clips.")
    p.add_argument("folder", type=Path, help="folder with your clips")
    p.add_argument("--no-transcript", action="store_true", help="skip the Whisper transcript")
    p.add_argument("--scene-threshold", type=float, default=0.4,
                   help="how big a picture change counts as a scene change, 0-1 (default 0.4)")
    p.add_argument("--model", default="small", help="Whisper model size (default small)")
    args = p.parse_args()

    if not args.folder.is_dir():
        sys.exit(f"{args.folder} is not a folder")
    args.folder = args.folder.resolve()   # full paths, so no file's name is taken for a network address
    transcribe = None if args.no_transcript else make_whisper_transcriber(args.model)
    clips = run_summary(args.folder, args.scene_threshold, transcribe)
    print(f"Done: {len(clips)} clip(s) -> {args.folder / 'summary.txt'}")


if __name__ == "__main__":
    main()
