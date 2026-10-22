"""Assemble the user-approved initial pool from saved evidence; no network or CRM writes."""
import argparse
import csv
import hashlib
import html
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / "evidence"
BASE = EVIDENCE / "initial-wave-v2-full-refresh-20261022"
HISTORY = EVIDENCE / "unresolved-856-history-20261022"
PROTECTION = EVIDENCE / "856-protection-recheck-20261022"
TOM = "lead_W1Lz4jzRbJB9VY3Ngclo6xlx5bUVSKH0iDVSPP10Q9F"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_text())


def indexed(rows, count):
    result = {row["leadId"]: row for row in rows}
    assert len(rows) == len(result) == count, "Unexpected size or duplicate lead IDs"
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    output = parser.parse_args().output.resolve()
    output.relative_to(EVIDENCE)
    assert not output.exists(), "Use a new output directory; retain earlier evidence"
    sources = [BASE / "candidates.json", BASE / "screening.json", BASE / "summary.json",
               HISTORY / "classification.json", PROTECTION / "results.json",
               PROTECTION / "summary.json", PROTECTION / "manifest.json"]
    source_hashes = {str(p.relative_to(ROOT)): digest(p) for p in sources}
    for filename, expected in read(PROTECTION / "manifest.json")["files"].items():
        assert digest(PROTECTION / filename) == expected, "Protection evidence hash changed"
    prior = indexed(read(BASE / "candidates.json"), 3044)
    screening = indexed(read(BASE / "screening.json"), 5177)
    history = indexed(read(HISTORY / "classification.json"), 856)
    protections = indexed(read(PROTECTION / "results.json"), 856)
    base_summary = read(BASE / "summary.json")
    protection_summary = read(PROTECTION / "summary.json")
    unresolved = {key for key, row in screening.items() if row["decision"] == "unresolved"}
    excluded = {key for key, row in screening.items() if row["decision"] == "excluded"}
    assert set(history) == set(protections) == unresolved
    assert not set(prior) & unresolved
    assert len(excluded) == 1277 and TOM in excluded
    assert set(prior) == {key for key, row in screening.items() if row["decision"] == "candidate"}
    assert protection_summary["protectionClear"] == 856 and protection_summary["evidenceIssues"] == 0
    additions = []
    for lead_id, record in history.items():
        protection, original = protections[lead_id], screening[lead_id]
        assert protection["protectionClear"] and protection["historicalOwnerMatches"]
        assert not protection["meetingIds"] and not protection["taskIds"] and not protection["issues"]
        assert protection["manualExclusion"] != "Yes"
        assert record["currentCloserId"] == protection["owner"] == original["ownerId"]
        assert record["currentCloser"] == original["ownerName"]
        assert record["allRetainedOwnerObservationsMatch"] and record["firstKnownOwnedRowHashValid"]
        assert record["ownerObservationAgeDays"] > 30 and protection["observedOwnerAgeDays"] > 30
        assert record["exactAssignmentAt"] is None and record["recordedAssignmentOrTransferEvents"] == 0
        additions.append({
            **original,
            "decision": "candidate",
            "poolAdmissionBasis": "user_approved_initial_wave_historical_ownership",
            "clockBasis": "user_approved_historical_owner_observation",
            "clockState": "historical_observation_accepted_for_initial_pool_only",
            "clockAnchor": None, "genuineAssignedAt": None, "ownershipEventId": None,
            "exactAssignmentAt": None, "ageDays": None,
            "issues": [], "historicalEvidenceLimits": original["issues"],
            "firstKnownOwnedAt": record["firstKnownOwnedAt"],
            "firstKnownOwnedEventId": record["firstKnownOwnedEventId"],
            "firstKnownOwnedSilverId": record["firstKnownOwnedSilverId"],
            "firstKnownOwnedHash": record["firstKnownOwnedHash"],
            "ownerObservationAgeDays": protection["observedOwnerAgeDays"],
            "protectionSnapshotAt": protection_summary["asOf"],
            "historicalOwnerMatches": True,
            "informationalEarliestCurrentCloserMeeting": protection["earliestCurrentCloserMeeting"],
            "bookingDateCaveat": protection["bookingDateCaveat"],
            "releaseExecutable": False,
        })
    pool = sorted([
        {**row, "poolAdmissionBasis": "prior_v2_screened_candidate",
         "protectionSnapshotAt": base_summary["asOf"]} for row in prior.values()
    ] + additions, key=lambda row: row["leadId"])
    indexed(pool, 3900)
    assert not set(row["leadId"] for row in pool) & excluded
    assert len(pool) + len(excluded) == len(screening)
    assert all(not row["releaseExecutable"] for row in pool)
    authorization = {
        "authority": "Direct user instruction on 2026-10-22",
        "instruction": "please add the 856 in the pool to be released and then let me know if there is anything left",
        "addedLeadCount": 856,
        "addedLeadIdsSha256": hashlib.sha256("\n".join(sorted(history)).encode()).hexdigest(),
        "scope": "Proposed initial release pool membership only",
        "productionReleaseWritesAuthorized": False, "dateWritesAuthorized": False,
        "ledgerBackfillAuthorized": False,
    }
    summary = {
        "assembledAt": datetime.now(timezone.utc).isoformat(),
        "status": "proposed_pool_updated_not_released",
        "priorCandidates": 3044, "historicalAdditions": 856, "candidates": 3900,
        "excluded": 1277, "unclassifiedPoolMembership": 0, "sourceCohort": 5177,
        "candidatesByCloser": dict(sorted(Counter(row["ownerName"] for row in pool).items())),
        "candidateClockBasis": dict(sorted(Counter(row["clockBasis"] for row in pool).items())),
        "priorClockAgeBuckets": base_summary["candidateAgeBuckets"],
        "addedHistoricalObservationAgeRangeDays": [
            min(row["ownerObservationAgeDays"] for row in additions),
            max(row["ownerObservationAgeDays"] for row in additions)],
        "protectionSnapshots": {"prior3044": base_summary["asOf"], "added856": protection_summary["asOf"]},
        "manualExclusionPreserved": "Tom Schoener under Scott Seymour; Yes",
        "qaRep": "Osheana Mitchell", "productionWrites": 0, "ledgerMutations": 0,
        "releaseActivation": False, "releaseExecutable": False,
        "remaining": [
            "Prepare exact per-lead handoff changes: original closer capture, persistent release marker, QA hold and ownership/status mapping.",
            "Certify shared hold installation and competing assigner protection before changing owners; preserve SMS-rest holds.",
            "Resolve applicable QA calendar/coverage/source/exception and integration gates for the handoff packet.",
            "Refresh current owner, upcoming meeting/task and manual exclusion protections immediately before approved execution.",
            "Obtain approval for the concrete production handoff packet; pool inclusion is not release activation.",
        ],
        "dateCorrectionPacketApplied": False,
        "historicalLimit": "Historical owner observations are accepted for this initial pool only; exact assignment dates remain unknown and no proof/date/ledger backfill is proposed.",
    }
    output.mkdir(parents=True)
    def save(name, value):
        (output / name).write_text(json.dumps(value, indent=2) + "\n")
    save("candidates.json", pool)
    save("added-856.json", sorted(additions, key=lambda row: row["leadId"]))
    save("summary.json", summary)
    save("authorization.json", authorization)
    save("validation.json", {"sourceHashes": source_hashes, "uniquePoolLeads": 3900,
         "exact856ScopeMatches": True, "overlap": 0, "excludedLeadsAdded": 0,
         "tomExcluded": True, "sourceEvidenceUnchanged": True, "productionWrites": 0})
    fields = ["leadId", "name", "ownerName", "poolAdmissionBasis", "clockBasis", "clockAnchor",
              "ageDays", "firstKnownOwnedAt", "ownerObservationAgeDays", "qaRep",
              "protectionSnapshotAt", "releaseExecutable"]
    with (output / "candidates.csv").open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(pool)
    rows = "".join("<tr>" + "".join("<td>" + html.escape(str(row.get(field) or "—")) + "</td>"
        for field in ["name", "leadId", "ownerName", "clockBasis", "protectionSnapshotAt"]) + "</tr>" for row in pool)
    (output / "preview.html").write_text("""<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Initial release pool</title>
<style>body{font:15px system-ui;color:#172338;background:#f6f8fa;margin:32px}main{background:white;padding:28px;border:1px solid #dae0e8;border-radius:12px}h1{margin-top:0}input{padding:12px;width:min(480px,90%);margin:16px 0}table{border-collapse:collapse;width:100%;font-size:13px}td,th{padding:10px;text-align:left;border-bottom:1px solid #eee}td{overflow-wrap:anywhere}.scroll{overflow-x:auto}</style>
<main><h1>Initial release pool · 3,900 leads</h1><p>3,044 previously screened + 856 approved historical additions. Designated QA: <strong>Osheana Mitchell</strong>.</p>
<p><strong>Proposed pool only. No CRM writes or releases. Activation is off.</strong> Tom Schoener remains excluded; all 1,277 prior exclusions remain outside this pool.</p>
<p>Prior 3,044 protection snapshot: October 22, 2026, 3:01 p.m. Pacific. Added 856: 3:29 p.m. Pacific, with zero upcoming meetings, future tasks or manual exclusions. Refresh before execution.</p>
<p>The 856 use user-approved historical owner observations; exact assignment dates remain unknown. Original first-meeting/ownership clock age buckets remain separate. No Owned Since correction is applied.</p>
<label for="search">Find a lead, closer or age basis</label><br><input id="search" type="search" placeholder="Search this saved pool"><p id="count">3,900 matching leads</p>
<div class="scroll"><table><thead><tr><th>Lead</th><th>Lead ID</th><th>Original/current closer</th><th>Age basis</th><th>Protection snapshot UTC</th></tr></thead><tbody>""" + rows + """</tbody></table></div></main>
<script>const rows=[...document.querySelectorAll('tbody tr')];document.querySelector('#search').addEventListener('input',e=>{let n=0;const q=e.target.value.toLowerCase();for(const row of rows){row.hidden=!row.textContent.toLowerCase().includes(q);if(!row.hidden)n++}document.querySelector('#count').textContent=n.toLocaleString()+' matching leads'});</script></html>""")
    assert all(digest(ROOT / name) == expected for name, expected in source_hashes.items())
    save("manifest.json", {"sourceFiles": source_hashes,
         "outputFiles": {p.name: digest(p) for p in sorted(output.iterdir())},
         "productionWrites": 0, "releaseActivation": False})
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
