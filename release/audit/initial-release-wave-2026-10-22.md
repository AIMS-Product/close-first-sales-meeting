# Initial release wave — dry run and Lakebase age confirmation

**Execution update:** the user subsequently approved the exact 196 additional date
corrections. All 196 are applied and independently verified, with no release writes.
See [the completed additional correction record](../first-call/additional-date-corrections-execution-2026-10-22.md).
The screening and age counts below remain the original fixed snapshot.

Status: **dry run complete; no release writes or activation approved**. Milestone 2
remains active; later milestones have not advanced.

## Completed date pass

The exact approved batch of **1,484 Current Owner Since corrections** completed.
Final independent native readback matched all 1,484 dates and current owners, with
zero unresolved journal outcomes. Four original exclusions stayed excluded.
See [the completed execution record](../first-call/historical-date-execution-2026-10-22.md).
Recurring first-call/reschedule worker deployment remains incomplete.

## Initial-wave instructions and native screening

The user's October 22 one-time policy uses current recorded Owned Since at **30 elapsed
days or more**, excluding a lead for **any upcoming meeting or incomplete future task**,
or `Approved_Release_Exclusion = Yes`. Date-only tasks due today are protected using
America/Chicago; canceled meetings do not block. An in-progress meeting is protected.
Tasks assigned to any user count. No won/other-active-deal, lead status, legacy override,
source, or SMS/HOT active-closer exclusions are added to this one-time business screen.
The recurring release planner and its protections are unchanged.

Only Tom Schoener (`tom.schoener@gmail.com`) under **Scott Seymour** was marked **Yes**
in the user-created exclusion field. Exactly one authorized PUT was made, with independent
readback confirming the flag and unchanged owner. No other exclusion flags were changed.

Native snapshot: **October 22, 2026, 20:27:41 UTC**; eight active Lane 1 closers.

| Screen | Leads |
| --- | ---: |
| Current closer-owned population | 5,175 |
| Raw candidates using recorded Owned Since | 3,065 |
| Excluded by the explicit initial-wave rules | 1,251 |
| Unresolved date, with no other known exclusion | 859 |

Exclusion counts overlap: 1,164 under 30 days, 189 with a future task, nine with an
upcoming/in-progress meeting, and one manual exclusion (Tom). Missing dates are evidence
gaps; no clock was invented for them. Some missing-date leads already have a task exclusion.

## Lakebase confirmation of every raw candidate

A single forced-read-only, repeatable-read Lakebase snapshot at **20:32:29 UTC** covered
all **3,065 exact candidate IDs**. All have matching current ownership records and serving
rows. The read reused existing credentials from the SteelTrap setup and queried only current
mutable ownership/date journals and candidate-scoped serving/semantic meeting projections.
No immutable ledger records were queried, mutated, or backfilled.

The genuine assignment timestamp is distinct from the first scheduled closer meeting.
Lakebase's global `first_held_meeting_at` is not substituted for the current-stint clock.
Retained complete calendar/clock evidence was reused, with the current Lakebase owner/event
and current native meeting records checked against it. No full event-history audit was repeated.

| Confirmation | Leads |
| --- | ---: |
| Supported at 30+ days | **2,590** |
| Unknown first-call evidence | 436 |
| Canceled first call awaiting replacement | 35 |
| Verified first meeting under 30 days | 4 |
| Total raw candidates checked | **3,065** |

The supported group contains **1,067 verified first-meeting date journal matches**, **192
additional verified first-meeting clocks**, and **1,331 continuous-ownership fallbacks with
no first booking**. The fallback follows the user's earlier explicit initial-cleanup instruction;
those complete calendar inventories remained unchanged in the current native capture.
All 1,263 verified first-meeting identities/dates (including the four under 30) matched the
current non-canceled native meeting record and the same Lakebase ownership stint.

### Supported clock age buckets

| Age at the fixed snapshot | Leads |
| --- | ---: |
| 30–59 days | 922 |
| 60–89 days | 401 |
| 90–179 days | 1,249 |
| 180+ days | 18 |
| Total | **2,590** |

For comparison, the raw recorded-field buckets were 1,062 / 478 / 1,490 / 35.
Those raw buckets are not certified first-meeting buckets.

The four under-30 first-meeting leads at this snapshot are **Chris Norgarb** (Eric),
**Jerry Miles** (Joe), **Isaac Dodds** (Robin), and **Poncie Yim** (Joe). The cut is fixed
at the snapshot time; thresholds must be recalculated before a later approved run.

**196 additional date corrections** are proposed: 192 remain over 30 by the verified
first-meeting date; four are under 30. These are outside the completed 1,484-record batch.
They have exact before/after values in the private packet and have not been applied.
The 471 unresolved clocks are not silently converted to ownership-age fallback.

## Exact proposed V1 handoff and remaining gates

The dry-run packet shows five bounded supported examples plus every candidate's exact
proposed lead fields: assign **Osheana Mitchell** and append the existing persistent release
marker and QA hold marker to **Lead Batch**, preserving its prior contents. Capture the
original closer and date in the durable release episode before ownership changes, preserve
the original closer as excluded from eventual booking, and acquire the shared durable QA
hold before any lead update. The markers use the existing `[STL1 lane1_release ...]` and
`[STH1 qa ...]` grammar. Preview IDs are proposals, not admitted episodes.

This simplified V1 projection proposes no opportunity, lead-status, or Owned Since changes.
It is not fed to the existing recurring admission writer; no apply flag exists.
The age-confirmation overlay narrows the raw field-only list; the original packet is preserved.

Before any release write:

- Resolve/review the 196 additional date corrections and the 475 non-confirmed raw candidates.
- Refresh current native owner/date/exclusion/meeting/task values; the APIs do not provide an
  atomic cross-object snapshot. Recheck exact approval scope and ages at execution time.
- Certify the initial-wave adapter, durable original-closer capture/QA hold and competing
  assignment protection. Preserve all SMS-rest and other shared holds; no hold clearing.
- Osheana's active identity is verified. Absence coverage/combined staffing remain unresolved.
- QA has five business days in America/Chicago; holiday calendar, entry-day counting and
  daily cutoff remain unapproved. No artificial production deadline is supplied.
- 634 raw candidates have unresolved call-representation source. This does not alter the
  initial-wave business screen. Reuse the shared acquisition/Entry Source fields: all webinar
  origins represent Anthony; other known origins represent Mike. Blank origin is not guessed.
- The new manual Yes flag is honored. Joe's proposed exception reason/end-date, 14-day maximum
  and one-extension policy remain unapproved and are not added to this initial-wave screen.
- Obtain approval of a concrete refreshed release packet. No release writes or activation yet.

HOT/hourly maintenance, shared SMS code/holds and the ongoing owner worker were not changed.
Qualified-ready criteria remain unbuilt pending Joe/Anthony's written definitions. Tier routing,
webinar education registration/follow-up, distinct post-release booking cooldown treatment,
booking credit ($25 qualified booked-and-shown plus 5% actual cash), Avoma and weekly feedback
remain tracked; no qualification, cash attribution or reporting definitions are invented.

## Scripts and private evidence

Run a new native dry run from the CRM worktree, choosing a fresh private output directory:

```sh
/Users/dellis2/Desktop/Repos/Stephen\ Close/.local-automation-venv/bin/python release/audit/run_initial_wave_dry_run.py --output release/evidence/initial-wave-NEW
```

The wrapper captures current sources, renders HTML/CSV/JSON and independently validates every
candidate payload. It has no apply mode. Existing evidence cannot be overwritten. It does not
mark exclusions; Tom's separately authorized one-field update is recorded independently.

Lakebase confirmation is a separate read-only step over exactly that packet's candidate IDs:

```sh
/Users/dellis2/Desktop/Repos/Stephen\ Close/.local-automation-venv/bin/python release/audit/collect_initial_wave_lakebase.py --capture release/evidence/initial-wave-NEW --output release/evidence/initial-wave-NEW-lakebase
/Users/dellis2/Desktop/Repos/Stephen\ Close/.local-automation-venv/bin/python release/audit/confirm_initial_wave_ages.py --capture release/evidence/initial-wave-NEW --lakebase release/evidence/initial-wave-NEW-lakebase --prior release/evidence/initial-cleanup-preview-20261021/screening.json
```

Private packet root: `release/evidence/initial-release-wave-20261022/`:

- `final-capture/preview.html`, `screening.csv/json`, `bounded-preview.json`, capture/preview
  hash manifests and independent payload validation. The earlier `capture/` is retained history.
- `lakebase-confirmation/age-preview.html`, `age-confirmation.csv/json`, `age-summary.json`,
  `confirmed-preview.json`, `date-corrections-proposed.json`, `lakebase-current.json`, `age-manifest.json`.
- `tom-exclusion-intent.json`, before/after evidence and `tom-exclusion-result.json`.
- `validation.json` and `completed-manifest.json` link the final proofs.

Validation: **316 release tests pass**, including actual isolated PostgreSQL journal/hold tests;
**16 Python wave tests pass**. TypeScript/preview type checks, build and Python compilation pass.
The independent offline checker validated all **3,065 raw candidate payloads**. Production
release writes: **zero**. The only new CRM write in wave preparation was Tom's authorized flag.
