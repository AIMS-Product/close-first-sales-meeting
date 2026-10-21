# V1 first-call date writer — candidate implementation

October 21, 2026. Built locally; production migration, deployment, configuration and
date writes remain OFF. This slice completes the available date-writer code before
returning to QA admission. It does not advance routing or later milestones.

## What changed

The existing ownership worker retains its original assignment event/time. Its isolated
candidate branch can delegate the displayed Current Owner Since field for an approved
allowlist of at most five leads and verified closer IDs. Non-closers, non-pilot leads
and unassignment keep the prior behavior. No existing setting or running service changed.

The CRM automation reuses the tested first-call resolver and existing Python meeting
classification. `hasVerifiedAssignment` separates genuine ownership proof from the
displayed business date; the legacy assignment-clock eligibility evaluator remains
strict, so it cannot accidentally authorize the new QA clock.

`ownedSinceProjection.ts`, `ownedSinceJournal.ts` and `ownedSinceRuntime.ts` provide:

- A one-field date plan with exact before/after values, original closer, genuine
  assignment, owner event and first-call identity. No owner/status/tag or QA-hold write.
- A durable first-call pin per ownership stint, plus committed action intent before
  a single Close PUT. Same-ID moves retain the pin; no replacement-ID inference.
- The existing shared tenant fence followed by the ownership worker's lead lock.
  Any shared hold, including expired SMS rest, or uncertain shared write blocks it.
  This component only reads shared control tables; it never clears holds.
- Fresh complete native calendar/deal reads, current ownership/queue/scan checks,
  protected-won handling and datetime-field schema verification. Independent readback
  verifies the same date, first-call identity and ownership after writing.
- Zero-write replay, persistent per-pilot write counts, and recovery after uncertain
  outcomes. Reconciliation is read-only with respect to Close; it never retries a PUT
  or restores an old lead image. Changed-source recovery needs review.

The candidate SQL in `../sql/003_owned_since_projection.sql` creates two mutable
control tables with forced company/org RLS and limited grants to the existing runtime
role. A trigger preserves the pinned first-call identity and original assignment facts.
It does not touch the immutable ledger or existing ownership tables. No production
DDL or grants were run; use the already authorized schema-owner migration path later.

## Concrete packet and runtime boundary

`npm run preview:owned-since -- --input <saved-current-evidence> --output <new-directory>
--pilot-id <review-pilot>` additionally emits `date-plans.json` and a gated
`activation.example.json`. It remains a read-only renderer with no apply flag.

The example permits only the shown date-plan digests and lead IDs. Its proposed
technical limits are a 24-hour packet review window, 60-second fresh-source age,
120-second ownership-scan age, and no more date-write attempts than the packet shows.
Worker deployment/coordination and shared-fence receipts plus approval are unset.

`createOwnedSinceRuntime` uses the existing managed PostgreSQL connection, existing
Close key and existing local Python environment. It invokes the bounded collector for
one exact lead. No organization-wide history query, new account, service or schedule
is introduced. The write boundary is `applyOwnedSince(plan, activation, ports)`; every
gate and source check runs inside the shared fence. No automatic apply command or
production schedule was installed.

The refreshed [five-lead review packet](../evidence/owned-since-writer-20261021-review/preview.html)
has the same three exact date proposals, one protected won lead and one reschedule held.
At its 12:38 p.m. Pacific capture, one first-call clock had reached 30 days. There are
still zero release/QA changes. The companion JSON includes date plans, proposed worker
configuration and unset activation receipts. This remains a date correction sample,
not a release launch cohort.

## Verification

All 230 CRM tests passed across 14 files; all 241 gateway tests passed across 23 files.
CRM type check/build, scoped worker TypeScript build, changed-worker-file lint and Python
compilation passed. PostgreSQL integration proved committed intents, stable pins,
zero-write replay, uncertain-write reconciliation, limited-role RLS/grants, fixed write
budgets, the genuine owner worker's lock and the real shared store's tenant fence.
Expired SMS-rest holds remained intact. All provider writes in tests were simulated.
The private PostgreSQL fixture was stopped afterward. See `writer-validation.json`.

## Remaining gates

1. Install the reviewed control tables/grants and verify the actual runtime role.
   Local fixture/RLS proof does not certify production permissions.
2. Deploy and configure only the ownership worker's reviewed pilot delegation. Obtain
   a receipt matching the precise lead and closer scope before enabling the CRM writer.
3. The SMS owner has acknowledged that ownership generations must use genuine event/time
   evidence. Its shared guard migration is **not implemented or production-certified**.
   Do not independently edit its files or treat that acknowledgment as a deployment receipt.
4. The user authorized step 1 (deploy/verify the three-lead date pilot) on October 21.
   Refresh the exact date packet and verify that the approved changes still match before
   cutover/writes. Shared compatibility and storage/deployment receipts remain mandatory. The packet only
   corrects dates; a projection write never creates a new-release event or admits backlog.
5. After the date slice is accepted, amend the existing QA admission/journal guards for
   the first-call clock. QA is Osheana Mitchell; her active company/Close identity is
   recorded in `../milestone2/qa-assignee.json`. Absence coverage, Joe exceptions, Chicago calendar,
   source/integration and release-pilot gates remain tracked in milestone 2.

Replacement-ID lineage stays held. Qualified-ready logic, education, timers, credit and
Avoma/reporting definitions remain deferred. The original closer must still be excluded
from eventual bookings once that later branch is authorized.
