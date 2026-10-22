# Full V2 release-list refresh and protection recheck — October 22

Completed the user's requested numbered steps **1** (refresh the full release list under
the amended first-meeting rule) and **2** (recheck upcoming meetings, tasks and manual
exclusions). **Read-only: no date corrections, ownership/tag changes, holds, or releases**.
The pending 466-date correction packet was not applied or expanded by this request.

Snapshot: **October 22, 2026, 3:01:39 p.m. Pacific** (22:01:39 UTC). The census contains
all **5,177 leads owned by eight active Lane 1 closers**, independent of recorded date,
lead status or deals. Native current-source reads covered **6,168 meeting objects** and
**789 incomplete tasks due today or later across the organization**, with complete
pagination. Forced-read-only, repeatable-read Lakebase snapshots supplied current genuine
ownership stints and existing pins before and after capture. No immutable ledger or
provider event-history audit was queried, mutated, or backfilled.

## Results

| Result | Leads |
| --- | ---: |
| Screened release candidates | **3,044** |
| Excluded under the explicit initial-wave rules | **1,277** |
| Unresolved age/current-stint evidence | **856** |
| Full current closer population | **5,177** |

The 856 unresolved leads have **both a missing displayed Owned Since value and no current
verified Lakebase ownership row**. Their age/current stint cannot be established. These
are not meeting-type/cancellation ambiguities; no date or ownership interval was invented.
Another five leads without ownership proof already have known task/meeting exclusions;
861 missing proof rows exist across the full population. No native owner mismatches were
found among the 856 unresolved leads, and their absence is not reported as a field change.

Candidates use **1,734 first scheduled meeting clocks** and **1,310 approved no-first-booking
continuous-ownership fallbacks**. The current business clock selects the earliest scheduled
meeting with the current closer in the current ownership stint, regardless of title/type,
including canceled/declined bookings. It does not use booking-creation or global first-held
meeting dates. A future/current meeting on the lead blocks release independently of which
closer participates. Canceled meetings count toward the clock but do not count as upcoming
meeting protections.

### Candidate age buckets

| Age at the snapshot | Leads |
| --- | ---: |
| 30–59 days | 1,056 |
| 60–89 days | 483 |
| 90–179 days | 1,478 |
| 180+ days | 27 |
| Total | **3,044** |

### Current exclusions

These counts overlap; the distinct excluded total is 1,277.

| Reason | Leads |
| --- | ---: |
| Effective first-meeting/fallback age under 30 days | 1,194 |
| Upcoming or in-progress non-canceled meeting | 81 |
| Incomplete future task | 197 |
| Approved manual exclusion | 1 |

**Tom Schoener under Scott Seymour remains `Approved_Release_Exclusion = Yes`**, the only
manual Yes flag in the current closer cohort. This pass did not write any exclusion flag.
Tasks assigned to any rep count; date-only today is protected in America/Chicago. Completed,
overdue and undated tasks are outside the future-task rule. No status, deal, acquisition
source, old override, or SMS/HOT active-closer exclusion was added to this one-time screen.

### Candidates by current closer

| Closer | Leads |
| --- | ---: |
| Christian Hartwell | 239 |
| Eric Piccione | 222 |
| Joe Vaughan | 745 |
| Luke Herman | 319 |
| Oscar Pugh | 534 |
| Robin Perkins | 278 |
| Scott Seymour | 180 |
| Shreya Bechra | 527 |

## Date fields and execution limits

The screen computes the approved effective clock from current meeting/ownership evidence,
even when the displayed date has not yet been corrected. **474 candidates** currently have
an Owned Since value different from their verified V2 first meeting. Across the full cohort,
**742** such first-meeting date differences exist. This broader inventory is read-only; the
previous 466-record packet remains separate and unapplied. All newly derived correction
records carry `approved: false`. No assignment fallback date is silently written or cleared.

Existing durable pins were read and preserved. **Zero stored pin conflicts** were found in
this population under the amended earliest-meeting selection. No shared holds were read as
permission to assign, cleared, or changed. Screened candidates are not executable admissions.

Before any ownership release, prepare/approve the exact handoff packet and certify durable
original-closer capture, persistent tag, QA hold and competing-assigner protection. Osheana
Mitchell remains the designated active QA identity. Calendar/staffing/source/exception and
integration gates remain as tracked; no qualification or booking/cash/reporting definitions
were added. HOT hourly maintenance, SMS workflows and worker activation were untouched.
This does not advance milestones beyond the existing milestones 0–2 work.

## Evidence and repeatability

Private capture/report root: `release/evidence/initial-wave-v2-full-refresh-20261022/`:

- `preview.html`, `screening.csv/json`, `candidates.json`, `summary.json`.
- Native lead/meeting/task snapshots, start/end read-only Lakebase proofs and roster.
- `date-corrections-proposed.json`: full-cohort field differences; unapproved.
- Capture/preview SHA-256 manifests and `completed-validation.json`.
- `independent-validation.json`: every one of 5,177 screening decisions and clock anchors
  independently checked against native meeting/task records and Lakebase genuine stints.
- `policy-tests.json`: **36 existing V2 clock/initial-wave policy tests passed**; preview
  TypeScript checks and Python compilation passed. No production policy was changed.

An initial analysis draft mislabeled missing proof as changed fields. It is preserved under
`analysis-draft1/`; the final report accurately labels missing ownership evidence. Counts
were unchanged by the label correction. Source captures were not overwritten or re-fetched.

Run a fresh capture in a new directory, then analyze and independently verify it:

```sh
/Users/dellis2/Desktop/Repos/Stephen\ Close/.local-automation-venv/bin/python release/audit/collect_initial_wave_v2.py --output release/evidence/initial-wave-v2-NEW
```

From `release/`:

```sh
node --import tsx audit/analyze_initial_wave_v2.ts evidence/initial-wave-v2-NEW
/Users/dellis2/Desktop/Repos/Stephen\ Close/.local-automation-venv/bin/python audit/verify_initial_wave_v2.py evidence/initial-wave-v2-NEW
```

The APIs do not provide one atomic cross-object snapshot. All counts are tied to the
stated cutoff; refresh exact sources before an approved write rather than replaying this
report as authorization. These scripts have no apply/activation mode.
