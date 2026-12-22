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

Steps: suggest cuts if there are none -> snap cuts to the music's beat -> take out pauses -> follow faces in
landscape clips -> render (render.py, soundtrack.py) -> burn captions -> mix music and narration -> reel.mp4. Your
cuts.txt is never changed by the beat snapping: the snapped timings are used for the render only.
.reel-cache/ keeps what has been encoded and decoded, so the next render only does what changed.
"""
import argparse
import os
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_DIR = SCRIPT_DIR.parent.parent
WORK = ".reel-work"
CACHE = ".reel-cache"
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
        import audiomix, beats, captions, narrate, reframe, render, settings, soundtrack, style, suggest  # noqa: F401
        import reel_maker, summarize  # noqa: F401
    except ImportError as err:
        sys.exit(f"Missing {err.name}. One-time setup: python3 -m venv .venv && .venv/bin/pip install -r assets/script/requirements.txt")
    return sys.modules


def _trimmed(shots: Sequence, frames: int) -> List:
    """The shots, cut off after `frames` frames."""
    out = []
    for shot in shots:
        if frames <= 0:
            break
        out.append(replace(shot, frames=min(shot.frames, frames)))
        frames -= shot.frames
    return out


def run(folder: Path, overrides: Optional[Dict[str, Any]] = None, say: Callable[[str], None] = print,
        transcriber: Optional[Callable] = None) -> Path:
    """Makes FOLDER/reel.mp4. `transcriber` replaces Whisper (for tests)."""
    m = _imports()
    audiomix, beats, captions, narrate, reframe = m["audiomix"], m["beats"], m["captions"], m["narrate"], m["reframe"]
    style, render, soundtrack = m["style"], m["render"], m["soundtrack"]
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

    # 3. the pieces of footage each cut plays, without its pauses when those are to go
    pieces = [[(seg.src, seg.start, length)] for seg, length in zip(segments, lengths)]
    if s["removeSilence"]:
        def spoken_parts(seg, length):
            if not seg.info.has_audio:
                return [(seg.src, seg.start, length)]
            cut = reel_maker.Segment(seg.src, seg.start, seg.start + length, seg.info)
            return [(seg.src, seg.start + a, b - a)
                    for a, b in reel_maker.speech_ranges(cut, float(s["silenceDb"]), float(s["minSilence"]))]

        with ThreadPoolExecutor() as pool:
            pieces = list(pool.map(spoken_parts, segments, lengths))
    fps = reel_maker.FPS
    lengths = [sum(shot.frames for shot in render.make_shots(cut, fps)) / fps for cut in pieces]   # as they will play

    # 4. narration: check it fits before spending time rendering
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

    work = folder / WORK
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir()
    try:
        shots = render.make_shots([piece for cut in pieces for piece in cut], fps)
        if s["maxLength"]:
            shots = _trimmed(shots, round(s["maxLength"] * fps))
        cache = folder / CACHE
        fmt = render.Format(reel_maker.W, reel_maker.H, fps)
        try:
            # 5. follow faces in landscape clips, then render the picture and the clips' own sound
            crops = {}
            if s["reframe"]:
                sizes = {src: summarize.probe_clip(src) for src in {shot.src for shot in shots}}
                for shot in shots:
                    start, end = shot.start / fps, (shot.start + shot.frames) / fps
                    display = (sizes[shot.src]["width"], sizes[shot.src]["height"])
                    crop = reframe.crop_filter(shot.src, start, end, display, fmt.width / fmt.height, cache=cache)
                    if crop:
                        say(f"Following the face in {shot.src.name} ({start:.1f}-{end:.1f} s)")
                        crops[shot] = crop
            say(f"Rendering {len(segments)} cuts...")
            video = render.render_picture(shots, fmt, s["fit"], cache, crops, say)
            sounds = {src: soundtrack.clip_sound(src, cache) for src in {shot.src for shot in shots}}
            sound = work / "sound.wav"
            soundtrack.assemble(shots, fps, sounds, sound)
            for unused in set(cache.glob("sound-*")) - set(sounds.values()):   # decoded sound is big: 690 MB an hour
                unused.unlink()
        except RuntimeError as err:
            sys.exit(f"The render failed:\n{str(err)[-1200:]}")

        # 6. captions
        if s["captions"]:
            say("Listening for speech to caption...")
            transcribe = transcriber or captions.make_transcriber()
            captioned = work / "captioned.mp4"
            # the picture is silent, so Whisper listens to the sound that goes with it
            made = captions.caption_video(video, captioned, (fmt.width, fmt.height), lambda _: transcribe(sound))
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
                    voices.append((folder / name, start))
                    continue
                dst = work / f"line{n}.aiff"
                narrate.speak_to_fit(n, text, room, dst, s["voice"], 175)
                voices.append((dst, start))

        if recording is not None:
            say(f"Laying {recording.name} over the reel at {float(s['voiceoverStart']):g} s")
            voices.append((recording, float(s["voiceoverStart"])))

        # 8. the soundtrack
        music_file = None
        if music is not None:
            music_file = work / "music.wav"
            reel_len = sum(lengths) + 5
            subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", f"{music_from:.3f}", "-t", f"{reel_len:.3f}", "-i", str(music),
                            "-vn", "-c:a", "pcm_s16le", str(music_file)], check=True)
        say("Mixing the sound...")
        final = work / "final.mp4"
        audiomix.mix(video, sound, final, music=music_file, music_volume=float(s["musicVolume"]), duck=bool(s["duck"]),
                     voices=voices, normalize=bool(s["normalize"]))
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
