"""Reconnection preview using read-only Close access and audit history.

No CRM mutation or review approval is available in this module. The separate
preview queue cannot be mistaken for the existing opt-out approval queue.
"""
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import html
import json
import os
from pathlib import Path
import re
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

import mark_sms_optouts_dnc as close
from sms_optout_common import timestamp
from sms_optout_calendly import SIGNAL_KIND as CALENDLY_SIGNAL
from sms_optout_policy import classify
from sms_optout_reconnection_policy import (
    RULE_VERSION, QUALIFICATION_API_KEY_ID, QUALIFICATION_USER_ID,
    TRANSACTIONAL_CONSENT_FIELD, SMS_OPTOUT_FIELD, NEW_STATUS_ID,
    affirmative_qualification, is_qualification_note, plain_note, reconnect_reason,
)
from sms_optout_store import COMPANY, ORG

UTC = dt.timezone.utc
PACIFIC = ZoneInfo("America/Los_Angeles")
PAGE_LIMIT = 100
MAX_SKIP = 35000


def field_value(record, field_id):
    return record.get("custom", {}).get(field_id, record.get("custom." + field_id))


def phone_numbers(contact):
    return {number for item in contact.get("phones", [])
            if (number := close.normalized_phone(item.get("phone", "")))}


class ReadOnlyClose:
    def __init__(self, key):
        self.key = key
        self.requests = 0

    def get(self, path, params=None):
        # The transport intentionally exposes no method or payload argument.
        self.requests += 1
        url = close.BASE_URL + path + ("?" + urlencode(params) if params else "")
        result = close.request_json(url, self.key)
        if result.get("organization_id", ORG) != ORG:
            raise ValueError("Close organization mismatch")
        return result

    def rows(self, path, params=None):
        params = dict(params or {})
        seen, records, skip = set(), [], 0
        while True:
            page = self.get(path, {**params, "_limit": PAGE_LIMIT, "_skip": skip})
            batch = page["data"]
            for row in batch:
                if row.get("organization_id") != ORG:
                    raise ValueError("Cross-organization row in preview")
                if not row.get("id") or row["id"] in seen:
                    raise RuntimeError("Unstable or unidentified pagination; rerun preview")
                seen.add(row["id"])
                records.append(row)
            if not page["has_more"]:
                return records
            skip += len(batch)
            if not batch or skip > MAX_SKIP:
                raise RuntimeError("Incomplete preview pagination; use a narrower window")

    def events(self, params):
        result, seen, cursor = [], set(), None
        while True:
            page = self.get("/event/", {**params, "_limit": 50,
                                      **({"_cursor": cursor} if cursor else {})})
            result.extend(page["data"])
            cursor = page.get("cursor_next")
            if not cursor:
                return result
            if cursor in seen:
                raise RuntimeError("Repeated event cursor")
            seen.add(cursor)

    def inbound_sms(self, since, until, fields):
        def condition(field_name, condition):
            return {"type": "field_condition", "field": {"type": "regular_field",
                    "object_type": "activity.sms", "field_name": field_name}, "condition": condition}
        end_date = until.date() + (dt.timedelta(days=1) if until.time() != dt.time() else dt.timedelta())
        query = {"type": "and", "queries": [
            {"type": "object_type", "object_type": "activity.sms"},
            condition("direction", {"type": "term", "values": ["inbound"]}),
            condition("date_created", {"type": "moment_range",
                "on_or_after": {"type": "fixed_local_date", "value": since.date().isoformat(), "which": "start"},
                "before": {"type": "fixed_local_date", "value": end_date.isoformat(), "which": "start"}})]}
        records, seen, cursors, cursor = [], set(), set(), None
        while True:
            body = {"query": query, "_fields": {"activity.sms": fields.split(",")}, "_limit": 200,
                    "sort": [{"field": {"type": "regular_field", "object_type": "activity.sms",
                                         "field_name": "date_created"}, "direction": "asc"}]}
            if cursor:
                body["cursor"] = cursor
            # This is Close's documented read-only search, never an object write.
            self.requests += 1
            page = close.request_json(close.BASE_URL + "/data/search/", self.key, "POST", body)
            for row in page["data"]:
                if row.get("organization_id") != ORG or row.get("direction") != "inbound":
                    raise ValueError("Inbound search scope mismatch")
                if not row.get("id") or row["id"] in seen:
                    raise RuntimeError("Unstable inbound search pagination")
                seen.add(row["id"])
                if since <= timestamp(row["date_created"]) < until:
                    records.append(row)
            cursor = page.get("cursor")
            if len(seen) >= 10000:
                raise RuntimeError("Inbound search reached its result cap; narrow the window")
            if not cursor:
                return records
            if cursor in cursors:
                raise RuntimeError("Repeated inbound search cursor")
            cursors.add(cursor)

    def dnc_leads(self):
        # A changing search can repeat a row and skip another. Never merge pages
        # across scans or act on a partial phone index. Shift the page boundary
        # once, before any reconnection actions, within the child timeout.
        for limit in (200, 150):
            records = self._read_dnc_pages(limit)
            if records is not None:
                return records
        raise RuntimeError("Unstable DNC search pagination")

    def _read_dnc_pages(self, limit):
        query = {"type": "and", "queries": [
            {"type": "object_type", "object_type": "lead"},
            {"type": "field_condition", "field": {"type": "regular_field", "object_type": "lead", "field_name": "status_id"},
             "condition": {"type": "reference", "reference_type": "status.lead", "object_ids": [close.DNC_STATUS_ID]}}]}
        records, seen, cursors, cursor = [], set(), set(), None
        while True:
            body = {"query": query, "_fields": {"lead": ["id", "organization_id", "display_name", "status_id", "contacts"]},
                    "_limit": limit, "sort": [{"field": {"type": "regular_field", "object_type": "lead", "field_name": "date_created"}, "direction": "asc"}]}
            if cursor:
                body["cursor"] = cursor
            self.requests += 1
            page = close.request_json(close.BASE_URL + "/data/search/", self.key, "POST", body)
            cursor = page.get("cursor")
            if cursor and (cursor in cursors or not page["data"]):
                raise RuntimeError("Repeated or empty DNC search cursor")
            for row in page["data"]:
                if row.get("organization_id") != ORG or row.get("status_id") != close.DNC_STATUS_ID:
                    raise ValueError("DNC search scope mismatch")
                if not isinstance(row.get("id"), str) or not row["id"].strip():
                    raise RuntimeError("Missing DNC lead identity")
                if row["id"] in seen:
                    return None
                seen.add(row["id"])
                records.append(row)
            if len(seen) >= 10000:
                raise RuntimeError("DNC search reached its result cap")
            if not cursor:
                return records
            cursors.add(cursor)

    def identity(self, path, object_id):
        row = self.get(path + object_id + "/")
        if row.get("id") != object_id or row.get("organization_id") != ORG:
            raise ValueError("Preview object identity mismatch")
        return row


class AuditHistory:
    def __init__(self, connection):
        self.connection = connection

    def restrictions(self, lead_id, phones):
        # Include permanently retained opt-out evidence even if Close's SMS was
        # deleted. Undecided opt-out language is a hold, never renewed consent.
        rows = self.connection.execute("""SELECT m.activity_id,m.lead_id,m.phone,
            m.message_at,m.classification,m.reason FROM app.sms_optout_messages m
            WHERE m.company_id=%s AND (m.lead_id=%s OR m.phone=ANY(%s))
            AND NOT EXISTS (SELECT 1 FROM app.sms_optout_actions a
                WHERE a.company_id=m.company_id AND a.activity_id=m.activity_id
                AND a.kind='review_dismissed')""", (COMPANY, lead_id, list(phones))).fetchall()
        return [{"at": timestamp(r["message_at"]), "id": r["activity_id"],
                 "phone": r["phone"], "kind": "recorded_optout" if r["classification"] == "clear" else "unresolved_optout_review"}
                for r in rows]


def activity_time(row):
    return timestamp(row.get("activity_at") or row["date_created"])


def day_windows(since, until):
    start = since
    while start < until:
        end = min(dt.datetime.combine(start.date() + dt.timedelta(days=1), dt.time(), UTC), until)
        yield start, end
        start = end


def activities(client, path, since, until, **filters):
    common = "id,organization_id,lead_id,contact_id,date_created,activity_at,source,created_by"
    fields = common + {"/activity/note/": ",note", "/activity/meeting/": ",note,starts_at",
                       "/activity/sms/": ",direction,text,remote_phone"}[path]
    def read(window):
        start, end = window
        if path == "/activity/sms/":
            return client.inbound_sms(start, end, fields)
        return client.rows(path, {**filters, "date_created__gte": start.isoformat(),
                                 "date_created__lt": end.isoformat(), "_order_by": "date_created", "_fields": fields})
    with ThreadPoolExecutor(max_workers=4) as pool:
        batches = list(pool.map(read, day_windows(since, until)))
    return [row for batch in batches for row in batch]


def last_dnc_time(changes):
    dates = [activity_time(row) for row in changes if row.get("new_status_id") == close.DNC_STATUS_ID]
    return max(dates) if dates else None


def restrictions_for(lead_id, sms, audit, phones, dnc_at):
    restrictions = audit.restrictions(lead_id, phones)
    for row in sms:
        if row.get("direction") == "inbound" and classify(row.get("text"))[0] != "ignore":
            restrictions.append({"at": activity_time(row), "id": row["id"], "kind": "optout_sms"})
    if dnc_at:
        restrictions.append({"at": dnc_at, "id": None, "kind": "lead_dnc_change"})
    return restrictions


def current_restriction(lead, blocks):
    phones = {number for contact in lead.get("contacts", []) for number in phone_numbers(contact)}
    return (lead.get("status_id") == close.DNC_STATUS_ID or bool(phones & blocks.keys()) or
            field_value(lead, SMS_OPTOUT_FIELD) == "Yes")


def verify_qualification(client, note, contact, receipt=None):
    if not is_qualification_note(note):
        return "qualification_heading_changed", None
    if not affirmative_qualification(note):
        return "qualification_has_no_single_affirmative_consent", None
    if note.get("source") != "api" or note.get("created_by") != QUALIFICATION_USER_ID:
        return "unverified_qualification_author", None
    events = client.events({"object_id": note["id"], "action": "created"}) or (receipt or {}).get("note_events", [])
    if len(events) != 1:
        return "creation_event_unavailable_or_ambiguous", None
    event = events[0]
    original = event.get("data") or {}
    if (event.get("api_key_id") != QUALIFICATION_API_KEY_ID or
            event.get("user_id") != QUALIFICATION_USER_ID or
            event.get("organization_id") != ORG or event.get("object_id") != note["id"] or
            original.get("lead_id") != note["lead_id"] or
            original.get("contact_id") != contact["id"] or
            plain_note(original) != plain_note(note)):
        return "qualification_provenance_or_content_changed", None
    created_at = timestamp(note["date_created"])
    event_at = timestamp(event["date_created"] + "Z" if not re.search(r"(?:Z|[+-]\d\d:\d\d)$", event["date_created"])
                         else event["date_created"])
    if abs((event_at - created_at).total_seconds()) > 5 or activity_time(note) != created_at:
        return "backdated_or_delayed_qualification", None
    # Bind consent to the phone actually present at the time of this note,
    # rather than trusting a potentially edited current contact phone.
    snapshots = client.events({"object_type": "contact", "object_id": contact["id"]})
    snapshots += (receipt or {}).get("contact_events", [])
    historical = []
    for item in snapshots:
        raw_at = item["date_created"]
        at = timestamp(raw_at + "Z" if not re.search(r"(?:Z|[+-]\d\d:\d\d)$", raw_at) else raw_at)
        if at <= created_at and item.get("action") in {"created", "updated"}:
            historical.append((at, item))
    if not historical:
        return "submitted_phone_snapshot_unavailable", None
    original_contact = max(historical, key=lambda value: value[0])[1].get("data") or {}
    if (original_contact.get("organization_id") != ORG or
            original_contact.get("id") != contact["id"] or
            original_contact.get("lead_id") != note["lead_id"] or
            phone_numbers(original_contact) != phone_numbers(contact)):
        return "submitted_phone_changed_or_unverified", None
    return None, event["id"]


def native_block_time(value):
    """Close blocked-number timestamps use UTC, including timezone-less responses."""
    parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return timestamp(parsed)


def evaluate_qualification(client, note, lead, history, blocks, dnc_phones, target_status, *,
                           resume=False, receipt=None, signal_kind="qualification_note"):
    at = activity_time(note)
    result = signal_row(note, lead, signal_kind, at)
    calendly = signal_kind == CALENDLY_SIGNAL
    contacts = [c for c in lead.get("contacts", []) if c["id"] == note.get("contact_id")]
    if len(contacts) != 1 or len(phone_numbers(contacts[0])) != 1:
        return decision(result, "review", "missing_or_ambiguous_contact_phone")
    contact = client.identity("/contact/", contacts[0]["id"])
    if contact.get("lead_id") != lead["id"] or phone_numbers(contact) != phone_numbers(contacts[0]):
        return decision(result, "review", "contact_identity_or_phone_changed")
    phone = next(iter(phone_numbers(contact)))
    result["phone_masked"] = "…" + phone[-4:]
    if history["dnc_at"] and at <= history["dnc_at"]:
        return decision(result, "retain_restriction", "qualification_precedes_latest_dnc")
    later = [r for r in history["restrictions"] if r["at"] >= at]
    if later:
        return decision(result, "retain_restriction", "later_or_same_time_optout_or_review")
    if calendly:
        if note["remote_phone"] != phone:
            return decision(result, "review", "calendly_consent_phone_changed")
        if not note["calendly"]["transactional_sms"]:
            return decision(result, "review", "calendly_transactional_sms_consent_missing")
        if not note["calendly"]["calls"]:
            return decision(result, "review", "calendly_sms_consent_only")
    block = blocks.get(phone)
    if block:
        try:
            block_at = native_block_time(block["date_created"])
        except (KeyError, TypeError, ValueError, AttributeError):
            block_at = None
        if block_at is None or block_at >= at:
            return decision(result, "review", "native_block_is_newer_or_its_timing_is_unknown")
        legacy_audited = (
            block.get("reason") == "SMS opt-out; Close Do Not Contact lead" and
            block.get("created_by") == "user_hqv8aEy844FqW29HDFof8hPyBiJx1XBxaDkdUtqc1Qp" and
            any(r.get("kind") == "recorded_optout" and r.get("phone") == phone
                for r in history["restrictions"]))
        if block.get("reason") != close.BLOCK_REASON and not legacy_audited:
            return decision(result, "review", "native_block_reason_requires_review")
    if not calendly:
        issue, event_id = verify_qualification(client, note, contact, receipt)
        if issue:
            return decision(result, "review", issue)
        result["creation_event_id"] = event_id
        previous_notes = client.rows("/activity/note/", {"lead_id": lead["id"]})
        if history["dnc_at"] and any(
                n["id"] != note["id"] and plain_note(n) == plain_note(note) and
                activity_time(n) <= history["dnc_at"] for n in previous_notes):
            return decision(result, "review", "possible_replay_of_pre_dnc_qualification")
        if str(field_value(contact, TRANSACTIONAL_CONSENT_FIELD)).lower() != "true":
            return decision(result, "review", "current_contact_consent_not_affirmative")
    if not history["dnc_at"] and lead.get("status_id") == close.DNC_STATUS_ID:
        return decision(result, "review", "dnc_timing_unavailable")
    if dnc_phones.get(phone, set()) - {lead["id"]}:
        return decision(result, "review", "phone_shared_with_another_dnc_lead")
    duplicates = client.rows("/lead/", {"query": 'phone:"' + phone + '"',
        "_fields": "id,organization_id,contacts,status_id"})
    matches = {r["id"] for r in duplicates
               if any(phone in phone_numbers(c) for c in r.get("contacts", []))}
    if matches != {lead["id"]}:
        return decision(result, "review", "phone_matches_multiple_or_unverified_leads")
    other_phones = {p for c in lead.get("contacts", []) for p in phone_numbers(c)} - {phone}
    if other_phones & blocks.keys():
        return decision(result, "review", "another_lead_phone_remains_blocked")
    # Existing opportunity sync can otherwise immediately restore DNC.
    if any("do not contact" in o.get("status_label", "").lower()
           for o in lead.get("opportunities", [])):
        return decision(result, "review", "dnc_opportunity_needs_coordinated_restoration")
    preserved_status = (receipt or {}).get("preserved_status_id")
    if preserved_status and lead.get("status_id") != preserved_status:
        return decision(result, "review", "lead_status_changed_during_restoration")
    if receipt and not preserved_status and lead.get("status_id") != close.DNC_STATUS_ID and not (
            resume and lead.get("status_id") == NEW_STATUS_ID):
        return decision(result, "review", "lead_status_changed_during_restoration")
    if not lead.get("status_id"):
        return decision(result, "review", "lead_status_unavailable")
    result["proposed_actions"] = (["Remove the exact phone block"] if phone in blocks else []) + [
        "Record the consent cutoff and preserve original opt-out evidence",
        ("Change lead from Do Not Contact to " + target_status["label"]
         if lead.get("status_id") == close.DNC_STATUS_ID else "Preserve current lead status"),
        "Clear SMS Opt-Out only after verifying all lead phone restrictions",
        "Verify carrier resubscription before outbound SMS; do not enroll or send automatically",
    ]
    reason = "verified_calendly_consent_after_latest_restriction" if calendly else "verified_qualification_after_latest_restriction"
    return decision(result, "would_restore", reason)


def signal_row(source, lead, kind, at):
    return {"lead_id": lead["id"], "lead_name": lead.get("display_name") or lead.get("name") or lead["id"],
            "close_url": "https://app.close.com/lead/" + lead["id"] + "/",
            "activity_id": source["id"], "signal": kind, "signal_at": at.isoformat(),
            "signal_at_pacific": at.astimezone(PACIFIC).strftime("%b %d, %Y %I:%M %p %Z"),
            "current_status": lead.get("status_label"), "proposed_actions": []}


def decision(row, outcome, reason):
    return {**row, "outcome": outcome, "reason": reason}


def evaluate_message(message, lead, history):
    reason = reconnect_reason(message.get("text"))
    at = activity_time(message)
    if (not reason or not history["dnc_at"] or at <= history["dnc_at"] or
            lead.get("status_id") != close.DNC_STATUS_ID):
        return None
    if any(r["at"] >= at for r in history["restrictions"]):
        return None
    result = signal_row(message, lead, "inbound_sms", at)
    phone = close.normalized_phone(message.get("remote_phone", ""))
    result["phone_masked"] = "…" + phone[-4:] if phone else "unverified"
    result["message_excerpt"] = (message.get("text") or "")[:600]
    result["proposed_actions"] = ["Human review only; preserve DNC and all phone blocks"]
    return decision(result, "review", reason)


def preview(client, audit, since, until, *, progress=None, calendly=None, calendly_sources=None):
    if since >= until:
        raise ValueError("Preview window must have a positive duration")
    statuses = client.rows("/status/lead/")
    target = next((r for r in statuses if r["id"] == NEW_STATUS_ID), None)
    if target is None or target["label"] != "🆕 New":
        raise ValueError("Proposed return status configuration changed")
    notes = activities(client, "/activity/note/", since, until)
    qualifications = [r for r in notes if is_qualification_note(r)]
    if progress:
        progress({"stage": "qualification_scan_complete", "notes": len(notes),
                  "qualification_notes": len(qualifications)})
    messages = activities(client, "/activity/sms/", since, until, direction="inbound")
    if any(m.get("direction") != "inbound" for m in messages):
        raise ValueError("Inbound SMS filter was not respected")
    if progress:
        progress({"stage": "inbound_scan_complete", "messages": len(messages)})
    dnc_leads = client.dnc_leads()
    if any(r["status_id"] != close.DNC_STATUS_ID for r in dnc_leads):
        raise ValueError("DNC query returned another status")
    dnc_index = {r["id"]: r for r in dnc_leads}
    dnc_phones = defaultdict(set)
    for lead in dnc_leads:
        for contact in lead.get("contacts", []):
            for phone in phone_numbers(contact):
                dnc_phones[phone].add(lead["id"])
    blocks = {close.normalized_phone(r["phone"]): r for r in client.rows("/blocked_phone_number/")}
    if None in blocks:
        raise ValueError("Invalid blocked phone number")
    grouped_notes, grouped_messages, grouped_meetings = defaultdict(list), defaultdict(list), defaultdict(list)
    for note in qualifications:
        grouped_notes[note["lead_id"]].append(note)
    for message in messages:
        if message["lead_id"] in dnc_index and reconnect_reason(message.get("text")):
            grouped_messages[message["lead_id"]].append(message)
    if calendly:
        for meeting in activities(client, "/activity/meeting/", since, until):
            if meeting.get("lead_id") and calendly.booking_meeting(meeting):
                grouped_meetings[meeting["lead_id"]].append(meeting)
    lead_ids = sorted(set(grouped_notes) | set(grouped_messages) | set(grouped_meetings))
    results, counts = [], Counter(notes_scanned=len(notes), qualification_notes=len(qualifications),
                                   inbound_sms_scanned=len(messages), current_dnc_leads=len(dnc_index),
                                   would_restore=0, review=0, retain_restriction=0)
    if calendly:
        counts.update(calendly_meetings=sum(map(len, grouped_meetings.values())), calendly_bookings_verified=0)
    for index, lead_id in enumerate(lead_ids):
        lead = client.identity("/lead/", lead_id)
        lead_phones = {p for c in lead.get("contacts", []) for p in phone_numbers(c)}
        duplicated_dnc = any(dnc_phones.get(p, set()) - {lead_id} for p in lead_phones)
        if not current_restriction(lead, blocks) and not duplicated_dnc:
            counts["unrestricted_leads_ignored"] += 1
            continue
        changes = client.rows("/activity/status_change/lead/", {"lead_id": lead_id})
        dnc_at = last_dnc_time(changes)
        sms = [r for r in client.rows("/activity/sms/", {"lead_id": lead_id,
               "_fields": "id,organization_id,lead_id,date_created,activity_at,direction,text,remote_phone"})
               if r.get("direction") == "inbound"]
        phones = {p for c in lead.get("contacts", []) for p in phone_numbers(c)}
        restrictions = restrictions_for(lead_id, sms, audit, phones, dnc_at)
        history = {"dnc_at": dnc_at, "restrictions": restrictions}
        candidates = []
        # Only the latest website qualification can drive a proposal for one lead.
        lead_notes = grouped_notes[lead_id]
        if lead_notes:
            latest = max(lead_notes, key=activity_time)
            row = evaluate_qualification(client, latest, lead, history, blocks, dnc_phones, target)
            candidates.append(row)
            counts["older_qualification_notes_ignored"] += len(lead_notes) - 1
        if grouped_meetings[lead_id]:
            sources = {}
            for meeting in grouped_meetings[lead_id]:
                source = calendly.for_meeting(meeting, lead)
                if source:
                    sources.setdefault(source["id"], source)
            if sources:
                counts["calendly_bookings_verified"] += len(sources)
                latest = max(sources.values(), key=activity_time)
                if calendly_sources is not None:
                    calendly_sources[latest["id"]] = latest
                candidates.append(evaluate_qualification(client, latest, lead, history, blocks, dnc_phones,
                                                        target, signal_kind=CALENDLY_SIGNAL))
        restores = [row for row in candidates if row["outcome"] == "would_restore"]
        chosen = max(restores, key=lambda row: timestamp(row["signal_at"]), default=None)
        results.extend(row for row in candidates if row["outcome"] != "would_restore" or row is chosen)
        for message in grouped_messages[lead_id]:
            row = evaluate_message(message, lead, history)
            if row:
                results.append(row)
        if progress and (index + 1) % 20 == 0:
            progress({"candidate_leads_checked": index + 1, "candidate_leads_total": len(lead_ids)})
    results.sort(key=lambda r: (r["outcome"], r["lead_name"].lower(), r["signal_at"]))
    counts.update(row["outcome"] for row in results)
    counts["unique_leads_would_restore"] = len({r["lead_id"] for r in results if r["outcome"] == "would_restore"})
    counts["unique_leads_for_review"] = len({r["lead_id"] for r in results if r["outcome"] == "review"})
    return {"mode": "dry_run", "writes_enabled": False, "rule_version": RULE_VERSION,
            "generated_at": dt.datetime.now(UTC).isoformat(), "window_utc": {
                "since_inclusive": since.isoformat(), "until_exclusive": until.isoformat()},
            "proposed_target_status": {"id": target["id"], "label": target["label"]},
            "summary": dict(counts), "rows": results,
            "limitations": ["Qualification-note creation time is a candidate receipt, not an independently verified form submission time. Replays or delays require source verification before live application.",
                "This preview covers website qualification notes, inbound Close SMS and, when configured, verified Calendly bookings.",
                "No CRM or database writes; message flags exist only in this separate preview report.",
                "DNC opportunity statuses and ambiguous identities require coordinated human review."]}


def write_report(report, destination):
    directory = Path(destination)
    directory.mkdir(mode=0o700, parents=True, exist_ok=False)
    for name, text in (("report.json", json.dumps(report, indent=2, ensure_ascii=False)),
                       ("report.html", render_html(report))):
        descriptor = os.open(directory / name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            stream.write(text)


def render_html(report):
    escape = lambda value: html.escape(str(value or ""), quote=True)
    reasons = {"possible_request_to_reconnect": "Message asks to reconnect; human review required.",
               "explicit_resubscribe_keyword": "Explicit resubscribe keyword; human review required.",
               "later_or_same_time_optout_or_review": "A later opt-out or unresolved removal request supersedes this qualification.",
               "qualification_precedes_latest_dnc": "The qualification was submitted before the latest DNC change.",
               "verified_qualification_after_latest_restriction": "Verified qualification consent follows the latest recorded restriction."}
    body = []
    labels = {"would_restore": "Proposed status restoration", "review": "Reconnection review — no automatic changes",
              "retain_restriction": "Keep current restrictions — consent is older than the restriction"}
    for outcome, label in labels.items():
        rows = [r for r in report["rows"] if r["outcome"] == outcome]
        body.append("<h2>" + escape(label) + " (" + str(len(rows)) + ")</h2>")
        if not rows:
            body.append("<p>No matching records.</p>")
            continue
        body.append("<table><thead><tr><th>Lead</th><th>Signal (Pacific)</th><th>Reason / evidence</th><th>Proposed action</th></tr></thead><tbody>")
        for row in rows:
            body.append('<tr><td><a href="' + escape(row["close_url"]) + '">' + escape(row["lead_name"]) +
                        "</a><br>" + escape(row.get("current_status")) + "<br>" + escape(row.get("phone_masked")) +
                        "</td><td>" + escape(row["signal"].replace("_", " ")) +
                        "<br>" + escape(row["signal_at_pacific"]) + "</td><td>" +
                        escape(reasons.get(row["reason"], row["reason"].replace("_", " "))) +
                        "<p>" + escape(row.get("message_excerpt")) + "</p><small>" + escape(row["activity_id"]) +
                        "</small></td><td>" + "<br>".join(escape(a) for a in row["proposed_actions"]) + "</td></tr>")
        body.append("</tbody></table>")
    return """<!doctype html><html lang="en"><meta charset="utf-8"><title>DNC reconnection dry run</title>
<style>body{font:15px system-ui;margin:36px;max-width:1400px;color:#17202a}table{border-collapse:collapse;width:100%}td,th{padding:12px;border:1px solid #ccd3da;text-align:left;vertical-align:top}th{background:#edf2f7}small{overflow-wrap:anywhere}p{line-height:1.5}a{color:#185b9d}</style>
<h1>DNC reconnection dry run</h1><p>No leads, phone blocks, consent fields, review queues or deployments were changed. Proposed return status: """ + escape(report["proposed_target_status"]["label"]) + "</p><p>Window: " + escape(report["window_utc"]) + "</p><pre>" + escape(json.dumps(report["summary"], indent=2)) + "</pre>" + "".join(body) + "<h2>Scope and limitations</h2><ul>" + "".join("<li>" + escape(item) + "</li>" for item in report["limitations"]) + "</ul></html>"
