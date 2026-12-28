import json
import os
import shutil
import subprocess
import sys
import time
import wave
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import render  # noqa: E402
import soundtrack  # noqa: E402
from render import Backdrop, Format, Insert, Panel, Shot, corner_box, make_shots, output_format, render_picture  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")

SMALL = Format(180, 320, 30)


def ff(*args):
    subprocess.run(["ffmpeg", "-y", "-v", "error", *args], check=True, capture_output=True)


def clip(path: Path, seconds: float = 4, sound: bool = True, extra=()) -> Path:
    args = ["-f", "lavfi", "-i", f"testsrc2=s=640x360:r=30:d={seconds}"]
    if sound:
        args += ["-f", "lavfi", "-i", f"sine=frequency=200:duration={seconds}"]
    ff(*args, *extra, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(path))
    return path


def frame_times(path: Path):
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time",
                          "-of", "csv=p=0", str(path)], check=True, capture_output=True, text=True).stdout
    return sorted(float(line.strip(",")) for line in out.split())


def grey_frames(path: Path, width: int, height: int) -> np.ndarray:
    """The brightness plane as stored, so colour tags don't change the numbers."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vf", "extractplanes=y", "-f", "rawvideo",
                          "-pix_fmt", "gray", "-"],
                         check=True, capture_output=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, height, width)


def assert_exact(picture: Path, shots):
    times = frame_times(picture)
    assert len(times) == sum(shot.frames for shot in shots)
    assert max(np.diff(times)) < 0.034   # one frame at 30 fps: no gaps


def shot_files(cache: Path):
    return {p.name: p.stat().st_mtime_ns for p in cache.glob("shot-*")}


@pytest.fixture(scope="module")
def source(tmp_path_factory) -> Path:
    return clip(tmp_path_factory.mktemp("source") / "a.mp4")


@pytest.mark.parametrize("aspect, resolution, size", [
    ("9:16", 1080, (1080, 1920)), ("16:9", 2160, (3840, 2160)), ("1:1", 720, (720, 720)), ("4:5", 1080, (1080, 1350)),
])
def test_formats(aspect, resolution, size):
    assert output_format(aspect, resolution, 30) == Format(*size, 30)


def test_continuous_pieces_become_one_shot():
    a, b = Path("a.mp4"), Path("b.mp4")
    assert make_shots([(a, 1, 1.017), (a, 2.017, 1)], 30) == [Shot(a, 30, 61)]
    assert make_shots([(a, 1, 1), (b, 2, 1), (a, 2, 0.001)], 30) == [Shot(a, 30, 30), Shot(b, 60, 30), Shot(a, 60, 1)]


def test_eighty_small_cuts_have_exactly_the_planned_frames_and_no_gaps(tmp_path):
    source = clip(tmp_path / "long.mp4", seconds=30)
    shots = make_shots([(source, 0.1 + i * 0.36, 0.11 + (i % 7) * 0.031) for i in range(80)], 30)
    assert len(shots) == 80

    picture = render_picture(shots, SMALL, "crop", tmp_path / "cache", say=lambda _: None)
    sound = tmp_path / "sound.wav"
    soundtrack.assemble(shots, 30, {source: soundtrack.clip_sound(source, tmp_path / "cache")}, sound)

    assert_exact(picture, shots)
    with wave.open(str(sound)) as w:
        assert abs(w.getnframes() - sum(shot.frames for shot in shots) * 1600) <= 1


def test_the_timing_does_not_creep_over_many_shots(tmp_path, source):
    shots = [Shot(source, 0, 2 + n % 10) for n in range(300)]   # ten files to encode, joined 30 times each

    picture = render_picture(shots, SMALL, "crop", tmp_path / "cache", say=lambda _: None)

    times = frame_times(picture)
    assert len(times) == sum(shot.frames for shot in shots)
    assert np.abs(np.array(times) - times[0] - np.arange(len(times)) / 30).max() < 0.001


def test_a_shot_shows_the_frames_it_asked_for(tmp_path):
    # each frame is a flat grey that says which frame it is (the greys repeat every 23 frames)
    source = tmp_path / "count.mp4"
    ff("-f", "lavfi", "-i", "color=s=180x320:r=30:d=3", "-vf", "format=gray,geq=lum='16+10*mod(N,23)'",
       "-c:v", "libx264", "-qp", "0", "-pix_fmt", "yuv420p", str(source))
    original = grey_frames(source, 180, 320).mean(axis=(1, 2))

    picture = render_picture([Shot(source, 61, 5), Shot(source, 7, 3)], SMALL, "crop", tmp_path / "cache", say=lambda _: None)

    shown = grey_frames(picture, 180, 320).mean(axis=(1, 2))
    assert [int(np.abs(original[:23] - grey).argmin()) for grey in shown] == [n % 23 for n in (61, 62, 63, 64, 65, 7, 8, 9)]


@pytest.mark.parametrize("suffix, codec", [("mp4", "libx264"), ("mkv", "libx264"), ("webm", "libvpx")])
def test_past_the_end_of_the_picture_the_last_frame_is_held(tmp_path, suffix, codec):
    source = tmp_path / f"short.{suffix}"   # 3 s of picture, 8 s of sound
    ff("-f", "lavfi", "-i", "color=s=180x320:r=30:d=3", "-f", "lavfi", "-i", "sine=duration=8",
       "-vf", "format=gray,geq=lum='16+10*mod(N,23)'", "-c:v", codec, "-crf", "4", "-b:v", "1M", "-pix_fmt", "yuv420p",
       str(source))
    last = grey_frames(source, 180, 320)[-1].mean()
    straddling, beyond = make_shots([(source, 2.0, 4.0)], 30) + make_shots([(source, 4.0, 2.0)], 30)

    for shot in (straddling, beyond):
        picture = render_picture([shot], SMALL, "crop", tmp_path / "cache", say=lambda _: None)
        shown = grey_frames(picture, 180, 320).mean(axis=(1, 2))

        assert len(shown) == shot.frames
        assert np.abs(shown[-30:] - last).max() < 4   # neighbouring frames are 10 greys apart


def test_a_shot_with_the_wrong_number_of_frames_is_never_joined(tmp_path, source, monkeypatch):
    monkeypatch.setattr(render, "_shaped", lambda *_: "trim=end_frame=3")
    with pytest.raises(RuntimeError, match="3 frames where 15 were planned"):
        render_picture([Shot(source, 0, 15)], SMALL, "crop", tmp_path / "cache", say=lambda _: None)
    assert not (tmp_path / "cache" / "picture.mp4").exists()
    assert all(".part" in name for name in shot_files(tmp_path / "cache"))


@pytest.mark.parametrize("progress", ["", "progress=end\n"])
def test_an_ffmpeg_that_reports_no_frame_is_said_plainly(tmp_path, source, monkeypatch, progress):
    def silent(self, command):
        Path(command[-1]).write_bytes(b"")
        return progress

    monkeypatch.setattr(render._Encoders, "run", silent)
    with pytest.raises(RuntimeError, match="encoded 0 frames where 15 were planned"):
        render_picture([Shot(source, 0, 15)], SMALL, "crop", tmp_path / "cache", say=lambda _: None)


def test_every_clip_is_read_on_a_few_threads(tmp_path, source, monkeypatch):
    """ffmpeg would take one for each core, and hold a picture for each: more than a gigabyte for one 4K clip."""
    commands = []
    run = render._Encoders.run
    monkeypatch.setattr(render._Encoders, "run", lambda self, cmd: commands.append(cmd) or run(self, cmd))
    video = clip(tmp_path / "b.mp4", 1)
    render_picture([Shot(source, 0, 15)], SMALL, "crop", tmp_path / "cache", say=lambda _: None,
                   inserts=[Insert(3, 6, video, 0, "full")])
    [cmd] = commands
    for path in (source, video):
        before = cmd[:cmd.index(str(path)) - 1]
        options = before[len(before) - before[::-1].index("-i"):] if "-i" in before else before
        assert options[options.index("-threads") + 1] == str(render.DECODE_THREADS)


def test_blur_keeps_the_whole_picture_and_a_crop_chooses_part_of_it(tmp_path):
    source = tmp_path / "halves.mp4"   # left half black, right half white
    ff("-f", "lavfi", "-i", "color=black:s=640x360:r=30:d=1", "-vf", "drawbox=x=320:w=320:h=360:color=white:t=fill",
       "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(source))
    shot = Shot(source, 0, 2)

    def first_frame(fit, crops):
        picture = render_picture([shot], SMALL, fit, tmp_path / "cache", crops=crops, say=lambda _: None)
        return grey_frames(picture, 180, 320)[0]

    right = first_frame("crop", {shot: "202:360:x=438:y=0"})
    assert right.mean() > 200

    whole = first_frame("blur", {})
    middle = whole[160]
    assert middle[10] < 50 and middle[-10] > 200   # both edges of the source are still there


def test_a_variable_frame_rate_clip_keeps_exact_length(tmp_path):
    source = clip(tmp_path / "vfr.mp4", seconds=6, extra=["-vf", "select='lt(n,60)+not(mod(n,7))+gt(n,120)*mod(n,3)'",
                                                          "-fps_mode", "vfr"])
    assert len({round(gap, 3) for gap in np.diff(frame_times(source))}) > 2   # the clip really is uneven
    shots = make_shots([(source, 0.5, 1.234), (source, 2.4, 0.777), (source, 4.1, 1.5)], 30)

    picture = render_picture(shots, SMALL, "crop", tmp_path / "cache", say=lambda _: None)

    assert_exact(picture, shots)


def test_a_shot_that_starts_inside_a_long_frame_shows_that_frame(tmp_path):
    """Frames that last two seconds, as screen recordings have: the one showing is the one that started earlier."""
    for n, grey in enumerate((60, 120, 180)):
        Image.new("L", (180, 320), grey).save(tmp_path / f"{n}.png")
    (tmp_path / "l.txt").write_text("".join(f"file {n}.png\nduration 2\n" for n in range(3)))
    ff("-f", "concat", "-i", str(tmp_path / "l.txt"), "-fps_mode", "vfr", "-c:v", "libx264", "-g", "100",
       "-pix_fmt", "yuv420p", str(tmp_path / "vfr.mp4"))

    # starts 1 s into the first picture, and 0.5 s into the second
    picture = render_picture([Shot(tmp_path / "vfr.mp4", 30, 40), Shot(tmp_path / "vfr.mp4", 75, 20)], SMALL, "crop",
                             tmp_path / "cache", say=lambda _: None)

    levels = [int(np.median(frame)) for frame in grey_frames(picture, 180, 320)]
    assert len(set(levels[:30])) == len(set(levels[30:40])) == 1 and len(set(levels[40:])) == 1
    assert levels[0] < levels[30] == levels[40]


@pytest.mark.parametrize("rate, name", [("30", "a.mp4"), ("30", "a.mkv"), ("30", "a.mts"), ("30000/1001", "a.mov"),
                                        ("25", "a.mp4"), ("60", "a.mp4")])
def test_a_shot_of_constant_rate_footage_is_that_part_of_the_whole_clip(tmp_path, rate, name):
    """Wherever a shot starts, it shows what a render of the clip from its beginning shows at those frames."""
    source = tmp_path / name
    ff("-f", "lavfi", "-i", f"color=black:s=64x64:r={rate}:d=8", "-vf", "geq=lum='16+mod(N*7\\,200)':cb=128:cr=128",
       "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-g", "60", "-bf", "2", "-pix_fmt", "yuv420p", str(source))
    small = Format(64, 64, 30)
    whole = shades(render_picture([Shot(source, 0, 200)], small, "crop", tmp_path / "one", say=lambda _: None))
    shots = [Shot(source, start, 3) for start in (1, 2, 29, 30, 31, 61, 119, 137, 190)]

    parts = shades(render_picture(shots, small, "crop", tmp_path / "cache", say=lambda _: None))

    assert parts == [whole[shot.start + n] for shot in shots for n in range(3)]


def test_a_name_with_spaces_apostrophe_hash_and_accent_renders(tmp_path):
    folder = tmp_path / "Elton's #1 café?"
    folder.mkdir()
    source = clip(folder / "it's #1 café.mp4")
    shots = make_shots([(source, 0.5, 1), (source, 2, 1)], 30)

    picture = render_picture(shots, SMALL, "crop", folder / ".reel-cache", say=lambda _: None)

    assert_exact(picture, shots)
    assert soundtrack.clip_sound(source, folder / ".reel-cache").stat().st_size > 0


def test_a_second_render_encodes_only_what_changed(tmp_path, source):
    cache = tmp_path / "cache"
    shots = make_shots([(source, 0, 0.5), (source, 1, 0.5), (source, 2, 0.5)], 30)
    render_picture(shots, SMALL, "crop", cache, say=lambda _: None)
    before = shot_files(cache)
    assert len(before) == 3

    changed = shots[:2] + [Shot(source, 75, 15)]
    said = []
    picture = render_picture(changed, SMALL, "crop", cache, say=said.append)

    after = shot_files(cache)
    assert len(after) == 3 and len(said) == 1
    assert len([name for name in after if before.get(name) == after[name]]) == 2
    assert len(set(before) - set(after)) == 1
    assert_exact(picture, changed)


def test_a_clip_that_was_replaced_is_encoded_again(tmp_path):
    source = clip(tmp_path / "a.mp4", seconds=1)
    shots = [Shot(source, 0, 15)]
    render_picture(shots, SMALL, "crop", tmp_path / "cache", say=lambda _: None)
    before = set(shot_files(tmp_path / "cache"))

    clip(source, seconds=2)
    render_picture(shots, SMALL, "crop", tmp_path / "cache", say=lambda _: None)

    assert set(shot_files(tmp_path / "cache")).isdisjoint(before)


def test_a_failed_encode_leaves_nothing_a_later_render_would_reuse(tmp_path, source):
    cache = tmp_path / "cache"
    shot = Shot(source, 0, 15)
    with pytest.raises(RuntimeError):
        render_picture([shot], SMALL, "crop", cache, crops={shot: "9999:9999"}, say=lambda _: None)
    assert [p.name for p in cache.glob("shot-*.mp4") if ".part" not in p.name] == []


def test_the_picture_is_silent_and_bt709(tmp_path, source):
    picture = render_picture([Shot(source, 0, 15)], output_format("16:9", 720, 25), "crop", tmp_path / "cache",
                             say=lambda _: None)
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries",
                          "stream=codec_type,width,height,r_frame_rate,color_space", "-of", "csv=p=0", str(picture)],
                         check=True, capture_output=True, text=True).stdout.split()
    assert out == ["video,1280,720,bt709,25/1"]


def numbered(path: Path, seconds: int = 12, extra=()) -> Path:
    """A clip whose every frame has its own shade of grey, with a keyframe every two seconds."""
    ff("-f", "lavfi", "-i", f"color=black:s=64x64:r=30:d={seconds}", "-vf", "geq=lum='16+mod(N*7\\,200)':cb=128:cr=128",
       "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-g", "60", "-pix_fmt", "yuv420p", *extra, str(path))
    return path


def shades(path: Path, size: int = 64) -> list:
    return [float(frame.mean()) for frame in grey_frames(path, size, size)]


@pytest.mark.parametrize("name, extra", [
    ("a.mts", ("-f", "mpegts")), ("b.mts", ("-bf", "0", "-f", "mpegts")),
    ("offset.ts", ("-output_ts_offset", "7.3", "-f", "mpegts")),
])
def test_a_camera_file_is_cut_on_the_asked_frame(tmp_path, name, extra):
    """MPEG-TS has no index: a seek lands anywhere, and the picture only starts at the next keyframe."""
    source = numbered(tmp_path / name, extra=extra)
    shots = [Shot(source, start, 5) for start in (0, 25, 59, 96, 185, 306)]
    picture = render_picture(shots, Format(64, 64, 30), "crop", tmp_path / "cache", say=lambda _: None)
    wanted = [16 + (frame * 7) % 200 for shot in shots for frame in range(shot.start, shot.start + shot.frames)]
    assert np.abs(np.array(shades(picture)) - wanted).max() < 3


def test_a_stopped_render_ends_what_is_running_and_starts_nothing_more(tmp_path, monkeypatch):
    source = clip(tmp_path / "long.mp4", seconds=40, sound=False)
    shots = [Shot(source, 0, 1)] + [Shot(source, 30 + n, 900) for n in range(30)]   # one quick shot, then slow ones
    started = []
    real = subprocess.Popen

    class Counted(real):
        def __init__(self, cmd, *args, **kwargs):
            super().__init__(cmd, *args, **kwargs)
            if "-filter_complex" in cmd:
                started.append(self)

    monkeypatch.setattr(subprocess, "Popen", Counted)

    def stop(_message):
        raise KeyboardInterrupt

    began = time.monotonic()
    with pytest.raises(KeyboardInterrupt):
        render_picture(shots, output_format("9:16", 1080, 30), "blur", tmp_path / "cache", say=stop)
    assert time.monotonic() - began < 8
    assert len(started) <= os.cpu_count() // 2 + 1
    assert all(process.returncode is not None for process in started)
    assert not list((tmp_path / "cache").glob("*.part*"))


def test_a_planted_caption_image_cannot_pull_in_another_file(tmp_path, source):
    """Caption images are named by what they show, so a shared project could ship a playlist under that name."""
    real, planted = tmp_path / "real.png", tmp_path / "planted.png"
    Image.new("RGBA", (16, 16), (255, 255, 255, 255)).save(real)
    Image.new("RGBA", (16, 16), (0, 0, 0, 255)).save(tmp_path / "other.png")
    planted.write_text("ffconcat version 1.0\nfile other.png\n")
    track = render.Track(0, 0, ((0, 5, real), (5, 5, planted)))
    picture = render_picture([Shot(source, 0, 10)], SMALL, "crop", tmp_path / "cache", say=lambda _: None, tracks=[track])
    assert (grey_frames(picture, 180, 320)[:, 4:12, 4:12] > 200).all()   # still the white one, never the black one


RED = (190, 20, 30)


def patch(path: Path, matrix: str, rng: str, tagged: bool = True) -> Path:
    """A flat red clip whose samples are made with `matrix` and `rng`, saying so or not."""
    name = matrix if tagged else "unknown"
    pix = "yuvj420p" if rng == "pc" else "yuv420p"
    vf = (f"format=gbrp,scale=out_color_matrix={'bt601' if matrix != 'bt709' else 'bt709'}:out_range={rng},format={pix},"
          f"setparams=colorspace={name}:range={rng}")
    ff("-f", "lavfi", "-i", f"color=c=0x{bytes(RED).hex()}:s=180x320:r=30:d=1", "-vf", vf, "-c:v", "libx264", "-crf", "1",
       "-colorspace", name, "-color_range", rng, str(path))
    return path


def colour_at(path: Path, x: int, y: int) -> np.ndarray:
    """The first frame's pixel as a player that reads the file's colour tags shows it."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-frames:v", "1", "-vf", "format=rgb24",
                          "-f", "rawvideo", "-"], check=True, capture_output=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(320, 180, 3)[y, x].astype(int)


@pytest.mark.parametrize("overlaid", [False, True], ids=["plain", "with an image"])
@pytest.mark.parametrize("matrix, rng, tagged", [
    ("bt709", "tv", True), ("bt709", "pc", True), ("smpte170m", "tv", True), ("smpte170m", "pc", True),
    ("bt470bg", "tv", True), ("bt709", "tv", False), ("bt709", "pc", False),
], ids=["709", "709 full", "601", "601 full", "601 pal", "untagged", "untagged full"])
def test_colours_survive_the_render(tmp_path, matrix, rng, tagged, overlaid):
    source = patch(tmp_path / "red.mp4", matrix, rng, tagged)
    image = tmp_path / "green.png"
    Image.new("RGBA", (60, 60), (20, 200, 40, 255)).save(image)
    tracks = [render.Track(0, 0, ((0, 30, image),))] if overlaid else []
    picture = render_picture([Shot(source, 0, 30)], SMALL, "crop", tmp_path / "cache", say=lambda s: None, tracks=tracks)
    # as the preview shows it; an untagged HD picture is taken for bt709, which is how this one was made
    expected = colour_at(source, 120, 200) if tagged else RED
    assert np.abs(colour_at(picture, 120, 200) - expected).max() <= 4
    if overlaid:
        assert np.abs(colour_at(picture, 30, 30) - (20, 200, 40)).max() <= 4


def called(path: Path) -> list:
    """What a file says its colours are: a player that is told of an HDR curve shows an ordinary picture wrongly."""
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-of", "json", "-show_entries",
                          "stream=color_space,color_transfer,color_primaries", str(path)],
                         check=True, capture_output=True, text=True).stdout
    found = json.loads(out)["streams"][0]
    return [found.get(name) for name in ("color_space", "color_transfer", "color_primaries")]


def test_an_hdr_clip_still_renders(tmp_path):
    source = tmp_path / "hlg.mp4"
    ff("-f", "lavfi", "-i", "testsrc2=s=180x320:r=30:d=1", "-vf",
       "scale=out_color_matrix=bt2020:out_range=tv,format=yuv420p10le,"
       "setparams=colorspace=bt2020nc:color_primaries=bt2020:color_trc=arib-std-b67",
       "-c:v", "libx264", "-colorspace", "bt2020nc", "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", str(source))
    assert called(source) == ["bt2020nc", "arib-std-b67", "bt2020"]
    picture = render_picture([Shot(source, 0, 30)], SMALL, "crop", tmp_path / "cache", say=lambda s: None)
    assert len(frame_times(picture)) == 30 and called(picture) == ["bt709"] * 3


@pytest.mark.parametrize("stream", ["", "colour_primaries=5:transfer_characteristics=6:matrix_coefficients=6",
                                    "colour_primaries=9:transfer_characteristics=18"],
                         ids=["not said", "as television was", "the stream says HDR and the file does not"])
def test_the_reel_says_its_colours_are_bt709_whatever_the_clip_says(tmp_path, stream):
    """ffmpeg 9 writes what the frames say into the file, whatever it is told to write."""
    plain, source = clip(tmp_path / "plain.mp4", 1, sound=False), tmp_path / "a.mp4"
    ff("-i", str(plain), "-c", "copy", *(["-bsf:v", f"h264_metadata={stream}"] if stream else []), str(source))
    picture = render_picture([Shot(source, 0, 10)], SMALL, "crop", tmp_path / "cache", say=lambda _: None)
    assert called(picture) == ["bt709"] * 3


def filmed(path: Path, frames: int = 150) -> Path:
    """A 320x180 clip whose brightness says which frame it is, 40 + 4 * (frame % 50); .mts is MPEG-TS."""
    ff("-f", "lavfi", "-i", f"color=black:s=320x180:r=30:d={frames / 30},format=yuv420p,"
       "geq=lum=40+4*mod(N\\,50):cb=128:cr=128", "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-g", "45",
       *(("-f", "mpegts") if path.suffix == ".mts" else ()), str(path))
    return path


def number_at(frame: np.ndarray, x: int, y: int) -> int:
    """Which frame of its clip is showing around this point."""
    return round((float(np.median(frame[y - 8:y + 8, x - 8:x + 8])) - 40) / 4)


@pytest.mark.parametrize("main", ["mts", "mp4"])
@pytest.mark.parametrize("broll", ["mts", "mp4"])
@pytest.mark.parametrize("second", ["mts", "mp4"])
def test_each_footage_starts_where_it_should_whatever_is_beside_it(tmp_path, main, broll, second):
    """ffmpeg's -copyts, which MPEG-TS needs, holds for every input of the command it is on."""
    a, b, c = filmed(tmp_path / f"a.{main}"), filmed(tmp_path / f"b.{broll}"), filmed(tmp_path / f"c.{second}")
    both = (Panel(a, 60, (0.0, 0.0, 0.5, 1.0)), Panel(c, 95, (0.5, 0.0, 0.5, 1.0)))
    picture = render_picture([Shot(a, 40, 10), Shot(a, 60, 10, both)], Format(320, 180, 30), "crop", tmp_path / "cache",
                             inserts=[Insert(0, 20, b, 130, "corner")], say=lambda _: None)
    frames = grey_frames(picture, 320, 180)
    corner = corner_box(Format(320, 180, 30), 320, 180)
    under = (corner[0] + corner[2] // 2, corner[1] + corner[3] // 2)
    assert [number_at(f, 40, 40) for f in frames] == [(40 + n) % 50 for n in range(10)] + [(60 + n) % 50 for n in range(10)]
    assert [number_at(f, 280, 40) for f in frames[10:]] == [(95 + n) % 50 for n in range(10)]
    assert [number_at(f, *under) for f in frames] == [(130 + n) % 50 for n in range(20)]


@pytest.mark.parametrize("main, broll", [("mts", "mp4"), ("mp4", "mts")])
def test_a_matte_still_lines_up_with_footage_of_another_format(tmp_path, main, broll):
    """Three spans of B-roll make the shot two encodes, the second of which starts part way into the matte."""
    a, b = filmed(tmp_path / f"a.{main}"), filmed(tmp_path / f"b.{broll}")

    def matte(src, start, frames):   # the person is there for the first 20 frames of the shot only
        path = tmp_path / f"matte-{start}-{frames}.mkv"
        ff("-f", "lavfi", "-i", f"color=black:s=384x384:r=30:d={frames / 30},format=gray,"
           "geq=lum='if(lt(N,20),255,0)'", "-c:v", "ffv1", str(path))
        return path

    spans = [Insert(at, 4, b, 100 + at, "corner") for at in (2, 10, 24)]
    picture = render_picture([Shot(a, 60, 30)], Format(320, 180, 30), "crop", tmp_path / "cache", inserts=spans,
                             behind=Backdrop("#000000", "test", matte), say=lambda _: None)
    frames = grey_frames(picture, 320, 180)
    assert [number_at(f, 40, 40) for f in frames[:20]] == [(60 + n) % 50 for n in range(20)]
    assert all(np.median(f[:60, :60]) < 20 for f in frames[20:])
    corner = corner_box(Format(320, 180, 30), 320, 180)
    under = (corner[0] + corner[2] // 2, corner[1] + corner[3] // 2)
    assert [number_at(frames[at], *under) for at in (2, 10, 24)] == [(100 + at) % 50 for at in (2, 10, 24)]
