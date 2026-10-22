# First scheduled closer-call clock

**Superseded clock rules:** the user approved the [October 22 first-meeting amendment](first-meeting-clock-amendment-2026-10-22.md). The current rule uses the earliest scheduled meeting in the current closer/stint and counts canceled bookings. The V1 title/type ambiguity and wait-for-replacement rules below are historical.

## Historical V1 design

Status: Business clock rules confirmed; V1 read-only date preview implemented; production writer/shared-fence cutover and replacement-ID source gates remain open
Date: 2026-10-21
Related: October 20 lead-release implementation plan; milestones 0–2; existing owner-since worker
Production changes: none

## V1 execution scope

The user confirmed V1 is Owned Since date correction, persistent Lead Batch release tag
at 30 days, and designated QA assignment under the existing protections. Later milestones
remain deferred. The bounded [date preview and validation](../first-call/README.md) now
cover five existing sample leads with zero writes. Production projection/admission and
shared guard changes are not delivered or activated by that preview.

## Confirmed requirement

The user relayed Joe's change and clarified:

> “it should be the scheduled date of the first call, if it is rescheduled then we move the date”
>
> “New first call for each ownership stint”
>
> “Wait for a replacement appointment” (if the first call is canceled without a replacement)

This replaces assignment time as the **30-day release-clock anchor**. It does not
require that the call was attended. The scheduled occurrence date is distinct from
the date on which someone created the booking. The actual assignment timestamp and
owner-change event still identify which ownership stint is current.

Example: assigned October 1; first call scheduled October 5 → release threshold
November 4 at the corresponding instant. Reschedule that same first call to
October 12 → threshold November 11. A later follow-up appointment does not replace
the first-call anchor, although any actual future meeting independently blocks release.
These examples retain the existing 30 × 24-hour duration; choosing a calendar-midnight
boundary would be an additional policy change. QA's five Chicago business days remain
a separate clock.

Canceling the first call without a replacement leaves the release clock unset and
the episode awaiting replacement. Retain the canceled date as historical evidence
only. Once a verified replacement is booked, use its scheduled date as the new anchor;
never fall back to assignment time or the canceled date. Canceling an unrelated later
follow-up does not unset or restart the first-call clock.

## Current system and useful existing components

1. `Current Owner Since` (`cf_2tuoNM0K9ND9na49hMsj02KI7732MuKSiFX2thJuIgU`, datetime)
   currently receives genuine assignment time from the existing Railway owner worker.
   `app.close_owner_since_current` preserves the owner/event/assignment interval, with
   separate pending-work and scan checkpoints. That underlying ownership evidence must
   remain true to the source after this change.
2. The release evaluator currently matches that field to the worker's assignment proof
   and adds 30 days. Replacing the field value alone would break this comparison.
3. SMS-rest and shared write guards currently use Current Owner Since as an ownership
   generation fence. A legitimate reschedule would look like an ownership change if
   these consumers were not migrated first. The other session owns those files.
4. `update_field.py` maintains `First Sales Call Booked Date`
   (`cf_LFdYEQ6bsgp49YjZzefypDmdVx8iwuakWDSLPLpVrBq`, date) from current meeting
   starts, using existing meeting classification. It groups across the entire lead,
   includes multiple call tiers and excludes reschedule/follow-up title patterns.
   It therefore is not a verified current-closer/current-stint clock. Changing its
   semantics would also affect marketing and `update_sales_cycle.py`.
5. `First Call Booked Date` (`cf_JsJZIVh7QDcFQBXr4cTRBxf1AkREpLdsKiZB4AEJ8Xh`, date)
   exists too, but the repository documents reschedule/non-sales reliability problems.
   It is not a safe shortcut. The dashboard's `first_held_meeting_at` is lead-wide
   attendance-based evidence and does not implement the newly confirmed scheduled rule.
6. Existing Lane 2 meeting-evidence contracts distinguish reschedule, follow-up and
   duplicate relationships using source proof. They are useful prior art, not proof
   that every production calendar replacement currently has a verified link.

Discovery used existing source and one read-only Close custom-field schema GET:
155 fields returned, `has_more=false`, zero lead/history reads and zero writes.
No new full-history audit was performed.

## Approaches considered

| Approach | Trade-off |
| --- | --- |
| Replace the existing datetime's contents immediately | Small apparent change, but the owner worker would overwrite it; QA provenance checks would fail and SMS could mistake reschedules for transfers. Reject an uncoordinated replacement. |
| Preserve the assignment field; add/reuse a distinct first-call projection for the business clock and display | Lowest compatibility risk; clear separate meanings. A Close field is needed only if Close itself must expose the new value and no suitable existing field is approved. Requires agreeing the displayed field/label. |
| Reuse Current Owner Since for Joe's first-call meaning after moving all assignment-fence consumers to the genuine ownership record | Meets a same-field-ID requirement; larger coordinated cutover across owner worker, QA, SMS and display consumers. Keeps real assignment history separately. |

**Recommendation:** maintain two explicit facts: genuine assignment interval and first
scheduled closer-call anchor. Use the first-call fact for the new release rule and
its user-facing “Owned since” display. Prefer a distinct, clearly named business
projection for compatibility. If the existing Close field itself must change meaning,
use the third approach after the ownership-fence migration; never mix meanings under
one field silently. No new field, rename or physical field rewrite is authorized by
this design.

For the same-ID approach, define its closer-specific scope explicitly: a Lane 2/QA
owner is not a closer, and may have no closer appointment. Technical ownership checks
must work for those owners regardless of whether a business first-call value exists.
The original closer/first-call anchor remains frozen in the release episode after QA
transfer; it must not become a clock attributed to the QA rep.

## Proposed resolver and evidence

```text
Genuine current owner interval + complete first-sales-appointment evidence
    → bind first-call appointment episode to current closer and ownership event
    → follow verified reschedule replacements/current scheduled start
    → first scheduled closer-call anchor + source revision/proof
    → release due at anchor + 30 days, subject to every protection
```

Use `(company, Close organization, lead, current closer, owner event)` as the scope.
Persist, in separate mutable control/projection state:

- Actual assignment time and genuine owner-change event ID, retained unchanged.
- First-call root/canonical episode ID and current provider activity/occurrence ID.
- Current scheduled start instant, provider revision/observation cutoff, source IDs
  and evidence digest; distinguish booking creation from scheduled occurrence time.
- Source-backed responsible closer and the basis binding the appointment to this
  stint. Do not assume the booking rep/current lead owner proves the intended host.
- Resolution state: verified, awaiting first booking, awaiting replacement, or unknown.
- Clock-policy version, including the approved cancellation behavior.

A new ownership stint starts a fresh binding. A booking can be created before formal
assignment while its scheduled call belongs to the new closer/stint; booking creation
time alone must not disqualify it. An old scheduled occurrence from a prior stint
cannot be reused merely because the same closer owns the lead again. Unclear
cross-boundary appointment/closer mappings stay unknown for review.

Reuse existing sales-meeting classification as prior art, with explicit current-closer
and stint scoping. “Sales meeting” is meeting-type identification, not the still-gated
qualified-and-ready criteria. Do not import qualified-show or cash definitions.

### Reschedule handling

- Same activity/occurrence ID, changed scheduled start: revise that episode's anchor.
- Replacement activity ID: follow a verified provider/CRM reschedule relationship.
  A similar title, adjacent timestamps or matching lead name is insufficient proof.
- Preserve the first-call episode identity when its date changes. Do not recompute a
  simple minimum over unrelated appointment dates and accidentally select a follow-up.
- Subsequent follow-ups, unrelated meetings, labels, notes and booking-date edits do
  not restart the clock. Any future calendar meeting still blocks release.
- Moving the same first call earlier or later moves the threshold correspondingly.
- Reschedule information arriving during admission invalidates the approved snapshot
  and stops pending actions. Reread after each write and retain recovery/QA holds.
- If the source cannot prove the current reschedule chain, hold release and show the
  evidence gap. Do not silently fall back to assignment time or another meeting.

### Clock states

| State | Proposed behavior |
| --- | --- |
| No first call booked | Awaiting first call; no assignment-based countdown. |
| First call in the future | Show its scheduled date; not yet due. It also blocks release as a future meeting. Future business anchors are valid scheduled data, not malformed ownership proof. |
| First call's scheduled time has passed | Age from that scheduled time; attendance is not a new prerequisite. |
| No-show, with no verified reschedule | Scheduled-date basis continues unless Joe supplies an additional no-show rule. A later verified reschedule moves the same first-call date. |
| Cancellation without a replacement | Awaiting replacement; release clock unset. Keep the canceled date as historical evidence only. A verified replacement's scheduled date becomes the new anchor. |
| Conflicting/missing source or unclear closer/stint | Unknown/held, even if a date field is populated. |
| Verified earlier manual Lost | Preserve the existing separate manual trigger and all protections; do not accidentally impose a newly invented attendance requirement. |

## Component changes and rollout order

This is a requirement amendment to the existing milestones, not advancement to
milestone 3.

1. **Clock contract amendment (milestone 0 dependency).** Record these confirmed rules,
   resolve the Close-field/display choice, and agree the
   replacement ownership-fence contract with the SMS/shared owner. Identify the
   authoritative calendar-reschedule and responsible-closer adapters.
2. **Observe-only resolver (milestone 1 revalidation).** Add a pure first-call resolver
   and source-proof reader. Preserve genuine assignment validation separately. Return
   both dates, age basis, source episode/revision and blocked/unknown reasons. Reuse
   existing per-lead complete meeting reads and canonical source evidence; no new
   organization-wide history scan. Compare at most five existing leads, including a
   reschedule and an away/back case where evidence is available.
3. **Coordinated projection/consumer migration.** Migrate technical fences to the
   genuine owner event/assignment state before repurposing a shared field. The existing
   worker must retain correct assignment tracking; a single agreed writer owns each
   business field. Update dashboard labels/source metadata explicitly. The SMS session
   owns its shared files. No SMS-rest hold is cleared.
4. **QA admission amendment (milestone 2).** Freeze original assignment and first-call
   evidence separately. Version the release trigger to `first_closer_call_30_days`.
   Compare the latest root/occurrence/scheduled start/revision before every action.
   Old assignment-clock previews cannot authorize the new policy. Rerun admission,
   race/replay and recovery proof using the new clock before live acceptance.
5. **Approved cutover.** Prepare exact field before/after values and release impact
   for a bounded allowlist. Production date writes, field creation/rename, worker
   configuration and deployment require approval of that concrete packet. No blanket
   field backfill or release-backlog intake is implied.

Milestone 0's deployment inventory and historical milestone 1/2 test evidence remain
useful at their recorded assignment-clock versions. Their clock-specific acceptance
must be revalidated before this changed workflow can activate. Milestone 3 stays inactive.

## Dashboard and historical data

Preserve original assignment facts in `source_refs.ownerTransferAge` and the operational
control state. A new business age should carry a distinct model/version and provenance.
The dashboard's existing valuation buckets and pooled close-rate fractions use an
assignment-age contract. Do not silently relabel those figures as a first-call model
or change forecast math; explicitly scope any requested dashboard/model update.

Existing first-call dates must come from existing source evidence. A newly computed or
backfilled projection's write time is never the first-call date or a new-release trigger.
Older `scheduled_start + 30 days` triggers remain backlog and cannot enter a new-release
pilot because a field was corrected today. Unknown history stays unknown. Derived or
CRM date corrections, if later approved, remain separate from the immutable ledger,
which is never mutated or backfilled.

## Verification plan

After the design decisions, cover: assignment before booking/call; booking before formal
assignment; date exactly before/at/after 30 days; future start; same-ID reschedule;
replacement-ID reschedule with/without proof; multiple reschedules; unrelated follow-up;
lead-wide older call by another closer; away/back to the same closer; no booked call;
no-show; canceled first call waits with no release from its old date; verified replacement
sets a new scheduled-date anchor; unrelated follow-up cancellation preserves the first-call
anchor; duplicate/
conflicting source records; late reschedule before/between admission actions; won/other
active/future-meeting protection; old-preview rejection; original-closer/dual-clock
capture; zero-write replay; SMS generation-fence compatibility; and no backlog admission.

The initial investigation was design-only. The subsequent V1 date-preview implementation
has 191 passing regression tests, type check/build and a bounded five-lead read-only proof;
see `../first-call/validation.json`. No production field, worker configuration, schedule,
hold or ledger was changed. Replacement-ID source integration and production first-call
identity retention/admission race proof remain open.

## Rollback

Pause new admissions first. Retain both clock facts, source identities, original closer
and all holds. Disable the new projection through its approved writer configuration;
never restore an old whole-lead image over newer ownership or appointments. Returning
release logic to the assignment rule requires an explicit business decision, since it
would contradict the new scheduled-call requirement. No automatic fallback is allowed.

## Sources inspected

- Original lead-release plan: `docs/designs/lane1-to-lane2-lead-release-implementation-plan-2026-10-20.md` in SteelTrap.
- Owner worker: `services/steeltrap-gateway/src/ownership/ownerSinceWorker.ts`, `closeOwnerClient.ts`, `ownerSinceRepository.ts` and `docs/operations/close-current-owner-since.md` in the existing `close-owner-since/SteelTrapAuditLog` worktree at `01024fa90`.
- CRM: `update_field.py`, `update_sales_cycle.py`, `release/src/release/releasePolicy.ts`; SMS owner's `workflow_holds.py` and `sms_rest_policy.py` inspected read-only.
- Dashboard: `dashboard/lib/lead-transfer-valuation.ts`, `dashboard/lib/lakebase/lead-transfer-query.ts`, `databricks/notebooks/leads_pipeline_current_refresh.py`.
- Meeting identity prior art: `databricks/notebooks/lane2_meeting_evidence.py` in the owner-since worktree; Lane 1 scorecard first-call contracts in the primary SteelTrap checkout. These are source references, not claims of certified adapter coverage for this clock.
