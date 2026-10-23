# Recurring first-meeting / Dom release pilot — production rollout

## October 23 follow-up

The natural timer gate is now verified: 34 retained scheduled completions, zero
writes or runtime errors. Current native preview still proposes zero changes.
See [the follow-up record](recurring-followup-2026-10-23.md); the real-release and
broader-rollout gates below remain open. The following activation evidence is
retained at its original cutoff.

## Current scope

Direct user authorization: **“Ok do 1-3”**, after the staged date maintenance,
bounded release pilot and scheduling sequence was described. Production is limited
to the same **five exact leads and genuine ownership events** in the reviewed pilot.
The completed 3,900-lead cleanup is not rerun. Broader intake, full QA admission and
milestone 3 remain off; milestone 2 is still active.

- First scheduled current-closer meeting in the current stint; canceled bookings count.
- No ongoing ownership-age or historical-observation fallback. No first booking means
  no recurring first-meeting clock.
- Existing recurring protections, manual exclusion and explicit target-deal checks
  remain enforced. Unknowns and pending date outcomes hold release.
- At eligibility, only Lead Owner → Dom and Lead Batch append
  `Released - [Original Closer]`. Original closer and exact values persist before PUT.
- New-release cutoff: **2026-10-23 00:49:21 UTC**. Earlier due records stay excluded.
- Five-lead/stint allowlist; lifetime pilot budgets: five date writes and five releases.
  No automatic scope or budget expansion.

## Production evidence

All private evidence: `evidence/recurring-activation-20261022/`.

1. Reviewed SQL 004 was rehearsed with rollback, then installed through the existing
   schema-owner authentication. One mutable `crm_release.staged_release_action`
   table; forced tenant RLS; existing runtime role has SELECT/INSERT and UPDATE only
   on state/verified_at. It has no broad UPDATE/DELETE, SUPERUSER or BYPASSRLS.
   SQL SHA-256: `0c91a1d49bb021ede4e78dbb9c2a931f341ab824f60ea217423e942bf2ea555c`.
2. Owner worker source `155d695617a7c73cda3decfa78eec4cf29589340` deployed successfully:
   deployment `2bd1bb90-5f0e-4355-b368-81b46abcda45`, image
   `sha256:d0ec4534dbad995ba2a8f30ed85f9d367a453c0cadd24d4aa14efd650e10857f`.
   Exact five-lead/stint delegation and original activation start were read back.
   No cursor was manually advanced, no historical queue was manually re-enqueued.
3. The local apply made **one Current Owner Since write**: the reviewed record with
   no first booking had its assignment-derived date unset. Its owner and batch
   stayed unchanged. Post-write readback crossed the 120-second ownership-scan
   limit and correctly recorded recovery. Fresh native reads then verified the
   intended after-value and acknowledged that same journal intent, **zero repeated
   Close writes**. The recovery inspection window was extended only for reading
   the old receipt; 60-second source and 120-second scan limits stayed unchanged.
4. Independent native five-lead and mutable-journal readback: one verified date
   action, zero unresolved date outcomes, zero staging actions. Local replay:
   **zero date writes and zero releases**. A final independent readback again matched
   all five native owner/date/batch values and found no unresolved date intent.
   Its read-only worker check showed an advancing watermark, about 64 seconds old,
   and 2,821 unfinished queue rows; no queue or cursor was manually changed.
5. CRM runtime source `5ae15e6746179f8ec7e32fbb5793b09cdb923eb3` was packaged with a
   lockfile in a minimal context excluding credentials and customer evidence.
   Existing credentials were transferred through stdin; no new account/keys.
   Cloud observe and apply both completed all five records. Cloud apply at
   **2026-10-23 01:05:20 UTC**: zero writes, zero runtime errors, zero stale-scan holds.
6. Pilot service `65aa6834-caaa-436a-9ed3-a4b18809d5a6` (`close-lead-release-pilot`),
   successful scheduled artifact `9eae4cae-a82e-4fd2-a875-f5ec320cf010`:
   image `sha256:94ad978b79a4e02a54a0aa5864e1ce04f1a3579fa7a36dd00d68837fc1e5113d`.
   Native service and deployment-manifest readbacks confirm **`7,22,37,52 * * * *`**,
   explicit one-shot job command and restart policy **NEVER**. The build-only state
   is expected for a scheduled artifact. A forced execution of that exact artifact
   completed at **2026-10-23 01:12:37 UTC**, all five records processed, zero writes,
   zero runtime errors. Three records additionally held for stale ownership scans;
   their protections were preserved. The preceding cloud apply had zero stale-scan
   holds. No first timer-triggered run is claimed yet; its next tick is 01:22 UTC.

Railway's environment-edit CLI twice reported no changes without applying the
settings. Native schema inspection/update/readback established the intended values.
One cached-image redeploy (`c7161243-7a0d-4ece-87c7-38b7c8b4bb87`) failed before
application startup; fresh source upload produced the successful artifact above.
An unsupported Dockerfile builder enum was rejected before mutation; the successful
source upload detects the Dockerfile and records builder DOCKERFILE in its manifest.
Failures are retained as evidence, not counted as completed pilot runs.

## Verification and limits

- **404 release tests passed**, zero failed/skipped; release type check and build passed.
- The existing 245-test gateway candidate result remains applicable to the unchanged
  worker source. No second full history audit was performed.
- New tests cover pending-date blocking, JSONB receipt key ordering during read-only
  reconciliation, added-property tampering and scheduled configuration integrity.
- The local Unix-socket PostgreSQL fixture was stopped after testing.
- Hourly HOT remains **`17 * * * *`**. SMS-rest holds/activation, shared assigners,
  genuine ownership proof and immutable audit history were not directly modified.
  The ordinary deployed owner worker continues its existing incremental processing.

There are **zero genuinely due releases in this five-lead sample today**. Two
records are additionally won/protected; one has no first-meeting clock. The first
potentially releasable record reaches 30 days **October 24, 2026 at noon Pacific**;
its first scheduled evaluation afterward is 12:07 p.m. All current protections are
read again then; eligibility is not promised in advance.

The bounded scheduled pilot maintains its five records while awaiting that natural
case. **A genuine release, independent owner/tag/journal readback and zero-write
replay are still required before any broader rollout.** No scope expansion, QA
clock, Osheana handoff or later routing has been activated. Trusted manual-Lost
provenance remains a separate gate before early releases.

## Operational controls

- Disable this pilot by setting only `RECURRING_PILOT_MODE=observe` and deploying that
  setting, and/or remove this pilot's cron with the checked-in configuration helper.
  Do not disable the normal owner tracker or HOT job.
- If a date/release outcome is uncertain, leave its intent intact. Reconcile native
  after-values and acknowledge the existing mutable intent; do not retry the PUT.
- A changed pilot ownership event requires a new paired review; do not widen the
  allowlist or reuse a receipt for a different stint.
- Preserve the original closer tag and every SMS hold. No automatic reverse owner
  transfer, status change or audit-ledger repair is part of rollback.
