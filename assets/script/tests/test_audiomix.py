import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import audiomix  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-y", "-v", "error", *args], check=True, capture_output=True)


def level(path: Path, start: float, length: float) -> float:
    out = subprocess.run(["ffmpeg", "-hide_banner", "-ss", str(start), "-t", str(length), "-i", str(path), "-vn",
                          "-af", "volumedetect", "-f", "null", "-"], capture_output=True, text=True).stderr
    return float(out.split("mean_volume: ")[1].split(" dB")[0])


@pytest.fixture(scope="module")
def reel(tmp_path_factory) -> Path:
    """8 s of blue picture with a quiet 220 Hz hum as the clips' own sound."""
    path = tmp_path_factory.mktemp("mix") / "reel.mp4"
    ffmpeg("-f", "lavfi", "-i", "color=c=blue:s=320x240:d=8:r=30", "-f", "lavfi", "-i", "sine=frequency=220:duration=8",
           "-af", "volume=0.05", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "2", "-shortest", str(path))
    return path


@pytest.fixture(scope="module")
def song(tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("song") / "song.wav"
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=880:duration=3", str(path))   # shorter than the reel: it must loop
    return path


@pytest.fixture(scope="module")
def voice(tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("voice") / "voice.wav"
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=1760:duration=1.5", str(path))
    return path


def audio_seconds(path: Path) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=duration",
                          "-of", "csv=p=0", str(path)], check=True, capture_output=True, text=True).stdout
    return float(out)


def mix(video: Path, output: Path, **options) -> None:
    """The reel's own picture and sound as the picture and the bed, levels left alone so they can be compared."""
    audiomix.mix(video, video, output, **{"normalize": False, **options})


def picture_of(path: Path) -> bytes:
    return subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-map", "0:v", "-c", "copy", "-f", "h264", "-"],
                          capture_output=True, check=True).stdout


def test_with_nothing_to_add_the_picture_is_untouched_and_the_bed_is_the_sound(tmp_path, reel):
    out = tmp_path / "out.mp4"
    mix(reel, out)
    assert picture_of(out) == picture_of(reel)
    assert abs(level(out, 2, 3) - level(reel, 2, 3)) < 1


def test_the_bed_is_brought_to_an_even_loudness_unless_that_is_off(tmp_path, reel):
    even = tmp_path / "even.mp4"
    audiomix.mix(reel, reel, even)
    assert level(even, 2, 3) > level(reel, 2, 3) + 10
    assert abs(audio_seconds(even) - 8.0) < 0.2


def test_music_is_added_loops_past_its_own_end_and_the_reel_keeps_its_length(tmp_path, reel, song):
    out = tmp_path / "out.mp4"
    mix(reel, out, music=song, music_volume=1.0, duck=False)
    assert abs(audiomix.duration(out) - 8.0) < 0.2
    assert abs(audio_seconds(out) - 8.0) < 0.2
    assert level(out, 4, 2) > level(reel, 4, 2) + 10      # the 3 s song looped: still playing at 4-6 s


def test_music_fades_in_and_out(tmp_path, reel, song):
    out = tmp_path / "out.mp4"
    mix(reel, out, music=song, music_volume=1.0, duck=False)
    assert level(out, 0, 0.4) < level(out, 3, 1) - 6       # fade in
    assert level(out, 7.5, 0.5) < level(out, 3, 1) - 6     # fade out


def test_music_volume_scales_the_music(tmp_path, reel, song):
    loud, quiet = tmp_path / "loud.mp4", tmp_path / "quiet.mp4"
    mix(reel, loud, music=song, music_volume=1.0, duck=False)
    mix(reel, quiet, music=song, music_volume=0.2, duck=False)
    assert level(loud, 3, 2) > level(quiet, 3, 2) + 6


def test_music_is_lowered_under_loud_clip_sound_when_ducking(tmp_path, song):
    loud_clip = tmp_path / "loud_clip.mp4"
    ffmpeg("-f", "lavfi", "-i", "color=c=red:s=320x240:d=6:r=30", "-f", "lavfi", "-i", "sine=frequency=300:duration=6",
           "-af", "volume=0.5", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(loud_clip))
    ducked, plain = tmp_path / "ducked.mp4", tmp_path / "plain.mp4"
    mix(loud_clip, ducked, music=song, music_volume=1.0, duck=True)
    mix(loud_clip, plain, music=song, music_volume=1.0, duck=False)
    assert level(ducked, 2, 2) < level(plain, 2, 2) - 1.5


def test_narration_starts_when_asked_and_is_clearly_audible(tmp_path, reel, voice):
    out = tmp_path / "out.mp4"
    mix(reel, out, voices=[(voice, 3.0)])
    assert level(out, 3.1, 1.2) > level(out, 0.5, 1.5) + 10     # speech above the quiet bed
    assert level(out, 5.5, 2) < level(out, 3.1, 1.2) - 10       # and over by 4.5 s
    assert abs(audio_seconds(out) - 8.0) < 0.2                  # the audio keeps going after the last line


def test_music_dips_under_narration(tmp_path, reel, song, voice):
    only_music, with_voice = tmp_path / "m.mp4", tmp_path / "mv.mp4"
    mix(reel, only_music, music=song, music_volume=1.0, duck=False)
    mix(reel, with_voice, music=song, music_volume=1.0, duck=False, voices=[(voice, 3.0)])
    # Once the voice is over the compressor has released, so the music is back at its normal level.
    assert abs(level(with_voice, 5.5, 1.5) - level(only_music, 5.5, 1.5)) < 3


def test_the_graph_keys_the_music_to_the_narration_only_when_there_is_both():
    both = audiomix.build_graph(1, True, 0.5, False, 8.0, 1.5)
    assert "[m0][voicekey]sidechaincompress" in both
    assert "bedkey" not in both                       # no ducking under the clips' own sound when duck is off
    ducked = audiomix.build_graph(0, True, 0.5, True, 8.0, 1.5)
    assert "[m0][bedkey]sidechaincompress" in ducked and "voicekey" not in ducked
    assert "sidechaincompress" not in audiomix.build_graph(1, False, 0.5, True, 8.0, 1.5)


def test_the_graph_has_no_unfilled_placeholders(tmp_path, reel, song, voice):
    out = tmp_path / "out.mp4"
    mix(reel, out, music=song, duck=True, voices=[(voice, 1.0), (voice, 4.0)])
    assert out.exists()


def test_a_failed_mix_says_why(tmp_path, reel):
    with pytest.raises(RuntimeError, match="mixing the audio failed"):
        mix(reel, tmp_path / "out.mp4", music=tmp_path / "missing.mp3")


def test_the_soundtrack_is_cut_to_the_length_of_the_picture(tmp_path, reel, song):
    """A reel whose audio runs longer than its picture (as joined AAC pieces do) comes out as long as the picture."""
    long_audio = tmp_path / "long.mp4"
    ffmpeg("-i", str(reel), "-f", "lavfi", "-i", "sine=frequency=220:duration=9", "-map", "0:v", "-map", "1:a",
           "-c:v", "copy", "-c:a", "aac", str(long_audio))   # 8 s picture, 9 s sound
    out = tmp_path / "out.mp4"
    mix(long_audio, out, music=song)
    assert abs(audio_seconds(out) - 8.0) < 0.1


@pytest.mark.parametrize("seconds", ["0.3", "2"])
def test_a_short_reel_of_pure_silence_has_no_loudness_to_even_out(tmp_path, seconds):
    silent = tmp_path / "silent.mp4"
    ffmpeg("-f", "lavfi", "-i", f"color=c=blue:s=320x240:r=30:d={seconds}", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
           "-t", seconds, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-f", "mov", str(silent))
    mix(silent, tmp_path / "out.mp4", normalize=True)
    assert audio_seconds(tmp_path / "out.mp4") == pytest.approx(float(seconds), abs=0.05)
