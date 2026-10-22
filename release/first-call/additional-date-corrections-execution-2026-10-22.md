# Additional Owned Since corrections — October 22, 2026

Status: **196 approved corrections complete and independently verified**.

The user approved the exact additional 196-record date-correction packet with
“ok correct them then.” The original proposal and its disabled approval values are
preserved in the initial-wave age packet; this execution has a separate exact-batch
approval and SHA-256 digest. No lead IDs or dates were added or changed from review.

Only `Current Owner Since` was changed, from the ownership-change date to the verified
scheduled first closer meeting in the same ownership stint. The existing field-only
runner checked current owner, genuine ownership event/stint and expected before value,
used existing ownership locks and the mutable date journal, committed intent, made one
PUT attempt per lead, and read owner/date back after each chunk of at most five.
No calendar/deal/task/release/worker-scan audits were repeated for this field correction.
Existing credentials and the previously tested writer were reused; no code change or
worker deployment was needed.

| Result | Count |
| --- | ---: |
| Approved exact records | 196 |
| Datetime-only PUT attempts | 196 |
| Verified journal outcomes | 196 |
| Independent native date matches | 196 |
| Independent native current-owner matches | 196 |
| Held / recovery / remaining | 0 |
| Release or QA admission writes | 0 |
| Immutable ledger mutations/backfills | 0 |

Together with the separately completed 1,484-record batch, **1,680 date corrections**
are verified. All 196 are distinct from that original batch. No owner, status, release
tag, SMS-rest hold, HOT hourly job or genuine assignment timestamp was changed by
this operation. The recurring first-call/reschedule worker and QA release activation
remain separate incomplete work.

The prior fixed-snapshot first-meeting result remains historical: 192 of these leads
were over 30 days and four were under 30 then. Recalculate ages and recheck current
meetings/tasks/manual exclusions before any release. The 471 unresolved clocks were
outside this correction approval and remain unchanged. No release is authorized here.

Private evidence: `release/evidence/initial-wave-date-corrections-20261022/`:

- `batch.json`, `approval.approved.json`, `approval.field-only.json`, `preparation.json`
  and `source-manifest.json`: exact scope, direct authorization and retained evidence.
- `apply/results.json`, chunk/attempt receipts and HTTP trace: 196 verified one-field writes.
- `final-readback/summary.json`, `results.csv`, native/journal readbacks and manifest:
  independent post-batch verification of every approved record.
- `completed-manifest.json`: links final approval, execution and readback proofs.

The initial-wave native screening and Lakebase confirmation packets are preserved as
historical snapshots. Refresh the concrete release preview before requesting release
approval; no later milestone was advanced.
