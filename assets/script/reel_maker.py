#!/usr/bin/env python3
"""
reel_maker.py - turn a folder of phone clips into a vertical Reel / Short.

No AI, no tokens: everything runs locally with ffmpeg.

Pipeline
  1. Collect clips (every video in the folder, sorted by filename) or only the
     parts you list in a cuts file.
  2. Encode each segment ONCE, in parallel:
       - trim to the requested start/end
       - drop silent pauses (optional, decided from a fast audio-only scan)
       - convert iPhone/Android HDR to normal colours (so it isn't washed out)
       - fit to 1080x1920 @ 30 fps (crop to fill, or blur-background fit)
  3. Join the segments and finish in one pass (video is copied, not re-encoded):
       - even out loudness to the -14 LUFS level Instagram/TikTok/YouTube use
       - optional background music: loops, fades in, ducks under your voice,
         and everything fades out at the end
       - optional length cap

Requirements: Python 3.8+ and ffmpeg (includes ffprobe) on your PATH.
  Mac:     brew install ffmpeg
  Windows: winget install ffmpeg

Examples
  python reel_maker.py clips/ -o reel.mp4
  python reel_maker.py clips/ -o reel.mp4 --fit blur --remove-silence
  python reel_maker.py clips/ -o reel.mp4 --cuts cuts.txt --music song.mp3 --max-length 60

cuts.txt format - one segment per line, in the order you want them.
Times are seconds, mm:ss or hh:mm:ss; "end" means the end of the clip.
Filenames may contain spaces. Lines starting with # are ignored.
  IMG_0012.MOV      0:03  0:11
  beach day 2.mov   12.5  end
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Tuple

VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".mkv", ".avi", ".webm", ".mts"}
W, H, FPS = 1080, 1920, 30
AUDIO_ARGS = ["-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "192k"]
HDR_TRANSFERS = {"arib-std-b67", "smpte2084"}  # HLG (iPhone) and PQ (HDR10)
TARGET_LUFS = -14
FADE_OUT = 1.5  # seconds, applied to the end of the final audio when music is used

Range = Tuple[float, float]


# ---------------------------------------------------------------- helpers

def run(cmd: List[str]) -> subprocess.CompletedProcess:
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(f"ffmpeg failed:\n{' '.join(map(str, cmd))}\n\n{result.stderr[-2000:]}")
    return result


@dataclass
class ClipInfo:
    duration: float
    has_audio: bool
    is_hdr: bool


def probe(path: Path) -> ClipInfo:
    out = run(["ffprobe", "-v", "error",
               "-show_entries", "format=duration:stream=codec_type,color_transfer",
               "-of", "json", str(path)]).stdout
    data = json.loads(out)
    streams = data.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    if video is None:
        raise RuntimeError(f"{path.name} has no video stream")
    return ClipInfo(
        duration=float(data["format"].get("duration", 0)),
        has_audio=any(s.get("codec_type") == "audio" for s in streams),
        is_hdr=video.get("color_transfer") in HDR_TRANSFERS,
    )


def parse_time(t: str) -> Optional[float]:
    if t.lower() == "end":
        return None
    secs = 0.0
    for part in t.split(":"):
        secs = secs * 60 + float(part)
    return secs


def has_filter(name: str) -> bool:
    out = subprocess.run(["ffmpeg", "-hide_banner", "-filters"], capture_output=True, text=True).stdout
    return any(line.split()[1:2] == [name] for line in out.splitlines() if line.strip())


# ---------------------------------------------------------------- segments

@dataclass
class Segment:
    src: Path
    start: float
    end: Optional[float]
    info: ClipInfo

    @property
    def length(self) -> float:
        return (self.end if self.end is not None else self.info.duration) - self.start


def load_segments(folder: Path, cuts: Optional[Path], output: Path) -> List[Segment]:
    raw: List[Tuple[Path, float, Optional[float], str]] = []
    if cuts:
        for n, line in enumerate(cuts.read_text(encoding="utf-8").splitlines(), 1):
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = line.rsplit(maxsplit=2)  # filename may contain spaces
            if len(parts) != 3:
                sys.exit(f"cuts file line {n}: expected 'filename start end', got: {line}")
            try:
                start, end = parse_time(parts[1]) or 0.0, parse_time(parts[2])
            except ValueError:
                sys.exit(f"cuts file line {n}: can't read the times in: {line}")
            raw.append((folder / parts[0], start, end, f"cuts file line {n}"))
    else:
        clips = sorted(
            f for f in folder.iterdir()
            if f.is_file() and f.suffix.lower() in VIDEO_EXTS
            and not f.name.startswith(".")            # skip macOS ._ files
            and f.resolve() != output.resolve()       # skip a previous output
        )
        raw = [(c, 0.0, None, c.name) for c in clips]

    segments = []
    for src, start, end, where in raw:
        if not src.exists():
            sys.exit(f"{where}: {src} not found")
        info = probe(src)
        if end is not None and end > info.duration + 0.05:
            print(f"warning: {where}: end {end}s is past the clip's length "
                  f"({info.duration:.1f}s); using the end of the clip")
            end = None
        seg = Segment(src, start, end, info)
        if seg.length <= 0.05:
            sys.exit(f"{where}: start must be before end")
        segments.append(seg)
    if not segments:
        sys.exit(f"No video clips found in {folder}")
    return segments


def speech_ranges(seg: Segment, noise_db: float, min_silence: float, pad: float = 0.15) -> List[Range]:
    """Audio-only scan (fast) returning the parts of the segment that are NOT silent,
    relative to the segment's start."""
    cmd = ["ffmpeg", "-hide_banner", "-nostats"]
    cmd += input_trim(seg) + ["-i", str(seg.src), "-vn",
                              "-af", f"silencedetect=noise={noise_db}dB:d={min_silence}",
                              "-f", "null", "-"]
    err = subprocess.run(cmd, capture_output=True, text=True).stderr

    length = seg.length
    silences, cur = [], None
    for line in err.splitlines():
        if "silence_start:" in line:
            cur = max(0.0, float(line.split("silence_start:")[1].split()[0]))
        elif "silence_end:" in line and cur is not None:
            silences.append((cur, float(line.split("silence_end:")[1].split()[0])))
            cur = None
    if cur is not None:
        silences.append((cur, length))

    keep, pos = [], 0.0
    for s, e in silences:
        if s - pos > 0.05:
            keep.append((max(0.0, pos - pad), min(length, s + pad)))
        pos = e
    if length - pos > 0.05:
        keep.append((max(0.0, pos - pad), length))

    merged: List[Range] = []
    for s, e in keep:  # padding can make neighbours overlap
        if merged and s <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e))
        else:
            merged.append((s, e))
    return merged or [(0.0, length)]


def input_trim(seg: Segment) -> List[str]:
    args = []
    if seg.start:
        args += ["-ss", f"{seg.start:.3f}"]
    if seg.end is not None:
        args += ["-to", f"{seg.end:.3f}"]
    return args


# ---------------------------------------------------------------- encoding

def build_filters(seg: Segment, keep: Optional[List[Range]], fit: str, tonemap: bool) -> str:
    v = [f"fps={FPS}"]
    a = ["aresample=48000", "aformat=channel_layouts=stereo"]

    if keep and keep != [(0.0, seg.length)]:
        expr = "+".join(f"between(t,{s:.3f},{e:.3f})" for s, e in keep)
        v += [f"select='{expr}'", f"setpts=N/{FPS}/TB"]
        a = [f"aselect='{expr}'", "asetpts=N/SR/TB"] + a

    if seg.info.is_hdr and tonemap:
        v += ["zscale=t=linear:npl=100", "format=gbrpf32le", "zscale=p=bt709",
              "tonemap=hable:desat=0", "zscale=t=bt709:m=bt709:r=tv",
              "format=yuv420p"]  # back to a normal pixel format before scaling/blurring

    fill = f"scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H}"
    if fit == "blur":
        video = (f"[0:v]{','.join(v)},split[a][b];"
                 f"[a]scale={W // 4}:{H // 4}:force_original_aspect_ratio=increase,"
                 f"crop={W // 4}:{H // 4},boxblur=10:2,scale={W}:{H}[bg];"  # blur small = much faster
                 f"[b]scale={W}:{H}:force_original_aspect_ratio=decrease[fg];"
                 f"[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,format=yuv420p[v]")
    else:
        video = f"[0:v]{','.join(v + [fill, 'setsar=1', 'format=yuv420p'])}[v]"

    if seg.info.has_audio:
        audio = f"[0:a:0]{','.join(a)}[a]"
    else:  # silent track so every segment can be joined; length follows the video
        dur = sum(e - s for s, e in keep) if keep else seg.length
        audio = f"anullsrc=r=48000:cl=stereo,atrim=duration={dur:.3f}[a]"
    return f"{video};{audio}"


def encode_segment(seg: Segment, dst: Path, args, tonemap: bool) -> Path:
    keep = None
    if args.remove_silence and seg.info.has_audio:
        keep = speech_ranges(seg, args.silence_db, args.min_silence)
    cmd = ["ffmpeg", "-y", "-v", "error"] + input_trim(seg) + ["-i", str(seg.src)]
    cmd += ["-filter_complex", build_filters(seg, keep, args.fit, tonemap),
            "-map", "[v]", "-map", "[a]",
            "-c:v", "libx264", "-preset", args.preset, "-crf", str(args.crf),
            "-profile:v", "high", "-pix_fmt", "yuv420p",
            "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
            *AUDIO_ARGS, str(dst)]
    run(cmd)
    return dst


def finish(parts: List[Path], output: Path, args, tmp: Path) -> None:
    listfile = tmp / "list.txt"
    listfile.write_text("".join(f"file '{p.as_posix()}'\n" for p in parts), encoding="utf-8")
    total = sum(probe(p).duration for p in parts)
    final_len = min(total, args.max_length) if args.max_length else total

    cmd = ["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(listfile)]
    voice = (f"loudnorm=I={TARGET_LUFS}:TP=-1.5:LRA=11,aresample=48000"
             if args.normalize else "anull")

    if args.music:
        cmd += ["-stream_loop", "-1", "-i", str(args.music)]
        fade_at = max(0.0, final_len - FADE_OUT)
        music = f"[1:a]aresample=48000,aformat=channel_layouts=stereo,volume={args.music_volume},afade=t=in:d=1"
        if args.duck:
            graph = (f"[0:a]{voice},asplit[v1][v2];{music}[m];"
                     f"[m][v2]sidechaincompress=threshold=0.03:ratio=6:attack=20:release=400[md];"
                     f"[v1][md]amix=inputs=2:duration=first:normalize=0")
        else:
            graph = f"[0:a]{voice}[v1];{music}[m];[v1][m]amix=inputs=2:duration=first:normalize=0"
        graph += f",afade=t=out:st={fade_at:.3f}:d={FADE_OUT}[a]"
    else:
        graph = f"[0:a]{voice}[a]"

    cmd += ["-filter_complex", graph, "-map", "0:v", "-map", "[a]",
            "-c:v", "copy", *AUDIO_ARGS]
    if args.max_length:
        cmd += ["-t", f"{args.max_length:.3f}"]
    cmd += ["-movflags", "+faststart", str(output)]
    run(cmd)


# ---------------------------------------------------------------- main

def main() -> None:
    p = argparse.ArgumentParser(description="Make a vertical Reel/Short from a folder of clips.")
    p.add_argument("folder", type=Path, help="folder with your clips")
    p.add_argument("-o", "--output", type=Path, default=Path("reel.mp4"))
    p.add_argument("--cuts", type=Path, help="text file listing which parts of which clips to use")
    p.add_argument("--fit", choices=["crop", "blur"], default="crop",
                   help="crop = fill the screen; blur = whole frame on a blurred background")
    p.add_argument("--remove-silence", action="store_true", help="cut out quiet pauses")
    p.add_argument("--silence-db", type=float, default=-35,
                   help="quieter than this counts as silence (default -35; try -30 in noisy places)")
    p.add_argument("--min-silence", type=float, default=0.7,
                   help="only cut pauses longer than this many seconds (default 0.7)")
    p.add_argument("--music", type=Path, help="background music file (loops if too short)")
    p.add_argument("--music-volume", type=float, default=0.15, help="0.0-1.0 (default 0.15)")
    p.add_argument("--no-duck", dest="duck", action="store_false",
                   help="don't lower the music while you're talking")
    p.add_argument("--no-normalize", dest="normalize", action="store_false",
                   help="don't even out loudness")
    p.add_argument("--max-length", type=float, help="cap the final video at this many seconds")
    p.add_argument("--crf", type=int, default=20, help="quality, lower = better/bigger (default 20)")
    p.add_argument("--preset", default="veryfast",
                   help="x264 speed preset (default veryfast; 'slow' = smaller file, much slower)")
    p.add_argument("--jobs", type=int, default=max(1, (os.cpu_count() or 2) // 2),
                   help="clips to encode at the same time")
    args = p.parse_args()

    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        sys.exit("ffmpeg/ffprobe not found. Install ffmpeg first (see top of this file).")
    if not args.folder.is_dir():
        sys.exit(f"{args.folder} is not a folder")
    if args.music and not args.music.exists():
        sys.exit(f"{args.music} not found")

    try:
        segments = load_segments(args.folder, args.cuts, args.output)
        tonemap = has_filter("zscale")
        if any(s.info.is_hdr for s in segments) and not tonemap:
            print("warning: HDR clips found but this ffmpeg has no zscale filter; "
                  "colours may look washed out. Install a full ffmpeg build to fix.")

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            parts: List[Optional[Path]] = [None] * len(segments)
            with ThreadPoolExecutor(max_workers=args.jobs) as pool:
                futures = {pool.submit(encode_segment, seg, tmp / f"seg{i:03d}.mp4", args, tonemap): i
                           for i, seg in enumerate(segments)}
                for done, fut in enumerate(as_completed(futures), 1):
                    i = futures[fut]
                    parts[i] = fut.result()
                    print(f"[{done}/{len(segments)}] encoded {segments[i].src.name}")
            print("joining and finishing audio...")
            finish([p for p in parts if p], args.output, args, tmp)
    except RuntimeError as e:
        sys.exit(str(e))

    info = probe(args.output)
    print(f"Done: {args.output} ({info.duration:.1f}s, {W}x{H}, {FPS} fps)")


if __name__ == "__main__":
    main()
