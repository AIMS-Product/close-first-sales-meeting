# Lane 1 → QA → Lane 2 candidate implementation

**Milestones 0 and 1 complete; stopped before Milestone 2.** Per the user's October 21
instruction, execution is strictly sequential: complete and record a milestone's
acceptance before advancing to the next. Built code and passing local tests do not
establish milestone completion.

| Milestone | Execution status | What closes it |
| --- | --- | --- |
| 0. Contracts and deployment inventory | Complete | Live runtime/source/cron/storage metadata and the shared PostgreSQL/source/marker contracts are recorded in [milestone0/README.md](milestone0/README.md); unresolved later acceptance gates have owners. |
| 1. Observe-only eligibility | Complete | Expanded clock/protection/calendar fixtures and five-lead read-only comparison; explicit unknown counts, zero pilot candidates and no backlog admission. See [milestone1/README.md](milestone1/README.md). |
| 2. QA admission | Inactive; awaiting user advancement and its own acceptance; local implementation retained | Resolve admission prerequisites, obtain approval for an executable preview, then prove a controlled admission, independent readback and duplicate/recovery protection. |
| 3–7 | Deferred | Do not advance until every preceding milestone has met its acceptance gates. Qualified-ready work additionally requires Joe/Anthony's written criteria. |

The earlier milestone 3 disposition/timer planners are retained as inactive preliminary
work; further milestone 3 work is deferred. Production admission, deployment, schedules,
routing writes and activation remain OFF. See `milestone-status.json` for the execution
record. A real controlled admission and independent production readback/replay remain
unproved; local tests do not certify those operations.

This package lives on `codex/lane1-qa-admission`. It changes no shared assigner,
reconciler, dial-view generator, hourly HOT maintenance, ownership worker or immutable
audit table. The SMS session owns shared exclusions. Its candidate shared module is
referenced by path and hash in `shared-contract.json`; it is not copied or edited here.

## Reused source

The original temporary `/private/tmp/lane1-release-build` directory no longer existed.
`recovery.json` records the exact prior-session source patches recovered into this
package: eligibility policy, complete paginated Close reader, business calendar,
original preview runner and 37 original tests. Existing owner-since `fieldValue` and
`utcTimestamp` helpers were reused. The restored policy retains native
deal status identity; the reader also explicitly protects the already documented
legacy won status that Close types as active. The new preview path reads at most
five current owner intervals; it does not run the older inventory-wide preview.
Milestone 1 adds the explicit pilot-candidate result, additional evidence holds,
calendar boundary checks and the independent bounded observe-only report.

Source requirements remain the October 20 implementation plan and October 19 PRD in
`/Users/dellis2/Desktop/Repos/SteelTrapAuditLog/docs/`. Its AGENTS.md and
DOCUMENTATION_MAP.md were read. The immutable audit ledger is never written or backfilled.

## Admission order

1. Require a fresh, approved, unexpired proposal; explicit new-release cutoff,
   allowlist and maximum admission count; complete owner/deal/calendar protection
   evidence; a named QA rep; and resolved policy/integration gates.
2. Take the shared owner's `Store.serialized()` outer lock, then PostgreSQL pilot
   budget and lead locks. Recheck current eligibility under those locks.
3. Persist the original closer, actual owner interval/event, source snapshot,
   explicit target deal, represented person, deadline and exact intended changes in
   the CRM admission journal **before changing any owner**. One ownership event has
   one release identity, independent of manual/timer triggers or policy revisions.
4. Acquire only `qa` with token `releaseId` in the shared store. The bridge exposes
   no hold deletion/release operation. A different workflow/token blocks admission.
5. Append permanent `[STL1 lane1_release <releaseId>]` and temporary
   `[STH1 qa <releaseId>]` markers to the existing Lead Batch text. Preserve its
   entire existing text and every other workflow marker. This is the proposed
   persistent release-tag representation, pending mapping/contract approval.
6. Mark the explicitly selected, non-won target opportunity Lost and assign its
   `user_id` to QA; then mark the lead Lost and set Lead Owner to QA. No derived
   lane/team/source fields or Current Owner Since values are hand-written.
7. Before each action, reread complete current deal/meeting evidence, ownership,
   source, holds and expected intermediate states. Verify schema types and Lost
   status definitions before the first mutation. Independently read back each
   action and final protections before marking the journal `qa`.

Close has no cross-object transaction. A new meeting, changed owner/source, won deal,
timeout or readback mismatch stops further actions, records recovery and retains the
QA hold and any markers already applied. A PUT is issued once; uncertain writes are
not retried. Original closer/source and action intents survive a crash. An interrupted
episode cannot be automatically resumed or rolled back over newer CRM activity.
Completed duplicate admissions perform no provider writes. Maximum pilot admissions
include pending/recovery episodes, so failures cannot bypass the budget.

The actual production composition seam is `admitQaCoordinated`. It requires an
approved digest/reference and activation argument; there is no production CLI or
schedule. `QaSnapshotReader` supplies bounded fresh reads, using the existing
owner-evidence store through an injected exact-lead proof reader and an explicit
exception-evidence adapter. Its default exception result is unknown. Bind those
adapters to the selected deployed runtime before activation. Do not use the
reporting connection as a journal writer without verifying its separate permissions.

## Shared hold and QA queue

**Milestone 0 production decision:** all actual hosts will share PostgreSQL
`crm_workflow_control` and the tenant-level session fence recorded in
`milestone0/contract.json`. The existing SQLite bridge described below is local test
evidence only; replacing it with that production fence belongs to milestone 2.

`shared_hold_bridge.py` imports the SMS owner's exact hash-pinned module. Its child
process holds the shared SQLite/file lock across the whole admission, including
PostgreSQL intent commits and Close readbacks. The tested local prototype uses one persistent host/volume. Production requires the
agreed PostgreSQL adapter and common tenant fence across local and Railway writers.
The QA journal locks alone do not coordinate with SMS. Existing tests exercise the
local shared module and independent processes; they do not certify that new production
integration.

`qaQueueQuery(qaRepId)` builds QA's dedicated Close filter from designated owner plus
`STH1 qa`. Ordinary dial queues exclude all STH1 holds. The queue has not been created
or published. Durable holds also protect an admission whose Close projection fails;
outbound dispatchers must consult the common gate immediately before dispatch.
Shared opportunity owner/status writers and the deployed hourly HOT worker need
explicit coordination evidence. Their production code and schedules are preserved.

## Available routing and timers

Human-recorded researching → tier request; no longer interested in vending → Lost
request; education → actual registration request. Day-five complete no-connection
evidence → tier request. Connected-without-disposition or incomplete call evidence →
operator review. Only verified QA admissions with fresh clear protections can route.
Five business days use an explicitly approved America/Chicago holiday/entry-day/cutoff
calendar. The actual entry time and deadline are journaled, and retries never restart it.

Education requires a confirmed provider registration receipt, actual occurrence,
webinar date and acknowledged follow-up rep assignment. A registration invitation or
tag is insufficient. The 30-day timer is anchored to the webinar occurrence. Complete
booking and fresh meeting/deal protections are required before tier fallback. Pending
registration/intake retains the hold. An acknowledged existing-tier receipt must
confirm assignment and retained release tag before a later adapter may release only
the matching QA hold. These are planners/receipt contracts; tier and registration
mutations are not activated or represented as complete.

Qualified-and-ready decision logic has no implementation. Written Joe/Anthony criteria
remain required. Original closer identity and its booking exclusion are retained in
every admission plan; any later booking integration must enforce that exclusion.

## Bounded read-only preview and gates

**Milestone 1 closure:** the fresh five-lead read at 16:43 UTC used 27 Close GETs
and no history/data writes. Three leads are blocked below 30 days and two have a
headline unknown decision; all five retain exception-policy unknowns and two also
retain unknown calendar-status holds. All 30 direct source comparisons passed.
Exact proposed changes are `[]`; pilot candidates and executable admissions are
zero. See `evidence/milestone1-review-20261021-final/report.md` and the closure
record in `milestone1/README.md`. This current observe-only preview is independent
of the older gated QA-admission preview described below.

The October 21 sample read five owner intervals closest to 30 days, through an existing
read-only, repeatable-read Lakebase transaction and 27 Close GETs. No history requests,
CRM mutations or production database data writes occurred. Decisions: two unknown,
three blocked. Two triggers preceded observation and remain untouched backlog; three
were not yet due. Every sampled shared acquisition-source value was blank.

Private local review artifacts are under `evidence/review-20261021/` (HTML, JSON and
manifest), with source identity and exact native IDs in
`evidence/live-20261021-r2/raw.json`. They are ignored by Git because they contain CRM
identities. The preview contains exact gated before/after values where mappings are
known; QA owner IDs and deadlines remain unresolved. It is not an executable pilot
packet and cannot authorize release. No launch cutoff or pilot allowlist was invented.

| Gate | Required evidence |
| --- | --- |
| QA assignee/absence coverage | Named QA user and staffing approval; booking exclusion of original closer retained. |
| Calendar | Holiday list, entry-day counting, cutoff and proposal freshness limit; five business days in America/Chicago. Native `declined-by-org` meeting evidence remains conservative/unknown until calendar semantics are agreed. |
| Exceptions | Joe's written policy/evidence adapter; 14-day maximum and single extension remain unapproved proposals. |
| Shared acquisition source | User confirmed all webinar-origin leads, including WWWS/external, use Anthony. Preserve acquisition channel and read/freeze existing Entry Source for origin as recorded in milestone0/field-manifest.json. The QA prototype must adopt that contract in milestone 2; missing/conflicting origin stays held. |
| Hold deployment | Selected persistent store/host, reviewed permanent-marker retention and exact shared module revision. No SMS-rest hold may be cleared. |
| Writer coordination | Deployed assigners, opportunity/lead reconcilers, HOT worker, dial lists and outbound dispatchers acknowledge the common lock/hold contract. Candidate shared source alone is insufficient. |
| Durable admission runtime | Review/apply the separately scoped candidate journal schema; verify write permissions, restarts, exact-lead proof reads, ownership-worker freshness and recovery operations. No schema has been applied to production. |
| Pilot | Approve new-release cutoff, explicit lead allowlist, exact fresh changes and maximum admissions. Older manual Lost events and overdue clocks remain backlog. |
| Manual Lost | Trusted manual-event identity, actor, timestamp and owner interval; current Lost status alone is insufficient. |
| Downstream | Actual existing-tier intake acknowledgement, next-event registration/occurrence resolver and webinar follow-up owner. |

## Remaining PRD milestones

Distinct verified post-release bookings need a scoped cooldown override in every
identified consumer. Tag presence or a pending release cannot grant credit. Preserve
canonical meeting identity and actual booking rep; replays/edits do not multiply credit.
The $25 qualified booked-and-shown component requires agreed qualification/show evidence.
The 5% component requires actual collected-cash receipts and approved booking attribution,
including multiple bookings, installments and refunds. Opportunity value is not cash.

Avoma QA call mapping, controlled reason taxonomy, weekly report grain/week boundaries,
original-closer grouping, recipients and delivery remain definition/integration gates.
No qualification, cash attribution, reporting taxonomy or payment definition is invented.

## Verification and operation

Earlier milestone 2 prototype validation: **82 tests passed across six files, zero skipped/failed**. Strict
TypeScript checking, emitted build and Python compilation passed. The composed admission
test uses the real shared hold store and PostgreSQL journal with a simulated Close
transport; it verifies original-closer capture, all three steps and zero-write replay.
See `verification.json`; this is not a production admission certificate.

Milestone 1 focused acceptance and affected regressions: **98 tests passed across
six files, zero skipped/failed**; TypeScript check/build and Python compilation
passed. See `milestone1/validation.json`. The inactive journal/bridge integration
suites were not rerun as part of milestone 1.

Use the existing installed dependencies, or install the exact versions in package.json.
`npm run check` performs strict TypeScript checking; `npm run build` emits the package.
The tests require a **local-only** PostgreSQL Unix socket under
`/private/tmp/lane1-qa-pg-*` on port 55439 and `QA_SHARED_HOLD_MODULE` pointing to the
reviewed shared module. Missing test services fail instead of silently skipping tests or
falling back to production. The SQL candidate is applied only to that local fixture.

```sh
QA_TEST_PG_SOCKET=/private/tmp/lane1-qa-pg-20261021/socket \
QA_SHARED_HOLD_MODULE='/Users/dellis2/Desktop/Repos/Stephen Close/.worktrees/anthony-sms-90day-rest/workflow_holds.py' \
npm test
npm run check
npm run build
```

`read_qa_sample.py --output <new-directory> --limit 5` reads only current evidence using
existing environment credentials. It has no apply option. It requires the existing
Python automation environment (`psycopg`, `requests`). Render a saved bounded sample:

```sh
npm run preview -- --input evidence/live-20261021-r2/raw.json --output evidence/new-review
```

Pause by withholding admission activation/approval; leave existing holds and journal
records intact. Recovery is read-only reconciliation followed by a separately reviewed
action; there is no blind resume, automatic rollback, hold expiry-clear or backlog seed.
