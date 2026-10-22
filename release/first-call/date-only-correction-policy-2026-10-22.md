# One-time approved date-only correction

The user explicitly requested simplifying the operation: “we are only updating one
field can we not do the other checks” and “it should be quick.” This supersedes the
earlier worker-scan and release-eligibility requirements for this one-time date batch.

The exact 1,484-record approved batch and its original values are unchanged. Four
exclusions remain excluded. The simplified path changes only `Current Owner Since`
(`cf_2tuoNM0K9ND9na49hMsj02KI7732MuKSiFX2thJuIgU`). It does not reread calendars,
deals, tasks, release eligibility, or Railway/ownership-scan freshness. It uses the
already-approved first-call dates, retaining current owner/stint and before-value
checks so newer changes are preserved. Changed records are held and reported.

The runner reads owner/date in groups of five, reuses the existing mutable date
journal and ownership locks, commits intent, writes exactly one datetime field,
then reads owner/date back. At most five writes are in flight, paced 200 ms apart.
Unknown provider outcomes retain recovery and stop future chunks; no PUT is repeated.
No shared holds are cleared. Genuine assignment dates and the immutable ledger are
never changed. Release/QA activation and the release protections remain separate.

Implementation:

- `first-call/run-approved-date-only.mjs`: explicit preview/apply CLI, original batch
  authorization, separate direct-user field-only authorization, native bulk reads,
  one-field writes and per-lead receipts.
- `src/release/dateOnlyCorrection.ts`: current-value/owner decisions and readback.
- Existing date journal accepts its actual budget/reference requirements; the original
  full-check coordinator still runs all its existing activation/source checks.

Validation: 301 release tests pass, including current-value/owner preservation,
tampered-plan refusal, no-write replay, unknown PUT recovery, owner change during a
write, and actual local PostgreSQL intent-before-PUT/replay. Typecheck/build pass.

Private evidence under `release/evidence/current-owner-scan-20261022/`:

- `date-only-tests.json`.
- `field-only-preview/`: exact next-five native values; all owners/before values match.
- `field-only-first-five/results.json`: five successful writes/readbacks, total 135
  verified including the earlier 130; no held/recovery records.
- `field-only-remaining/`: ongoing per-chunk results and one-field attempt receipts.

The direct authorization is preserved separately as
`historical-date-review-20261022/approval.field-only.json`. The original review,
approval and batch digest are preserved. No new milestone is activated by this work.
