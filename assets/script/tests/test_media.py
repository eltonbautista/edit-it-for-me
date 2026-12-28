import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import media  # noqa: E402

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


def ff(*args):
    subprocess.run(["ffmpeg", "-y", "-v", "error", *args], check=True, capture_output=True)


PICTURE = ["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=1"]
SOUND = ["-f", "lavfi", "-i", "sine=duration=1"]


@pytest.mark.parametrize("name, args", [
    *[(f"a.{ext}", PICTURE + SOUND) for ext in ("mp4", "mov", "m4v", "mkv", "avi", "mts")],
    ("a.webm", PICTURE + SOUND),
    *[(f"a.{ext}", SOUND) for ext in ("m4a", "mp3", "wav", "aiff", "flac", "ogg", "aac", "caf")],
])
def test_ordinary_video_and_sound_files_are_accepted(tmp_path, name, args):
    ff(*args, str(tmp_path / name))
    media.check(tmp_path, [(name, "here")])
    assert "audio" in media.streams(tmp_path / name)


@pytest.mark.parametrize("name, text", [
    ("song.m3u8", "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n{ts}\n#EXT-X-ENDLIST\n"),
    ("a.mp4", "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n{ts}\n#EXT-X-ENDLIST\n"),
    ("song.mp3", "ffconcat version 1.0\nfile l.ts\n"),
])
def test_a_playlist_under_any_name_is_refused(tmp_path, tmp_path_factory, name, text):
    """A playlist names other files, so it would get round the rule that the folder's files are the only ones read."""
    outside = tmp_path_factory.mktemp("elsewhere") / "private.ts"
    ff(*SOUND, "-c:a", "aac", "-f", "mpegts", str(outside))
    (tmp_path / "l.ts").symlink_to(outside)
    (tmp_path / name).write_text(text.format(ts=outside))
    with pytest.raises(SystemExit, match=f"here: {name} is not a video or sound file"):
        media.check(tmp_path, [(name, "here")])


def test_a_file_that_is_not_there_is_left_for_the_caller_to_report(tmp_path):
    media.check(tmp_path, [("gone.mp3", "here")])


def test_clips_a_cut_list_cannot_use_are_left_out_and_said_so(tmp_path):
    ff(*PICTURE, str(tmp_path / "good.mp4"))
    for name in (" lead.mp4", "#1.mp4"):
        shutil.copy(tmp_path / "good.mp4", tmp_path / name)
    ff(*SOUND, "-c:a", "libopus", str(tmp_path / "voice.webm"))
    (tmp_path / "half.mp4").write_bytes(b"not a video")
    said = []
    kept = media.playable(sorted(tmp_path.iterdir()), said.append)
    assert [path.name for path in kept] == ["good.mp4"]
    for name in (" lead.mp4", "#1.mp4", "voice.webm", "half.mp4"):
        assert any(f"left out {name}:" in message for message in said)
