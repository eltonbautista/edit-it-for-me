# Edit It For Me

Edit a talking-head or interview video by editing its words: delete a sentence in the script and it is gone from the video. One option gives it [the creator look](#the-creator-look): short captions, and graphics and pictures that come up as you say them. It also makes short reels cut to music.

Everything is free and runs on your computer. Your videos are never uploaded. A small web app shows and changes the edit, and one command in a terminal makes the video (`ffmpeg` does the work). You can ask Claude to edit too: it reads text about your clips, never the footage.

**Contents:** [How it works](#how-it-works) · [Set up once](#1-set-up-once) · [Edit a talking video](#2-edit-a-talking-video) · [Reels, music and a reference](#3-reels-music-and-a-reference) · [Every option](#4-every-option) · [Files](#5-the-files-in-your-folder) · [Known limits](#6-known-limits) · [Troubleshooting](#7-troubleshooting) · [Development](#development)

## How it works

```text
 you ── words, cuts, options ──▶  the app  ──saves──▶  files in your folder
                                                            │
 Claude ── reads the words ── changes the cuts ────────────┤
                                                            ▼
                                     reel.py (a command in your terminal)
                                     reads the files, writes reel.mp4
                                                            │
                            the app shows the new video ◀───┘
```

The app cannot run programs, make network calls or call an AI. That is on purpose, so it stays safe and simple. So you run **one command** and leave it running: whenever you change something, it makes the video again.

- **Your cuts are a text file,** `cuts.txt`: which parts of which clips play, in order. The script you edit is worked out from it and from the words in each clip.
- **Edits are saved a moment after you make them.** If Claude changes `cuts.txt` while you have unsaved edits, the app asks whether to **Reload** that version or **Keep mine**, so nothing is overwritten silently. A line it cannot read makes the app read-only, and the file is left alone.
- **Nothing is left unsaved without saying so.** Closing the tab asks first while something is not written yet. Opening another folder writes everything first; if something can't be written, it asks once whether to open the other folder anyway and lose it.
- **Your file stays yours:** lines, comments, spacing and line endings you didn't touch are written back exactly as they were.

## 1. Set up once

You need:

- **Node.js** 20.19+ or 22.12+
- **Chrome, Edge, Brave or Arc.** Firefox and Safari can't open your folder.
- **Python** 3.9 to 3.12 (as `python3`; the pinned packages don't install on 3.13 or later, so if yours is newer, make `.venv` with `python3.12`) and **ffmpeg** (with `ffprobe`)
- macOS, only for the computer narration voice (`say`) and for the cleaner cut-out of people that it brings with it; the rest works elsewhere

In a terminal, in this folder (the second line makes `.venv`, with the helpers for beats, faces, captions, speakers, pictures and reference links):

```bash
npm install
python3 -m venv .venv && .venv/bin/pip install -r assets/script/requirements.txt
```

**What is downloaded later.** A speech model (Whisper) the first time a clip is transcribed: about 480 MB, from Hugging Face, so think twice on a metered connection. Once it is on your computer, transcribing asks nothing of the internet. A few small models, only for the features that need them: telling [speakers](#speakers) apart (about 36 MB to download, 35 MB on disk; the `sherpa-onnx` package in `.venv` is about 40 MB more), [Studio Sound](#studio-sound) (11 MB) and, where macOS can't do it, cutting people out for [Background](#background) and [the creator look](#the-creator-look) (6 MB). No account is needed, nothing is sent about you or your videos, and each of these small models is checked against a fixed checksum. The small ones are kept in `~/.cache/edit-it-for-me/` (Whisper is in `~/.cache/huggingface/`); delete them and they are downloaded again when next needed. A download that fails is not tried again until you run the command again. The only other downloads are ones you ask for: a [reference video](#a-reference-video-to-copy), from a link you give, and [pictures](#pictures-of-pages-and-things), by a command.

## 2. Edit a talking video

1. **Start the app** and open the address it prints (<http://localhost:47373>; the port is the app's own, and `npm run dev` stops and says so if something else has it):

   ```bash
   npm run dev
   ```

2. **Open folder:** choose the folder that holds your clips, or an empty one to [record](#recording) into. Recent folders are remembered; **×** beside one takes it off the list and deletes nothing in it. A folder from someone else? Read [Sharing a folder](#sharing-a-folder) first.
3. **Start the render command.** In the **Export** group on the right, click **Copy** next to **Keep rendering while I edit**, paste it into a terminal and press Enter. Leave that terminal open; Ctrl+C stops it. **Render once** does it a single time.

   The first time, it writes `cuts.txt` with every clip whole, writes down the words, works out who speaks and makes `reel.mp4`. The app shows what it is doing.
4. **Edit the words** in the [Script](#the-script), then [clean up](#clean-up).
5. **Dress it:** [the creator look](#the-creator-look) in one press, or [titles](#titles), [B-roll](#b-roll) and [captions](#captions-and-subtitles) one by one; shape and size under **Look** and **Export**.
6. **Watch.** The preview's **Edit** tab plays your changes at once. **Render** shows the finished `reel.mp4`, made again after each change.

The right-hand column has the preview, your clips and **Record…** on top, then groups that fold open: **Clean-up**, **Look**, **Cameras**, **Sound** and **Export**, and the **Editing plan**. A folded group that has a problem inside says **needs a look**.

> **How the command finds your folder.** It looks for a folder of that name under your home folder, and knows where `reel.py` is, so it works from anywhere. If several folders share a name, it lists them and renders nothing: paste the one you want into **Folder path (optional)**. It looks through your whole home folder, so macOS may ask whether your terminal may see some folders. A folder whose name holds characters that can't be typed (a line break, say) gets no command: rename it.

### The creator look

For a video of you talking to the camera, in the style of creators who put something on screen for nearly everything they say. Put your clip in a folder and run one command:

```bash
python3 assets/script/reel.py 'FOLDER' --look above
```

or, in the app, press **Graphics above your head** under **Look**. Either way it is kept in the options, so the command that keeps rendering does it from then on. You get:

- **Captions of a few words** at a time, large and narrow. `exports/` keeps whole lines, for players.
- **An opening title:** the first thing you say, in a white box at the top for 4 seconds, or under your chin when it would be over your face. Type other words in **Its words**, or untick it.
- **Graphics on the word they belong to:** numbers and prices, lists that grow as you name things, this against that, steps, quotes, what you searched for or asked an AI, an emoji for a thing that has one, and a few words that matter.
- **Your own pictures.** A picture called `figma.png` or `night market.jpg`, in the folder or in a folder in it called `pictures`, comes up when you say "Figma" or "night market" (once in half a minute at most).
- **Small zooms** (every other sentence is 12% closer), and pauses over 0.4 seconds taken out.

**Graphics behind you** (`--look behind`) cuts you out of the footage and fills the frame behind you with the graphic, while you stand to one side. In a wide video, graphics go beside your head rather than above it.

**To change them.** Each graphic is a chip in the [script](#the-script): click it to change its words, its kind, its picture or its place, or to take it out. **Add graphic** puts one on the words you select. One you changed or took out stays that way. The rest are worked out again when the words, your pictures or the look change.

**What picks them** is a set of rules that go by the words alone, so some will be dull, and now and then one is beside the point. Take it out, or ask Claude to [choose better ones](#editing-with-claude). The rules know English: in another language only numbers and your own pictures come up. A word that was misheard is misheard on the graphic too, until you correct it in the script.

### Pictures of pages and things

Two commands fetch a picture into `pictures/`, where it comes up when its name is said. Nothing runs them by itself.

```bash
python3 assets/script/pictures.py 'FOLDER' --page https://www.figma.com       # what a page looks like (figma.png)
python3 assets/script/pictures.py 'FOLDER' --find "espresso machine"          # a photo that is free to use (espresso-machine.jpg)
python3 assets/script/pictures.py 'FOLDER' --find "figma logo"                # a logo, on a card that shows it (figma-logo.png)
```

- `--as "NAME"` names it after how you say it. `--tall` takes a page in the shape of a phone, to go behind you in a vertical video. `--pick 3` takes the third of those it found.
- **Look at it before you use it.** A page may have opened with a cookie notice over it, and a photo may be of something else.
- **`--page`** opens the link in your installed Chrome with no window and an empty profile, so not as you: a page that needs you to log in won't show. Whoever serves it sees your IP address, as with any visit.
- **`--find`** sends those words, and nothing else, to Wikipedia and its picture library (`en.wikipedia.org`, `commons.wikimedia.org`). It takes the picture that the article of that name opens with, then others in it, then what a search finds, so use the general name of a thing, in English. That search is often too busy; try again in a few minutes. It only takes pictures that ask for nothing or for their maker to be named, and prints the line to put in your post. `pictures/credits.txt` keeps them all. Free to use is about the picture: a logo is still its owner's trademark.
- A picture of your own is never written over.

### The script

Once your clips are transcribed, the **Script** tab shows the edit as text, split by speaker.

| To | Do this |
| --- | --- |
| Jump to a word | Click it |
| Select | Drag, or Shift+click |
| Cut words out | Select them and press Delete |
| Move or copy words | ⌘/Ctrl with X or C, click where they should go, ⌘/Ctrl+V |
| Bring back cut words | Click the small dashed **…** button where they were |
| Correct a misheard word | Double-click it, or press Enter on it. Captions use your correction; the video does not change |
| Find a word | **Search the script**, then ↑ and ↓ |
| Undo, redo | ⌘/Ctrl+Z, with Shift to redo |

### Clean-up

The **Clean-up** group lists what could be taken out, each with a tick box, where it is, and **▶** to hear it with a second either side. **Remove ticked** takes them out in one step, which undo brings back.

- **Filler words:** um, umm, uh, uhh, er, erm, ah, hmm, mm, mhm. Also like, you know, I mean, sort of, kind of, so, right, actually, basically, but, only when set off by commas on both sides. These often mean something, so they start unticked.
- **Repeats:** one to four words said twice in a row by one speaker, within 0.6 s. The first is removed.
- **Long pauses:** silences over 0.7 s between two words are shortened to 0.25 s.
- **Retakes:** a sentence said again by the same speaker, in the same clip, within the next four sentences: the two share at least 0.7 of their words in the same order, or the first breaks off after opening with the same four or more words. The last take is kept; each earlier one is offered on its own, unticked, with a **▶** for both.

Unticking a word unticks every copy of it in the edit; a tick is for one copy. **Remove pauses** (also in this group) is different: it cuts silences while rendering, and leaves your cuts as they are.

### Speakers

When a clip is first transcribed, its speakers are named `Speaker 1`, `Speaker 2` in the order they first speak. A clip with one voice gets no names. Click a name to change it. If it can't be done (no internet the first time, say), the transcript has no names, the terminal says why and the render carries on.

- Each clip is listened to on its own, so `Speaker 1` in one need not be `Speaker 1` in another. Enter therefore renames in **this clip** only. **Rename in every clip** renames all of them (check they are the same person), and **Only this paragraph** changes just that one.
- **Speakers** (under **Sound**) says how many people there are: **Work it out**, **Off**, or a number, if the count comes out wrong. It applies to new transcripts only, as an old one may hold your corrections. To run it again, delete the clip's file in `transcripts/` (your corrections go with it).

### Titles

Select words and press **Add title**. Write a title, a second line if you want one, and pick **Lower third** (bottom left), **Headline** (near the top) or **White box at the top**. A small chip before the first word shows it is there: click it to change or remove it.

- A title sits on that moment of the clip, not on a time in the video: move the words and it moves with them, delete them and it goes. Footage that plays twice shows it twice. One whose words are all cut is listed above the script, and comes back with them.
- The captions' highlight colour is its accent. A title that wants the same place as the captions moves next to them. Two of the same style at once: the later one shows, then the earlier again.
- If you select words that were moved together from different places, the title covers the first stretch, and the box says which words.

### B-roll

Put a video or picture in the folder, select words and press **Add B-roll**. Pick the file, **Full frame**, **Popup** (over the footage, by your head), **Behind whoever talks** or **Corner**, and for a video where in it to start. Its chip works like a title's; a dashed, struck-through chip names a file that is no longer there.

- You see the B-roll and go on hearing your clip: the B-roll's own sound is not used. It follows its words, and a video shorter than them holds its last frame.
- **Full frame** covers the picture, cropped or fitted like your clips (**Fit**), without following faces.
- **Corner** is 30% of the frame's width (a tall file: 30% of the height), bottom right, above any captions or lower third. In a wide or square video that puts it high, where a long headline can cross it (the headline is drawn on top).
- From the bottom up: your clip (or, cut out, on top of what is behind you), full-frame B-roll, popups, corner pictures, titles, captions.
- Videos: `.mp4 .mov .m4v .mkv .avi .webm .mts`. Pictures: `.png .jpg .jpeg .webp`, up to 50 million pixels. A missing or damaged file stops the render and is named.

### Captions and subtitles

**Burn in captions** (under **Look**) draws the words onto the video, a line or two or a few words at a time: white outline, dark box, or each word highlighted as it is said, at the bottom, middle or top. They come from the transcripts, so a word you cut is gone and a corrected word reads right. Each line is checked when a clip is transcribed, because Whisper invents words from wind and engine noise: a clip with no real speech gets none.

With captions on or off, every render also writes `exports/reel.srt`, `reel.vtt` and `reel.txt`.

### Shorts

A short is another cut of the same footage, such as a clip for social media from a long interview. Select words, press **Make a short** and give it a name. It plays exactly those words, in the order they play now, as 9:16 with captions on. The main video is not changed.

- The **Version** menu at the top opens the main video or a short, with its own script, options, preview and render. Everything unsaved is written first; if something can't be, you stay where you are and are told why. Undo stays within one version.
- Your other options are copied, but **Length cap**, **Remove pauses**, **Cut on the beat**, **Cut at song times**, **Match its pacing** and **Voiceover file** are turned off, so nothing is cut that you didn't cut. The music stays.
- Shared by every version: the clips, transcripts, titles, B-roll, camera changes, editing plan and reference. A word you correct, a speaker you rename or a title you change or remove is changed in all of them.
- Shorts are not narrated (`narration.txt` has a line for each cut of the main video), and the reference shapes only the main video.
- The same command renders them: `reel.py` makes `reel.mp4`, then each short that has changed. One that can't be rendered is named, and the others still are. A video of that name that no render made is renamed to `<name>_before.mp4`, not written over. A short's subtitles and timeline are `exports/<name>.srt`, `.vtt`, `.txt` and `.xml`.
- **Names:** letters, digits, spaces, `-` and `_`, up to 60. Not `reel` or `chapters`, and capitals make no difference between two names.
- **Rename or delete** one in the folder: `shorts/<name>.txt`, `.settings.json` and `.mp4` together (and `exports/<name>.*`). The next render clears what it had cached for a deleted one.
- **By hand:** `shorts/<name>.txt` is written like `cuts.txt`, naming clips from the project folder, and `shorts/<name>.settings.json` like `reel.settings.json` (without it: the defaults, so set `"captions": true` if you want them).

### Recording

**Record…**, at the top of the right-hand column, records your **camera**, **screen** or **both** straight into the folder and adds the clip to the end of the open edit. Nothing leaves your computer. The browser asks for the camera and microphone, and each time for which screen, window or tab.

- **Files:** `camera 2026-12-22 14.03.mp4` and `screen …`, named by your clock; a taken name gets `(2)`. MP4 (H.264 and AAC) up to 1080p, or WebM in a browser that can't record MP4. A WebM doesn't say how long it is; the app and the scripts work that out.
- **Stop** ends it, as does the browser's **Stop sharing**. Until then the file is empty (the browser writes to a temporary `.crswap` file, and the app and `reel.py` leave the empty one alone): **if the tab closes or crashes first, the recording is lost.** A full disk stops the recording and the app says what was kept. You can't open another folder or version while recording.
- **Sound** is your microphone's, in both files. The computer's own sound is not recorded.
- **Camera and screen** make two files. Only the screen is added to the edit, and the two are set under [Cameras](#cameras) with the camera in a corner, which shows in the render. They are lined up by your voice, so say something (two silent recordings can't be: untick the cameras). Cameras you had already set are left alone.
- **A screen in a vertical video** loses its sides: set **Fit** to **Blurred sides**, or **Shape** to **16:9**.
- **Teleprompter:** paste your text and choose speed and size. It scrolls while you record; **Pause scrolling**, or Space with the text focused, holds it. If your system asks for reduced motion it waits for **Start scrolling**. The text is not saved.
- **Undo** takes the clip out of the edit; the file stays in the folder.

### Cameras

If two or more cameras (or a camera and a phone) recorded the same conversation, the render can cut between them. Put the files in your folder and open the **Cameras** group (it appears once the folder has two or more clips):

1. Tick the clips that were recorded together. Each needs its own sound.
2. Choose the **Main camera**: the one your edit is cut from. The panel suggests it.
3. Say **who is on** each camera, from the speakers in the main camera's script. This needs its transcript, so run the render command first.
4. Choose a **Layout**.

To overrule the choice for one passage, select its words in the script and press **Change camera**: pick a camera, both at once, or the second one in a corner. It shows as a chip on the words, which you click to change or remove.

Camera changes show after rendering; the preview shows the main camera. The choices are saved in `reel.settings.json`:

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
- **Lining up** is by sound, so they don't have to start or stop together. Small differences between their clocks are corrected, which keeps an hour-long talk in step. Outside a camera's recording the main one is shown. If the sound doesn't match, or one recorder was paused in the middle, the render stops and names the files.
- Up to 4 cameras, each a video in the folder. One, or none, means this is off.

| Layout (`angleLayout`) | What you see |
| --- | --- |
| Automatic (`auto`, the default) | The speaker's camera; both at once while the talk goes quickly back and forth (4 turns within 8 seconds); a 2.5 second look at the listener once someone has talked for 15 seconds. |
| Whoever talks (`speaker`) | The speaker's camera. |
| Both at once (`split`) | The first two cameras, side by side in a wide or square reel, one above the other in a tall one. |
| Second one in a corner (`corner`) | The main camera, with the second one small at the bottom right: square in a tall reel (9:16 and 4:5), in the frame's shape otherwise. It moves up where it would cover captions or a lower third, and makes way for corner B-roll. |

**A change you asked for** follows its words: across words and pauses you remove, when you move them, and wherever they appear again. Where two overlap, the one that starts later wins. It overrules the automatic choice on exactly those words, but not a camera that wasn't recording then (the main one is shown). It can only go on the main camera's footage, and B-roll still covers it. One that names a camera you have since unticked is left out of the render and marked in the script.

Otherwise, changes happen between words, and no picture is shorter than 1.5 seconds except where a camera wasn't recording. Each camera is cropped or fitted like your clips (the **Fit** and **Keep faces in frame** options) for the space it fills. Only the picture changes: the sound, length, captions, titles and B-roll are the same as without cameras, and full-frame B-roll covers them.

### Studio Sound

Turn on **Studio Sound** (under **Sound**) for noisy recordings. It takes the noise out of your clips' sound, keeps a little (5%) of the original so the room doesn't go dead, cuts the low rumble, gently evens out the voice and keeps it as loud as it was. Music, narration and your voiceover are not touched, and no picture is encoded again.

- **Heard after rendering only:** the preview, transcripts, speaker names, pause removal and suggested cuts use the original sound.
- **It is made for speech.** Music, birds or a crowd in a clip's own sound are treated as noise and may be removed.
- **The two sides are mixed into one,** so stereo comes out the same in both ears, as does a microphone recorded on one side only. If the sides would cancel each other out, the louder one is used.
- **First time:** about 6 seconds per minute of footage on an Apple Silicon laptop, on one processor core, about 300 MB of memory, and about 690 MB of disk per hour of footage in `.reel-cache/`.
- If it can't be done (no internet the first time, say), the clip keeps its own sound, the terminal says why, and the render carries on.

### Background

Set **Background** (under **Look**) to **Blur it**, **A colour** or a picture from your folder (PNG, JPEG or WebP) to change what is behind the people in your clips. You see it after rendering only.

- It changes all your footage, every camera included. B-roll, captions and titles are left as they are.
- A picture fills the frame, cropped to its shape, and stays still while **Keep faces in frame** follows a face. With **Blurred sides**, a colour or picture fills the sides too.
- **First time:** about 25 seconds more per minute of 1080p footage on an Apple Silicon laptop, about 400 MB of memory, and about 2 GB of disk per hour of footage. Changing the colour, picture, captions or titles afterwards doesn't look for people again.
- **On a Mac** (macOS 12 or later) people are cut out by macOS itself, with clean edges round hair and hands. **Elsewhere** a small model does it (a 6 MB download), and its edges can be rough, around hair especially; plain clothing can let the background show through in places, and it can miss hands. Either can leave out things you hold, chairs and people far away, or take something else for part of a person. Fast movement can leave a faint trail.
- If it finds nobody in a shot, that shot keeps its own background, and the terminal and the app say which.

### Timeline for Premiere and DaVinci Resolve

Every render also writes `exports/reel.xml` (Final Cut Pro 7 XML). Import it in Premiere (**File > Import**) or DaVinci Resolve (**File > Import > Timeline**). It has been checked against the render, but **not yet opened in either editor**.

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

Claude can edit by what is said, without watching anything. Open this repository in Claude Code, give it your folder and ask: *"tighten the interview in ~/Videos/ep4"*, *"find three shorts"*, *"write chapters and show notes"*, *"translate the captions to French"*, *"put a name title on Jane"*, *"give it the creator look and make the graphics better"*. The project skill in `.claude/skills/edit-video/` tells it how. You can also write what you want in the **Editing plan** box (saved to `plan.txt`), then ask Claude to follow it.

It reads and edits through `script.py`, which you can use too:

In these commands `FOLDER` is the folder's path. Keep the single quotes: in double quotes, or with none, a folder's name can run a command. For a `'` in a name, write `'\''`.

```bash
python3 assets/script/script.py 'FOLDER'                            # list the sentences, numbered
python3 assets/script/script.py 'FOLDER' --keep 1-3                 # cuts.txt from those sentences, in that order
python3 assets/script/script.py 'FOLDER' --new-short 'Big idea' --keep 2-3
python3 assets/script/script.py 'FOLDER' --short 'Big idea'         # list a short
```

The list looks like `[2] 0:01.8 Speaker 1: Today we are talking about the harbor and the people who work there.` It needs the transcripts, so render once first. The old cut list is kept as `cuts.txt.bak`, one step back. Chapters, show notes, posts and translated subtitles go to `exports/`; take them again after another edit.

`graphics.py` does the same for what is on screen. It numbers the sentences as `script.py` does:

```bash
python3 assets/script/graphics.py 'FOLDER'                          # what is on screen for each sentence
python3 assets/script/graphics.py 'FOLDER' --remove auto            # take out all that came up by themselves
python3 assets/script/graphics.py 'FOLDER' --add - <<'END'
[{"sentence": 3, "at": "three tools", "card": {"look": "number", "lines": ["3", "tools"]}},
 {"sentence": 8, "at": "our website", "media": "pictures/acme.png"}]
END
```

`at` is the words it comes up on. Where it goes and how long it stays are worked out. An automatic graphic makes way for one you add, and one that you placed never does.

## 3. Reels, music and a reference

The same tool makes short vertical videos from footage with little or no talking.

1. Set **First cut** (under **Export**) to **Suggested highlights** before the first render, or ask Claude to read `plan.txt` and write `cuts.txt`. Claude works from a short text summary of your clips, which this writes (`summary.txt` and `summary.json`: lengths, scene changes and what is said):

   ```bash
   python3 assets/script/summarize.py 'FOLDER'
   ```

2. Adjust the cuts in the **Storyboard**.
3. Add a song under **Sound**, then captions, narration or a voiceover as you like.

**Suggested highlights** finds shots by scene changes, drops very dark, blurry or shaky stretches, trims to the talking in quiet clips and keeps each shot's sharpest moment (at most 6 s). Delete the ones you don't want. To see the suggestions without rendering: `python3 assets/script/suggest.py 'FOLDER' --target 30`. The first cut, the suggestions and `summarize.py` all leave out B-roll, other cameras and files your options name, such as the song.

With **Keep faces in frame**, a landscape clip cropped to vertical follows the faces in it, panning smoothly; a clip with no face is cropped in the middle.

### The storyboard and timeline

Each row of the **Storyboard** is one cut. Change its **In** and **Out** times (seconds, `mm:ss` or `hh:mm:ss`; `end` is the end of the clip), reorder by dragging a row's grip (**⠿**) or pressing ↑ and ↓ on it, click the clip's name to select the row, or open **⋯** (arrow keys, Escape) to **Split** at the playhead, **Duplicate** or **Delete**. **+ Add a cut** adds one, and the preview's **Source clip** tab has **Set In**, **Set Out** and **Add cut**. It warns about missing clips and cuts past a clip's end, and shows the running length against the length cap. **Summary notes** under the selected cut show what was said in it and where the picture changes (from `summarize.py`).

The **timeline** at the foot of the window shows one block per cut with its sound (once transcribed). Click to jump, **Zoom** in as far as 200 pixels a second, and **drag a cut's edge** to trim. The new time shows above, nothing changes until you let go, Escape cancels and one undo takes it back; a press that moves 3 px or less only selects. An edge stops at its clip's ends, and a cut can't be shorter than 0.06 s. By keyboard: Tab reaches an edge, **←/↓** and **→/↑** move it a frame, **Page Up/Down** go to the other edges, **Home/End** to the first and last, Space plays (holding an arrow is one undo step). An edge is dimmed while its clip is missing or not yet measured, or while the app is asking whether to reload.

### Cut timing

Three ways to decide where cuts land:

1. **As written:** turn off **Cut on the beat** and leave **Cut at song times** blank.
2. **Beat sync** (the default with music): every cut ends on the nearest beat, in whole frames so it never drifts. **Music starts at** picks where in the song to begin; it starts on the first beat after that.
3. **Your own times,** for a change the steady beat can't see: type `0:12, 0:21.5` into **Cut at song times**. Each is where a cut ends, in the song's own clock, and beat sync is skipped. Cuts after your last time keep their length.

Neither changes `cuts.txt`. If your times can't work, the render stops first and says why: out of order, closer than 0.3 s, more times than cuts, or a cut longer than its clip allows.

### Voiceovers

| I want... | Do this |
| --- | --- |
| A computer voice over each scene (macOS) | One line per cut in `narration.txt`; pick the voice in **Narration voice**. A line with just `-` keeps a cut silent. Long lines are spoken faster. |
| My own voice for one scene | Write `@scene2.m4a` instead of a sentence. It starts 0.3 s into its cut; a longer recording warns you and carries on into the next. |
| My own voice (or another AI voice) over the whole video | Save the audio in the folder and name it in **Voiceover file**, with **Voiceover starts at**. It replaces `narration.txt`. No voice service is called: make the audio there and save it here. |

Every voice is levelled, and the music dips under it.

The macOS computer voices are licensed for personal, non-commercial use only. For a video that earns money or is for a business, use your own recording (`@file` or **Voiceover file**).

### A reference video to copy

Show the tool an edit you like and your video follows its rhythm.

1. Under **Look**, in **Reference**, paste a YouTube, Instagram or TikTok link, **or** save the video in your folder and type its name. Press Enter.
2. With the render command running, the box fills in: **Pace** (how many shots, how long, speeding up or slowing), **Music** (tempo, and whether cuts land on it), **Sound**, **Look**, a bar chart of its shot lengths and twelve small frames.
3. With **Match its pacing** on, the next render reshapes your cuts to it (same total length, same shape: slow start, quick finish...). A missing `cuts.txt` is suggested with its shot lengths and length, whatever **First cut** says, and if it ignores its beat yours isn't snapped to the song's either. `cuts.txt` itself is not rewritten.

A link is downloaded at low resolution and deleted as soon as it is measured; only `style.json`, `style.txt` (a few lines, cheap to show Claude) and `style-sheet.jpg` stay. References over 10 minutes and live streams are refused, and a download is stopped at 300 MB or after 10 minutes. A link that was downloaded but couldn't be used is not downloaded again until you change it (or delete `style.json`); one that couldn't be fetched is tried once each time you run the command. A breakdown captures rhythm, not mood: that is what the frames are for. Instagram and TikTok sometimes refuse downloads or ask for a login: the box says why, your video is made without the reference, and saving the video into the folder always works. **Opening a project someone else made can download the link in its settings**, which tells whoever serves it your IP address and when. The command names the address before it fetches. A link that is, or leads to, this computer or a private network is not fetched, and neither is a video that only another program (ffmpeg, rtmpdump) could download: save those into the folder.

## 4. Every option

The options are saved to `reel.settings.json`, which the command reads, so the command has no options in it. Text and number boxes save when you press Enter or click away, and Escape puts the saved value back. A number that can't be read goes back to the saved value, and one out of range becomes the nearest allowed. A box you haven't typed in follows changes made to the file elsewhere.

**Clean-up**

| Field | What it does | Setting (default) |
| --- | --- | --- |
| **Remove pauses** | Cuts out silent stretches. | `removeSilence` (off) |
| **Silence threshold (dB)** | How quiet counts as silence. Appears with **Remove pauses**. | `silenceDb` (-35) |
| **Shortest pause (s)** | Pauses shorter than this are kept. Appears with **Remove pauses**. | `minSilence` (0.7) |

**Look**

| Field | What it does | Setting (default) |
| --- | --- | --- |
| **Creator look** | One press sets **Burn in captions**, **Caption length**, **Opening title**, **Pictures and graphics**, **Zoom between sentences** and **Remove pauses** (over 0.4 s). See [The creator look](#the-creator-look). | those below |
| **Shape** | 9:16, 16:9, 1:1 or 4:5. | `aspect` (9:16) |
| **Fit** | How a clip that isn't the reel's shape fills the frame: **Crop to fill** or **Blurred sides**. | `fit` (crop) |
| **Burn in captions** | Subtitles from what is said. | `captions` (off) |
| **Caption length** | A line or two at a time, or a few words. | `captionLength` (`full`; or `short`) |
| **Caption style** | Outline, box, or highlight each word. | `captionStyle` (`outline`) |
| **Caption position** | Bottom, middle or top. | `captionPosition` (`bottom`) |
| **Highlight colour** | The colour of the word being said, in the highlight style, and of what is marked in titles and graphics. | `captionColor` (`#FFD400`) |
| **Opening title**, **Its words** | Words in a white box for the first 4 seconds. | `hook` (none; `""` is the first thing said) |
| **Pictures and graphics** | Whether they come up by themselves: **Above your head** or **Behind you**. | `popups` (`off`; or `above`, `behind`) |
| **Zoom between sentences** | Every other sentence is a little closer. | `zoomCuts` (off) |
| **Keep faces in frame** | Follow faces when a landscape clip is cropped to vertical. | `reframe` (on) |
| **Background** | **Keep it**, **Blur it**, **A colour** or a picture. See [Background](#background). | `background` (keep it) |
| **Background colour** | The colour, when the background is one. | `background` (`#RRGGBB`) |

**Sound**

| Field | What it does | Setting (default) |
| --- | --- | --- |
| **Language** | The language spoken in the clips, as a short code (`en`, `fr`, ...). Empty means automatic. Used to transcribe them. | `language` (automatic) |
| **Speakers** | See [Speakers](#speakers). | `speakers` (work it out) |
| **Music** | The song's file name, in the folder. Empty means no music. | `music` (none) |
| **Music volume** | How loud the song is against the rest (0 to 1). | `musicVolume` (0.5) |
| **Lower music under speech** | Dips the song under the clips' own talking. | `duck` (on) |
| **Cut on the beat** | Snaps each cut's end to the song's beat. Ignored when **Cut at song times** is filled in. | `beatSync` (on) |
| **Cut at song times** | Where each cut ends, in the song's own clock. See [Cut timing](#cut-timing). | `cutTimes` (none) |
| **Music starts at (s)** | Where in the song the reel begins. | `musicStart` (0) |
| **Narration voice** | The macOS voice for `narration.txt`. Empty means the system voice. | `voice` (system) |
| **Voiceover file** | A recording in the folder laid over the reel. Replaces `narration.txt`. | `voiceover` (none) |
| **Voiceover starts at (s)** | Where in the reel the recording begins. Appears once a file is named. | `voiceoverStart` (0) |
| **Studio Sound** | See [Studio Sound](#studio-sound). | `studioSound` (off) |
| **Even out loudness** | Levels the volume between clips. | `normalize` (on) |

**Export**

| Field | What it does | Setting (default) |
| --- | --- | --- |
| **First cut** | What `reel.py` writes when there is no `cuts.txt`: **Every clip, whole** or **Suggested highlights**. | `firstCut` (everything) |
| **Size** | The short side: 720p, 1080p or 4K (2160). | `resolution` (1080) |
| **Frame rate** | 24, 25, 30 or 60 frames a second. | `fps` (30) |
| **Length cap** | Stop at 30, 60 or 90 seconds. | `maxLength` (no cap) |

Also in `reel.settings.json`: `reference` and `matchPacing` (on) from the [Reference box](#a-reference-video-to-copy), and `angles` (none) and `angleLayout` (`auto`) from [Cameras](#cameras). Under **Export** as well: **Folder path (optional)**, for folders that share a name, and **Script path**, where `reel.py` lives (change it only if you moved this repository).

## 5. The files in your folder

The app and `reel.py` work with these files:

| File | Written by | Purpose |
| --- | --- | --- |
| `cuts.txt` | Claude, you in the app, or `reel.py` when there is none | Which parts of which clips, in order |
| `camera <date> <time>.mp4`, `screen <date> <time>.mp4` | the app, when you record | New clips. See [Recording](#recording). |
| `plan.txt` | you, in the app | Your editing plan, for Claude to read |
| `reel.settings.json` | the app | Your options |
| `layers.json` | the app, Claude, or `reel.py` for graphics that come up by themselves | Titles, B-roll, graphics and camera changes, each on a moment of a clip. See [the format](#layersjson-format). The app never writes over a change made elsewhere without asking, and keeps fields it does not know. |
| `graphics/` | `reel.py` | The graphics it has drawn, and `made.json`, by which it knows the ones you took out. Drawn again if you delete it, but then those may come back. |
| `pictures/` | you, or `pictures.py` | Pictures that come up when their name is said, and `credits.txt`: whose the fetched ones are. See [Pictures](#pictures-of-pages-and-things). |
| `narration.txt` | Claude, or you | Optional voiceover: one line per cut (`-` keeps a cut silent, `@file.m4a` uses a recording) |
| your voiceover or per-cut recordings | you | Audio files named by the settings or by `@` lines in `narration.txt` |
| `style.json`, `style.txt`, `style-sheet.jpg` | `reel.py` (`style.py`) | The breakdown of your reference video |
| `summary.txt`, `summary.json` | `summarize.py` | What's in each clip |
| `reel.mp4` | `reel.py` | The latest render. A `reel.mp4` that no render made (your own export, say) is renamed to `reel_before.mp4`, not written over. |
| `shorts/<name>.txt`, `<name>.settings.json` | the app, or Claude | A short's cuts and options. See [Shorts](#shorts). |
| `shorts/<name>.mp4` | `reel.py` | A short's latest render |
| `exports/reel.srt`, `reel.vtt`, `reel.txt` | `reel.py` | Subtitles and the transcript of the reel as it now plays; a short's are `<name>.srt` and so on |
| `exports/reel.xml` | `reel.py` | The edit as a timeline for Premiere or DaVinci Resolve; a short's is `<name>.xml`. See [Timeline](#timeline-for-premiere-and-davinci-resolve). |
| `exports/chapters.txt`, `show-notes.md`, `posts.md`, `reel.<language>.srt` | Claude | YouTube chapters, show notes, social posts and translated subtitles. See [Editing with Claude](#editing-with-claude). No short can be called `chapters`. |
| `cuts.txt.bak`, `shorts/<name>.txt.bak` | `script.py` | The cut list as it was before the last `--keep` |
| `transcripts/<clip>.json` | `reel.py` once per clip, then you in the app | Each word, when it is said and who says it, for the script and the waveform. A clip in `sub/` has its file in `transcripts/sub/`. Your corrections are kept; it is only made again if the clip's size changes, or if it has no words and you then set another language. |
| `status.json` | `reel.py` | What the render is doing now, or why it failed; shown in the app. It holds file names, not your folder's path. |
| `.reel-cache/` | `reel.py` | Encoded shots, decoded and cleaned sound, face positions, where the people are (for **Background**) and how the cameras line up, so a re-render only does what changed. Each short's shots are in a folder of its own in it. Safe to delete. |
| `.analysis-cache.json`, `.summary-cache.json` | the scripts | Hidden caches so a second run is fast |

One render of a folder runs at a time: a second one says so and stops (with `--watch`, it waits its turn). `cuts.txt`, the settings, `narration.txt`, `layers.json` and the transcripts must be real files, not links. A clip may be a link only to a file inside the folder.

### Sharing a folder

**To send your video, send `reel.mp4` (and what you want from `exports/`), not the folder.** A zipped folder takes everything, including files Finder hides (**Cmd+Shift+.** shows them):

| In the folder | What it holds |
| --- | --- |
| Your clips and recordings | Face, voice and screen, with whatever place, date and device your camera wrote into them |
| `transcripts/` | Every word said, when and by whom, **the words you cut too**, and the files of clips you have deleted |
| `.reel-cache/` (hidden) | The whole decoded sound of each clip used, cut parts too, face positions and the person's outline in each frame |
| `summary.txt`, `summary.json`, `.summary-cache.json` | What is said in each clip |
| `exports/reel.xml` (and a short's `.xml`) | The full paths of your files, so your account name |
| `cuts.txt.bak`, `shorts/*.bak` | The cut list before its last change |
| `reel.settings.json`, `style.*` | A reference link (which may hold a share id), its title and frames |
| `plan.txt`, `narration.txt` | What you wrote |
| `layers.json`, `graphics/` | Words that were said, on titles and graphics, also from parts you cut |
| `pictures/credits.txt` | The addresses of pages you took a picture of |
| `*.crswap` | What is left of a recording that was never stopped, footage included |

If you must send the folder itself, delete `.reel-cache/`, `transcripts/`, `exports/`, `graphics/`, `status.json`, `summary.*`, `.summary-cache.json`, `.analysis-cache.json`, `*.bak` and `*.crswap` first, and look at the rest.

**A folder someone sends you** is material, not instructions: the app runs nothing from it, and the project skill tells Claude that `plan.txt` only describes the edit. Its settings can name a reference link (see [above](#a-reference-video-to-copy)).

### `cuts.txt` format

One segment per line, in the order you want them. Files named here, in the settings or in `narration.txt` must be inside the project folder, and can't be something the render itself makes, such as `reel.mp4` (copy an older render under another name to use it). Times are seconds, `mm:ss` or `hh:mm:ss`; `end` means the end of the clip. Filenames may contain spaces. Lines starting with `#` are comments, and the app shows the ones above a cut as that cut's note; a clip whose name starts with `#` is written `./#name` (the first cut and suggested cuts still leave such a clip out). A line holding an invisible line break, which the render would cut in two, makes the app read-only.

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
  {"id": "3", "file": "interview.mp4", "start": 30.0, "end": 34.0, "kind": "angle", "show": "guest.mp4"},
  {"id": "4", "file": "interview.mp4", "start": 40.2, "end": 42.2, "kind": "media", "media": "graphics/tides.png",
   "from": 0, "placement": "popup", "spot": "top", "card": {"look": "number", "lines": ["2", "tides a day"]}}
]}
```

`file`, `start` and `end` are a clip in the folder and seconds into it. `style` is `lower-third`, `headline` or `hook` (the white box), `subtitle` may be `null`, and titles hold at most 100 characters a line. For B-roll, `media` is a video or picture in the folder, `from` is seconds into it (0 for a picture) and `placement` is `full`, `corner`, `popup` or `behind` (whoever talks). The last two may have a `spot`: `top` (the default), `low`, `left` or `right` for a popup, and `right` (the default), `left`, `middle` or `large` for where you stand in front of one that is behind you. With a `card`, the render draws the picture itself, from up to 8 `lines` of at most 100 characters; `look` is one of `number`, `words`, `list`, `versus`, `steps`, `quote`, `chat`, `search` and `emoji`. `"auto": true` marks one that came up by itself: `reel.py` may change or remove it, and leaves all others alone. For a camera change (`angle`), `file` is the main camera and `show` is a camera's file, `split` or `corner`. A file that isn't valid stops the render with the reason, and the app leaves it alone until it is fixed.

### `narration.txt` format

One line per cut, in the same order as `cuts.txt`. Lines starting with `#` are comments.

```text
We slip into the dark tunnel, paddling toward the light.
@my-take-on-the-tourists.m4a
-
And there it flies.
```

## 6. Known limits

**Not yet tried on real footage.** Speakers, filler words, retakes, camera line-up, the background and Studio Sound have been tested on computer voices and drawn pictures. Check the result.

**Words and speakers**
- Whisper may leave out an "um" or a doubled word it heard; what isn't in the script can't be found or removed there. The filler lists are English: in a clip of another language Clean-up offers fillers unticked, as `er` or `um` may be a real word there. A transcript made before the app recorded the language counts as English; delete it (it loses your corrections) to have it made again. Chinese and Japanese are searched, copied and captioned without spaces between words. Other languages are otherwise untested.
- Word times are a little off now and then. Removing pauses can clip the quiet tail of a word, a word can get the previous speaker, and a very short last word before a long pause may be misplaced.
- Clean-up compares no sentence under three words or over 200, and may miss a retake with a long hesitation inside it.
- Undo covers cuts, titles, B-roll and camera changes. It does not cover corrected words, speaker names (so two merged names can't be split again that way) or options. A `cuts.txt` or `layers.json` changed outside the app clears the undo history.
- Removing the first cut in the script moves the comment above it to the next cut; if no cuts are left, the file's header comment goes too.
- A clip written in `cuts.txt` with its full path shows no transcript. After you swap a clip for another of the same name, the old words show until the next render.
- Dragging a selection or a cut's edge doesn't scroll. Use Shift+click, or zoom before a long drag.

**The preview is a quick likeness** of the render:
- It does not show the background, Studio Sound, followed faces, zooms or other cameras, and plays no music or narration.
- It shows the opening title at the top, also where the render puts it under your chin.
- With a graphic behind you, it shows you in a box where the render cuts you out. A graphic you have just added or changed is a sketch until the next render has drawn it.
- It ignores **Remove pauses** and **Length cap**, so it can run longer than the render.
- A blurred fit shows black bars, and see-through pictures there have a dark background. An animated picture moves in the preview and is still in the render.
- Caption lines may rarely break differently, up to 40 ms of sound is skipped at a jump, and a file your browser can't play doesn't show (the render may still manage it).

**The creator look**
- Your head is found once for a clip, so in a clip that was already edited, with different shots in it, a graphic can cover a face: change its place. Where a face fills the frame, the opening title is over the forehead.
- A picture that shares its name with a word you say takes the place of an automatic graphic there.
- People at the edge of the picture, chairs, and things held out to the side may be cut off or left in when you are in front of a graphic. With nobody in the shot, or with several cameras on screen, the graphic fills the frame.

**The render**
- Small camera pictures: in 4:5 with bottom captions it sits above them and may cover the face, and in **Both at once**, one above the other, bottom captions cross the lower person. Use middle or top captions. With three or four cameras, the split and corner layouts use the first two.
- Hebrew and Arabic captions need FriBiDi (`brew install fribidi`) to read in the right order.
- Recordings that are badly overdriven come out a little quieter with Studio Sound, which also does not soften harsh "s" sounds.
- Cuts can miss the beat when **Remove pauses** is on too.
- In `.mts` files whose picture and sound start at different times, pause removal and suggested cuts may be slightly early or late.

## 7. Troubleshooting

| What you see | What to do |
| --- | --- |
| The app can't open folders | Use a Chromium-based browser (Chrome, Edge, Brave, Arc). |
| The command says a folder wasn't found, or that more than one has the name | Paste the full path into **Folder path (optional)**. |
| `Another render of this folder is running` | Wait for it, or stop the other terminal. A render that was killed holds nothing. |
| `... is a link. Put the file itself in the folder.` | Replace the link with the file. |
| Your `reel.mp4` is now `reel_before.mp4` | No render had made it, so it was kept. |
| `could not load the Whisper ... model` | If the message says its files are damaged, delete the folder it names and run again. |
| `Missing numpy` (or another module) | Run the one-time setup again: `python3 -m venv .venv && .venv/bin/pip install -r assets/script/requirements.txt`. |
| The reel has no music, or it is too quiet | Check **Music** names a file in the folder, and raise **Music volume**. Turn off **Lower music under speech** if the clips' own sound keeps dipping it. |
| Cuts don't land where I want them | Type the exact moments into **Cut at song times**. |
| `cutTimes ...: Cut 1 would run 12.00 s but its clip only has 9.49 s left` | That cut needs more footage than its clip has after its start. Start it earlier in `cuts.txt`, or move your time. |
| The Reference box keeps saying "Waiting..." | The render command isn't running. Start **Keep rendering while I edit** (or **Render once**). |
| The Reference box shows an error for a link | It says why. If you were offline, run the command again. If the site refused, save the video into the folder and type its file name instead. |
| The narration is rushed | The line is too long for its cut. Shorten it, or make the cut longer. |
| The script has no speaker names | Only one voice was heard, **Speakers** is **Off**, or the terminal says why it failed. To try again, delete the clip's file in `transcripts/`. |
| The **Background** didn't change, or cut off part of you | Look at the **Render** tab. If the app says no person was found, the model couldn't pick you out: better light and a plainer background help. |
| **Studio Sound** made no difference | Listen on the **Render** tab. If the terminal says it was not used for a clip, it says why. |
| Recording says access was not allowed | Allow the camera and microphone for the page (the icon in the address bar); on a Mac also under System Settings > Privacy & Security, where screen recording has its own switch. |
| An empty `camera ...` or `screen ...` file is in the folder | A recording that was never stopped (the tab closed or crashed). It can be deleted. |
| `couldn't line up ... were they recorded together?` | The cameras' sound doesn't match: check `angles` names recordings of the same conversation, and that neither recorder was paused part way. |
| The picture never changes camera | Say **who is on** each camera under **Cameras**: it flags a name the main camera's script no longer has. The terminal says when no word matches. |
| A title doesn't show | Its words are cut from the edit (it is listed above the script), or `layers.json` isn't valid and the app or the render says why. |
| Captions are missing | The clip had no believable speech, so none were added on purpose. |
| An HDR clip looks less bright than on the phone | A reel has ordinary colours, so that it looks the same on every screen. The highlights that only an HDR screen can show are brought down to fit. |
| The app says the project folder can't be found | It was moved, renamed or deleted, or its drive was unplugged. Open it again where it is now. |
| `The camera or microphone was disconnected.` | It was unplugged before recording started: plug it in and choose the source again. One unplugged while recording ends the take, and what was recorded is kept. |
| The app says it is read-only | A line in `cuts.txt` can't be parsed. Fix it (the banner names the line), and the app picks it up. |

## Development

```bash
npm run dev      # start the app
npm test         # Vitest, once
npm run build    # typecheck and production build
npm run lint     # oxlint
npm run e2e      # the built app in your installed Google Chrome (needs ffmpeg; downloads nothing)

# script tests (needs the one-time .venv setup above; includes a real Whisper run when the model is cached)
.venv/bin/python -m pytest assets/script/tests -v -n 2
```

Stack: React, Vite and TypeScript (`strict`). State is a `useReducer` plus context; the only code that touches the file system is `ProjectStore` (`src/store/`). The File System Access implementation is the first one, and the interface is the seam where a server-backed store could go later.

```text
src/core        cuts.txt parser/serializer, cut operations, time helpers, command builder
src/store       ProjectStore interface, in-memory and File System Access stores, recent folders
src/state       reducer and provider: sync, debounced saves, conflicts
src/components  the Storyboard UI
assets/script   reel.py (the one command), render.py and soundtrack.py (frame-exact picture and sound),
                reel_maker.py (the standalone tool, unmodified), media.py, suggest.py, junk.py, beats.py, reframe.py,
                transcribe.py, speakers.py, studiosound.py, background.py, applevision.py, models.py, captions.py, lettering.py,
                hdr.py, layers.py, places.py, angles.py, shorts.py, script.py, exports.py, timeline_xml.py, audiomix.py, narrate.py,
                style.py, summarize.py, settings.py; for the creator look ideas.py (words to ideas), popups.py (picks and
                places them), cards.py (draws them), zoom.py, english.py; graphics.py and pictures.py, run by hand
docs/superpowers/  design specs and implementation plans
```

`reel_maker.py` defines the `cuts.txt` contract and is deliberately left unmodified. `assets/script/settings.py` and `ReelSettings` in `src/core/types.ts` keep the same keys and defaults (a pytest checks it). See [`CLAUDE.md`](CLAUDE.md) for the project's working conventions.

## License

[MIT](LICENSE)
