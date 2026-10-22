# Historical classification of the 856 unresolved closer leads

Status: **all 856 classified; read-only; no date, owner, status, tag, hold, queue, proof-table,
or immutable-ledger mutations/backfills**. Release activation remains off.

The user requested SteelTrap's event history to classify the 856 leads whose Owned Since
and current assignment proof were missing, suggesting the original assignments may predate
recorded history in April. This is a targeted investigation of those exact 856 IDs, not a
repeated population audit. Current Close values and the earlier October 20 unresolved audit
were reused/checked; all current owners match the prior 856-lead scope.

## Findings

SteelTrap's retained Close lead history begins **April 17, 2026, at 12:41:40 p.m. Pacific**
(19:41:40.430 UTC). The retained legacy history was subsequently imported into the immutable
ledger in June; the April source-history date and June storage/ingestion date are distinct.

| Classification | Leads |
| --- | ---: |
| Already owned by current closer at first retained event; exact assignment unrecorded | **856** |
| Exact dated assignment recovered | 0 |
| Conflicting owner observations / recorded owner changes | 0 |
| No retained lead history | 0 |

All 856 leads were created **before** the April 17 history cutoff. Across **6,898 retained
lead events**, every owner observation contains the same owner as current Close. There are
no lead-created/initial-assignment events and no owner-field-change signals for these leads.
The earliest and latest event/owner boundaries were retained with native event IDs, Silver IDs,
source times and valid ledger-row hashes. All rows in the full per-lead coverage check have
zero invalid stored row hashes, and no owner observations were missing.

This supports **pre-existing ownership at the first retained observation**, rather than a
missing current owner or a discovered recent assignment. It does **not pinpoint the exact
original assignment date**, nor prove it happened before the global April cutoff solely
because its event is absent. Some leads' first retained events occur in May or June.

### By current closer

| Closer | Leads |
| --- | ---: |
| Eric Piccione | 164 |
| Christian Hartwell | 177 |
| Robin Perkins | 311 |
| Scott Seymour | 204 |
| Total | **856** |

### First known owner-observation period (Pacific)

| First retained matching owner observation | Leads |
| --- | ---: |
| April 2026 | 230 |
| May 2026 | 152 |
| June 2026 | 474 |
| Total | **856** |

First matching owner observations range from **April 17, 12:42 p.m. Pacific** through
**June 12, 6:41 p.m. Pacific**. Those observations are approximately **131.9–188.1 days old**
at the current-owner verification cutoff. They are evidence of historical ownership,
not invented exact assignment timestamps. Every retained owner observation since each first
record matches the current closer; source-event completeness before/between retained records
is not asserted merely from the absence of a transition.

## Why the operational date remains blank

The current assignment projection and earlier backfill require a genuine assignment/change
event with a source-backed timestamp. A full lead payload that already contains an owner
proves an owner observation, but does not supply that owner's original assignment instant.
The earlier audit therefore kept these values blank. No projection row or audit event was
manufactured to make the evidence look like an assignment.

The original April hypothesis is consistent with the older leads and pre-existing owner
state. The precise supported classification is **already owned when first observed**;
all 856 have matching owner evidence far beyond the 30-day window. This historical
classification is separate from their current missing operational proof row.

## Release implications

This investigation does **not** silently add the 856 to the executable release list or write
the first-observed date into Owned Since. Before any eventual release, the approved first
scheduled meeting rule (including cancellations), the no-first-booking ownership fallback,
current meeting/task/manual-exclusion protections, durable original-closer capture, QA hold,
competing-assignment protection and exact release approval still apply.

The pending 466-date proposal and the prior 1,680 completed date corrections remain unchanged.
HOT/hourly maintenance, SMS-rest holds, worker configuration and later milestones were untouched.

## Source and validation

- Existing `steeltrap` Databricks profile and warehouse; current Close/Lakebase credentials.
- Immutable source: `steeltrap_staging.silver_core.crm_event_ledger_by_company`, pinned
  **Delta version 11739**, with company, CRM domain, Close provider, lead-object type and
  exact canonical lead-ID scope applied.
- SELECT-only target queries returned per-lead coverage (856), all observed owner sets (856),
  and 1,712 first/last owner/event boundary records. One aggregate stream-boundary query
  verified April source-history coverage. No whole provider lead payloads were exported.
- All 856 current Close owners were re-read and matched; current read-only Lakebase found
  zero assignment proof rows, confirming the original missing-proof condition.
- Query requests/responses, statement IDs, pinned version, SQL hashes and complete row/chunk
  counts are retained. Every lead has history, exactly one retained observed owner, the
  matching current owner, and no recorded assignment/change signal. Python compilation passed.

Private evidence: `release/evidence/unresolved-856-history-20261022/`:

- `report.html`, `summary.json`, `classification.json/csv` — individual classifications,
  first known owner observations, age evidence, native event IDs and per-lead counts.
- `timeline-rows.json`, `coverage-rows.json`, `owner-states-rows.json`, `history-bounds-rows.json`.
- Native current-owner readbacks, prior evidence/scope hashes, metadata pin and SQL identity.
- SQL requests/responses and `manifest.json`; the closing manifest includes identity proof.

`read_856_history.py` exposes only the exact read-only query set for this fixed packet;
`classify_856_history.py` validates all per-lead coverage, native owners, observed-owner sets,
row hashes and clock ranges before emitting a classification. Neither has an apply mode.
