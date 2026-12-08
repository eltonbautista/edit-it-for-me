"""
audiomix.py - the final soundtrack: the clips' own audio, optional music, optional narration.

The music chain is reel_maker.py's own (fade in, volume, optionally lowered under the clips' sound, fade out) so
a reel sounds the same whichever script mixed it. On top of that the music also dips under narration, and the
narration is levelled so it sits clearly above the music. The picture is copied untouched.
"""
import shutil
import subprocess
from pathlib import Path
from typing import List, Optional, Sequence, Tuple

FADE_IN = 1.0
FADE_OUT = 1.5
NARRATION_LUFS = -11
AUDIO_ARGS = ["-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "192k"]
STEREO = "aresample=48000,aformat=channel_layouts=stereo"

Voice = Tuple[Path, float]  # (audio file, seconds into the reel at which it starts)


def duration(path: Path) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                         check=True, capture_output=True, text=True).stdout
    return float(out.strip())


def video_duration(path: Path) -> float:
    """Length of the picture alone. A joined soundtrack can run a little longer than it (each AAC piece has padding)."""
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=duration",
                          "-of", "csv=p=0", str(path)], capture_output=True, text=True).stdout.strip()
    try:
        return float(out)
    except ValueError:
        return duration(path)


def build_graph(n_voices: int, music: bool, music_volume: float, duck: bool, length: float, fade_out: float,
                music_delay_ms: int = 0) -> str:
    """The -filter_complex for: input 0 = the reel (its audio is the bed), input 1 = music (if any), then voices."""
    first_voice = 2 if music else 1
    parts: List[str] = []
    mixed = ["bed"]

    bed_key = "bedkey"
    parts.append(f"[0:a]{STEREO}" + (",asplit[bed][bedkey]" if music and duck else "[bed]"))

    voice_key = "voicekey"
    if n_voices:
        for i in range(n_voices):
            n = first_voice + i
            parts.append(f"[{n}:a]{STEREO},adelay={{ms{i}}}:all=1[v{i}]")
        joined = "".join(f"[v{i}]" for i in range(n_voices))
        parts.append(f"{joined}amix=inputs={n_voices}:normalize=0,loudnorm=I={NARRATION_LUFS}:TP=-1.0,aresample=48000,apad"
                     + (",asplit[voice][voicekey]" if music else "[voice]"))
        mixed.append("voice")

    if music:
        late = f",adelay={music_delay_ms}:all=1" if music_delay_ms > 0 else ""   # the picture runs a little behind the clock
        parts.append(f"[1:a]{STEREO}{late},volume={music_volume},afade=t=in:d={FADE_IN}[m0]")
        current = "m0"
        if duck:
            parts.append(f"[{current}][{bed_key}]sidechaincompress=threshold=0.03:ratio=6:attack=20:release=400[m1]")
            current = "m1"
        if n_voices:
            parts.append(f"[{current}][{voice_key}]sidechaincompress=threshold=0.02:ratio=5:attack=20:release=350[m2]")
            current = "m2"
        mixed.append(current)

    tail = f"amix=inputs={len(mixed)}:duration=first:normalize=0"
    if music:
        tail += f",afade=t=out:st={max(0.0, length - fade_out):.3f}:d={fade_out}"
    parts.append("".join(f"[{name}]" for name in mixed) + tail + "[a]")
    return ";".join(parts)


def mix(video: Path, output: Path, music: Optional[Path] = None, music_volume: float = 0.5, duck: bool = True,
        voices: Sequence[Voice] = (), fade_out: float = FADE_OUT, music_delay: float = 0.0) -> None:
    """Writes `output`: `video` with its audio replaced by the mix. With nothing to add it is just a copy."""
    if music is None and not voices:
        if video != output:
            shutil.copyfile(video, output)
        return
    length = video_duration(video)
    graph = build_graph(len(voices), music is not None, music_volume, duck, length, fade_out, round(music_delay * 1000))
    for i, (_, start) in enumerate(voices):
        graph = graph.replace(f"{{ms{i}}}", str(round(start * 1000)))
    cmd = ["ffmpeg", "-y", "-v", "error", "-i", str(video)]
    if music is not None:
        cmd += ["-stream_loop", "-1", "-i", str(music)]
    for path, _ in voices:
        cmd += ["-i", str(path)]
    cmd += ["-filter_complex", graph, "-map", "0:v", "-map", "[a]", "-c:v", "copy", *AUDIO_ARGS,
            "-t", f"{length:.3f}", "-movflags", "+faststart", str(output)]
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError(f"mixing the audio failed:\n{result.stderr.strip()[-800:]}")
