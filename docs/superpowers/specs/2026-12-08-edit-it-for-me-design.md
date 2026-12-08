# Edit It For Me: design

Status: draft for approval. Date: 2026-12-08.

## Intent and why

Edit It For Me is a local web app, in the "B · Storyboard" layout from
`assets/reel-studio-3-directions.html`, that makes a Claude-driven reel editing
workflow cheap and visible.

The workflow (Claude is the editor, so tokens are the scarce resource):

1. `summarize.py` writes a compact text summary of the clips: names, lengths,
   scene changes, Whisper transcript.
2. Claude reads the summary, picks the best moments and writes `cuts.txt`.
3. Claude runs `reel_maker.py`. Rendering is free (local ffmpeg, no tokens).
4. The user watches the result and gives short feedback ("drop cut 4"); Claude
   edits `cuts.txt` and re-renders.

The app is the human's window onto that loop. It shows `cuts.txt` as a shot list
with exact In/Out times, lets the user make small edits by hand for zero tokens,
and shows the summary and the latest render. The user talks to Claude in the
terminal; the app only mirrors and edits files on disk.

Secondary goal: the user is learning React + TypeScript (knows Vue 3), so the
code should be a good teaching codebase and the user writes the interesting
logic themselves.

## Goals

- Read and write `cuts.txt` in a project folder without breaking
  `reel_maker.py`'s format or losing `#` comment lines.
- Show cuts as a Storyboard shot list: thumbnail, source file, In/Out boxes,
  duration, length-vs-cap meter, warnings (past clip end, over cap).
- Edit cuts by hand: trim In/Out, reorder, delete, duplicate, split, add from
  preview.
- Show the clip summary (scene changes, transcript lines) next to the relevant
  shots so the user sees why Claude picked them.
- Play the latest `reel.mp4` in the phone preview panel.
- Show the options (fit, remove pauses, music, loudness, max length) and show the
  exact `reel_maker.py` command they produce, with a copy button.
- Pick up changes Claude makes to files on disk within about 1-2 seconds.
- Isolate all file access behind a `ProjectStore` interface so a server-backed
  store can replace the browser one later.

## Non-goals (v1)

- Rendering from the app (no spawning ffmpeg or Python).
- Any upload backend, accounts, or cloud storage (the seam exists; the
  implementation doesn't).
- Calling Claude or any LLM from the app.
- A timeline view; mockups A and C; mobile layout.
- Firefox/Safari support (needs the File System Access API).

## Anti-goals (failure even if it technically works)

- The app becomes a token-spending path or needs an API key.
- The app rewrites `cuts.txt` in a way that changes Claude's or the script's
  view of it (reformatting every line, dropping comments).
- The app silently overwrites a change Claude just made.
- UI code that hides the logic the user wants to write and learn from.

## Constraints

- React + Vite + TypeScript (strict). Chromium-based browser.
- `reel_maker.py` is unchanged by this project. `cuts.txt` format is its
  contract: `filename start end` per line, `end` allowed, `#` comments, filenames
  may contain spaces.
- Videos stay on the user's machine. Thumbnails and preview come from `<video>`
  elements on local file handles.
- HDR iPhone clips may not play in the browser. The UI shows "can't preview in
  this browser" and the times stay editable by hand (as in the mockup).

## Approaches considered

How the browser gets at the project folder:

1. **Browser-only, File System Access API.** No server; Chromium only; can't
   run the script.
2. **Vite dev-server plugin** with a watch API and a render endpoint. Works
   everywhere and can render, but only while `npm run dev` runs, and adds Node
   code to a React-learning project.
3. **`ProjectStore` interface, with approach 1 as the first implementation**
   (chosen). Honors "no backend for now" and gives the seam for a later server
   store (approach 2 or a real upload backend).

Chosen by the user: 3. The summary helper goes in its own file, `summarize.py`,
not inside `reel_maker.py` (the render script stays dependency-light).

## Design

### Project folder (the shared contract)

One project = one folder. Everyone reads and writes it: user, app, Claude.

```
my-trip/
  IMG_2041.MOV ...        source clips
  summary.txt             compact, for Claude (written by summarize.py)
  summary.json            same data, structured, for the app
  cuts.txt                the edit (Claude and the app both write it)
  plan.txt                the user's editing plan (the app writes it, Claude reads it)
  narration.txt           optional voiceover, one line per cut (spoken by reel.py with macOS say)
  reel.settings.json      fit, removeSilence, silenceDb, minSilence,
                          music, musicVolume, duck, normalize, maxLength
  reel.mp4                latest render (written by reel_maker.py)
```

`reel.settings.json` exists so Claude and the app agree on options without
retyping flags. Claude builds the command from it. The app builds the same
command string for its copy button.

### `summarize.py` (new, in `assets/script/`)

- Input: project folder. Output: `summary.txt` and `summary.json`.
- Per clip: filename, duration, resolution, HDR flag, has-audio, scene-change
  timestamps (ffmpeg `select='gt(scene,T)'`), and a Whisper transcript with
  segment timestamps.
- `summary.txt` is written to be cheap to read: one block per clip, one line per
  transcript segment (`0:12 "the river's on fire"`), scene changes as a single
  line of timestamps.
- Whisper is optional (`--no-transcript`); the model is a flag (default
  `faster-whisper` small, my call).
- Results are cached by file name + size + mtime so re-runs are fast.

### App structure (React + TS)

- `store/ProjectStore.ts`: the interface (`open`, `readCuts`, `writeCuts`,
  `readSummary`, `readSettings`, `writeSettings`, `readClip`, `watch`).
- `store/FsAccessStore.ts`: first implementation (File System Access API,
  directory handle persisted in IndexedDB; `watch` polls `lastModified`).
- `core/cutsFile.ts`: parse and serialize `cuts.txt`, preserving comments (a
  comment line above a cut is kept as that cut's `note`).
- `core/cutOps.ts`: pure functions: trim, move, split, duplicate, remove, total
  length, cap overflow, past-end checks.
- `core/command.ts`: settings -> the `reel_maker.py` command string.
- State: `useReducer` + context (Pinia-sized; no extra state library).
- UI: components matching the mockup: rail, project list (recent folders),
  shot list, phone preview, media panel, options panel. Plain CSS using the
  mockup's custom properties.
- Tests: Vitest for `core/` (the pure logic).

### Sync rule between app and Claude (my call)

The app writes `cuts.txt` after an edit (debounced). While watching, if the
file's `lastModified` differs from the last write the app made, it reloads from
disk. If the user has an unsaved local edit at that moment, the app shows a
"changed on disk" banner with Reload / Keep mine, and never overwrites silently.

### Recent projects (my call)

The mockup's project list is a list of recently opened folders, stored as
directory handles in IndexedDB.

## What the user writes (learning split)

Claude builds: scaffolding, components, styles, summarize.py, `command.ts`,
test setup, and the plumbing around the pieces below.

The user writes, with Claude explaining React concepts via Vue equivalents and
giving a 3-5 bullet plan before big changes:

- `core/cutOps.ts` (cut operations and the length/cap math, the "timeline" logic)
- `store/FsAccessStore.ts` (storage, including the watch/conflict behavior)
- `core/cutsFile.ts` parse/serialize (the comment-preserving round trip)

Claude leaves typed stubs and tests for each so the user's code has a target.

## Open for the builder

- Exact scene-change threshold and Whisper model size (tuning).
- Visual details beyond the mockup (empty states, error states).
- Whether `summary.json` also carries thumbnails (v1: no; the app takes frames
  from `<video>`).

## Housekeeping

- Add the three learning preferences to `CLAUDE.md` (Vue comparisons, 3-5
  bullet plan before big changes, user writes timeline/cut ops/storage).

## One-command pipeline (reel.py)

The render step grew from "copy a long command" into one script that reads everything from the folder:
`reel.py FOLDER` (or `--watch` to re-render on every change). It suggests cuts when there are none (scene
detection minus dark, blurry and shaky parts), snaps cut ends to the music's beat in whole frames, crops landscape
clips around faces, renders with `reel_maker.py` (unmodified, no music), burns Whisper captions that pass a
hallucination filter, and mixes clips, music and `say` narration. The app's command box therefore shows a command
with no options in it; options travel through `reel.settings.json`. The app still never renders or calls an LLM.
