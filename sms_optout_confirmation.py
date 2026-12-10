"""Visible lead confirmation backed by an existing native phone block."""
from collections import Counter
import os

import mark_sms_optouts_dnc as close
from sms_optout_store import ORG
from sms_optout_common import timestamp

FIELD_NAME = "SMS Opt-Out"


def configured_field():
    return os.environ.get("SMS_OPTOUT_FIELD_ID")


def validate_field(key, field_id):
    field = close.request_json(f"{close.BASE_URL}/custom_field/lead/{field_id}/", key)
    if (field.get("id") != field_id or field.get("name") != FIELD_NAME or
            field.get("type") != "choices" or field.get("accepts_multiple_values") or
            not {"Yes", "No"}.issubset(field.get("choices") or []) or
            field.get("organization_id") != ORG):
        raise ValueError("SMS opt-out confirmation field configuration mismatch")


def confirm_sms_optout(store, evidence, key, blocks, field_id):
    if not field_id:
        return "disabled"
    phone = evidence["phone"]
    if phone not in blocks:
        return "not_currently_blocked"
    with store.phone_lock(phone):
        cutoff = store.cutoff(phone)
        # A later explicit opt-out can supersede a recorded consent cutoff.
        if cutoff and timestamp(evidence["message_at"]) <= timestamp(cutoff):
            return "consent_override"
        try:
            blocked = close.request_json(
                f"{close.BASE_URL}/blocked_phone_number/{blocks[phone]['id']}/", key)
        except close.CloseApiError as exc:
            if exc.status != 404:
                raise
            return "not_currently_blocked"
        if blocked.get("organization_id") != ORG or close.normalized_phone(blocked.get("phone")) != phone:
            raise ValueError("SMS opt-out confirmation block identity mismatch")
        lead_id = evidence["lead_id"]
        url = f"{close.BASE_URL}/lead/{lead_id}/"
        fields = "?_fields=id,organization_id,custom." + field_id
        lead = close.request_json(url + fields, key)
        if lead.get("id") != lead_id or lead.get("organization_id") != ORG:
            raise ValueError("SMS opt-out confirmation lead identity mismatch")
        event_key = f"sms-optout:{field_id}:{evidence['activity_id']}"
        current = lead.get("custom", {}).get(field_id, lead.get("custom." + field_id))
        if current != "Yes":
            store.event("sms_optout_intent", event_key + ":intent", evidence=evidence,
                        blocked=blocked, reason="Mirror verified native opt-out block in SMS Opt-Out field")
            close.request_json(url, key, "PUT", {"custom." + field_id: "Yes"})
            verified = close.request_json(url + fields, key)
            value = verified.get("custom", {}).get(field_id, verified.get("custom." + field_id))
            if verified.get("id") != lead_id or verified.get("organization_id") != ORG or value != "Yes":
                raise RuntimeError("SMS opt-out confirmation readback mismatch")
            action = "set_yes"
        else:
            action = "already_yes"
        store.event("sms_optout_verified", event_key + ":verified", evidence=evidence,
                    blocked=blocked, reason="SMS Opt-Out = Yes verified against current native block")
        return action


def reconcile_confirmations(store, key, blocks, field_id, *, apply=False):
    """Backfill only the visible field; never add a block or change lead status."""
    result = Counter()
    if not field_id:
        return {}
    for evidence in store.confirmation_candidates(field_id):
        if evidence["phone"] not in blocks:
            result["not_currently_blocked"] += 1
        elif apply:
            result[confirm_sms_optout(store, evidence, key, blocks, field_id)] += 1
        else:
            result["would_verify_confirmation"] += 1
    return dict(result)
