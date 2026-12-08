# Edit It For Me

A small local web app for editing vertical reels with Claude, without spending tokens on watching footage.

Claude reads a short text summary of your clips, picks the best moments, and writes a `cuts.txt`. A free local script (`ffmpeg`) renders it. You see the result here, tweak the cuts by hand or tell Claude what to change, and render again. The app is the window onto that loop: it shows and edits the files in your project folder. **It never renders and never calls an LLM**, and your videos never leave your machine.

## How the loop works

1. **Summarize.** `summarize.py` writes `summary.txt` and `summary.json` into your clips folder: names, lengths, scene changes and (optionally) a Whisper transcript of what you say. A few hundred tokens instead of hours of video.
2. **Cut.** Claude reads the summary and writes `cuts.txt`, for example "the bit where you say the river's on fire".
3. **Render.** `reel_maker.py` turns the cuts into a 1080x1920 `reel.mp4`. Rendering costs nothing.
4. **Review and adjust.** Watch the result in the app. Edit the cuts yourself (trim, reorder, split, duplicate, delete, add), or ask Claude in the terminal ("drop cut 4", "use more of the boat"). The app picks up Claude's changes to `cuts.txt` within a couple of seconds, and Claude picks up yours.

## What the app does

- **Storyboard shot list** of every cut: edit In/Out times, drag to reorder, split, duplicate, delete, add a cut from the preview's playhead. Warnings for missing clips, cuts past a clip's end, and a running length against an optional cap (30, 60, 90 s).
- **Safe sync with Claude.** Edits are saved to `cuts.txt` shortly after you make them. If Claude rewrites the file while you have unsaved edits, you choose which version to keep, so nothing is overwritten silently. If a line can't be parsed, the app goes read-only and leaves the file alone.
- **Your file stays yours.** Lines, comments, spacing and line endings you didn't touch are written back exactly as they were.
- **Preview** of the latest `reel.mp4`, or of any source clip.
- **Summary notes** on the selected cut: what was said and where the picture changes inside it.
- **Options and command.** Fit (crop or blurred sides), remove pauses, music with ducking, loudness, length cap. The app shows the matching `reel_maker.py` command with a Copy button.
- **Recent folders**, remembered between visits.

## Requirements

- Node.js 20.19+ or 22.12+ (what Vite requires)
- A **Chromium-based browser** (Chrome, Edge, Brave, Arc). The app uses the File System Access API to read and write your folder; Firefox and Safari don't support it.
- Python 3.8+ (as `python3`) and `ffmpeg` (with `ffprobe`) on your PATH, for the scripts
- Optional: `pip install faster-whisper` for transcripts

## Getting started

```bash
npm install
npm run dev
```

Open the address Vite prints (usually <http://localhost:5173>) in a Chromium browser and choose **Open folder**. The folder is the one holding your clips.

To produce a summary and a render, run the scripts from the repo root:

```bash
# 1. Summarize the clips (add --no-transcript to skip Whisper)
python3 assets/script/summarize.py /path/to/clips

# 2. Write your editing plan in the app's "Editing plan" box (it saves plan.txt), then ask Claude to
#    read /path/to/clips/summary.txt and plan.txt and write /path/to/clips/cuts.txt

# 3. Render (the app shows this command, with your current options, and can copy it)
python3 assets/script/reel_maker.py /path/to/clips -o /path/to/clips/reel.mp4 --cuts /path/to/clips/cuts.txt

# 4. Optional voiceover: one line per cut in /path/to/clips/narration.txt, spoken with macOS say.
#    Writes reel_narrated.mp4 and leaves reel.mp4 alone. Re-run it after every render.
python3 assets/script/narrate.py /path/to/clips --voice Samantha
```

The command the app copies finds your folder by name under your home folder and already knows where `reel_maker.py` is, so it works from any directory. If several folders share a name, paste the one you want into the command box's "Folder path" field.

### `cuts.txt` format

One segment per line, in the order you want them. Times are seconds, `mm:ss` or `hh:mm:ss`; `end` means the end of the clip. Filenames may contain spaces. Lines starting with `#` are comments, and the app shows the ones above a cut as that cut's note.

```text
# the river's on fire
IMG_0012.MOV      0:03  0:11
beach day 2.mov   12.5  end
```

## Project folder

The app works with these files in the folder you open:

| File | Written by | Purpose |
| --- | --- | --- |
| `cuts.txt` | Claude, or you in the app | Which parts of which clips, in order |
| `summary.txt`, `summary.json` | `summarize.py` | What's in each clip |
| `plan.txt` | you, in the app | Your editing plan, for Claude to read |
| `reel.settings.json` | the app | Your options (fit, music, cap, ...) |
| `reel.mp4` | `reel_maker.py` | The latest render |
| `narration.txt` | Claude, or you | Optional voiceover: one line per cut |
| `reel_narrated.mp4` | `narrate.py` | The render with the voiceover |

## Development

```bash
npm run dev      # start the app
npm test         # Vitest, once
npm run build    # typecheck and production build
npm run lint     # oxlint

# summarize.py tests (one-time setup first)
python3 -m venv .venv && .venv/bin/pip install pytest
.venv/bin/python -m pytest assets/script/tests -v
```

Stack: React, Vite and TypeScript (`strict`). State is a `useReducer` plus context; the only code that touches the file system is `ProjectStore` (`src/store/`). The File System Access implementation is the first one, and the interface is the seam where a server-backed store could go later.

```text
src/core        cuts.txt parser/serializer, cut operations, time helpers, command builder
src/store       ProjectStore interface, in-memory and File System Access stores, recent folders
src/state       reducer and provider: sync, debounced saves, conflicts
src/components  the Storyboard UI
assets/script   reel_maker.py, summarize.py
docs/superpowers/  design spec and implementation plan
```

`reel_maker.py` defines the `cuts.txt` contract and is deliberately left unmodified. See [`CLAUDE.md`](CLAUDE.md) for the project's working conventions.

## License

[MIT](LICENSE)
