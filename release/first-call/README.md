# V1 — Owned Since date preview

**Current update — October 22:** the [V2 first-meeting rule](../designs/first-meeting-clock-amendment-2026-10-22.md) counts canceled bookings and selects the earliest scheduled meeting without title/type filtering. The 471-case read-only reassessment resolves 466 meeting dates; five use the approved no-meeting ownership fallback. A new 466-date correction packet is prepared, not applied. The separately approved 1,484 + 196 corrections (1,680 total) are complete and verified. Ongoing worker and QA activation remain incomplete.

## Historical V1 preview record

October 21, 2026. The user narrowed V1 to the first scheduled closer-call date,
then the persistent Lead Batch release tag and designated QA ownership at 30 days.
Later routing, education, compensation and reporting remain tracked and deferred.

**Latest:** the date-control tables are installed and the exact three-lead worker
settings are staged. Railway's platform outage blocked deployment, so no Close dates
have changed. See [the current pilot rollout](pilot-rollout.md). Osheana Mitchell is
the verified designated QA rep; QA follows successful date-pilot verification.

## Delivered

- `firstCallClock.ts` proposes the scheduled first-call date within the genuine current
  ownership stint, preserving assignment time/event separately. Reuses existing sales
  meeting classification and native calendar participants; no qualification logic.
- Same-ID reschedules move a pinned first-call date. Cancellation without replacement
  unsets the business clock. A new ownership stint cannot reuse an earlier stint's call.
  Unrelated follow-ups do not reset a pinned first call.
- Replacement IDs without a verified relationship, ambiguous first calls, missing closer
  evidence and incomplete/unstable reads stay held. This preview does not infer links
  from titles or implement a calendar replacement adapter.
- `firstCallPreview.ts` reuses the existing bounded eligibility comparison for protections.
  It proposes only the existing Current Owner Since field, preserving genuine assignment
  evidence. Won/protected records receive no date proposal. Lead Batch and owner remain
  unchanged; no QA rep is assumed.

The same five previously sampled leads were reread: 28 Close GETs, forced repeatable-read/
read-only operational SQL, zero event-history reads and zero writes. Existing source
classification was applied offline with a pinned hash of `update_field.py` and
`lane2_roster.py`. No population audit or ledger backfill was performed.

**Result at the recorded 11:20 a.m. Pacific capture:** three proposed date changes
(two scheduled dates and one unset canceled-call clock); one protected won lead;
one unlinked reschedule held. No lead had reached its first-call 30-day threshold
at that capture. This is a diagnostic sample, not an approved release cohort.

Private preview: `../evidence/first-call-20261021-review/preview.html`.
Exact changes, source appointment IDs/revisions, source hashes and capture times
are in the companion JSON and manifest. Raw provider data remains ignored/private.

```bash
cd release
npm run preview:owned-since -- \
  --input evidence/first-call-20261021-live-v2/classified.json \
  --output evidence/first-call-review-new-directory
```

The renderer has no apply flag, never invokes an actuator and does not load the native writer runtime. Existing
read-only evidence can be refreshed with `read_qa_sample.py --sample-from ... --first-call`.

## Remaining before production date updates and QA handoff

The [date-writer candidate is now built](writer-implementation.md): durable per-stint
pins, shared locks/hold protection, one-field writes, readback and recovery, plus the
ownership worker's bounded delegation option. Date control tables/settings are ready;
the new worker and Close date writes have not been activated.

1. Deploy the existing date worker's exact pilot delegation after Railway's build pause.
   The date-only pilot enforces absence of the uninstalled shared store; later shared/QA
   activation requires compatible guards. Do not edit shared files or clear SMS-rest holds.
2. The first-call pin/intent tables are installed and permissions verified. Replacement-ID
   mapping remains held until a trusted adapter exists; no alternative appointment is
   selected as a shortcut.
3. Amend and revalidate the existing milestone 2 journal, fresh-read guards and admission
   preview for the first-call clock. Existing assignment-clock previews cannot authorize it.
4. Use the user-designated QA rep, Osheana Mitchell (verified active Close identity in
   `../milestone2/qa-assignee.json`), and obtain the remaining release-specific approvals/evidence already tracked
   in milestone 2, including Joe exceptions, new-release cutoff/allowlist and competing
   writer readiness. Refresh the exact records before any approved write.

Close lead writes and QA activation remain OFF. Historical milestone 0–2 evidence remains
valid for its recorded assignment-clock versions; this date-preview proof is not
production writer, cutover, QA handoff or milestone 2 acceptance.

## Verification

The initial read-only slice passed 191 tests across 12 files; zero failed/skipped. It included 46 new clock/preview
cases and the existing PostgreSQL/shared-hold/admission regression suite using simulated
Close writes. Type check, TypeScript build and Python compilation passed. The private
PostgreSQL fixture was stopped afterward. See `validation.json` for evidence hashes.
See `writer-implementation.md` and `writer-validation.json` for the subsequent writer proof.

Native meeting field names/statuses were checked against the
[Close meeting API](https://developer.close.com/api/resources/activities/meetings).
