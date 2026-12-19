import contextlib
import datetime as dt
import unittest
from unittest.mock import patch

import sms_optout_controls as controls
from sms_optout_policy import classify, RULE_VERSION
from sms_optout_store import ORG

PHONE = "+15555550123"
EVIDENCE = {"activity_id": "acti_test", "lead_id": "lead_test", "phone": PHONE,
            "message": "STOP", "message_at": "2026-10-30T12:00:00+00:00",
            "classification": "clear", "reason": "explicit", "rule_version": RULE_VERSION}


class MemoryStore:
    def __init__(self):
        self.events = []
        self.messages = {}
        self.override = None
        self.prior = None

    @contextlib.contextmanager
    def phone_lock(self, phone):
        yield

    def event(self, kind, event_key, **values):
        if not self.has_event(event_key):
            self.events.append({"kind": kind, "event_key": event_key, **values})

    def has_event(self, key):
        return any(event["event_key"] == key for event in self.events)

    def message(self, evidence):
        self.messages[evidence["activity_id"]] = dict(evidence)
        return dict(evidence)

    def get_message(self, activity_id):
        return self.messages.get(activity_id)

    def approved(self):
        return []

    def pending(self):
        return []

    def cutoff(self, phone):
        values = [event["cutoff"] for event in self.events
                  if event["kind"].startswith("unblock_") and event.get("cutoff")]
        return max(values) if values else self.override

    def prior_block(self, phone):
        return self.prior

    def now(self):
        return dt.datetime(2026, 10, 30, 13, tzinfo=dt.timezone.utc)


class PolicyTests(unittest.TestCase):
    def test_only_clear_whole_message_requests_auto_act(self):
        for message in ("STOP", "stop!", "STOP ALL", "unsubscribe", "please unsubscribe",
                        "remove me", "Please remove me from your list.", "wrong number",
                        "Sorry, wrong number", "Don't text me", "don’t text me anymore",
                        "Please stop texting me"):
            with self.subTest(message=message):
                self.assertEqual(classify(message)[0], "clear")

    def test_plain_optouts_that_v1_sent_to_review_now_auto_act(self):
        # Real queued replies (no personal data) that are unambiguous opt-out requests.
        for message in ("END", "quit", "opt out", "Opt-out", "stop texting", "no stop", "No - stop",
                        "no and stop", "dude stop", "no time stop", "no ty! stop", "please remove me",
                        "You have wrong number stop", "you have a wrong number stop", "sorry, wrong number.",
                        "no. take me off your list", "lol take me off your list", "hell no! remove me",
                        "take me off the reach out list", "please take me off your call list", "go head and take me off. thanks.".replace("head", "ahead"),
                        "go ahead and stop contacting me.", "no thanks. you can stop contacting me",
                        "leave me alone", "no leave me alone", "lose my number", "no don't contact me"):
            with self.subTest(message=message):
                self.assertEqual(classify(message)[0], "clear")

    def test_not_interested_and_partial_keywords_still_need_a_human(self):
        for message in ("not interested", "I'm not interested at the moment", "no, not interested",
                        "CANCEL", "please cancel", "cancel the call, thanks!", "i have cancel", "have a hard stop at 3:30",
                        "how do i opt out?", "for sure before the end of the week",
                        "i have them already please stop text", "can you fucking stop texting",
                        "Not interested. STOP", "STOP but call tomorrow",
                        "take me off the dnc list", "take me off your no call list", "take me off the do-not call list",
                        "take me off the waiting list", "take me off the cancellation list", "dont call me now",
                        "please don't text me now", "no wrong number", "no, wrong number.", "no remove", "remove",
                        "you can remove", "okay to stop"):
            with self.subTest(message=message):
                self.assertNotEqual(classify(message)[0], "clear")

    def test_ambiguous_conflicting_quoted_and_hypothetical_requests_review(self):
        for message in ("Not interested", "Not interested. STOP", "Should I text STOP?",
                        'He said "STOP"', "Don't text me?", "STOP but call tomorrow",
                        "I don't want you to stop texting me", "Wrong number?",
                        "remove me if you can't help", "I'll stop by tomorrow. Don't text me."):
            with self.subTest(message=message):
                self.assertEqual(classify(message)[0], "review")

    def test_ordinary_text_never_auto_blocks(self):
        for message in ("that wasn't the end of the game", "I'll stop by tomorrow", "Thanks", "", None):
            with self.subTest(message=message):
                self.assertNotEqual(classify(message)[0], "clear")

    def test_missing_sender_goes_to_review_with_full_evidence(self):
        row = {"id": "sms", "lead_id": "lead", "text": "STOP\nplease", "date_created": "2026-10-30T12:00:00Z"}
        evidence = controls.read_message(row)
        self.assertEqual(evidence["classification"], "review")
        self.assertEqual(evidence["message"], row["text"])
        self.assertEqual(evidence["reason"], "missing_sender_or_lead")


class ActionTests(unittest.TestCase):
    def setUp(self):
        self.store = MemoryStore()
        workflow_removal = patch.object(controls, "remove_active_workflows", return_value=0)
        workflow_count = patch.object(controls, "count_active_workflows", return_value=0)
        workflow_removal.start()
        workflow_count.start()
        self.addCleanup(workflow_removal.stop)
        self.addCleanup(workflow_count.stop)
        opportunities = patch.object(controls, "enforce_opportunity_dnc", return_value=0)
        opportunities.start()
        self.addCleanup(opportunities.stop)
        self.block = {"id": "blkph_test", "phone": PHONE, "organization_id": ORG,
                      "date_created": "2026-10-30T12:01:00+00:00"}
        self.lead = {"id": "lead_test", "organization_id": ORG, "status_id": controls.close.DNC_STATUS_ID}

    def test_intent_precedes_create_and_verified_event_contains_native_time(self):
        writes = []
        def request(url, key, method="GET", payload=None):
            if method == "POST":
                self.assertTrue(self.store.has_event("block:acti_test:intent"))
                writes.append(payload)
                return self.block
            return self.lead if "/lead/" in url else self.block
        with patch.object(controls.close, "request_json", side_effect=request):
            result = controls.process_number(self.store, EVIDENCE, "fake", {}, apply=True)
        self.assertEqual(result[0], "blocked_number")
        self.assertEqual(writes, [{"phone": PHONE, "reason": controls.close.BLOCK_REASON}])
        verified = next(event for event in self.store.events if event["kind"] == "block_verified")
        self.assertEqual(verified["blocked"]["date_created"], self.block["date_created"])
        self.assertEqual(verified["evidence"]["message"], "STOP")

    def test_audit_write_failure_prevents_crm_write(self):
        with patch.object(self.store, "event", side_effect=RuntimeError("database down")), \
                patch.object(controls.close, "request_json", return_value=self.lead) as request:
            with self.assertRaises(RuntimeError):
                controls.process_number(self.store, EVIDENCE, "fake", {}, apply=True)
        self.assertTrue(all(len(call.args) < 3 or call.args[2] == "GET" for call in request.call_args_list))

    def test_wrong_close_tenant_never_gets_a_block(self):
        with patch.object(controls.close, "request_json", return_value={**self.lead, "organization_id": "other"}) as request:
            with self.assertRaises(ValueError):
                controls.process_number(self.store, EVIDENCE, "fake", {}, apply=True)
        self.assertEqual(request.call_count, 1)
        self.assertFalse(self.store.events)

    def test_consent_override_prevents_old_message_reblock_or_dnc_write(self):
        self.store.override = dt.datetime(2026, 10, 30, 13, tzinfo=dt.timezone.utc)
        with patch.object(controls.close, "request_json") as request:
            result = controls.process_number(self.store, EVIDENCE, "fake", {}, apply=True)
        self.assertEqual(result, ("consent_override", "unchanged", 0))
        request.assert_not_called()

    def test_fresh_optout_after_consent_is_blocked(self):
        self.store.override = dt.datetime(2026, 10, 30, 11, tzinfo=dt.timezone.utc)
        with patch.object(controls.close, "request_json", side_effect=[self.lead, self.block, self.block]):
            self.assertEqual(controls.process_number(self.store, EVIDENCE, "fake", {}, apply=True)[0], "blocked_number")

    def test_manual_native_unblock_is_respected(self):
        self.store.prior = {"blocked_number_id": self.block["id"], "source_cutoff": controls.timestamp(EVIDENCE["message_at"])}
        with patch.object(controls.close, "request_json", side_effect=controls.close.CloseApiError(404, "GET", "fake")) as request:
            result = controls.process_number(self.store, EVIDENCE, "fake", {PHONE: self.block}, apply=True)
        self.assertEqual(result, ("consent_override", "unchanged", 0))
        self.assertTrue(any(event["kind"] == "unblock_observed" for event in self.store.events))
        self.assertEqual(request.call_count, 1)

    def test_unknown_create_is_reconciled_and_logged(self):
        with patch.object(controls.close, "request_json", side_effect=[self.lead, RuntimeError("unknown"), self.block]), \
                patch.object(controls, "blocked_numbers", return_value={PHONE: self.block}):
            result = controls.process_number(self.store, EVIDENCE, "fake", {}, apply=True)
        self.assertEqual(result[0], "blocked_number")
        self.assertTrue(self.store.has_event("block:acti_test:verified"))

    def test_preview_makes_no_database_or_native_writes(self):
        with patch.object(controls.close, "request_json", return_value=self.lead) as request:
            result = controls.process_number(self.store, EVIDENCE, "fake", {}, apply=False)
        self.assertEqual(result[0], "would_block_number")
        self.assertFalse(self.store.events)
        self.assertEqual(request.call_count, 1)

    def test_unblock_requires_committed_intent_and_verifies_removal(self):
        def request(url, key, method="GET", payload=None):
            self.assertEqual(method, "DELETE")
            self.assertTrue(any(event["kind"] == "unblock_intent" for event in self.store.events))
        with patch.object(controls, "blocked_numbers", side_effect=[{PHONE: self.block}, {}]), \
                patch.object(controls.close, "request_json", side_effect=request):
            result = controls.unblock(self.store, "fake", PHONE, "Anthony", "Requested to reconnect", apply=True)
        self.assertEqual(result["lead_dnc_status"], "unchanged")
        self.assertEqual([event["kind"] for event in self.store.events], ["unblock_intent", "unblock_verified"])
        self.assertTrue(self.store.cutoff(PHONE))

    def test_unblock_preview_and_failure_never_claim_completion(self):
        with patch.object(controls, "blocked_numbers", return_value={PHONE: self.block}), \
                patch.object(controls.close, "request_json") as request:
            controls.unblock(self.store, "fake", PHONE, "Anthony", "Requested", apply=False)
        request.assert_not_called()
        self.assertFalse(self.store.events)
        with patch.object(controls, "blocked_numbers", return_value={PHONE: self.block}), \
                patch.object(controls.close, "request_json", side_effect=RuntimeError("denied")):
            with self.assertRaises(RuntimeError):
                controls.unblock(self.store, "fake", PHONE, "Anthony", "Requested", apply=True)
        self.assertFalse(any(event["kind"] == "unblock_verified" for event in self.store.events))

    def test_review_only_message_gets_no_dnc_or_block_write(self):
        row = {"id": "ambiguous", "lead_id": "lead_test", "remote_phone": PHONE,
               "direction": "inbound", "text": "Should I text STOP?", "date_created": EVIDENCE["message_at"]}
        day = dt.date(2026, 10, 30)
        with patch.object(controls.close, "list_sms_for_day", return_value=[row]), \
                patch.object(controls, "blocked_numbers", return_value={}), \
                patch.object(controls.close, "request_json") as request:
            result = controls.scan(self.store, "fake", day, day + dt.timedelta(days=1), apply=True)
        self.assertEqual(result["review_messages"], 1)
        self.assertEqual(self.store.messages["ambiguous"]["message"], row["text"])
        request.assert_not_called()

    def test_review_dismiss_is_audited_without_crm_changes(self):
        self.store.messages["review"] = {**EVIDENCE, "activity_id": "review", "classification": "review"}
        with patch.object(controls.close, "request_json") as request:
            result = controls.review_decision(self.store, "fake", "review", "Anthony", "Not a request", "dismiss", apply=True)
        self.assertEqual(result["action"], "dismissed")
        self.assertEqual(self.store.events[0]["actor"], "Anthony")
        request.assert_not_called()

    def test_approved_review_is_applied_and_audited_as_human_decision(self):
        evidence = {**EVIDENCE, "classification": "review"}
        self.store.messages[evidence["activity_id"]] = evidence
        with patch.object(controls, "blocked_numbers", return_value={}), \
                patch.object(controls.close, "request_json", side_effect=[self.lead, self.block, self.block]):
            result = controls.review_decision(self.store, "fake", evidence["activity_id"],
                "Anthony", "Confirmed customer request", "approve", apply=True)
        self.assertEqual(result["number_action"], "blocked_number")
        decision = self.store.events[0]
        self.assertEqual((decision["kind"], decision["actor"]), ("review_approved", "Anthony"))
        self.assertTrue(self.store.has_event("review-applied:" + evidence["activity_id"]))
        intent = next(event for event in self.store.events if event["kind"] == "block_intent")
        self.assertEqual(intent["reason"], "Human-approved opt-out review")

    def test_pending_intent_outside_window_is_reconciled(self):
        day = dt.date(2026, 10, 31)
        self.store.event("block_intent", "block:acti_test:intent", evidence=EVIDENCE)
        with patch.object(self.store, "pending", return_value=[EVIDENCE]), \
                patch.object(controls.close, "list_sms_for_day", return_value=[]), \
                patch.object(controls, "blocked_numbers", return_value={PHONE: self.block}), \
                patch.object(controls.close, "request_json", side_effect=[self.block, self.lead]):
            result = controls.scan(self.store, "fake", day, day + dt.timedelta(days=1), apply=True)
        self.assertEqual(result["sms_activities_scanned"], 0)
        self.assertTrue(self.store.has_event("block:acti_test:verified"))


if __name__ == "__main__":
    unittest.main()


class StoredRuleVersionTests(unittest.TestCase):
    def _store(self, stored_version):
        import hashlib, json
        from sms_optout_store import Store
        evidence = {**EVIDENCE, "rule_version": RULE_VERSION}
        digest = hashlib.sha256(json.dumps({key: evidence[key] for key in
            ("activity_id", "lead_id", "phone", "message", "message_at")}, sort_keys=True).encode()).hexdigest()
        row = {**evidence, "classification": "review", "content_sha256": digest, "rule_version": stored_version}

        class Connection:
            def execute(self, sql, params=()):
                return type("Result", (), {"fetchone": lambda _self: row})()
        return Store(Connection()), evidence

    def test_message_recorded_under_previous_rule_keeps_its_decision(self):
        store, evidence = self._store("anthony-2026-10-30-v1")
        self.assertEqual(store.message(evidence)["classification"], "review")

    def test_unknown_rule_version_still_requires_review(self):
        store, evidence = self._store("someone-else-v9")
        with self.assertRaises(RuntimeError):
            store.message(evidence)
