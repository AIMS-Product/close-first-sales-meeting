import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import mark_sms_optouts_dnc as close
import run_sms_optouts_dnc as runner
from sms_optout_reconnection_live import queue_review


class FailureDiagnostics(unittest.TestCase):
    def test_failed_review_lookup_has_context_without_source_data(self):
        client = unittest.mock.Mock()
        client.identity.side_effect = close.CloseApiError(503, "GET", "https://example.com/PRIVATE")
        with self.assertRaises(close.CloseApiError):
            try:
                queue_review(None, client, {"signal": "inbound_sms", "activity_id": "PRIVATE"})
            except close.CloseApiError as exc:
                info = runner.child_diagnostic(exc)
                raise
        self.assertEqual(info["stage"], "queue_review")
        self.assertGreater(info["line"], 0)
        self.assertEqual(info["http_status"], 503)
        self.assertEqual(info["cause"], "CloseApiError")
        self.assertNotIn("PRIVATE", json.dumps(info))
        child = subprocess.CalledProcessError(1, [], output=json.dumps(dict(info, raw="PRIVATE")),
                                              stderr="PRIVATE")
        self.assertEqual(runner.failure("reconnections_failed", child), {
            "state": "reconnections_failed", "exit_code": 1, "error_type": "CalledProcessError", **info})

    def test_untrusted_child_text_is_never_copied(self):
        for output in ("PRIVATE", None, '["PRIVATE"]', '{"stage": [], "cause": "PRIVATE"}',
                       '{"stage": "preview", "cause": "PRIVATE"}',
                       '{"stage": "preview", "cause": "CloseApiError", "http_status": "PRIVATE", "line": 5555551111}'):
            child = subprocess.CalledProcessError(1, [], output=output, stderr="PRIVATE")
            result = runner.failure("failed", child)
            self.assertNotIn("PRIVATE", json.dumps(result))
            self.assertNotIn("line", result)
            self.assertNotIn("http_status", result)

    def test_real_child_missing_database_config_exits_nonzero_without_traceback(self):
        command = [sys.executable, "-B", str(Path(runner.__file__).with_name("sms_optout_controls.py")),
                   "reconnections-live", "--days", "2"]
        with patch.dict(os.environ, {}, clear=True), self.assertRaises(subprocess.CalledProcessError) as caught:
            runner.run_child(command)
        self.assertEqual(caught.exception.returncode, 1)
        self.assertEqual(caught.exception.stderr, "")
        result = runner.failure("reconnections_failed", caught.exception)
        self.assertEqual(result["stage"], "connect")
        self.assertIn(result["cause"], ("KeyError", "RuntimeError"))
        self.assertNotIn("LAKEBASE_HOST", json.dumps(result))
