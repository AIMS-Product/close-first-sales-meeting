# All-closer first-meeting maintenance — implementation slice

User direction: move the implementation forward now. This extends the agreed recurring
workflow; the five-lead real-release observation does not block building this slice.

## Scope

- Reuse the V2 first-meeting resolver, date coordinator/journal and recurring protections.
- Collect the complete current population for the eight pinned active closers through
  native lead search, batched complete calendar reads and native embedded opportunities.
  Read current ownership, pending queues and pins from separate read-only transactions.
  No event-history or immutable-ledger queries, no new credentials.
- A full-population preview evaluates one lead at a time through the existing bounded
  planner. Include exact date proposals, released-owner/tag proposals and all holds.
- Implement an executable date-only maintainer: native population discovery each pass,
  fresh exact-lead replan under the existing fences, durable intents and readback,
  maximum five date writes per pass. It never writes ownership, tags or deal status.
- Support the already implemented closer-wide worker delegation using an explicit
  deployed receipt. Existing five-lead gates and production configuration stay intact.
- Use an explicit maintenance start. Old date differences without a new current-stint
  or first-meeting revision remain a separate baseline-review packet; this cannot
  silently apply the older unapproved correction packets or admit release backlog.
- Generate the exact wider date/baseline/release preview before requesting activation
  approval. Wider activation, worker settings and schedules remain off until approved.

## Sequencing and acceptance

1. Current native cohort collector and complete coverage validation.
2. Reused per-lead planner plus exact wider preview with counts and held reasons.
3. Date-only runtime and tests for roster/source drift, prior uncertainty, receipts,
   cutover, budgets, source freshness and zero-write replay. No owner-write port.
4. Current native preview and concrete deployment configuration for review.

No shared SMS files/holds, HOT schedule, QA calendar assumptions, qualification,
compensation or reporting definitions are changed by this slice. Dom remains the
holding destination in release previews; Osheana's eventual QA rollout stays tracked.
