# Edit It For Me Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local React + TypeScript web app (Storyboard layout) that shows and edits a project folder's `cuts.txt`, summary and latest render, plus a `summarize.py` helper that writes the clip summary Claude reads.

**Architecture:** One project = one folder shared by the user, the app and Claude. The app talks to the folder only through a `ProjectStore` interface (first implementation: File System Access API). Pure logic lives in `src/core/` (Vitest-tested); React state is `useReducer` + context; UI is plain CSS ported from the mockup.

**Tech Stack:** React 19, Vite, TypeScript (strict), Vitest + Testing Library + jsdom + fake-indexeddb, plain CSS; Python 3.8+, ffmpeg, optional `faster-whisper`, pytest.

**Spec:** `docs/superpowers/specs/2026-12-08-edit-it-for-me-design.md`

**Learning mode:** tasks marked **[USER WRITES]** are implemented by the user, not the agent. The agent writes the typed stub (every function `throw new Error('TODO(human)')`) and the full tests, runs them to confirm they fail, then STOPS and hands over with a Learn-by-Doing request. Resume only when the user says the tests pass. Before each task that is a big change, the agent gives a 3-5 bullet plan; React concepts are explained by comparison with Vue 3.

## Global Constraints

- React + Vite + TypeScript with `"strict": true`; Chromium-based browsers only.
- `assets/script/reel_maker.py` is NOT modified.
- `cuts.txt` format: `filename start end` per line; times are seconds, `mm:ss`, or `hh:mm:ss`; `end` allowed; `#` lines are comments; filenames may contain spaces.
- No network calls, no LLM/API calls, no API keys anywhere in the app.
- Videos never leave the user's machine (local file handles / object URLs only).
- `ProjectStore` is the only code that touches the file system.
- Project files: `cuts.txt`, `summary.txt`, `summary.json`, `reel.settings.json`, `reel.mp4`.

## Review Focus

Each line has a test in the named task.

1. `cuts.txt` with CRLF endings, tabs or repeated spaces between fields, filenames containing spaces, and `end` as the end time parses correctly (Task 3).
2. Missing or empty `cuts.txt` (fresh project) shows an empty state and writes nothing until the first edit (Task 7).
3. Claude writes a half-finished or invalid line: the app shows the parse errors, goes read-only, and never writes back a serialized version that drops the bad line (Task 7).
4. A cut references a clip that is missing from the folder, or one the browser can't decode (HDR HEVC): the row shows a warning but In/Out stay editable (Task 8).
5. A reopened folder handle whose permission lapsed asks for permission on a user click instead of failing silently (Task 6).

## File Structure

```
CLAUDE.md
assets/script/summarize.py              new: summary writer
assets/script/tests/test_summarize.py   new
src/core/types.ts                       Cut, CutsDoc, ReelSettings, Summary types
src/core/time.ts                        parseTime, formatTime
src/core/cutsFile.ts                    [USER WRITES] parse/serialize
src/core/cutOps.ts                      [USER WRITES] cut operations + length math
src/core/command.ts                     settings -> reel_maker.py command
src/store/ProjectStore.ts               interface + ChangeEvent
src/store/MemoryStore.ts                in-memory store (tests, dev)
src/store/FsAccessStore.ts              [USER WRITES] File System Access store
src/store/recents.ts                    IndexedDB recent folders
src/state/projectReducer.ts             pure reducer
src/state/ProjectProvider.tsx           context + store sync hook
src/components/*                        Shell, Rail, ProjectList, ShotList, ShotRow,
                                        PhonePreview, MediaPanel, OptionsPanel,
                                        LengthMeter, ConflictBanner, ErrorBanner, Welcome
src/styles/*.css                        tokens + component styles from mockup `.B`
```

---

### Task 1: Scaffold, tooling, CLAUDE.md

**Files:**
- Create: Vite React-TS scaffold at repo root, `vitest.config.ts`, `src/test/setup.ts`, `CLAUDE.md`, `.gitignore` additions
- Test: `src/smoke.test.ts`

**Interfaces:**
- Produces: `npm run dev`, `npm test` (vitest run), `npm run build` (tsc + vite)

- [ ] **Step 1:** Scaffold with `npm create vite@latest . -- --template react-ts` in the repo root (if prompted about a non-empty directory, choose "Ignore files and continue"; keep `assets/`, `docs/`, `LICENSE`). Remove the template's demo content (`App.css`, logos, counter). Set the product name to "Edit It For Me": `package.json` name `edit-it-for-me`, `<title>` in `index.html`, and the logo text in `Shell.tsx` (Task 8).
- [ ] **Step 2:** `npm i -D vitest jsdom @testing-library/react @testing-library/user-event @testing-library/jest-dom fake-indexeddb`. In `vitest.config.ts` set `environment: 'jsdom'`, `setupFiles: ['src/test/setup.ts']`, `globals: true`. `src/test/setup.ts` imports `@testing-library/jest-dom/vitest` and `fake-indexeddb/auto`. Add `"test": "vitest run"` and confirm `tsconfig` has `"strict": true`.
- [ ] **Step 3: Write `src/smoke.test.ts`:** `it('runs', () => expect(1 + 1).toBe(2))`. Run `npm test` -> PASS.
- [ ] **Step 4: Write `CLAUDE.md`** with: one-paragraph project description (point to the spec), the commands, the Global Constraints above, and a "Working with Elton" section holding the three preferences verbatim in spirit: explain React concepts by comparing to the Vue 3 equivalent; before big changes, give the plan in 3-5 bullets; leave the interesting logic (timeline/cut ops, storage) for Elton to write, leaving typed stubs plus tests. Add `node_modules`, `dist` to `.gitignore`.
- [ ] **Step 5:** `npm run build` succeeds. Commit spec, plan, scaffold, CLAUDE.md: `git add -A && git commit -m "chore: scaffold Vite React TS, vitest, CLAUDE.md, design docs"`.

---

### Task 2: `summarize.py`

**Files:**
- Create: `assets/script/summarize.py`, `assets/script/tests/test_summarize.py`

**Interfaces:**
- Produces (CLI): `python summarize.py FOLDER [--no-transcript] [--scene-threshold 0.4] [--model small]` writes `FOLDER/summary.txt` and `FOLDER/summary.json`.
- Produces (`summary.json`): `{"version": 1, "clips": [{"file": str, "duration": float, "width": int, "height": int, "hdr": bool, "hasAudio": bool, "scenes": [float], "transcript": [{"start": float, "end": float, "text": str}]}]}`
- Produces (functions): `summarize_clip(path: Path, scene_threshold: float, transcribe: Optional[Callable[[Path], List[dict]]]) -> dict`, `format_summary_txt(clips: List[dict]) -> str`, `load_cache`/`save_cache` keyed by `name:size:mtime` in `FOLDER/.summary-cache.json`.

- [ ] **Step 1: Write failing tests** (`pytest`; a fixture builds a 6 s clip with ffmpeg: 3 s `color=red` then 3 s `color=blue` via lavfi + a sine audio track; skip the module if ffmpeg is missing):
  - `test_summarize_clip_reports_basics`: duration within 0.2 of 6.0, `width == 320`, `hdr is False`, `hasAudio is True`.
  - `test_summarize_clip_finds_scene_change`: `scenes` has one value within 0.3 of 3.0.
  - `test_format_summary_txt`: for a fixed dict with transcript `[{"start": 12.0, "end": 14.0, "text": "the river's on fire"}]` and `scenes [4.0, 9.5]`, output equals exactly:
    ```
    # IMG_2041.MOV · 0:21 · 1920x1080 · HDR · audio
    scenes: 0:04 0:09
    0:12 "the river's on fire"
    ```
    (times are `m:ss`, floored; the `HDR` and `audio` words appear only when true).
  - `test_cli_no_transcript_writes_both_files`: run the CLI on a temp folder with the fixture clip; both files exist, `summary.json` has `version == 1`, transcript is `[]`.
  - `test_cache_skips_unchanged_clip`: second run does not call the scene-detection function (inject a counter via monkeypatch).
- [ ] **Step 2:** `pip install pytest` if needed; run `python -m pytest assets/script/tests -v` -> FAIL (module missing).
- [ ] **Step 3: Implement `summarize.py`.** Use `ffprobe` JSON for basics (reuse the same HDR transfer names as `reel_maker.py`: `arib-std-b67`, `smpte2084`). Scene times: run `ffmpeg -i f -vf "select='gt(scene,T)',showinfo" -an -f null -` and parse `pts_time:` from stderr. Transcript: import `faster_whisper` lazily inside the transcribe function; `--no-transcript` never imports it; if the import fails without that flag, exit with an install hint. Files sorted by name, same `VIDEO_EXTS` as `reel_maker.py`, skipping names starting with `.`.
- [ ] **Step 4:** Run pytest -> PASS.
- [ ] **Step 5:** Commit: `git add assets/script && git commit -m "feat: summarize.py clip summary writer"`.

---

### Task 3: Core types, time helpers, `cutsFile.ts` **[USER WRITES `cutsFile.ts`]**

**Files:**
- Create: `src/core/types.ts`, `src/core/time.ts`, `src/core/cutsFile.ts`, `src/core/id.ts`
- Test: `src/core/time.test.ts`, `src/core/cutsFile.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  export interface Cut { id: string; file: string; start: number; end: number | null; note?: string }
  export interface CutsDoc { cuts: Cut[]; trailingComments: string[] }
  export interface ParseError { line: number; message: string }
  export interface ReelSettings { fit: 'crop'|'blur'; removeSilence: boolean; silenceDb: number; minSilence: number;
    music: string | null; musicVolume: number; duck: boolean; normalize: boolean; maxLength: number | null }
  export const DEFAULT_SETTINGS: ReelSettings  // crop,false,-35,0.7,null,0.15,true,true,null
  export interface ClipSummary { file: string; duration: number; width: number; height: number; hdr: boolean;
    hasAudio: boolean; scenes: number[]; transcript: { start: number; end: number; text: string }[] }
  export interface Summary { version: 1; clips: ClipSummary[] }
  ```
- Produces (`time.ts`): `parseTime(s: string): number | null` (`'end'` -> `null`; accepts `12.5`, `0:03`, `1:02:03.5`; throws `Error` on garbage), `formatTime(sec: number): string` -> `m:ss.cc` (`3.2 -> '0:03.20'`, `75 -> '1:15.00'`).
- Produces (`id.ts`): `newId(): string` (`crypto.randomUUID()`).
- Produces (`cutsFile.ts`): `parseCuts(text: string): { doc: CutsDoc; errors: ParseError[] }`, `serializeCuts(doc: CutsDoc): string`.

- [ ] **Step 1 (agent): Write `types.ts`, `id.ts`, `time.ts` + `time.test.ts`** (cases above, plus `parseTime('end') === null` and `parseTime('x')` throws). Run -> PASS.
- [ ] **Step 2 (agent): Write `cutsFile.test.ts`** with these tests:
  - `parses basic lines`: `IMG_0012.MOV 0:03 0:11` -> `{file:'IMG_0012.MOV', start:3, end:11}`.
  - `filename with spaces and end`: `beach day 2.mov   12.5  end` -> file `beach day 2.mov`, start 12.5, `end === null`.
  - `CRLF and tabs`: `a.mov\t0:01\t0:02\r\nb.mov 1 end\r\n` -> two cuts, no errors.
  - `comments become notes`: a `# why` line above a cut sets `note: 'why'`; two comment lines join with `\n`; comments after the last cut go in `trailingComments`; blank lines ignored.
  - `bad lines are errors, not drops`: `a.mov 0:01` and `b.mov x y` produce errors with the right 1-based `line`; valid lines still parse.
  - `start >= end is an error` (`a.mov 5 3`).
  - `round trip`: `parseCuts(serializeCuts(doc)).doc` deep-equals `doc` (ignoring ids) for a doc with notes and trailing comments; `serializeCuts` writes `end` for `null` and times via `formatTime`.
- [ ] **Step 3 (agent): Write `cutsFile.ts` stub** (both functions `throw new Error('TODO(human)')`). Run tests -> FAIL on cutsFile only.
- [ ] **Step 4 (USER):** implement `parseCuts` / `serializeCuts` until `npx vitest run src/core/cutsFile.test.ts` passes. Parsing hint to give: split on whitespace from the right (`rsplit` in `reel_maker.py:load_segments` does this) so filenames can hold spaces. STOP here for the user.
- [ ] **Step 5:** After the user reports PASS: `git add src/core && git commit -m "feat: cuts.txt types, time helpers, parser"`.

---

### Task 4: `cutOps.ts` **[USER WRITES]**

**Files:**
- Create: `src/core/cutOps.ts`
- Test: `src/core/cutOps.test.ts`

**Interfaces:**
- Consumes: `Cut`, `ClipSummary`-style durations `Record<string, number>` (file name -> seconds), `newId`.
- Produces (all pure, never mutate inputs):
  ```ts
  export function cutLength(cut: Cut, clipDuration: number): number          // (end ?? clipDuration) - start
  export function totalLength(cuts: Cut[], durations: Record<string, number>): number  // unknown clips count 0
  export function trimCut(cut: Cut, patch: { start?: number; end?: number | null }, clipDuration: number): Cut
      // clamps start >= 0 and end <= clipDuration; throws RangeError if resulting start >= end
  export function moveCut(cuts: Cut[], from: number, to: number): Cut[]
  export function splitCut(cuts: Cut[], index: number, at: number, clipDuration: number): Cut[]
      // `at` is an absolute source time strictly inside the cut; two cuts, same file, second gets a new id; RangeError otherwise
  export function duplicateCut(cuts: Cut[], index: number): Cut[]            // copy inserted after, new id
  export function removeCut(cuts: Cut[], index: number): Cut[]
  export function capDelta(total: number, maxLength: number | null): number | null  // spare (+) or over (-); null if no cap
  export type Warning = { cutId: string; kind: 'unknown-clip' | 'past-end' | 'crosses-cap' }
  export function validateCuts(cuts: Cut[], durations: Record<string, number>, maxLength: number | null): Warning[]
      // past-end: end > duration + 0.05; crosses-cap: the first cut whose running total passes maxLength
  ```

- [ ] **Step 1 (agent): Write `cutOps.test.ts`** covering, with concrete numbers: `cutLength({start:3,end:null}, 10) === 7`; `totalLength` over three cuts incl. an `end:null` one and an unknown file; `trimCut` clamps `end: 99` to duration 21 and throws `RangeError` for `start: 9, end: 8`; `moveCut([a,b,c], 0, 2)` -> `[b,c,a]` and the input array is unchanged; `splitCut` of `{start:2,end:10}` at 6 -> `[2,6]` and `[6,10]` with different ids, and throws at 2 or 10; `duplicateCut` places the copy at `index+1` with a new id; `removeCut` removes only that index; `capDelta(48, 60) === 12`, `capDelta(72, 60) === -12`, `capDelta(48, null) === null`; `validateCuts` flags `unknown-clip`, `past-end` (end 25 on a 21 s clip), and exactly one `crosses-cap` on the cut that passes 60 s.
- [ ] **Step 2 (agent): Write the stub** (every function throws `TODO(human)`). Run -> FAIL.
- [ ] **Step 3 (USER):** implement until `npx vitest run src/core/cutOps.test.ts` passes. STOP for the user. This is the "timeline" logic from the spec.
- [ ] **Step 4:** After PASS: `git add src/core && git commit -m "feat: cut operations and length math"`.

---

### Task 5: `command.ts`

**Files:**
- Create: `src/core/command.ts`
- Test: `src/core/command.test.ts`

**Interfaces:**
- Consumes: `ReelSettings`, `DEFAULT_SETTINGS`.
- Produces: `buildCommand(settings: ReelSettings, opts?: { folder?: string; output?: string; cuts?: string }): string` (defaults `folder='.'`, `output='reel.mp4'`, `cuts='cuts.txt'`).

- [ ] **Step 1: Write failing tests:**
  - defaults -> exactly `python reel_maker.py . -o reel.mp4 --cuts cuts.txt`.
  - `{fit:'blur', removeSilence:true, silenceDb:-30, minSilence:1, music:'song.mp3', musicVolume:0.2, duck:false, normalize:false, maxLength:60}` with `folder:'/trip'` -> contains, in order, `--fit blur`, `--remove-silence --silence-db -30 --min-silence 1`, `--music /trip/song.mp3 --music-volume 0.2 --no-duck`, `--no-normalize`, `--max-length 60`.
  - `--no-duck` and `--music-volume` appear only when `music` is set; `--silence-db`/`--min-silence` only when `removeSilence`.
  - A folder path with a space is single-quoted: `'/my trip'`; embedded single quotes are escaped.
- [ ] **Step 2:** Run -> FAIL. **Step 3:** Implement `buildCommand` (small `shellQuote` helper: leave `[A-Za-z0-9_@%+=:,./-]+` bare, else wrap in single quotes with `'\''` escaping). **Step 4:** Run -> PASS.
- [ ] **Step 5:** `git add src/core && git commit -m "feat: reel_maker command builder"`.

---

### Task 6: `ProjectStore`, `MemoryStore`, `FsAccessStore` **[USER WRITES `FsAccessStore.ts`]**

**Files:**
- Create: `src/store/ProjectStore.ts`, `src/store/MemoryStore.ts`, `src/store/recents.ts`, `src/store/FsAccessStore.ts`
- Test: `src/store/storeContract.ts` (shared contract suite), `src/store/MemoryStore.test.ts`, `src/store/FsAccessStore.test.ts`, `src/store/recents.test.ts`

**Interfaces:**
- Produces (`ProjectStore.ts`):
  ```ts
  export type ChangeKind = 'cuts' | 'summary' | 'settings' | 'render'
  export interface FileRead { text: string; modified: number }   // modified = lastModified ms
  export interface ProjectStore {
    readonly name: string
    readCuts(): Promise<FileRead | null>                  // null = file doesn't exist
    writeCuts(text: string): Promise<number>              // returns the new `modified`
    readSummary(): Promise<Summary | null>
    readSettings(): Promise<ReelSettings | null>
    writeSettings(s: ReelSettings): Promise<void>
    listClips(): Promise<string[]>                        // video file names, sorted
    getClipUrl(file: string): Promise<string | null>      // object URL, null if missing
    getRenderUrl(): Promise<{ url: string; modified: number } | null>
    watch(onChange: (kind: ChangeKind) => void, intervalMs?: number): () => void   // returns stop()
  }
  ```
- Produces (`MemoryStore.ts`): `class MemoryStore implements ProjectStore` with a constructor taking `{ name, files: Record<string, string> }` and test helpers `externalWrite(file: string, text: string): void` (bumps `modified`, simulating Claude) and `tick(): void` (runs one watch poll synchronously).
- Produces (`FsAccessStore.ts`): `class FsAccessStore implements ProjectStore` constructed from a `FileSystemDirectoryHandle`; `openProjectFolder(): Promise<FsAccessStore>` (calls `window.showDirectoryPicker({ mode: 'readwrite' })`); `reopen(handle: FileSystemDirectoryHandle): Promise<FsAccessStore | 'needs-permission'>`.
- Produces (`recents.ts`): `saveRecent(handle): Promise<void>`, `listRecents(): Promise<{ name: string; handle: FileSystemDirectoryHandle; openedAt: number }[]>` (newest first, max 8, de-duplicated by `handle.isSameEntry`), `forgetRecent(name: string)`. IndexedDB database `edit-it-for-me`, store `recents`.
- `storeContract.ts` exports `runStoreContract(make: () => Promise<ProjectStore>)`, asserting: missing cuts reads `null`; `writeCuts` then `readCuts` round-trips and the returned `modified` equals the read `modified`; `listClips` returns only video extensions (`.mp4 .mov .m4v .mkv .avi .webm .mts`), sorted, skipping names starting with `.`; `watch` fires `'cuts'` after an external change and not after the store's own `writeCuts`; the returned stop function ends polling.

- [ ] **Step 1 (agent):** Write `ProjectStore.ts`, `storeContract.ts`, `MemoryStore.ts` + `MemoryStore.test.ts` (runs the contract). Run -> PASS.
- [ ] **Step 2 (agent):** Write `recents.ts` + test with fake-indexeddb (save 9 handles -> list returns 8 newest first; re-saving the same handle moves it to the top). Use plain objects with an `isSameEntry` stub as handles. Run -> PASS.
- [ ] **Step 3 (agent):** Write `FsAccessStore.test.ts`: runs `runStoreContract` against a small in-test fake of `FileSystemDirectoryHandle` (`getFileHandle`, `values()`, `createWritable`, `File.lastModified`); plus `reopen` returns `'needs-permission'` when `handle.queryPermission` yields `'prompt'` (Review Focus 5) and a store when it yields `'granted'`. Write the stub class (methods throw `TODO(human)`). Run -> FAIL.
- [ ] **Step 4 (USER):** implement `FsAccessStore` until `npx vitest run src/store/FsAccessStore.test.ts` passes. Notes to hand over: poll `getFile().lastModified` per watched file, remember the `modified` you wrote so your own writes don't fire `watch`, and revoke object URLs you created. STOP for the user.
- [ ] **Step 5:** After PASS: `git add src/store && git commit -m "feat: ProjectStore interface, memory and File System Access stores"`.

---

### Task 7: State, sync and conflict handling

**Files:**
- Create: `src/state/projectReducer.ts`, `src/state/ProjectProvider.tsx`, `src/state/useProject.ts`
- Test: `src/state/projectReducer.test.ts`, `src/state/ProjectProvider.test.tsx`

**Interfaces:**
- Consumes: `ProjectStore`, `parseCuts`/`serializeCuts`, all `cutOps`, `ReelSettings`, `Summary`.
- Produces (`ProjectState`): `{ phase: 'welcome' | 'loading' | 'ready'; storeName: string; doc: CutsDoc; parseErrors: ParseError[]; readOnly: boolean; selectedId: string | null; durations: Record<string, number>; settings: ReelSettings; summary: Summary | null; clips: string[]; conflict: { diskText: string } | null; dirty: boolean; lastModified: number | null; renderUrl: string | null }`.
- Produces (actions): `loaded`, `externalCuts`, `edit` (`{ op: 'trim'|'move'|'split'|'duplicate'|'remove'|'add', ... }`), `select`, `setSettings`, `resolveConflict` (`'reload' | 'keep'`), `durationFound`.
- Produces (`useProject()`): `{ state, dispatch, openFolder(), reopenRecent(name) }`; `ProjectProvider` takes an optional `store?: ProjectStore` prop (tests/dev inject `MemoryStore`).

Rules to implement:
- Loading with no `cuts.txt` -> empty doc, `dirty` false, nothing written (Review Focus 2).
- Parse errors -> `readOnly: true`; edits are ignored and no write happens (Review Focus 3).
- An edit marks `dirty`, updates the doc, and after a 400 ms debounce calls `store.writeCuts(serializeCuts(doc))`, then stores the returned `modified` in `lastModified`.
- On `watch` -> `'cuts'`: re-read; if `modified === lastModified` ignore; else if not `dirty` replace the doc silently; else set `conflict` and keep the local doc until `resolveConflict`.
- `'summary'`, `'settings'`, `'render'` events refresh those fields; durations seed from `summary.clips`.

- [ ] **Step 1: Write reducer tests** (pure): load with errors -> `readOnly`; `edit` while `readOnly` leaves state unchanged; `externalCuts` while clean replaces the doc; while dirty sets `conflict`; `resolveConflict('reload')` replaces the doc and clears `dirty`; `'keep'` clears `conflict` and keeps `dirty`.
- [ ] **Step 2: Write provider tests** with `MemoryStore` and fake timers: empty store -> ready, empty doc, `writeCuts` not called; an edit writes once after 400 ms; `externalWrite` of valid text while clean updates the doc; `externalWrite` of `a.mov 0:01` (invalid) -> `readOnly` with an error on line 1 and no write; external change while dirty -> `conflict` set and no write.
- [ ] **Step 3:** Run -> FAIL. **Step 4:** Implement reducer, provider and hook. Explain to the user how `useReducer` + context compare to a Pinia store, and `useEffect` cleanup to `onUnmounted`. **Step 5:** Run -> PASS.
- [ ] **Step 6:** `git add src/state && git commit -m "feat: project state, store sync and conflict handling"`.

---

### Task 8: Shell, Storyboard shot list, banners

**Files:**
- Create: `src/styles/tokens.css`, `src/styles/app.css`, `src/components/{Shell,Rail,ProjectList,Welcome,ShotList,ShotRow,LengthMeter,ConflictBanner,ErrorBanner}.tsx`; modify `src/App.tsx`, `src/main.tsx`
- Test: `src/components/ShotRow.test.tsx`, `src/components/ShotList.test.tsx`, `src/components/banners.test.tsx`, `src/components/Welcome.test.tsx`

**Interfaces:**
- Consumes: `useProject()`, `cutOps`, `formatTime`/`parseTime`, `validateCuts`.
- Produces: `<Shell/>` (rail 76 px + project list 268 px + main), `<ShotList/>`, `<ShotRow cut index total warnings />`, `<LengthMeter total max />`, `<ConflictBanner/>` (Reload / Keep mine), `<ErrorBanner errors/>`, `<Welcome/>` (Open folder button, recents, a "use a Chromium browser" message when `showDirectoryPicker` is missing).

- [ ] **Step 1:** Port the mockup's `.B` styles into `tokens.css` (the `--bg --pn --ln --tx --t2 --t3 --ac --acs --ink --ok` variables, fonts Bricolage Grotesque + Figtree) and `app.css`, as plain classes (BEM-ish names), no CSS framework.
- [ ] **Step 2: Write failing tests:**
  - `ShotRow`: shows file name, formatted In/Out and duration; editing the In box and blurring dispatches an `edit` `trim` with the parsed seconds; an invalid time (`'abc'`) reverts the box and dispatches nothing; `readOnly` disables the inputs.
  - `ShotRow` warnings (Review Focus 4): with `unknown-clip` shows "Clip not found in folder" and the In/Out inputs stay enabled; with a `previewFailed` prop shows "Can't preview in this browser · times typed by hand".
  - `ShotList`: dragging row 0 onto row 2 dispatches `move` from 0 to 2; ⋯ menu offers Split, Duplicate, Delete and each dispatches its op; header shows "N cuts" and `LengthMeter` shows `0:48 of 60s`.
  - Banners: `ConflictBanner` buttons dispatch `resolveConflict`; `ErrorBanner` lists each error as `Line N: message`.
  - `Welcome`: without `showDirectoryPicker` shows the Chromium message and no button.
- [ ] **Step 3:** Run -> FAIL. **Step 4:** Implement. Use native HTML5 drag and drop (`draggable`, `onDragStart`, `onDrop`), controlled inputs with local draft state. Explain controlled inputs and `key` vs Vue's `v-model` and `:key`. **Step 5:** Run -> PASS; `npm run dev`, open the app, and compare against mockup B in the browser.
- [ ] **Step 6:** `git add -A && git commit -m "feat: Storyboard shell, shot list and banners"`.

---

### Task 9: Preview, media, options, export, summary

**Files:**
- Create: `src/components/{PhonePreview,MediaPanel,OptionsPanel,CommandBox,SummaryNotes}.tsx`, `src/hooks/useClipUrl.ts`; modify `Shell.tsx`, `ShotRow.tsx` (show transcript/scene notes)
- Test: `src/components/OptionsPanel.test.tsx`, `src/components/CommandBox.test.tsx`, `src/components/SummaryNotes.test.tsx`, `src/components/PhonePreview.test.tsx`

**Interfaces:**
- Consumes: `buildCommand`, `useProject()`, `store.getClipUrl`, `store.getRenderUrl`.
- Produces: `<OptionsPanel/>` (fit, remove pauses with dB and seconds, music name + volume, ducking, loudness, length cap 30/60/90/none; changes dispatch `setSettings` and persist via `writeSettings`), `<CommandBox/>` (shows `buildCommand(settings, { folder: storeName })` with Copy), `<SummaryNotes cut summary/>` (transcript lines whose time falls inside the cut, plus scene-change times), `<MediaPanel/>` (clip thumbnails with duration; click selects the preview source; durations read from `loadedmetadata` when no summary), `<PhonePreview/>` (plays `reel.mp4` when present, else the selected source clip; Set In / Set Out / Add cut use `currentTime` and dispatch an `add` edit).
- `useClipUrl(file)` creates the object URL via the store and revokes it on cleanup.

- [ ] **Step 1: Write failing tests:** `OptionsPanel` toggling "Remove pauses" dispatches `setSettings` with `removeSilence: true`; choosing cap 60 sets `maxLength: 60`; `CommandBox` renders the exact command for default settings and the Copy button calls `navigator.clipboard.writeText` with it; `SummaryNotes` shows only transcript lines inside the cut's range (cut 3-8 s shows the 4 s line, hides the 12 s line); `PhonePreview` with no render and no selected clip shows "Pick a clip or run reel_maker.py to see a result"; Add cut with `currentTime` 3.2 after Set In (3.2) and Set Out (8.75) dispatches `add` with those values.
- [ ] **Step 2:** Run -> FAIL. **Step 3:** Implement. Explain custom hooks (`useClipUrl`) vs Vue composables, and `useRef` for the `<video>` element vs template refs. **Step 4:** Run -> PASS.
- [ ] **Step 5:** Manual check in Chromium with a real folder: run `python assets/script/summarize.py <folder> --no-transcript`, open the folder in the app, edit a cut, confirm `cuts.txt` changes on disk, edit `cuts.txt` in an editor and confirm the app updates within 2 s.
- [ ] **Step 6:** `git add -A && git commit -m "feat: preview, media, options, command box, summary notes"`.

---

### Task 10: Final verification

- [ ] **Step 1:** `npm test` (all pass), `npm run build` (no type errors), `python -m pytest assets/script/tests -v` (all pass).
- [ ] **Step 2:** End-to-end in Chromium with a real project folder: `summarize.py` -> app shows summary notes -> write a `cuts.txt` by hand (with a `#` note, a filename with spaces, and an `end`) -> app shows it -> edit one time in the app -> copy the command and run it -> `reel.mp4` appears and plays in the preview. Confirm the `#` note survived the app's write.
- [ ] **Step 3:** Run the `superpowers:requesting-code-review` skill on the branch; fix issues; commit.

---

## Spec coverage check

Read/write cuts.txt with comments -> T3, T7. Shot list, warnings, cap meter -> T4, T8. Hand edits (trim/reorder/delete/duplicate/split/add) -> T4, T8, T9. Summary display -> T2, T9. Render preview -> T9. Options + command -> T5, T9. 1-2 s pickup of Claude's changes -> T6, T7. `ProjectStore` seam -> T6. `summarize.py` own file -> T2. Learning split (cutOps, storage, cutsFile by the user) -> T3, T4, T6. CLAUDE.md preferences -> T1. Recent projects -> T6, T8.
