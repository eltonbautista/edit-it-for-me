"""english.py: whether a text is in English, told by its everyday words."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import english  # noqa: E402


@pytest.mark.parametrize("text", [
    "So this is what I do when I have a new idea, and you can do the same thing.",
    "Hi, my name is Ana and I make videos about food.",
    # written talk, which has the fewest of them
    "Our community documents local markets, libraries and festivals. We photograph vendors after sunset, publish the "
    "material under a free licence, and schools around the world use it for education and research.",
    "YOU DON\u2019T NEED MORE TIME, YOU NEED A BETTER REASON TO START.",
])
def test_english_is_told_by_its_everyday_words(text):
    assert english.spoken(text.split())


@pytest.mark.parametrize("text", [
    # each with as many words as there are that English has too
    "Ik was in de stad en we hebben het over over de app gehad, maar dat is wat ik heb geleerd in die tijd.",
    "Das war am Anfang schwer, was man so an einem Tag will, will man auch in der Woche, also war ich so weit.",
    "On a eu des problèmes, mais on a continué, et on me disait que tout est possible si on a une idée.",
    "Hoy te voy a mostrar cómo he hecho mi negocio, y no me fue fácil, pero a mí me gusta.",
    "Ngayon ipapakita ko sa inyo kung paano ko naitayo ang negosyo ko sa loob ng tatlong buwan.",
    "Leo nitakuonyesha jinsi nilivyojenga biashara yangu kwa miezi mitatu.",
    "Dit is de app die ik heb gebouwd met Claude. De startup scene is hier echt booming, en what you see is what you get, "
    "zoals ze zeggen, dus je opent de browser en je klikt op settings.",
])
def test_no_other_language_is_taken_for_it(text):
    assert not english.spoken(text.split())


@pytest.mark.parametrize("text", ["", "Hello there", "I am here now", "- - - - - - - - - - - -"])
def test_a_few_words_do_not_tell(text):
    assert not english.spoken(text.split())
