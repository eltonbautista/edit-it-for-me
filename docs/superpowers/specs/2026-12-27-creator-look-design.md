# Creator look: design

**Date:** 2026-12-27. **Plan:** `docs/superpowers/plans/2026-12-27-creator-look.md`

## Intent

Elton talks to a camera and wants the video to come out looking like @angus.sewell's or @aidendjohnston's: captions a few
words at a time, and graphics and pictures that pop up as the words are said. The request was for this to work without
placing anything by hand: record, run the command, get the reel.

**Who decided what.** Elton named the two creators, asked for captions, pop-up graphics and images, asked that it be
fully automated, and approved everything in advance. The choices below are Claude's calls, made on that instruction.
For this work that also replaces the CLAUDE.md rule that leaves the core logic for Elton to write.

## What the two of them do

Seen in their own public TikTok videos (Angus: 3 from December 2026; Aiden: 2 from June 2026) and measured with `style.py`.
Aiden's current Instagram reels need a login and were not seen.

| | Angus | Aiden |
| --- | --- | --- |
| The speaker | cut out, in front of a graphic that fills the frame; moves to another side now and then | full frame, in a room at home; small zoom changes between lines |
| Graphics | 24 to 39 a minute, each for 1.5 to 2 s | a few a video, above the head, or filling the frame |
| How they arrive | on the exact word, no animation | the same |
| Captions | 2 to 4 words, white, narrow and bold, dark outline, about 80% of the way down | 1 to 4 words, about 72% |
| Opening | a white box with black words near the top, 4 to 5 s | big outlined words |

**Today** the tool has full-line captions, B-roll that fills the frame or sits in a corner, and one background for a whole
video. It has nothing above the head, nothing behind a cut-out speaker that changes, no graphics of its own, and it
places nothing by itself.

## Goals

- One choice in the app, or one flag on the command, gives the whole look: "above me" (Aiden) or "behind me" (Angus).
- With nothing but a clip of someone talking, the render writes the captions, draws graphics from what is said and
  places each on the word it belongs to. No AI, no account, nothing sent.
- Pictures in the folder are used when their file name is said ("dashboard.png" appears at "dashboard").
- Everything placed is an ordinary layer: it shows in the app, moves with the footage, and can be changed or removed. What
  the user changed or removed is never put back.
- Claude can do better than the automatic pass, from the words, without working out times or positions.
- Projects that don't use it render exactly as before.

## Not goals

Animated graphics, music or sound effects (neither creator uses them), AI-made pictures, matching either creator's exact
artwork, and picking stock photos automatically (see Approaches).

## Constraints

- The app never renders, makes no network calls and calls no LLM. `ProjectStore` is the only code that touches files.
- Nothing of the user's is sent anywhere. `reel_maker.py` is not modified. Python 3.9.
- What the preview places and what the render places come from one set of test cases.
- Elton's laptop overheats: two test workers, one check at a time.

## Approaches considered

**Who picks the graphics**

1. **Rules over the transcript, then Claude if wanted (chosen).** The rules look for what can be drawn from the words alone:
   numbers, lists, comparisons, things searched for or asked, quotes, objects with an emoji, key phrases, and the user's own
   pictures by name. They run on every render, for free. Claude, through the skill, can replace them with better ones.
2. **Claude only.** Better graphics, but nothing happens unless a Claude session is open, so it isn't automatic.
3. **A local language model.** Large, slow on a laptop, and still poor at this.

**Where pictures come from**

1. **The user's folder, and an explicit command to fetch one (chosen).** `pictures.py` takes a screenshot of a page whose
   link it is given, or finds a free-licence photo or logo for words it is given. They come from the Wikipedia article of
   that name, where someone chose them to stand for the thing, and then from a search of Wikimedia Commons, which was too
   busy to answer in about half of my tries. Neither needs an account (Openverse allows 10 searches a day without one). Only
   those that ask for nothing, or for the maker's name, are used.
2. **Search the web for every noun said.** It would send the user's words to someone else, and pictures picked by one word are
   often wrong. A wrong picture is worse than none.

**How the speaker is cut out**

1. **Apple's person segmentation on a Mac, today's model elsewhere (chosen).** Compared on the same frames: Apple's edges are
   clean round hair and hands where today's model leaves a wide halo. "Balanced" takes 9 ms a frame against 36 for
   "accurate", and looks the same at reel size. It comes with macOS; the Python bindings are about 7 MB.
2. **A bigger open model.** Slower without a graphics API, and a large download.

**Where automatic graphics are kept**

1. **In `layers.json`, marked `"auto": true` (chosen).** They show and can be edited in the app like any other layer.
2. **A file of their own.** The app would need a second editor for the same thing.

## Design

### Settings (all off by default)

| Key | Values | |
| --- | --- | --- |
| `captionLength` | `"full"`, `"short"` | short: up to 4 words and 18 characters on one line, narrow bold letters, larger |
| `hook` | null, `""` or text | words in a white box for the first 4 s; `""` uses the first thing said |
| `popups` | `"off"`, `"above"`, `"behind"` | graphics placed automatically |
| `zoomCuts` | true, false | every other sentence is a little closer |

`exports/` keeps full-line subtitles whatever `captionLength` says: players show those better.

The app's **Creator look** buttons set these together with captions on and pauses out. `reel.py --look above|behind`
does the same, and keeps it in `reel.settings.json` as the buttons do. For one run only, the app and the other commands would
show the project without the look, and with `--watch` it would go against what is picked in the app.

### Layers

A `media` layer gets two new placements and three optional fields:

- `"placement": "popup"`: a picture above the speaker's head. `spot`: `top` (default), `low` (over the chest, for footage with
  no room above the head), `left`, `right`.
- `"placement": "behind"`: the picture fills the frame and the speaker is cut out in front of it. `spot`: `right` (default),
  `left`, `middle`: smaller, at the bottom there; `large`: where they are in the footage.
- `card`: `{"look": ..., "lines": [...]}`: the picture is drawn from these words. `media` names the drawing in `graphics/`,
  which the render makes again when the words change.
- `auto`: placed by the planner. The app takes the mark off a layer the user changes.

Titles get a third style, `hook`: black words in a white box, in the headline's place. The opening title goes under the
chin instead where it would hide the face: a webcam's wide picture, cropped to a tall frame, has the head at the top. The
render looks for the head in those seconds; the preview, which follows no faces, keeps it at the top and says so.

One of each placement shows at a time, the latest to start, as today. From the bottom: behind, full, popup, corner, titles,
captions.

### Where things go

Worked out from the shape of the frame, never stored, because a short can be tall while the main video is wide.

- Tall and square: a popup is up to 84% of the width between 9% and 43% of the height; the cut-out speaker is up to 66% of the
  width, head at about 47% of the height so that the face stays above the captions.
- Wide: a popup or graphic takes one side and the speaker the other.
- A popup moves out of the way of a title or captions that share its place.

The speaker's size comes from the cut-out over the whole clip, not from each graphic, so they don't change size from one
graphic to the next. Where the footage cuts through a shoulder or the chest, the edge fades out. Between two graphics in a row
the speaker slides to the new side in 0.3 s; otherwise it is a cut. With nobody in the shot, or several cameras on screen, the
graphic fills the frame.

### Footage from a phone

It is 4K, stored on its side, and HDR unless that is switched off. Under a graphic behind the speaker nothing of the footage
shows, so each is encoded as a stretch of its own, on which the clip is read once: for the cut-out. With one stretch for them
all it was read again for each, and three encodes at once took 7.3 GB for a 4K clip; now it is 2.7 GB.

`hdr.py` gives HDR clips the colours of an ordinary picture. ffmpeg needs zscale for that, and Homebrew's has none. The same
sum (the light of a 1000-nit screen, Hable's curve) is worked out for a table that ffmpeg's `lut3d` reads. It was checked
on a clip from an iPhone. A brighter curve, one that leaves everything up to an ordinary picture's white as it is, was tried
too. It burned out the sky in that clip, as a phone films brighter than the standards assume.

### Cards (`cards.py`)

Drawn with Pillow at the render's size, in fonts that come with macOS (with fallbacks): `number`, `words`, `list` (one
more line each time), `versus`, `steps`, `quote`, `chat`, `search`, `emoji`. Two colour schemes, paper and night, and the
project's highlight colour. What no layer names any more is deleted by the next render of the main video.

### The planner (`popups.py`)

Runs in `reel.py` once the transcripts are there. For each clip: words → sentences → candidates, each with the word it starts on
and how strong it is → the strongest that keep a distance from each other. "Behind" keeps a graphic up most of the time; "above"
shows one every few seconds at most, and only strong ones. Nothing is placed over the opening title, or where the user has put
something.

It is worked out again when what it is made from changes (the words, the look, the pictures in the folder), and
`graphics/made.json` remembers which ones the user removed. The same input always gives the same result.

### Claude

`graphics.py FOLDER` lists the sentences with what is on each. `graphics.py FOLDER --add -` reads what to show and on which
words, as JSON, and works out the rest; `--remove` takes some away. It is a file of its own because it goes by the sentences
of `script.py`, which needs `reel.py`, which needs `popups.py`. An automatic graphic makes way for one added; one that someone
placed never does. `pictures.py` fetches a page or a photo into `pictures/` and notes whose it is in `pictures/credits.txt`.
The skill says when to use which.

### The app

Creator look buttons and the new options; the B-roll box gets the new placements and spots and, for a card, its words. The
preview shows popups where the render puts them. For "behind" it shows the graphic with the video in a box at the speaker's
side, since cutting out happens only in the render. A new graphic starts at the spot of the nearest one of its kind on that
clip, so that it doesn't land on the face in a close-up.

## Risks

| Risk | What is done |
| --- | --- |
| Dull or silly graphics from rules | tried on real talks; weak ones are left out rather than shown; Claude can redo them |
| The render writes a file the app is editing | read again just before writing, only its own layers touched, written whole; the app already handles someone else's change |
| `--watch` sees the render's own files as a change | they are reported as its own, as transcripts are |
| A shared project with a hostile `layers.json` | the words of a card are only ever drawn; counts and lengths are limited; files stay in the folder |
