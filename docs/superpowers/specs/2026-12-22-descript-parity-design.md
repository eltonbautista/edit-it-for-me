# Descript-style editing: design

**Date:** 2026-12-22. **Plan:** `docs/superpowers/plans/2026-12-22-descript-parity.md`

## Intent

Make Edit It For Me do what Descript does for **talking-head and interview videos**: you edit the video by editing
its transcript. Everything stays on the user's machine, free, and as simple as it can be.

**Who decided what.** Elton asked for Descript's features, a commit and push per feature, a security review and
double-check every 5 commits, no bloat, and as little approval as possible. The choices below are Claude's calls,
made on that instruction. For this project that request also replaces the CLAUDE.md rule that Elton writes the core
logic himself; the rule stands for later work.

**Goals**
- Delete, move and restore words in a script and see and hear the result at once, before rendering.
- One-click clean-up: filler words, long pauses, retakes, room noise.
- Interviews: who is speaking, several cameras, layouts, names on screen.
- Export: any shape and size, styled captions, subtitle files, shorts, a timeline for other editors.
- Existing reel projects (music, beat sync, narration, reference) keep working with their settings unchanged.

**Not goals:** accounts, cloud, collaboration, anything that needs a server or a paid API.

## What Descript has, and what we do

| Descript | Here |
| --- | --- |
| Transcription, 25 languages | `transcribe.py`: Whisper on this machine, word timings, one file per clip |
| Detect speakers | `speakers.py`: on this machine (sherpa-onnx), rename in the app |
| Text-based editing | Script view: delete, cut/paste, restore, undo/redo, search, correct words |
| Timeline / precision controls | Timeline strip with waveform and draggable cut edges |
| Remove filler words, shorten word gaps, remove retakes | Clean-up panel: finds them, you tick, one click removes |
| Edit for clarity, create clips, chapters, show notes, social posts, translate captions, Underlord | Claude, through `script.py` and a project skill. The app itself still calls no LLM |
| Studio Sound | 48 kHz speech model on this machine, then gentle voice levelling |
| Captions (dynamic) | Drawn from the corrected transcript: outline, box, or word highlight; SRT and VTT too |
| Scenes, layouts, titles, B-roll | `layers.json`: titles, lower thirds, images, B-roll, tied to the words they sit on |
| Automatic multicam, center active speaker | Angles lined up by their sound, picture follows who is speaking |
| Green screen | Background blur, colour or image, cut out by a person model |
| Aspect ratio, 4K export | 9:16, 16:9, 1:1, 4:5 at 720, 1080 or 2160, 24 to 60 fps |
| Compositions / clips | Shorts: extra cut lists in the same folder, each with its own options and render |
| Screen and camera recording, teleprompter | Recorded in the browser, straight into the folder |
| Timeline export | `exports/reel.xml` (Final Cut 7 XML: Premiere and DaVinci Resolve) |

**Left out, and why**

| Descript | Why not |
| --- | --- |
| Voice cloning, Regenerate, lip sync, dubbing, avatars | Need large GPU models or paid services; cloning a voice also needs a consent process |
| Eye Contact | No small, openly licensed local model does this well |
| Rooms (remote recording), comments, team features, brand sharing, publish pages | Need a server and accounts |
| Stock media, AI images and video | Need paid services |

## Constraints

- The app never renders, never runs programs, makes no network calls and calls no LLM.
- `assets/script/reel_maker.py` is not modified. `cuts.txt` keeps its format and stays the only record of the edit.
- `ProjectStore` is the only app code that touches the file system.
- Python 3.9, no PyTorch. Chromium browsers only.
- Scripts download only: a reference link the user gave; the models listed in `models.py`, each checked against a fixed SHA-256; and Whisper's model, which faster-whisper fetches from Hugging Face the first time (neither pinned nor checked by us).

## Approaches considered

1. **Keep the shape (chosen).** The app edits files; `reel.py --watch` does the heavy work; both meet in the folder.
   The app gains a live preview, so editing never waits for a render. Cost: the user keeps one terminal open.
2. **Add a local server** so the app can start jobs. Nicer to use, but adds a process, an API and a security surface,
   and undoes a deliberate rule of this project. `status.json` gives most of the benefit.
3. **Desktop app (Electron/Tauri).** Same benefits, much more to build and ship.

## Design

### The script is a view of `cuts.txt`

`cuts.txt` says which parts of which clips play, in order. `transcripts/<clip>.json` says when each word is spoken.
The script is worked out from the two: a word shows if its midpoint is inside a cut. Deleting words splits or trims cuts;
moving words moves cuts. There is no second edit file to keep in step, Claude can still edit `cuts.txt`, and undo is a
list of earlier cut lists.

Correcting a word's text changes the transcript only (so captions are right); it never changes the picture.

### Frame-exact rendering

Measured on 80 word-sized cuts: `reel_maker.py` came out 2.6 s longer than planned (52.03 s for 49.45 s) with 36 frame
gaps. A prototype that rounds every cut to whole frames and joins raw sound gave exactly the 1481 planned frames, no
gaps, in half the time. So `reel.py` gets its own renderer:

- `render.py`: each run of continuous footage is one *shot*, encoded once in parallel and kept in `.reel-cache/`, so
  a re-render only encodes what changed.
- `soundtrack.py`: each clip's sound is decoded once (cleaned by Studio Sound if on), then cut in whole samples with a
  5 ms fade at each join so cuts never click.

`reel_maker.py` stays as the standalone tool, and `reel.py` still uses its `cuts.txt` reader.

### Speech

- Whisper stretches words over silences (a test word covered a 1.5 s pause), so word edges are tightened against the
  sound's loudness before anything uses them.
- Whisper may drop an "um" in real speech. A prompt with fillers in it encourages it to keep them. One it still drops
  can't be found by the clean-up, and the README says so.
- Transcripts are made once per clip. After that the file belongs to the app; the scripts only replace it if the clip's
  size changes, or if it has no words and another `language` is then set.

### Files in the project folder (new)

| File | Written by | Holds |
| --- | --- | --- |
| `transcripts/<clip>.json` | `reel.py` once, then the app | Words, speakers, loudness for the waveform |
| `layers.json` | the app or Claude | Titles, B-roll, angle choices, tied to clip times |
| `shorts/<name>.txt`, `.settings.json`, `.mp4` | the app or Claude; `reel.py` renders | Extra versions |
| `status.json` | `reel.py` | What it is doing now, shown in the app |
| `exports/` | `reel.py`, Claude | Subtitles, transcript, timeline XML, chapters, posts |
| `.reel-cache/` | `reel.py` | Safe to delete |

### Security

- File names from `layers.json`, settings and `cuts.txt` must stay inside the project folder.
- No shell: every program is started with an argument list. Names written into ffmpeg list files are escaped.
- The models listed in `models.py` are fetched over HTTPS to `~/.cache/edit-it-for-me/`, checked by SHA-256, and only the named file is taken from an archive. Whisper's model is kept in the Hugging Face cache; the copy there is used without asking the network.

## Known limits

- Tests use computer voices, because no real interview footage is in the repo. Speaker detection, retake finding and
  filler finding need a check on a real recording.
- The live preview shows the main camera, captions and titles. Angle switching, backgrounds and Studio Sound show in the render.
- Background replacement can leave rough edges around hair.
