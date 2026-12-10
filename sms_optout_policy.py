"""Conservative whole-message decisions; uncertain requests never auto-act."""
import re

RULE_VERSION = "anthony-2026-10-30-v1"
_CLEAR = re.compile(
    r"(?:(?:please\s+)?stop(?:\s*all)?(?:\s+please)?|(?:please\s+)?unsubscribe(?:\s+please)?|"
    r"(?:please\s+)?(?:remove|unsubscribe)\s+me(?:\s+(?:from|off)\s+(?:your|the)\s+(?:list|contact\s+list))?(?:\s+please)?|"
    r"(?:sorry[,\s]+)?(?:you\s+have\s+(?:the\s+)?)?wrong\s+(?:phone\s+)?number|"
    r"(?:please\s+)?(?:do\s+not|don't|dont|never)\s+(?:text|call|contact|message|email)\s+me(?:\s+(?:again|anymore|any\s+more))?(?:\s+please)?|"
    r"(?:please\s+)?stop\s+(?:texting|calling|contacting|messaging|emailing)\s+me(?:\s+(?:please|now))?|"
    r"(?:please\s+)?(?:take|remove)\s+me\s+off\s+(?:your|the)\s+list|"
    r"no\s+more\s+(?:texts|calls|messages|emails)(?:\s+please)?)", re.I)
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
