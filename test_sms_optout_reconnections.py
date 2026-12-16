import copy
import datetime as dt
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import mark_sms_optouts_dnc as close
import sms_optout_controls as controls
import sms_optout_reconnections as recon
from sms_optout_reconnection_policy import (
    CONSENT_LABEL, NEW_STATUS_ID, QUALIFICATION_API_KEY_ID, QUALIFICATION_USER_ID,
    SMS_OPTOUT_FIELD, TRANSACTIONAL_CONSENT_FIELD,
    affirmative_qualification, is_qualification_note, reconnect_reason,
)
from sms_optout_store import ORG

PHONE = "+15555550123"
SIGNAL_AT = dt.datetime(2026, 11, 5, 12, tzinfo=dt.timezone.utc)
NOTE = {"id": "acti_qualification", "organization_id": ORG, "lead_id": "lead_test", "contact_id": "cont_test",
        "date_created": SIGNAL_AT.isoformat(), "activity_at": SIGNAL_AT.isoformat(), "source": "api",
        "created_by": QUALIFICATION_USER_ID,
        "note": "## Qualification completed\n\nStatus: qualified\n\n  * **" + CONSENT_LABEL + "** true"}
CONTACT = {"id": "cont_test", "organization_id": ORG, "lead_id": "lead_test", "phones": [{"phone": PHONE}],
           "custom": {TRANSACTIONAL_CONSENT_FIELD: "true"}}
LEAD = {"id": "lead_test", "organization_id": ORG, "display_name": "Test Lead", "status_id": close.DNC_STATUS_ID,
        "status_label": "📵 Do Not Contact", "contacts": [CONTACT], "opportunities": [], "custom": {SMS_OPTOUT_FIELD: "Yes"}}
TARGET = {"id": NEW_STATUS_ID, "label": "🆕 New", "organization_id": ORG}


class DncSearchTests(unittest.TestCase):
    def setUp(self):
        self.client = recon.ReadOnlyClose("test")
        self.other = dict(LEAD, id="lead_other")

    @patch.object(close, "request_json")
    def test_overlap_discards_entire_attempt_and_starts_without_cursor(self, request):
        stale = dict(LEAD, id="lead_stale")
        request.side_effect = [
            {"data": [stale, LEAD], "cursor": "first"},
            {"data": [LEAD], "cursor": "stale"},
            {"data": [self.other], "cursor": "first"},
            {"data": [dict(LEAD, contacts=[])]},
        ]
        self.assertEqual(self.client.dnc_leads(), [self.other, dict(LEAD, contacts=[])])
        bodies = [call.args[3] for call in request.call_args_list]
        self.assertEqual([b.get("cursor") for b in bodies], [None, "first", None, "first"])
        self.assertEqual(self.client.requests, 4)
        for call in request.call_args_list:
            self.assertEqual(call.args[:3], (close.BASE_URL + "/data/search/", "test", "POST"))

    @patch.object(close, "request_json")
    def test_persistent_overlap_never_returns_partial_results(self, request):
        request.return_value = {"data": [LEAD, LEAD]}
        with self.assertRaisesRegex(RuntimeError, "Unstable DNC"):
            self.client.dnc_leads()
        self.assertEqual(request.call_count, 2)

    @patch.object(close, "request_json")
    def test_invalid_scope_identity_cursor_and_cap_fail_closed(self, request):
        for pages, error in [
            ([{"data": [dict(LEAD, id=None)]}], RuntimeError),
            ([{"data": [dict(LEAD, organization_id="other")]}], ValueError),
            ([{"data": [dict(LEAD, status_id="other")]}], ValueError),
            ([{"data": [LEAD], "cursor": "a"}, {"data": [self.other], "cursor": "a"}], RuntimeError),
            ([{"data": [], "cursor": "a"}], RuntimeError),
            ([{"data": [dict(LEAD, id=str(i)) for i in range(10000)]}], RuntimeError),
        ]:
            request.reset_mock()
            request.side_effect = pages
            with self.assertRaises(error):
                self.client.dnc_leads()
            self.assertEqual(request.call_count, len(pages))


def note_event():
    return {"id": "ev_note", "object_id": NOTE["id"], "organization_id": ORG, "date_created": "2026-11-05T12:00:00.003000",
            "action": "created", "api_key_id": QUALIFICATION_API_KEY_ID, "user_id": QUALIFICATION_USER_ID,
            "data": copy.deepcopy(NOTE)}


def contact_event():
    return {"id": "ev_contact", "date_created": "2026-11-05T11:58:00.000000", "action": "updated", "data": copy.deepcopy(CONTACT)}


class PolicyTests(unittest.TestCase):
    def test_exact_qualification_and_checkbox(self):
        self.assertTrue(is_qualification_note(NOTE))
        self.assertTrue(affirmative_qualification(NOTE))
        for text in [NOTE["note"].replace("true", "false"), NOTE["note"] + "\n  * **" + CONSENT_LABEL + "** false",
                     "Customer says true", "Promotional SMS Consent: true"]:
            self.assertFalse(affirmative_qualification({"note": text}))
        self.assertFalse(is_qualification_note({"note": "Copied note\n" + NOTE["note"]}))

    def test_reconnect_is_review_candidate(self):
        for text in ["START", "unstop!", "Please call me", "I'm interested again", "Can we talk?",
                     "Send me a link to your website, I'll check it out and schedule a call from there",
                     "I want to book a call", "Please text me again"]:
            with self.subTest(text=text):
                self.assertIsNotNone(reconnect_reason(text))

    def test_optouts_and_passive_messages_are_not_reconnection(self):
        for text in ["STOP", "Please don't call me", "Call me but STOP texting", "Not interested",
                     "Sorry. When I am back in the market I will reach back out", "Yes", "Thanks",
                     "No longer interested, don't want to book a call", "wrong number", "I don't want to reconnect"]:
            with self.subTest(text=text):
                self.assertIsNone(reconnect_reason(text))


class EvaluationTests(unittest.TestCase):
    def setUp(self):
        self.client = Mock(spec=recon.ReadOnlyClose)
        self.client.identity.return_value = copy.deepcopy(CONTACT)
        self.creation, self.snapshot = note_event(), contact_event()
        self.client.events.side_effect = lambda p: [self.creation] if p.get("object_id") == NOTE["id"] else [self.snapshot]
        self.client.rows.return_value = [copy.deepcopy(LEAD)]
        self.history = {"dnc_at": SIGNAL_AT - dt.timedelta(days=1), "restrictions": []}
        self.blocks = {PHONE: {"id": "block_test", "reason": close.BLOCK_REASON,
                               "date_created": (SIGNAL_AT - dt.timedelta(days=1)).isoformat()}}

    def evaluate(self, note=None, lead=None):
        return recon.evaluate_qualification(self.client, note or NOTE, lead or LEAD, self.history,
                                            self.blocks, {PHONE: {LEAD["id"]}}, TARGET)

    def test_verified_consent_proposes_restoration_without_full_phone(self):
        row = self.evaluate()
        self.assertEqual(row["outcome"], "would_restore")
        self.assertEqual(row["creation_event_id"], "ev_note")
        self.assertIn("New", " ".join(row["proposed_actions"]))
        self.assertNotIn(PHONE, json.dumps(row))

    def test_later_or_same_time_dnc_stop_and_uncertain_optout_always_win(self):
        self.history["dnc_at"] = SIGNAL_AT
        self.assertEqual(self.evaluate()["outcome"], "retain_restriction")
        self.history["dnc_at"] = SIGNAL_AT - dt.timedelta(days=2)
        for at in [SIGNAL_AT, SIGNAL_AT + dt.timedelta(seconds=1)]:
            self.history["restrictions"] = [{"at": at, "kind": "unresolved_optout_review"}]
            self.assertEqual(self.evaluate()["outcome"], "retain_restriction")
        self.client.events.assert_not_called()

    def test_untrusted_or_edited_note_requires_review(self):
        for change in [{"api_key_id": "other"}, {"user_id": "other"}, {"organization_id": "other"},
                       {"data": {**NOTE, "note": NOTE["note"] + " edited"}}]:
            self.creation = {**note_event(), **change}
            self.assertEqual(self.evaluate()["outcome"], "review")

    def test_missing_creation_event_requires_review(self):
        self.client.events.side_effect = lambda p: []
        self.assertEqual(self.evaluate()["reason"], "creation_event_unavailable_or_ambiguous")

    def test_backdated_note_requires_review(self):
        note = {**NOTE, "activity_at": (SIGNAL_AT - dt.timedelta(days=2)).isoformat()}
        self.creation["data"] = copy.deepcopy(note)
        self.history["dnc_at"] = SIGNAL_AT - dt.timedelta(days=4)
        self.blocks[PHONE]["date_created"] = (SIGNAL_AT - dt.timedelta(days=4)).isoformat()
        self.assertEqual(self.evaluate(note=note)["reason"], "backdated_or_delayed_qualification")

    def test_missing_snapshot_and_changed_phone_require_review(self):
        self.snapshot["data"]["phones"] = [{"phone": "+15555550124"}]
        self.assertEqual(self.evaluate()["reason"], "submitted_phone_changed_or_unverified")
        self.client.events.side_effect = lambda p: [self.creation] if p.get("object_id") == NOTE["id"] else []
        self.assertEqual(self.evaluate()["reason"], "submitted_phone_snapshot_unavailable")

    def test_contact_moved_or_has_multiple_phones_requires_review(self):
        self.client.identity.return_value = {**CONTACT, "lead_id": "other"}
        self.assertEqual(self.evaluate()["reason"], "contact_identity_or_phone_changed")
        lead = copy.deepcopy(LEAD)
        lead["contacts"][0]["phones"].append({"phone": "+15555550124"})
        self.assertEqual(self.evaluate(lead=lead)["reason"], "missing_or_ambiguous_contact_phone")

    def test_duplicates_require_review(self):
        self.client.rows.return_value = [LEAD, {**LEAD, "id": "lead_other"}]
        self.assertEqual(self.evaluate()["reason"], "phone_matches_multiple_or_unverified_leads")

    def test_newer_and_manual_native_blocks_require_review(self):
        self.blocks[PHONE]["date_created"] = SIGNAL_AT.isoformat()
        self.assertEqual(self.evaluate()["reason"], "native_block_is_newer_or_its_timing_is_unknown")
        self.blocks[PHONE]["date_created"] = (SIGNAL_AT - dt.timedelta(days=1)).isoformat()
        self.blocks[PHONE]["reason"] = "Manual restriction"
        self.assertEqual(self.evaluate()["reason"], "native_block_reason_requires_review")

    def test_native_utc_block_timestamp_without_zone(self):
        self.blocks[PHONE]["date_created"] = (SIGNAL_AT - dt.timedelta(days=1)).replace(tzinfo=None).isoformat()
        self.assertEqual(self.evaluate()["outcome"], "would_restore")
        self.blocks[PHONE]["date_created"] = SIGNAL_AT.replace(tzinfo=None).isoformat()
        self.assertEqual(self.evaluate()["reason"], "native_block_is_newer_or_its_timing_is_unknown")

    def test_legacy_block_requires_exact_creator_and_audited_phone(self):
        block = self.blocks[PHONE]
        block.update(reason="SMS opt-out; Close Do Not Contact lead",
                     created_by="user_hqv8aEy844FqW29HDFof8hPyBiJx1XBxaDkdUtqc1Qp")
        self.assertEqual(self.evaluate()["reason"], "native_block_reason_requires_review")
        self.history["restrictions"] = [{"at": SIGNAL_AT - dt.timedelta(days=1),
            "kind": "recorded_optout", "phone": PHONE}]
        self.assertEqual(self.evaluate()["outcome"], "would_restore")
        block["created_by"] = "different_operator"
        self.assertEqual(self.evaluate()["reason"], "native_block_reason_requires_review")

    def test_malformed_block_timestamp_requires_review(self):
        self.blocks[PHONE]["date_created"] = "unknown"
        self.assertEqual(self.evaluate()["reason"], "native_block_is_newer_or_its_timing_is_unknown")

    def test_duplicate_pre_dnc_note_requires_review(self):
        old = {**NOTE, "id": "acti_old", "activity_at": (SIGNAL_AT - dt.timedelta(days=3)).isoformat()}
        self.client.rows.side_effect = lambda path, params: [old] if path == "/activity/note/" else [LEAD]
        self.assertEqual(self.evaluate()["reason"], "possible_replay_of_pre_dnc_qualification")

    def test_current_false_consent_requires_review(self):
        self.client.identity.return_value = {**CONTACT, "custom": {TRANSACTIONAL_CONSENT_FIELD: "false"}}
        self.assertEqual(self.evaluate()["reason"], "current_contact_consent_not_affirmative")

    def test_dnc_opportunity_requires_coordinated_review(self):
        self.assertEqual(self.evaluate(lead={**LEAD, "opportunities": [{"status_label": "📵 Do Not Contact"}]})["reason"],
                         "dnc_opportunity_needs_coordinated_restoration")

    def test_non_dnc_lead_status_is_not_overwritten(self):
        row = self.evaluate(lead={**LEAD, "status_id": NEW_STATUS_ID})
        self.assertEqual(row["outcome"], "would_restore")
        self.assertIn("Preserve current lead status", row["proposed_actions"])

    def test_reconnection_sms_is_review_only_and_later_restriction_wins(self):
        sms = {"id": "acti_sms", "text": "Please call me", "date_created": SIGNAL_AT.isoformat(), "remote_phone": PHONE}
        self.assertEqual(recon.evaluate_message(sms, LEAD, self.history)["outcome"], "review")
        self.history["dnc_at"] = SIGNAL_AT
        self.assertIsNone(recon.evaluate_message(sms, LEAD, self.history))
        self.history["dnc_at"] = SIGNAL_AT - dt.timedelta(days=1)
        self.history["restrictions"] = [{"at": SIGNAL_AT + dt.timedelta(seconds=1)}]
        self.assertIsNone(recon.evaluate_message(sms, LEAD, self.history))


class TransportTests(unittest.TestCase):
    def test_get_only_transport_and_tenant_validation(self):
        client = recon.ReadOnlyClose("fake")
        with patch.object(close, "request_json", return_value={"organization_id": ORG}) as request:
            client.get("/lead/lead_test/")
            self.assertEqual(len(request.call_args.args), 2)
        with self.assertRaises(TypeError):
            client.get("/lead/lead_test/", method="PUT")
        with patch.object(close, "request_json", return_value={"organization_id": "other"}):
            with self.assertRaises(ValueError):
                client.get("/lead/lead_test/")

    def test_incomplete_and_duplicate_pagination_fail_closed(self):
        for pages in [[{"data": [], "has_more": True}],
                      [{"data": [{"id": "a", "organization_id": ORG}], "has_more": True},
                       {"data": [{"id": "a", "organization_id": ORG}], "has_more": False}]]:
            with patch.object(recon.ReadOnlyClose, "get", side_effect=pages), self.assertRaises(RuntimeError):
                recon.ReadOnlyClose("fake").rows("/lead/")

    def test_inbound_search_can_only_post_to_readonly_endpoint(self):
        client = recon.ReadOnlyClose("fake")
        row = {"id": "acti_inbound", "organization_id": ORG, "direction": "inbound",
               "date_created": SIGNAL_AT.isoformat()}
        with patch.object(close, "request_json", return_value={"data": [row], "cursor": None}) as request:
            self.assertEqual(client.inbound_sms(SIGNAL_AT, SIGNAL_AT + dt.timedelta(minutes=1), "id,date_created"), [row])
        args = request.call_args.args
        self.assertEqual(args[0], close.BASE_URL + "/data/search/")
        self.assertEqual(args[2], "POST")
        self.assertEqual(args[3]["query"]["queries"][1]["condition"]["values"], ["inbound"])

    def test_inbound_search_checks_direction_and_exact_times(self):
        client = recon.ReadOnlyClose("fake")
        row = {"id": "acti_outbound", "organization_id": ORG, "direction": "outbound", "date_created": SIGNAL_AT.isoformat()}
        with patch.object(close, "request_json", return_value={"data": [row], "cursor": None}), self.assertRaises(ValueError):
            client.inbound_sms(SIGNAL_AT, SIGNAL_AT + dt.timedelta(minutes=1), "id")
        row["direction"] = "inbound"
        with patch.object(close, "request_json", return_value={"data": [row], "cursor": None}):
            self.assertEqual(client.inbound_sms(SIGNAL_AT + dt.timedelta(seconds=1), SIGNAL_AT + dt.timedelta(minutes=1), "id"), [])

    def test_audit_query_is_readonly_and_company_scoped(self):
        connection = Mock()
        connection.execute.return_value.fetchall.return_value = []
        self.assertEqual(recon.AuditHistory(connection).restrictions("lead_test", {PHONE}), [])
        sql, params = connection.execute.call_args.args
        self.assertTrue(sql.strip().startswith("SELECT"))
        self.assertEqual(params[0], recon.COMPANY)
        self.assertIn("company_id=%s", sql)

    def test_cli_rejects_apply(self):
        with patch("sys.stderr"), self.assertRaises(SystemExit) as result:
            controls.main(["reconnections", "--output", "unused", "--apply"])
        self.assertEqual(result.exception.code, 2)

    def test_html_escapes_content_and_files_are_private(self):
        row = recon.signal_row({"id": "acti_test"}, {**LEAD, "display_name": '<script>alert(1)</script>'}, "inbound_sms", SIGNAL_AT)
        report = {"rows": [{**row, "outcome": "review", "reason": "test", "message_excerpt": '<img src=x onerror=alert(1)>'}],
                  "summary": {"review": 1}, "proposed_target_status": TARGET, "window_utc": {}, "limitations": []}
        with tempfile.TemporaryDirectory() as parent:
            directory = Path(parent) / "report"
            recon.write_report(report, directory)
            rendered = (directory / "report.html").read_text()
            self.assertNotIn("<script>", rendered)
            self.assertIn("&lt;script&gt;", rendered)
            self.assertEqual((directory / "report.json").stat().st_mode & 0o777, 0o600)
            self.assertEqual(directory.stat().st_mode & 0o777, 0o700)
            with self.assertRaises(FileExistsError):
                recon.write_report(report, directory)


class PreviewTests(unittest.TestCase):
    def test_end_to_end_preview_separates_restoration_and_sms_review(self):
        client = Mock(spec=recon.ReadOnlyClose)
        client.dnc_leads.return_value = [LEAD]
        sms = {"id": "acti_sms", "lead_id": LEAD["id"], "organization_id": ORG,
               "text": "Please call me again", "remote_phone": PHONE, "direction": "inbound",
               "date_created": (SIGNAL_AT + dt.timedelta(minutes=1)).isoformat()}
        change = {"id": "acti_dnc", "new_status_id": close.DNC_STATUS_ID,
                  "date_created": (SIGNAL_AT - dt.timedelta(days=1)).isoformat()}
        block = {"id": "block", "phone": PHONE, "reason": close.BLOCK_REASON,
                 "date_created": (SIGNAL_AT - dt.timedelta(days=1)).isoformat()}
        def rows(path, params=None):
            if path == "/status/lead/": return [TARGET]
            if path == "/blocked_phone_number/": return [block]
            if path == "/activity/status_change/lead/": return [change]
            if path == "/activity/sms/": return [sms]
            if path == "/activity/note/": return [NOTE]
            if path == "/lead/": return [LEAD]
            raise AssertionError(path)
        client.rows.side_effect = rows
        client.identity.side_effect = lambda path, object_id: CONTACT if path == "/contact/" else LEAD
        client.events.side_effect = lambda p: [note_event()] if p["object_id"] == NOTE["id"] else [contact_event()]
        audit = Mock(spec=recon.AuditHistory)
        audit.restrictions.return_value = []
        with patch.object(recon, "activities", side_effect=[[NOTE], [sms]]):
            result = recon.preview(client, audit, SIGNAL_AT - dt.timedelta(days=2), SIGNAL_AT + dt.timedelta(days=1))
        self.assertFalse(result["writes_enabled"])
        self.assertEqual(result["summary"]["would_restore"], 1)
        self.assertEqual(result["summary"]["review"], 1)
        self.assertEqual({r["signal"] for r in result["rows"]}, {"inbound_sms", "qualification_note"})

    def test_audit_stop_after_qualification_prevents_proposal(self):
        audit = Mock(spec=recon.AuditHistory)
        stop = {"at": SIGNAL_AT + dt.timedelta(minutes=1), "kind": "recorded_optout", "id": "deleted_sms"}
        audit.restrictions.return_value = [stop]
        restrictions = recon.restrictions_for(LEAD["id"], [], audit, {PHONE}, SIGNAL_AT - dt.timedelta(days=1))
        self.assertIn(stop, restrictions)

    def test_live_cli_uses_readonly_transaction_and_never_normal_scan(self):
        connection = Mock()
        connection.__enter__ = Mock(return_value=connection)
        connection.__exit__ = Mock(return_value=False)
        transaction = Mock()
        transaction.__enter__ = Mock(return_value=transaction)
        transaction.__exit__ = Mock(return_value=False)
        connection.transaction.return_value = transaction
        report = {"window_utc": {}, "summary": {"would_restore": 0}}
        with patch.object(controls, "connect", return_value=connection), \
                patch.object(recon, "preview", return_value=report), \
                patch.object(recon, "write_report") as write, \
                patch.object(controls, "scan") as scan, \
                patch.object(close, "load_api_key", return_value="fake"), patch("builtins.print"):
            self.assertEqual(controls.main(["reconnections", "--since", "2026-10-07", "--until", "2026-11-06", "--output", "new-report"]), 0)
        connection.execute.assert_called_once_with("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        scan.assert_not_called()
        write.assert_called_once()


if __name__ == "__main__":
    unittest.main()
