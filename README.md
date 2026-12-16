# Edit It For Me

A small local web app for editing vertical reels with Claude, without spending tokens on watching footage.

Claude reads a short text summary of your clips, picks the best moments, and writes a `cuts.txt`. A free local script (`ffmpeg`) renders it. You see the result here, tweak the cuts by hand or tell Claude what to change, and render again. The app is the window onto that loop: it shows and edits the files in your project folder. **It never renders and never calls an LLM**, and your videos never leave your machine.

## How the loop works

1. **Plan.** Write what you want in the app's **Editing plan** box (it saves `plan.txt`), or skip it: with no `cuts.txt`, the render step suggests cuts for you.
2. **Cut.** Ask Claude to read `plan.txt` and write `cuts.txt`, or edit the cuts yourself in the app. Claude works from `summarize.py`'s short text summary of your clips (names, lengths, scene changes, a Whisper transcript), so no tokens go on watching footage.
3. **Render.** One command, `reel.py`, does everything else (below). Leave it running with `--watch` and it re-renders every time you change something.
4. **Review.** Watch the result in the app and adjust: edit the cuts by hand, change an option, or tell Claude ("drop cut 4"). The app picks up Claude's changes to `cuts.txt` within a couple of seconds, and Claude picks up yours.

### What `reel.py` does for you

One command reads everything from the project folder (`reel.settings.json`, `cuts.txt`, `narration.txt`), so there are no flags to remember:

- **Suggested cuts** when there is no `cuts.txt`: scene changes (ffmpeg), minus **junk** (very dark, blurry or shaky stretches), trimmed to the talking in quiet clips, at most 6 s of each shot's sharpest moment. Delete the ones you don't want.
- **Beat sync:** finds the song's beat and moves every cut's end to the nearest beat, in whole frames so it never drifts. Your `cuts.txt` isn't changed; the snapped timings are used for the render only. "Music starts at" picks where in the song to begin (it starts on the first beat after that), so there is no need to trim the song by hand.
- **Your own cut times:** if the song changes somewhere the steady beat can't see (a new section at 0:12), type those moments into "Cut at song times" (`cutTimes` in the settings, e.g. `0:12, 0:21.5`). Each time is where a cut ends, in the song's own clock, so the cut lands exactly there and beat snapping is skipped. Cuts after the last time keep the length written in `cuts.txt`. Blank means automatic.
- **Auto-reframe:** a landscape clip is cropped to vertical around the faces in it (OpenCV), panning smoothly as they move. Clips with no face keep the usual middle crop.
- **Captions:** Whisper transcribes what is said and the subtitles are burned in. Whisper invents words from wind and engine noise, so every line is checked first (its own confidence, repeated text, stray characters from other alphabets) and a clip with no real speech gets no captions.
- **Narration:** one line per cut in `narration.txt`, spoken with macOS `say` (pick any installed voice in "Narration voice"), with the music dipping under the voice.
- **Make it like this one (reference):** paste a YouTube, Instagram or TikTok link, or save a video in the folder and type its name, in the **Reference** box. `style.py` takes it apart on your computer: shot lengths and whether it speeds up, the music's tempo and whether the cuts land on the beat, loudness, brightness, how much moves, and one picture of twelve frames. The download (low resolution) is deleted as soon as it is measured; only `style.json`, `style.txt` and `style-sheet.jpg` stay, and `style.txt` is a few lines, so showing it to Claude costs a few hundred tokens instead of tens of thousands for frames. With **Match its pacing** on, your cuts are reshaped to its rhythm (same total length, same shape: slow start, quick middle...), a missing `cuts.txt` is suggested with its shot lengths and length, and if the reference clearly ignores the beat your cuts are not snapped to the song's beat either. Your `cuts.txt` is never rewritten. Instagram and TikTok sometimes refuse downloads: the box then shows the reason, and saving the video into the folder works every time.
- **A recording per cut:** in `narration.txt`, write `@scene2.m4a` instead of a sentence and that file is used for the cut, starting 0.3 s in. Spoken lines and recordings can be mixed in one file. A recording longer than its cut gets a warning and carries on into the next cut.
- **Your own voice, or another AI voice:** put a recording in the folder (a voice memo, or a file made by any other text-to-speech tool) and name it in "Voiceover file" (`voiceover`), with "Voiceover starts at" for where it begins in the reel. It replaces `narration.txt`, is levelled, and the music dips under it.
- **The mix:** the clips' sound, the song (fade in and out, optional ducking) and the voice, levelled so each can be heard. Music and voice are timed against where the cuts really land in the picture.

Everything runs on your machine. Nothing is uploaded, and the app itself still never renders or calls an LLM.

## What the app does

- **Storyboard shot list** of every cut: edit In/Out times, drag to reorder, split, duplicate, delete, add a cut from the preview's playhead. Warnings for missing clips, cuts past a clip's end, and a running length against an optional cap (30, 60, 90 s).
- **Safe sync with Claude.** Edits are saved to `cuts.txt` shortly after you make them. If Claude rewrites the file while you have unsaved edits, you choose which version to keep, so nothing is overwritten silently. If a line can't be parsed, the app goes read-only and leaves the file alone.
- **Your file stays yours.** Lines, comments, spacing and line endings you didn't touch are written back exactly as they were.
- **Preview** of the latest `reel.mp4`, or of any source clip.
- **Summary notes** on the selected cut: what was said and where the picture changes inside it.
- **Options and command.** Fit, remove pauses, music (with ducking, beat sync and where the song starts), captions, face-following, narration voice, loudness, length cap. Options are saved to `reel.settings.json` and read by `reel.py`, so the command you copy has none in it.
- **Editing plan** box that saves `plan.txt` for Claude to read.
- **Recent folders**, remembered between visits.

## Requirements

- Node.js 20.19+ or 22.12+ (what Vite requires)
- A **Chromium-based browser** (Chrome, Edge, Brave, Arc). The app uses the File System Access API to read and write your folder; Firefox and Safari don't support it.
- Python 3.9+ (as `python3`) and `ffmpeg` (with `ffprobe`) on your PATH, for the scripts
- The `.venv` from the setup step (numpy, OpenCV, Pillow, faster-whisper). Whisper downloads its model the first time captions or transcripts are used, and keeps it.
- macOS for narration (`say`); everything else is portable

## Getting started

```bash
# one-time setup
npm install
python3 -m venv .venv && .venv/bin/pip install -r assets/script/requirements.txt

npm run dev
```

Open the address Vite prints (usually <http://localhost:5173>) in a Chromium browser and choose **Open folder**. The folder is the one holding your clips.

Then, in the **Make the reel** box, copy **Keep rendering while I edit** and paste it into a terminal once. That's the whole workflow: it renders now, and again whenever you change the cuts, the options, `narration.txt` or the clips, and the app shows each new `reel.mp4`. (**Render once** does a single render and stops.)

The command finds your folder by name under your home folder and already knows where `reel.py` is, so it works from any directory. If several folders share a name, paste the one you want into the "Folder path" field. `reel.py` runs itself under the repo's `.venv`, so a plain `python3` is enough.

Optional: `python3 assets/script/summarize.py /path/to/clips` writes `summary.txt` and `summary.json` (clip lengths, scene changes and a Whisper transcript) for Claude to read and for the app's cut notes. `python3 assets/script/suggest.py /path/to/clips --target 30` prints suggested cuts without rendering.

### `cuts.txt` format

One segment per line, in the order you want them. Times are seconds, `mm:ss` or `hh:mm:ss`; `end` means the end of the clip. Filenames may contain spaces. Lines starting with `#` are comments, and the app shows the ones above a cut as that cut's note.

```text
# the river's on fire
IMG_0012.MOV      0:03  0:11
beach day 2.mov   12.5  end
```

## Project folder

The app and `reel.py` work with these files in the folder you open:

| File | Written by | Purpose |
| --- | --- | --- |
| `cuts.txt` | Claude, you in the app, or `reel.py` when there is none | Which parts of which clips, in order |
| `plan.txt` | you, in the app | Your editing plan, for Claude to read |
| `reel.settings.json` | the app | Your options (fit, music, beat sync, captions, reframe, ...) |
| `style.json`, `style.txt`, `style-sheet.jpg` | `reel.py` (style.py) | The breakdown of your reference video |
| `narration.txt` | Claude, or you | Optional voiceover: one line per cut (`-` keeps a cut silent) |
| your voiceover file | you | Optional recording named by `voiceover` in the settings; used instead of `narration.txt` |
| `summary.txt`, `summary.json` | `summarize.py` | What's in each clip |
| `reel.mp4` | `reel.py` | The latest render |
| `.analysis-cache.json`, `.summary-cache.json` | the scripts | Hidden caches so a second run is fast |

## Development

```bash
npm run dev      # start the app
npm test         # Vitest, once
npm run build    # typecheck and production build
npm run lint     # oxlint

# script tests (needs the one-time .venv setup above; includes a real Whisper run when the model is cached)
.venv/bin/python -m pytest assets/script/tests -v
```

Stack: React, Vite and TypeScript (`strict`). State is a `useReducer` plus context; the only code that touches the file system is `ProjectStore` (`src/store/`). The File System Access implementation is the first one, and the interface is the seam where a server-backed store could go later.

```text
src/core        cuts.txt parser/serializer, cut operations, time helpers, command builder
src/store       ProjectStore interface, in-memory and File System Access stores, recent folders
src/state       reducer and provider: sync, debounced saves, conflicts
src/components  the Storyboard UI
assets/script   reel.py (the one command), reel_maker.py (the renderer, unmodified), suggest.py, junk.py, beats.py,
                reframe.py, captions.py, audiomix.py, narrate.py, summarize.py, settings.py
docs/superpowers/  design spec and implementation plan
```

`reel_maker.py` defines the `cuts.txt` contract and is deliberately left unmodified. See [`CLAUDE.md`](CLAUDE.md) for the project's working conventions.

## License

[MIT](LICENSE)
