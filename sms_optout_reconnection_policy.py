"""Read-only reconnection signals; SMS can request review, never auto-restore."""
import re

from sms_optout_policy import classify

RULE_VERSION = "reconnection-2026-11-18-v4"
QUALIFICATION_HEADING = "## Qualification completed"
CONSENT_LABEL = "I agree to receive calls and texts about my request. Msg rates may apply.:"
QUALIFICATION_API_KEY_ID = "api_7LtzpWhpNogcWoB2GE9wkm"  # Identifier, never a credential.
QUALIFICATION_USER_ID = "user_Xoi7ztP2y5IeCIRhObWx8E6eKZO6B9GvPze5WMAgP1e"
TRANSACTIONAL_CONSENT_FIELD = "cf_htWtseC2d2BXJwswLMCVz8N0zjYqjk7j4neEe0eyFmV"
SMS_OPTOUT_FIELD = "cf_c1126VFMLsaHEsELEtbjbCf1qiIFRcxajvmp4tRoBTF"
NEW_STATUS_ID = "stat_EwxduBOxA2CLBUrvXAyB7ZrVXKGw7v9i5xz0f2JuIY9"

_RECONNECT = re.compile(
    r"\b(?:reconnect|re[ -]?subscribe|opt[ -]?back[ -]?in|contact\s+me\s+again|"
    r"(?:please\s+)?(?:call|text|message)\s+me|(?:i\s+am|i'm|im)\s+(?:still\s+|now\s+)?interested|"
    r"interested\s+again|changed\s+my\s+mind|(?:send|share)\s+(?:me\s+)?(?:a\s+|the\s+|your\s+)?(?:link|website)|"
    r"(?:want|like|ready)\s+to\s+(?:talk|buy|book|schedule|learn|start)|"
    r"(?:can|could)\s+(?:we|you)\s+(?:talk|call|schedule))\b", re.I)
_NEGATIVE = re.compile(
    r"\b(?:not\s+(?:currently\s+|really\s+)?interested|no\s+longer\s+interested|"
    r"(?:don't|do\s+not|dont)\s+(?:want|need)|not\s+(?:back\s+)?in\s+the\s+market|"
    r"when\s+i\s+am\s+back|(?:i\s+will|i'll)\s+(?:reach\s+out|contact\s+you)|"
    r"wrong\s+(?:phone\s+)?number)\b", re.I)


def plain_note(note):
    return (note.get("note") or "").replace("\r\n", "\n").strip()


def is_qualification_note(note):
    return plain_note(note).split("\n", 1)[0] == QUALIFICATION_HEADING


def affirmative_qualification(note):
    """Require exactly one affirmative checkbox in the established note format."""
    answers = re.findall(r"^\s*\*\s*\*\*" + re.escape(CONSENT_LABEL) +
                         r"\*\*\s*(true|false)\s*$", plain_note(note), re.M | re.I)
    return len(answers) == 1 and answers[0].lower() == "true"


def reconnect_reason(text):
    text = " ".join((text or "").replace("’", "'").split())
    if classify(text)[0] != "ignore" or _NEGATIVE.search(text):
        return None
    if text.upper().rstrip(".! ") in {"START", "UNSTOP"}:
        return "explicit_resubscribe_keyword"
    if _RECONNECT.search(text):
        return "possible_request_to_reconnect"
    return None
