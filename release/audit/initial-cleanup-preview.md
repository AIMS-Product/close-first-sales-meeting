# Initial cleanup — read-only preview

## Confirmed rule

The user relayed Joe's initial-cleanup permission and then confirmed the clock:
use the verified scheduled first closer-call date for the current ownership stint;
use verified continuous current ownership only when no first-call booking exists.
An unclear calendar history is not proof of no booking. Canceled first calls waiting
for a replacement remain held under the existing cancellation instruction.

The chosen date must be at least 30 elapsed days old. Future/in-progress meetings,
future incomplete tasks, won/protected records and other active deals block release.
The release-target deal must be identified uniquely and belong to the current closer.
The ongoing first-call policy is unchanged by this one-time ownership fallback.

## Result at October 21, 2026, 23:34:36 UTC

| Current closer-owned leads | Count |
| --- | ---: |
| Pass timing and known protections; activation gates remain | 2,221 |
| Blocked by age or protections | 1,673 |
| Hold for ownership/calendar/deal/other evidence review | 1,261 |
| **Total reconciled closer cohort** | **5,155** |

The candidate group includes 1,008 verified first-call clocks and 1,213 continuous
ownership fallbacks with no first booking. Within that group, 382 lack a mapped
Entry Source for QA's call representation. These are screening candidates, not
executable releases. Osheana Mitchell's active company-scoped account is verified.

The closer population changed from 5,165 in the prior audit to 5,155 in this refresh.
The new native count reconciled before and after capture. These are live-read
intervals, not a shared atomic Close/database snapshot. Changed source records stay held.

All 724 organization-wide incomplete tasks due today or later were paged to a terminal
response; 183 current closer-owned leads have task protections. Timed tasks block at
or after the preview boundary. Date-only tasks due today are held conservatively using
America/Chicago. Overdue and undated tasks are outside Joe's future-task rule.
No task owner filter is applied. Existing SMS-rest holds are never cleared.

## Review artifacts

Private data remains Git-ignored in `../evidence/initial-cleanup-preview-20261021/`:

- `preview.html`: filterable report, closer totals and five example handoffs.
- `screening.csv`, `screening.json`: all 5,155 leads, evidence, blockers and proposals.
- `bounded-preview.json`: five proposed handoffs, chosen among mapped-source candidates
  by oldest release threshold then lead ID. These examples have no pilot/bulk approval.
- `validation.json`, `policy-checks.json`: integrity and independent native checks.
- `manifest.json`: source/artifact hashes, coverage limits and zero-write receipts.
- Start/end/final captures and HTTP traces retain the source observations.

The five examples show exact before/after Lead Batch, target-deal status/owner and
lead status/owner values, plus original-closer capture before ownership changes.
They reuse `planAdmission`, the existing `resolveFirstCallClock`, `hasVerifiedAssignment`,
deal/calendar protections and shared source mapping. The cleanup clock adapter and
task predicate are offline audit tools; no production writer imports them.

The runtime's raw activation-gate list still includes flags from its earlier policy.
Osheana's identity and the initial-cleanup clock are already confirmed; no repeated
business approval is requested for those decisions. QA staffing coverage, calendar
details and the production adapters still need completion.

## Verification and boundaries

- Seventeen policy checks passed, including first-call precedence, no-booking fallback,
  canceled/ambiguous holds, new-stint proof, DST arithmetic and task date boundaries.
- Nine cohort/native checks passed, including exact coverage, candidate clock/deal
  safety, preservation of existing batch text, original-closer exclusion and no activation.
- Ten exact-lead incomplete-task reads independently matched future-task classification.
- Five exact-lead opportunity reads matched the proposed targets and other deals.
- Strict audit TypeScript checking, package type checking and package build passed.
- Python compilation and generated HTML/JavaScript syntax checks passed.
- Existing credentials and read-only SQL transactions were used. Current calendars and
  ownership controls were refreshed; no full immutable-history scan was repeated.

No production lead/date/owner/status/tag/hold/schema/configuration writes, activation
or immutable-ledger changes were made by this preview. Earlier date-pilot schema
installation and staged worker settings remain prior work, not actions of this preview.

## Next within milestone 2

Complete and verify the authorized date-worker pilot, amend production admission for
this initial-cleanup rule with fresh task checks, and finish shared ownership/hold
protection against competing assigners. Preserve HOT maintenance and SMS-rest holds.
Approve the five-business-day Chicago calendar details and QA absence coverage; resolve
individual overrides with Joe without inventing exception-field or extension rules.

Only then request approval of a fresh exact initial-cleanup batch/cutoff and its writes.
The earlier three-lead date approval does not authorize these handoffs or the bulk
screened population. No milestone 3 advancement, qualification logic, later routing,
cash attribution or reporting definitions are included here.
