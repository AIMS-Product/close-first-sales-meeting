"""Authenticate Calendly consent against a linked Close booking and contact."""
import datetime as dt
import os
import re

import mark_sms_optouts_dnc as close
from sms_optout_common import timestamp
from sms_optout_store import ORG


CALENDLY = "https://api.calendly.com"
ORIGIN = re.escape(CALENDLY)
EVENT_NAME = "Vending Route Advisory Call"
ID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
EVENT_PATH = rf"/scheduled_events/{ID}"
INVITEE_PATH = rf"{EVENT_PATH}/invitees/{ID}"
MAX_MEETING_SYNC_DELAY = dt.timedelta(minutes=15)
PHONE_QUESTION = "What's your phone number?"
SMS_QUESTION = (
    "You agree to receive SMS messages with varying frequency from Vendingpreneurs. "
    "Txt and data rates may apply. Reply STOP to end. Text HELP for help. "
    "Check the left side description for Terms of Service and Privacy Policy."
)
CALL_QUESTION = "May Vendingpreneurs call you at the phone number you provided about this request?"
TRANSACTIONAL_SMS = "I agree to get transactional SMS"
PROMOTIONAL_SMS = "I agree to get promotional SMS"
SIGNAL_KIND = "calendly_booking"


def utc(value):
    if not isinstance(value, str) or not re.search(r"(?:Z|[+-]\d\d:\d\d)$", value):
        raise ValueError("Missing Calendly timestamp offset")
    return timestamp(value)


def consent_answers(invitee):
    answers = {}
    for row in invitee.get("questions_and_answers") or []:
        question = " ".join(str(row.get("question") or "").split()).replace("’", "'")
        answers.setdefault(question, []).append(str(row.get("answer") or "").strip())
    phones = answers.get(PHONE_QUESTION, [])
    sms = answers.get(SMS_QUESTION, [])
    calls = answers.get(CALL_QUESTION, [])
    phone = close.normalized_phone(phones[0]) if len(phones) == 1 else None
    if not phone or len(sms) != 1:
        return None
    choices = {line.strip() for line in sms[0].splitlines() if line.strip()}
    if not choices or choices - {TRANSACTIONAL_SMS, PROMOTIONAL_SMS}:
        return None
    reminder_phone = invitee.get("text_reminder_number")
    if reminder_phone and close.normalized_phone(reminder_phone) != phone:
        return None
    return phone, calls == ["Yes"], TRANSACTIONAL_SMS in choices, PROMOTIONAL_SMS in choices


class CalendlyConsentSource:
    def __init__(self, token, event_type, organization=None):
        if not token or not re.fullmatch(rf"{ORIGIN}/event_types/{ID}", event_type or ""):
            raise ValueError("Calendly consent requires a read token and an approved event type URI")
        if organization and not re.fullmatch(rf"{ORIGIN}/organizations/{ID}", organization):
            raise ValueError("Invalid Calendly consent organization URI")
        self.token, self.event_type, self._organization = token, event_type, organization

    @classmethod
    def configured(cls):
        event_type = os.getenv("DNC_CALENDLY_EVENT_TYPE_URI")
        if not event_type:
            return None
        return cls(os.getenv("DNC_CALENDLY_API_TOKEN"), event_type,
                   os.getenv("DNC_CALENDLY_ORGANIZATION_URI"))

    def get(self, path, params=None):
        import requests

        response = requests.get(CALENDLY + path, params=params, timeout=15,
                                headers={"Authorization": f"Bearer {self.token}"}, allow_redirects=False)
        if response.status_code in (404, 410) and re.fullmatch(INVITEE_PATH + "|" + EVENT_PATH, path):
            return {"resource": {}}
        if response.status_code != 200:
            raise RuntimeError(f"Calendly consent read returned HTTP {response.status_code}")
        return response.json()

    def collection(self, path, params):
        seen = set()
        while True:
            page = self.get(path, {**params, "count": 100})
            yield from page["collection"]
            cursor = (page.get("pagination") or {}).get("next_page_token")
            if not cursor:
                return
            if cursor in seen or len(seen) >= 10:
                raise RuntimeError("Incomplete Calendly consent pagination")
            seen.add(cursor)
            params = {**params, "page_token": cursor}

    @staticmethod
    def booking_meeting(meeting):
        return (meeting.get("source") == "calendar" and
                str(meeting.get("note") or "").startswith("Event Name " + EVENT_NAME + " ") and
                bool(meeting.get("starts_at")))

    def for_meeting(self, meeting, lead):
        if not self.booking_meeting(meeting) or meeting.get("lead_id") != lead["id"]:
            return None
        if not self._organization:
            self._organization = self.get("/users/me")["resource"]["current_organization"]
        starts_at = utc(meeting["starts_at"])
        events = self.collection("/scheduled_events", {
            "organization": self._organization,
            "min_start_time": (starts_at - dt.timedelta(seconds=1)).isoformat(),
            "max_start_time": (starts_at + dt.timedelta(seconds=1)).isoformat(),
        })
        sources = []
        contacts_by_email = {}
        for contact in lead.get("contacts", []):
            for email in {str(row.get("email") or "").strip().casefold() for row in contact.get("emails", [])} - {""}:
                contacts_by_email.setdefault(email, []).append(contact)
        for event in events:
            if not self.matches_event(event, starts_at):
                continue
            path = event["uri"].removeprefix(CALENDLY)
            for email, contacts in contacts_by_email.items():
                if len(contacts) != 1:
                    continue
                for row in self.collection(path + "/invitees", {"email": email, "status": "active"}):
                    source = self.bind(meeting, lead, contacts[0], event, row)
                    if source:
                        sources.append(source)
        return sources[0] if len(sources) == 1 else None

    def refresh(self, source, meeting, lead):
        evidence = source["calendly"]
        event_path, invitee_path = (evidence[k].removeprefix(CALENDLY) for k in ("event", "invitee"))
        if not re.fullmatch(EVENT_PATH, event_path) or not re.fullmatch(INVITEE_PATH, invitee_path):
            raise ValueError("Invalid stored Calendly resource")
        if not self.booking_meeting(meeting) or meeting.get("lead_id") != lead["id"]:
            return None
        contacts = [c for c in lead.get("contacts", []) if c["id"] == source["contact_id"]]
        if len(contacts) != 1:
            return None
        event = self.get(event_path)["resource"]
        if event.get("uri") != evidence["event"] or not self.matches_event(event, utc(meeting["starts_at"])):
            return None
        invitee = self.get(invitee_path)["resource"]
        if invitee.get("uri") != evidence["invitee"]:
            return None
        return self.bind(meeting, lead, contacts[0], event, invitee)

    def matches_event(self, event, starts_at):
        return (event.get("status") == "active" and event.get("event_type") == self.event_type and
                re.fullmatch(EVENT_PATH, str(event.get("uri", "")).removeprefix(CALENDLY)) and
                str(event.get("uri", "")).startswith(CALENDLY + "/") and
                utc(event.get("start_time")) == starts_at)

    @staticmethod
    def bind(meeting, lead, contact, event, invitee):
        uri = str(invitee.get("uri") or "")
        email = str(invitee.get("email") or "").strip().casefold()
        email_contacts = [c["id"] for c in lead.get("contacts", []) if email and email in {
            str(row.get("email") or "").strip().casefold() for row in c.get("emails", [])}]
        if (not re.fullmatch(INVITEE_PATH, uri.removeprefix(CALENDLY)) or
                not uri.startswith(event["uri"] + "/invitees/") or invitee.get("event") != event["uri"] or
                invitee.get("status") != "active" or invitee.get("invitee_scheduled_by") or
                invitee.get("old_invitee") or invitee.get("rescheduled") or invitee.get("new_invitee") or
                email_contacts != [contact["id"]] or meeting.get("contact_id") not in (None, contact["id"])):
            return None
        submitted_at, meeting_created_at = utc(invitee.get("created_at")), utc(meeting["date_created"])
        if not dt.timedelta() <= meeting_created_at - submitted_at <= MAX_MEETING_SYNC_DELAY:
            return None
        consent = consent_answers(invitee)
        if not consent:
            return None
        phone, calls, transactional, promotional = consent
        current_phones = {close.normalized_phone(row.get("phone") or "") for row in contact.get("phones", [])}
        if current_phones != {phone}:
            return None
        return {"id": "calendly:" + uri.rsplit("/", 1)[-1], "organization_id": ORG,
                "lead_id": lead["id"], "contact_id": contact["id"], "date_created": submitted_at.isoformat(),
                "remote_phone": phone, "text": "Verified Calendly booking consent",
                "calendly": {"event": event["uri"], "event_type": event["event_type"], "invitee": uri,
                             "meeting_id": meeting["id"], "transactional_sms": transactional,
                             "promotional_sms": promotional, "calls": calls}}
