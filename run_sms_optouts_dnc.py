#!/usr/bin/env python3
"""Run the scheduled SMS opt-out scan with bounded runtime and private logs."""

import json
import os
from pathlib import Path
import subprocess
import sys

TIMEOUT_SECONDS = 600
LOOKBACK_DAYS = 2


def main():
    apply = os.environ.get("DNC_APPLY") == "1"
    reconnect_enabled = os.environ.get("DNC_RECONNECTIONS") == "1"
    command = [sys.executable, str(Path(__file__).with_name("sms_optout_controls.py")),
               "scan", "--days", str(LOOKBACK_DAYS)]
    if apply:
        command.append("--apply")
    print(json.dumps({"state": "started", "apply": apply,
                      "lookback_utc_days": LOOKBACK_DAYS}), flush=True)
    try:
        completed = subprocess.run(command, capture_output=True, text=True,
                                   timeout=TIMEOUT_SECONDS, check=True)
        report = json.loads(completed.stdout)
    except (subprocess.SubprocessError, ValueError, OSError) as exc:
        # Child output can contain customer data; expose only the failure type.
        print(json.dumps({"state": "failed", "error_type": type(exc).__name__}), flush=True)
        return 1
    print(json.dumps({"state": "incomplete" if report["unblockable_activity_count"] else "complete", "apply": apply,
                      "window_utc": report["window_utc"],
                      "sms_activities_scanned": report["sms_activities_scanned"],
                      "candidate_leads": report["candidate_leads"],
                      "actions": report["lead_actions"],
                      "clear_messages": report["clear_messages"],
                      "review_messages": report["review_messages"],
                      "updated_leads": report["updated_leads"],
                      "workflow_subscriptions_removed": report.get("workflow_subscriptions_removed", 0),
                      "number_actions": report["number_actions"],
                      "sms_optout_confirmations": report.get("sms_optout_confirmations", {}),
                      "unblockable_activity_count": report["unblockable_activity_count"]}), flush=True)
    if reconnect_enabled:
        command = [sys.executable, str(Path(__file__).with_name("sms_optout_controls.py")),
                   "reconnections-live", "--days", str(LOOKBACK_DAYS)]
        if apply:
            command.append("--apply")
        try:
            completed = subprocess.run(command, capture_output=True, text=True,
                                       timeout=TIMEOUT_SECONDS, check=True)
            reconnect_report = json.loads(completed.stdout)
        except (subprocess.SubprocessError, ValueError, OSError) as exc:
            print(json.dumps({"state": "reconnections_failed", "error_type": type(exc).__name__}), flush=True)
            return 1
        print(json.dumps({"state": "reconnections_complete", "apply": apply,
                          **{name: reconnect_report[name] for name in
                             ("mode", "window_utc", "actions", "summary", "pending_restorations", "review_queue")
                             if name in reconnect_report}}), flush=True)
        if reconnect_report.get("pending_restorations"):
            return 1
    return 1 if report["unblockable_activity_count"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
