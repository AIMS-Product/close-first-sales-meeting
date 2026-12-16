#!/usr/bin/env python3
"""Run the scheduled SMS opt-out scan with bounded runtime and private logs."""

import json
import os
from pathlib import Path
import subprocess
import sys

TIMEOUT_SECONDS = 600
LOOKBACK_DAYS = 2


# The subprocess can handle sensitive records. Never log its output or exception text.
STAGES = (
    "unknown",
    "connect", "scan", "process_number", "reconcile_confirmations",
    "run_live", "preview", "activities", "inbound_sms", "dnc_leads",
    "for_meeting", "queue_review", "signal", "action", "restore_qualification",
    "_restore_qualification", "pending_reconnections", "reconnection_reviews",
)
ERRORS = ("TimeoutError", "ConnectionError", "ValueError", "RuntimeError",
          "CloseApiError", "KeyError", "TypeError", "OperationalError",
          "QueryCanceled", "UniqueViolation", "CheckViolation", "ReadTimeout",
          "ConnectTimeout", "Other")


def child_diagnostic(exc):
    stage, line = "unknown", None
    tb = exc.__traceback__
    while tb:
        code = tb.tb_frame.f_code
        if Path(code.co_filename).parent == Path(__file__).parent and code.co_name in STAGES:
            stage, line = code.co_name, tb.tb_lineno
        tb = tb.tb_next
    kind = type(exc).__name__
    result = {"stage": stage, "cause": kind if kind in ERRORS else "Other"}
    if line is not None:
        result["line"] = line
    status = getattr(exc, "status", None)
    if kind == "CloseApiError" and type(status) is int and 400 <= status <= 599:
        result["http_status"] = status
    return result


def failure(state, exc):
    result = {"state": state, "error_type": type(exc).__name__}
    if isinstance(exc, subprocess.CalledProcessError):
        result["exit_code"] = exc.returncode
        try:
            data = json.loads(exc.stdout or "{}")
        except ValueError:
            return result
        if (isinstance(data, dict) and data.get("stage") in STAGES
                and data.get("cause") in ERRORS):
            result.update(stage=data["stage"], cause=data["cause"])
            line = data.get("line")
            if type(line) is int and 1 <= line <= 9999:
                result["line"] = line
            status = data.get("http_status")
            if data["cause"] == "CloseApiError" and type(status) is int and 400 <= status <= 599:
                result["http_status"] = status
    return result


def run_child(command):
    return subprocess.run(command, capture_output=True, text=True, timeout=TIMEOUT_SECONDS,
                          check=True, env={**os.environ, "DNC_PRIVATE_DIAGNOSTIC": "1"})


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
        completed = run_child(command)
        report = json.loads(completed.stdout)
    except (subprocess.SubprocessError, ValueError, OSError) as exc:
        print(json.dumps(failure("failed", exc)), flush=True)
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
            completed = run_child(command)
            reconnect_report = json.loads(completed.stdout)
        except (subprocess.SubprocessError, ValueError, OSError) as exc:
            print(json.dumps(failure("reconnections_failed", exc)), flush=True)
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
