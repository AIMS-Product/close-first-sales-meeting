# Approved historical Owned Since corrections — execution checkpoint

Status: **stopped for ownership-scan freshness; batch incomplete**.

The user approved exactly 1,484 date-only corrections on October 22, starting with five
and requiring readback, zero-write replay and persistence before continuing. The batch
digest remains `0d42816b13c2fc48d050b24c3cd7bdc1d71a8a5c9754cdb64df2fc2dfa65aa0a`.
Four exclusions remain excluded. The original disabled approval example is preserved;
the direct authorization is recorded separately in the private approved file.

| Scope | Result |
| --- | --- |
| First five | Five PUTs, five verified; independent post-scan persistence and live zero-write replay passed |
| Next five | Five PUT attempts; four verified; final record retained in recovery |
| Independent native readback | All ten approved dates match; captured owner/status/tag/source fields, genuine assignment/event and first-call pins unchanged |
| Remaining approved records | 1,474 unattempted |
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

## Resume only after current ownership evidence is available

1. Verify the same deployed worker proof and a current native ownership scan. Do not
   advance the cursor manually, weaken the freshness gate, or change genuine ownership
   dates to first-call dates.
2. Run the exact approved CLI with `--mode reconcile --offset 9 --limit 1` and a new
   output directory. This mode forbids provider PUTs. Verify the recovery becomes
   verified with zero PUT attempts. If any source has changed, retain the stop for review.
3. Reconfirm the ten attempted records and approved digest; resume only unattempted
   offset 10 onward in smaller chunks with fresh-scan headroom. Any uncertainty stops
   continuation. Do not replay an uncertain PUT.
4. Independently verify final native values, durable states and counts for the approved
   IDs before declaring the 1,484-record correction complete.

Approval persists for the exact batch. No further approval is needed merely to resume
those unchanged corrections after their existing gates pass. Ongoing first-call worker
activation and milestone 2 QA admission remain unfinished; no later milestone advances.
