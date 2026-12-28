"""ideas.py: what could be put on screen for what is said."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import cards  # noqa: E402
import ideas  # noqa: E402


def said(text, start=0.0, speaker=None):
    """Words as a transcript has them, one every 0.3 s; each "|" is a second of silence."""
    out, at = [], start
    for word in text.split():
        if word == "|":
            at += 1.0
            continue
        out.append({"start": round(at, 3), "end": round(at + 0.25, 3), "text": word, "speaker": speaker})
        at += 0.3
    return out


def found(text, kind=None, **options):
    """The ideas of one kind in a text."""
    return [idea for idea in ideas.found(said(text), **options) if kind in (None, idea.kind)]


def cards_of(text, look):
    """What the cards of one look say, a list for each idea and in it the lines of each card in turn."""
    return [[show["card"]["lines"] for _, show in idea.shows] for idea in found(text, look)]


def only(text, look):
    """The lines of the one card of this look there is in a text."""
    got = cards_of(text, look)
    assert len(got) == 1 and len(got[0]) == 1, got
    return got[0][0]


# ---------------------------------------------------------------- sentences

@pytest.mark.parametrize("text, parts", [
    ("I post every day. It works! Does it?", ["I post every day.", "It works!", "Does it?"]),
    ("They read U.S. customs records. Then they call.", ["They read U.S. customs records.", "Then they call."]),
    ("Ask Dr. Jones about it. He knows.", ["Ask Dr. Jones about it.", "He knows."]),
    ("It made $2.4 million last year. Wow.", ["It made $2.4 million last year.", "Wow."]),
    ("so I started | and it worked", ["so I started", "and it worked"]),
])
def test_a_sentence_ends_at_its_stop_or_a_pause_but_not_at_an_abbreviation(text, parts):
    assert [" ".join(word["text"] for word in sentence) for sentence in ideas.sentences(said(text))] == parts


@pytest.mark.parametrize("first, start, lengths", [
    ("so what happened", 1.2, [3, 3]), ("so what happened,", 0.9, [3, 3]),
    ("so what happened", 0.9, [6]),   # a speaker found to change without a breath is a mistake
])
def test_a_sentence_ends_when_someone_else_speaks(first, start, lengths):
    words = said(first, speaker="A") + said("nothing at all", start=start, speaker="B")
    assert [len(sentence) for sentence in ideas.sentences(words)] == lengths


# ---------------------------------------------------------------- numbers

@pytest.mark.parametrize("text, lines", [
    ("We reached 3,000 daily active users on the app.", ["3,000", "daily active users"]),
    ("Gage made $2.4 million last year.", ["$2.4M", "last year"]),
    ("I was five hundred dollars in debt to them.", ["$500", "in debt"]),
    ("It costs $20 a month for the thing.", ["$20", "a month"]),
    ("That video cost me ten grand.", ["$10,000"]),
    ("About fifty percent of people quit.", ["50%", "of people"]),
    ("Now 80% are gone.", ["80%"]),
    ("It is ten times faster.", ["10x", "faster"]),
    ("It takes five years of hard work to get there.", ["5", "years of hard work"]),
    ("Two hundred and fifty people came.", ["250", "people"]),
    ("There are a hundred people in the world who need this.", ["100", "people in the world"]),
    ("Half a million views later it stopped.", ["500,000", "views"]),
    ("I had zero followers back then.", ["0", "followers"]),
    ("Welcome to day three of posting every day.", ["Day 3"]),
    ("Step 2 is the hard part.", ["Step 2"]),
    ("It is a thirty-day challenge.", ["30-day", "challenge"]),
    ("I post 5 videos a week now.", ["5", "videos a week"]),
    ("I moved here in 2019 with nothing.", ["2019"]),
])
def test_a_number_and_what_it_is_of(text, lines):
    assert only(text, "number") == lines


@pytest.mark.parametrize("text", [
    "One of them called me.", "I use GPT 5 for this.", "We met at 9 pm.", "The two of us went home.",
    "From day one it worked.", "It is open 24/7 and I love it.", "We start at 8:30 sharp.", "This is number one for me.",
    "I have one camera.", "He bought an iPhone 16 yesterday.",
])
def test_a_number_that_says_nothing_by_itself_is_left_alone(text):
    assert cards_of(text, "number") == []


def test_money_and_large_numbers_are_stronger_than_small_ones():
    money, users, brands = (found(text, "number")[0].strength for text in (
        "He made $2.4 million last year.", "We have 3,000 users.", "I know three brands like that."))
    assert money >= users > brands


def test_a_card_comes_up_on_the_first_word_it_is_of():
    idea, = found("And then we reached 3,000 daily active users.", "number")
    assert idea.shows[0][0] == pytest.approx(1.2) and idea.until == pytest.approx(2.35)


# ---------------------------------------------------------------- lists

def test_things_said_in_a_row_become_a_list_that_grows():
    idea, = found("You need a camera, a light and a microphone.", "list")
    assert [show["card"]["lines"] for _, show in idea.shows] == [
        ["You need", "Camera", "", ""], ["You need", "Camera", "Light", ""], ["You need", "Camera", "Light", "Microphone"]]
    assert [start for start, _ in idea.shows] == pytest.approx([0.6, 1.2, 2.1])


def test_a_list_has_the_title_it_was_announced_with():
    row, = cards_of("There are only three outcomes. You either quit, it gets easier, or you get better.", "list")
    assert row[0] == ["3 outcomes", "", "", ""] and len(row) == 4   # it is there before the first of them
    assert row[-1] == ["3 outcomes", "You quit", "It gets easier", "You get better"]


def test_things_counted_over_several_sentences_are_a_list_too():
    text = ("Three things matter here. | {}First, find one good idea. | It can be small. | Second, say it in one "
            "sentence. | And third, post it today. | That is all.")
    title, *lines = "3 things matter here", "Find one good idea", "Say it in one sentence", "Post it today"
    blank, one, two, all_of_it = ([title] + lines[:n] + [""] * (3 - n) for n in range(4))
    assert cards_of(text.format(""), "list") == [[blank, one], [two], [all_of_it]]
    assert cards_of(text.format("But let me say this before we begin with them. | "), "list") == [[blank], [one], [two], [all_of_it]]


@pytest.mark.parametrize("text", [
    "So, like, you know, it is fine.", "First, let me say thank you.", "In this case, however, and only then, it works.",
    "He came, he saw me there and he then went back home to eat something, and I stayed.",
])
def test_commas_alone_do_not_make_a_list(text):
    assert cards_of(text, "list") == []


@pytest.mark.parametrize("text, title, things", [
    # what is being done to the things is not one of them
    ("What I do is film the street, showing the makers, their tools, the buyers, and the busy crowd.", "",
     ["Makers", "Tools", "Buyers", "Busy crowd"]),
    ("It's a great way to learn, share, and meet new people.", "It's a great way to", ["Learn", "Share", "Meet new people"]),
    ("I work with brands, agencies and startups.", "I work with", ["Brands", "Agencies", "Startups"]),
    ("They like learning, photography, and contributing to open knowledge.", "They like",
     ["Learning", "Photography", "Contributing to open knowledge"]),
    ("Speed, quality and price are what matter.", "", ["Speed", "Quality", "Price"]),
    # some of a kind
    ("I film small animals, like cats, birds and hedgehogs, at night.", "I film small animals", ["Cats", "Birds", "Hedgehogs"]),
    ("Bring something to drink, such as water, juice or tea.", "Bring something to drink", ["Water", "Juice", "Tea"]),
])
def test_a_list_begins_and_ends_where_its_things_do(text, title, things):
    row, = cards_of(text, "list")
    assert row[-1] == [title] + things


@pytest.mark.parametrize("text", [
    "I went to the first meeting, Berlin, and my evening was great fun.",
    "I saw London, Paris, and my friends were there too.",
    "We talked about saving money, both online and offline, for years.",
    "Small animals, like cats and hedgehogs, are awake at night.",
])
def test_what_comes_after_the_and_may_be_something_else(text):
    assert cards_of(text, "list") == []


# ---------------------------------------------------------------- one thing and another

@pytest.mark.parametrize("text, lines", [
    ("Buy a good light instead of an expensive camera.", ["Expensive camera", "Good light"]),
    ("It is not about talent, it's about consistency.", ["Talent", "Consistency"]),
    ("So today it is React versus Vue.", ["React", "Vue"]),
])
def test_two_things_that_are_compared(text, lines):
    assert only(text, "versus") == lines


@pytest.mark.parametrize("text, lines", [
    ("I went from quant to founder in a year.", ["Quant", "Founder"]),
    ("We grew from 10 to 5,000 followers.", ["10", "5,000 followers"]),
])
def test_from_one_thing_to_another(text, lines):
    assert only(text, "steps") == lines


@pytest.mark.parametrize("text", [
    "It happens from time to time.", "You can't go from founder to quant.", "We are open from Monday to Friday.",
    "I went from trying to get a job.", "Read it from start to finish.",
])
def test_not_every_from_and_to_is_a_change(text):
    assert cards_of(text, "steps") == []


# ---------------------------------------------------------------- asked, searched, quoted

@pytest.mark.parametrize("text, asked", [
    ("Just have your AI pull their shipping records.", "Pull their shipping records"),
    ("Ask ChatGPT to write me ten hooks.", "Write me ten hooks"),
    ("Then I asked Claude why my videos fail.", "Why my videos fail?"),
    ("You can tell chat GPT to plan your week, and it does.", "Plan your week"),
    ("Have your AI pull every single new domain name from one of these feeds right here on every single day of it.",
     "Pull every single new domain name from one of these feeds…"),
])
def test_what_an_ai_is_asked_is_a_chat(text, asked):
    assert only(text, "chat") == [asked, ""]


def test_what_an_ai_does_by_itself_is_no_question():
    assert cards_of("Your AI will do all of this for you.", "chat") == []


@pytest.mark.parametrize("text, looked_for", [
    ("Search for free stock footage and use that.", "free stock footage"),
    ("I just googled cheap camera lights.", "cheap camera lights"),
    ("Look up your old company name.", "your old company name"),
])
def test_what_is_looked_for_is_a_search(text, looked_for):
    assert only(text, "search") == [looked_for]


@pytest.mark.parametrize("text", ["I work at Google with him.", "They look up to you.", "The search for him is over."])
def test_a_search_needs_someone_searching(text):
    assert cards_of(text, "search") == []


@pytest.mark.parametrize("text", ["And he said, \u201cyou will never finish this.\u201d Well.",
                                  "And he was like, You will never finish this."])
def test_what_someone_said_is_a_quote(text):
    assert only(text, "quote") == ["You will never finish this."]


def test_only_what_they_said_is_quoted():
    assert only("If they were like, actually two buyers called, then you know.", "quote") == ["Two buyers called"]
    assert cards_of("If they were like, yes, quite a few, then you know.", "quote") == []   # and it says something


@pytest.mark.parametrize("text, message", [
    ("And be like, how many people did you hire?", "How many people did you hire?"),
    ("Email them and be like, can you just, like, make me the same thing?", "Can you make me the same thing?"),
])
def test_a_question_to_someone_is_a_message(text, message):
    assert only(text, "chat") == [message]


# ---------------------------------------------------------------- things and words

@pytest.mark.parametrize("text, lines", [
    ("Your phone is good enough.", ["📱", "Phone"]), ("All those emails are gone.", ["📧", "Emails"]),
    ("It is the world's best.", ["🌍", "World"]),
])
def test_a_thing_there_is_an_emoji_of(text, lines):
    assert only(text, "emoji") == lines


def test_a_phrase_with_such_a_thing_in_it_is_one_card_with_both():
    got = found("They all use the exact same factory.")
    assert [(idea.kind, idea.shows[0][1]["card"]["lines"]) for idea in got] == [("emoji", ["🏭", "Exact same factory"])]
    phrase, thing = got[0], found("Look at that factory.", "emoji")[0]
    assert phrase.strength > thing.strength


def test_a_thing_does_not_begin_with_where_it_is():
    assert only("It is popular among students.", "emoji")[1] == "Students"


def test_no_word_has_two_emoji():
    words = [word for line in ideas.SIGNS.strip().splitlines() for word in line.split()[1:]]
    assert sorted(words) == sorted(set(words)) and len(words) > 600


@pytest.mark.parametrize("text, sign", [
    ("My boxes and batteries were late.", "\U0001f50b"), ("Wash your hands with soap.", "\U0001f9fc"),
    ("We went to three churches.", "\u26ea"), ("I was so tired.", "\U0001f634"), ("The cows are out.", "\U0001f404"),
])
def test_everyday_things_have_one(text, sign):
    assert sign in [lines[0] for card in cards_of(text, "emoji") for lines in card]


def test_what_has_been_talked_about_counts_for_less():
    """So that something new is shown instead, when they are close."""
    first, second, soap = found("My animals are here. The animals need care. So get some soap.", "emoji")
    assert second.strength < first.strength == soap.strength


def test_every_emoji_is_a_card_that_can_be_drawn():
    for word, sign in ideas.EMOJI.items():
        assert word == word.lower() and " " not in word
        assert cards.problem({"look": "emoji", "lines": [sign, word]}) is None


@pytest.mark.parametrize("text, lines", [
    ("They all use the exact same method.", ["Exact same", "method"]),
    ("It is run by the Department of Homeland Affairs.", ["Department of", "Homeland Affairs"]),
    ("You learn their internal lingo first.", ["Internal lingo"]),
])
def test_a_few_words_that_matter(text, lines):
    assert lines in [lines for got in cards_of(text, "words") for lines in got]


@pytest.mark.parametrize("text", [
    "They use this prompt right here.", "The brands all use one.", "If you trust all of them.", "It ends every single day.",
    "And then, Reach out to them.", "I keep posting cool stuff.", "The big hairy man said so.", "And per chance did they?",
    "Have your AI pull it.", "A hundred people came.",
])
def test_words_that_only_stand_side_by_side_are_not_a_phrase(text):
    assert cards_of(text, "words") == []


def test_words_that_were_denied_are_not_shown_as_if_they_were_meant():
    assert cards_of("You are not a bad editor.", "words") == []


def test_no_card_swears():
    every = [line for idea in found("They use the exact same fucking factory. Have your AI write that shitty email.")
             for _, show in idea.shows for line in show["card"]["lines"]]
    assert every and not any("fuck" in line.lower() or "shit" in line.lower() for line in every)


# ---------------------------------------------------------------- the user's own pictures

@pytest.mark.parametrize("name, text", [
    ("dashboard.png", "And this is the dashboard we built."),
    ("pictures/garage-doors.jpg", "The next gold rush is garage doors."),
    ("PeterMillar logo.webp", "So it's Peter Millar, basically."),
    ("chatgpt.png", "Just open chat GPT and type."),
    ("invoice_2 final.png", "They send you two invoices."),
    ("tableau.png", "Voici le tableau de bord."),
])
def test_a_picture_comes_up_when_its_name_is_said(name, text):
    idea, = found(text, "picture", pictures=[name, "IMG_2231.jpg", "Screenshot 2026-12-01 at 10.32.11.png"],
                  language="fr" if "Voici" in text else "en")
    assert idea.shows[0][1] == {"media": name}
    assert idea.strength > max((other.strength for other in found(text)), default=0)


@pytest.mark.parametrize("name, text", [
    ("gpt4.png", "So I gave it to GPT-4 today."),
    ("3d-printer.jpg", "I bought a 3D printer."),
    ("5g.png", "Turn off 5G."),
    ("figma2.png", "We built it in Figma."),            # a second one of Figma
    ("figma (1).png", "We built it in Figma."),
])
def test_a_number_in_a_pictures_name_may_be_part_of_it_or_not(name, text):
    idea, = found(text, "picture", pictures=[name])
    assert idea.shows[0][1] == {"media": name}


def test_the_picture_of_the_number_that_is_said_is_the_one_that_comes_up():
    names = ["gpt4.png", "gpt5.png"]
    ideas_found = found("GPT-5 is out. I liked GPT 4 more.", "picture", pictures=names)
    assert [idea.shows[0][1]["media"] for idea in ideas_found] == ["gpt5.png", "gpt4.png"]


def test_a_picture_with_a_name_that_says_nothing_never_comes_up():
    names = ["IMG_2231.jpg", "screenshot.png", "photo of the.jpg", "logo.png", "2.png", "final v2.png"]
    assert found("I took a photo of the logo, a screenshot, 2 of them, final version.", "picture", pictures=names) == []


# ---------------------------------------------------------------- altogether

def test_of_another_language_only_what_needs_no_grammar_is_found():
    got = found("Wir haben 3.000 Nutzer und 50% davon sind weg.", language="de")
    assert {idea.kind for idea in got} == {"number"} and "50%" in [idea.shows[0][1]["card"]["lines"][0] for idea in got]


def test_english_that_whisper_took_for_another_language_is_read_as_english():
    """It goes by the sound of it, and someone may have an accent."""
    text = "So this is what I do every day. You need a camera, a light and a microphone, and it cost me 200 dollars."
    assert found(text, language="tl") == found(text, language="en") != []


def test_ideas_come_in_order_and_each_card_can_be_drawn():
    text = ("Three things matter. First, a good idea. Second, 3,000 daily users. Third, ask ChatGPT to write it. "
            "You need a phone, a light and a microphone instead of an expensive camera. Search for the exact same factory.")
    got = found(text)
    assert [idea.shows[0][0] for idea in got] == sorted(idea.shows[0][0] for idea in got)
    for idea in got:
        starts = [start for start, _ in idea.shows]
        assert starts == sorted(starts) and idea.until >= starts[-1]
        assert all(cards.problem(show["card"]) is None for _, show in idea.shows)


@pytest.mark.parametrize("text", ["", "|", "...", "- - -", "$ % x", "and and and", "a" * 500, "1 2 3 4 5 6 7 8 9"])
def test_odd_words_do_no_harm(text):
    ideas.found(said(text), pictures=["a.png", ".png", "—.jpg"])
