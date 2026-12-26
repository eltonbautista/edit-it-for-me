# Edit It For Me

A small local web app for editing vertical reels with Claude, without spending tokens on watching footage.

Claude reads a short text summary of your clips, picks the best moments, and writes a `cuts.txt`. A free local script (`ffmpeg`) renders it. You see the result here, tweak the cuts by hand or tell Claude what to change, and render again. The app is the window onto that loop: it shows and edits the files in your project folder. **It never renders and never calls an LLM**, and your videos never leave your machine.

**Contents:** [How it works](#how-the-loop-works-in-four-moves) · [What the app does](#what-the-app-does) · [Set up once](#1-set-up-once) · [Make your first reel](#2-make-your-first-reel-step-by-step) · [Make it feel like another video](#3-make-it-feel-like-another-video) · [What each feature does](#4-what-each-feature-does) · [Every field, explained](#5-every-field-explained) · [Files](#6-the-files-in-your-folder) · [Troubleshooting](#7-troubleshooting) · [Development](#development)

## How the pieces fit

```text
 you ── plan, cuts, options ──▶  the app  ──saves──▶  files in your folder
                                                          │
 Claude ── reads plan.txt, summary ── writes cuts.txt ────┤
                                                          ▼
                                   reel.py (a command in your terminal)
                                   reads the files, renders, writes reel.mp4
                                                          │
                          the app shows the new reel  ◀───┘
```

The app can't run programs. That is on purpose, so it stays safe and simple. Instead, you run **one command** in a terminal and leave it running. It watches the folder and re-renders whenever something changes. The app writes your choices to files, the command reads them, and the app shows each new `reel.mp4`.

---

## How the loop works, in four moves

1. **Plan.** Write what you want in the app's **Editing plan** box (it saves `plan.txt`), or skip it: with no `cuts.txt`, the render step makes a first cut for you.
2. **Cut.** Ask Claude to read `plan.txt` and write `cuts.txt`, or edit the cuts yourself in the app. Claude works from `summarize.py`'s short text summary of your clips (names, lengths, scene changes, a Whisper transcript), so no tokens go on watching footage.
3. **Render.** One command, `reel.py`, does everything else (below). Leave it running with `--watch` and it re-renders every time you change something.
4. **Review.** Watch the result in the app and adjust: edit the cuts by hand, change an option, or tell Claude ("drop cut 4"). The app picks up Claude's changes to `cuts.txt` within a couple of seconds, and Claude picks up yours.

## What the app does

- **Storyboard shot list** of every cut: edit In/Out times, drag to reorder, split, duplicate, delete, add a cut from the preview's playhead. Warnings for missing clips, cuts past a clip's end, and a running length against an optional cap (30, 60, 90 s).
- **Titles and lower thirds** tied to the words they sit on. See [Titles](#titles).
- **B-roll and pictures** over chosen words, while the voice carries on. See [B-roll](#b-roll).
- **Shorts:** select words and press **Make a short** for another version of the edit from the same footage, with its own options and render. See [Shorts](#shorts).
- **Several cameras** on one interview: the render lines them up by their sound and shows whoever is talking. See [Cameras](#cameras).
- **Record** your camera, your screen or both into the folder, with a teleprompter. See [Recording](#recording).
- **Background** blurred, or replaced with a colour or a picture, behind the people in your clips. See [Background](#background).
- **Timeline** under the script or storyboard: every cut with its sound, a playhead, zoom, and edges you drag to trim.
- **Safe sync with Claude.** Edits are saved to `cuts.txt` shortly after you make them. If Claude rewrites the file while you have unsaved edits, you choose which version to keep, so nothing is overwritten silently. If a line can't be parsed, the app goes read-only and leaves the file alone.
- **Your file stays yours.** Lines, comments, spacing and line endings you didn't touch are written back exactly as they were.
- **Preview** of the edit as you change it, played straight from your clips without rendering (with captions, in the reel's shape), of the latest `reel.mp4`, or of any source clip.
- **Clean-up** of filler words, repeats, long pauses and retakes: tick what to take out and remove it in one step. See [Clean-up](#clean-up).
- **Summary notes** on the selected cut: what was said and where the picture changes inside it.
- **Options and command.** Fit, remove pauses, music (with ducking, beat sync, your own cut times and where the song starts), captions, face-following, narration voice, your own voiceover, the background, loudness, length cap. Options are saved to `reel.settings.json` and read by `reel.py`, so the command you copy has none in it.
- **Reference box.** Paste a link to an edit you like (or name a saved video) and see its pace, beat, sound and look, then have your cuts follow its rhythm.
- **Editing plan** box that saves `plan.txt` for Claude to read.
- **Recent folders**, remembered between visits.

---

## 1. Set up once

What you need first:

- Node.js 20.19+ or 22.12+ (what Vite requires)
- A **Chromium-based browser** (Chrome, Edge, Brave, Arc). The app uses the File System Access API to read and write your folder; Firefox and Safari don't support it.
- Python 3.9+ (as `python3`) and `ffmpeg` (with `ffprobe`) on your PATH, for the scripts
- The `.venv` made by the commands below (numpy, OpenCV, Pillow, faster-whisper, sherpa-onnx, yt-dlp). Whisper downloads its model the first time captions or transcripts are used, and keeps it. So do the two models that tell speakers apart (see [Speakers](#speakers)) and, if you turn them on, the ones for [Studio Sound](#studio-sound) and [Background](#background).
- macOS for narration (`say`); everything else is portable

```bash
npm install
python3 -m venv .venv && .venv/bin/pip install -r assets/script/requirements.txt
```

The second line installs the helpers for beats, face-following, captions, speakers and reference links.

## 2. Make your first reel, step by step

**Step 1. Start the app.**

```bash
npm run dev
```

Open the address it prints (usually <http://localhost:5173>) in your Chromium browser.

**Step 2. Open your folder.** Click **Open folder** and choose the folder that holds your video clips. Recent folders are remembered. Your clips appear in the **Clips** panel, and any existing `cuts.txt` shows as the **Storyboard**.

**Step 3. Start the render command.** In the **Make the reel** box, click **Copy** next to **Keep rendering while I edit**, paste it into a terminal and press Enter. Leave that terminal open. This one command does all the work from here on (see [what each feature does](#4-what-each-feature-does)).

The first time, with no `cuts.txt` in the folder, it writes one with every clip whole, for you to edit down. Set **First cut** to **Suggested highlights** to have it pick moments instead; with a reference and **Match its pacing** on, it always does. The app shows what the command is doing above the storyboard.

> **How the command finds things.** It finds your folder by name under your home folder and already knows where `reel.py` is, so it works from any directory. If several folders share a name, paste the one you want into the "Folder path" field. `reel.py` runs itself under the repo's `.venv`, so a plain `python3` is enough.

> **Optional helpers.** `python3 assets/script/summarize.py /path/to/clips` writes `summary.txt` and `summary.json` (clip lengths, scene changes and a Whisper transcript) for Claude to read and for the app's cut notes. `python3 assets/script/suggest.py /path/to/clips --target 30` prints suggested cuts without rendering.

**Step 4. (Optional) Write a plan.** In the **Editing plan** box, say what you want in your own words: "open on the dark tunnel for about 10 seconds, then the other scenes, 35 seconds in all, cut to the beat of the song from 0:20". It saves to `plan.txt`. Then tell Claude: *"Read plan.txt and write cuts.txt."* Claude works from a short text summary of your clips (`python3 assets/script/summarize.py /path/to/clips` makes it), so no tokens go on watching footage. You can skip this and edit the cuts yourself instead.

**Step 5. Adjust the cuts.** In the **Storyboard**, each row is one cut. Change its **In** and **Out** times, drag rows to reorder, or open the **⋯** menu to **Split**, **Duplicate** or **Delete**. The preview's **Edit** tab plays your cuts at once (Space plays or pauses; click a word in the script to jump to it). Its **Source clip** tab has **Set In**, **Set Out** and **Add cut** buttons that use the playhead. To trim by ear and eye, drag a cut's edge in the [timeline](#timeline). Your changes are saved to `cuts.txt` a moment after you make them, and Claude's changes appear in the app within a couple of seconds.

**Step 6. Choose your options.** In the **Options** panel set the music, captions, voice and so on ([every field is explained below](#5-every-field-explained)). They save to `reel.settings.json`.

**Step 7. Watch the result.** The render command notices each change and re-renders. The preview's **Render** tab shows the new reel when it is done.

**Step 8. Repeat.** Change a cut, an option or the narration, and the next reel appears by itself. Ask Claude things like "drop cut 4" or "make the opening longer". If you and Claude both edit `cuts.txt` at the same moment, the app asks whether to **Reload** Claude's version or **Keep mine**, so nothing is overwritten silently.

When you're done, stop the command with Ctrl+C. Your finished reel is `reel.mp4` in the folder.

> **Just want one render?** Use **Render once** in the **Make the reel** box instead of the watching command. It renders and stops.

### Tips for the three extras

- **Put a cut exactly where the music changes.** Type the moments into **Cut at song times** (`0:12, 0:21.5`). [Details](#cut-timing)
- **Use your own voice.** Record it, save the file in the folder, and name it in **Voiceover file**. [Details](#voiceovers)
- **Make it like a reel you love.** Paste its link in the **Reference** box. [Step by step below](#3-make-it-feel-like-another-video)

## 3. Make it feel like another video

You can show the tool an edit you like (a YouTube, Instagram or TikTok link, or a video you saved) and have your reel follow its rhythm.

1. Find the **Reference** box in the right-hand column.
2. Paste a link, **or** save the video in your project folder and type its file name (for example `reference.mp4`). Press Enter or click away.
3. Make sure the render command from [Step 3](#2-make-your-first-reel-step-by-step) is running. The box says *"Waiting for the render command to measure it"* until it has.
4. After a moment the box fills in with a breakdown:
   - **Pace**: fast, medium or slow, how many shots, how long they usually are, and whether it speeds up or slows down.
   - **Music**: the tempo, and whether its cuts land on the beat.
   - **Sound** and **Look**: loudness, brightness and how much moves.
   - A **bar chart** of its shot lengths, and **twelve small frames** from it so you can see the mood.
   - A plain sentence about what your next render will do.
5. Your next render reshapes your cuts to match (switch **Match its pacing** off to only look at it).

What happens under the hood: `style.py` measures it on your computer. A link is downloaded at low resolution and **deleted straight after it has been measured**. Only three small files stay (`style.json`, `style.txt`, `style-sheet.jpg`). `style.txt` is five lines, so showing it to Claude costs a few hundred tokens instead of tens of thousands for video frames.

Opening a project someone else made can download the link in its reference setting.

If a link can't be downloaded (Instagram and TikTok sometimes refuse, or ask for a login), the box shows the reason, your reel is still made without the reference, and saving the video in the folder works every time. References over 10 minutes are refused. A breakdown captures rhythm and structure, not mood: that is what the twelve frames are for.

---

## 4. What each feature does

`reel.py` reads everything from the project folder, so there are no flags to remember. In order, it does this:

| Feature | What it does | Turn it on or off |
| --- | --- | --- |
| **Speakers** | Works out who says each word when a clip is first transcribed, so the script is split by speaker and you can name them. See [Speakers](#speakers). | **Speakers** |
| **Reference** | Takes a video apart (pace, beat, sound, look) and shapes your edit like it. | **Reference** box |
| **Suggested cuts** | With no `cuts.txt` and **First cut** on highlights, finds shots by scene changes, drops junk, trims to the talking in quiet clips, and keeps each shot's sharpest moment (at most 6 s). With a reference it aims for the reference's shot lengths and total length. | **First cut** |
| **Skip the junk** | Never suggests very dark, blurry or shaky stretches. | Automatic with suggested cuts |
| **Match pacing** | Reshapes your cut lengths to the reference's rhythm: same total length, same shape (slow start, quick finish...). Your `cuts.txt` is never rewritten; the new timings are used for the render only. | **Match its pacing** |
| **Beat sync** | Finds the song's beat and moves each cut's end to the nearest beat, in whole frames so it never drifts. | **Cut on the beat** |
| **Your own cut times** | Puts cuts at exact moments of the song that you choose. Overrides beat sync. | **Cut at song times** |
| **Auto-reframe** | Crops a landscape clip to vertical around the faces in it, panning smoothly. Clips with no face keep the usual middle crop. | **Keep faces in frame** |
| **Captions** | Drawn from the transcripts, so a word you cut is gone and a word you corrected reads right. White outline, a dark box, or each word highlighted as it is said; at the bottom, middle or top. | **Burn in captions** |
| **Titles** | A name and job at the bottom left (lower third) or a headline near the top, on screen while the words it sits on play. See [Titles](#titles). | **Add title** in the script |
| **B-roll** | A video or picture from your folder over chosen words, full frame or in a corner, while the voice carries on. See [B-roll](#b-roll). | **Add B-roll** in the script |
| **Shorts** | Renders every short in `shorts/` after the main video, when something it is made from has changed. See [Shorts](#shorts). | **Make a short** in the script |
| **Cameras** | Lines up several recordings of one conversation by their sound and switches the picture between them. See [Cameras](#cameras). | **Cameras** panel, and **Change camera** in the script |
| **Background** | Cuts the people out of your footage and blurs what is behind them, or puts a colour or a picture there. See [Background](#background). | **Background** |
| **Subtitle files** | `exports/reel.srt`, `reel.vtt` and `reel.txt` are written with every render, captions on or off. | automatic |
| **Timeline** | `exports/reel.xml`, the same edit for Premiere or DaVinci Resolve to carry on with. See [Timeline for Premiere and DaVinci Resolve](#timeline-for-premiere-and-davinci-resolve). | automatic |
| **Narration** | Speaks one line per cut from `narration.txt` with a computer voice (macOS `say`). | `narration.txt` and **Narration voice** |
| **Recordings** | Uses your own recording for a cut (`@scene2.m4a` in `narration.txt`), or one recording over the whole reel. | **Voiceover file** |
| **Studio Sound** | Takes the noise off the voices in your clips and evens them out. See [Studio Sound](#studio-sound). | **Studio Sound** |
| **The mix** | Blends the clips' sound, the song (fades in and out, optional lowering under speech) and the voice, levelled so each can be heard. The picture lands exactly where planned, so everything stays in time. | The audio options |

### In detail

`reel.py` reads everything from the project folder (`reel.settings.json`, `cuts.txt`, `narration.txt`, `layers.json`), so there are no flags to remember:

- **First cut** when there is no `cuts.txt`: every clip whole (B-roll files are left out), or with `firstCut` set to `highlights` (or a reference to match the pacing of), suggested cuts: scene changes (ffmpeg), minus **junk** (very dark, blurry or shaky stretches), trimmed to the talking in quiet clips, at most 6 s of each shot's sharpest moment. Delete the ones you don't want.
- **Beat sync:** finds the song's beat and moves every cut's end to the nearest beat, in whole frames so it never drifts. Your `cuts.txt` isn't changed; the snapped timings are used for the render only. "Music starts at" picks where in the song to begin (it starts on the first beat after that), so there is no need to trim the song by hand.
- **Your own cut times:** if the song changes somewhere the steady beat can't see (a new section at 0:12), type those moments into "Cut at song times" (`cutTimes` in the settings, e.g. `0:12, 0:21.5`). Each time is where a cut ends, in the song's own clock, so the cut lands exactly there and beat snapping is skipped. Cuts after the last time keep the length written in `cuts.txt`. Blank means automatic.
- **Auto-reframe:** a landscape clip is cropped to vertical around the faces in it (OpenCV), panning smoothly as they move. Clips with no face keep the usual middle crop.
- **Captions:** the words in the transcripts are drawn onto the reel. Whisper invents words from wind and engine noise, so every line is checked first when a clip is transcribed (its own confidence, repeated text, stray characters from other alphabets) and a clip with no real speech gets no captions. Hebrew and Arabic are only drawn in the right order if Pillow can find FriBiDi (`brew install fribidi`).
- **Narration:** one line per cut in `narration.txt`, spoken with macOS `say` (pick any installed voice in "Narration voice"), with the music dipping under the voice.
- **Make it like this one (reference):** paste a YouTube, Instagram or TikTok link, or save a video in the folder and type its name, in the **Reference** box. `style.py` takes it apart on your computer: shot lengths and whether it speeds up, the music's tempo and whether the cuts land on the beat, loudness, brightness, how much moves, and one picture of twelve frames. The download (low resolution) is deleted as soon as it is measured; only `style.json`, `style.txt` and `style-sheet.jpg` stay, and `style.txt` is a few lines, so showing it to Claude costs a few hundred tokens instead of tens of thousands for frames. With **Match its pacing** on, your cuts are reshaped to its rhythm (same total length, same shape: slow start, quick middle...), a missing `cuts.txt` is suggested with its shot lengths and length, whatever **First cut** says, and if the reference clearly ignores the beat your cuts are not snapped to the song's beat either. Your `cuts.txt` is never rewritten. Instagram and TikTok sometimes refuse downloads: the box then shows the reason, and saving the video into the folder works every time.
- **A recording per cut:** in `narration.txt`, write `@scene2.m4a` instead of a sentence and that file is used for the cut, starting 0.3 s in. Spoken lines and recordings can be mixed in one file. A recording longer than its cut gets a warning and carries on into the next cut.
- **Your own voice, or another AI voice:** put a recording in the folder (a voice memo, or a file made by any other text-to-speech tool) and name it in "Voiceover file" (`voiceover`), with "Voiceover starts at" for where it begins in the reel. It replaces `narration.txt`, is levelled, and the music dips under it.
- **The mix:** the clips' sound, the song (fade in and out, optional ducking) and the voice, levelled so each can be heard. Every cut lands on its planned frame, so music and voice stay in time.

Everything runs on your machine. Nothing is uploaded, and the app itself still never renders or calls an LLM.

### Recording

**Record…**, at the top of the right-hand column, records your **camera**, your **screen** or **both** straight into the project folder and adds the clip to the end of the edit (of the short, when one is open). Nothing leaves your computer. The browser asks for the camera and microphone, and each time for which screen, window or tab to share.

- **Files:** `camera 2026-12-22 14.03.mp4` and `screen 2026-12-22 14.03.mp4`, named by your clock; a taken name gets `(2)`, so nothing is written over. MP4 (H.264 and AAC, up to 1080p), or WebM in a browser that can't record MP4. A WebM doesn't say how long it is; the app and the scripts work that out.
- **Stop** ends it, as does the browser's own **Stop sharing**. Until then the file is empty (the browser writes to a temporary `.crswap` file beside it): the app and `reel.py` leave it alone. **If the tab closes or crashes before you stop, the recording is lost.** If it can't be written (a full disk), recording stops and says what could be kept. While recording, you can't open another folder or version.
- **Sound** is your microphone's, in both files. The computer's own sound is not recorded.
- **Camera and screen** make two files. Only the screen is added to the edit; the two are set under [Cameras](#cameras) with the camera in a corner of the screen, which shows in the render. The render lines them up by your voice, so say something: two silent recordings can't be lined up (untick the cameras then). Cameras you had already set are left as they are.
- **A screen in a vertical reel** loses its sides, because the reel fills its frame: set **Fit** to **Blurred sides**, or **Shape** to **16:9**.
- **Teleprompter:** paste your text, choose the speed and the size. It scrolls while you record; **Pause scrolling**, or Space with the text focused, holds it. If your system asks for reduced motion it waits until you press **Start scrolling**. The text is not saved anywhere.
- **Undo** takes the clip out of the edit; the files stay in the folder.

### Shorts

A short is another cut of the same footage: a clip for social media from a long interview, say. Select words in the script, press **Make a short** and give it a name. It plays exactly those words, in the order they play now, and is made 9:16 with captions on. Your other options are copied, cameras, background and Studio Sound included. The main video is not changed.

- **Which one you are in:** the **Version** menu in the header opens the main video or a short, and shows its length and the files its render makes. Script, storyboard, timeline, options, preview and render are that version's own. Everything unsaved is written before it switches; if something can't be, you stay where you are and the app says why. Undo stays within one version.
- **Turned off in a new short**, so that nothing is cut from it that you didn't cut: **Length cap**, **Remove pauses**, **Cut on the beat**, **Cut at song times**, **Match its pacing** and the **Voiceover file**. The music itself stays. Change any of them in the short's options if you want them.
- **Shared with the main video:** the clips, the transcripts, titles, B-roll and camera changes, the editing plan and the reference. A word you correct or a speaker you rename in one version is changed in all of them. A title belongs to the footage, so it shows in every version that has its words: changing or removing it in a short does so everywhere.
- **Left to the main video:** `narration.txt` has one line for each of its cuts, so shorts are not narrated, and the reference shapes only the main video.
- **Rendering:** the same command as before. `reel.py` makes `reel.mp4`, then each short (in name order) that has changed; with `--watch` only what a change touches is made again. A short that can't be rendered is named, and the others still are. Its words are written to `exports/<name>.srt`, `.vtt` and `.txt`, and its timeline to `exports/<name>.xml`.
- **Names:** letters, digits, spaces, `-` and `_`, up to 60. Not `reel`, and two names that differ only in capitals are one name.
- **By hand, or by Claude:** `shorts/<name>.txt` has the same format as `cuts.txt`, naming clips from the project folder (`interview.mp4 1:02 1:31`), and `shorts/<name>.settings.json` the same fields as `reel.settings.json` (defaults when there is none, so set `"captions": true` if you want them).
- **Renaming or deleting** is done in the folder: rename or delete `shorts/<name>.txt`, `.settings.json` and `.mp4` together (and `exports/<name>.*`). The next render clears what it had cached for a deleted one.

### Timeline for Premiere and DaVinci Resolve

Every render also writes `exports/reel.xml` (a short's is `exports/<name>.xml`), a Final Cut Pro 7 XML timeline. Import it in Premiere (**File > Import**) or DaVinci Resolve (**File > Import > Timeline**). It is tested by reading it back against the render; it has not yet been opened in either editor.

**What it carries**

- Every shot as it was rendered (after pause removal, beat cuts and the length cap): which of your files, which part of it, and where it goes. The timeline has the reel's frame rate and size, with no gaps between shots. A file with another frame rate, or a variable one, may show a frame next to the one in the render.
- Each shot's own sound, linked to its picture, in stereo or mono as the file has it.
- With cameras: the camera on screen for each moment. A split or corner picture is on the track above, switched off, for you to size and switch on.
- B-roll on its own tracks, without its sound. Corner B-roll starts switched off too.
- Titles and lower thirds as timeline markers with their words, not as text on the picture.

**What it doesn't**

- Anything done to the picture or sound: crop or blur fit, face following, HDR conversion, background, captions (import `exports/reel.srt` for those), Studio Sound, loudness levelling and fades. Your files arrive as they are, so a landscape clip in a 9:16 timeline needs sizing there.
- Music, voiceover and narration. Add them in the editor.
- B-roll shorter than its place ends where its file does; the reel holds its last frame.

The file holds the full paths of your own files on this computer, names of folders included. The editor needs them to find the footage, so look before you send it to someone, and expect to relink if they have the files somewhere else. Nothing is uploaded or copied.

### Editing with Claude

Claude can edit by what is said, without watching anything. Open this repository in Claude Code, give it your project folder and ask: *"tighten the interview in ~/Videos/ep4"*, *"find three shorts"*, *"write chapters and show notes"*, *"translate the captions to French"*, *"put a name title on Jane"*. The project skill in `.claude/skills/edit-video/` tells it how.

It reads and edits through `script.py`, which you can use too:

```bash
python3 assets/script/script.py FOLDER                              # [12] 1:02.3 Jane: what is said
python3 assets/script/script.py FOLDER --keep 1-5,8,20-24,12        # cuts.txt from those sentences, in that order
python3 assets/script/script.py FOLDER --new-short "Big idea" --keep 8-11
python3 assets/script/script.py FOLDER --short "Big idea"           # the same for a short
```

It needs the transcripts, so render once first. The old cut list is kept as `cuts.txt.bak`, one step back. Chapters, show notes, posts and translated subtitles go to `exports/`; take them again after another edit.

### Speakers

When `reel.py` transcribes a clip, it also works out who is talking and names them `Speaker 1`, `Speaker 2` in the order they first speak. Click a name in the script to change it: Enter renames that speaker in this clip. A clip with only one voice gets no names.

- **What is downloaded:** two models from the [sherpa-onnx releases](https://github.com/k2-fsa/sherpa-onnx/releases) on GitHub, the first time they are needed. No account, nothing is sent about you or your videos, and each file is checked against a fixed checksum before it is kept.
- **How big:** about 36 MB to download (speech segmentation 7 MB, voice recognition 29 MB), 35 MB on disk. The `sherpa-onnx` package itself adds about 40 MB to `.venv`.
- **Where it is kept:** `~/.cache/edit-it-for-me/`. Delete that folder and it is downloaded again when next needed.
- **Turning it off:** set **Speakers** to **Off** (`"speakers": 1`). Or set it to the number of people, if working it out gets the count wrong.
- **It only applies to new transcripts.** An existing one is never rewritten, as it may hold your corrections. To run it again, delete that file in `transcripts/` (your corrections to it go too).
- **Each clip is listened to on its own**, so `Speaker 1` in one clip need not be `Speaker 1` in another. That is why a new name applies to this clip only. **Rename in every clip** renames that name in all of them (check they are the same person first), and **Only this paragraph** changes just that one.
- If it can't be done (no internet the first time, say), the transcript is made without names, the terminal says why, and the render carries on.

### Titles

Select words in the script and press **Add title**. Write the title, a second line if you want one, and pick **Lower third** or **Headline**. A small chip before the first word shows it is there: click it to change or remove it. Adding, changing and removing undo like any edit.

- A title sits on that moment of the clip, not on a time in the reel: move the words and it moves with them, delete them and it goes. Taking a word or a pause out of the middle leaves one title, and footage that plays twice shows it twice.
- One whose words are all cut is listed above the script, not shown. Undo or restore the words and it is back.
- The highlight colour of the captions is its accent. With captions on, the title that wants the same place (a lower third over bottom captions, a headline over top ones) moves next to them, so neither covers the other. Two titles of the same style at once: the later one shows, then the earlier one again.
- A title goes on one stretch of footage. If you select words that were moved together from different places, it covers the first stretch, and the box says which words.

### B-roll

Put the video or picture in your project folder, select words in the script and press **Add B-roll**. Pick the file, **Full frame** or **Corner**, and for a video where in it to start. The chip before the first word changes or removes it, and it undoes like any edit. A chip that is dashed and struck through names a file that is no longer in the folder.

- You see the B-roll and go on hearing your clip: the B-roll's own sound is not used, and adding it changes nothing in the sound.
- It follows its words, as a title does. With a word or a pause taken out of the middle it plays on across the join without jumping. A video shorter than its words holds its last frame.
- **Full frame** covers the picture, cropped or fitted like your clips (the **Fit** option), without following faces.
- **Corner** is 30% of the frame's width (a tall one: 30% of the height), bottom right, 4% of the width in from both edges. If captions or a lower third would be there, it sits just above them. In a wide or square reel that puts it high up, where a long headline can cross it: the headline is drawn over it.
- From the bottom up: your clip, full-frame B-roll, corner pictures, titles, captions. Two in the same place at once: the later one shows, then the earlier one again.
- Videos: `.mp4 .mov .m4v .mkv .avi .webm .mts`. Pictures: `.png .jpg .jpeg .webp`, up to 50 million pixels, shown the way up the camera held them, see-through parts included. An animated picture is still in the render.
- The preview needs a file your browser can play; the render may manage one it can't. See-through pictures shown full frame with a blurred fit have a dark background in the preview.
- A missing or damaged file stops the render and is named.

### Cameras

If two or more cameras (or a camera and a phone) recorded the same conversation, the render can cut between them. Put the files in your project folder, and in the **Cameras** panel (it appears once the folder has two or more clips):

1. Tick the clips that were recorded together. Each needs its own sound.
2. Choose the **Main camera**: the one your edit is cut from. The panel suggests it.
3. Say **who is on** each camera, from the speakers in the main camera's script. This needs its transcript, so run the render command first.
4. Choose a **Layout**.

To overrule the choice for one passage, select its words in the script and press **Change camera**: pick a camera, both at once, or the second one in a corner. It shows as a chip on the words, which you click to edit or remove. Camera changes show after rendering; the preview shows the main camera.

The panel saves to `reel.settings.json`:

```json
"angles": [
  {"file": "host.mp4", "speaker": "Speaker 1"},
  {"file": "guest.mp4", "speaker": "Speaker 2"}
],
"angleLayout": "auto"
```

- **The first camera is the main one.** `cuts.txt` cuts it, its sound is the reel's, and its transcript says who speaks. Edit its words in the script as usual. The others are not transcribed or cleaned, and are left out of the first cut and of suggested cuts.
- **`speaker`** (**Who is on** it) is who that camera shows, by the name in the main camera's script. Rename a speaker there and the cameras follow. Give every camera one, the main one too: a word by nobody's speaker leaves the picture where it is, starting on the main camera. A camera can be `null`.
- **Already have a `cuts.txt`?** Take the other cameras' lines out of it. Any that stay are played as footage of their own.
- **Lining up** is by sound, so each camera needs its own, and they don't have to start or stop together. Small differences between their clocks are corrected, which keeps an hour-long talk in step. Outside a camera's recording the main one is shown. If the sound doesn't match, or one recorder was paused in the middle, the render stops and names the files.
- Up to 4 cameras, each a video in the folder. One, or none, means this is off.

| Layout (`angleLayout`) | What you see |
| --- | --- |
| Automatic (`auto`, the default) | The speaker's camera; both at once while the talk goes quickly back and forth (4 turns within 8 seconds); a 2.5 second look at the listener once someone has talked for 15 seconds. |
| Whoever talks (`speaker`) | The speaker's camera. |
| Both at once (`split`) | The first two cameras, side by side in a wide or square reel, one above the other in a tall one. |
| Second one in a corner (`corner`) | The main camera, with the second one small at the bottom right: square in a tall reel (9:16 and 4:5), in the frame's shape otherwise. It moves up where it would cover captions or a lower third, and makes way for corner B-roll. |

**A change you asked for** follows its words: across words and pauses you remove, when you move them, and wherever they appear again. Where two overlap, the one that starts later wins. It overrules the automatic choice on exactly those words, but not a camera that wasn't recording then (the main one is shown). It can only go on the main camera's footage, and B-roll still covers it. One that names a camera you have since unticked is left out of the render and marked in the script.

Otherwise, changes happen between words, and no picture is shorter than 1.5 seconds except where a camera wasn't recording. Each camera is cropped or fitted like your clips (the **Fit** and **Keep faces in frame** options) for the space it fills. Only the picture changes: the sound, length, captions, titles and B-roll are the same as without cameras, and full-frame B-roll covers them. The preview shows the main camera only; the others appear in the render.

### Studio Sound

Turn on **Studio Sound** for noisy recordings. In the render, a speech model on your computer takes the noise out of your clips' sound, keeps a little (5%) of the original so the room doesn't go dead, cuts the low rumble, gently evens out the voice and brings it back to the loudness it had. You hear it after rendering: the preview plays the original sound, and transcripts, speaker names, pause removal and suggested cuts still use it too. Music, narration and your voiceover file are not touched, and no picture is encoded again.

- **What is downloaded:** one model (DPDFNet 48 kHz) from the [sherpa-onnx releases](https://github.com/k2-fsa/sherpa-onnx/releases) on GitHub, about 11 MB, the first time it is needed. No account, nothing is sent about you or your videos, and it is checked against a fixed checksum. It is kept in `~/.cache/edit-it-for-me/`.
- **How long it takes:** about 6 seconds for each minute of footage on an Apple Silicon laptop, using one processor core and about 300 MB of memory. Each clip is cleaned whole, once; the result is kept in `.reel-cache/` (about 690 MB per hour of footage, beside the same again for the original sound).
- **It is made for speech.** Anything else in a clip's own sound (music, birds, a crowd) is treated as noise and may be removed, so leave it off for those.
- **The two sides are mixed into one**, so a stereo recording comes out the same in both ears, and so does a microphone recorded on one side only. Sides that would cancel each other out (one wired backwards) are not mixed: the louder one is used.
- **It stays as loud as it was,** with **Even out loudness** on or off. The one exception is a recording that is already badly overdriven, which comes out a little quieter.
- If it can't be done (no internet the first time, say), that clip keeps its own sound, the terminal says why, and the render carries on.

### Background

Set **Background** to **Blur it**, **A colour** or a picture from your folder (PNG, JPEG or WebP) to change what is behind the people in your clips. You see it after rendering: the preview shows your footage as it is.

- It changes all your footage, every camera included, whether it fills the frame, half of it or a corner. B-roll and pictures you add are left as they are, and captions and titles stay on top.
- A picture fills the frame and is cropped to its shape, the way up your camera held it. It stays still while **Keep faces in frame** follows a face. With **Blurred sides**, a colour or a picture fills the sides too.
- **What is downloaded:** one model (PP-HumanSeg, Apache-2.0) from the [OpenCV Zoo](https://github.com/opencv/opencv_zoo/tree/main/models/human_segmentation_pphumanseg) on GitHub, about 6 MB, the first time it is needed. No account, nothing is sent about you or your videos, and it is checked against a fixed checksum. It is kept in `~/.cache/edit-it-for-me/`.
- **How long it takes:** about 20 seconds more for each minute of 1080p footage on an Apple Silicon laptop, and about 200 MB more memory, the first time. What the model found is kept in `.reel-cache/` (about 750 MB per hour of footage), so changing the colour, the picture, captions or titles doesn't run it again, and a trimmed or extended cut only runs it on footage it hasn't seen.
- **Edges can be rough,** around hair especially, with slivers of the old background beside them, and plain areas of clothing can let the background show through in places. The model is made for a person facing a camera from the waist or chest up. It can miss hands, things you hold, chairs and people far away, or take something else for part of a person. Fast movement can leave a faint trail.
- If it finds nobody anywhere in a shot, that shot keeps its own background, and the terminal and the app say which.

### Clean-up

Once your clips are transcribed, the **Clean-up** panel lists what can be taken out, each with a tick box, where it is in the edit, and **▶** to hear it with about a second either side. **Remove ticked** takes them out in one step, which ⌘/Ctrl+Z undoes. Like any edit, it only trims and splits the cuts in `cuts.txt`.

- **Filler words:** um, umm, uh, uhh, er, erm, ah, hmm, mm, mhm. Also like, you know, I mean, sort of, kind of, so, right, actually, basically, but only when set off by commas on both sides. These often mean something, so they start unticked.
- **Repeats:** one to four words said twice in a row, by the same speaker, within 0.6 s. The first one is removed.
- **Long pauses:** silences over 0.7 s between two words of a cut are shortened to 0.25 s.
- **Retakes:** a sentence said again soon after, by the same speaker in the same clip. It is compared with the next four sentences; it counts if the two share at least 0.7 of their words in the same order, or if it breaks off after opening with the same four or more words. The last take is kept and each earlier one is offered on its own, unticked, with both takes shown and a **▶** for each that plays just that take. A sentence ends at `.` `?` `!` or a silence over 0.7 s in the recording, and can run over several cuts, so removing pauses or fillers first doesn't change which retakes are found. Sentences under three words or over 200 are not compared.

The filler lists are English. Whisper may leave out an "um" it heard; one that isn't in the script can't be found. The list follows your edits and corrections, and nothing about it is saved. Unticking a word unticks every copy of it in the edit, while a tick is for one copy only; reading a `cuts.txt` changed outside the app drops the ticks you added.

### Cut timing

There are three ways to decide where cuts land, from least to most control:

1. **As written.** Turn off **Cut on the beat** and leave **Cut at song times** blank. Cuts keep the lengths in `cuts.txt`.
2. **Automatic beat sync** (the default with music). Every cut ends on the nearest beat. **Music starts at** picks where in the song to begin, and the song starts on the first beat after that, so there is no need to trim the song by hand.
3. **Your own times.** If the song changes somewhere the steady beat can't see (a new section at 0:12), type those moments into **Cut at song times**, like `0:12, 0:21.5`. Each time is where one cut ends and the next begins, **in the song's own clock** (the file named in **Music**). The first cut starts at **Music starts at**. Cuts after your last time keep their length from `cuts.txt`.

If your times can't work, the render stops before it starts and says why: times out of order, two closer than 0.3 s, more times than cuts, or a cut longer than its clip has footage for.

### Voiceovers

There are three ways to add a voice. They can't all be used at once the same way, so here is how they combine:

| I want... | Do this | Notes |
| --- | --- | --- |
| A computer voice describing each scene | Write one line per cut in `narration.txt`. Pick a voice in **Narration voice** (any macOS voice, e.g. `Samantha`). | A line with just `-` keeps that cut silent. Lines that are too long for their cut are spoken faster. |
| My own voice for **one scene** | In `narration.txt`, write `@scene2.m4a` instead of a sentence. | The file starts 0.3 s into its cut. You can mix sentences, recordings and `-` in one file. A recording longer than its cut warns you and carries on into the next one. |
| My own voice (or another AI voice) over the **whole reel** | Save the audio in the folder and name it in **Voiceover file**. Use **Voiceover starts at** for where it begins. | Replaces `narration.txt`. The app and scripts make no network calls to voice services, so for another AI voice, make the audio in that tool and save the file here. |

Whatever the voice, it is levelled to sit above the music, and the music dips under it.

---

## 5. Every field, explained

### Make the reel

| Field | What it does |
| --- | --- |
| **Keep rendering while I edit** | Copy this command and run it once in a terminal. It renders now and again every time you change the cuts, the options, `narration.txt`, the titles, the B-roll, a recording, the reference, a transcript, a short or the clips. |
| **Render once** | Copy this command to render a single time and stop. |
| **Folder path (optional)** | The command finds your folder by name under your home folder. If you have several folders with the same name, paste the full path of the one you want here (`/Users/you/...`). A path with spaces is quoted for you. |
| **Script path** | Where `reel.py` lives. It is filled in for you; change it only if you moved the repo. |

### Editing plan

| Field | What it does |
| --- | --- |
| **Editing plan** | Free text saved to `plan.txt` shortly after you stop typing ("Saved to plan.txt. Tell Claude to read it."). Claude reads it when you ask. |

### Storyboard (each cut)

| Field | What it does |
| --- | --- |
| **In** / **Out** | Where the cut starts and ends in its clip. Seconds, `mm:ss` or `hh:mm:ss`; `end` means the end of the clip. |
| **⋯ menu** | **Split** a cut at the playhead, **Duplicate** it, or **Delete** it. Drag a row to reorder. |
| **Length cap** (Options) | The running total is shown against this cap (30, 60 or 90 s), with warnings for missing clips and cuts past a clip's end. |

### Timeline

The strip at the foot of the window shows the edit from start to end: one block for each cut, with its sound, and a line where playback is. Click in it to jump there. The waveform comes from the clip's transcript, so it appears once the render command has transcribed the clip.

| Control | What it does |
| --- | --- |
| **Zoom** | From the whole edit on screen (left) to 200 pixels a second (right). |
| **A cut's edge** | Drag it to trim; a press that moves 3 px or less only selects it. The new time shows above the strip, and nothing changes until you let go; press Escape to cancel. One undo takes the whole drag back. An edge stops at its clip's start or end, and a cut can't become shorter than 0.06 s. |
| **Keyboard** | Tab reaches one edge. **←** or **↓** moves it one frame earlier, **→** or **↑** one frame later (at the **Frame rate** option; holding the key is one undo step), **Page Up** and **Page Down** go to the other edges, **Home** and **End** to the first and last. Space still plays and pauses. |

An edge is dimmed and can't be moved while its clip is missing, while the clip's length is not yet known, or while the app is asking whether to reload or keep your version. On a block too narrow to take hold of, zoom in.

### Reference

| Field | What it does | Setting |
| --- | --- | --- |
| **Link or file name** | A YouTube, Instagram or TikTok link, or the name of a video saved in the folder. Empty means no reference. | `reference` |
| **Match its pacing** | On: your cuts are reshaped to the reference's rhythm. Off: it is only measured and shown. Appears once there is a reference. | `matchPacing` (default on) |
| **Remove reference** | Clears the reference. | |

### Options

| Field | What it does | Setting (default) |
| --- | --- | --- |
| **First cut** | What `reel.py` writes when there is no `cuts.txt`: **Every clip, whole** or **Suggested highlights**. | `firstCut` (everything) |
| **Shape** | 9:16, 16:9, 1:1 or 4:5. | `aspect` (9:16) |
| **Size** | The short side: 720p, 1080p or 4K (2160). | `resolution` (1080) |
| **Frame rate** | 24, 25, 30 or 60 frames a second. | `fps` (30) |
| **Language** | The language spoken in the clips, as a short code (`en`, `fr`, ...). Empty means automatic. Used to transcribe them. | `language` (automatic) |
| **Speakers** | How many people speak: **Work it out**, **Off**, or a number. Used when a clip is first transcribed, and for each clip on its own. | `speakers` (work it out) |
| **Fit** | How a clip that isn't the reel's shape fills the frame: **Crop to fill** or **Blurred sides**. | `fit` (crop) |
| **Remove pauses** | Cuts out silent stretches. | `removeSilence` (off) |
| **Silence threshold (dB)** | How quiet counts as silence. Appears with **Remove pauses**. | `silenceDb` (-35) |
| **Shortest pause (s)** | Pauses shorter than this are kept. Appears with **Remove pauses**. | `minSilence` (0.7) |
| **Music** | The song's file name, in the folder. Empty means no music. | `music` (none) |
| **Music volume** | How loud the song is against the rest (0 to 1). | `musicVolume` (0.5) |
| **Lower music under speech** | Dips the song under the clips' own talking. | `duck` (on) |
| **Cut on the beat** | Snaps each cut's end to the song's beat. Ignored when **Cut at song times** is filled in. | `beatSync` (on) |
| **Cut at song times** | Where each cut ends, in the song's own clock: `0:12, 0:21.5`. Blank means automatic. It shows what is wrong (out of order, not a time) instead of saving a bad value. | `cutTimes` (none) |
| **Music starts at (s)** | Where in the song the reel begins. | `musicStart` (0) |
| **Burn in captions** | Subtitles from what is said. | `captions` (off) |
| **Caption style** | Outline, box, or highlight each word. | `captionStyle` (`outline`) |
| **Caption position** | Bottom, middle or top. | `captionPosition` (`bottom`) |
| **Highlight colour** | The colour of the word being said, in the highlight style. | `captionColor` (`#FFD400`) |
| **Keep faces in frame** | Follow faces when a landscape clip is cropped to vertical. | `reframe` (on) |
| **Narration voice** | The macOS voice for `narration.txt`. Empty means the system voice. | `voice` (system) |
| **Voiceover file** | A recording in the folder laid over the reel. Replaces `narration.txt`. | `voiceover` (none) |
| **Voiceover starts at (s)** | Where in the reel the recording begins. Appears once a file is named. | `voiceoverStart` (0) |
| **Background** | **Keep it**, **Blur it**, **A colour** or a picture from your folder, behind the people in your clips. Seen after rendering. See [Background](#background). | `background` (keep it) |
| **Background colour** | The colour, when the background is one. | `background` (`#RRGGBB`) |
| **Studio Sound** | Cleans up the voices in your clips. Heard after rendering. See [Studio Sound](#studio-sound). | `studioSound` (off) |
| **Even out loudness** | Levels the volume between clips. | `normalize` (on) |
| **Length cap** | Stop at 30, 60 or 90 seconds. | `maxLength` (no cap) |

`angles` (none) and `angleLayout` (`auto`) are set in the **Cameras** panel, see [Cameras](#cameras).

Text and number boxes save when you click away (the Reference box also saves on Enter). Number boxes that can't be read go back to the saved value.

### Other panels

| Panel | What it does |
| --- | --- |
| **Clips** | Every video in the folder. Click one to preview the source clip. |
| **Preview** | **Edit** plays your cuts without rendering, with B-roll, titles and captions where the render puts them. It is a quick likeness: faces are not followed, a blurred fit shows black bars, and the background, music, narration, pause removal and the length cap are only in the render. **Render** plays the latest `reel.mp4`. **Source clip** has **Set In**, **Set Out** and **Add cut** to build cuts from the playhead. |
| **Record** | Records your camera, screen or both into the folder, with a teleprompter. See [Recording](#recording). |
| **Clean-up** | Filler words, repeats, long pauses and retakes to remove. See [Clean-up](#clean-up). |
| **Cameras** | Which clips recorded one conversation, the main one, who is on each and the layout. See [Cameras](#cameras). |
| **Summary notes** | For the selected cut: what was said, and where the picture changes inside it (needs `summary.json`). |

---

## 6. The files in your folder

The app and `reel.py` work with these files:

| File | Written by | Purpose |
| --- | --- | --- |
| `cuts.txt` | Claude, you in the app, or `reel.py` when there is none | Which parts of which clips, in order |
| `camera <date> <time>.mp4`, `screen <date> <time>.mp4` | the app, when you record | New clips. See [Recording](#recording). |
| `plan.txt` | you, in the app | Your editing plan, for Claude to read |
| `reel.settings.json` | the app | Your options |
| `layers.json` | the app, or Claude | Titles, lower thirds, B-roll and camera changes, each on a moment of a clip. See [the format](#layersjson-format). The app never writes over a change made elsewhere without asking, and keeps fields it does not know. |
| `narration.txt` | Claude, or you | Optional voiceover: one line per cut (`-` keeps a cut silent, `@file.m4a` uses a recording) |
| your voiceover or per-cut recordings | you | Audio files named by the settings or by `@` lines in `narration.txt` |
| `style.json`, `style.txt`, `style-sheet.jpg` | `reel.py` (`style.py`) | The breakdown of your reference video |
| `summary.txt`, `summary.json` | `summarize.py` | What's in each clip |
| `reel.mp4` | `reel.py` | The latest render |
| `shorts/<name>.txt`, `<name>.settings.json` | the app, or Claude | A short's cuts and options. See [Shorts](#shorts). |
| `shorts/<name>.mp4` | `reel.py` | A short's latest render |
| `exports/reel.srt`, `reel.vtt`, `reel.txt` | `reel.py` | Subtitles and the transcript of the reel as it now plays; a short's are `<name>.srt` and so on |
| `exports/reel.xml` | `reel.py` | The edit as a timeline for Premiere or DaVinci Resolve; a short's is `<name>.xml`. See [Timeline](#timeline-for-premiere-and-davinci-resolve). |
| `exports/chapters.txt`, `show-notes.md`, `posts.md`, `reel.<language>.srt` | Claude | YouTube chapters, show notes, social posts and translated subtitles. See [Editing with Claude](#editing-with-claude). No short can be called `chapters`. |
| `cuts.txt.bak`, `shorts/<name>.txt.bak` | `script.py` | The cut list as it was before the last `--keep` |
| `transcripts/<clip>.json` | `reel.py`, once per clip | Each word, when it is said and who says it, for the script and the waveform. A clip in `sub/` has its file in `transcripts/sub/`. Your corrections are kept; it is only made again if the clip's size changes, or if it has no words and you then set another language. |
| `status.json` | `reel.py` | What the render is doing now, or why it failed; shown in the app |
| `.reel-cache/` | `reel.py` | Encoded shots, decoded and cleaned sound, face positions, where the people are (for **Background**) and how the cameras line up, so a re-render only does what changed. Each short's shots are in a folder of its own in it. Safe to delete. |
| `.analysis-cache.json`, `.summary-cache.json` | the scripts | Hidden caches so a second run is fast |

### `cuts.txt` format

One segment per line, in the order you want them. Files named here, in the settings or in `narration.txt` must be inside the project folder. Times are seconds, `mm:ss` or `hh:mm:ss`; `end` means the end of the clip. Filenames may contain spaces. Lines starting with `#` are comments, and the app shows the ones above a cut as that cut's note. Lines, comments, spacing and line endings you didn't touch are written back exactly as they were.

```text
# the river's on fire
IMG_0012.MOV      0:03  0:11
beach day 2.mov   12.5  end
```

### `layers.json` format

```json
{"version": 1, "layers": [
  {"id": "1", "file": "interview.mp4", "start": 12.4, "end": 16.0,
   "kind": "title", "text": "Maria Lopez", "subtitle": "Tide researcher", "style": "lower-third"},
  {"id": "2", "file": "interview.mp4", "start": 20.0, "end": 26.5,
   "kind": "media", "media": "b-roll/harbour.mp4", "from": 3.0, "placement": "full"},
  {"id": "3", "file": "interview.mp4", "start": 30.0, "end": 34.0, "kind": "angle", "show": "guest.mp4"}
]}
```

`file`, `start` and `end` are a clip in the folder and seconds into it. `style` is `lower-third` or `headline`, `subtitle` may be `null`, and titles hold at most 100 characters a line. For B-roll, `media` is a video or picture in the folder, `from` is seconds into it (0 for a picture) and `placement` is `full` or `corner`. For a camera change (`angle`), `file` is the main camera and `show` is a camera's file, `split` or `corner`. A file that isn't valid stops the render with the reason, and the app leaves it alone until it is fixed.

### `narration.txt` format

One line per cut, in the same order as `cuts.txt`. Lines starting with `#` are comments.

```text
We slip into the dark tunnel, paddling toward the light.
@my-take-on-the-tourists.m4a
-
And there it flies.
```

## 7. Troubleshooting

| What you see | What to do |
| --- | --- |
| The app can't open folders | Use a Chromium-based browser (Chrome, Edge, Brave, Arc). |
| The command says a folder wasn't found | Paste the full path into **Folder path (optional)**. |
| `Missing numpy` (or another module) | Run the one-time setup again: `python3 -m venv .venv && .venv/bin/pip install -r assets/script/requirements.txt`. |
| The reel has no music, or it is too quiet | Check **Music** names a file in the folder, and raise **Music volume**. Turn off **Lower music under speech** if the clips' own sound keeps dipping it. |
| Cuts don't land where I want them | Type the exact moments into **Cut at song times**. |
| `cutTimes ...: Cut 1 would run 12.00 s but its clip only has 9.49 s left` | That cut needs more footage than its clip has after its start. Start it earlier in `cuts.txt`, or move your time. |
| The Reference box keeps saying "Waiting..." | The render command isn't running. Start **Keep rendering while I edit** (or **Render once**). |
| The Reference box shows an error for a link | The site refused the download. Save the video into the folder and type its file name instead. |
| The narration is rushed | The line is too long for its cut. Shorten it, or make the cut longer. |
| The script has no speaker names | Only one voice was heard, **Speakers** is **Off**, or the terminal says why it failed. To try again, delete the clip's file in `transcripts/`. |
| The **Background** didn't change, or cut off part of you | The preview never shows it: look at the **Render** tab. If the app says no person was found, the model couldn't pick you out: better light and a plainer background help. |
| **Studio Sound** made no difference | The preview always plays the original: listen on the **Render** tab. If the terminal says it was not used for a clip, it says why. |
| Recording says access was not allowed | Allow the camera and microphone for the page (the icon in the address bar); on a Mac also under System Settings > Privacy & Security, where screen recording has its own switch. |
| An empty `camera ...` or `screen ...` file is in the folder | A recording that was never stopped (the tab closed or crashed). It can be deleted. |
| `couldn't line up ... were they recorded together?` | The cameras' sound doesn't match: check `angles` names recordings of the same conversation, and that neither recorder was paused part way. |
| The picture never changes camera | Say **who is on** each camera in the **Cameras** panel: it flags a name the main camera's script no longer has. The terminal says when no word matches. |
| A title doesn't show | Its words are cut from the edit (it is listed above the script), or `layers.json` isn't valid and the app or the render says why. |
| Captions are missing | The clip had no believable speech, so none were added on purpose. |
| The app says it is read-only | A line in `cuts.txt` can't be parsed. Fix it (the banner names the line), and the app picks it up. |

---

## Development

```bash
npm run dev      # start the app
npm test         # Vitest, once
npm run build    # typecheck and production build
npm run lint     # oxlint
npm run e2e      # the built app in your installed Google Chrome (needs ffmpeg; downloads nothing)

# script tests (needs the one-time .venv setup above; includes a real Whisper run when the model is cached)
.venv/bin/python -m pytest assets/script/tests -v
```

Stack: React, Vite and TypeScript (`strict`). State is a `useReducer` plus context; the only code that touches the file system is `ProjectStore` (`src/store/`). The File System Access implementation is the first one, and the interface is the seam where a server-backed store could go later.

```text
src/core        cuts.txt parser/serializer, cut operations, time helpers, command builder
src/store       ProjectStore interface, in-memory and File System Access stores, recent folders
src/state       reducer and provider: sync, debounced saves, conflicts
src/components  the Storyboard UI
assets/script   reel.py (the one command), render.py and soundtrack.py (frame-exact picture and sound),
                reel_maker.py (the standalone tool, unmodified), suggest.py, junk.py, beats.py, reframe.py, transcribe.py, speakers.py, studiosound.py, background.py, models.py, captions.py, layers.py, angles.py, exports.py, timeline_xml.py, audiomix.py, narrate.py, style.py, summarize.py, settings.py
docs/superpowers/  design spec and implementation plan
```

`reel_maker.py` defines the `cuts.txt` contract and is deliberately left unmodified. `assets/script/settings.py` and `ReelSettings` in `src/core/types.ts` keep the same keys and defaults (a pytest checks it). See [`CLAUDE.md`](CLAUDE.md) for the project's working conventions.

## License

[MIT](LICENSE)
