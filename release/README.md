# Lane 1 → QA → Lane 2 candidate implementation

**Current V1 scope (October 21):** update Owned Since to the first scheduled closer call, then tag Lead Batch and assign the designated QA rep at 30 days under the existing protections. Later routing/education/credit/reporting work stays deferred. The [date-writer candidate](first-call/writer-implementation.md) and read-only preview are implemented/tested: three date proposals, one protected won lead, one reschedule held. Production cutover is pending; no writes or executable handoffs.

**Pending production clock amendment:** Joe’s rule moves with first-call reschedules and restarts for each ownership stint. Cancellation without replacement leaves the clock unset. The QA admission implementation below still uses the earlier assignment clock and must not activate until its date writer/shared guards and admission checks are amended and revalidated. See [clock design](designs/first-scheduled-closer-call-clock-2026-10-21.md).

**Milestones 0 and 1 complete. Milestone 2 is implemented/tested locally; production acceptance remains open.** Per the user's October 21
instruction, execution is strictly sequential: complete and record a milestone's
acceptance before advancing to the next. Built code and passing local tests do not
establish milestone completion.

| Milestone | Execution status | What closes it |
| --- | --- | --- |
| 0. Contracts and deployment inventory | Complete | Live runtime/source/cron/storage metadata and the shared PostgreSQL/source/marker contracts are recorded in [milestone0/README.md](milestone0/README.md); unresolved later acceptance gates have owners. |
| 1. Observe-only eligibility | Complete | Expanded clock/protection/calendar fixtures and five-lead read-only comparison; explicit unknown counts, zero pilot candidates and no backlog admission. See [milestone1/README.md](milestone1/README.md). |
| 2. QA admission | Active; implementation and local verification done; policy/deployment/live acceptance pending | Resolve admission prerequisites, obtain approval for an executable preview, then prove a controlled admission, independent readback and duplicate/recovery protection. |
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
2. Take the shared owner's PostgreSQL `PostgresStore.serialized()` tenant fence, then QA pilot
   budget and lead locks. Recheck current eligibility under those locks.
3. Persist the original closer, actual owner interval/event, source snapshot,
   explicit target deal, both acquisition/Entry Source snapshots, represented person, actual admission start, deadline and exact intended changes in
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

The QA bridge now consumes the shared owner's hash-pinned **PostgresStore** and the
agreed tenant session advisory lock across local/Railway hosts. It offers only read
and QA-acquire operations; it cannot clear SMS-rest or any hold. Missing schemas,
unknown writer intents, changed module hashes and unavailable state fail closed.
Expiry is a due timer, not permission to clear. SQLite is no longer the QA adapter.

The source contract is implemented: acquisition channel stays intact (including
null); existing Entry Source Webinar, including external/WWWS, maps to Anthony;
explicit other known origins map to Mike. Unknown/conflicting origin stays held.

`qaQueueQuery(qaRepId)` supplies the dedicated Close filter; it has not been published.
`readQaWorklist` also exposes pending/recovery episodes whose owner transfer is not
yet visible in Close. `inspectQaEpisode` is read-only and offers no automatic retry.

Production schemas, final shared module pin, grants and deployed writer acknowledgements
remain unproved. Candidate migration files are not startup migrations. See
[milestone2/README.md](milestone2/README.md) and `milestone2/writer-readiness.json`.
The owner-since worker and existing hourly HOT schedule remain unchanged.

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

The Milestone 2 refresh reads five near-30-day current owner intervals using 28 Close
GETs and a TLS-verified, repeatable-read/read-only transaction. It adds Entry Source,
scan freshness and exact-lead unfinished/error ownership-worker protection. No event
history, immutable ledger read/write or production data mutation occurred.

Results: three blocked, two unknown, zero executable admissions. The protected won
record receives no proposed changes. The two unknown records show gated field mappings;
QA owner IDs/deadlines remain unresolved. Acquisition values are blank and preserved;
observed Entry Sources map to Mike. Webinar/Anthony is covered by fixtures.

Private current artifacts: `evidence/milestone2-review-20261021-final-v2/preview.html` and
`preview.json`; input/source identity: `evidence/milestone2-live-20261021/raw.json`.
The fresh storage check confirms both new control schemas remain absent. **Proposed
production changes are [] and production activation is OFF.**

Milestone 2 cannot close until QA staffing, Chicago calendar, Joe's written exception
policy/evidence, freshness/marker/pilot approvals, schema/grant installation and all
writer deployment/quiescence receipts are resolved, followed by one approved controlled
admission and independent readback/replay. See the complete gate table in
[milestone2/README.md](milestone2/README.md). No milestone 3 work was advanced.

Historical Milestone 1 closure and its separate five-lead comparison remain in
`milestone1/README.md`; its acceptance does not authorize a live release.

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

Milestone 2: **145 tests passed across 10 files, zero failed/skipped**. TypeScript
checking/build and Python compilation passed. Actual PostgreSQL holds/journal/fences
and the admission coordinator are exercised with simulated Close responses, including
concurrent complete admissions, zero-write replay, new meeting/won races and uncertain
writes. This is local evidence; production admission remains unproved.

See `milestone2/validation.json` and its README for pinned test commands, read-only
preview/preflight, pause and recovery instructions. Tests require a local-only
PostgreSQL Unix socket and the exact candidate shared-module SHA; they cannot fall back
to production. Existing credentials are used only by explicitly invoked read-only
collectors/preflight. No account, migration, schedule or deployment was created.

Earlier evidence (`verification.json`, `milestone1/validation.json`) is historical at
its recorded source revision; it is not a certificate for the new runtime.
