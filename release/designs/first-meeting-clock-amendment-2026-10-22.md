# First scheduled meeting clock — October 22 amendment

Authority: direct user clarification, “it should be the first meeting” and
“and let's change it to count cancelled bookings.”

## Current rule

Use the **earliest scheduled meeting with the current closer in the current ownership
stint**, regardless of title or meeting classification. **Canceled bookings count**.
Use the meeting's scheduled occurrence (`starts_at`), not booking creation time or
attendance. A new ownership stint gets a new first meeting.

This replaces V1's sales-tier/title ambiguity checks and cancellation-without-replacement
wait. Multiple meetings are sorted by scheduled start; ties use stable activity ID order.
A declined/canceled appointment retains its scheduled date. A same-ID scheduled-time edit
uses the revised start. Separate booking records remain separate candidates, including
an earlier canceled booking when a later replacement exists. No title-based replacement
relationship or qualification definition is required by this amended clock.

Current closer participation must still be evidenced by native users/attendees; activity
creator alone is not proof. Meetings before the genuine current stint and other-closer-only
meetings do not start this clock. A meeting can include another closer if the current closer
also participates. Missing/foreign/invalid/incomplete source data still stays unresolved.

The initial cleanup's previously approved continuous-ownership fallback remains available
when no first meeting exists. This amendment does not authorize clearing dates or importing
a previous stint's meeting. Upcoming-meeting/task and manual-exclusion rules remain unchanged
for the one-time release wave. No release or production date write is approved by this rule change.

## Implementation and compatibility

- `src/release/firstCallClock.ts` now proposes `first_scheduled_closer_meeting.v2`.
- `src/release/firstCallClockV1.ts` preserves the historical V1 resolver and tests, so earlier
  evidence and exact approved batches are not rewritten to claim the new rule.
- Existing preview/date-planning consumers use V2. Old plan clock versions remain valid receipt
  types. Existing durable pins are never silently repointed: an earlier V2 selection that
  conflicts with a stored pin produces an explicit reconciliation gate.
- The separate staged ownership-worker candidate and ongoing deployment remain unpromoted.
  Revalidate their wiring against V2 before activation. Shared/SMS code and holds are untouched.
- Earlier full-cohort age reports are historical V1 snapshots. The full final release preview
  must be refreshed under V2 before release approval; this slice rechecks exactly the 471 cases.

## Read-only reassessment

Current native Close lead/meeting reads plus forced-read-only Lakebase owner/stint/roster/pin
reads covered exactly **471 previously unresolved leads**, with **955 meeting records**.
No event-history or immutable-ledger query or mutation was performed. Capture completed
October 22 at **21:14:47 UTC (2:14 p.m. Pacific)**.

| Result | Leads |
| --- | ---: |
| First scheduled meeting resolved | 466 |
| Resolved meeting age at least 30 days | 448 |
| Resolved meeting age under 30 days | 18 |
| No current-closer meeting; approved ownership fallback applies | 5 |
| Still ambiguous under V2 | 0 |
| Exact additional date corrections proposed | 466 |
| Production date/release writes in this slice | 0 |

The five no-meeting leads are Xochitl Ramirez, Mike Bruner, Sunny Yeo, Christopher Anderson,
and John Witherspoon. Their dates are not cleared. Existing genuine assignment records and
all current owner/date values remained stable across the capture. No existing pins were
present for the 471-lead scope.

Private review: `release/evidence/first-meeting-clock-v2-20261022/preview.html`,
`summary.json`, `revised-clocks.json`, `date-corrections-proposed.json`, native captures and
SHA-256 manifest. All 466 exact selected dates were independently checked against the
minimum scheduled meeting date in the current closer/stint, including canceled records.
The new correction packet has approval disabled; the earlier 1,680 completed corrections
remain separate. Refresh sources/current values before an approved date-only execution.

This is a milestones 0–2 rule amendment, not advancement to another milestone. Remaining
QA/calendar/shared-writer/activation gates and later PRD items remain tracked.

Validation: all **337 release tests** pass, including the 21 new V2 clock cases and
the retained historical V1 suite. TypeScript/package and preview checks, build, and
independent comparison of all 466 selected dates pass. PostgreSQL tests used only
the isolated local fixture; provider writes were simulated.
