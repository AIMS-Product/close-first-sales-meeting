import datetime as dt
import unittest
from unittest.mock import patch

import sms_optout_confirmation as confirmation
import sms_optout_controls as controls
from test_sms_optout_controls import MemoryStore, EVIDENCE, PHONE
from sms_optout_store import ORG

FIELD = "cf_confirmation"


class ConfirmationTests(unittest.TestCase):
    def setUp(self):
        self.store = MemoryStore()
        self.block = {"id": "blkph_test", "organization_id": ORG, "phone": PHONE,
                      "date_created": "2026-10-30T12:01:00Z"}
        self.lead = {"id": EVIDENCE["lead_id"], "organization_id": ORG,
                     "status_id": controls.close.DNC_STATUS_ID, "custom": {}}

    def confirm(self):
        return confirmation.confirm_sms_optout(self.store, EVIDENCE, "fake", {PHONE: self.block}, FIELD)

    def test_field_write_requires_committed_intent_and_native_readback(self):
        writes = []
        def request(url, key, method="GET", payload=None):
            if "/blocked_phone_number/" in url:
                return self.block
            if method == "PUT":
                self.assertTrue(self.store.has_event(f"sms-optout:{FIELD}:acti_test:intent"))
                writes.append(payload)
                self.lead["custom"][FIELD] = "Yes"
            return self.lead
        with patch.object(confirmation.close, "request_json", side_effect=request):
            self.assertEqual(self.confirm(), "set_yes")
        # No contact, phone-number, status, or block mutation is allowed here.
        self.assertEqual(writes, [{"custom." + FIELD: "Yes"}])
        self.assertEqual([e["kind"] for e in self.store.events], ["sms_optout_intent", "sms_optout_verified"])

    def test_existing_yes_is_verified_without_rewriting(self):
        self.lead["custom"][FIELD] = "Yes"
        with patch.object(confirmation.close, "request_json", side_effect=[self.block, self.lead]) as request:
            self.assertEqual(self.confirm(), "already_yes")
        self.assertTrue(all(len(c.args) < 3 for c in request.call_args_list))
        self.assertEqual([e["kind"] for e in self.store.events], ["sms_optout_verified"])

    def test_database_failure_prevents_native_field_write(self):
        with patch.object(self.store, "event", side_effect=RuntimeError("database unavailable")), \
                patch.object(confirmation.close, "request_json", side_effect=[self.block, self.lead]) as request:
            with self.assertRaises(RuntimeError):
                self.confirm()
        self.assertEqual(request.call_count, 2)

    def test_failed_readback_retains_intent_without_claiming_success(self):
        with patch.object(confirmation.close, "request_json", side_effect=[self.block, self.lead, {}, self.lead]):
            with self.assertRaisesRegex(RuntimeError, "readback"):
                self.confirm()
        self.assertEqual([e["kind"] for e in self.store.events], ["sms_optout_intent"])

    def test_unknown_write_outcome_is_reconciled_from_current_field(self):
        with patch.object(confirmation.close, "request_json", side_effect=[self.block, self.lead, RuntimeError("unknown")]):
            with self.assertRaises(RuntimeError):
                self.confirm()
        self.lead["custom"][FIELD] = "Yes"
        with patch.object(confirmation.close, "request_json", side_effect=[self.block, self.lead]):
            self.assertEqual(self.confirm(), "already_yes")
        self.assertTrue(self.store.has_event(f"sms-optout:{FIELD}:acti_test:verified"))

    def test_removed_block_does_not_reblock_or_write_field(self):
        with patch.object(confirmation.close, "request_json", side_effect=controls.close.CloseApiError(404, "GET", "fake")) as request:
            self.assertEqual(self.confirm(), "not_currently_blocked")
        self.assertEqual(request.call_count, 1)
        self.assertFalse(self.store.events)

    def test_wrong_block_or_lead_tenant_never_sets_field(self):
        for responses in ([{**self.block, "organization_id": "other"}],
                          [self.block, {**self.lead, "organization_id": "other"}]):
            with self.subTest(responses=len(responses)), \
                    patch.object(confirmation.close, "request_json", side_effect=responses):
                with self.assertRaises(ValueError):
                    self.confirm()
        self.assertFalse(self.store.events)

    def test_consent_override_prevents_historical_field_update(self):
        self.store.override = dt.datetime(2026, 10, 30, 13, tzinfo=dt.timezone.utc)
        with patch.object(confirmation.close, "request_json") as request:
            self.assertEqual(self.confirm(), "consent_override")
        request.assert_not_called()

    def test_backfill_requires_current_block_and_preview_never_writes(self):
        self.store.confirmation_candidates = lambda field: [EVIDENCE]
        with patch.object(confirmation.close, "request_json") as request:
            result = confirmation.reconcile_confirmations(self.store, "fake", {}, FIELD, apply=True)
            self.assertEqual(result, {"not_currently_blocked": 1})
            result = confirmation.reconcile_confirmations(self.store, "fake", {PHONE: self.block}, FIELD)
            self.assertEqual(result, {"would_verify_confirmation": 1})
        request.assert_not_called()
        self.assertFalse(self.store.events)

    def test_configuration_validation(self):
        field = {"id": FIELD, "name": "SMS Opt-Out", "type": "choices", "choices": ["No", "Yes"],
                 "organization_id": ORG}
        with patch.object(confirmation.close, "request_json", return_value=field):
            confirmation.validate_field("fake", FIELD)
        for changes in ({"type": "text"}, {"choices": ["No"]}, {"accepts_multiple_values": True},
                        {"organization_id": "other"}, {"name": "Different Field"}):
            with self.subTest(changes=changes), patch.object(confirmation.close, "request_json", return_value={**field, **changes}):
                with self.assertRaises(ValueError):
                    confirmation.validate_field("fake", FIELD)

    def test_scheduled_scan_backfills_even_without_recent_messages(self):
        self.store.confirmation_candidates = lambda field: [EVIDENCE]
        self.lead["custom"][FIELD] = "Yes"
        day = dt.date(2026, 11, 2)
        with patch.dict("os.environ", {"SMS_OPTOUT_FIELD_ID": FIELD}), \
                patch.object(controls, "validate_field"), \
                patch.object(controls.close, "list_sms_for_day", return_value=[]), \
                patch.object(controls, "blocked_numbers", return_value={PHONE: self.block}), \
                patch.object(confirmation.close, "request_json", side_effect=[self.block, self.lead]):
            result = controls.scan(self.store, "fake", day, day + dt.timedelta(days=1), apply=True)
        self.assertEqual(result["sms_optout_confirmations"], {"already_yes": 1})
        self.assertTrue(self.store.has_event(f"sms-optout:{FIELD}:acti_test:verified"))

    def test_anthony_wording_already_matches_existing_policy(self):
        for message in ("STOP", "STOPALL", "UNSUBSCRIBE", "please stop", "take me off your list"):
            with self.subTest(message=message):
                self.assertEqual(controls.classify(message)[0], "clear")

    def test_display_configuration_failure_does_not_prevent_core_enforcement(self):
        day = dt.date(2026, 11, 2)
        rows = [{"id": "acti_" + str(i), "lead_id": "lead_" + str(i), "remote_phone": PHONE,
                 "direction": "inbound", "text": "STOP", "date_created": "2026-11-02T12:00:00Z"}
                for i in range(2)]
        with patch.dict("os.environ", {"SMS_OPTOUT_FIELD_ID": FIELD}), \
                patch.object(controls, "validate_field", side_effect=ValueError("field changed")), \
                patch.object(controls.close, "list_sms_for_day", return_value=rows), \
                patch.object(controls, "blocked_numbers", return_value={}), \
                patch.object(controls, "process_number", return_value=("blocked_number", "set_do_not_contact", 0)) as enforce:
            with self.assertRaises(ValueError):
                controls.scan(self.store, "fake", day, day + dt.timedelta(days=1), apply=True)
        self.assertEqual(enforce.call_count, 2)


if __name__ == "__main__":
    unittest.main()
