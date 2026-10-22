# One-time Owned Since correction while deployment is unavailable

## Completed — October 22, 2026

All **1,484 approved Current Owner Since corrections** are complete. Independent
Close readback at **20:14:40 UTC** matched all 1,484 dates and current owners; all
1,484 journal outcomes are verified, with **zero unresolved**. The first 130 used
the original guarded path; the remaining 1,354 used the explicitly authorized
field-only path. Four original exclusions stayed excluded. No owner, status, tag,
QA, queue/cursor or immutable-ledger changes were made by this correction batch.

Final private proof: `../evidence/current-owner-scan-20261022/field-only-final-readback/`
(`summary.json`, `results.csv`, native/journal readbacks and SHA-256 manifest).
The original approved batch digest remains
`0d42816b13c2fc48d050b24c3cd7bdc1d71a8a5c9754cdb64df2fc2dfa65aa0a`.
Ongoing first-call/reschedule worker deployment and QA admission remain incomplete.
Earlier checkpoint records below are historical and must not be replayed.

## Historical checkpoints / preparation

The user asked whether known dates can be corrected before Railway is ready.
A one-time direct Close correction is implemented separately from deployment of
ongoing first-call/reschedule maintenance. Execution follows the exact approved batch.

## Current status — October 22

The local historical-correction strategy is implemented and tested. The refreshed
packet contains **1,484 exact corrections**, with **four excluded** from the original
1,488 because their current ownership evidence no longer matches. No IDs were added.
Five independent exact-lead native comparisons matched the proposed fields and first
appointments. The full release suite passed **280 tests**, including actual local
PostgreSQL intent/lock/readback/replay checks. Package and preview TypeScript checks,
build and Python compilation passed. The user subsequently approved this exact batch.

Execution checkpoint: the first **five** corrections are verified, independently read
back after a subsequent owner scan, and replayed with **zero additional Close writes**.
Continuation stopped after ten total PUT attempts: **nine fully verified**, and **one
in recovery** because the post-write ownership scan age crossed 120 seconds. Independent
native readback matches all ten exact approved dates and confirms other captured fields
and genuine ownership evidence unchanged. The remaining **1,474 are unattempted**.
The recovery must be reconciled read-only after a current scan; never repeat its PUT.
See [execution checkpoint](historical-date-execution-2026-10-22.md). The approval reference and
per-chunk results are retained privately beside the review packet; the disabled example
is preserved. Approval does not cover owner/status/tag changes or QA admission.

The original ownership worker had crashed on Close HTTP 429 responses. Its existing
deployment was restarted without rebuilding or changing settings. Two date preflights
stopped before intent/PUT while worker proof or scan freshness was unavailable; the
same first five succeeded after the scan caught up. A live replay then exposed JSONB
property reordering in stored-plan readback. Commit `331ea0a3` restores the reviewed
schema order before verifying the unchanged V1 hash, rejecting extra/missing fields
and altered values. All **286** tests pass, including actual PostgreSQL JSONB replay
and reconciliation. The repeated live first-five replay verifies all five with zero PUTs.

Private current review: `../evidence/historical-date-review-20261022/preview.html`.
Its `batch.json` and `corrections.csv` hold the exact values; `approval.example.json`
is disabled and has no approval reference. The retained October 21 proposal below
is the input scope, not the current approval list.

## Why the historical subset can be evaluated separately

The owner worker queues actual owner changes. `classifyOwnerChange` returns no signal
for an update that changes only the datetime field; this classifier is unchanged from
the retained baseline `01024fa90f37748e032b95d405df5267a7f36678`. It does not sweep
every lead and restore assignment time on each scan. Earlier rollout language treated
deployment as a blanket prerequisite too broadly.

Existing queued ownership work can still write assignment time. A local correction
therefore needs the existing worker lead lock, tenant fence, current owner/event/queue
checks, a settled pre-activation ownership source, and independent readback. Never change
the genuine `app.close_owner_since_current.since_at` to a first-call date to persuade
the worker to accept it. Never mutate or backfill the immutable ledger.

## Exact proposed subset

The latest full closer snapshot through October 21, 2026, 23:34:36 UTC supports a
conservative **1,488-record date-only proposal**:

- Verified scheduled first closer call in the genuine current ownership stint.
- Assignment source older than the fixed worker activation at
  `2026-10-20T16:25:44.539116Z`.
- Current datetime is blank or exactly matches the genuine assignment time.
- No won/protected record, uncertain ownership, changed read, active marker or override.
- No canceled or ambiguous first-call history. No datetime clears.

Only `Current Owner Since` (`cf_2tuoNM0K9ND9na49hMsj02KI7732MuKSiFX2thJuIgU`)
would change. Leads with no first booking retain their ownership date under the
confirmed initial-cleanup fallback. This is independent of release eligibility;
there are no proposed owner, status, tag, task or QA changes.

The narrower count is not the earlier audit's 1,533-record recommendation count:
this uses a later snapshot and additionally restricts the proposal to settled
pre-activation ownership with an unchanged assignment-date value.

Private exact values and source hashes are Git-ignored under
`../evidence/settled-first-call-date-corrections-20261021/`:

- `preview.html`, `preview.json`, `proposed-date-corrections.csv`.
- `prepare_preview.py`: offline generation and integrity assertions; no API client.
- `owner-policy-source-proof.json`: exact unchanged classifier comparison and limits.
- `manifest.json`: source and proposal hashes.

## Implemented execution path; exact historical batch approved

The date coordinator now supports an explicit `settled_historical` mode. Its original
delegated-worker mode keeps its existing gates. Historical mode pins the actual running
worker deployment, image, command, tenant/field configuration, activation date and unchanged
owner-change classifier. It supplies no delegated lead/closer receipt. The read-only
native worker proof was reverified against Railway; no deployment or settings changed.

The user approved the refreshed 1,484-record batch in this chat on October 22.
Its digest is `0d42816b13c2fc48d050b24c3cd7bdc1d71a8a5c9754cdb64df2fc2dfa65aa0a`.
The earlier three-lead approval and four newly excluded records do not expand that scope.
Revalidate each proposed lead's before value, genuine owner/event, appointment, queue
and holds immediately before a write. Commit durable intent, issue at most one
one-field PUT, independently verify, and stop uncertain outcomes without retrying.
Do not widen the approved list or automatically clear dates.

The CLI `src/release/runHistoricalDateCorrections.ts` checks the exact batch digest,
approval reference, write budget and every date plan before connecting to production.
Each invocation handles at most five reviewed leads, selected by `--offset` and `--limit`.
It reuses the existing date journal, tenant fence and genuine owner-worker lead lock.
The shared schema must remain absent; any installed/partial schema or hold marker blocks
this mode. It never clears SMS holds. Current native source must be within 60 seconds
and the ownership scan within 120 seconds. Worker metadata is read-only and cached for
at most 30 seconds, with a fresh deployment comparison at both ends of each proof read.

The first-call identity and genuine assignment/event are retained separately. Unknown
PUT results become durable recovery and stop the chunk; there is no provider retry.
Replay and explicit read-only reconciliation forbid PUTs. A stored verified plan replays
without another write. Any changed worker/source, lost lock, pending owner work,
reassignment override, protected/won record or changed before value blocks the correction.
Manual Close edits are outside advisory locks; native before/after checks detect a
change and retain recovery rather than attempt rollback.

The enabled `approval.approved.json` records the direct user authorization. The approval
example remains `enabled: false`. Date intents and first-call pins are mutable control
records, separate from genuine ownership evidence and the immutable ledger. The execution
does not change owner/status/tag/QA fields, worker settings or schema, and never mutates
or backfills ledger records.

Example after explicit approval, using the existing credentials and Python runtime:

```sh
node --import tsx src/release/runHistoricalDateCorrections.ts \
  --batch evidence/historical-date-review-20261022/batch.json \
  --approval evidence/historical-date-review-20261022/approval.approved.json \
  --mode apply --offset 0 --limit 5 --output evidence/historical-date-first-five
```

The first-five readback, zero-write replay and persistence checks passed before the
second chunk began. Its final record stopped continuation; no later lead was tried.
When the scan is current, use `--mode reconcile --offset 9 --limit 1` with a fresh
output directory. Confirm zero PUTs and a verified durable state before resuming at
offset 10. Prefer smaller chunks with sufficient fresh-scan headroom; retain the
120-second runtime guard and all original batch values and protections.

Railway rollout remains necessary for the planned ongoing maintenance, followed by
the rest of milestone 2 QA admission work. This proposal advances no later milestone.
