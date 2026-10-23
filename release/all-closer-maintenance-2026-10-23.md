# All-eight-closer date maintenance

**Live:** the approved corrections, controlled release and eight-closer date-only
rollout are complete. See [the activation record](all-closer-activation-2026-10-23.md)
and [current validation](all-closer-activation-validation-2026-10-23.json).
Full QA admission and wider owner-release intake remain off.

## Historical implementation and pre-approval preview

## Completed implementation

User requested implementation progress instead of waiting on the existing five-lead
sample. Source `127a8383` adds a current-population collector, wider read-only preview,
executable date-only maintainer and an explicit deployment entry point for all eight
pinned active closers. It reuses the V2 first-meeting clock, native readers, durable date
journal, tenant/owner-worker fences and existing recurring protection evaluator.

The maintainer updates **only Current Owner Since**, at most five PUT attempts per
pass. It has no owner/tag/status write port. New ownership stints and first-meeting
revisions since the proposed cutover can enter ongoing maintenance. Older unrelated
date differences stay in a separate review packet. Unresolved earlier date intents
hold both maintenance and release preview, even when the displayed date already matches.

There are no new tables, dependencies, credentials, source fields, holiday assumptions,
qualification rules or shared SMS edits. New closer-wide delegation is receipt-gated;
the existing five-lead production configuration remains unchanged. Its guards are
preserved. The source package includes the required Python helpers and imports cleanly.

## Concrete production proposal

Current complete native capture: **1,280 leads / eight closers**. Source capture and
all exact record bodies are in private ignored evidence, not this tracked report.

- **13 recent date corrections** from new ownership or first-meeting changes.
- **One additional first-meeting date correction for a newly due release case**.
  The native scheduled meeting reached 30 days October 23 at 7 a.m. Pacific. Its
  original closer is Oscar Pugh; complete current deal/calendar and manual exclusion
  checks passed at capture. Genuine assignment remains separately proved in Lakebase.
- For that one controlled case: Lead Owner → **Dom Ellis**; append
  **`Released - Oscar Pugh`** to the currently empty Lead Batch. Preserve original
  closer and exact before/after values before PUT. Use the existing coordinated date
  and staging actions, with fresh protection checks between them.
- The proposed five-lead pilot replacement configuration swaps one blocked won sample
  out for this case. The won record's CRM fields are untouched. The disabled template
  contains exact current ownership event IDs; its deployment receipts remain unset.
- After real-case verification, the proposed date-only job maintains eligible new
  changes across the eight closers at most five dates per 15-minute pass. Pair its
  closer-wide worker receipt and update the retained pilot's date-writer receipt.
  Proposed job timing is minute 12/27/42/57; no new schedule is installed.
- **805 other older date differences remain outside this packet.** The wider date
  job does not silently apply the earlier historical correction packets or introduce
  recurring ownership-age fallback. No broader automatic owner-release intake or QA
  admissions are activated by the date-only job.

The listed cases contain **14 one-field date PUTs plus one two-field owner/batch PUT**,
across 14 distinct leads. Ongoing maintenance is a separately described policy in the
same review packet, limited to the pinned roster and five write attempts per pass;
these 15 reviewed explicit PUTs are not a lifetime limit on future approved maintenance.

**Approval remains false**, following the original instruction to keep wider writes
and activation off until the concrete preview is approved. No production changes
were made during this implementation slice.

Private approval preview:
`evidence/all-closer-maintenance-20261023/approval-packet/preview.html`.

Packet digest:
`316627e6cc520784dd2857fcd6fbedce9acf9a4e04395e4e7807067bc7e58b86`.

## Verification

- **446 release tests passed**, zero failures/skips; **five Python capture tests passed**.
- Type check, build, packaged Python import and diff checks passed.
- Real isolated PostgreSQL tests prove the per-pass budget survives a restarted process,
  write intents precede PUT, uncertain outcomes stop the pass, replay does not repeat
  changes and expired SMS holds remain untouched. Local fixture stopped afterward.
- Complete native observe run succeeded. One read-only search was rate limited; the
  same request was backed off/retried successfully. Logical-read receipts bind every
  completed read to its retained attempts; no failed request is relabeled successful.
- Source and native data artifacts preserve earlier incomplete validation attempts.
  Sandbox-only test attempts could not reach the local fixture; the final permitted
  socket run completed all tests. No failed or skipped attempt counts as certification.
- Production field writes, SQL writes, deployments, scheduler changes, ledger mutations
  and shared-hold changes by this slice: **zero**.

See [validation](all-closer-maintenance-validation-2026-10-23.json) and private
`evidence/all-closer-maintenance-20261023/runtime-final-observe/`.

## Next execution and unresolved gates

1. Approve the exact wider packet and proposed ongoing date-only policy.
2. Review native role/worker/storage/source receipts, then perform the exact bounded
   pilot replacement. Preserve the real ownership activation start/cursor and HOT.
3. Complete the controlled release, independently read native date/owner/batch and
   mutable journals, then prove zero-write replay. Unknown outcomes require read-only
   native reconciliation and acknowledgment of the same intent; never retry blindly.
4. Perform the paired closer-wide worker/date-only job cutover. Remove only the old
   bounded delegation configuration when enabling the existing closer-wide mode;
   never overlap both modes or change shared SMS controls. Keep the native eight-user
   roster pinned and reject roster drift.
5. Full QA admission still needs coverage and the approved America/Chicago holiday,
   entry-day/cutoff calendar policy, shared writer/hold acceptance, source and downstream
   tier/registration integration. Osheana remains designated; webinar origins use
   Anthony and other known sources Mike under the existing acquisition field contract.
6. Early Lost still needs trusted manual-event provenance. Qualified-ready logic waits
   for written Joe/Anthony criteria. Distinct-booking cooldown overrides, the stated
   booking-rep credit, actual-cash attribution and Avoma/weekly original-closer/reason
   reporting remain tracked; no missing definitions were invented.

Milestone 2 remains active. Later milestones are not marked complete or activated.
