"""
ideas.py - what could be put on screen for what is said: a number, a list that grows, a comparison, something asked or
looked for, a quote, a thing there is an emoji of, a few words that matter, and the user's own pictures by their names.

These are rules over the words of a transcript, for English; in any other language only written numbers and pictures are
found. The same words always give the same ideas. popups.py picks from them, by how strong each one is.
"""
import re
import unicodedata
from dataclasses import dataclass, replace
from pathlib import PurePosixPath
from typing import Dict, FrozenSet, List, Mapping, Optional, Sequence, Set, Tuple

import cards
import english
from captions import SENTENCE_ENDS
from english import DETERMINERS, EMPTY, PRONOUNS, QUESTIONS, STOPPERS, words_in

PAUSE = 0.8             # seconds of silence that end a sentence
BREATH = 0.25           # and that are there when someone else begins to speak
SENTENCE = 40           # words in one, at most
NEAR = 30.0             # seconds from "three things" to the first of them, at most
SOON = 3.0              # and when it comes this soon, it is one list from "three things" on
APART = 90.0            # and from one of them to the next
SAID = 16               # words of what someone said, or asked, at most
MOST = 5                # words of one thing in a list
TITLE = 24              # letters of what is said before a list, at most, to be its title

# not like "really"
LY_WORDS = words_in("family early daily weekly monthly friendly supply reply july italy assembly fly ugly holy")
# These say something of what comes after them, so no phrase ends with one; and nobody is one by being named in it.
DESCRIBING = words_in("""good bad great nice best worst better worse big small little huge new old cool hard easy
    different same exact real public private free crazy high low long short wrong full own hairy""")
PEOPLE = words_in("people person")
CALENDAR = words_in("""monday tuesday wednesday thursday friday saturday sunday january february march april may june july
    august september october november december""")
NEGATIONS = words_in("""not no never don't doesn't didn't isn't aren't wasn't weren't can't cannot won't wouldn't without
    ain't""")
SWEARING = re.compile(r".*(fuck|shit).*|(.+-)?ass(es|hole|holes)?|bitch(es)?|bastards?|(god)?damn(ed)?|dicks?|crap(py)?")
FILLERS = words_in("um uh hmm like literally basically actually honestly just")   # left out of what goes on a card
ABBREVIATIONS = words_in("mr mrs ms dr st vs no prof sr jr inc ltd approx")   # a stop after one of these ends no sentence
INITIALS = re.compile(r"(?:[^\W\d_]\.){2,}")

UNITS = {word: n for n, word in enumerate("""zero one two three four five six seven eight nine ten eleven twelve thirteen
    fourteen fifteen sixteen seventeen eighteen nineteen""".split())}
TENS = {word: 10 * n for n, word in enumerate("twenty thirty forty fifty sixty seventy eighty ninety".split(), 2)}
SCALES = {"hundred": 100, "thousand": 1000, "million": 10 ** 6, "billion": 10 ** 9, "trillion": 10 ** 12}
SHORT_SCALES = {"k": 1000, "m": 10 ** 6, "b": 10 ** 9}
WRITTEN = re.compile(r"([$€£]?)(\d{1,3}(?:,\d{3})+|\d{1,15})(\.\d+)?([%xkmb+]?)")
ANYWHERE = re.compile(r"[$€£]?\d[\d.,]*[%€$£]?")   # a written number, in any language
MONEY = {"dollars": "$", "dollar": "$", "bucks": "$", "euros": "€", "euro": "€"}
COMPARED = words_in("more less faster slower better worse bigger smaller larger cheaper higher longer easier harder stronger")
CLOCK = words_in("am pm a.m p.m a.m. p.m. o'clock")
SPANS = words_in("day week month year hour minute second")
COUNTED = SPANS | words_in("step part level rule lesson tip phase round episode chapter stage age season")   # "day three"
HYPHENED = SPANS | words_in("step part star figure dollar person mile page point pound")                    # "thirty-day"
NOT_A_COUNT = words_in("number no version v figure route highway room gate channel page section series model")   # "page 5"
PLURALS = words_in("people men women children feet teeth mice")
LEADS = words_in("in a an per of last this every each off from")   # may begin what some money or a percentage is of

RANKS = {word: n for n, words in enumerate(("finally lastly last", "first firstly", "second secondly", "third thirdly",
                                            "fourth", "fifth", "sixth", "seventh")) for word in words.split()}
RANKED = words_in("one thing step reason rule tip way mistake part habit lesson")   # "the first one", "step two"
AI = words_in("ai chatgpt gpt claude gemini copilot grok perplexity siri alexa chatbot bot llm")
ASKING = words_in("ask asks asked asking tell tells told telling prompt prompted")
LETTING = words_in("have had having get got getting let letting make")
VERBS = words_in("""is are was were am has have had do does did will would can could should may might must isn't aren't
    wasn't weren't hasn't haven't don't doesn't didn't won't can't""")
LINKS = words_in("to in on at with for of about from into")
AND_SO_ON = words_in("more stuff things everything whatever etc others on")   # the last "thing" of a list that is none

# in a picture's name, words that don't say what it is of
NAMELESS = DETERMINERS | words_in("""img image images pic pics picture pictures photo photos screenshot screenshots screen shot
    capture logo icon final new copy edit edited export v version dsc dscn pxl mvimg untitled scan png jpg jpeg webp at am
    pm whatsapp thumbnail graphic of and for with in on to""")

# Things people talk about, and how they feel, by the emoji for them: each word once, one of them ("baby", not "babies").
# Words that mostly mean something else are left out: "watch this", "nail it", "bear with me".
SIGNS = """
    💰 money income revenue profit salary wealth budget
    💵 cash paycheck
    💳 debt payment subscription credit
    💸 expense spending
    🏦 bank finance loan savings
    📈 growth sales stocks
    📉 loss recession inflation crash
    🧾 invoice receipt tax
    🪙 crypto bitcoin gold coin
    🏷️ price discount sale
    💎 diamond luxury jewelry
    📱 phone iphone smartphone app
    💻 laptop computer software programming developer programmer code coding
    🖥️ screen monitor desktop
    ⌨️ keyboard
    🖨️ printer
    🌐 internet website domain
    📡 wifi signal
    ☁️ cloud
    🗄️ database server
    📁 folder file
    🔗 link
    🔌 charger plug
    🔋 battery
    ⚡ electricity energy
    🕹️ joystick
    🎮 game gaming
    📧 email inbox newsletter
    💬 comment message dm
    🗣️ voice speech conversation language
    📞 call
    🔔 notification
    🤖 ai robot bot chatbot automation
    🧠 brain memory psychology mindset neuroplasticity
    💡 idea inspiration light lighting lamp
    🧩 puzzle solution
    ⚙️ system engine machine
    🔁 loop routine
    🎯 goal
    🚀 startup rocket launch
    🏭 factory manufacturing manufacturer
    🏗️ construction
    📦 package shipping product box
    🚚 delivery truck supplier
    🏢 office company corporation headquarters
    💼 job business career entrepreneurship
    👔 boss manager ceo
    🤝 deal partnership negotiation
    📋 list
    📌 pin
    🖊️ pen signature
    📢 announcement advertising advertisement marketing
    📰 news newspaper headline article
    ⚖️ lawyer law court lawsuit judge
    🏛️ government museum politics
    🗳️ election vote
    👮 police cop
    ⛓️ prison jail
    🕵️ hacker detective spy
    🔒 password security privacy
    🔑 key
    ☂️ insurance umbrella
    🎖️ army soldier military
    🎓 college university degree student freshman
    🏫 school classroom teacher
    📚 book library
    📖 story chapter
    📝 script essay paperwork homework
    📄 document contract resume
    📅 calendar schedule deadline
    ⏰ alarm
    ⏱️ timer stopwatch
    ⏳ patience
    🔮 future prediction
    📜 history
    🏠 house home apartment rent mortgage
    🛏️ bed bedroom
    🛋️ couch sofa furniture
    🪑 chair
    🪞 mirror
    🚿 shower
    🛁 bath
    🚽 toilet bathroom
    🧹 cleaning
    🧺 laundry
    🧼 soap
    🗑️ trash garbage
    🪴 plant garden
    🚪 garage door
    🏘️ neighborhood neighbor
    🏙️ city downtown
    🏪 store
    🛍️ mall
    🛒 shopping groceries supermarket market
    🏨 hotel
    ⛪ church
    🏰 castle
    🌉 bridge
    🛣️ highway road
    🚦 traffic
    🚗 car
    🚕 taxi uber
    🚌 bus
    🚲 bike bicycle
    🏍️ motorcycle motorbike
    ⛽ gas fuel
    🚢 ship
    ⛵ boat sailing
    🚁 helicopter
    ✈️ flight plane airplane travel airport
    🧳 suitcase luggage trip
    🛂 passport visa
    🏝️ vacation beach island holiday
    🏕️ camping
    🌍 world planet africa europe
    🌎 america
    🌏 asia
    🗺️ map roadmap
    ☕ coffee cafe
    🍵 tea
    💧 water
    🥛 milk
    🧃 juice
    🥤 soda
    🍺 beer
    🍷 wine
    🍸 alcohol cocktail bar
    🍽️ food meal dinner restaurant
    🥪 lunch sandwich
    🍳 breakfast egg cooking kitchen recipe
    🍞 bread bakery
    🧀 cheese
    🥩 steak meat beef protein
    🍚 rice
    🍜 soup ramen noodle
    🍝 pasta spaghetti
    🍣 sushi
    🌮 taco
    🍕 pizza
    🍔 burger
    🍟 fries
    🥗 diet salad nutrition
    🥦 vegetable broccoli
    🥕 carrot
    🥑 avocado
    🍅 tomato
    🥔 potato
    🍎 fruit
    🍌 banana
    🍓 strawberry
    🍋 lemon
    🧂 salt
    🍬 candy sugar
    🍫 chocolate
    🍪 cookie
    🍰 cake dessert
    🍩 donut
    💊 medicine pill drug vitamin
    🩺 doctor health nurse
    🏥 hospital
    🚑 ambulance accident
    💉 vaccine injection
    🩸 blood
    🩹 injury wound
    🤒 sick illness disease
    🤧 flu allergy
    🦠 virus bacteria infection germ
    😷 mask pandemic
    🧬 dna gene genetics
    🦴 bone
    🦷 dentist tooth teeth
    👂 ear
    💪 muscle strength
    🏋️ gym workout exercise fitness
    🏃 marathon runner
    🧘 yoga meditation
    🏊 swimming pool
    🚴 cycling
    🥾 hiking
    🏄 surfing
    ⛷️ skiing
    🥊 boxing
    🎾 tennis
    ⚾ baseball
    🏐 volleyball
    ⛳ golf
    🎳 bowling
    ♟️ chess strategy
    🎣 fishing
    😴 sleep tired exhausted
    😱 fear scared terrified
    😬 embarrassment embarrassed shame awkward nervous
    😵 burnout stress stressed overwhelmed
    😰 anxiety anxious
    😊 happy happiness
    🤩 excited excitement
    😢 sad sadness
    😭 crying
    😡 angry anger
    🥱 bored boring
    😕 confused confusing
    😔 lonely loneliness
    😞 depression depressed
    🤯 insane
    😎 confidence confident
    😂 joke meme funny
    🙏 grateful gratitude
    ❤️ heart relationship dating
    💔 breakup divorce heartbreak
    💍 wedding marriage
    👶 baby kid
    👪 family parent
    👩 mom mother wife
    👨 dad father husband
    👵 grandma grandmother
    👴 grandpa grandfather
    👧 daughter
    👦 son
    👫 friend couple friendship
    👑 king queen
    🥷 ninja
    👻 ghost
    👽 alien
    🐾 pet animal
    🐶 dog puppy
    🐱 cat
    🐄 cow cattle
    🐔 chicken hen
    🐖 pig
    🐑 sheep
    🐎 horse
    🐰 rabbit
    🐟 fish
    🦈 shark
    🐢 turtle
    🐍 snake
    🐦 bird
    🐝 bee honey
    🦋 butterfly
    🕷️ spider
    🐛 bug insect
    🦁 lion
    🐯 tiger
    🐘 elephant
    🐒 monkey
    🦖 dinosaur
    📷 camera photo photography photographer
    🎬 movie film video
    ✂️ editing scissors
    🎤 microphone mic podcast interview
    🎧 headphone audio
    🎵 music song
    🎸 guitar
    🎹 piano
    💃 dance dancing dancer
    🎭 theater actor acting
    🎟️ ticket
    📺 tv television youtube netflix
    📻 radio
    🏆 trophy winner award competition
    🥇 medal champion
    ⚽ soccer
    🏈 football
    🏀 basketball
    🎁 gift
    🎂 birthday
    🎉 party celebration
    🎄 christmas
    🎃 halloween
    🔥 fire
    💥 explosion
    🧊 ice
    🛠️ tool workflow
    🔧 repair mechanic
    🔨 hammer
    🧪 experiment chemistry
    🔬 research science scientist
    🔭 space telescope
    📊 data spreadsheet statistic analytics
    🧮 math calculator
    ⭐ review rating star
    🌱 habit
    🌳 tree nature forest park
    🌸 flower
    🌾 farm farmer farming
    🏔️ mountain
    🌋 volcano
    🌵 desert
    🌊 ocean sea wave
    ☀️ sun sunlight sunshine summer
    🌅 sunrise
    🌇 sunset
    🌙 moon night midnight
    🌧️ rain
    ⛈️ storm
    🌈 rainbow
    💨 wind
    ❄️ snow winter
    🍂 autumn
    🚨 emergency warning
    ⚠️ danger problem
    ❌ mistake failure
    ✅ checklist
    ❓ question
    🤫 secret
    🪤 trap
    🪄 magic
    👀 view viewer attention
    👥 user team follower audience employee customer client subscriber community
    👕 clothes clothing shirt hoodie
    🧥 jacket coat
    👖 jeans pants
    👗 dress fashion
    🧢 hat
    👓 glasses
    👜 handbag purse
    🎒 backpack
    👟 shoe sneaker
    💄 makeup lipstick
    💇 haircut hairdresser barber
    🧴 skincare lotion sunscreen
    🎨 design designer art artist
    ✍️ writer copywriting writing
    🎲 risk luck gambling
    """
EMOJI: Dict[str, str] = {word: line.split()[0] for line in SIGNS.strip().splitlines() for word in line.split()[1:]}


@dataclass(frozen=True)
class Idea:
    kind: str                               # a look of cards.LOOKS, or "picture"
    strength: float
    shows: Tuple[Tuple[float, dict], ...]   # what comes up, and when: {"card": {...}} or {"media": a picture's name}
    until: float                            # the end of the words it is made from
    about: FrozenSet[str]                   # the words that say what it is about, to tell when it would be shown twice


@dataclass(frozen=True)
class Token:
    text: str      # a word without the punctuation round it
    plain: str     # in small letters
    start: float
    end: float
    stop: str      # the punctuation after it
    opens: bool    # after a quotation mark
    closes: bool   # before one


# ---------------------------------------------------------------- words and sentences

def _ends(word: Mapping, after: Mapping) -> bool:
    """Whether a sentence ends with this word."""
    text = word["text"].rstrip("\"'\u201d\u2019)]")
    if not text.endswith(SENTENCE_ENDS + ("…",)):
        return False
    if text.endswith(".") and not text.endswith(".."):
        if text[:-1].lower() in ABBREVIATIONS or after["text"].lstrip("\"'\u201c\u2018([")[:1].islower():
            return False   # "Dr. Jones", "U.S. customs"
    return True


def sentences(words: Sequence[dict]) -> List[List[dict]]:
    """
    What is said, a sentence at a time: one ends at its stop, at a pause, when someone else speaks, or after very many
    words. Who speaks is found from the sound, and sometimes changes by mistake in the middle of a phrase.
    """
    out: List[List[dict]] = []
    for word in words:
        last = out[-1][-1] if out else None
        silence = word["start"] - last["end"] if last else 0.0
        if (last is None or _ends(last, word) or silence > PAUSE or len(out[-1]) >= SENTENCE
                or (word.get("speaker") != last.get("speaker")
                    and (silence >= BREATH or not last["text"][-1:].isalnum()))):
            out.append([])
        out[-1].append(word)
    return out


def _tokens(sentence: Sequence[dict]) -> List[Token]:
    """The words of a sentence. One of only punctuation is part of the word before."""
    out: List[Token] = []
    for word in sentence:
        body = word["text"].lstrip("\"'\u201c\u201e\u00ab\u2018([{*_~<-\u2013\u2014\u00bf\u00a1.,;:!?…")
        before = word["text"][:len(word["text"]) - len(body)]
        initials = INITIALS.match(body)
        text = initials.group() if initials else body.rstrip("\"'\u201d\u201c\u00bb\u2019)]}*_~>-\u2013\u2014.,;:!?…")
        after = body[len(text):]
        if any(ch.isalnum() for ch in text):
            out.append(Token(text, text.lower().replace("\u2019", "'"), word["start"], word["end"],
                             "".join(ch for ch in after if ch in ".,;:!?…\u2013\u2014"),
                             any(ch in before for ch in "\"\u201c\u201e\u00ab"),
                             any(ch in after for ch in "\"\u201d\u201c\u00bb")))
        elif out:
            last = out[-1]
            out[-1] = Token(last.text, last.plain, last.start, last.end, last.stop + word["text"].strip("\"'"),
                            last.opens, last.closes)
    return out


def _swears(token: Token) -> bool:
    return SWEARING.fullmatch(token.plain) is not None


def _empty(token: Token) -> bool:
    """Whether a word says nothing by itself."""
    word = token.plain
    return word in EMPTY or _swears(token) or (word.endswith("ly") and word not in LY_WORDS and len(word) > 4)


def _says(tokens: Sequence[Token]) -> bool:
    """Whether some words say something: one of them does, or is a number."""
    return any(not _empty(token) and (len(token.plain) > 2 or any(ch.isdigit() or ch.isupper() for ch in token.text))
               for token in tokens)


def _about(tokens: Sequence[Token]) -> FrozenSet[str]:
    return frozenset(_singular(token.plain) for token in tokens if not _empty(token))


def _singular(word: str) -> str:
    word = word[:-2] if word.endswith("'s") else word
    if word.endswith("ies") and len(word) > 4:
        return word[:-3] + "y"
    if word.endswith(("ses", "xes", "ches", "shes")) and len(word) > 4:
        return word[:-2] if word.endswith(("sses", "xes", "ches", "shes")) else word[:-1]
    return word[:-1] if word.endswith("s") and not word.endswith(("ss", "us", "is")) and len(word) > 3 else word


def _is_plural(token: Token) -> bool:
    word = token.plain
    return word in PLURALS or (len(word) > 3 and word.endswith("s") and not word.endswith(("ss", "us", "is", "'s")))


def _capital(text: str) -> str:
    return text[:1].upper() + text[1:]


def _shown(tokens: Sequence[Token], stops: bool = False, fillers: bool = False) -> str:
    """Words as they go on a card: without swearing and "um", and with the punctuation between them if `stops`."""
    clean = [token for token in tokens if not _swears(token)]
    kept = [token for token in clean if fillers or token.plain not in FILLERS] or clean
    parts = [token.text + (token.stop if stops else "") for token in kept]
    return _capital(" ".join(parts))


def _without_lead(tokens: Sequence[Token]) -> List[Token]:
    """Without the "a" or "either" before a thing."""
    n = 0
    while n < len(tokens) and (tokens[n].plain in DETERMINERS or tokens[n].plain in ("either", "both", "maybe", "then")):
        n += 1
    return [token for token in tokens[n:] if token.plain not in ("either", "both")]


def _phrase(tokens: Sequence[Token], at: int, most: int, stoppers: Set[str] = STOPPERS) -> List[Token]:
    """The words from `at` that belong together: to a stop, or before a word that begins something else."""
    out: List[Token] = []
    for token in tokens[at:at + most]:
        if token.plain in stoppers:
            break
        out.append(token)
        if token.stop:
            break
    return out


def _before(tokens: Sequence[Token], at: int, most: int = 3) -> List[Token]:
    """The words that belong together just before `at`."""
    begin = at
    while begin > 0 and at - begin < most:
        word = tokens[begin - 1]
        if word.stop or word.plain in STOPPERS or word.plain in DETERMINERS:
            break
        begin -= 1
    return list(tokens[begin:at])


def _denied(tokens: Sequence[Token], at: int, reach: int = 5) -> bool:
    """Whether what is said at `at` is said not to be so."""
    for token in reversed(tokens[max(0, at - reach):at]):
        if token.stop:
            return False
        if token.plain in NEGATIONS:
            return True
    return False


def _idea(kind: str, strength: float, start: float, until: float, lines: Sequence[str],
          about: FrozenSet[str] = frozenset()) -> Idea:
    return Idea(kind, strength, ((start, _card(kind, lines)),), until, about)


def _card(look: str, lines: Sequence[str]) -> dict:
    return {"card": {"look": look, "lines": [line if len(line) <= cards.MAX_CHARS else line[:cards.MAX_CHARS - 1] + "…"
                                             for line in lines]}}


# ---------------------------------------------------------------- numbers

@dataclass(frozen=True)
class Amount:
    value: float
    shown: str     # "3,000", "$2.4M", "50%"
    kind: str      # "money", "percent", "times", "year", or "" for a count
    after: int     # where the words after it begin


def _small(word: str) -> Optional[int]:
    """A number under a hundred, in words."""
    if word in UNITS or word in TENS:
        return UNITS.get(word, TENS.get(word))
    tens, _, unit = word.partition("-")
    return TENS[tens] + UNITS[unit] if tens in TENS and 0 < UNITS.get(unit, 0) < 10 else None


def _figure(value: float) -> str:
    """1500 as "1,500" and 2400000 as "2.4M"."""
    for size, letter in ((10 ** 12, "T"), (10 ** 9, "B"), (10 ** 6, "M")):
        if value >= size:
            return f"{value / size:.2f}".rstrip("0").rstrip(".") + letter
    return f"{value:,.2f}".rstrip("0").rstrip(".") if value % 1 else f"{int(value):,}"


def _amount(tokens: Sequence[Token], at: int) -> Optional[Amount]:
    """The number that begins with the word at `at`, in figures or in words, with what it is measured in."""
    plain = [token.plain for token in tokens[at:at + 12]] + [""] * 4
    total, group, n, sign, tail, scaled = 0.0, None, 0, "", "", False   # group: what the next "thousand" is of
    if plain[0] in ("a", "an") and plain[1] in SCALES:
        group, n = 1.0, 1
    elif plain[:2] == ["half", "a"] and plain[2] in ("million", "billion"):
        group, n = 0.5, 2
    while plain[n] and not (n and tokens[at + n - 1].stop) and not tail:
        word, written, small = plain[n], WRITTEN.fullmatch(plain[n]), _small(plain[n])
        if written and group is None and not total:
            sign, tail = written[1], written[4]
            group = float(written[2].replace(",", "") + (written[3] or ""))
        elif word in SCALES and group is not None:
            scaled = True
            if word == "hundred":
                group *= 100
            else:
                total, group = total + group * SCALES[word], None
        elif small is not None and (group is None or (group and group % 100 == 0)
                                    or (group % 100 >= 20 and group % 10 == 0 and 0 < small < 10)):
            group = (group or 0) + small
        elif not (word == "and" and n and plain[n - 1] in SCALES and _small(plain[n + 1]) is not None):
            break
        n += 1
    if not n:
        return None
    value = (total + (group or 0)) * SHORT_SCALES.get(tail, 1)
    kind = "percent" if tail == "%" else "times" if tail == "x" else "money" if sign else ""
    ended = bool(tokens[at + n - 1].stop)
    if not ended and not kind:
        if plain[n] == "percent":
            kind, n = "percent", n + 1
        elif plain[n:n + 2] == ["per", "cent"]:
            kind, n = "percent", n + 2
        elif plain[n] in MONEY:
            kind, sign, n = "money", MONEY[plain[n]], n + 1
        elif plain[n] == "grand":
            kind, sign, value, n = "money", "$", value * 1000, n + 1
        elif plain[n] == "times" and plain[n + 1] in COMPARED:
            kind, n = "times", n + 1
        elif not (tail or scaled) and re.fullmatch(r"(19|20)\d\d", plain[0]) and n == 1:
            kind = "" if _is_plural_at(tokens, at + 1) else "year"
    elif ended and not kind and not (tail or scaled) and re.fullmatch(r"(19|20)\d\d", plain[0]) and n == 1:
        kind = "year"
    if kind == "year":
        return Amount(value, plain[0], kind, at + n)
    if value == 1 and not kind and not scaled:
        return None
    shown = sign + _figure(value) + {"percent": "%", "times": "x"}.get(kind, "+" if tail == "+" else "")
    return Amount(value, shown, kind, at + n)


def _is_plural_at(tokens: Sequence[Token], at: int) -> bool:
    return at < len(tokens) and _is_plural(tokens[at])


def _counted(tokens: Sequence[Token], at: int) -> List[Token]:
    """What a number is of: "daily active users", "years of hard work", "videos a week"."""
    noun = next((n for n, token in enumerate(_phrase(tokens, at, 4)) if _is_plural(token)), None)
    if noun is None:
        return []
    end = at + noun + 1
    if tokens[end - 1].stop or end >= len(tokens):
        return list(tokens[at:end])
    link = tokens[end].plain
    if link in ("a", "per", "every", "each") and end + 1 < len(tokens) and tokens[end + 1].plain in SPANS:
        return list(tokens[at:end + 2])
    if link in ("of", "in"):
        more = _phrase(tokens, end + 1, 4)
        stop = next((n for n, token in enumerate(more) if _is_plural(token)), 2)
        more = more[:stop + 1]
        if _says(more) and noun + len(more) < 6:
            return list(tokens[at:end + 1]) + more
    return list(tokens[at:end])


def _measured(tokens: Sequence[Token], at: int) -> List[Token]:
    """What some money or a percentage is of, or for: "last year", "in debt", "of people"."""
    if at >= len(tokens):
        return []
    lead = 1 if tokens[at].plain in LEADS and not tokens[at].stop else 0
    out = list(tokens[at:at + lead])
    for token in _phrase(tokens, at + lead, 4 - lead):
        out.append(token)
        if _is_plural(token) or token.plain in SPANS:
            break
    return out if _says(out) or (out and out[-1].plain in SPANS) else []


def _strength(amount: Amount, of: Sequence[Token]) -> float:
    if amount.kind in ("money", "percent"):
        return 3.0
    if amount.kind == "times":
        return 2.6
    if amount.value >= 1000:
        return 3.0 if of else 2.5
    if not of:
        return 0.0
    return 2.6 if amount.value >= 100 else 2.1 if amount.value >= 10 else 1.6


def _numbers(tokens: Sequence[Token]) -> List[Idea]:
    out: List[Idea] = []
    n = 0
    while n < len(tokens):
        idea, n = _number(tokens, n)
        if idea:
            out.append(idea)
    return out


def _number(tokens: Sequence[Token], at: int) -> Tuple[Optional[Idea], int]:
    """The idea for the number that begins at `at`, if one does and it says something; and where to look on from."""
    token, before = tokens[at], tokens[at - 1] if at and not tokens[at - 1].stop else None
    amount, unit = _amount(tokens, at), token.plain.split("-")
    if amount is None:
        count = UNITS.get(unit[0], TENS.get(unit[0], int(unit[0]) if re.fullmatch(r"[0-9]{1,4}", unit[0]) else None))
        if len(unit) == 2 and unit[1] in HYPHENED and count is not None:   # "thirty-day challenge"
            of = [] if token.stop else _phrase(tokens, at + 1, 2)
            until = (of or [token])[-1].end
            return _idea("number", 2.2, token.start, until, [f"{count}-{unit[1]}", _lower(of)], _about(of)), at + 1
        if token.plain in ("hundreds", "thousands", "millions", "billions") and not token.stop \
                and at + 2 < len(tokens) and tokens[at + 1].plain == "of":
            of = _phrase(tokens, at + 2, 3)
            if _says(of):
                lines = [_capital(token.text), "of " + _lower(of)]
                return _idea("number", 1.6, token.start, of[-1].end, lines, _about(of)), at + 1
        return None, at + 1
    last = tokens[amount.after - 1]
    follows = tokens[amount.after].plain if amount.after < len(tokens) and not last.stop else ""
    whole = amount.kind == "" and amount.value % 1 == 0 and amount.value < 1000
    named = before.plain if before else ""
    if named == "number" and at > 1 and tokens[at - 2].plain in COUNTED and not tokens[at - 2].stop:
        named, before = tokens[at - 2].plain, tokens[at - 2]   # "step number two"
    if named in COUNTED and whole and before:
        first = tokens.index(before)
        if amount.value >= 1 and not (amount.value == 1 and first and tokens[first - 1].plain in ("from", "since")):
            shown = f"{_capital(named)} {int(amount.value)}"
            return _idea("number", 2.2, before.start, last.end, [shown], frozenset([shown.lower()])), amount.after
        return None, amount.after
    if follows in CLOCK or named in NOT_A_COUNT:
        return None, amount.after
    if whole and amount.value < 100 and before and named not in STOPPERS and at > 1 \
            and any(ch.isupper() for ch in before.text):
        return None, amount.after   # "GPT 5"
    if amount.kind == "year":
        return _idea("number", 1.5, token.start, last.end, [amount.shown], frozenset([amount.shown])), amount.after
    of = [] if last.stop else _counted(tokens, amount.after) if amount.kind == "" else _measured(tokens, amount.after)
    strength = _strength(amount, of)
    if not strength:
        return None, amount.after
    lines = [amount.shown] + ([_lower(of)] if of else [])
    return _idea("number", strength, token.start, (of or [last])[-1].end, lines,
                 _about(of) | {amount.shown}), amount.after


def _lower(tokens: Sequence[Token]) -> str:
    """Words that go on from a number: as they are said, with no capital added."""
    return " ".join(token.text for token in tokens if not _swears(token))


def _day_one(tokens: Sequence[Token]) -> List[Idea]:
    """"Day one of posting every day": a one is no number to show, but this is."""
    out = []
    for n, (named, one) in enumerate(zip(tokens, tokens[1:])):
        if (named.plain in COUNTED and not named.stop and one.plain in ("one", "1") and n
                and tokens[n - 1].plain not in ("from", "since")):
            shown = f"{_capital(named.plain)} 1"
            out.append(_idea("number", 2.2, named.start, one.end, [shown], frozenset([shown.lower()])))
    return out


def _written_numbers(tokens: Sequence[Token]) -> List[Idea]:
    """In a language whose words are not known here: what is written in figures, as it is written."""
    out = []
    for n, token in enumerate(tokens):
        text = token.text
        if not ANYWHERE.fullmatch(text) or re.fullmatch(r"(19|20)\d\d", text):
            continue
        after = tokens[n + 1].plain if n + 1 < len(tokens) and not token.stop else ""
        if after in ("prozent", "procent", "%"):
            text += "%"
        measured = any(ch in text for ch in "%$€£")
        if measured or sum(ch.isdigit() for ch in text) > 3:
            out.append(_idea("number", 3.0 if measured else 2.5, token.start, token.end, [text], frozenset([text])))
    return out


# ---------------------------------------------------------------- lists

@dataclass(frozen=True)
class Announced:
    """"Three things matter": how many are to come, and the title that makes."""
    count: int
    title: str
    start: float
    until: float


def _announced(tokens: Sequence[Token]) -> Optional[Announced]:
    for n in range(len(tokens)):
        amount = _amount(tokens, n)
        if amount is None or amount.kind or not 2 <= amount.value <= 7 or amount.value % 1 or tokens[amount.after - 1].stop:
            continue
        of = _counted(tokens, amount.after)
        if not of:
            continue
        rest = list(tokens[amount.after:])
        end = next((k for k, token in enumerate(rest) if token.stop), len(rest) - 1)
        said = rest[:end + 1] if end < 4 else rest[:next(k for k, token in enumerate(rest) if _is_plural(token)) + 1]
        return Announced(int(amount.value), f"{amount.shown} {_lower(said)}", tokens[n].start, said[-1].end)
    return None


def _thing(tokens: Sequence[Token]) -> str:
    """One thing of a list, as it goes on the card; "" when it is none."""
    kept = _without_lead(tokens)
    return _shown(kept) if kept and len(kept) <= MOST and _says(kept) else ""


def _tail(part: Sequence[Token], like: Sequence[Token]) -> int:
    """
    Where the first thing of a list begins in the words up to its end: "you need | a camera" before "a light", "I love |
    pizza" before "pasta".
    """
    for kind in (DETERMINERS, PRONOUNS):
        if like[0].plain in kind:
            begin = max((n for n, token in enumerate(part) if token.plain in kind), default=len(part))
            return begin if len(part) - begin <= MOST + 1 else len(part)
    begin = max(0, len(part) - len(like))
    while begin < len(part) and _empty(part[begin]):
        begin += 1
    while 1 < begin < len(part) and part[begin].text[0].isupper() and part[begin - 1].text[0].isupper() \
            and part[begin - 1].plain not in STOPPERS:   # "Final Cut"
        begin -= 1
    return begin


def _last_thing(tokens: Sequence[Token], at: int) -> Tuple[List[Token], bool]:
    """
    The last thing of a list, which begins at `at`; and whether something is said of it, for then it may begin a new
    sentence: "Berlin, Paris, and my friends were there".
    """
    out: List[Token] = []
    for word in tokens[at:at + MOST + 1]:
        if out and word.plain in STOPPERS:
            break
        out.append(word)
        if word.stop:
            return out, False
    after = tokens[at + len(out)].plain if at + len(out) < len(tokens) else ""
    if len(out) == 1 and out[0].plain.endswith("ing") and after in LINKS:   # "contributing to open knowledge"
        end = next((n + 1 for n in range(at, min(at + MOST, len(tokens))) if tokens[n].stop), at + 1)
        return list(tokens[at:end]), False
    return out, after in VERBS


def _in_a_row(tokens: Sequence[Token]) -> Optional[Tuple[str, List[Tuple[float, str]], float]]:
    """
    "You need a camera, a light and a microphone": (what comes before, each thing and when it is said, the end). Three
    at least, for two are not a list.
    """
    for at, token in enumerate(tokens):
        if token.plain not in ("and", "or") or not at or token.stop:
            continue
        last, does = _last_thing(tokens, at + 1)
        things = [last] if last and len(last) <= MOST else []
        end, title, first = at, "", 0
        while things and end > 0:
            begin = max((n + 1 for n in range(end - 1) if tokens[n].stop), default=0)
            part = tokens[begin:end]
            if end == at and part[0].plain in ("both", "between"):
                break   # these are two
            some = 2 if [word.plain for word in part[:2]] == ["such", "as"] else part[0].plain in ("like", "including")
            if some and len(part) > some:   # "animals, | like cats, dogs and birds": some of the animals
                things.insert(0, list(part[some:]))
                before = max((n + 1 for n in range(begin - 1) if tokens[n].stop), default=0)
                title, first = _title(tokens[before:begin]), begin
                break
            named = things[0][0].plain in DETERMINERS and part[0].plain not in DETERMINERS \
                and any(word.plain in DETERMINERS for word in part)   # "showing | the makers" before "their tools"
            if begin == 0 or tokens[begin - 1].stop != "," or named or len(_without_lead(part)) > MOST:
                split = _tail(part, things[0])
                if split < len(part):
                    things.insert(0, list(part[split:]))
                    title, first = _title(part[:split]), begin + split
                break
            things.insert(0, list(part))
            end = first = begin
        if things and things[-1][-1].plain in AND_SO_ON:
            things.pop()
        texts = [_thing(thing) for thing in things]
        if len(things) >= 3 and all(texts) and len(set(texts)) == len(texts) and not (does and first):
            starts = [thing[0].start for thing in things]
            return title, list(zip(starts, texts))[:cards.ROWS], things[-1][-1].end
    return None


def _title(tokens: Sequence[Token]) -> str:
    """The few words before a list, when they are few enough to be its title."""
    kept = [token for n, token in enumerate(tokens) if token.plain not in ("so", "and", "but", "now", "then", *FILLERS)
            or (token.plain == "like" and n and tokens[n - 1].plain in PRONOUNS)]
    while kept and kept[-1].plain in words_in("is are was were the a either both"):
        kept.pop()
    text = _shown(kept, fillers=True)
    return text if 1 < len(kept) <= 5 and len(text) <= TITLE else ""


def _rank(tokens: Sequence[Token]) -> Optional[Tuple[int, int]]:
    """
    (which, where what it is begins) for a sentence that opens with "first", "the second one is" or "step three"; 0 for
    "finally".
    """
    n = 0
    while n < min(3, len(tokens) - 1) and tokens[n].plain in words_in("and so then but now okay the my your well"):
        n += 1
    word, follows = tokens[n], tokens[n + 1].plain if n + 1 < len(tokens) else ""
    number = _small(follows) if follows else None
    if number is None and follows.isdigit() and len(follows) < 3:
        number = int(follows)
    if word.plain in RANKS and (word.stop or follows in RANKED or follows in words_in("of is you we i up")):
        rank, n = RANKS[word.plain], n + 1
        if follows == "of" and tokens[n + 1:n + 2] and tokens[n + 1].plain == "all":
            n += 2
    elif (word.plain in RANKED or word.plain == "number") and not word.stop and number is not None and 0 < number < 8:
        rank, n = number, n + 2
    elif word.stop[:1] in (",", ":") and word.stop and 0 < (_small(word.plain) or 0) < 8:
        rank, n = _small(word.plain) or 0, n + 1
    else:
        return None
    if not tokens[n - 1].stop:   # "the first thing you need is"
        until = next((k for k, token in enumerate(tokens[n:n + 5], n) if token.plain == "is" or token.stop), None)
        if until is not None and tokens[until].plain == "is" and not tokens[until].stop:
            n = until + 1
    return rank, n


def _point(tokens: Sequence[Token]) -> Tuple[str, float]:
    """What a sentence of a list comes down to, in a few words, and when it has been said."""
    n = 0
    if tokens and tokens[0].plain in ("you", "we", "i") and len(tokens) > 2:
        n = 1
    if n < len(tokens) and tokens[n].plain in words_in("need have want got should must can gotta will"):
        n += 1
        if n < len(tokens) and tokens[n].plain == "to":
            n += 1
    elif n:
        n = 0
    if [token.plain for token in tokens[n:n + 2]] == ["make", "sure"]:
        n += 2
        n += 1 if n < len(tokens) and tokens[n].plain == "that" else 0
    said: List[Token] = []
    for token in tokens[n:]:
        said.append(token)
        if token.stop and _says(said):
            break
    if len(_without_lead(said)) > MOST:
        lead = len(said) - len(_without_lead(said))
        cut = [k for k in range(lead + 2, lead + MOST + 1) if said[k].plain in STOPPERS]
        said = said[:cut[-1] if cut else lead + MOST]
    text = _thing(said)
    return text, said[-1].end if text else 0.0


def _lists(spoken: Sequence[Sequence[Token]]) -> List[Idea]:
    out: List[Idea] = []
    told = [_announced(tokens) for tokens in spoken]

    def before(n: int, count: int) -> Optional[Announced]:
        """What was announced shortly before this sentence, if it was as many as came, or more."""
        for k in range(n, -1, -1):
            if spoken[n][0].start - spoken[k][-1].end > NEAR:
                break
            found = told[k]
            if found and count <= found.count:
                return found
        return None

    def add(found: Optional[Announced], title: str, count: int, things: Sequence[Tuple[float, str]], until: float,
            already: int = 0) -> None:
        texts = [text for _, text in things]
        shows = [(start, _card("list", [title] + texts[:n] + [""] * (count - n)))
                 for n, (start, _) in enumerate(things, 1) if n > already]
        if found and not already:
            opening = found.start, _card("list", [title] + [""] * count)
            if shows[0][0] - found.start <= SOON:
                shows.insert(0, opening)
            else:
                out.append(Idea("list", 2.5, (opening,), found.until, frozenset([title.lower()])))
        out.append(Idea("list", 3.0, tuple(shows), until, frozenset(text.lower() for text in texts[already:])))

    counting: List[Tuple[float, str, float]] = []   # first, second, ...: when, what, and until when it is said
    begun = 0

    def close() -> None:
        if len(counting) > 1:
            found = before(begun, len(counting))
            title, count = (found.title, found.count) if found else ("", len(counting))
            things = [(start, text) for start, text, _ in counting]
            for n, (_, _, until) in enumerate(counting):
                add(found, title, count, things[:n + 1], until, already=n)
        counting.clear()

    for n, tokens in enumerate(spoken):
        ranked = _rank(tokens) if tokens else None
        if ranked:
            rank, at = ranked
            follows = tokens[at:] or (spoken[n + 1] if n + 1 < len(spoken) else [])
            text, until = _point(follows)
            if counting and tokens[0].start - counting[-1][2] > APART:
                close()
            if rank == 1:
                close()
                begun = n
            if text and (rank == len(counting) + 1 or (rank == 0 and len(counting) > 1)):
                counting.append((tokens[0].start, text, until))
                if rank == 0 or len(counting) == cards.ROWS:
                    close()
        row = _in_a_row(tokens)
        if row:
            title, things, until = row
            found = before(n, len(things))
            found = found if found and found.count == len(things) else None
            add(found, found.title if found else title, len(things), things, until)
    close()
    return out


# ---------------------------------------------------------------- one thing and another

def _versus(tokens: Sequence[Token]) -> List[Idea]:
    """The one that is meant is on the right."""
    out = []

    def add(one: Sequence[Token], other: Sequence[Token], swapped: bool = False) -> None:
        one, other = _without_lead(one), _without_lead(other)
        if not (_says(one) and _says(other)) or other[0].plain.endswith("ing") or _about(one) == _about(other):
            return
        lines = [_shown(one), _shown(other)]
        out.append(_idea("versus", 2.6, one[0].start, other[-1].end, lines[::-1] if swapped else lines,
                         _about(one) | _about(other)))

    for n, token in enumerate(tokens):
        after = tokens[n + 1].plain if n + 1 < len(tokens) else ""
        if (token.plain, after) in (("instead", "of"), ("rather", "than")):
            add(_before(tokens, n), _phrase(tokens, n + 2, 4), swapped=True)
        elif token.plain in ("versus", "vs", "vs."):
            add(_before(tokens, n), _phrase(tokens, n + 1, 3))
        elif token.plain in ("not", "isn't") and not token.stop:   # "it's not about talent, it's about consistency"
            begin = n + 1
            while begin < len(tokens) and tokens[begin].plain in ("about", "just", "only", "really"):
                begin += 1
            one = _phrase(tokens, begin, 4)
            go_on = begin + len(one)
            if not one or not one[-1].stop or go_on >= len(tokens):
                continue
            if tokens[go_on].plain in ("it's", "but", "that's"):
                go_on += 1
            elif [word.plain for word in tokens[go_on:go_on + 2]] in (["it", "is"], ["that", "is"]):
                go_on += 2
            else:
                continue
            if (tokens[begin - 1].plain == "about") != (go_on < len(tokens) and tokens[go_on].plain == "about"):
                continue
            add(one, _phrase(tokens, go_on + (tokens[go_on].plain == "about" if go_on < len(tokens) else 0), 4))
    return out


SET_PAIRS = {("start", "finish"), ("beginning", "end"), ("top", "bottom"), ("head", "toe"), ("left", "right"), ("a", "z"),
             ("nine", "five"), ("9", "5"), ("back", "front"), ("side", "side")}


def _changes(tokens: Sequence[Token]) -> List[Idea]:
    """"From quant to founder", but not "from time to time"."""
    out = []
    for n, token in enumerate(tokens):
        if token.plain != "from" or token.stop or _denied(tokens, n):
            continue
        to = next((k for k in range(n + 2, min(n + 6, len(tokens) - 1)) if tokens[k].plain == "to"), None)
        if to is None or any(word.stop for word in tokens[n:to]):
            continue
        one, other = _without_lead(tokens[n + 1:to]), _without_lead(_phrase(tokens, to + 1, 4))
        ends = tuple(" ".join(word.plain for word in part) for part in (one, other))
        if not (_says(one) and _says(other)) or ends[0] == ends[1] or ends in SET_PAIRS or CALENDAR & set(ends):
            continue
        counts = all(any(ch.isdigit() for ch in word.text) for word in (one[0], other[0]))
        out.append(_idea("steps", 3.0 if counts else 2.6, one[0].start, other[-1].end, [_shown(one), _shown(other)],
                         _about(one) | _about(other)))
    return out


# ---------------------------------------------------------------- asked, looked for, said

def _clause(tokens: Sequence[Token], at: int, most: int = SAID) -> Tuple[List[Token], bool]:
    """The words from `at` to the first stop that has something before it; and whether they were cut off."""
    out: List[Token] = []
    for token in tokens[at:]:
        if len(out) == most:
            out = out[:next((n for n in range(most - 1, 3, -1) if out[n].plain in STOPPERS), most)]
            while len(out) > 2 and _empty(out[-1]):
                out.pop()
            return out, True
        out.append(token)
        if token.stop and len(out) > 1:
            break
    return out, False


def _ai_at(tokens: Sequence[Token], at: int) -> int:
    """How many words from `at` name an AI: "ChatGPT", "your AI", "chat GPT"; 0 when they don't."""
    n = at
    if n < len(tokens) and tokens[n].plain in words_in("your my the an a our"):
        n += 1
    if [token.plain for token in tokens[n:n + 2]] == ["chat", "gpt"]:
        return n + 2 - at
    return n + 1 - at if n < len(tokens) and tokens[n].plain in AI else 0


def _asked(tokens: Sequence[Token]) -> List[Idea]:
    """What someone has an AI do, or asks it."""
    out = []
    for n, token in enumerate(tokens):
        asks = token.plain in ASKING
        named = _ai_at(tokens, n + 1) if (asks or token.plain in LETTING) and not token.stop else 0
        if not named or (asks and _denied(tokens, n, 3)):
            continue
        begin = n + 1 + named
        while begin < len(tokens) and tokens[begin].plain in ("to", "that", "just", "then"):
            begin += 1
        if begin >= len(tokens) or tokens[begin - 1].stop.strip(",:"):
            continue
        first = tokens[begin].plain
        if first in STOPPERS and not (asks and first in QUESTIONS):
            continue
        request, cut = _clause(tokens, begin)
        if not _says(request) or len(request) < 2:
            continue
        text = _shown(request) + ("…" if cut else "?" if first in QUESTIONS else "")
        out.append(_idea("chat", 2.6, token.start, request[-1].end, [text, ""], _about(request)))
    return out


def _searched(tokens: Sequence[Token]) -> List[Idea]:
    out = []
    for n, token in enumerate(tokens):
        before = tokens[n - 1].plain if n and not tokens[n - 1].stop else ""
        after = tokens[n + 1].plain if n + 1 < len(tokens) and not token.stop else ""
        begin = n + 1
        if token.plain in ("search", "searched", "searching") and after in ("for", "up") and before not in DETERMINERS:
            begin += 1
        elif token.plain in ("google", "googled", "googling") and before not in words_in("at on with from by of the like in to"):
            begin += after == "for"
        elif token.plain in ("look", "looked", "looking") and after == "up":
            begin += 1
        else:
            continue
        ends = words_in("and or so then because but on before after until while in to at if when")
        looked = _phrase(tokens, begin, 7, ends)
        if not token.stop and _says(looked) and looked[0].plain not in words_in("is has was will did does can"):
            text = _shown(looked)
            if not looked[0].text[0].isupper():
                text = text[:1].lower() + text[1:]
            out.append(_idea("search", 2.4, token.start, looked[-1].end, [text], _about(looked)))
    return out


def _quoted(tokens: Sequence[Token]) -> List[Idea]:
    """What someone else said: between quotation marks, or after "he was like,". A question is a message to someone."""
    out = []
    for n, token in enumerate(tokens):
        if token.opens:
            end = next((k for k in range(n, min(n + 25, len(tokens))) if tokens[k].closes), None)
            said = list(tokens[n:end + 1]) if end is not None else []
        elif "," in token.stop and token.plain == "like" and n and tokens[n - 1].plain in words_in(
                "be was were is am are i'm he's she's they're it's being all"):
            said = [] if n + 1 < len(tokens) and tokens[n + 1].opens else list(tokens[n + 1:])
            goes_on = next((k for k in range(3, len(said)) if "," in said[k - 1].stop
                            and said[k].plain in ("then", "so", "which", "because")), len(said))
            said = said[:goes_on]
        else:
            continue
        if not 2 < len(said) <= SAID + 9 or not _says(said):
            continue
        text = _shown(said, stops=True).rstrip(",")
        asks = said[-1].stop.endswith("?")
        if len(text) <= cards.MAX_CHARS:
            out.append(_idea("chat" if asks else "quote", 2.4, said[0].start, said[-1].end, [text], _about(said)))
    return out


# ---------------------------------------------------------------- things and words

def _sign(token: Token) -> str:
    """The emoji for a word, "" when there is none."""
    return EMOJI.get(token.plain) or EMOJI.get(_singular(token.plain), "")


def _things(tokens: Sequence[Token], but: Set[float] = frozenset()) -> List[Idea]:
    """The things there is an emoji of, `but` those said at these moments."""
    return [_idea("emoji", 1.5, token.start, token.end, [_sign(token), _capital(re.sub("['’]s$", "", token.text))],
                  _about([token]))
            for token in tokens if _sign(token) and token.start not in but]


def _is_name(tokens: Sequence[Token], n: int) -> bool:
    """Whether a word is written as a name. The first of a sentence has a capital anyway."""
    token = tokens[n]
    if not token.text[0].isupper() or token.plain in EMPTY or token.plain in CALENDAR:
        return False
    # nor does one after a comma say much: the transcript may begin a sentence there
    return (n > 0 and not tokens[n - 1].stop) or any(ch.isupper() for ch in token.text[1:]) \
        or (n + 1 < len(tokens) and not token.stop and tokens[n + 1].text[0].isupper() and tokens[n + 1].plain not in EMPTY)


def _broken(tokens: Sequence[Token]) -> List[str]:
    """A few words on one line, or two of about the same length."""
    words = [token.text for token in tokens if not _swears(token)]
    text = _capital(" ".join(words))
    if len(words) < 2 or (len(words) == 2 and len(text) <= 16):
        return [text]
    splits = [(" ".join(words[:n]), " ".join(words[n:])) for n in range(1, len(words))]
    one, other = min(splits, key=lambda pair: max(map(len, pair)))
    return [_capital(one), other]


def _key_words(tokens: Sequence[Token]) -> List[Idea]:
    """Names, and words that say something and belong together: "exact same factory"."""
    out = []
    n = 0
    while n < len(tokens):
        end = n
        if _is_name(tokens, n):
            while end < len(tokens) and end - n < 5:
                link = tokens[end].plain in ("of", "the", "and", "for") and end + 1 < len(tokens) and end > n
                if not (_is_name(tokens, end) or (link and _is_name(tokens, end + 1))):
                    break
                end += 1
                if tokens[end - 1].stop:
                    break
            named = True
        if end < n + 1 or (end == n + 1 and not tokens[n].stop):   # a name alone may begin more: "Amazon reviews"
            named, end = _is_name(tokens, n) and end == n + 1, n
            while end < len(tokens) and (not _empty(tokens[end]) or _swears(tokens[end])):
                end += 1
                if tokens[end - 1].stop:
                    break
        run = [token for token in tokens[n:end] if not _swears(token)]
        while run and not named and run[-1].plain in DESCRIBING:
            run.pop()
        if len(run) > 4 and not named:
            run = run[-3:]
        plain = [token.plain for token in run]
        told = n and plain and plain[0] in AI and tokens[n - 1].plain in ("your", "my")   # "your AI pull"
        if (len(run) > 1 or (run and named)) and _says(run) and not told and not _denied(tokens, n) and \
                not any(_amount([token], 0) or token.plain in SCALES or token.plain in PEOPLE for token in run) and \
                max(map(len, plain)) > 3:
            strength = 1.3 if named else 1.0 + 0.05 * min(len(run), 3)
            sign = next((_sign(token) for token in reversed(run) if _sign(token)), "")
            if sign:
                out.append(_idea("emoji", strength + 0.5, run[0].start, run[-1].end, [sign, " ".join(_broken(run))], _about(run)))
            else:
                out.append(_idea("words", strength, run[0].start, run[-1].end, _broken(run), _about(run)))
        n = max(end, n + 1)
    return out


# ---------------------------------------------------------------- the user's own pictures

def _squashed(text: str) -> str:
    """Letters and digits only, in small letters: "Peter Millar" and "petermillar" are the same."""
    return "".join(ch for ch in unicodedata.normalize("NFKC", text).casefold() if ch.isalnum())


def words_of(picture: str) -> List[str]:
    """The words of a picture's name that say what it is of: not "IMG", "logo" or "final2"."""
    stem = unicodedata.normalize("NFC", PurePosixPath(picture).stem)
    parts = re.findall(r"[^\W_]+", re.sub(r"(?<=[^\W\d_A-Z])(?=[A-Z])", " ", stem))
    return [part for part in parts if re.sub(r"\d", "", part).lower() not in NAMELESS]


def names_of(picture: str) -> List[str]:
    """
    What a picture may be called when someone speaks: with the numbers in its name ("gpt4"), and without, as they often
    only count. [] when its name says nothing.
    """
    whole = _squashed("".join(words_of(picture)))
    names = [name for name in (whole, re.sub(r"\d", "", whole)) if len(name) > 1 and name not in STOPPERS and not name.isdigit()]
    return list(dict.fromkeys(names))


def _pictures(tokens: Sequence[Token], pictures: Sequence[str]) -> List[Idea]:
    """Each time the name of a picture is said. Of several with one name, the next one each time."""
    called: Dict[str, List[str]] = {}
    for picture in pictures:
        for name in names_of(picture):
            called.setdefault(name, []).append(picture)
    forms = {form: name for name in called for form in (name, name + "s", name + "es")}
    forms.update({name[:-1]: name for name in called if name.endswith("s") and len(name) > 3 and name[:-1] not in forms})
    out, times = [], {}   # type: ignore[var-annotated]
    longest = max(map(len, forms), default=0)
    n = 0
    while n < len(tokens):
        joined, found = "", None
        for k in range(n, len(tokens)):
            joined += _squashed(tokens[k].text)
            if len(joined) > longest:
                break
            if joined in forms:
                found = k, forms[joined]   # the longest name that fits
        if found:
            k, name = found
            picture = called[name][times.get(name, 0) % len(called[name])]
            times[name] = times.get(name, 0) + 1
            out.append(Idea("picture", 4.0, ((tokens[n].start, {"media": picture}),), tokens[k].end, frozenset([name])))
            n = k
        n += 1
    return out


# ---------------------------------------------------------------- altogether

def found(words: Sequence[dict], pictures: Sequence[str] = (), language: Optional[str] = "en") -> List[Idea]:
    """
    Every idea there is in the words of a clip, in the order they are said. `pictures` are the names of the user's own,
    from the project folder.
    """
    spoken = [tokens for tokens in map(_tokens, sentences(words)) if tokens]
    everything = [token for tokens in spoken for token in tokens]
    out = _pictures(everything, pictures)
    if language not in (None, "en") and not english.spoken([token.plain for token in everything]):
        out += _written_numbers(everything)
    else:
        out += _lists(spoken)
        for n, tokens in enumerate(spoken):
            for find in (_numbers, _day_one, _changes, _asked, _searched, _quoted):
                out += find(tokens)
            phrases = _key_words(tokens)
            within = {token.start for token in tokens for idea in phrases
                      if idea.kind == "emoji" and idea.shows[0][0] <= token.start <= idea.until}
            out += phrases + _things(tokens, within)
            # "It's not about talent. It's about consistency."
            later = spoken[n + 1] if n + 1 < len(spoken) else []
            out += [idea for idea in _versus(tokens + later) if idea.shows[0][0] <= tokens[-1].start]
    return _new_things_first(sorted(out, key=lambda idea: (idea.shows[0][0], -idea.strength, idea.kind)))


def _new_things_first(out: Sequence[Idea]) -> List[Idea]:
    """The same, with things and words weaker each time they come back: something new says more than a fourth "company"."""
    times: Dict[FrozenSet[str], int] = {}
    fresh = []
    for idea in out:
        if idea.kind in ("emoji", "words"):
            again = times.get(idea.about, 0)
            times[idea.about] = again + 1
            idea = replace(idea, strength=round(idea.strength - 0.1 * min(again, 3), 2))
        fresh.append(idea)
    return fresh
