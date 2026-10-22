# One-time Owned Since correction while deployment is unavailable

The user asked whether known dates can be corrected before Railway is ready.
A one-time direct Close correction can be evaluated separately from deployment of
ongoing first-call/reschedule maintenance. No production changes were made here.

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

## Execution is not enabled

The existing date actuator still requires deployed delegation. A separate tested local
historical-correction strategy has **not been implemented or enabled** by this preview;
no deployment receipt or delegated lead list has been fabricated to bypass that gate.
The actual running deployment/configuration must be reverified before execution.

Complete that local strategy and its verification, then obtain approval of the exact
expanded correction batch. The earlier approval covered only the three-lead date pilot.
Revalidate each proposed lead's before value, genuine owner/event, appointment, queue
and holds immediately before a write. Commit durable intent, issue at most one
one-field PUT, independently verify, and stop uncertain outcomes without retrying.
Do not widen the approved list or automatically clear dates.

Railway rollout remains necessary for the planned ongoing maintenance, followed by
the rest of milestone 2 QA admission work. This proposal advances no later milestone.
