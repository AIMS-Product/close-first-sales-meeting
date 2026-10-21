# Milestone 1 — observe-only release planner complete

Completed October 21, 2026, against milestone 1 and the eligibility/calendar
verification matrix in the October 20 source plan. This closes the observe-only
acceptance scope. It does not approve a release or certify production admission.
Milestone 2 remains inactive until the user advances it.

## Implementation and acceptance evidence

The recovered evaluator, Close reader and business-day calculator remain the core
implementation; recovery provenance is in `../recovery.json`. This milestone adds:

- An explicit `pilotCandidate` result. It requires an eligible decision and a
  known trigger at/after the configured cutoff. Missing cutoff, pre-cutoff backlog,
  unknown evidence and known protections cannot become pilot candidates. This
  result is diagnostic; it is not an apply authorization or an approved allowlist.
- Holds for duplicate/missing object identities and invalid/reversed meeting end
  times. Future/in-progress meetings remain protected, including beyond page one.
  Won records and other active deals remain protected across owners/pipelines.
- Millisecond-accurate configured Central business-day cutoff handling. No live
  holiday, entry-day or cutoff convention is supplied by these fixture calendars.
- A separate offline bounded preview importing only the observe-only components.
  It consumes at most five complete current snapshots, verifies tenant, read-only
  transaction and scope evidence, compares direct source predicates at each saved
  observation time, and reports every unknown. It imports no admission or writer
  component and rejects `--apply`.

| Acceptance area | Evidence |
| --- | --- |
| Continuous ownership | Before/exactly/after 30 days; equivalent offsets and DST elapsed hours; same-owner verification; new away-and-back interval; missing, future, malformed, mismatched and unverified clocks. |
| Manual Lost | Verified event in the current owner's interval; wrong owner/future/prior-interval/unverified events held; meeting, won, exception and cutoff protections still apply. Live manual evidence remains unknown without a trusted event adapter. |
| Full related-object reads | Every meeting/opportunity page; future meeting and other-owner active/won records on later pages; scope, duplicates, missing completeness, page bounds and permission failures held. Native legacy won status is protected despite its active type. |
| Exceptions and unknowns | Active/expired/invalid explicit expiry; unapproved policy, override and unknown calendar status held. No proposed 14-day or extension policy is assumed. |
| Five Central business days | Both entry-day conventions, exact cutoff/next second/next millisecond, weekends, consecutive holidays, year boundary, Central/UTC date boundary and both DST transitions. |
| New-release-only pilot | Exact cutoff, one millisecond before cutoff, missing cutoff, early manual event and unknown protections; zero candidates in the live preview. |
| Bounded live comparison | Five current owner intervals, 30 same-boundary source comparisons; 27 Close GETs, no history requests, no production data writes. |

## Bounded live result

Observed **2026-10-21 16:43:32–16:43:34 UTC** using the existing credentials and a
separate TLS-verified, repeatable-read, read-only Lakebase transaction. Five owner
intervals closest to 30 days were selected from the current active Lane 1 roster.
Active closers were evaluated under the release rules; the SMS closer exclusion
was not applied. This is a diagnostic sample, not a full-population certification.

| Result | Leads |
| --- | ---: |
| Blocked: ownership below 30 days | 3 |
| Headline unknown | 2 |
| Leads with at least one unknown reason, including blocked leads | 5 |
| Exception policy/evidence unconfirmed | 5 |
| Unknown native calendar status | 2 |
| Already-due triggers retained outside admission | 2 |
| Pilot candidates / executable admissions | 0 / 0 |

The direct comparison checks age, future/in-progress meetings, won records, other
active deals, unknown holds and no backlog admission for each lead: **30/30 passed**.
The sample does not contain every protection combination; the fixture matrix
provides those cases. No full-history audit was repeated.

**Exact proposed production changes: none (`[]`).** No owner, status, source, tag,
hold, deadline, schedule, schema, ledger or deployment was changed. The two due
records are not an approved cohort. No cutoff or allowlist was invented.

Private review files (ignored by Git because they contain CRM identities):

- `../evidence/milestone1-live-20261021/raw.json`
- `../evidence/milestone1-review-20261021-final/report.md`
- `../evidence/milestone1-review-20261021-final/preview.json`
- `../evidence/milestone1-review-20261021-final/manifest.json`
- `../evidence/milestone1-final-tests.json`

`validation.json` records counts, hashes and the exact verification scope. The
focused test run includes policy/reader/preview acceptance and affected QA planner/
transport regressions. The PostgreSQL journal and shared SQLite bridge suites were
not rerun: no changes were made to those inactive milestone 2 components, and their
earlier local test evidence is separate from this closure.

## Gates that remain for production admission

These are recorded gates, not implicit defaults:

- **Assignee:** Anthony must confirm the QA rep and absence coverage.
- **Calendar:** approve Chicago holidays, entry-day counting, cutoff and evidence
  freshness. Unfamiliar native statuses stay held until semantics are confirmed.
- **Exceptions:** Joe must provide written policy and the evidence source. Proposed
  reason/end date, maximum 14 days and one extension remain unapproved.
- **Manual Lost:** trusted human event/actor/time tied to the current interval; a
  current Lost status alone cannot establish an early release.
- **Source:** milestone 0 records the user's all-webinar-origin → Anthony decision,
  including external/WWWS. Milestone 2 must preserve acquisition channel and freeze
  existing Entry Source; explicit other origins use Mike, missing/conflicting
  origin stays held. No new source field or source overwrite is approved.
- **Integration:** replace the preliminary SQLite QA bridge with the agreed common
  PostgreSQL fence, pin the shared module, review migrations/grants, and prove all
  competing writers honor the hold or are explicitly quiesced. Preserve SMS-rest
  holds, the original closer, persistent release marker, owner-clock tracking and
  hourly HOT maintenance.
- **Pilot:** approve a fresh explicit new-release cutoff, cohort, action limit and
  concrete changes. Controlled admission/readback/replay/recovery is milestone 2.

Downstream tier/registration/timer, credit, Avoma/reporting and written readiness
criteria remain assigned to later milestones. No later milestone was advanced.

## Reproduce without production writes

```sh
npm run preview:eligibility -- --input evidence/milestone1-live-20261021/raw.json --output evidence/new-milestone1-review
npx vitest run tests/releasePreview.test.ts tests/milestone1.test.ts tests/boundedReleasePreview.test.ts tests/qaSnapshotReader.test.ts tests/qaAdmission.test.ts tests/qaClosePort.test.ts
npm run check
npm run build
python3 -m py_compile read_qa_sample.py
```

The saved-evidence preview needs no network or credentials. Refreshing a diagnostic
sample uses `read_qa_sample.py --output <new-directory> --limit 5` with the existing
credential loader. It has no apply option and never reads the immutable ledger.
