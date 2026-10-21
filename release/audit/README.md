# Current Owner Since — October 21 full read-only audit

The user requested a full reassessment before lead-release planning, using current
Close values and calendar records with SteelTrap as supplemental ownership evidence.
This audit changes no business fields, workflow configuration, holds, schemas or ledger
records. It does not advance QA admission or later milestones.

## Results

The Close baseline contains 112,094 leads. The audit enumerated **67,329 actual
owner/date records** and reconciled **all 5,165 active Lane 1 closer-owned leads**.
It read 6,147 calendar meetings and 5,018 opportunities for the initial closer cohort,
then refreshed changed closer records. Fifty-four independent exact-lead opportunity
reads, including all multi-deal cases, matched the embedded native source.

| Recommendation for closer-owned records | Leads |
| --- | ---: |
| Replace assignment time with the verified scheduled first-call date | 1,533 |
| Unset the clock until a first call/replacement is booked for the current stint | 1,933 |
| Hold for source/appointment evidence review | 1,134 |
| Preserve won/protected records | 565 |
| **Total current closer cohort** | **5,165** |

The unset group contains 1,866 without a verified first-call booking in the current
stint and 67 awaiting replacement. This does not remove ownership or erase the
underlying assignment fact. The nonprotected review group contains 611 with missing
current-stint proof and 523 with calendar/type/cancellation/reschedule or host ambiguity.

There are 66,062 values matching genuine assignment time across the full date census.
The earlier backfill met its assignment-date requirement. The changed business rule
requires a different release anchor: scheduled first closer call for the current stint.
Do not treat a lead-wide earliest call, a call from a previous stint, a follow-up,
lead creation, or an unresolved calendar replacement as that anchor.

The old field alone crosses 30 days for 3,156 closer leads; only 1,301 have a verified
first-call clock past 30 days. Of the difference, 24 have a later verified deadline and
1,831 have an unset/unknown clock. These are **clock-only counts**, before release
protections and approval gates. They are not an executable release list. Correcting
an old value today does not create a new-release event or admit backlog.

## Source and coverage

- Primary: partitioned Close searches for every lead with an owner or Current Owner
  Since value; full calendar reads for current closers; complete native lead opportunity
  arrays plus independent exact-lead opportunity verification.
- Supplemental: 67,196 current SteelTrap ownership-control rows, final changed rows and
  unfinished queue, a verified unchanged active closer roster, and the prior hash-verified
  ownership evidence/backfill/lineage artifacts in the SteelTrapAuditLog repository.
- The prior retained ledger evidence was reused. No immutable ledger history scan was
  repeated and no immutable record was modified or backfilled.
- The source boundary is a live read interval, not an atomic Close snapshot. Changed
  records were reconciled and their calendars/deals refreshed. Any eventual write needs
  a fresh exact-lead check against the approved source/owner/appointment evidence.

**Native count limitation:** Close reports 1,014 records for inactive owner William
Nowak but complete cursor pagination returns 1,013 unique IDs. This isolated one-record
count discrepancy explains the advertised full date count of 67,330 versus 67,329
returned records. It does not affect the exactly reconciled active-closer cohort.
No unseen ID/date was invented. Keep the source discrepancy open.

The operational reader could not read the separate live dashboard-serving supplement;
the existing default identity also reached the bounded dashboard query timeout. That
surface supplied no dates. Current operational ownership facts and retained verified
source evidence were available and used; missing current-stint facts remain unknown.

## Artifacts and checks

Private CRM data is Git-ignored under `../evidence/full-owned-since-audit-20261021/`:

- `report.html`: filterable closer/action/lead review, rep totals, source evidence and limits.
- `closer-date-audit.csv`: all 5,165 closer records, dates, evidence gaps and protections.
- `all-owner-date-census.csv`: all 67,329 actual returned owner/date records.
- `proposed-date-corrections.json`: 3,466 exact one-field recommendations, all nonexecutable.
- `audit-summary.json`, `validation.json`, `manifest.json`: counts, checks and SHA-256 source/artifact pins.
- Native responses, HTTP trace hashes, ownership snapshots, the isolated count check and
  superseded intermediate attempts are retained alongside the report.

Offline validation passed unique source/coverage checks, per-closer/category totals,
current ownership before proposals, exact native appointment/date identity, 30-day
arithmetic, protected-record exclusion, unset states, independent deal parity and
zero executable/backlog actions. TypeScript checking and Python compilation passed.

These are audit-specific tools, not installed jobs or production actuators:

- `collect_owned_since_full.py`: read-only phased capture. Close permits only GETs and
  POSTs to its read-only search endpoint. SQL transactions are forced read-only.
- `analyze_owned_since_full.ts`: reuses `firstCallClock.ts` and `releasePolicy.ts` over
  saved evidence; never connects to production.
- `verify_deal_sample.py`: independent exact-lead deal verification.
- `render_owned_since_report.py`: offline report rendering.
- `validate_owned_since_audit.py`: offline coverage, arithmetic and artifact validation.

## Joe's initial-cleanup clarification — read-only preview complete

After this audit, the user relayed Joe's approval to include currently closer-owned
leads older than 30 days even when there is no meeting. For the initial cleanup,
an upcoming meeting **or a future task** blocks release. Existing won/other-active-deal
protections and explicit release-target identification still apply. The intended
handoff remains original-closer capture, persistent release tag, QA hold and transfer
to Osheana; this clarification does not authorize a bulk production write.

The user confirmed: **use first-call date when verified; use continuous ownership age
when no first-call booking exists**. A more recent verified first call controls even
when ownership is older than 30 days. Canceled calls awaiting replacement and ambiguous
calendar histories remain held. The fallback applies only to this one-time cleanup;
the ongoing first-call rule is unchanged.

The counts and correction recommendations above describe the policy at audit time.
They are not an initial-cleanup clearance list: the original audit did not fetch tasks.
The separate [initial-cleanup preview](initial-cleanup-preview.md) refreshes current
ownership, calendar, task and deal evidence under the confirmed rule. The original
audit evidence and immutable ledger remain unchanged.

## What follows

1. Review the proposed correction groups. The previous three-lead pilot approval does
   not authorize these 3,466 bulk changes.
2. Complete the deployed, coordinated date writer and original bounded pilot before
   executing additional changes. Preserve genuine assignment facts and non-closer behavior.
3. Resolve held evidence individually; do not manufacture ownership history or reschedule links.
4. Finish and revalidate the first-call-based QA handoff to Osheana only after the date
   step is verified. Exceptions, explicit release target, future meeting/deal protections,
   QA calendar/coverage and new-release cutoff remain required. Later routing, qualified-ready
   criteria, booking credit/cash and reporting definitions remain tracked and deferred.
