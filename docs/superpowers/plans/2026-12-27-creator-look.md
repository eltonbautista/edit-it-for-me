# Creator Look Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** From a clip of someone talking, make a reel with short captions and graphics that pop up on the words, above the speaker or behind them, without any placing by hand.

**Architecture:** Two new placements for `media` layers in `layers.json` (`popup`, `behind`), drawn by `render.py`; graphics are cards drawn by `cards.py` from a few words; `popups.py` plans them from the transcripts during the render. The app shows and edits them as layers.

**Tech Stack:** as the project's; new: `pyobjc-framework-Vision` 11.1 on macOS only.

**Spec:** `docs/superpowers/specs/2026-12-27-creator-look-design.md`

## Global constraints

- Branch `feature/creator-look`, local only: no push, no merge. Leave the untracked `AGENTS.md` alone. Stage files by name.
- One task = one commit, `feat:`/`docs:`/`fix:`, with the `Co-Authored-By` line.
- `reel_maker.py` is not modified. The app makes no network calls and never renders. `ProjectStore` is the only app code that touches files.
- Python 3.9. Programs are started with argument lists. Names from project files must stay in the folder. Files are written whole (`render.replacing`).
- New settings go in `settings.py`, `types.ts`, `parse.ts` and the UI together. Placement rules that the preview shares are pinned by the JSON cases in `assets/script/tests/`.
- Tests first. While working, run the test files of what is being changed; the full suites run at Tasks 5, 8 and 10. Two workers, one check at a time.
- A project that uses none of this must give the same shot names as before where the picture is the same (no needless re-encoding).

## Review focus

1. Anything automatic that comes back after the user removed or changed it.
2. `--watch` rendering for ever because the render writes `layers.json` and `graphics/`.
3. The speaker's face covered: by captions, by a popup, by their own cut edge.
4. Text on a card that is cut off, tiny, or a broken half sentence.
5. The preview and the render putting something in different places.

---

### Task 1: The rules both sides share

Settings `captionLength`, `hook`, `popups`, `zoomCuts`. Layer placements `popup` and `behind`, `spot`, `card`, `auto`; title style `hook`.
Short captions: grouping, trailing stops left out, held until the next one when the gap is small. The opening title's text.
`popup_box`. All in Python and TypeScript, against the same cases.

**Files:** `settings.py`, `captions.py`, `layers.py`, `render.py` (`popup_box`), `types.ts`, `parse.ts`, `captions.ts`, `layers.ts`; cases `settings_cases.json`, `caption_cases.json`, `layers_cases.json`.

- [x] cases and tests, seen failing; then the code; then both suites' files for these modules

### Task 2: Short captions and the opening title in the render

**Files:** `captions.py` (drawing), `layers.py` (`hook` style, a turn shared with headlines), `reel.py`.

- [x] tests: one line, narrow letters, larger, no trailing stop; exports keep full lines; the hook is on the first 4 s of the main video and of a short

### Task 3: Popups in the render

**Files:** `render.py` (`popup` inserts: pictures with rounded corners and a shadow, videos with rounded corners), `layers.py` (`inserts`), `timeline_xml.py`.

- [x] tests: place, corners, order, a title in the way, the timeline's extra track

### Task 4: A better cut-out

**Files:** new `applevision.py`; `background.py` (two models behind one interface, small holes filled, where the person is, faded edges); `requirements.txt`.

- [x] tests with a made-up model for everything but one that asks the real one, skipped where it is missing

### Task 5: Graphics behind the speaker

**Files:** new `places.py` if `render.py` grows too long; `render.py`, `layers.py`, `reel.py`, `timeline_xml.py`. Then the full suites.

- [x] tests: the person is over the graphic at the right place and only then; slide; nobody → full frame; cameras → full frame; only the shots concerned are encoded again

### Task 6: Cards

**Files:** new `cards.py`.

- [x] tests: every look at every shape keeps its text inside and readable, any script, hostile text; the same words give the same file

### Task 7: The planner

**Files:** new `popups.py`; `reel.py`; `shorts.py` (outputs); `.gitignore`. Tried on real talks, not only on made-up ones.

- [x] tests: each kind of candidate, distances, own pictures by name, nothing over the hook or the user's layers, removed ones stay away, changed ones are kept, `--watch` settles, zoom changes at sentences

### Task 8: The app

**Files:** `OptionsPanel.tsx`, `LayerEditor.tsx`, `BrollOverlay.tsx`, `CaptionOverlay.tsx`, `TitleOverlay.tsx`, `EditPreview.tsx`, the script's chips, `projectReducer.ts`, `app.css`, `e2e/smoke.mjs`. Then the full suites and e2e.

- [x] tests: the buttons set the look; editing takes the mark off; off hides the automatic ones; preview places

### Task 9: Claude and pictures

**Files:** new `graphics.py` and `pictures.py`, `.claude/skills/edit-video/SKILL.md`.

- [x] tests: by words, by sentence, refusals; a page and a photo from a local server, never the internet

### Task 10: Proof and papers

- [x] both looks on real talks and on a 4K HDR clip as from a phone, frames looked at; README, CLAUDE.md; full suites, build, lint, e2e; scratch cleaned up
