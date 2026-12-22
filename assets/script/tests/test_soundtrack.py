import shutil
import subprocess
import sys
import wave
from pathlib import Path

import numpy as np
import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

from render import Shot  # noqa: E402
from soundtrack import RATE, assemble, clip_sound  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")

SPF = 1600   # samples in one frame at 30 fps


def ff(*args):
    subprocess.run(["ffmpeg", "-y", "-v", "error", *args], check=True, capture_output=True)


def samples(pcm: Path) -> np.ndarray:
    return np.fromfile(pcm, np.int16).reshape(-1, 2)


def assembled(tmp_path: Path, shots, sounds) -> np.ndarray:
    output = tmp_path / "sound.wav"
    assemble(shots, 30, sounds, output)
    with wave.open(str(output)) as w:
        assert (w.getframerate(), w.getnchannels(), w.getsampwidth()) == (RATE, 2, 2)
        return np.frombuffer(w.readframes(w.getnframes()), np.int16).reshape(-1, 2)


@pytest.fixture
def tone(tmp_path) -> Path:
    """Two seconds of a 200 Hz tone, already decoded: 240 samples to a cycle."""
    path = tmp_path / "tone.pcm"
    wave_ = (8000 * np.sin(2 * np.pi * 200 * np.arange(2 * RATE) / RATE)).astype(np.int16)
    np.repeat(wave_[:, None], 2, axis=1).tofile(path)
    return path


def test_a_clip_is_decoded_to_48k_stereo_once(tmp_path):
    source = tmp_path / "a.mp4"
    ff("-f", "lavfi", "-i", "color=s=64x64:r=30:d=2", "-f", "lavfi", "-i", "sine=frequency=200:sample_rate=22050:duration=2",
       "-c:v", "libx264", "-pix_fmt", "yuv420p", str(source))

    first = clip_sound(source, tmp_path / "cache")
    made = first.stat().st_mtime_ns

    assert abs(len(samples(first)) - 2 * RATE) < 0.05 * RATE
    assert clip_sound(source, tmp_path / "cache") == first
    assert first.stat().st_mtime_ns == made


def test_a_clip_without_sound_is_silent_for_its_length(tmp_path):
    source = tmp_path / "mute.mp4"
    ff("-f", "lavfi", "-i", "color=s=64x64:r=30:d=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(source))

    pcm = clip_sound(source, tmp_path / "cache")
    sound = assembled(tmp_path, [Shot(source, 0, 30), Shot(source, 45, 9)], {source: pcm})

    assert pcm.stat().st_size == 0
    assert len(sound) == 39 * SPF and not sound.any()


@pytest.mark.parametrize("suffix", ["mp4", "mkv"])
def test_sound_that_starts_late_stays_in_step(tmp_path, suffix):
    source = tmp_path / f"late.{suffix}"
    ff("-f", "lavfi", "-i", "color=s=64x64:r=30:d=3", "-itsoffset", "0.5", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
       "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(source))

    sound = samples(clip_sound(source, tmp_path / "cache"))[:, 0]

    heard = np.argmax(np.abs(sound.astype(int)) > 1000) / RATE
    assert heard == pytest.approx(0.5, abs=0.01)


def test_each_shot_takes_its_own_part_of_the_sound_and_runs_silent_past_the_end(tmp_path):
    pcm = tmp_path / "count.pcm"
    source = Path("a.mp4")
    ramp = (np.arange(30 * SPF) % 30000).astype(np.int16)
    np.repeat(ramp[:, None], 2, axis=1).tofile(pcm)

    sound = assembled(tmp_path, [Shot(source, 3, 6), Shot(source, 27, 6)], {source: pcm})

    assert len(sound) == 12 * SPF
    assert sound[1000, 0] == ramp[3 * SPF + 1000]
    assert sound[6 * SPF + 1000, 0] == ramp[27 * SPF + 1000]
    assert not sound[9 * SPF:].any()


def test_joins_do_not_click(tmp_path, tone):
    source = Path("a.mp4")
    # 1600 samples are 6 2/3 cycles, so the second piece starts at a different point of the wave
    sound = assembled(tmp_path, [Shot(source, 0, 10), Shot(source, 20, 10)], {source: tone})[:, 0].astype(int)

    join = 10 * SPF
    inside = np.abs(np.diff(sound[1000:5000])).max()
    assert np.abs(np.diff(sound[join - 300:join + 300])).max() <= inside
    assert np.abs(sound[join - 2:join + 2]).max() < 100


def test_footage_that_carries_on_is_left_untouched(tmp_path, tone):
    source = Path("a.mp4")

    sound = assembled(tmp_path, [Shot(source, 0, 10), Shot(source, 10, 10)], {source: tone})

    assert np.array_equal(sound, samples(tone)[:20 * SPF])
