# First-call date pilot — October 21, 2026

## Completed — October 22, 2026

All **1,484 approved Current Owner Since corrections** are complete. Independent
Close readback at **20:14:40 UTC** matched all 1,484 dates and current owners; all
1,484 journal outcomes are verified, with **zero unresolved**. The first 130 used
the original guarded path; the remaining 1,354 used the explicitly authorized
field-only path. Four original exclusions stayed excluded. No owner, status, tag,
QA, queue/cursor or immutable-ledger changes were made by this correction batch.

Final private proof: `../evidence/current-owner-scan-20261022/field-only-final-readback/`
(`summary.json`, `results.csv`, native/journal readbacks and SHA-256 manifest).
The original approved batch digest remains
`0d42816b13c2fc48d050b24c3cd7bdc1d71a8a5c9754cdb64df2fc2dfa65aa0a`.
Ongoing first-call/reschedule worker deployment and QA admission remain incomplete.
Earlier checkpoint records below are historical and must not be replayed.

## Historical checkpoints / preparation

**October 22 update:** a separately tested local historical correction path is ready
for review in [the settled-date correction record](settled-date-correction-preview.md).
It proposes 1,484 date-only updates from the prior 1,488-record list, with no production
writes and approval disabled. The original three-lead packet below is historical;
current ownership evidence for one of its leads no longer supports that old plan.
Do not replay the old packet or infer expanded approval. Ongoing worker deployment
and QA admission remain separate, incomplete steps.

## Current status

**Authorized and prepared; blocked by Railway's deployment pause. No Close lead
fields changed. The date step is not complete and QA admission has not advanced.**

The user approved deploying/verifying the three-lead date pilot, designated Osheana
Mitchell as QA, and directed this session to focus on its own work. No further work
or coordination was performed in the other session's files.

Railway rejected the worker upload at **1:47 p.m. Pacific** with
`Deploys have been paused temporarily`. Its [active platform incident](https://status.railway.com/incident/QH8L8B3E)
reports paused builds and affected API/dashboard operations. The deployment list
independently confirmed that the original successful worker deployment
`0f48aa2a-5720-4384-9b5f-451f04ece144` remains current. No deployment was queued.

## Completed in this slice

- All **236 CRM tests** and **241 gateway tests** passed. CRM type check/build,
  scoped worker build/lint and Python compilation passed. Provider writes in tests
  were simulated. The PostgreSQL fixture is local and separate from production.
- The reviewed date migration passed a real rollback-only rehearsal, then installed
  only `crm_release.owned_since_pin` and `crm_release.owned_since_action`. Forced
  tenant RLS, limited column grants and the existing non-BYPASS runtime role were
  verified. No audit/ownership/shared table was changed or backfilled.
- The same five leads were reread with 28 Close GETs and read-only operational SQL.
  The new plans have the **same three leads and identical field/source/ownership
  semantics** as the approved packet; only capture time and resulting plan digest
  changed. The protected won lead and unresolved replacement remain untouched.
- Four nonsecret worker delegation settings are **staged with `--skip-deploys`**.
  They identify only the three approved leads, current closer IDs and exact genuine
  ownership events. A later ownership stint returns to existing tracking behavior;
  this pilot does not authorize a persistent first-call rollout to future stints.
- The candidate worker is committed as
  `0bcea9b856a8ead378e6b7d9b874a3252ffd11e3` on `codex/first-call-owned-since`.
  Its reviewed export preserves the existing direct RAILPACK/start/health settings.
  Only the staging export omits the repository default Railway config, which starts
  a different service. The gateway and hourly HOT service were not deployed.
- Osheana's active company-scoped Close identity is recorded in
  [the QA assignee manifest](../milestone2/qa-assignee.json). Absence coverage and
  remaining QA-specific gates stay open.

## Date-only scope before shared workflows are installed

The live `crm_workflow_control` schema is absent. The current CRM source comparison
against the prior inventory contains only two cache-file changes, with no automation
code changes. The unfinished shared/SMS candidate is not a dependency for these
three date corrections.

`absent_date_pilot` is an explicit, date-only activation mode. It retains the common
tenant advisory lock and genuine owner-worker lead lock and **requires the shared
schema to be absent**, rechecking before intent and final verification. Any installed
schema, including a partial/empty store, blocks this mode. The default mode still
requires the installed shared store and rejects all holds and uncertain writes.
Tests cover expired SMS holds and installation during the native operation. No hold
can be cleared by this component. No shared guard compatibility is being certified.

The date pilot still requires a deployed worker delegation receipt, fresh exact-lead
proof, source/scan age limits, approved plan digests, a three-write budget, durable
intent, one-field native PUT, independent readback and zero-write replay. The approved
activation file has **not** been created because deployment failed. No apply/replay
operation was invoked.

## Resume here

1. After Railway accepts deployments, submit the same reviewed worker artifact to
   `close-owner-since-worker` only. Preserve the activation timestamp, gateway,
   hourly HOT schedule and all existing unrelated settings. Verify successful
   deployment, exact four-variable scope and operational scan/queue state.
2. Refresh the bounded packet and confirm that the approved semantic changes still
   match. Review any changed source/owner/meeting before proceeding. An expired
   packet is not permission to widen the pilot or repeat a write.
3. Record the actual deployment receipt, enable only the three approved date plans,
   apply each once, read back independently and prove replay issues zero PUTs.
   Confirm values persist after the owner worker's next scan. No backlog intake.
4. Only after this date step is verified, amend/revalidate QA admission for the new
   clock and prepare the protected handoff to Osheana. QA does not activate as part
   of the date pilot; no milestone 3 work begins.

Private evidence: `../evidence/owned-since-pilot-20261021-preflight/` and
`../evidence/owned-since-pilot-20261021-review/`. Exact current proposals are in the
latter's `preview.html` and `date-plans.json`. Schema bytes and source/test/evidence
hashes are recorded in `date-only-validation.json`.
