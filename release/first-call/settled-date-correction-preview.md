# One-time Owned Since correction while deployment is unavailable

The user asked whether known dates can be corrected before Railway is ready.
A one-time direct Close correction is implemented separately from deployment of
ongoing first-call/reschedule maintenance. No production changes were made here.

## Current status — October 22

The local historical-correction strategy is implemented and tested. The refreshed
packet contains **1,484 exact corrections**, with **four excluded** from the original
1,488 because their current ownership evidence no longer matches. No IDs were added.
Five independent exact-lead native comparisons matched the proposed fields and first
appointments. The full release suite passed **280 tests**, including actual local
PostgreSQL intent/lock/readback/replay checks. Package and preview TypeScript checks,
build and Python compilation passed. Production date actions and pins both remain zero.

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

## Implemented execution path; approval remains off

The date coordinator now supports an explicit `settled_historical` mode. Its original
delegated-worker mode keeps its existing gates. Historical mode pins the actual running
worker deployment, image, command, tenant/field configuration, activation date and unchanged
owner-change classifier. It supplies no delegated lead/closer receipt. The read-only
native worker proof was reverified against Railway; no deployment or settings changed.

Obtain approval of the exact refreshed correction batch. The earlier approval covered
only the three-lead date pilot.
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

The full approval file is not present and the executor has not been invoked. The
exact approval example remains `enabled: false`. There were no owner/status/tag/QA,
schema/configuration, mutable-control or immutable-ledger production writes in this slice.

Example after explicit approval, using the existing credentials and Python runtime:

```sh
node --import tsx src/release/runHistoricalDateCorrections.ts \
  --batch evidence/historical-date-review-20261022/batch.json \
  --approval evidence/historical-date-review-20261022/approval.approved.json \
  --mode apply --offset 0 --limit 5 --output evidence/historical-date-first-five
```

Review first-five readback, zero-write replay and persistence through an owner scan
before processing further approved chunks. A failure stops continuation; no later lead
is silently tried after an uncertain operation.

Railway rollout remains necessary for the planned ongoing maintenance, followed by
the rest of milestone 2 QA admission work. This proposal advances no later milestone.
