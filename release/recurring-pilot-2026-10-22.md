# Recurring first-meeting date maintenance and release — bounded pilot candidate

## Current rollout

The bounded five-lead production pilot is now deployed and scheduled every 15 minutes.
One date correction is independently verified; recurring releases remain zero because
no sample record is eligible yet. Broader rollout and full QA admission remain off.
See [the production rollout record](recurring-activation-2026-10-22.md) for current
deployment, schedule, recovery and acceptance evidence.

## Preactivation status (retained historical snapshot)

The following implementation and preparation evidence predates the production rollout
above; its OFF/uninstalled descriptions refer to that earlier snapshot.

The [3,900-lead initial cleanup](audit/dom-staging-cleanup-execution-2026-10-22.md)
is complete and independently verified. This document covers the subsequent,
**locally implemented/tested recurring pilot**. Its production activation, schema
installation, deployment and scheduling remain **OFF**. It does not close full QA
admission acceptance or advance milestone 3.

## Implemented

- Reuses `firstCallClock.ts` V2 and the existing durable date coordinator. The
  earliest scheduled current-closer meeting in the genuine current stint starts
  the clock, canceled bookings count, same-ID schedule edits move the date and a
  returning closer gets a new stint. No booking means no ongoing first-meeting
  clock. The initial cleanup's ownership/observation fallbacks are not recurring rules.
- Reuses the full recurring protection evaluator: explicit release-target deal,
  any other active or won deal, protected statuses, complete calendar and genuine
  ownership evidence. Future/in-progress meetings block regardless of status or
  participant. Known native declined states are accepted by the V2 wrapper without
  weakening future-date protection; the historical evaluator/tests are unchanged.
- Uses the user-approved `Approved_Release_Exclusion = Yes` manual hold. Joe still
  decides exceptions manually. No reason/end-date, automatic expiry, 14-day limit,
  extension counter or qualification definition was invented.
- Earlier Lost requires separately supplied trusted event evidence; the current
  status is not accepted as that evidence. The runtime holds those early cases
  until an adapter provides provenance. Ordinary verified 30-day cases remain separate.
- Requires an explicit new-release cutoff. Backlog is excluded from the recurring
  pilot, and date projection never creates a release trigger by itself.
- Updates the date first, independently verifies it, then reads/replans again
  before any owner/tag change. The separate staging action sets Dom as temporary
  owner and appends `Released - [Original Closer]`, preserving previous batch text.
- Stale, missing or future ownership-scan watermarks hold release even if the
  displayed owner matches. The preview proposes a 120-second scan-age ceiling;
  it is digest-bound and remains subject to cutover approval.
- The staging journal commits original closer and exact before/after values before
  PUT. It shares the tenant/owner-worker fences, preserves every SMS hold, verifies
  readback, performs zero-write replay and offers read-only uncertain-result
  reconciliation. No uncertain PUT is blindly retried or rolled back.
- Pilot configuration binds policy, exact lead/ownership-stint scope, budgets and date settings to
  digests. The executable command defaults to observe and rejects apply before any
  network access when approval, cutoff or paired deployment/storage receipts are absent.

## Runtime and worker

The CRM-side command is `npm run pilot:recurring -- --mode observe --config <file>
--output <new-directory>`. `--mode apply` is explicit and separately gated. It reuses
existing credentials, native exact-lead readers, Lakebase current ownership/pins and
the installed date journal; it neither queries nor mutates event history/ledger data.

This is a **bounded five-lead pilot invocation**, ready for the existing CRM runner
after cutover review. A future scheduler can invoke it repeatedly against the same
reviewed pilot. Scaling beyond the five-lead pilot is a separate scope/budget and
paired-worker approval; this implementation does not silently widen its allowlist.
An ownership stint that changes from the reviewed worker delegation is held for a
fresh paired cutover; it cannot silently use the prior stint's delegation receipt.

Worker candidate branch `codex/first-call-owned-since`:
`155d695617a7c73cda3decfa78eec4cf29589340`.

The existing bounded per-stint delegation remains available for the pilot. The new
optional `CLOSE_OWNER_SINCE_EXTERNAL_FIRST_MEETING_CLOSER_IDS` plus SHA-256
`CLOSE_OWNER_SINCE_EXTERNAL_FIRST_MEETING_CUTOVER_RECEIPT` support later ongoing
closer-wide delegation, explicitly rejecting overlap with the bounded mode.
They keep genuine assignment event/time intact while the CRM date maintainer owns
the displayed date. Non-closer/Dom ownership and unassignment retain existing
tracking behavior. **Do not enable broad delegation for a five-lead-only maintainer.**
No new worker revision/settings were deployed by this work.

`sql/004_staged_release_journal.sql` is an uninstalled candidate for one mutable
`crm_release.staged_release_action` table, forced tenant RLS and limited grants to
the existing runtime role. It does not add or modify an immutable ledger, genuine
ownership proof, shared hold schema or account. Apply refuses a missing/non-RLS
journal or a production SUPERUSER/BYPASSRLS role. The strictly local socket fixture
is the only test exception; production role/grant behavior remains unproved until
the reviewed installation/readback.

## Bounded native preview and smoke evidence

Private source: `evidence/recurring-first-meeting-20261022-live/raw.json`:
five current closer-owned leads, **29 native GETs**, separate read-only operational
SQL, no event-history requests or production writes. This is diagnostic sampling,
not authorization to release backlog or treat these records as approved future intake.

Current per-lead runtime preview:
`evidence/recurring-first-meeting-20261022-current-review/preview.html`.
It contains **one unapproved date proposal and zero proposed releases**, with
explicit gates and a disabled, digest-bound `pilot.example.json`.
The one proposal remains separate from the unapplied older date-correction packets.

The actual command completed observe-only smoke runs on the same five leads; the
last accepted runtime result is
`evidence/recurring-first-meeting-20261022-runtime-rollout/result.json`.
It independently observed that the new production staging table is absent.
This final observe run includes the user-approved manual-field reference and V2
native calendar statuses, completes all five records without runtime/source errors,
and proposes one date change and zero releases. Ownership-scan freshness checks
passed at the final per-lead snapshots. The earlier offline source had an older
watermark; it is preserved rather than relabeled as current. A separate read-only
operational read confirmed an advancing watermark and records the unfinished queue
without advancing its cursor or retrying signals. No production writes occurred.

## Remaining cutover gates

1. Review/approve the exact five-lead pilot scope, proposed date change(s), budgets,
   new-release cutoff and paired deployment configuration. Current templates are disabled.
2. Install only the reviewed mutable staging journal through the existing authorized
   schema-owner path, then verify actual runtime-role grants and forced tenant RLS.
3. Deploy/verify the matching bounded owner-worker delegation and CRM runtime together.
   Preserve the existing ownership start/cursor, genuine assignment evidence and HOT
   `17 * * * *` schedule. Settings/source alone are not live deployment proof.
4. Perform one approved, genuinely new recurring release with independent native,
   journal, replay and recovery evidence. Then schedule/expand through the existing
   CRM runner with reviewed scope; no duplicate schedule has been created here.
5. Before day-30 Lost releases: finish the trusted manual-event adapter. Unknown
   source/pin/calendar/target/hold evidence remains held; it is not guessed.

QA assignee Osheana remains designated for the eventual QA rollout. Absence coverage,
Chicago calendar/cutoff, shared QA admission, source representation and downstream
integration gates remain in milestone 2. This temporary Dom stage starts no QA clock.
Later tiers, education registration, original-closer booking exclusion, distinct-booking
cooldown override, compensation/cash attribution and Avoma/weekly reporting stay
tracked. Qualified-ready logic remains unbuilt pending Joe/Anthony written criteria.

## Verification

**393 release tests and 245 gateway tests passed, zero failed or skipped**; eight
cleanup-executor tests also passed. Release checking/build, worker scoped type
checking and Python compilation passed. See `recurring-validation-2026-10-22.json`.
Tests use the existing isolated PostgreSQL fixture with TCP
disabled; production providers are mocked. Durable intents, concurrent attempts,
JSONB-plan replay, SMS-hold preservation and approval/configuration tampering are
covered. No production migration, recurring field write, job or activation was run.
The local PostgreSQL fixture was stopped after verification; the worker worktree's
temporary dependency symlink was removed. Unrelated workspace changes remain intact.
