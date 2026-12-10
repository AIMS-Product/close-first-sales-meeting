"""Keep non-won sales opportunities aligned with an audited lead opt-out."""
from uuid import uuid4

import mark_sms_optouts_dnc as close
from sms_optout_store import ORG

SALES_PIPELINE_ID = "pipe_78hyBUVS7IKikGEmstObu1"
DNC_OPPORTUNITY_STATUS_ID = "stat_P9TLh4NNjKZztUlaUI533dcxhSCXmfoL7DuC2gIuIzM"


def validate_opportunity(row, lead_id, opportunity_id=None):
    if (not row.get("id") or row.get("lead_id") != lead_id or
            row.get("organization_id") != ORG or
            row.get("pipeline_id") != SALES_PIPELINE_ID or
            row.get("status_type") not in {"active", "lost", "won"} or
            (opportunity_id and row["id"] != opportunity_id)):
        raise ValueError("Opt-out opportunity identity or pipeline mismatch")
    return row


def list_opportunities(lead_id, key):
    rows, skip = {}, 0
    while True:
        params = close.urllib.parse.urlencode({"lead_id": lead_id, "_limit": close.PAGE_SIZE, "_skip": skip})
        page = close.request_json(f"{close.BASE_URL}/opportunity/?{params}", key)
        for row in page["data"]:
            validate_opportunity(row, lead_id)
            if row["id"] in rows:
                raise RuntimeError("Overlapping opt-out opportunity pages")
            rows[row["id"]] = row
        if not page["has_more"]:
            return rows
        if not page["data"]:
            raise RuntimeError("Incomplete opt-out opportunity pagination")
        skip += len(page["data"])


def enforce_opportunity_dnc(store, evidence, key):
    """Write status only, preserve wins, and recover uncertain writes from readback."""
    lead_id = evidence["lead_id"]
    rows = list_opportunities(lead_id, key)
    pending = store.pending_opportunity_dnc(lead_id)
    target = close.request_json(f"{close.BASE_URL}/status/opportunity/{DNC_OPPORTUNITY_STATUS_ID}/", key)
    if (target.get("id") != DNC_OPPORTUNITY_STATUS_ID or target.get("organization_id") != ORG or
            target.get("pipeline_id") != SALES_PIPELINE_ID or target.get("type") != "active" or
            "do not contact" not in target.get("label", "").lower()):
        raise ValueError("Opportunity DNC status configuration mismatch")
    changed = 0
    # Include interrupted writes even if the opportunity no longer appears on the lead.
    for opportunity_id in sorted(set(rows) | {item["opportunity_id"] for item in pending}):
        url = f"{close.BASE_URL}/opportunity/{opportunity_id}/"
        try:
            current = close.request_json(url, key)
        except close.CloseApiError as error:
            if error.status != 404 or opportunity_id in rows:
                raise
            current = None
        if current is not None:
            validate_opportunity(current, lead_id, opportunity_id)
        intents = [item for item in pending if item["opportunity_id"] == opportunity_id]
        if current is not None and current["status_type"] != "won" and current["status_id"] != DNC_OPPORTUNITY_STATUS_ID:
            event_key = f"opportunity-dnc:{evidence['activity_id']}:{opportunity_id}:{uuid4()}"
            store.event("opportunity_dnc_intent", event_key + ":intent", evidence=evidence,
                        opportunity_id=opportunity_id, reason="Align non-won opportunity with explicit opt-out")
            intents.append({"event_key": event_key + ":intent"})
            # Re-read after the committed intent so a newly won deal stays won.
            current = validate_opportunity(close.request_json(url, key), lead_id, opportunity_id)
            if current["status_type"] != "won" and current["status_id"] != DNC_OPPORTUNITY_STATUS_ID:
                close.request_json(url, key, "PUT", {"status_id": DNC_OPPORTUNITY_STATUS_ID})
                current = validate_opportunity(close.request_json(url, key), lead_id, opportunity_id)
                if current["status_id"] != DNC_OPPORTUNITY_STATUS_ID:
                    raise RuntimeError("Opportunity DNC readback mismatch")
                changed += 1
        reason = ("Opportunity deleted; no status write required" if current is None else
                  "Closed/Won opportunity preserved" if current["status_type"] == "won" else
                  "Opportunity Do Not Contact verified")
        for intent in intents:
            store.event("opportunity_dnc_verified", intent["event_key"][:-len(":intent")] + ":verified",
                        evidence=evidence, opportunity_id=opportunity_id, reason=reason)
    return changed
