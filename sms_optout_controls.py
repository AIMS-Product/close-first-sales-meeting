#!/usr/bin/env python3
"""Audited opt-out scan and explicitly authorized operator actions."""
import argparse
from collections import Counter
import csv
import datetime as dt
import json
import os
from pathlib import Path
import sys
from uuid import uuid4

import mark_sms_optouts_dnc as close
from sms_optout_policy import RULE_VERSION, classify
from sms_optout_store import ORG, Store, connect
from sms_optout_confirmation import configured_field, validate_field, confirm_sms_optout, reconcile_confirmations
from sms_optout_common import timestamp
from sms_optout_opportunities import enforce_opportunity_dnc


def blocked_numbers(key):
    result, skip = {}, 0
    while True:
        params = close.urllib.parse.urlencode({"_limit": close.PAGE_SIZE, "_skip": skip,
            "_fields": "id,phone,organization_id,date_created,reason"})
        page = close.request_json(f"{close.BASE_URL}/blocked_phone_number/?{params}", key)
        for row in page["data"]:
            if row["organization_id"] != ORG:
                raise ValueError("Close organization mismatch")
            phone = close.normalized_phone(row["phone"])
            if phone:
                result[phone] = row
        if not page["has_more"]:
            return result
        if not page["data"]:
            raise RuntimeError("Incomplete blocked-number list")
        skip += len(page["data"])


def read_message(row):
    classification, reason = classify(row.get("text"))
    if classification == "ignore":
        return None
    if not row.get("id"):
        raise ValueError("SMS evidence has no identity")
    phone = close.normalized_phone(row.get("remote_phone"))
    if not phone or not row.get("lead_id"):
        classification, reason = "review", "missing_sender_or_lead"
    return {"activity_id": row["id"], "lead_id": row.get("lead_id"), "phone": phone,
            "message": row.get("text") or "", "message_at": timestamp(row["date_created"]).isoformat(),
            "classification": classification, "reason": reason, "rule_version": RULE_VERSION}


def observe_block(store, evidence, blocked):
    store.event("block_observed", f"observed:{blocked['id']}:{evidence['activity_id']}",
                evidence=evidence, blocked=blocked,
                reason="Existing native block observed; historical association, not a contemporaneous decision receipt")


def remove_active_workflows(store, evidence, key):
    """Delete active Close workflow subscriptions for a verified DNC lead."""
    lead_id = evidence["lead_id"]
    removed = 0

    def get_subscription(subscription_id):
        try:
            return close.request_json(f"{close.BASE_URL}/sequence_subscription/{subscription_id}/", key)
        except close.CloseApiError as exc:
            if exc.status == 404:
                return None
            raise

    def remove(subscription_id, event_key):
        nonlocal removed
        store.event("workflow_remove_intent", event_key + ":intent", evidence=evidence,
                    sequence_subscription_id=subscription_id,
                    reason="Remove active workflow after verified DNC")
        current = get_subscription(subscription_id)
        if current is None:
            reason = "Workflow subscription is absent after committed removal intent"
        else:
            if current.get("lead_id") != lead_id:
                raise ValueError("Workflow subscription lead identity changed")
            if current.get("status") != "active":
                reason = "Workflow subscription is no longer active; left in place"
            else:
                try:
                    close.request_json(f"{close.BASE_URL}/sequence_subscription/{subscription_id}/", key, "DELETE")
                except RuntimeError:
                    # A timeout may follow a successful delete; the readback decides.
                    if get_subscription(subscription_id) is not None:
                        raise
                if get_subscription(subscription_id) is not None:
                    raise RuntimeError("Workflow subscription removal verification failed")
                removed += 1
                reason = "Active workflow subscription removed and verified"
        store.event("workflow_remove_verified", event_key + ":verified", evidence=evidence,
                    sequence_subscription_id=subscription_id, reason=reason)

    # Reconcile an interrupted DELETE before discovering fresh active enrollments.
    for intent in store.pending_workflow_removals(lead_id):
        subscription_id = intent["sequence_subscription_id"]
        if not subscription_id:
            raise ValueError("Workflow removal intent has no subscription identity")
        remove(subscription_id, intent["event_key"][:-len(":intent")])

    subscriptions, skip = [], 0
    while True:
        params = close.urllib.parse.urlencode({"lead_id": lead_id, "_limit": close.PAGE_SIZE,
                                              "_skip": skip})
        page = close.request_json(f"{close.BASE_URL}/sequence_subscription/?{params}", key)
        batch = page["data"]
        subscriptions.extend(batch)
        if not page.get("has_more"):
            break
        if not batch:
            raise RuntimeError("Incomplete workflow subscription pagination")
        skip += len(batch)
    for subscription in subscriptions:
        if subscription.get("status") != "active":
            continue
        subscription_id = subscription.get("id")
        if not subscription_id or subscription.get("lead_id") != lead_id:
            raise ValueError("Workflow subscription identity is incomplete")
        event_key = f"workflow-remove:{evidence['activity_id']}:{subscription_id}"
        remove(subscription_id, event_key)
    return removed


def count_active_workflows(lead_id, key):
    count, skip = 0, 0
    while True:
        params = close.urllib.parse.urlencode({"lead_id": lead_id, "_limit": close.PAGE_SIZE,
                                              "_skip": skip})
        page = close.request_json(f"{close.BASE_URL}/sequence_subscription/?{params}", key)
        subscriptions = page["data"]
        count += sum(subscription.get("status") == "active" for subscription in subscriptions)
        if not page.get("has_more"):
            return count
        if not subscriptions:
            raise RuntimeError("Incomplete workflow subscription pagination")
        skip += len(subscriptions)


def process_number(store, evidence, key, blocks, *, apply):
    phone = evidence["phone"]
    action_reason = "Human-approved opt-out review" if evidence["classification"] == "review" else "Verified explicit inbound opt-out"
    with store.phone_lock(phone):
        if phone in blocks:
            try:
                current = close.request_json(f"{close.BASE_URL}/blocked_phone_number/{blocks[phone]['id']}/", key)
            except close.CloseApiError as exc:
                if exc.status != 404:
                    raise
                blocks.pop(phone)
            else:
                if current.get("organization_id") != ORG or close.normalized_phone(current.get("phone")) != phone:
                    raise ValueError("Block identity changed")
                blocks[phone] = current
        prior = store.prior_block(phone)
        if prior and phone not in blocks:
            if apply:
                store.event("unblock_observed", "removed:" + prior["blocked_number_id"],
                    phone=phone, cutoff=prior["source_cutoff"], actor="Close manual unblock observed",
                    reason="Prior native block is absent; retain the prior trigger cutoff")
            cutoff = max(filter(None, (store.cutoff(phone), prior["source_cutoff"])))
        else:
            cutoff = store.cutoff(phone)
        if cutoff and timestamp(evidence["message_at"]) <= timestamp(cutoff):
            return "consent_override", "unchanged", 0
        lead_id = evidence["lead_id"]
        lead = close.request_json(f"{close.BASE_URL}/lead/{lead_id}/?_fields=id,organization_id,status_id", key)
        if lead.get("organization_id") != ORG or lead.get("id") != lead_id:
            raise ValueError("Close lead organization mismatch")
        if not apply:
            return (("already_blocked" if phone in blocks else "would_block_number"),
                    "would_check_dnc", count_active_workflows(lead_id, key))
        event_key = "block:" + evidence["activity_id"]
        if phone in blocks:
            if store.has_event(event_key + ":intent"):
                store.event("block_verified", event_key + ":verified", evidence=evidence, blocked=blocks[phone],
                            reason="Native block reconciled after a committed write intent")
            else:
                observe_block(store, evidence, blocks[phone])
            number_action = "already_blocked"
        else:
            store.event("block_intent", event_key + ":intent", evidence=evidence, reason=action_reason)
            try:
                created = close.request_json(f"{close.BASE_URL}/blocked_phone_number/", key, "POST",
                    {"phone": phone, "reason": close.BLOCK_REASON})
            except RuntimeError:
                refreshed = blocked_numbers(key)
                if phone not in refreshed:
                    raise
                created = refreshed[phone]
            verified = close.request_json(f"{close.BASE_URL}/blocked_phone_number/{created['id']}/", key)
            if verified.get("organization_id") != ORG or close.normalized_phone(verified.get("phone")) != phone:
                raise RuntimeError("Blocked-number readback mismatch")
            store.event("block_verified", event_key + ":verified", evidence=evidence, blocked=verified, reason=action_reason)
            blocks[phone] = verified
            number_action = "blocked_number"
        dual_key = "dual-dnc:" + evidence["activity_id"]
        store.event("dual_dnc_intent", dual_key + ":intent", evidence=evidence,
                    reason="Enforce lead and non-won opportunity Do Not Contact together")
        enforce_opportunity_dnc(store, evidence, key)
        dnc_key = "dnc:" + evidence["activity_id"]
        if lead["status_id"] == close.DNC_STATUS_ID:
            lead_action = "already_do_not_contact"
        else:
            lead = close.request_json(f"{close.BASE_URL}/lead/{lead_id}/?_fields=id,organization_id,status_id", key)
            if lead.get("organization_id") != ORG or lead.get("id") != lead_id:
                raise ValueError("Close lead identity changed")
            store.event("dnc_intent", dnc_key + ":intent", evidence=evidence, reason=action_reason)
            close.request_json(f"{close.BASE_URL}/lead/{lead_id}/", key, "PUT", {"status_id": close.DNC_STATUS_ID})
            lead = close.request_json(f"{close.BASE_URL}/lead/{lead_id}/?_fields=id,organization_id,status_id", key)
            if lead.get("status_id") != close.DNC_STATUS_ID or lead.get("organization_id") != ORG:
                raise RuntimeError("DNC verification mismatch")
            lead_action = "set_do_not_contact"
        if store.has_event(dnc_key + ":intent"):
            store.event("dnc_verified", dnc_key + ":verified", evidence=evidence, reason=action_reason)
        store.event("dual_dnc_verified", dual_key + ":verified", evidence=evidence,
                    reason="Lead DNC and non-won opportunity DNC verified; won deals preserved")
        return number_action, lead_action, remove_active_workflows(store, evidence, key)


def scan(store, key, since, until, *, apply=False):
    field_id = configured_field()
    messages, scanned = {}, 0
    for day in close.iter_days(since, until):
        rows = close.list_sms_for_day(day, key)
        scanned += len(rows)
        for row in rows:
            if row.get("direction") != "inbound":
                continue
            evidence = read_message(row)
            if evidence:
                messages[evidence["activity_id"]] = store.message(evidence) if apply else evidence
    for evidence in store.pending():
        messages[evidence["activity_id"]] = {**evidence, "human_approved": evidence["classification"] == "review"}
    for evidence in store.approved():
        messages[evidence["activity_id"]] = {**evidence, "human_approved": True}
    blocks = blocked_numbers(key) if messages or field_id else {}
    clear, reviews, numbers, leads = [], 0, Counter(), Counter()
    workflow_removals = 0
    for evidence in messages.values():
        if evidence["classification"] == "review" and not evidence.get("human_approved"):
            reviews += 1
            # Preserve evidence for pre-existing blocks without adding one.
            if apply and evidence["phone"] in blocks:
                observe_block(store, evidence, blocks[evidence["phone"]])
        else:
            clear.append(evidence)
    # Each source message remains in the log. One latest trigger per number/lead
    # drives native actions, so shared numbers still get every matched lead DNC.
    targets = {}
    for evidence in clear:
        pair = evidence["phone"], evidence["lead_id"]
        if pair not in targets or timestamp(evidence["message_at"]) > timestamp(targets[pair]["message_at"]):
            targets[pair] = evidence
    for evidence in sorted(targets.values(), key=lambda value: timestamp(value["message_at"])):
        number_action, lead_action, removed = process_number(store, evidence, key, blocks, apply=apply)
        numbers[number_action] += 1
        leads[lead_action] += 1
        workflow_removals += removed
        if apply and evidence.get("human_approved"):
            store.event("review_applied", "review-applied:" + evidence["activity_id"],
                        evidence=evidence, reason="Approved review processed: " + number_action)
    # Complete blocking/DNC enforcement before the optional display update.
    if field_id:
        validate_field(key, field_id)
    confirmations = reconcile_confirmations(store, key, blocks, field_id, apply=apply)
    return {"window_utc": {"since_inclusive": since.isoformat(), "until_exclusive": until.isoformat()},
            "sms_activities_scanned": scanned, "clear_messages": len(clear), "review_messages": reviews,
            "candidate_leads": len({value["lead_id"] for value in clear}),
            "lead_actions": dict(leads), "number_actions": dict(numbers),
            "updated_leads": leads["set_do_not_contact"],
            "workflow_subscriptions_removed": workflow_removals, "unblockable_activity_count": 0,
            "rule_version": RULE_VERSION, "sms_optout_confirmations": confirmations}


def unblock(store, key, phone, actor, reason, *, apply=False):
    with store.phone_lock(phone):
        blocks = blocked_numbers(key)
        if not apply:
            return {"action": "would_unblock" if phone in blocks else "already_unblocked", "apply": False}
        request_id = str(uuid4())
        cutoff = store.now()
        store.event("unblock_intent", request_id + ":intent", phone=phone,
                    actor=actor, reason=reason, cutoff=cutoff, blocked=blocks.get(phone))
        if phone in blocks:
            try:
                close.request_json(f"{close.BASE_URL}/blocked_phone_number/{blocks[phone]['id']}/", key, "DELETE")
            except RuntimeError:
                if phone in blocked_numbers(key):
                    raise
        if phone in blocked_numbers(key):
            raise RuntimeError("Unblock verification failed")
        store.event("unblock_verified", request_id + ":verified", phone=phone,
                    actor=actor, reason=reason, cutoff=cutoff, blocked=blocks.get(phone))
        return {"action": "unblocked", "apply": True, "lead_dnc_status": "unchanged"}


def review_decision(store, key, activity_id, actor, reason, decision, *, apply=False):
    evidence = store.get_message(activity_id)
    if not evidence:
        raise ValueError("Review item not found in this company")
    with store.phone_lock(evidence["phone"] or activity_id):
        return _review_decision(store, key, activity_id, actor, reason, decision, apply=apply)


def _review_decision(store, key, activity_id, actor, reason, decision, *, apply=False):
    evidence = store.get_message(activity_id)
    if not evidence or evidence["classification"] != "review":
        raise ValueError("Review item not found in this company")
    if decision == "approve" and (not evidence["phone"] or not evidence["lead_id"]):
        raise ValueError("Cannot approve without verified sender and lead")
    if not apply:
        return {"action": "would_" + decision, "apply": False}
    if store.has_event("review:" + activity_id):
        raise ValueError("Review item already decided")
    store.event("review_approved" if decision == "approve" else "review_dismissed",
                "review:" + activity_id, evidence=evidence, actor=actor, reason=reason)
    if decision == "approve":
        blocks = blocked_numbers(key)
        number_action, lead_action, workflow_removals = process_number(store, evidence, key, blocks, apply=True)
        store.event("review_applied", "review-applied:" + activity_id, evidence=evidence,
                    actor=actor, reason="Approved review processed: " + number_action)
        field_id = configured_field()
        if field_id:
            validate_field(key, field_id)
            confirm_sms_optout(store, evidence, key, blocks, field_id)
        return {"action": "approved", "number_action": number_action, "lead_action": lead_action,
                "workflow_subscriptions_removed": workflow_removals}
    return {"action": "dismissed"}


def load_env(path):
    if path:
        for line in Path(path).read_text().splitlines():
            if line.strip() and not line.lstrip().startswith("#") and "=" in line:
                name, value = line.split("=", 1)
                if name.startswith(("LAKEBASE_", "CLOSE_API_KEY", "SMS_OPTOUT_FIELD_ID", "DNC_CALENDLY_")):
                    os.environ.setdefault(name.strip(), value.strip().strip("\"'"))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", help="Existing SteelTrap env file for local operator use")
    sub = parser.add_subparsers(dest="command", required=True)
    scanner = sub.add_parser("scan")
    scanner.add_argument("--days", type=int, default=2)
    scanner.add_argument("--since")
    scanner.add_argument("--until")
    scanner.add_argument("--apply", action="store_true")
    scanner.add_argument("--block-numbers", action="store_true", help=argparse.SUPPRESS)
    scanner.add_argument("--show-matches", action="store_true", help=argparse.SUPPRESS)
    reconnect = sub.add_parser("reconnections", help="Read-only qualification and reconnection-message preview")
    reconnect.add_argument("--days", type=int, default=30)
    reconnect.add_argument("--since", help="Inclusive ISO timestamp or UTC date")
    reconnect.add_argument("--until", help="Exclusive ISO timestamp or UTC date; defaults to now")
    reconnect.add_argument("--output", required=True, help="New private directory for the named preview report")
    live = sub.add_parser("reconnections-live", help="Audited qualified opt-ins to New; messages remain review-only")
    live.add_argument("--days", type=int, default=2)
    live.add_argument("--since", help="Inclusive ISO timestamp or UTC date")
    live.add_argument("--until", help="Exclusive ISO timestamp or UTC date")
    live.add_argument("--apply", action="store_true")
    sub.add_parser("reconnection-review", help="Show aggregate pending reconnection review counts")
    for name in ("review", "audit"):
        export = sub.add_parser(name)
        export.add_argument("--output", required=True, help="Private CSV output path")
    for name in ("unblock", "approve", "dismiss"):
        action = sub.add_parser(name)
        action.add_argument("--phone" if name == "unblock" else "--activity-id", required=True)
        action.add_argument("--actor", required=True)
        action.add_argument("--reason", required=True)
        action.add_argument("--apply", action="store_true")
    args = parser.parse_args(argv)
    load_env(args.env_file)
    if args.command in ("approve", "dismiss", "unblock"):
        if not args.actor.strip() or not args.reason.strip():
            parser.error("Actor and reason must not be blank")
    if args.command == "unblock" and not close.normalized_phone(args.phone):
        parser.error("An explicit international phone number is required")
    if args.command in ("reconnections", "reconnections-live"):
        from sms_optout_calendly import CalendlyConsentSource
        from sms_optout_reconnections import AuditHistory, ReadOnlyClose, preview, write_report
        def preview_time(value):
            return timestamp(value + "T00:00:00Z" if len(value) == 10 else value)
        until = preview_time(args.until) if args.until else dt.datetime.now(dt.timezone.utc)
        since = preview_time(args.since) if args.since else until - dt.timedelta(days=args.days)
        if since >= until or args.days <= 0:
            parser.error("Preview window must have a positive duration")
        calendly = CalendlyConsentSource.configured()
        if args.command == "reconnections-live":
            from sms_optout_reconnection_live import run_live
            from sms_optout_reconnection_store import ReconnectionStore
            with connect() as connection:
                if args.apply:
                    result = run_live(ReconnectionStore(connection), close.load_api_key(), since, until,
                                      apply=True, calendly=calendly)
                else:
                    with connection.transaction():
                        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
                        result = run_live(ReconnectionStore(connection), close.load_api_key(), since, until,
                                          calendly=calendly)
            print(json.dumps(result))
            return 0
        # The original preview remains read-only and rejects --apply.
        with connect() as connection:
            with connection.transaction():
                connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
                result = preview(ReadOnlyClose(close.load_api_key()), AuditHistory(connection), since, until,
                                 calendly=calendly,
                                 progress=lambda counts: print(json.dumps(counts), file=sys.stderr, flush=True))
        write_report(result, args.output)
        print(json.dumps({"mode": "dry_run", "writes_enabled": False,
                          "window_utc": result["window_utc"], "summary": result["summary"],
                          "output": str(Path(args.output).resolve())}))
        return 0
    with connect() as connection:
        if args.command == "reconnection-review":
            from sms_optout_reconnection_store import ReconnectionStore
            with connection.transaction():
                connection.execute("SET TRANSACTION READ ONLY")
                rows = ReconnectionStore(connection).reconnection_reviews()
            print(json.dumps({"review_items": len(rows), "by_signal": dict(Counter(r['signal_kind'] for r in rows))}))
            return 0
        store = Store(connection)
        if args.command in ("review", "audit"):
            rows = store.rows(args.command)
            destination = Path(args.output)
            with destination.open("x", encoding="utf-8", newline="") as stream:
                os.chmod(destination, 0o600)
                if rows:
                    writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
                    writer.writeheader()
                    for row in rows:
                        writer.writerow({key: ("'" + value if isinstance(value, str) and
                            value.lstrip().startswith(("=", "+", "-", "@")) else value)
                            for key, value in row.items()})
            print(json.dumps({"exported_rows": len(rows), "kind": args.command}))
            return 0
        key = close.load_api_key()
        if args.command == "scan":
            until = dt.date.fromisoformat(args.until) if args.until else dt.datetime.now(dt.timezone.utc).date() + dt.timedelta(days=1)
            since = dt.date.fromisoformat(args.since) if args.since else until - dt.timedelta(days=args.days)
            if since >= until:
                parser.error("Scan window must have a positive duration")
            result = scan(store, key, since, until, apply=args.apply)
        elif args.command == "unblock":
            result = unblock(store, key, close.normalized_phone(args.phone), args.actor, args.reason, apply=args.apply)
        else:
            result = review_decision(store, key, args.activity_id, args.actor, args.reason, args.command, apply=args.apply)
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        if os.environ.get("DNC_PRIVATE_DIAGNOSTIC") != "1":
            raise
        from run_sms_optouts_dnc import child_diagnostic
        print(json.dumps(child_diagnostic(exc)), flush=True)
        raise SystemExit(1) from None
