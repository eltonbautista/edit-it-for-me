import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import beats  # noqa: E402

needs_ffmpeg = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


def click_track(period: float, first: float, seconds: float = 30.0, sr: int = beats.SAMPLE_RATE) -> np.ndarray:
    """Quiet noise with a short loud burst at first, first + period, ..."""
    rng = np.random.default_rng(1)
    samples = (rng.standard_normal(int(seconds * sr)) * 0.02).astype(np.float32)
    t = first
    while t < seconds - 0.1:
        i = int(t * sr)
        samples[i:i + int(0.03 * sr)] += 0.8
        t += period
    return samples


@pytest.mark.parametrize("period,first", [(0.94, 0.25), (0.6, 0.1), (0.75, 0.4), (1.0, 0.33)])
def test_finds_the_period_and_first_beat_of_a_click_track(period, first):
    grid = beats.find_grid(beats.onset_curve(click_track(period, first)))
    assert grid is not None and grid.clear
    assert grid.period == pytest.approx(period, abs=0.003)
    off = (grid.phase - first + period / 2) % period - period / 2   # compare around the wrap
    assert abs(off) < 0.015


def test_a_quick_pulse_gets_a_grid_on_every_other_click_not_a_cut_every_half_second():
    grid = beats.find_grid(beats.onset_curve(click_track(0.5, 0.1)))
    assert grid is not None and grid.clear
    assert grid.period == pytest.approx(1.0, abs=0.004)
    off = (grid.phase - 0.1 + 0.25) % 0.5 - 0.25   # on a click either way
    assert abs(off) < 0.015


def test_noise_alone_has_no_clear_beat():
    rng = np.random.default_rng(2)
    noise = (rng.standard_normal(30 * beats.SAMPLE_RATE) * 0.1).astype(np.float32)
    grid = beats.find_grid(beats.onset_curve(noise))
    assert grid is None or not grid.clear


def test_silence_and_too_short_audio_have_no_grid():
    assert beats.find_grid(beats.onset_curve(np.zeros(30 * beats.SAMPLE_RATE, dtype=np.float32))) is None
    assert beats.find_grid(beats.onset_curve(np.zeros(100, dtype=np.float32))) is None


@needs_ffmpeg
def test_analyze_reads_a_song_file_from_an_offset(tmp_path):
    wav = tmp_path / "song.wav"
    samples = click_track(0.8, 0.2, seconds=30)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "f32le", "-ar", str(beats.SAMPLE_RATE), "-ac", "1",
                    "-i", "-", str(wav)], input=samples.tobytes(), check=True)
    grid = beats.analyze(wav, start=5.3, seconds=20)
    assert grid is not None and grid.clear
    assert grid.period == pytest.approx(0.8, abs=0.003)
    # beats are at 0.2 + 0.8k; from 5.3 the first is at 5.8 (k = 7), so the phase is 0.5
    assert grid.phase == pytest.approx(0.5, abs=0.02)


# ---------------------------------------------------------------- snapping

def test_each_cut_ends_on_a_beat():
    out = beats.snap_lengths([4.7, 5.6, 3.7], period=0.94, fps=30)
    ends = np.cumsum(out)
    beats_at = ends / 0.94
    assert all(abs(b - round(b)) < 0.02 for b in beats_at)   # within a frame of a beat
    assert [round(b) for b in beats_at] == [5, 11, 15]


def test_snapping_does_not_accumulate_error_across_cuts():
    lengths = [3.1] * 12   # each one 0.1 s off the beat grid in a different direction
    out = beats.snap_lengths(lengths, period=0.94, fps=30)
    total = sum(out)
    assert total == pytest.approx(round(sum(lengths) / 0.94) * 0.94, abs=1 / 30)


def test_a_cut_is_never_shorter_than_one_beat():
    out = beats.snap_lengths([0.1, 0.2], period=0.94, fps=30)
    assert all(length >= 0.94 - 1 / 30 for length in out)


def test_lengths_are_whole_frames():
    for length in beats.snap_lengths([4.7, 5.6, 3.7, 2.2], period=0.94, fps=30):
        assert length * 30 == pytest.approx(round(length * 30), abs=1e-6)


def test_a_cut_is_not_stretched_past_the_footage_it_has():
    # 5.6 s asked for takes 6 beats (5.64 s) normally, but only 5.2 s of footage is left
    out = beats.snap_lengths([5.6], period=0.94, fps=30, max_lengths=[5.2])
    assert out[0] == pytest.approx(5 * 0.94, abs=1 / 30)   # 6 beats (5.64 s) would not fit in 5.2 s


def test_bad_arguments_are_refused():
    with pytest.raises(ValueError):
        beats.snap_lengths([1.0], period=0, fps=30)


# ---- manual cut times: the user says where in the song each cut ends

def test_manual_cuts_end_exactly_at_the_song_times_given():
    out = beats.manual_lengths([4.0, 4.0, 4.0], [12.0, 20.5], music_from=8.0, fps=30)
    assert out == [pytest.approx(4.0), pytest.approx(8.5), 4.0]          # the last cut keeps its written length


def test_manual_boundaries_are_whole_frames_without_drift():
    out = beats.manual_lengths([1, 1, 1], [0.5, 1.01, 1.52], music_from=0.0, fps=30)
    assert sum(out) == pytest.approx(1.52, abs=1 / 60)
    assert all(round(x * 30) == pytest.approx(x * 30) for x in out)


def test_a_time_for_every_cut_also_sets_where_the_reel_ends():
    assert beats.manual_lengths([4.0, 4.0], [2.0, 9.0], 0.0, 30) == [pytest.approx(2.0), pytest.approx(7.0)]


def test_more_times_than_cuts_is_refused():
    with pytest.raises(ValueError, match="3 cut times but only 2 cuts"):
        beats.manual_lengths([4.0, 4.0], [1.0, 2.0, 3.0], 0.0, 30)


def test_times_out_of_order_or_too_close_are_refused_by_number():
    with pytest.raises(ValueError, match="Cut time 2"):
        beats.manual_lengths([4.0, 4.0, 4.0], [5.0, 4.0], 0.0, 30)
    with pytest.raises(ValueError, match="Cut time 1"):
        beats.manual_lengths([4.0, 4.0], [8.1], music_from=8.0, fps=30)


def test_a_cut_longer_than_its_footage_is_refused_with_both_numbers():
    with pytest.raises(ValueError, match=r"Cut 1 would run 9\.00 s .* only has 4\.00 s"):
        beats.manual_lengths([4.0, 4.0], [9.0], 0.0, 30, max_lengths=[4.0, None])
