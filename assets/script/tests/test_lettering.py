import sys
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_DIR))

import lettering  # noqa: E402

needs_emoji = pytest.mark.skipif(not Path(lettering.EMOJI).exists(), reason="there is no font with emoji here")

TEXTS = ["One", "Three tools I use every single day", "Supercalifragilisticexpialidocious", "x" * 100, "a b " * 25,
         "夜空の写真を撮る方法を教えます", "Привет, как дела", "🔥🔥🔥 so hot 🔥", "", "   ", "₱1,500 → ₹900 ✓", "\u0301" * 40]


@pytest.mark.parametrize("text", TEXTS)
@pytest.mark.parametrize("width, height, most, lines", [(600, 300, 90, 2), (200, 40, 40, 1), (90, 500, 60, 5), (30, 30, 80, 3)])
def test_a_text_is_never_larger_than_its_space(text, width, height, most, lines):
    block = lettering.fit(text, "heavy", width, height, most, lines)
    assert 0 < block.size <= most and 1 <= len(block.lines) <= lines
    assert block.height <= height + 1
    # one letter has to stay, however narrow the space
    assert block.width <= width + 1 or all(len(line) <= 2 for line in block.lines)


def test_it_is_as_large_as_it_can_be_and_its_lines_are_about_as_long():
    block = lettering.fit("Three tools I use every single day", "heavy", 600, 300, 90, 2)
    assert block.lines == ("Three tools I use", "every single day") and block.size > 60
    assert lettering.fit("One", "heavy", 600, 300, 90, 2).size == 90


def test_what_does_not_fit_even_when_small_is_cut_short():
    block = lettering.fit("word " * 60, "bold", 300, 100, 40, 2)
    assert len(block.lines) == 2 and block.lines[-1].endswith("…") and not block.lines[0].endswith("…")


def test_a_script_without_spaces_is_broken_between_its_letters():
    block = lettering.fit("夜空の写真を撮る方法を教えます", "heavy", 600, 300, 90, 2)
    assert "".join(block.lines) == "夜空の写真を撮る方法を教えます" and len(block.lines) == 2


@needs_emoji
def test_emoji_are_pictures_in_the_line():
    image = Image.new("RGBA", (400, 100))
    lettering.face("a🔥b").write(image, 0, 70, "a🔥b", 60, "white")
    colours = np.asarray(image).astype(int)
    orange = (colours[:, :, 0] > 200) & (colours[:, :, 2] < 90) & (colours[:, :, 3] > 200)
    xs = np.flatnonzero(orange.any(axis=0))
    ys = np.flatnonzero(orange.any(axis=1))
    letter = lettering.face("a").length("a", 60)
    assert letter - 2 < xs.min() and xs.max() < letter + 1.2 * 60 + 2     # between the letters,
    assert 20 < (ys.min() + ys.max()) / 2 < 75                            # and as high as they are


@needs_emoji
def test_of_joined_emoji_there_is_one_and_what_only_changes_another_is_not_drawn():
    one = lettering.face("👨").length("👨", 100)
    for same in ("👨‍💻", "👨🏽", "👨️"):
        assert lettering.face(same).length(same, 100) == one
    assert lettering.has_emoji("so 🔥") and not lettering.has_emoji("so hot ™ 100% → ✓")
    assert lettering.fit("🇵🇭", "bold", 100, 100, 50).width == 0       # two letters to this font, not a flag


def test_without_a_font_for_emoji_there_are_none(monkeypatch):
    monkeypatch.setattr(lettering, "EMOJI", "/nowhere.ttc")
    lettering.emoji.cache_clear()
    try:
        assert not lettering.has_emoji("so 🔥")
        lettering.fit("so 🔥", "bold", 100, 100, 50)
    finally:
        monkeypatch.undo()
        lettering.emoji.cache_clear()
