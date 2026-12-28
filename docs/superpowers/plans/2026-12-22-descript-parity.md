# Descript-style Editing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Edit talking-head and interview videos by editing their transcript, with clean-up, speakers, layouts, captions, shorts and recording, all on the user's machine.

**Architecture:** The app edits files in a project folder and never renders. `reel.py --watch` transcribes and renders. `cuts.txt` stays the only record of the edit; the script view is computed from it plus `transcripts/<clip>.json`. A new frame-exact renderer (`render.py`, `soundtrack.py`) replaces the call to `reel_maker.py`.

**Tech Stack:** React 19, Vite 8, TypeScript strict, Vitest; Python 3.9, ffmpeg 9, faster-whisper, OpenCV, Pillow, numpy; new: `sherpa-onnx` (speakers, Studio Sound), dev only: `pytest-xdist`, `playwright-core`.

**Spec:** `docs/superpowers/specs/2026-12-22-descript-parity-design.md`

## Global Constraints

- Work on branch `feature/descript-parity`. Never touch `main`, never merge, never force-push. Leave the untracked `AGENTS.md` alone.
- One task = one commit, then `git push -u origin feature/descript-parity`. Conventional subject (`feat:`, `fix:`, `docs:`). End the message with the `Co-Authored-By` line Claude Code gives you for your model. Stage files by name, never `git add -A`.
- `assets/script/reel_maker.py` is NOT modified. `cuts.txt` keeps its format: `filename start end`; seconds, `mm:ss` or `hh:mm:ss`; `end` allowed; `#` comments; names may contain spaces.
- The app never renders, runs programs, makes network calls or calls an LLM. `ProjectStore` (`src/store/`) is the only app code that touches the file system.
- Python 3.9 syntax, no PyTorch. OpenCV and Whisper/sherpa-onnx never share a process: speech models run in a child process, like `captions.make_transcriber`.
- Programs are started with argument lists, never a shell. File names read from project files must resolve inside the project folder, else stop with a message naming the file and the setting.
- Files another program reads are written to a temporary name, then `os.replace`d.
- New settings go in `assets/script/settings.py`, `src/core/types.ts` (type and default), `src/store/parse.ts` and the UI together; `test_settings.py` checks they agree. Old settings files must still load and mean the same.
- TypeScript: no enums, namespaces or parameter properties; `import type` for types. No new runtime npm dependency.
- Follow the style around you: short docstrings that say why, plain-word messages, behaviour-named tests. No speculative options, no dead code; delete what a change makes unused.
- Tests first: write the listed tests, see them fail, implement, see them pass.
- Before each commit all of this passes, with 2 test workers and one check at a time, never in parallel (Elton's laptop overheats): `npm test -- --maxWorkers=2`; `npm run build`; `npm run lint`; `.venv/bin/python -m pytest assets/script/tests -q -n 2`; and from Task 9 on `npm run e2e`. While working, run only the test file you are changing, and don't run renders, browsers or measuring scripts side by side. Any check script you write should finish in about a minute.

## Review Focus

1. A one-hour interview (10,000 words, 500 cuts) stays quick to edit (Task 7, Task 8).
2. Phone and Zoom clips: variable frame rate, sound that starts late or is missing (Task 1).
3. File names with spaces, apostrophes, `#` and accents (Task 1, Task 4).
4. Claude rewrites `cuts.txt` while the user edits the script: nothing is lost silently and undo can't bring back a stale list (Task 6).
5. The render command is stopped or fails halfway: no half-written file is read, and the app says what happened (Task 3, Task 4).

## Reviews

After Tasks 5, 10, 15, 20 and 25, a fresh reviewer checks the five commits for security (paths, process arguments, downloads, file parsing), correctness, spec fit and bloat, runs all checks, and tries the features for real. Findings are fixed in a `fix:` commit before the next task. After Task 25 the reviewer also covers the whole branch.

---

### Task 1: Frame-exact renderer

**Files:** Create `assets/script/render.py`, `assets/script/soundtrack.py`, `assets/script/tests/test_render.py`, `assets/script/tests/test_soundtrack.py`. Modify `assets/script/requirements.txt` (add `pytest-xdist` under the test tools; install it in `.venv`).

**Interfaces - Produces:**

```python
# render.py
@dataclass(frozen=True)
class Format: width: int; height: int; fps: int
def output_format(aspect: str, resolution: int, fps: int) -> Format      # resolution = the short side
@dataclass(frozen=True)
class Shot: src: Path; start: int; frames: int                            # in output frames of the clip's own clock
def make_shots(pieces: Sequence[Tuple[Path, float, float]], fps: int) -> List[Shot]   # (clip, start s, length s)
def render_picture(shots: Sequence[Shot], fmt: Format, fit: str, cache: Path,
                   crops: Mapping[Shot, str] = {}, say: Callable[[str], None] = print) -> Path   # a silent mp4 inside cache
# soundtrack.py
RATE = 48000
def clip_sound(src: Path, cache: Path) -> Path                            # raw s16le stereo 48 kHz; empty file when the clip has no sound
def assemble(shots: Sequence[Shot], fps: int, sounds: Mapping[Path, Path], output: Path) -> None   # wav
```

**Decisions:**
- Rounding: `R(x) = floor(x + 0.5 + 1e-6)`; `start = R(s*fps)`, `frames = max(1, R((s+len)*fps) - start)`. A piece that begins on the frame where the previous one of the same clip ended is joined to it.
- Picture, per shot: `-ss start/fps`, `fps={fps}:start_time=0`, `tpad=stop_mode=clone:stop_duration=1`, `trim=end_frame={frames}`, `setpts=PTS-STARTPTS`, HDR chain as in `reel_maker.build_filters` (only if `reel_maker.has_filter("zscale")`), `crop=<crops[shot]>` if given, then fit (`crop` or `blur`, same look as `reel_maker`), `setsar=1,format=yuv420p`; libx264 veryfast crf 20, bt709 tags, `-video_track_timescale 30000`, no sound. Encode `max(1, cpu_count // 2)` at once, then join with the concat demuxer and `-c copy`.
- Cache name: SHA-1 of clip path, size, mtime and everything that affects the picture, plus a `VERSION` number. After a render, delete shots it did not use.
- `clip_sound`: `aresample=48000:async=1:first_pts=0` so late sound stays in step. `assemble` works with `numpy.memmap`, takes `RATE // fps * frames` samples per shot, uses silence past a clip's end, and fades 5 ms out and in at joins that are not continuous.

- [ ] **Tests** (make clips with ffmpeg `testsrc2`/`sine`, 640x360, a few seconds):
  - `test_formats`: `("9:16",1080)` 1080x1920, `("16:9",2160)` 3840x2160, `("1:1",720)` 720x720, `("4:5",1080)` 1080x1350
  - `test_continuous_pieces_become_one_shot`: `(a,1,1.017),(a,2.017,1)` gives one shot of 61 frames at 30 fps
  - `test_eighty_small_cuts_have_exactly_the_planned_frames_and_no_gaps`: total frames equal the plan, largest gap between packets under 34 ms, sound length within 1 sample of `frames * 1600`
  - `test_a_variable_frame_rate_clip_keeps_exact_length`; `test_a_clip_without_sound_is_silent_for_its_length`
  - `test_sound_that_starts_late_stays_in_step`: tone delayed 0.5 s is still at 0.5 s, within 10 ms
  - `test_a_name_with_spaces_apostrophe_hash_and_accent_renders`: `it's #1 café.mp4`
  - `test_a_second_render_encodes_only_what_changed`: change one of three shots; two cached files keep their mtime, the unused one is gone
  - `test_joins_do_not_click`: two pieces of a 200 Hz tone joined out of phase; largest sample step at the join is no bigger than inside the tone
- [ ] **Implement**, run the checks, commit `feat: frame-exact renderer with a shot cache`, push.

### Task 2: `reel.py` uses the new renderer

**Files:** Modify `assets/script/reel.py`, `reframe.py`, `audiomix.py`, their tests, `CLAUDE.md`, `.gitignore` if needed.

**Interfaces - Consumes:** Task 1. **Produces:**

```python
# reframe.py (replaces reframe_cut and color_tags)
def crop_filter(src: Path, start: float, end: float, display: Tuple[int, int], aspect: float, detect=face_centre) -> Optional[str]
    # "w:h:x='...':y=0" for ffmpeg's crop, t counted from the shot's start; None when no reframing is needed or no face is seen
# audiomix.py
def mix(picture: Path, bed: Path, output: Path, music=None, music_volume=0.5, duck=True, voices=(), fade_out=FADE_OUT, normalize=True) -> None
```

**Decisions:** `reel.run` keeps `reel_maker.load_segments`, then: pieces -> shots -> picture + sound -> captions as today -> mix. `removeSilence` uses `reel_maker.speech_ranges` per cut before shots are made, so narration and music follow the shortened cuts. `maxLength` trims the last shot. `normalize` applies `loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000` to the bed. The picture now lands exactly where planned: delete `picture_delay`, `VIDEO_START`, `music_delay` and their tests. Work files stay in `.reel-work/` (removed at the end); `.reel-cache/` stays. Face positions per clip are kept in `.reel-cache/` so neighbouring cuts get the same crop. Decoded clip sounds take about 690 MB an hour, so after a render delete the ones it did not use.

- [ ] **Tests:** existing `test_reel.py`, `test_audiomix.py`, `test_reframe.py` behaviours still hold (adapt calls, not expectations; only `.reel-cache` is left behind). Add `test_cuts_land_on_the_planned_frame` (scene change within 1 frame), `test_remove_pauses_keeps_narration_on_its_cut`, `test_two_neighbouring_cuts_of_one_shot_share_the_crop` (crop positions differ by under 2 px at the join).
- [ ] **Implement**, update the CLAUDE.md sentence on how `reel.py` renders, checks, commit `feat: reel.py renders frame-exact`, push.

### Task 3: Shape, size, first cut and status

**Files:** Modify `settings.py`, `reel.py`, `types.ts`, `parse.ts`, `ProjectStore.ts`, both stores, `storeContract.ts`, `projectReducer.ts`, `ProjectProvider.tsx`, `OptionsPanel.tsx`, `Shell.tsx`; create `src/components/StatusLine.tsx`; tests beside each.

**Interfaces - Produces:** settings `aspect: '9:16'|'16:9'|'1:1'|'4:5'` (`'9:16'`), `resolution: 720|1080|2160` (1080), `fps: 24|25|30|60` (30), `firstCut: 'everything'|'highlights'` (`'everything'`), `language: string|null` (null). `status.json`: `{"state":"working"|"idle"|"failed","message":string,"updated":ms}`. TS `RenderStatus` with those fields; `ProjectStore.readStatus(): Promise<RenderStatus | null>`; `ChangeKind` gains `'status'`; `ProjectState.status`.

**Decisions:** `reel.run` writes `status.json` at every `say`, `idle` when done, `failed` with the reason on error (also in `--watch`). `firstCut: everything` writes one `clip 0 end` line per clip when there is no `cuts.txt`; `highlights` is today's behaviour. `StatusLine` shows the message; `working` with `updated` over 10 minutes old reads "The render command may have stopped". An unreadable `status.json` counts as none. Also here: `settings.inside(folder: Path, name: str, where: str) -> Path`, which stops with a message naming the file and `where` when a name resolves outside the project folder (absolute, `..`, or a link that leads out). Use it for clips in `cuts.txt`, `music`, `voiceover`, a `reference` file and `@recordings`; later tasks use it for every new file name.

- [ ] **Tests:** `../x.mp4`, an absolute path and a link leading out are refused before anything renders, for each of the five places, while a clip in a subfolder still works; settings agree on both sides; each aspect gives the right size from `reel.run`; first cut both ways (the existing suggestion test sets `highlights`); status goes working then idle, and failed with the reason when the music file is missing; store contract reads status and reports its change; StatusLine shows message, failure and the stale text.
- [ ] **Implement**, checks, commit `feat: choose shape, size and frame rate, and see what the render is doing`, push.

### Task 4: Transcripts

**Files:** Create `assets/script/transcribe.py`, `tests/test_transcribe.py`. Modify `reel.py`, `captions.py` (Whisper call takes a prompt), tests.

**Interfaces - Produces:** `transcripts/<clip name>.json`: `{"version":1,"clip":str,"size":int,"language":str|null,"words":[{"start":s,"end":s,"text":str,"speaker":str|null}],"peaks":[0..100]}` (20 peaks a second).

```python
Word = Dict[str, Any]
def tighten(words: List[Word], loudness: np.ndarray) -> List[Word]       # loudness: dB per 10 ms
def ensure(folder: Path, clips: Sequence[Path], language: Optional[str], transcriber, say) -> Dict[str, dict]   # by clip name
def load(folder: Path, clip: str) -> Optional[dict]                       # None if missing, unreadable or for another clip size
```

**Decisions:** uses `captions.words_of`, so invented words are already dropped. Prompt when language is null or `en`: `"Um, uh, so, like, you know, hmm. I, I was, uh, thinking, um, that..."`. Quiet = below `p10 + 0.35 * (p90 - p10)` of the clip's loudness; a quiet run of 0.15 s or more at either end of a word is trimmed off, keeping at least 0.08 s. `reel.run` transcribes the clips in `cuts.txt`, after cuts exist and before rendering. A transcript whose `size` matches is never rewritten. Tests pass a stand-in transcriber; only one test runs real Whisper, and it skips when the model isn't cached.

- [ ] **Tests:** `test_a_word_stretched_over_a_pause_is_tightened` (word 4.46-6.24 with sound only from 6.0 starts at 6.0 ± 0.03); `test_a_transcript_is_made_once_and_the_users_corrections_survive`; `test_a_changed_clip_is_transcribed_again`; `test_a_clip_without_speech_gets_an_empty_word_list`; `test_odd_file_names_work`; `test_an_interrupted_write_leaves_no_partial_file`; `test_real_whisper_keeps_fillers` (macOS `say`: "So, um, I started the company in, uh, twenty nineteen" gives both fillers).
- [ ] **Implement**, checks, commit `feat: word-level transcripts for every clip in the edit`, push.

### Task 5: Captions from the transcript, and subtitle files

**Files:** Modify `captions.py`, `render.py`, `reel.py`, `settings.py`, `types.ts`, `parse.ts`, `OptionsPanel.tsx`; create `assets/script/exports.py`; tests.

**Interfaces - Produces:** settings `captionStyle: 'outline'|'box'|'highlight'` (`'outline'`), `captionPosition: 'bottom'|'middle'|'top'` (`'bottom'`), `captionColor: '#RRGGBB'` (`'#FFD400'`, the highlight).

```python
# render.py
@dataclass(frozen=True)
class Track: x: int; y: int; items: Tuple[Tuple[int, int, Path], ...]     # (first reel frame, frames, png); same-size images, no overlaps
# render_picture gains: tracks: Sequence[Track] = ()
# captions.py
def reel_words(shots: Sequence[Shot], transcripts: Mapping[str, dict], fps: int) -> List[Word]   # times in the reel; a word counts if its midpoint is in the shot
def caption_track(captions, words, style, position, color, fmt: Format, folder: Path) -> Optional[Track]
# exports.py
def write_exports(folder: Path, captions: Sequence[Caption], words: Sequence[Word]) -> None      # exports/reel.srt, reel.vtt, reel.txt
```

**Decisions:** each shot overlays only its own slice of a track, through one ffconcat image input, so a style change re-encodes shots but moving a shot doesn't. `highlight` draws one image per spoken word, that word in `captionColor`. Delete `burn`, `caption_video` and the captions command line if nothing uses them. Exports are written whenever there are words, even with captions off.

- [ ] **Tests:** `test_a_deleted_word_is_not_captioned`; `test_a_corrected_word_is_captioned_as_corrected`; `test_captions_show_on_the_exact_frames`; `test_a_caption_that_spans_two_shots_continues`; `test_highlight_colours_the_spoken_word`; `test_each_position`; `test_srt_and_vtt_are_well_formed` (exact expected text for two captions); options panel shows style, position and colour only with captions on.
- [ ] **Implement**, checks, commit `feat: caption styles drawn from the transcript, plus srt, vtt and txt`, push.

### Task 6: Transcripts, undo and redo in the app

**Files:** Modify `types.ts`, `parse.ts`, `ProjectStore.ts`, `FsAccessStore.ts`, `MemoryStore.ts`, `storeContract.ts`, `fakeFs.ts`, `projectReducer.ts`, `ProjectProvider.tsx`; tests.

**Interfaces - Produces:**

```ts
export interface Word { start: number; end: number; text: string; speaker: string | null }
export interface Transcript { version: 1; clip: string; size: number; language: string | null; words: Word[]; peaks: number[] }
// ProjectStore
readTranscripts(clips: string[]): Promise<Record<string, Transcript>>   // missing or invalid ones are left out
writeTranscript(transcript: Transcript): Promise<void>
// ProjectState: transcripts: Record<string, Transcript>; past: Cut[][]; future: Cut[][]
// EditOp: { op: 'set'; cuts: Cut[] }     ProjectAction: { type: 'undo' } | { type: 'redo' } | { type: 'setTranscript'; transcript: Transcript }
```

**Decisions:** transcripts load with the project and again when `status` changes. `setTranscript` saves like settings do and reports a failure the same way. History holds 100 steps; an edit clears `future`; `cuts.txt` changed by someone else clears both. Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z work anywhere except in a text field. Transcript files mirror the clip's place: `sub/b.mp4` is in `transcripts/sub/b.mp4.json`, and its `clip` field is the path from the project folder with `/` and no leading `./`; look clips up by that same normalised name. So store file names may contain folders; reject `..`, empty parts and absolute paths.

- [ ] **Tests:** contract: round trip, missing folder, broken JSON left out, `..` refused; reducer: undo, redo, edit after undo, cap of 100, outside change clears history, undo marks dirty; keys ignored inside inputs.
- [ ] **Implement**, checks, commit `feat: load transcripts, undo and redo`, push.

### Task 7: The script as a view of the cuts

**Files:** Create `src/core/script.ts`, `src/core/script.test.ts`.

**Interfaces - Produces:**

```ts
export interface ScriptWord { key: string; cutIndex: number; file: string; index: number; word: Word }   // index in transcript.words
export interface Paragraph { id: string; speaker: string | null; words: ScriptWord[] }
export type Transcripts = Record<string, Transcript>
export function scriptWords(cuts: Cut[], transcripts: Transcripts): ScriptWord[]
export function paragraphs(words: ScriptWord[]): Paragraph[]
export function removeWords(cuts: Cut[], words: ScriptWord[], transcripts: Transcripts): Cut[]
export function takeWords(cuts: Cut[], words: ScriptWord[], transcripts: Transcripts): Cut[]             // the footage under them, new ids
export function insertCuts(cuts: Cut[], pieces: Cut[], before: ScriptWord | null, transcripts: Transcripts): Cut[]   // null = at the end
export function hiddenAfter(cuts: Cut[], cutIndex: number, transcripts: Transcripts): Word[]             // removed words between this cut and the next of the same clip
export function restoreAfter(cuts: Cut[], cutIndex: number): Cut[]                                       // joins the two cuts
```

**Decisions:** a word is in a cut if its midpoint is in `[start, end)`; words are sorted, so find them by binary search. A cut edge between two words goes at the midpoint of the gap between them. Pieces of `MIN_CUT_SECONDS` or less are dropped. The first piece of a split keeps the cut's id and note. A paragraph ends when the speaker or clip changes, at a pause over 1.2 s, or after a sentence once it has 80 words. `key` is `cutId:index`.

- [ ] **Tests:** deleting one word, words across two cuts, a cut's first and last words, every word; the same clip used twice (only the chosen copy changes); `takeWords` + `removeWords` + `insertCuts` moves a sentence and total length is unchanged within 0.01 s; restoring gives back the original cuts; clip without a transcript gives no words and is left alone; open-ended cut; `10,000 words in 500 cuts: scriptWords + removeWords under 50 ms` (median of 5).
- [ ] **Implement**, checks, commit `feat: script operations on cuts`, push.

### Task 8: Script view

**Files:** Create `src/components/ScriptView.tsx`, `ScriptParagraph.tsx`, `src/hooks/useWordSelection.ts`, tests. Modify `Shell.tsx` (tabs **Script** and **Storyboard**; Script first when any clip has a transcript), `src/styles/app.css`.

**Interfaces - Consumes:** Tasks 6, 7. **Produces:** `useWordSelection(words)` -> `{ from, to, selected: ScriptWord[], handlers }`; `ScriptView` props `{ onSeek(word: ScriptWord): void; currentKey: string | null }`.

**Decisions:** click places the cursor, drag or Shift+click selects, Shift+arrows extend. Delete/Backspace removes, Cmd/Ctrl+X, C, V move or copy pieces of footage, Escape clears. Removed words show as a small `…` button that says how many, and restores them. `React.memo` per paragraph with `content-visibility: auto`; the word being spoken is marked through a ref, not by re-rendering. Clips with no transcript show as one block with their name. Read-only and conflict states block edits as in the storyboard. Empty state: "Start the render command to transcribe your clips." Reuse the tokens in `tokens.css`; keyboard use and visible focus throughout.

- [ ] **Tests:** each key and gesture above dispatches the expected cuts; restore; read-only blocks; deleting in one paragraph does not re-render the others (render counter); tabs switch and default correctly.
- [ ] **Implement**, checks, commit `feat: edit the video by editing its script`, push.

### Task 9: Live preview, and a browser check

**Files:** Create `src/core/playback.ts`, `src/hooks/useCutPlayer.ts`, `src/components/EditPreview.tsx`, `e2e/smoke.mjs`, tests. Modify `PhonePreview.tsx`/`Shell.tsx`, `package.json` (`playwright-core` dev dependency, `"e2e": "node e2e/smoke.mjs"`).

**Interfaces - Produces:**

```ts
export function locate(cuts: Cut[], durations: Record<string, number>, at: number): { cutIndex: number; time: number } | null   // edit time -> source time
export function editTime(cuts: Cut[], durations: Record<string, number>, cutIndex: number, time: number): number
export function useCutPlayer(cuts: Cut[]): { videoRef; playing: boolean; toggle(): void; seek(at: number): void; onTick(listener: (at: number) => void): () => void }
```

**Decisions:** one `<video>`; at a cut's end it jumps to the next cut (`requestVideoFrameCallback`), changing the source when the clip changes. Preview tabs: **Edit** (default), **Render**, **Source clip**. The frame has the chosen aspect; captions are shown in CSS approximating the chosen style. Clicking a word seeks; Space plays or pauses outside text fields. The e2e script builds the app, makes a 6 s clip with ffmpeg, serves the build on a free port, opens installed Chrome through `playwright-core`, replaces `showDirectoryPicker` with `navigator.storage.getDirectory()` filled with the clip, a transcript and `cuts.txt`, then checks: script shows; deleting a word rewrites `cuts.txt`; undo restores it; playing skips the removed part; no console errors. It saves a screenshot, cleans up, and takes under 40 s.

- [ ] **Tests:** `locate` and `editTime` are inverses across cuts, at edges and past the end; player skips to the next cut and stops at the last (fake video element); word click seeks; `npm run e2e` passes.
- [ ] **Implement**, look at the screenshot and fix what looks wrong, checks, commit `feat: play the edit live, without rendering`, push.

### Task 10: Correct words, name speakers, search

**Files:** Modify `ScriptView.tsx`, `ScriptParagraph.tsx`, `script.ts`; create `src/components/ScriptSearch.tsx`; tests.

**Interfaces - Produces:** `correctWord(t: Transcript, index: number, text: string): Transcript`; `renameSpeaker(t: Transcript, from: string | null, to: string): Transcript`; `setSpeaker(t: Transcript, indexes: number[], to: string): Transcript`; `findWords(words: ScriptWord[], query: string): ScriptWord[][]`.

**Decisions:** double-click (or Enter on a word) edits its text in place; Enter saves, Escape cancels, empty text is refused. Clicking a speaker's name renames them in every clip, or changes only this paragraph. Words removed from the start or end of the edit, or of a run of one clip, get a `…` restore button too, like those between two cuts (today only undo brings them back). Closing the tab while a correction is unsaved or failed asks first, as for cuts. Search ignores case and punctuation, matches phrases, and shows "3 of 12" with next and previous.

- [ ] **Tests:** each function; each interaction dispatches `setTranscript` with the right content and leaves cuts alone; phrase search across cuts.
- [ ] **Implement**, checks and e2e, commit `feat: correct words, name speakers, search the script`, push.

### Task 11: Detect speakers

**Files:** Create `assets/script/models.py`, `speakers.py`, tests. Modify `transcribe.py`, `settings.py`, `types.ts`, `parse.ts`, `OptionsPanel.tsx`, `requirements.txt` (`sherpa-onnx`).

**Interfaces - Produces:** `models.fetch(name: str) -> Path`; `speakers.assign(words, turns) -> List[Word]`; `speakers.label(sound: Path, words, count: Optional[int]) -> List[Word]`; setting `speakers: number|null` (null = work it out, 1 = off).

**Decisions:** models go to `~/.cache/edit-it-for-me/`, downloaded over HTTPS to a temporary file, checked, then renamed; a wrong checksum deletes the file and stops with a message. Base URL `https://github.com/k2-fsa/sherpa-onnx/releases/download/`:
- `speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2`, take only member `sherpa-onnx-pyannote-segmentation-3-0/model.onnx`, SHA-256 of the member `220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079`
- `speaker-recongition-models/wespeaker_en_voxceleb_CAM++.onnx` (the misspelling is theirs), SHA-256 `00eddc01af58afef93d870df1138e41711619b4b7c1c505b48106ee003daa833`

Run in a child process on 16 kHz mono; `FastClusteringConfig(num_clusters=count or -1, threshold=0.5)`, `min_duration_on=0.3`, `min_duration_off=0.5`. A word takes the turn it overlaps most, else the nearest. Names are `Speaker 1`, `Speaker 2` in order of appearance; one speaker found means null. If a download fails, keep the transcript without speakers and say so.

- [ ] **Tests:** `assign` overlap, nearest, order; `fetch` with a local file server: good, bad checksum, archive with an extra `../evil` member; real run on a six-turn `say` conversation (Samantha, Daniel) labels every turn right, skipped when models aren't cached; UI option.
- [ ] **Implement**, checks, commit `feat: detect who is speaking`, push.

### Task 12: Clean-up panel: fillers and pauses

**Files:** Create `src/core/cleanup.ts`, `src/components/CleanupPanel.tsx`, tests. Modify `Shell.tsx`, `app.css`.

**Interfaces - Produces:**

```ts
export interface Suggestion { id: string; kind: 'filler' | 'repeat' | 'pause' | 'retake'; label: string; cutIndex: number; from: number; to: number }  // source times to remove
export function findFillers(words: ScriptWord[]): Suggestion[]
export function findPauses(words: ScriptWord[], longest: number, keep?: number): Suggestion[]    // keep defaults to 0.25 s
export function applySuggestions(cuts: Cut[], suggestions: Suggestion[]): Cut[]
```

**Decisions:** always fillers: um, umm, uh, uhh, er, erm, ah, hmm, mm, mhm. Only when set off by commas on both sides: like, you know, I mean, sort of, kind of, so, right, actually, basically. A repeat is 1 to 4 words said twice in a row within 0.6 s; the first is removed. A pause longer than `longest` (default 0.7 s) is cut to `keep`, half on each side. The panel groups by kind with counts, seconds saved, a tick box each, a play button each, and **Remove ticked** as one undo step. Always-fillers, repeats and pauses start ticked; comma fillers do not.

- [ ] **Tests:** "So, um, I started the company in, uh, 2019" finds two; "I like it" finds none; "really, like, hard" finds one, unticked; "I think that, I think that the" finds one repeat; pauses shorten to 0.25 s ± 0.01; applying many at once equals applying them one by one; one undo brings all back.
- [ ] **Implement**, checks, commit `feat: remove filler words and long pauses in one click`, push.

### Task 13: Retakes

**Files:** Modify `cleanup.ts`, `CleanupPanel.tsx`, tests.

**Interfaces - Produces:** `findRetakes(words: ScriptWord[]): Suggestion[]`.

**Decisions:** sentences end at `. ? !` or a pause over 0.7 s; compare each with the next 4 from the same clip, lower case, no punctuation, 3 words or more. Retake if `2 * longestCommonSubsequence / (lenA + lenB) >= 0.7`, or the earlier one is shorter and its first 4 or more words match. The last take is kept. Start unticked, showing both takes side by side with play buttons.

- [ ] **Tests:** three tries of a line keep the last; a false start of 4 words is found; "Thank you." twice is not (too short); two different sentences with the same opening three words are not; a list with parallel wording ("The first thing is speed. The second thing is price.") is not.
- [ ] **Implement**, checks, commit `feat: find retakes and keep the last one`, push.

### Task 14: Studio Sound

**Files:** Create `assets/script/studiosound.py`, tests. Modify `models.py`, `soundtrack.py`, `reel.py`, `settings.py`, `types.ts`, `parse.ts`, `OptionsPanel.tsx`.

**Interfaces - Produces:** `studiosound.clean(raw: Path, output: Path) -> None` (both s16le stereo 48 kHz, same sample count); `soundtrack.clip_sound(src, cache, clean: bool = False)`; setting `studioSound: boolean` (false).

**Decisions:** model `speech-enhancement-models/dpdfnet2_48khz_hr.onnx`, SHA-256 `0b399f8a58dc4d70d8cd97541f5c39869406145193b957d00a03b66070944928`, through `sherpa_onnx.OfflineSpeechDenoiser` in a child process. Mix to mono, work in 60 s pieces overlapping by 1 s with a crossfade, make up any missing samples at the end, blend 95% cleaned with 5% original so rooms don't go dead, then ffmpeg `highpass=f=80,deesser,acompressor=threshold=-21dB:ratio=3:attack=5:release=120`. Measured in planning: pause noise -38.6 to -79.2 dB before blending, treble unchanged.

- [ ] **Tests** (skip when the model isn't cached): speech with pink noise: pauses at least 18 dB quieter, energy above 8 kHz within 3 dB of the clean voice, sample count identical, shift under 2 ms by cross-correlation; a 130 s clip has no jump at the piece edges; off by default; turning it on re-encodes no picture.
- [ ] **Implement**, checks, commit `feat: Studio Sound cleans up voices`, push.

### Task 15: Timeline strip

**Files:** Create `src/components/Timeline.tsx`, `src/core/timeline.ts`, tests. Modify `Shell.tsx`, `app.css`, `e2e/smoke.mjs`.

**Interfaces - Produces:** `layout(cuts, durations, pxPerSecond): { cutIndex: number; x: number; width: number }[]`; `peaksFor(cut, transcript, columns): number[]`.

**Decisions:** under the script or storyboard: one block per cut with its waveform on a canvas, a playhead, click to seek, zoom (fit to 200 px/s), drag a block's edge to trim (through `trimCut`, one undo step per drag, arrow keys move a focused edge by one frame). Draw only what is on screen.

- [ ] **Tests:** layout sums to the edit's length; peaks match the cut's part of the clip; dragging an edge trims and stops at the clip's end and the minimum length; one undo per drag; keyboard trimming.
- [ ] **Implement**, checks and e2e, commit `feat: timeline with waveform and draggable cut edges`, push.

### Task 16: Titles and lower thirds

**Files:** Create `assets/script/layers.py`, `src/core/layers.ts`, `src/components/LayerEditor.tsx`, tests. Modify `reel.py`, `ProjectStore.ts` and both stores, `projectReducer.ts`, `ScriptView.tsx`, `EditPreview.tsx`.

**Interfaces - Produces:** `layers.json`: `{"version":1,"layers":[Layer]}`.

```ts
export type Layer = { id: string; file: string; start: number; end: number } & (      // file and times: the clip moment it sits on
  | { kind: 'title'; text: string; subtitle: string | null; style: 'lower-third' | 'headline' })
```

`layers.load(folder) -> List[dict]`; `layers.place(layers, shots, fps) -> List[Placed]` with `Placed(layer, start: int, frames: int)` in reel frames; `layers.title_tracks(placed, fmt, color, folder) -> List[Track]`. Store: `readLayers()`, `writeLayers(layers)`, `ChangeKind` `'layers'`.

**Decisions:** a layer shows wherever its clip moment is in the edit, so it follows words when they move and goes when they are deleted. Select words, then **Add title**. Titles overlapping in time go on separate tracks. Accent colour is `captionColor`. Layers show as small chips at their first word; click to edit or remove. `layers.json` is watched by `reel.py`; an invalid one stops the render with the reason and is never overwritten by the app.

- [ ] **Tests:** placement after deletes, moves and a repeated clip; a title is visible on exactly its frames; long text wraps inside the frame in all four aspects; emoji or missing glyphs don't crash; UI add, edit, remove; store contract.
- [ ] **Implement**, checks, commit `feat: titles and lower thirds tied to the script`, push.

### Task 17: B-roll and images

**Files:** Modify `layers.py`, `render.py`, `layers.ts`, `LayerEditor.tsx`, stores (`listMedia(): Promise<string[]>`, videos and `.png .jpg .jpeg .webp`), tests.

**Interfaces - Produces:** `Layer` gains `{ kind: 'media'; media: string; from: number; placement: 'full' | 'corner' }`; `render.Insert(start: int, frames: int, src: Path, src_start: int, placement: str)`; `render_picture(..., inserts: Sequence[Insert] = ())`.

**Decisions:** the voice carries on under B-roll; its own sound is not used. `full` fills the frame, `corner` is 30% of the width, bottom right, 4% margin. A video shorter than its place holds its last frame. B-roll files are left out of `firstCut`. A name that leaves the folder is refused.

- [ ] **Tests:** picture changes on exactly the right frames and the sound does not; corner position by pixel; short B-roll holds; image; `../secret.mp4` and an absolute path are refused; picker lists videos and images.
- [ ] **Implement**, checks, commit `feat: B-roll and images over the script`, push.

### Task 18: Several cameras

**Files:** Create `assets/script/angles.py`, tests. Modify `render.py`, `reel.py`, `settings.py`, `types.ts`, `parse.ts`.

**Interfaces - Produces:** settings `angles: { file: string; speaker: string | null }[]` (`[]`; the first is the main one, whose sound and transcript are used), `angleLayout: 'auto'|'speaker'|'split'|'corner'` (`'auto'`).

```python
def offset(main: np.ndarray, other: np.ndarray) -> Tuple[float, float]    # loudness per 10 ms; (seconds to add to main time to get other time, confidence 0-1)
def direct(shots, words, angles, layout, fps) -> List[Shot]                # Shot gains panels: Tuple[Panel, ...] = ()
@dataclass(frozen=True)
class Panel: src: Path; start: int; rect: Tuple[float, float, float, float]   # x, y, w, h as fractions of the frame
```

**Decisions:** offsets by FFT cross-correlation, kept in `.reel-cache/angles.json`; low confidence stops the render: "couldn't line up B with A: were they recorded together?". `speaker` shows whoever talks, with no picture shorter than 1.5 s and changes at word gaps. `split` is side by side when wide, stacked when tall. `corner` is the main full with the second at 30%, bottom right. `auto` is `speaker`, but `split` when 4 or more turns fall within 8 s, and a 2.5 s look at the listener once a turn passes 15 s. An angle that wasn't recording at that moment falls back to the main one. Other angles are left out of `firstCut`.

- [ ] **Tests:** offset recovered within 20 ms for +1.24 s and -3.5 s with different noise; unrelated sound gives low confidence; `direct` cases for each layout, minimum length, fallback, total frames unchanged; one rendered two-camera clip shows the right colour per speaker at the exact frame.
- [ ] **Implement**, checks, commit `feat: line up several cameras and follow the speaker`, push.

### Task 19: Cameras in the app

**Files:** Create `src/components/AnglesPanel.tsx`, tests. Modify `layers.ts`, `layers.py`, `LayerEditor.tsx`, `angles.py`, `Shell.tsx`.

**Interfaces - Produces:** `Layer` gains `{ kind: 'angle'; show: string }` (an angle's file name, `split` or `corner`).

**Decisions:** the panel lists clips to tick as "recorded together", choose the main one, who is on each, and the layout. Select words, then **Change camera** to override that part; it wins over the automatic choice.

- [ ] **Tests:** panel writes the right settings and refuses fewer than two; override wins on exactly its frames; an override naming a removed angle is ignored with a note.
- [ ] **Implement**, checks and e2e, commit `feat: choose cameras and layouts in the app`, push.

### Task 20: Replace the background

**Files:** Create `assets/script/background.py`, tests. Modify `models.py`, `render.py`, `reel.py`, `settings.py`, `types.ts`, `parse.ts`, `OptionsPanel.tsx`.

**Interfaces - Produces:** setting `background: string|null` (null, `'blur'`, `'#RRGGBB'`, or an image in the folder); `background.matte(src: Path, start: int, frames: int, fps: int, cache: Path) -> Path` (grey video).

**Decisions:** model `https://github.com/opencv/opencv_zoo/raw/main/models/human_segmentation_pphumanseg/human_segmentation_pphumanseg_2023mar.onnx` (Apache-2.0, 6,163,938 bytes): pin the URL to a commit, download once, record its SHA-256 in `models.py`. Run with `cv2.dnn`; smooth over time (0.6 new, 0.4 previous) and soften the edge. Applies to the main footage, not B-roll or images. Say in the message that this is slow.

- [ ] **Tests:** a photo of a person (scikit-image astronaut) moving over a plain colour: centre of the face kept within 5 levels, a corner replaced; blur, colour and image; `../x.jpg` refused; same frame count.
- [ ] **Implement**, checks, commit `feat: blur or replace the background`, push.

### Task 21: Shorts

**Files:** Create `src/components/ShortsMenu.tsx`, tests. Modify `reel.py`, `settings.py`, `ProjectStore.ts`, both stores, `ProjectProvider.tsx`, `Shell.tsx`, `ScriptView.tsx`.

**Interfaces - Produces:** `reel.run(folder, overrides, say, transcriber, short: Optional[str] = None)`; `ProjectStore.listShorts(): Promise<string[]>`, `forShort(name: string): ProjectStore`, `createShort(name: string, cuts: string, settings: ReelSettings): Promise<void>`.

**Decisions:** a short is `shorts/<name>.txt`, `shorts/<name>.settings.json`, `shorts/<name>.mp4`; transcripts and layers are shared. `forShort` returns the same kind of store with those three paths, so the rest of the app needs no change: switching version is switching store, with unsaved edits written first. Names: letters, digits, spaces, `-` and `_`, up to 60. Each version keeps its shots in its own folder, `.reel-cache/<name>/`, because a render deletes shots it did not use; clip sounds are shared, and kept while any version uses them. Select words, then **Make a short**: 9:16, captions on, other options copied. `reel.py` renders the main video and every short whose inputs changed; its exports go to `exports/<name>.*`.

- [ ] **Tests:** contract for the three methods and bad names (`../x`, empty, `a/b`); switching keeps edits; editing a short leaves `cuts.txt` alone; a render makes both files, and changing one short re-renders only it.
- [ ] **Implement**, checks and e2e, commit `feat: make shorts from the same footage`, push.

### Task 22: Claude as co-editor

**Files:** Create `assets/script/script.py`, tests, `.claude/skills/edit-video/SKILL.md`.

**Interfaces - Produces:** `script.py FOLDER [--short NAME]` prints the edit as numbered sentences, `[12] 1:02.3 Jane: text`, times in the reel; `--keep 1-5,8,20-24,12` writes the cut list from those sentences in that order (ranges count up; a sentence may be named once) (keeps the old one as `cuts.txt.bak`); `--new-short NAME --keep ...` makes a short.

**Decisions:** the skill tells Claude how to use it, in under 120 lines: edit for clarity, pick clips, write `exports/chapters.txt` (YouTube format, first at 0:00), `exports/show-notes.md`, `exports/posts.md`, translate `exports/reel.srt` to `exports/reel.<lang>.srt` keeping numbers and times, and add titles to `layers.json`. It says to check for a running `--watch`, never to invent quotes, and never to read video frames.

- [ ] **Tests:** numbering and times after cuts; keep in a new order; bad ranges refused with the reason and nothing written; backup made; short created.
- [ ] **Implement**, follow the skill once on a `say`-made interview to check it works, checks, commit `feat: script.py and a skill, so Claude can edit by sentence`, push.

### Task 23: Timeline for other editors

**Files:** Create `assets/script/timeline_xml.py`, tests. Modify `exports.py`, `reel.py`.

**Interfaces - Produces:** `timeline_xml.write(shots, fmt, titles, output: Path) -> None`, Final Cut 7 XML (`xmeml` version 5), at `exports/reel.xml`.

**Decisions:** one video track and linked stereo sound per shot, B-roll on a second track, other angles as their own clips, times in whole frames, file URLs percent-encoded, built with `xml.etree.ElementTree`.

- [ ] **Tests:** parses; durations add up to the reel; in, out, start and end for three known shots; a name with `&`, a space and an accent; sound linked to picture.
- [ ] **Implement**, checks, commit `feat: export the timeline for Premiere and Resolve`, push.

### Task 24: Record in the app

**Files:** Create `src/hooks/useRecorder.ts`, `src/components/RecordPanel.tsx`, `src/components/Teleprompter.tsx`, tests. Modify `ProjectStore.ts`, both stores, `Shell.tsx`.

**Interfaces - Produces:** `ProjectStore.createRecording(name: string): Promise<{ write(chunk: Blob): Promise<void>; close(): Promise<void>; abort(): Promise<void> }>`; `useRecorder(store)` -> `{ state, start(options), stop() }`.

**Decisions:** camera and mic, screen, or both (two files started together, set as angles with the `corner` layout). `video/mp4;codecs=avc1.640028,mp4a.40.2`, falling back to WebM; chunks of 1 s go straight to disk. Names `camera 2026-12-22 14.03.mp4`; never overwrites. New clips are added to the end of the edit. Browser WebM files record no duration, which `reel_maker.load_segments` can't use ("past the clip's length (0.0s)"): a recording, and any WebM like it, must work in the edit. Teleprompter: paste text, choose speed and size, scrolls while recording. Stopping, closing the panel or leaving the page releases the camera; a refused permission is explained.

- [ ] **Tests:** with a fake `MediaRecorder`: chunks written in order, both files closed, tracks stopped on stop, unmount and error, refusal message, angles set, no overwrite; e2e with Chrome's `--use-fake-device-for-media-stream` records 2 s and `ffprobe` reads the file.
- [ ] **Implement**, checks and e2e, commit `feat: record camera and screen with a teleprompter`, push.

### Task 25: Guide and finish

**Files:** Modify `README.md`, `CLAUDE.md`, `e2e/smoke.mjs`; delete anything now unused.

**Decisions:** README opens with editing a talking-head video by its script; reels, music and reference move to a second section; every new option, file and known limit from the spec is covered, in the README's current plain style, without repeating itself (today it explains several features twice: merge those). CLAUDE.md lists the new files, commands and settings. The side panels are grouped with `<details>` so the page isn't a wall of boxes: Clean-up, Look, Cameras, Sound, Export.

- [ ] Search for code, settings, styles and exports that nothing uses, and delete them.
- [ ] Whole path by script: a 60 s two-person `say` interview from an empty folder to `reel.mp4` with speakers, clean-up, captions, a title and one short; check lengths and subtitles against the plan.
- [ ] Checks and e2e, commit `docs: guide for script editing, and tidy up`, push.
