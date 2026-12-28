"""
english.py - the small words of English: those that say nothing by themselves, and whether a text is in English.

Whisper names a clip's language by the sound of its first half minute, and takes English with an accent for the language
the accent is from. The words it writes down are English all the same, so here it is told by those.
"""
from typing import FrozenSet, Sequence

ENOUGH = 10      # words to tell a language by
SHARE = 1 / 6    # of them are everyday words of English alone, at least: a third is usual, and next to none in others
ROUND_A_WORD = "\"'\u201c\u201d\u2018\u2019\u00ab\u00bb()[]{}*_~<>-\u2013\u2014\u00bf\u00a1.,;:!?\u2026 "


def words_in(text: str) -> FrozenSet[str]:
    return frozenset(text.split())


DETERMINERS = words_in("a an the my your his her its our their this that these those some any every each no all")
PRONOUNS = words_in("i you he she it we they there")
QUESTIONS = words_in("what why how when where who which whether can could should would is are do does did will")
# What follows one of these is something else than what came before it.
STOPPERS = PRONOUNS | QUESTIONS | words_in("""
    me him them us whom that if because cause so but or and nor than then as while until unless although though since
    before after about into onto through by with without within for from to at on over under between among against during
    across behind beside beyond toward towards inside outside above below despite except via of in
    am was were be been being have has had having may might must shall isn't aren't wasn't weren't don't doesn't didn't
    haven't hasn't hadn't won't wouldn't can't cannot couldn't shouldn't i'm i've i'll i'd you're you've you'll you'd he's
    she's it's we're we've we'll they're they've they'll that's there's what's who's here's let's not never just also too
    only even still yet already again now here gonna wanna gotta instead rather versus vs per plus""")
# Words that say nothing by themselves.
EMPTY = STOPPERS | DETERMINERS | words_in("""
    up out off down back away around really very quite pretty like well okay ok yeah yes nope oh um uh hmm hey yo dude man
    bro guy guys folks thing things stuff lot lots kind sort bit way ways one ones someone somebody something anything
    everything nothing everyone everybody nobody anyone get gets got getting go goes going gone went make makes made making
    take takes took taken taking put puts say says said saying tell tells told telling know knows knew known think thinks
    thought thinking want wants wanted need needs needed let lets use uses used using see sees saw seen seeing look looks
    looked looking come comes came coming give gives gave given giving keep keeps kept keeping try tries tried trying start
    starts started starting feel feels felt find finds found mean means meant happen happens happened show shows showed
    showing ask asks asked asking work works worked working seem seems turns turned call called much many more most less
    least few other others another such able sure today yesterday tomorrow tonight ago later soon always often sometimes
    maybe perhaps else either both enough whole entire next last first second third time times right single literal""")

# Other languages have these too, whatever they mean there: "was", "on", "me", "so".
SHARED = words_in("""
    a an am i in is was will so on at me he no do we as of or for her all over under had has by if but to also even like up
    man dude bro guys guy folks let hey yo oh um uh hmm ok okay yeah per versus vs bit sort kind one more here now still back
    via plus single literal last next second start may than seen quite not such""")


def plain(word: str) -> str:
    """A word in small letters, without the punctuation round it."""
    return word.strip(ROUND_A_WORD).lower().replace("\u2019", "'")


def spoken(words: Sequence[str]) -> bool:
    """Whether some words are English."""
    said = [word for word in map(plain, words) if any(ch.isalpha() for ch in word)]
    return len(said) >= ENOUGH and sum(word in EMPTY - SHARED for word in said) >= SHARE * len(said)
