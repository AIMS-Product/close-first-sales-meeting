# Approved historical Owned Since corrections — execution checkpoint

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

Status: **approved batch continuing; initial recovery resolved; batch incomplete**.

**Latest policy:** the user subsequently requested a simple one-field operation.
The [date-only policy](date-only-correction-policy-2026-10-22.md) supersedes the
worker-scan/release checks below for this one-time batch. The first 130 used the
earlier path; the next five passed the simplified path, bringing the checkpoint to
135 verified. The remaining 1,349 continue with current owner/value checks and direct
readback. The approved dates are unchanged.

The October 22 18:57:48 UTC read-only checkpoint verified **42 corrections**, **zero
recovery states**, and **1,442 remaining**. Active two-record continuation results under
`release/evidence/current-owner-scan-20261022/` are authoritative for subsequent progress.

The user approved exactly 1,484 date-only corrections on October 22, starting with five
and requiring readback, zero-write replay and persistence before continuing. The batch
digest remains `0d42816b13c2fc48d050b24c3cd7bdc1d71a8a5c9754cdb64df2fc2dfa65aa0a`.
Four exclusions remain excluded. The original disabled approval example is preserved;
the direct authorization is recorded separately in the private approved file.

| Scope | Result |
| --- | --- |
| First five | Five PUTs, five verified; independent post-scan persistence and live zero-write replay passed |
| Next five | Five PUT attempts; original final-record recovery subsequently reconciled with zero additional PUTs |
| Independent native readback | All ten approved dates match; captured owner/status/tag/source fields, genuine assignment/event and first-call pins unchanged |
| Verified at latest stored checkpoint | 42; every stored plan's approved semantics and original digest verified |
| Remaining approved records at checkpoint | 1,442 |
| QA admissions / owner, status, tag writes / ledger mutations | Zero |

## Execution and recovery evidence

Private evidence is under `release/evidence/historical-date-review-20261022/`:

- `approval.approved.json`: direct user approval and exact batch digest.
- `execution-first-five/`: stopped before intent/PUT when the existing worker was crashed.
- `execution-first-five-attempt2/`: stopped before intent/PUT while the scan was stale.
- `execution-first-five-attempt3/results.json`: five successful corrections.
- `first-five-independent-persistence/verification.json`: native readback and unchanged
  genuine ownership after a subsequent owner scan.
- `replay-first-five-attempt2/results.json`: five verified, zero PUTs.
- `execution-chunk-00005/results.json`: four verified and one stopped after PUT.
- `execution-chunk-00005/offline-stop-diagnosis.json`: the final record's observed date
  matches its approved after value; clock and owner/event match, with no date issues.
  The scan age at stop was 122,449 ms, beyond the 120,000 ms gate.
- `first-ten-independent-native-readback/verification.json`: all ten current native
  values and unchanged captured fields/proofs. This does not certify scan freshness
  or override the durable recovery state.
- `jsonb-replay-tests.json`: all 286 tests passed.

The original owner worker crashed on Close HTTP 429 responses. Its existing deployment
was restarted without rebuilding, changing image/configuration, or deploying the staged
first-call worker. The recovered worker is processing existing ownership work; its scan
is advancing but remains behind the date writer's freshness requirement. Existing owner
worker writes are distinct from this batch's ten datetime-only PUT attempts.

A live replay found that PostgreSQL JSONB reorders stored plan properties. The narrowly
scoped fix in `331ea0a3` restores the reviewed schema order before verifying the unchanged
V1 hash. Missing/extra fields and changed values remain rejected. Actual PostgreSQL
roundtrip replay/reconciliation tests pass, and the live first-five replay passed.
The approved business batch and date values were not changed.

## Current scan and continuation

The user requested a current scan and continuation. Automatic approval review rejected
a proposed local scan that would enqueue ownership signals and advance the shared cursor,
because those controls could trigger existing worker writes beyond this correction batch.
That action was not executed. The safer alternative performed a forced-read-only
incremental Close scan using the unchanged native client/classifier: 90 recent events,
one classified signal, no production writes. The original worker advanced its own scan
into the allowed window; no manual queue or cursor writes were needed.

The tenth record was reconciled through the existing CLI with `attempts: 0` and a
verified outcome. The two-record runner now waits for the existing worker's scan before
each chunk. Its local scheduling headroom is 75 seconds; the production writer's original
120-second scan-age gate and all source/owner/hold/intent/readback checks are unchanged.
The earlier conservative supervisor was retired only after its in-flight child completed.

Additional private evidence:

- `historical-date-review-20261022/reconcile-offset9-20261022/`: first read-only attempt
  stopped as its scan window expired; zero PUTs.
- `current-owner-scan-20261022/capture-1792694356177/`: read-only current scan and source.
- `current-owner-scan-20261022/continuation-*/reconcile-00009/results.json`: successful
  recovery reconciliation; zero PUTs.
- `current-owner-scan-20261022/continuation-*/apply-*/results.json` and
  `continuation-v2-*/apply-*/results.json`: per-chunk outcomes; fresh output paths.
- `current-owner-scan-20261022/progress-0042.json`: read-only journal/digest comparison
  and current scan checkpoint at 18:57:48 UTC.

### Repeated metadata reads

At the 82-record verified prefix, the local runner stopped at a chunk boundary to
reduce repeated field/status-definition reads. Only native metadata may now be reused
for at most 30 seconds, retaining its original timestamp, source file and SHA-256 hash.
Malformed, stale, future-dated, foreign or incomplete metadata triggers fresh native
reads. Reuse never renews the timestamp. The date writer additionally checks metadata
against its existing source-age limit. Every lead, meeting, deal, roster and ownership
read remains live, and the original pre-intent and post-PUT checks remain in place.

All 290 release tests and five Python metadata tests pass; typecheck, build and Python
compilation pass. A live read-only comparison of one already-corrected approved lead
matched native definitions/statuses exactly, preserved their timestamp, reread ownership
and reduced the second capture from 12 GETs to four live lead/calendar/deal GETs.
See `metadata-native-validation.json` and `metadata-optimization-tests.json` under the
current-scan evidence directory. The approved batch/dates, 120-second ownership-scan
gate, write budgets, locks and uncertainty handling are unchanged.

## Continuation and recovery rules

1. Verify the same deployed worker proof and a current native ownership scan. Do not
   advance the cursor manually, weaken the freshness gate, or change genuine ownership
   dates to first-call dates.
2. The original offset-9 recovery is resolved. Reconcile any subsequent recovery only
   with explicit `--mode reconcile` and its exact offset/limit in a new output directory.
   That mode forbids provider PUTs. A changed source retains the stop for review.
3. Check whether the existing local runner is active before launching another one.
   Validate the current verified prefix against the approved digest, then continue only
   unattempted records. The existing runner stops on any uncertain outcome; never repeat
   an uncertain PUT or silently widen the approved date values or lead scope.
4. Independently verify final native values, durable states and counts for the approved
   IDs before declaring the 1,484-record correction complete.

Approval persists for the exact batch. No further approval is needed merely to resume
those unchanged corrections after their existing gates pass. Ongoing first-call worker
activation and milestone 2 QA admission remain unfinished; no later milestone advances.
