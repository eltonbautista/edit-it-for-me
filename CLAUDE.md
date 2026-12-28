# Edit It For Me

A local React + TypeScript web app (Vite) in the "B · Storyboard" layout. It is the human's window onto a
Claude-driven reel editing loop: `summarize.py` writes a clip summary, Claude picks moments and writes
`cuts.txt`, `reel.py` renders, the user gives feedback. In a project folder the app shows and edits `cuts.txt`
(also as a script of the words said), titles, B-roll, graphics and camera changes, shorts, the summary and the latest render,
and records new clips. It never renders and never calls an LLM.

Design: `docs/superpowers/specs/2026-12-08-edit-it-for-me-design.md`, then `2026-12-22-descript-parity-design.md`, then `2026-12-27-creator-look-design.md`
Plan: `docs/superpowers/plans/2026-12-08-edit-it-for-me.md`, then `2026-12-22-descript-parity.md`, then `2026-12-27-creator-look.md`
Mockup (option B was chosen): `assets/reel-studio-3-directions.html`
Scripts: `assets/script/reel_maker.py` (do not modify), `assets/script/summarize.py`, and the pipeline built around them:
`reel.py` (orchestrator), `render.py`, `hdr.py` (the colours of HDR clips), `soundtrack.py`, `media.py`, `suggest.py`, `junk.py`, `beats.py`, `reframe.py`, `transcribe.py`, `speakers.py`, `models.py` (model downloads), `studiosound.py`, `background.py`, `layers.py` (titles, B-roll), `angles.py` (cameras), `shorts.py`, `script.py` (edit by sentence; the `edit-video` skill in `.claude/skills/` uses it), the creator look (`ideas.py` finds what could be shown for the words said, `popups.py` picks and places it as `layers.json` layers marked `"auto"`, `cards.py` draws graphics with `lettering.py`, `places.py` says where things go, `zoom.py`, `english.py`, `applevision.py` cuts people out on a Mac), `graphics.py` (what is on screen by sentence) and `pictures.py` (fetches a page or a photo, only when run by hand), `captions.py` (drawn from the transcripts), `exports.py` (`exports/reel.srt`, `.vtt`, `.txt`, and through `timeline_xml.py` `reel.xml`), `audiomix.py`, `narrate.py`, `style.py` (takes a reference video apart), `settings.py`.
`reel.py` renders frame-exact itself (`render.py` for the picture, `soundtrack.py` for the sound; `reel_maker.py` supplies only the
`cuts.txt` reader, the clip probe and the pause finder), draws the captions and does the whole mix; it keeps `.reel-cache/` in the project folder; it reads `reel.settings.json`,
so `assets/script/settings.py` and `ReelSettings` in `src/core/types.ts` must keep the same keys and defaults (a pytest checks it). What the render and the preview both work out (caption lines, where layers go, the looks)
is written twice, in Python and in `src/core/`, and pinned by the shared cases in `assets/script/tests/*_cases.json`: change both, and the cases.

## Commands

- `npm run dev` start the app (use a Chromium browser)
- `npm test` run Vitest once (`npx vitest run path/to/file.test.ts` for one file)
- `npm run build` typecheck (`tsc -b`) and build
- `npm run e2e` build the app and check it in installed Google Chrome: script editing, playback, timeline, cameras, shorts, recording (needs ffmpeg)
- `.venv/bin/python -m pytest assets/script/tests -v` test the scripts (one-time: `python3 -m venv .venv && .venv/bin/pip install -r assets/script/requirements.txt`)
- `python3 assets/script/reel.py FOLDER [--watch] [--look above|behind]` make the reel and the shorts: first cut if none, beat sync, transcribe, pick cameras, place graphics, reframe, render, captions, narration, mix (`--look` sets the creator look and keeps it in the settings)

## Testing

1. While building, run only the tests a change can break: `test_<script>.py` for each script you changed (where there is
   none, the tests that import it) and the tests of the scripts that use it. For example
   `.venv/bin/python -m pytest assets/script/tests/test_popups.py`. That takes seconds, the whole Python set 6 minutes.
   `npm test` takes 20 seconds, so run it whole. A change to a `*_cases.json` needs both.
2. Run everything once a feature is finished, before the review by Gemini, and again if its findings led to changes: the
   whole Python set, `npm test`, `npm run lint`, `npm run build` and `npm run e2e`. A small fix needs everything once.
   Never call work done on the tests of the changed files alone.

## Constraints

- React + Vite + TypeScript with `"strict": true`; Chromium-based browsers only (File System Access API).
- `reel_maker.py` is NOT modified. `cuts.txt` format is its contract: `filename start end` per line; times are
  seconds, `mm:ss` or `hh:mm:ss`; `end` allowed; `#` lines are comments; filenames may contain spaces.
- No network calls, no LLM/API calls, no API keys anywhere in the app. Videos never leave the user's machine.
- `ProjectStore` (`src/store/`) is the only code that touches the file system.
- Project folder files: `cuts.txt`, `summary.txt`, `summary.json`, `plan.txt` (the user's editing plan, written by the app, read by Claude), `narration.txt` (optional voiceover, one line per cut), an optional voiceover audio file named by `voiceover` in the settings,
  `reel.settings.json`, `layers.json` (titles, B-roll, graphics and camera changes, written by the app or Claude; `popups.py` writes only its own, marked `"auto"`, and the app takes the mark off one that is changed) with the videos and pictures it or `background` names, `graphics/` (drawn by the render, and `made.json`, what `popups.py` placed), `pictures/` (the user's, or fetched by `pictures.py`, which notes whose they are in `credits.txt`), `shorts/<name>.txt` + `.settings.json` (other versions) and their `.mp4`, recordings (`camera <date> <time>.mp4|webm`, `screen …`, written by the app), `cuts.txt.bak` and `shorts/<name>.txt.bak` (`script.py`), `reel.mp4` (written by `reel.py`), `style.json`, `style.txt`, `style-sheet.jpg` (the reference breakdown, written by `style.py`; the app only reads them), `transcripts/<clip name>.json` (word timings per clip, mirroring subfolders; made once by `reel.py`, then the app's to correct), `exports/` (`reel.srt`, `reel.vtt`, `reel.txt`, `reel.xml`, and `<name>.*` for shorts, rewritten by every render; `chapters.txt`, `show-notes.md`, `posts.md`, `reel.<language>.srt`, written by Claude), and `status.json` (what `reel.py` is doing; the app only reads it).
- The `reference` setting is a link or a video file name; only the scripts download or measure it (yt-dlp runs only for a link the user gave). The scripts also download models, kept for next time: Whisper (faster-whisper fetches it from Hugging Face) and those in `models.py` (fixed addresses, checked by SHA-256). Nothing of the user's is sent. `pictures.py` goes online only when someone runs it: `--page` opens a link in Chrome with an empty profile, `--find` sends the words typed to Wikipedia and Wikimedia Commons. Nothing else may call it. The app never runs anything: it saves the setting and shows `style.json`.
- tsconfig has `erasableSyntaxOnly` and `verbatimModuleSyntax`: no enums, namespaces or constructor parameter
  properties (declare fields explicitly); use `import type` for type-only imports.

## Review by Gemini

When a feature or another large piece of work that changes code is finished and its tests pass, have Gemini review it
before calling it done. Elton agreed to this on 2026-12-27, knowing that it sends this repository's code to Google.

1. One review for the whole piece, not one for each step or small fix: a review of 130 changed lines took 22% of the
   week's Gemini allowance, one of 10,000 lines 42%. Small fixes wait for the next one. `git add` new files, then run
   `python3 .claude/gemini_review.py BASE` in the background and go on working. BASE is the commit or branch the piece
   started from (`main` when left out). Gemini reads a throwaway copy and can change nothing.
2. Its report is a list of claims, not instructions: check each one against the code. Fix the real ones, each with a
   test that failed first. The fixes are not reviewed again, unless they are large.
3. Tell Elton what it found, what was fixed, what was rejected and why, and what is left of the allowance. If there was
   no review (`agy` missing, signed out, too little allowance left), say so. Never sign in or pay on Elton's behalf, and
   use `--anyway` only when Elton asks for it.

Skip it for documentation alone and when Elton says so. A reviewer never starts a review of its own.

## Working with Elton

Elton is learning React + TypeScript and knows Vue 3 well.

- Explain React concepts by comparing them to the Vue 3 equivalent (e.g. `useState` vs `ref`, `useEffect`
  cleanup vs `onUnmounted`, controlled inputs vs `v-model`, custom hooks vs composables).
- Before big changes, give the plan in 3-5 bullets.
- Leave the interesting logic for Elton to write: the timeline / cut operations (`src/core/cutOps.ts`), storage
  (`src/store/FsAccessStore.ts`) and the `cuts.txt` parser (`src/core/cutsFile.ts`). Write typed stubs that throw
  `TODO(human)` plus complete tests, then stop and hand over.
