#!/usr/bin/env python3
"""Close API helpers and compatibility entry point for audited SMS opt-out controls.

Read-only by default. Pass --apply to record Lakebase evidence, set matching
leads DNC, and block clear opt-out sender numbers. Ambiguous requests are queued
for human review. --block-numbers remains accepted for command compatibility.
The scan considers inbound SMS only and treats clear opt-out requests as matches;
it does not match incidental uses of words like "stop" in ordinary conversation.

Usage:
    python mark_sms_optouts_dnc.py                 # review recent 60 days
    python mark_sms_optouts_dnc.py --days 60 --apply
    python mark_sms_optouts_dnc.py --since 2026-08-27 --until 2026-10-28

Requires CLOSE_API_KEY and the existing LAKEBASE_* configuration.
See SMS_OPTOUTS_DNC.md for evidence, review and unblock operations.
"""

import argparse
import base64
import datetime as dt
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

BASE_URL = "https://api.close.com/api/v1"
# Existing status mapping in sync_opp_lead_status.py: Do Not Contact.
DNC_STATUS_ID = "stat_U9MI7pqsvIjceTv3pCU7b1EghO8Q83h1HUcL6fGVyi6"
PAGE_SIZE = 100
BLOCK_REASON = "Inbound SMS opt-out"


class CloseApiError(RuntimeError):
    def __init__(self, status, method, url):
        self.status = status
        super().__init__(f"Close API returned HTTP {status} for {method} {url.split('?')[0]}")



def load_api_key():
    key = os.environ.get("CLOSE_API_KEY")
    if key:
        return key
    env_path = Path(__file__).resolve().parents[1] / ".env"
    if env_path.exists():
        for line in env_path.read_text(encoding="utf-8").splitlines():
            if line.strip().startswith("CLOSE_API_KEY="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise SystemExit("Set CLOSE_API_KEY in the environment or repository .env.")


def opt_out_reason(message):
    from sms_optout_policy import classify
    classification, reason = classify(message)
    return reason if classification == "clear" else None


def request_json(url, key, method="GET", payload=None):
    token = base64.b64encode(f"{key}:".encode()).decode()
    headers = {"Authorization": f"Basic {token}", "Content-Type": "application/json"}
    body = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    for attempt in range(6):
        try:
            with urllib.request.urlopen(req, timeout=45) as response:
                raw = response.read()
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as exc:
            if exc.code == 429 and attempt < 5:
                time.sleep(float(exc.headers.get("Retry-After", 2 ** attempt)))
                continue
            raise CloseApiError(exc.code, method, url) from None
        except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
            # A create may have succeeded before the connection was lost.
            if method in ("POST", "PUT", "DELETE") or attempt == 5:
                raise RuntimeError(f"Close API request failed: {getattr(exc, 'reason', type(exc).__name__)}") from None
            time.sleep(2 ** attempt)
    raise RuntimeError("Close API request exhausted retries.")


def list_sms_for_day(day, key):
    records = []
    skip = 0
    while True:
        params = {
            "_limit": PAGE_SIZE,
            "_skip": skip,
            "date_created__gte": day.isoformat(),
            "date_created__lt": (day + dt.timedelta(days=1)).isoformat(),
            "_fields": "id,date_created,direction,text,lead_id,remote_phone",
        }
        url = f"{BASE_URL}/activity/sms/?{urllib.parse.urlencode(params)}"
        response = request_json(url, key)
        page = response["data"]
        records.extend(page)
        if not response["has_more"]:
            break
        if not page:
            raise RuntimeError("Incomplete SMS pagination")
        skip += len(page)
    return records


def iter_days(since, until):
    day = since
    while day < until:
        yield day
        day += dt.timedelta(days=1)


def scan(since, until, key):
    candidates = {}
    scanned = 0
    for day in iter_days(since, until):
        rows = list_sms_for_day(day, key)
        scanned += len(rows)
        for row in rows:
            if row.get("direction") != "inbound":
                continue
            reason = opt_out_reason(row.get("text"))
            lead_id = row.get("lead_id")
            if reason and lead_id:
                candidate = candidates.setdefault(lead_id, {
                    "lead_id": lead_id,
                    "reason": reason,
                    "activity_ids": [],
                    "latest_activity": row.get("date_created"),
                    "examples": [],
                    "phone_numbers": [],
                    "unblockable_activity_count": 0,
                })
                candidate["activity_ids"].append(row.get("id"))
                phone = normalized_phone(row.get("remote_phone"))
                if phone:
                    if phone not in candidate["phone_numbers"]:
                        candidate["phone_numbers"].append(phone)
                else:
                    candidate["unblockable_activity_count"] += 1
                if row.get("date_created", "") > candidate["latest_activity"]:
                    candidate["latest_activity"] = row.get("date_created")
                    candidate["reason"] = reason
                if len(candidate["examples"]) < 3 and row.get("text") not in candidate["examples"]:
                    candidate["examples"].append(row.get("text", "")[:240])
        print(f"Scanned {day.isoformat()}: {len(rows)} SMS activities; {len(candidates)} unique candidate leads.", file=sys.stderr)
    return scanned, candidates


def get_lead(lead_id, key):
    fields = urllib.parse.urlencode({"_fields": "id,display_name,status_id,status_label"})
    return request_json(f"{BASE_URL}/lead/{lead_id}/?{fields}", key)


def normalized_phone(value):
    """Accept explicit international numbers only; never infer a country code."""
    if not isinstance(value, str):
        return None
    phone = re.sub(r"[\s().-]", "", value)
    return phone if re.fullmatch(r"\+[1-9][0-9]{7,14}", phone) else None


def list_blocked_numbers(key):
    blocked = set()
    skip = 0
    while True:
        params = urllib.parse.urlencode({"_limit": PAGE_SIZE, "_skip": skip,
                                         "_fields": "id,phone"})
        page = request_json(f"{BASE_URL}/blocked_phone_number/?{params}", key)
        rows = page["data"]
        for row in rows:
            phone = normalized_phone(row.get("phone"))
            if phone:
                blocked.add(phone)
        if not page["has_more"]:
            return blocked
        if not rows:
            raise RuntimeError("Blocked-number pagination returned an incomplete page")
        skip += len(rows)


def block_number(phone, key, blocked):
    if phone in blocked:
        return "already_blocked"
    try:
        created = request_json(f"{BASE_URL}/blocked_phone_number/", key, "POST",
                               {"phone": phone, "reason": BLOCK_REASON})
    except RuntimeError:
        # Reconcile a duplicate race or an unknown create outcome before retrying.
        blocked.update(list_blocked_numbers(key))
        if phone in blocked:
            return "already_blocked"
        raise
    verified = request_json(f"{BASE_URL}/blocked_phone_number/{created['id']}/", key)
    if normalized_phone(verified.get("phone")) != phone:
        raise RuntimeError("Blocked-number verification did not match the sender")
    blocked.add(phone)
    return "blocked_number"


def main():
    # Keep the original entry point, but all writes now require Lakebase evidence.
    from sms_optout_controls import main as audited_main
    arguments = sys.argv[1:]
    if "--days" not in arguments and "--since" not in arguments:
        arguments = ["--days", "60", *arguments]
    return audited_main(["scan", *arguments])


if __name__ == "__main__":
    raise SystemExit(main())
