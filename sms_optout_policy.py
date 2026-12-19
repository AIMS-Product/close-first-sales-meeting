"""Conservative whole-message decisions; uncertain requests never auto-act."""
import re

RULE_VERSION = "dom-2026-12-19-v2"
# Messages stored under these keep their recorded decision; they are never re-decided.
PREVIOUS_RULE_VERSIONS = ("anthony-2026-10-30-v1",)

_CORE = (
    # Carrier opt-out keywords, whole message only. Not "cancel": here it usually means the booked call.
    r"stop(?:\s*all)?|end|quit|revoke|opt[\s-]*out|unsubscribe(?:\s+me)?|"
    r"(?:remove|unsubscribe)\s+me(?:\s+(?:from|off)\s+(?:your|the)\s+(?:list|contact\s+list))?|"
    r"(?:you\s+have\s+(?:the\s+|a\s+)?)?wrong\s+(?:phone\s+)?number|"
    r"(?:do\s+not|don't|dont|never)\s+(?:text|call|contact|message|email)\s+me(?:\s+(?:again|anymore|any\s+more))?|"
    r"stop\s+(?:texting|calling|contacting|messaging|emailing)(?:\s+me)?(?:\s+(?:now|anymore|any\s+more|again))?|"
    # Closed list names only: "do not call" / "waiting" lists mean the opposite or a booking.
    r"(?:take|remove)\s+me\s+off(?:\s+(?:your|the)(?:\s+(?:call|calling|contact|text|texting|mailing|reach\s+out))?\s+list)?|"
    r"no\s+more\s+(?:texts|calls|messages|emails)|leave\s+me\s+alone|lose\s+my\s+number"
)
_SEP = r"[\s,.!-]*"
# Only short, closed lists of filler may surround a request; anything else needs a human.
# "no, wrong number" may mean "it is not a wrong number".
_LEAD = (r"(?!no(?:pe)?\b" + _SEP + r"(?:you\s+have\s+)?(?:the\s+|a\s+)?wrong)"
         r"(?:(?:no(?:pe)?|hell\s+no|dude|lol|ok(?:ay)?|sorry|"
         r"no\s+(?:thanks|thank\s+you|ty|time))" + _SEP + r"(?:and\s+)?)?"
         r"(?:(?:please|go\s+ahead\s+and|you\s+can)\s+)?")
# No "now" here: "don't call me now" means not right now.
_TAIL = r"(?:" + _SEP + r"(?:stop|please|thanks|thank\s+you))*"
_CLEAR = re.compile(_LEAD + r"(?:" + _CORE + r")" + _TAIL, re.I)
_REVIEW = re.compile(
    r"\b(?:stop|end|quit|cancel|unsubscribe|remove|delete|opt\s*out|wrong\s+(?:phone\s+)?number|dnc)\b|"
    r"\b(?:not\s+interested|leave\s+me\s+alone|lose\s+my\s+number|take\s+me\s+off|"
    r"no\s+more\s+(?:texts|calls|messages|emails)|(?:do\s+not|don't|dont|never)\s+(?:text|call|contact|message|email))\b", re.I)


def classify(message):
    text = " ".join((message or "").replace("’", "'").strip().split())
    # Questions and quoted/hypothetical text require a human even with keywords.
    if text and "?" not in text and _CLEAR.fullmatch(text.rstrip(".! ")):
        return "clear", "explicit_whole_message_optout"
    if _REVIEW.search(text):
        return "review", "uncertain_optout_language"
    return "ignore", "ordinary_message"
