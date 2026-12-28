import shutil
import sys
from pathlib import Path

import numpy as np
import pytest

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import applevision  # noqa: E402
import background  # noqa: E402
import models  # noqa: E402
from test_background import write  # noqa: E402

pytestmark = [pytest.mark.skipif(not applevision.available(), reason="needs macOS and pyobjc-framework-Vision"),
              pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")]


@pytest.fixture(scope="module")
def astronaut() -> np.ndarray:
    """A public-domain portrait, 512 x 512: someone in front of a flag and a model of a spacecraft."""
    return pytest.importorskip("skimage.data").astronaut()


def test_it_cuts_a_real_person_out(astronaut):
    found = applevision.watch()(astronaut)
    height, width = found.shape
    at = lambda x, y: float(found[round(y / 512 * (height - 1)), round(x / 512 * (width - 1))])
    assert min(at(225, 130), at(225, 60), at(200, 400), at(90, 300)) > 0.9     # face, hair, suit and arm
    assert max(at(20, 20), at(400, 40), at(500, 200)) < 0.1                    # the flag, the wall, the spacecraft


def test_it_finds_nobody_where_there_is_nobody():
    assert applevision.watch()(np.full((120, 90, 3), 90, np.uint8)).max() < 0.5


def test_it_is_the_one_used_where_there_is_one(tmp_path, astronaut, monkeypatch):
    monkeypatch.setattr(background, "_predict", lambda rgb: pytest.fail("the other model was asked"))
    monkeypatch.setattr(models, "fetch", lambda name: pytest.fail("a model was downloaded"))
    background.prepare()
    src = write(tmp_path / "a.mp4", [astronaut] * 3)
    cut, unfound = background.cutout([(src, 0, 3)], 30, tmp_path / "c", lambda m: None)
    left, top, right, bottom = cut.box(src)
    assert not unfound and left < 0.25 and top < 0.1 and right > 0.75 and bottom > 0.97
