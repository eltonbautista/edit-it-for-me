#!/usr/bin/env python3
"""
reel.py - one command from a folder of clips to a finished reel.

  python3 reel.py FOLDER            render once
  python3 reel.py FOLDER --watch    leave it running: it re-renders whenever cuts.txt, reel.settings.json,
                                    narration.txt or the clips change (the app shows each new reel.mp4)

It reads everything from the folder, so there is nothing to type:
  reel.settings.json   the options set in the app (fit, music, captions, beat sync, reframe, ...)
  cuts.txt             which parts of which clips (made for you from the footage if it is missing)
  narration.txt        optional voiceover, one line per cut, spoken with macOS `say`

Steps: suggest cuts if there are none -> snap cuts to the music's beat -> follow faces in landscape clips ->
render (reel_maker.py) -> burn captions -> mix music and narration -> reel.mp4. Your cuts.txt is never changed
by the beat snapping: the snapped timings are used for the render only.
"""
import argparse
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_DIR = SCRIPT_DIR.parent.parent
WORK = ".reel-work"
OUTPUT = "reel.mp4"
WATCHED = ("cuts.txt", "reel.settings.json", "narration.txt")   # plus the music and voiceover files named in the settings


def _use_project_python() -> None:
    """Re-run under the repo's .venv (it has numpy, OpenCV, Pillow and Whisper) when there is one and it is not active."""
    venv = REPO_DIR / ".venv"
    python = venv / "bin" / "python"
    if python.exists() and Path(sys.prefix).resolve() != venv.resolve() and not os.environ.get("REEL_NO_REEXEC"):
        os.execv(str(python), [str(python), str(Path(__file__).resolve()), *sys.argv[1:]])


def _imports():
    """The heavy modules, imported only when a reel is made (so the re-exec above can happen first)."""
    sys.path.insert(0, str(SCRIPT_DIR))
    try:
        import audiomix, beats, captions, narrate, reframe, settings, style, suggest  # noqa: F401
        import reel_maker, summarize  # noqa: F401
    except ImportError as err:
        sys.exit(f"Missing {err.name}. One-time setup: python3 -m venv .venv && .venv/bin/pip install -r assets/script/requirements.txt")
    return sys.modules


def _cut_line(name: str, start: float, end: Optional[float]) -> str:
    return f"{name} {start:.3f} {end:.3f}" if end is not None else f"{name} {start:.3f} end"


VIDEO_START = 0.0214   # reel_maker's pictures start this late in every file it writes (measured)


def picture_delay(video: Path, lengths: Sequence[float]) -> float:
    """
    How far behind the plan the cuts actually land in the rendered picture, in seconds: found by looking for the
    hard cuts between different clips near where they should be. With none to look at, the constant start delay.
    """
    planned, t = [], 0.0
    for length in lengths[:-1]:
        t += length
        planned.append(t)
    cmd = ["ffmpeg", "-hide_banner", "-nostats", "-i", str(video), "-an",
           "-vf", "scale=96:-2,select='gt(scene,0.25)',showinfo", "-f", "null", "-"]
    err = subprocess.run(cmd, capture_output=True, text=True).stderr
    found = [float(line.split("pts_time:")[1].split()[0]) for line in err.splitlines() if "pts_time:" in line]
    offsets = []
    for p in planned:
        near = [f - p for f in found if abs(f - p) <= 0.25]
        if near:
            offsets.append(min(near, key=abs))
    if not offsets:
        return VIDEO_START
    offsets.sort()
    return max(0.0, min(0.12, offsets[len(offsets) // 2]))


def run(folder: Path, overrides: Optional[Dict[str, Any]] = None, say: Callable[[str], None] = print,
        transcriber: Optional[Callable] = None) -> Path:
    """Makes FOLDER/reel.mp4. `transcriber` replaces Whisper (for tests)."""
    m = _imports()
    audiomix, beats, captions, narrate, reframe = m["audiomix"], m["beats"], m["captions"], m["narrate"], m["reframe"]
    style = m["style"]
    settings, suggest, reel_maker, summarize = m["settings"], m["suggest"], m["reel_maker"], m["summarize"]
    started = time.time()

    if not folder.is_dir():
        sys.exit(f"{folder} is not a folder")
    s = settings.load(folder, overrides)
    cuts_file = folder / "cuts.txt"
    output = folder / OUTPUT

    # 0. the reference: a video whose edit yours should resemble
    profile = None
    if s["reference"]:
        found = style.ensure(folder, s["reference"], say)
        if "error" in found:
            say(f"Note: making the reel without the reference. {found['error']}")
        else:
            profile = found
            say("Reference: " + style.headline(found))

    # 1. cuts
    if not cuts_file.exists():
        say("No cuts.txt yet: suggesting cuts from the footage (scene changes, minus dark, blurry and shaky parts)")
        low, high = suggest.MIN_LENGTH, suggest.MAX_LENGTH
        target = s["maxLength"]
        if profile is not None and s["matchPacing"]:
            try:
                low, high, ref_length = style.suggest_range(profile)
                target = target if target is not None else ref_length
                say(f"Aiming for the reference's shot lengths ({low:g}-{high:g} s) and length ({target:.0f} s)")
            except ValueError:
                pass
        found = suggest.suggest_folder(folder, target=target, say=say, min_length=low, max_length=high,
                                         exclude=[s["reference"]] if s["reference"] and not style.is_link(s["reference"]) else [])
        if not found.picks:
            sys.exit("Could not suggest any cuts: every part of every clip was flagged. Write cuts.txt by hand.")
        cuts_file.write_text(suggest.format_cuts(found), encoding="utf-8")
        say(f"Wrote cuts.txt with {len(found.picks)} cuts: delete the ones you don't want")

    segments = reel_maker.load_segments(folder, cuts_file, output)
    starts = [seg.start for seg in segments]
    lengths = [seg.length for seg in segments]
    follow_reference = profile is not None and bool(s["matchPacing"])
    if follow_reference:
        caps = [seg.info.duration - seg.start for seg in segments]
        lengths = style.pace_lengths(lengths, profile, reel_maker.FPS, caps)
        say(f"Cut lengths reshaped to the reference's rhythm (reel {sum(lengths):.1f} s)")

    # 2. music, and the beat
    music = None
    music_from = 0.0
    if s["cutTimes"] and not s["music"]:
        sys.exit("cutTimes are song times, so they need music (set \"music\" in reel.settings.json)")
    if s["music"]:
        song = folder / s["music"]
        if not song.exists():
            sys.exit(f"The music file {song} is not there (reel.settings.json says \"music\": \"{s['music']}\")")
        music_from = float(s["musicStart"])
        caps = [seg.info.duration - seg.start for seg in segments]
        if s["cutTimes"]:
            try:
                lengths = beats.manual_lengths(lengths, s["cutTimes"], music_from, reel_maker.FPS, caps)
            except ValueError as err:
                sys.exit(f"cutTimes in {settings.SETTINGS_FILE}: {err}")
            say(f"Cuts placed at your {len(s['cutTimes'])} song time(s) (reel {sum(lengths):.1f} s)")
        elif s["beatSync"] and follow_reference and style.cuts_on_beat(profile) is False:
            say("The reference does not cut to its beat, so the cuts are not snapped to this song's beat either")
        elif s["beatSync"]:
            grid = beats.analyze(song, start=music_from)
            if grid is not None and grid.clear:
                music_from += grid.phase   # start the song exactly on a beat, so the reel's first frame is beat 0
                lengths = beats.snap_lengths(lengths, grid.period, reel_maker.FPS, caps)
                say(f"Beat: {60 / grid.period:.0f} bpm. Every cut now ends on a beat (reel {sum(lengths):.1f} s)")
            else:
                say("No clear beat in the music: the cuts are left as written")
        music = song

    # 3. narration: check it fits before spending time rendering
    voices: List = []
    narration_file = folder / "narration.txt"
    spoken = None
    recording = None
    if s["voiceover"]:
        recording = folder / s["voiceover"]
        if not recording.is_file():
            sys.exit(f"The voiceover file {recording} is not there (reel.settings.json says \"voiceover\": \"{s['voiceover']}\")")
        if narration_file.exists():
            say("Using your voiceover file; narration.txt is ignored")
    elif narration_file.exists():
        spoken = narrate.placements(narrate.read_lines(narration_file), lengths, 0.3)
        for text, _, _ in spoken:
            name = narrate.recording_name(text)
            if text.startswith("@") and not name:
                sys.exit("narration.txt has a line that is just '@': write the recording's file name after it, like @scene2.m4a")
            if name and not (folder / name).is_file():
                sys.exit(f"narration.txt points at the recording {folder / name}, which is not there")
        if s["removeSilence"]:
            say("Note: with 'remove pauses' on, narration timing follows the cuts as written, so it may drift")

    work = folder / WORK
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir()
    try:
        # 4. follow faces in landscape clips
        names = [Path(os.path.relpath(seg.src, folder)).as_posix() for seg in segments]
        new_starts: List[float] = list(starts)
        ends: List[Optional[float]] = [starts[i] + lengths[i] for i in range(len(segments))]
        if s["reframe"]:
            for i, seg in enumerate(segments):
                info = summarize.probe_clip(seg.src)
                display = (info["width"], info["height"])
                if not reframe.needs_reframe(*display):
                    continue
                dst = work / f"cut{i:02d}.mp4"
                if reframe.reframe_cut(seg.src, starts[i], ends[i], dst, display):
                    say(f"Following the face in {seg.src.name} ({starts[i]:.1f}-{ends[i]:.1f} s)")
                    names[i], new_starts[i], ends[i] = Path(os.path.relpath(dst, folder)).as_posix(), 0.0, None

        # 5. render the picture and the clips' own sound
        final_cuts = work / "cuts.txt"
        final_cuts.write_text("\n".join(_cut_line(n, a, b) for n, a, b in zip(names, new_starts, ends)) + "\n", encoding="utf-8")
        base = work / "base.mp4"
        cmd = [sys.executable, str(SCRIPT_DIR / "reel_maker.py"), str(folder), "-o", str(base), "--cuts", str(final_cuts),
               "--fit", s["fit"]]
        if s["removeSilence"]:
            cmd += ["--remove-silence", "--silence-db", str(s["silenceDb"]), "--min-silence", str(s["minSilence"])]
        if not s["normalize"]:
            cmd += ["--no-normalize"]
        if s["maxLength"] is not None:
            cmd += ["--max-length", str(s["maxLength"])]
        say(f"Rendering {len(segments)} cuts...")
        result = subprocess.run(cmd, capture_output=True, text=True)
        if result.returncode:
            sys.exit(f"The render failed:\n{(result.stderr or result.stdout).strip()[-1200:]}")
        video = base
        delay = picture_delay(base, lengths) if (music is not None or spoken or recording) else 0.0

        # 6. captions
        if s["captions"]:
            say("Listening for speech to caption...")
            transcribe = transcriber or captions.make_transcriber()
            captioned = work / "captioned.mp4"
            made = captions.caption_video(base, captioned, (reel_maker.W, reel_maker.H), transcribe)
            say(f"{len(made)} caption(s) burned in" if made else "No believable speech, so no captions")
            if made:
                video = captioned

        # 7. narration voices
        if spoken:
            say(f"Adding {len(spoken)} narration line(s)...")
            for n, (text, start, room) in enumerate(spoken, 1):
                name = narrate.recording_name(text)
                if name:
                    length = audiomix.duration(folder / name)
                    if length > room:
                        say(f"Note: {name} runs {length:.1f} s but its cut has {room:.1f} s: it will carry on into the next cut")
                    voices.append((folder / name, start + delay))
                    continue
                dst = work / f"line{n}.aiff"
                narrate.speak_to_fit(n, text, room, dst, s["voice"], 175)
                voices.append((dst, start + delay))

        if recording is not None:
            say(f"Laying {recording.name} over the reel at {float(s['voiceoverStart']):g} s")
            voices.append((recording, float(s["voiceoverStart"]) + delay))

        # 8. the soundtrack
        music_file = None
        if music is not None:
            music_file = work / "music.wav"
            reel_len = sum(lengths) + 5
            subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", f"{music_from:.3f}", "-t", f"{reel_len:.3f}", "-i", str(music),
                            "-vn", "-c:a", "pcm_s16le", str(music_file)], check=True)
        say("Mixing the sound...")
        final = work / "final.mp4"
        audiomix.mix(video, final, music=music_file, music_volume=float(s["musicVolume"]), duck=bool(s["duck"]), voices=voices,
                     music_delay=delay)
        os.replace(final, output)   # the app never sees a half-written reel
    finally:
        shutil.rmtree(work, ignore_errors=True)

    say(f"Done: {output} ({audiomix.duration(output):.1f} s) in {time.time() - started:.0f} s")
    return output


# ---------------------------------------------------------------- watching

def snapshot(folder: Path) -> Dict[str, Optional[int]]:
    """When each file that affects the reel was last changed (None = missing): the clips, cuts, settings, narration, music."""
    names = list(WATCHED)
    try:
        loaded = _imports()["settings"].load(folder)
    except SystemExit:
        loaded = {}   # a settings file being edited right now may be half-written: the next look will see it whole
    names += [loaded[key] for key in ("music", "voiceover") if loaded.get(key)]
    ref = loaded.get("reference")
    if ref and not _imports()["style"].is_link(ref):
        names.append(ref)
    try:
        lines = _imports()["narrate"].read_lines(folder / "narration.txt")
        names += [name for name in map(_imports()["narrate"].recording_name, lines) if name]
    except OSError:
        pass   # no narration.txt
    names += sorted(f.name for f in folder.iterdir()
                    if f.is_file() and f.suffix.lower() in {".mp4", ".mov", ".m4v", ".mkv", ".avi", ".webm", ".mts"}
                    and f.name != OUTPUT and not f.name.startswith("."))
    out: Dict[str, Optional[int]] = {}
    for name in names:
        try:
            out[name] = (folder / name).stat().st_mtime_ns
        except OSError:
            out[name] = None
    return out


def watch(folder: Path, render: Callable[[], Any], interval: float = 1.0, settle: float = 2.0,
          sleep: Callable[[float], None] = time.sleep, max_renders: Optional[int] = None,
          say: Callable[[str], None] = print) -> None:
    """Renders now, then again each time something that affects the reel changes (once it has stopped changing)."""
    renders = 0
    seen = snapshot(folder)
    while True:
        try:
            render()
        except SystemExit as err:
            say(f"Not rendered: {err}")
        except Exception as err:  # a failed render must not end the watch
            say(f"Render failed: {err}")
        renders += 1
        if max_renders is not None and renders >= max_renders:
            return
        now = snapshot(folder)
        if now == seen:   # nothing changed while it rendered: wait for something to
            say("Waiting for changes to cuts.txt, the settings, narration.txt, the music or the clips (Ctrl+C to stop)")
            while now == seen:
                sleep(interval)
                now = snapshot(folder)
        while True:   # wait until it has stopped changing (an editor saving, Claude writing a file)
            sleep(settle)
            again = snapshot(folder)
            if again == now:
                break
            now = again
        seen = now
        say("Change seen: rendering again")


def main(argv: Optional[Sequence[str]] = None) -> None:
    _use_project_python()
    sys.stdout.reconfigure(line_buffering=True)   # progress shows live even when piped to a file or another program
    p = argparse.ArgumentParser(description="One command from a folder of clips to a finished reel.")
    p.add_argument("folder", type=Path, help="the project folder")
    p.add_argument("--watch", action="store_true", help="keep running and re-render whenever something changes")
    p.add_argument("--captions", action=argparse.BooleanOptionalAction, default=None, help="burn Whisper captions in")
    p.add_argument("--beat-sync", dest="beatSync", action=argparse.BooleanOptionalAction, default=None,
                   help="snap cuts to the music's beat")
    p.add_argument("--reframe", action=argparse.BooleanOptionalAction, default=None,
                   help="follow faces when cropping landscape clips to vertical")
    p.add_argument("--music", help="music file inside the folder (overrides reel.settings.json)")
    p.add_argument("--music-start", dest="musicStart", type=float, help="seconds into the song to start from")
    p.add_argument("--voice", help="macOS say voice for narration.txt")
    p.add_argument("--reference", help="a link or a video file in the folder whose edit yours should resemble")
    p.add_argument("--voiceover", help="an audio file in the folder (your own voice, another tool's voice) laid over the reel")
    args = p.parse_args(argv)
    overrides = {k: getattr(args, k) for k in ("captions", "beatSync", "reframe", "music", "musicStart", "voice", "voiceover", "reference")}

    if args.watch:
        try:
            watch(args.folder, lambda: run(args.folder, overrides))
        except KeyboardInterrupt:
            print("\nStopped.")
    else:
        run(args.folder, overrides)


if __name__ == "__main__":
    main()
