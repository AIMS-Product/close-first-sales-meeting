# Initial cleanup staged under Dom — exact preview

## Current scope and authority

The user approved pool inclusion of 3,900 leads and the visible label
`Released - [Original Closer Name]`. They then amended the initial handoff:
**assign Lead Owner to Dom Ellis as a temporary holding state until QA rolls out**.
This supersedes both clearing the owner and immediate QA assignment for this batch.
The user's original requirement to approve the concrete production preview remains
in effect. No production release write or activation has occurred.

The temporary staging step does not start QA admission or the five-business-day
timer. QA calendar, coverage, source representation and exception-policy decisions
remain tracked for QA rollout; they are not new exclusions from this initial pool.
Later recurring work follows successful cleanup, preserving sequential execution.

## Fresh exact-cohort result

Read-only native/operational capture completed **October 22, 2026, 3:52:31 p.m.
Pacific** (22:52:31 UTC), using existing credentials and complete pagination:

- Exactly **3,900** frozen candidate IDs; no scope expansion.
- **3,900 proposed**, zero newly excluded and zero unresolved.
- Every original closer still matches the pool. Current first-meeting/ownership
  clocks and approved historical observations remain at least 30 days old.
- No upcoming/in-progress meeting, incomplete future task or manual Yes on any
  candidate. Tom remains outside the pool; all prior 1,277 exclusions stay outside.
- Native lead fields were captured twice. Current Lakebase ownership proofs and
  pins were read in separate read-only snapshots. **4,811 meeting objects** were
  read. No history audit, event injection, ledger mutation or proof backfill ran.

## Exact proposed fields

One lead PUT per candidate, containing only:

| Field | Before | After |
| --- | --- | --- |
| Lead Owner | Original closer's Close ID | Dom Ellis (`user_hqv8aEy844FqW29HDFof8hPyBiJx1XBxaDkdUtqc1Qp`) |
| Lead Batch | Existing string or blank | Existing string preserved verbatim, then ` | Released - [Original Closer]`; blank becomes the label alone |

The closer ID/name and original field values are preserved in every exact plan;
QA can read the original closer directly from the label. There are **7,800 field
assignments in at most 3,900 lead PUTs**. No date, status, opportunity, source, task,
SMS hold or QA timer is included in these request bodies.

Batch digest:
`3a5c0528e02648f4496dc704a2e809c22de318f6323550f0e007adf7c61b717c`.

| Original closer | Proposed leads |
| --- | ---: |
| Christian Hartwell | 416 |
| Eric Piccione | 386 |
| Joe Vaughan | 745 |
| Luke Herman | 319 |
| Oscar Pugh | 534 |
| Robin Perkins | 589 |
| Scott Seymour | 384 |
| Shreya Bechra | 527 |
| Total | **3,900** |

## Temporary owner and assignment inspection

Dom's exact native Close identity and current organization membership were verified;
he is an admin member of the correct organization. SteelTrap's company roster labels
him inactive; no account status was changed. The initial write targets the verified
Close account, not a new QA identity or Company User assignment.

Current assignment source was read at CRM main revision
`28617ee74a38fbb81080739e184aab79bbbf2f96`. The inspected Lane 2/setter/TLG assigners
select leads without a Lead Owner. The Lane 2 reclaim branch reads native Close
organization membership, where Dom is present, and he is not in its explicit
departed-user list. No published assignment source recognizes the new release label
as a shared hold. **The temporary owner, not the label, keeps these leads outside
those inspected unowned pools.** This is a source/schedule observation, not a claim
that every external writer has adopted the future QA hold contract.

Cron-job.org's inspected CRM schedules were disabled at this read. No schedules were
changed or jobs invoked. The existing Railway owner worker remains on deployment
`0f48aa2a-5720-4384-9b5f-451f04ece144`; the hourly status service retains
`17 * * * *`. No worker was deployed/reconfigured here.

Normal existing automation may subsequently project the Dom ownership change into
Owned Since or synchronize non-won opportunity owners. Those downstream operations
are not actions in this preview, and the immutable ledger continues normal ingestion.
No immutable record is edited, backfilled or fabricated by this work.

## Implementation and validation

`src/release/stagedRelease.ts` implements the exact plan/transport and a
transport-neutral coordinator: exact plan approval, original-closer intent before
PUT, fresh before-value/protection checks, independent readback, zero-write verified
replay, and explicit recovery without blind retries. It does not install a cron or
production batch activation. Existing release/SMS/shared assignment files are untouched.

**62 targeted tests passed** (26 staging, 21 current first-meeting, 15 initial-wave).
Release TypeScript checking/build, preview TypeScript checking and Python compilation
passed. All 3,900 field mappings and source/output hashes were independently checked.
The full PostgreSQL integration suite was not rerun for this isolated staging change.
The first Vitest invocation hit the shared dependency symlink's sandbox cache limit;
using its native config loader completed the tests without writing outside this checkout.

## Private evidence

- `evidence/owner-clear-3900-preview-20261022/staged-preview.html`: searchable exact before/after list.
- Same directory: `staged-plans.json`, `staged-screening.json`, `staged-summary.json`,
  unapproved `staged-approval.example.json`, source captures and SHA-256 manifests,
  `staged-independent-validation.json`.
- `evidence/dom-release-assignee-20261022/`: native account/membership evidence.
- `evidence/owner-clear-assigners-20261022-r2/`: current source/schedule inspection.
  The first inspection attempt stopped at a now-absent PPA assigner file; the second
  checks the pinned source tree and correctly records the path as absent.

## Next sequence

1. User reviews and approves the exact concrete two-field batch above.
2. Refresh exact current protections/before values immediately before the approved
   operation; skip changed/protected leads rather than widening the cohort. Record
   intent, apply once, independently read back and reconcile any uncertain result.
3. After verified cleanup, finish recurring first-meeting/reschedule date maintenance
   and recurring release. They remain undeployed/inactive and must use their own
   concrete approval and preserved recurring protections. The initial historical
   inclusion is not a recurring age fallback or blanket backlog authorization.

**Actual writes: zero. Production activation: off. Milestone 2 acceptance remains open.**
