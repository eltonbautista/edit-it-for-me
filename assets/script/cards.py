"""
cards.py - graphics made of a few words: a number, a list, a quote, a chat.

A card is {"look": ..., "lines": [...]} on a B-roll layer in layers.json, written by popups.py, Claude or the app.
"""
from typing import Optional

LOOKS = ("number", "words", "list", "versus", "steps", "quote", "chat", "search", "emoji")
MAX_LINES = 8
MAX_CHARS = 100   # of a line


def problem(card: object) -> Optional[str]:
    """What is wrong with a card, or None. cardProblem in src/store/parse.ts refuses the same ones."""
    if not isinstance(card, dict):
        return '"card" must be an object, or null'
    if card.get("look") not in LOOKS:
        return f'"look" of "card" must be one of {", ".join(LOOKS)}'
    lines = card.get("lines")
    if not (isinstance(lines, list) and 0 < len(lines) <= MAX_LINES
            and all(isinstance(line, str) and len(line) <= MAX_CHARS for line in lines)
            and any(line.strip() for line in lines)):
        return f'"lines" of "card" must be 1 to {MAX_LINES} lines of at most {MAX_CHARS} characters, not all empty'
    return None
