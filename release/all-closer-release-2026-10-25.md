# Eight-closer 30-day release to Dom — October 25, 2026

**Current amendment:** the user removed the per-run release-count cap. The current runtime uses `all_eligible` and checks every qualifying lead in the pass. Per-lead protections and duplicate prevention remain in force. The five-release limits described below are the historical initial activation. See the cap-removal verification at the end.

Authorization: direct user request to get the 30-day release live and only tag and
assign eligible leads to Dom for now.

## Runtime scope

`runCloserReleaseJob.ts` replaces the fixed five-lead pilot entry on the existing
Railway release service. It discovers the complete current eight-closer cohort,
reuses the existing first-meeting V2 eligibility planner, and performs at most five
release PUT attempts per invocation. Each run has a separate durable admission
budget; the existing journal's unique lead key continues to prevent lifetime
duplicates. Pending or uncertain actions are held for review, never blindly retried.

The only CRM fields written are Lead Owner → Dom Ellis and Lead Batch → existing
text plus `Released - [Original Closer Name]`. First-meeting date maintenance stays
in its separate existing job. The release journal preserves original closer and
exact field values before the single two-field request.

The planner retains first scheduled meeting dates (including canceled bookings),
current ownership-stint evidence, pinned meeting identity, future/in-progress
meeting protection, won/protected status protection, other active-deal protection,
explicit target selection, manual release exclusion, source completeness and
ownership-scan freshness. Each selected lead is reread, then checked twice under
the existing tenant and owner-worker fences before its write. Shared holds remain
protected by the existing journal adapter.

The existing new-release cutoff remains `2026-10-23T00:49:21Z`. This activates
ongoing releases, including leads that became due during the outage; it does not
reopen the historical cleanup or introduce an ownership-age fallback for leads
without a verified first meeting. Early manual-Lost admission, QA assignment,
timers and outcome routing remain outside this rollout.

## Verification

- Full release suite: 467 passed, zero failed. The additional PostgreSQL test for
  a new run's budget and preserved lifetime replay protection also passed (seven
  staging-journal tests total after adding it).
- TypeScript checking and build passed; five Python cohort-capture tests passed.
- Updated the older shared-guard test fixture to include the organization identity
  now required by that shared module. No shared production guard was modified.
- Cloud observe image completed over 1,303 leads and eight closers with zero writes.
- A fresh post-recovery read found 62 eligible releases and zero unresolved date
  actions. The exact native proposed changes are retained in private evidence.

## Ownership tracking recovery

The existing ownership worker had stopped on October 23 after Close HTTP 429
responses exhausted its five restart attempts. Restarted the same deployed image,
changed its Railway restart policy from ON_FAILURE/five attempts to ALWAYS, and
verified that its complete catch-up committed and its scan returned to the current
period. No scan cursor was manually advanced; no ledger data or credentials changed.

The first live release pass held before any intent or PUT because the catch-up
worker's 25-lead processing batch let the ownership scan exceed two minutes.
Reduced its existing batch setting to five, preserved all other variables, and
redeployed the same approved source at
`0c6b9380-c04d-45c3-8ebd-8622273db6e7`. Native readback then found the scan only 35
seconds old. The existing freshness threshold was not relaxed. The first hold and
zero-record journal readback are retained in `first-apply-held.json`.

## Deployment evidence

Private evidence and source manifest: `evidence/all-closer-release-20261025/`.
Observe deployment: `34e1586f-4966-4b39-984e-66a84dafce59`.
Initial apply deployment: `8c56a7d1-e5b6-4d33-9a3d-57757602e8e3`.
Both use image
`sha256:40324a35469d927204e6f3e77b1130617d7fec2df668e0247f522acb41e8de4e`.

The first freshness hold is retained separately. A fresh apply execution uses
deployment `97a82b65-97c4-40e2-842b-75493e59468e`. Readback and final schedule
activation are verified below.


## Verified live result

- The clean cloud apply completed at `2026-10-25T20:49:45.904Z`: five release
  attempts, five verified transfers, zero date writes, stopped=false.
- Two earlier transfers from the restarted execution were also verified. Final
  independent native Close/journal readback: **seven records, seven verified,
  zero unresolved**. The earlier execution was replaced after those two transfers;
  no claim is made that it completed a full run. No uncertain action was retried.
- Final scheduled artifact `e0a11283-73b2-44b1-8172-7eb26ebacab7` is SUCCESS/build-only
  and uses the exact same tested image. Native settings and its deployment manifest
  agree: apply mode, eight closers, at most five releases per run, schedule
  `7,22,37,52 * * * *`, restart NEVER, entry `runCloserReleaseJob.ts`.
- The schedule is active. A first natural scheduled completion is not claimed in
  this activation receipt; the full isolated apply and identical scheduled image
  establish the verified cutover. Future runs rediscover and recheck remaining leads.
- Full QA activation remains off. No qualification, education, outcome routing,
  compensation or historical cleanup scope was added.


## Current amendment — release-count cap removed

Direct user authorization: no cap is needed; eligible release volumes are expected
 to be small. The runtime now requires `releaseScope: all_eligible`; the former
`maximumReleasesPerRun` configuration field is removed. The coordinator has no
count-based early exit, and its journal uses an explicit null release budget.
Per-lead journal uniqueness, original-closer capture, shared/owner fences, fresh
meeting/deal/ownership checks and stop-on-uncertain-write behavior are preserved.
No migration, credential change or historical eligibility expansion was needed.

Verification: 469 tests passed; type checking/build passed. A unit pass processed
all 12 eligible leads; PostgreSQL verified eight unique releases in one run with
zero duplicate writes on replay. Existing legacy bounded-pilot checks still pass.
The new image observed all eight closers (1,291 leads; 51 eligible) with zero writes
and `releaseScope: all_eligible`. Final scheduled deployment
`9087841a-2fae-4329-82ee-571ed8f3fde2` is SUCCESS and matches that observed image,
`sha256:7cfc04ef3ff1421f029614705f6572781d89927e5e8a9612e14706fbe7587547`.
Native configuration confirms apply mode, all eight closers, no release-count cap
and the unchanged `7,22,37,52 * * * *` schedule. A first natural uncapped completion
is not claimed here. Evidence: `evidence/all-closer-release-no-cap-20261025/`.
