import contextlib
import datetime as dt
import io
import json
import subprocess
import unittest
from unittest.mock import patch

import mark_sms_optouts_dnc as scanner
import run_sms_optouts_dnc as runner


class OptOutTests(unittest.TestCase):
    def test_explicit_optouts(self):
        for message in ("STOP", " stop! ", "STOP ALL", "unsubscribe",
                        "Please stop texting me", "Don't call me", "Remove me",
                        "Please remove me"):
            with self.subTest(message=message):
                self.assertIsNotNone(scanner.opt_out_reason(message))

    def test_incidental_keywords(self):
        for message in ("that wasn't the end of the game", "I'll stop by tomorrow",
                        "When does the game end?", "I quit my job", "", None):
            with self.subTest(message=message):
                self.assertIsNone(scanner.opt_out_reason(message))

    def test_only_inbound_matches_become_candidates(self):
        day = dt.date(2026, 10, 30)
        rows = [{"direction": direction, "text": text, "lead_id": lead_id,
                 "remote_phone": "+15555550123", "local_phone": "+15555550999",
                 "id": str(index), "date_created": "2026-10-30T12:00:00Z"}
                for index, (direction, text, lead_id) in enumerate([
                    ("outbound", "STOP", "outbound-lead"),
                    ("inbound", "that wasn't the end of the game", "ordinary-lead"),
                    ("inbound", "STOP", "optout-lead")])]
        with patch.object(scanner, "list_sms_for_day", return_value=rows), contextlib.redirect_stderr(io.StringIO()):
            count, candidates = scanner.scan(day, day + dt.timedelta(days=1), "fake")
        self.assertEqual(count, 3)
        self.assertEqual(list(candidates), ["optout-lead"])
        self.assertEqual(candidates["optout-lead"]["phone_numbers"], ["+15555550123"])



class RunnerTests(unittest.TestCase):
    def invoke(self, apply, *, failure=None, unresolved=0):
        report = {"window_utc": {}, "sms_activities_scanned": 1, "updated_leads": 0,
                  "number_actions": {"already_blocked": 1}, "unblockable_activity_count": unresolved,
                  "candidate_leads": 1, "lead_actions": {"already_do_not_contact": 1},
                  "clear_messages": 1, "review_messages": 0,
                  "private_test_data": {"lead_name": "PRIVATE NAME", "phone": "+15555550123"}}
        output = io.StringIO()
        with patch.dict("os.environ", {"DNC_APPLY": apply}), \
                patch.object(runner.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, json.dumps(report)),
                             side_effect=failure) as run, contextlib.redirect_stdout(output):
            code = runner.main()
        return code, run, output.getvalue()

    def test_preview_default_and_private_logs(self):
        code, run, output = self.invoke("0")
        self.assertEqual(code, 0)
        self.assertNotIn("--apply", run.call_args.args[0])
        self.assertNotIn("PRIVATE NAME", output)
        self.assertNotIn("+15555550123", output)
        self.assertEqual(run.call_args.kwargs["timeout"], 600)
        self.assertEqual(run.call_args.args[0][-3:], ["scan", "--days", "2"])

    def test_missing_sender_is_reported_as_incomplete(self):
        code, _, output = self.invoke("1", unresolved=1)
        self.assertEqual(code, 1)
        self.assertIn('"state": "incomplete"', output)

    def test_apply_requires_gate(self):
        code, run, _ = self.invoke("1")
        self.assertEqual(code, 0)
        self.assertIn("--apply", run.call_args.args[0])

    def test_timeout_and_child_failure_are_unsuccessful_and_private(self):
        for failure in (subprocess.TimeoutExpired([], 600, output="PRIVATE NAME"),
                        subprocess.CalledProcessError(1, [], stderr="PRIVATE NAME")):
            with self.subTest(failure=type(failure).__name__):
                code, _, output = self.invoke("1", failure=failure)
                self.assertEqual(code, 1)
                self.assertNotIn("PRIVATE NAME", output)
                self.assertIn('"state": "failed"', output)


class BlockedNumberTests(unittest.TestCase):
    def test_sms_pagination_uses_has_more_even_for_short_pages(self):
        pages = [{"data": [{"id": "one"}], "has_more": True},
                 {"data": [{"id": "two"}], "has_more": False}]
        with patch.object(scanner, "request_json", side_effect=pages) as request:
            rows = scanner.list_sms_for_day(dt.date(2026, 10, 30), "fake")
        self.assertEqual([row["id"] for row in rows], ["one", "two"])
        self.assertIn("_skip=1", request.call_args.args[0])

    def test_only_explicit_international_numbers_are_accepted(self):
        self.assertEqual(scanner.normalized_phone("+1 (555) 555-0123"), "+15555550123")
        for value in (None, "5555550123", "+15555550123 ext 1", "+00012345678", "+123", "anonymous"):
            with self.subTest(value=value):
                self.assertIsNone(scanner.normalized_phone(value))

    def test_only_matching_inbound_senders_are_collected_without_fallback(self):
        day = dt.date(2026, 10, 30)
        rows = [{"id": str(index), "lead_id": "lead", "date_created": "2026-10-30T12:00:00Z",
                 "direction": direction, "text": text, "remote_phone": phone,
                 "local_phone": "+15555550999"}
                for index, (direction, text, phone) in enumerate([
                    ("inbound", "STOP", "+15555550123"),
                    ("inbound", "STOP", "+1 (555) 555-0123"),
                    ("inbound", "Hello", "+15555550456"),
                    ("outbound", "STOP", "+15555550789"),
                    ("inbound", "STOP", None)])]
        with patch.object(scanner, "list_sms_for_day", return_value=rows), contextlib.redirect_stderr(io.StringIO()):
            _, candidates = scanner.scan(day, day + dt.timedelta(days=1), "fake")
        self.assertEqual(candidates["lead"]["phone_numbers"], ["+15555550123"])
        self.assertEqual(candidates["lead"]["unblockable_activity_count"], 1)

    def test_block_list_is_fully_paginated(self):
        pages = [{"data": [{"phone": "+15555550123"}], "has_more": True},
                 {"data": [{"phone": "+15555550456"}], "has_more": False}]
        with patch.object(scanner, "request_json", side_effect=pages) as request:
            self.assertEqual(scanner.list_blocked_numbers("fake"), {"+15555550123", "+15555550456"})
        self.assertIn("_skip=1", request.call_args.args[0])

    def test_empty_page_with_more_results_fails(self):
        with patch.object(scanner, "request_json", return_value={"data": [], "has_more": True}):
            with self.assertRaises(RuntimeError):
                scanner.list_blocked_numbers("fake")

    def test_create_is_verified_and_already_blocked_number_is_skipped(self):
        phone = "+15555550123"
        blocked = set()
        with patch.object(scanner, "request_json", side_effect=[{"id": "blkph_fake"}, {"phone": phone}]) as request:
            self.assertEqual(scanner.block_number(phone, "fake", blocked), "blocked_number")
            self.assertEqual(scanner.block_number(phone, "fake", blocked), "already_blocked")
        self.assertEqual(request.call_count, 2)
        self.assertEqual(request.call_args_list[0].args[2:], ("POST", {"phone": phone, "reason": scanner.BLOCK_REASON}))
        self.assertEqual(request.call_args_list[1].args[0], f"{scanner.BASE_URL}/blocked_phone_number/blkph_fake/")

    def test_failed_create_is_reconciled_without_a_second_post(self):
        phone = "+15555550123"
        with patch.object(scanner, "request_json", side_effect=RuntimeError("unknown outcome")) as request, \
                patch.object(scanner, "list_blocked_numbers", return_value={phone}):
            self.assertEqual(scanner.block_number(phone, "fake", set()), "already_blocked")
        request.assert_called_once()

    def test_post_transport_error_does_not_retry_creation_blindly(self):
        with patch.object(scanner.urllib.request, "urlopen", side_effect=scanner.urllib.error.URLError("timeout")) as request, \
                patch.object(scanner.time, "sleep") as sleep:
            with self.assertRaises(RuntimeError):
                scanner.request_json(f"{scanner.BASE_URL}/blocked_phone_number/", "fake", "POST",
                                     {"phone": "+15555550123", "reason": scanner.BLOCK_REASON})
        request.assert_called_once()
        sleep.assert_not_called()

    def test_socket_timeout_also_requires_reconciliation_without_retry(self):
        with patch.object(scanner.urllib.request, "urlopen", side_effect=TimeoutError("timeout")) as request:
            with self.assertRaises(RuntimeError):
                scanner.request_json(f"{scanner.BASE_URL}/blocked_phone_number/", "fake", "DELETE")
        request.assert_called_once()

    def test_failed_create_or_mismatched_verification_cannot_succeed(self):
        with patch.object(scanner, "request_json", side_effect=RuntimeError("denied")), \
                patch.object(scanner, "list_blocked_numbers", return_value=set()):
            with self.assertRaises(RuntimeError):
                scanner.block_number("+15555550123", "fake", set())
        with patch.object(scanner, "request_json", side_effect=[{"id": "fake"}, {"phone": "+15555550999"}]):
            with self.assertRaises(RuntimeError):
                scanner.block_number("+15555550123", "fake", set())



if __name__ == "__main__":
    unittest.main()
