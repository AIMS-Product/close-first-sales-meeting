# Milestone 0 — deployment inventory and shared contracts

October 21, 2026. This is the contract/inventory milestone only. No eligibility scan,
QA admission, routing, registration, deployment, schedule or production schema change
was executed. Milestones 1–7 were not advanced by this work.

## Closure checklist

| Milestone 0 deliverable | Evidence and result |
| --- | --- |
| Actual execution paths and versions | Read current GitHub main `ca923740142adecc08f24a073f7588edc8fd8c4b`, 30 workflow states, 32 selected source/workflow paths, all 17 relevant live cron definitions, the latest local runtime checkout and three Railway services. Source files were read at that pinned revision. |
| Field/write-owner map | `field-manifest.json` and `writer-map.json`; current types/choices checked from existing field definitions. No new Close field is needed for this contract. |
| Ownership clock evidence | Existing deployed owner-since worker, existing forced-RLS control tables and single scan checkpoint verified. Reused the prior five-record ownership evidence and completed backfill; no event-history audit or backfill was repeated. |
| Durable-store decision and permission boundary | Existing managed Lakebase PostgreSQL, `crm_workflow_control` shared holds, separate `crm_release` journal. Existing `st_gateway_writer` has operational DML rights but no CREATE privilege. Schema creation and scoped grants require the existing authorized migration path after approval. |
| Shared hold/marker contract | The SMS owner's `WORKFLOW_HOLDS.md` multi-host amendment selects PostgreSQL and the common tenant lock; it explicitly preserves the permanent STL1 release marker. SQLite is local simulation only. |
| Shared source contract | Preserve existing acquisition channel and existing derived Entry Source. User confirmed **all webinar-origin leads, including WWWS/external**, use Anthony. Verified Entry Source `Webinar` matches that grouping; other explicitly verified source choices use Mike. Missing/conflicting origin holds. |
| Tier, registration and downstream seams | Existing code/document references identified below. Missing production receipt/intake/credit/report definitions are named later-milestone gates, not invented integrations. |
| Configurable policy manifest | `contract.json` records confirmed rules, selected runtime/store/fence, and explicit unset values with owners below. All production switches remain off. |

This checklist separates completion of the inventory/contracts from later integration
and production acceptance. It does not certify current writers as hold-aware or the
existing QA prototype as compatible with the selected production store.

## What is actually running or invocable

The local runner uses fresh GitHub `main` checkouts, not the developer worktree. Its
latest captured CRM checkout matches the pinned main revision. Recent per-job logs
establish invocation of owner sync, opportunity-to-lead status sync, state reconciliation
and legacy reassignment/lost/sales-lane paths. Log presence alone does not prove success
or mutations. The scraper/setter/TLG assigners are excluded from broad local runs but
remain explicitly invocable. Their absence from recent logs is not proof of retirement.

All 17 matching cron-job.org jobs are **disabled** in the live read. Several GitHub
workflows are active manual-dispatch surfaces; their schedule blocks are commented or
absent. The opportunity-to-lead status workflow is disabled on GitHub while its local
runner invocation remains present. Do not interpret a catalog's stale enabled flag or
GitHub workflow's active state as a running cron schedule. Do not reactivate any path.

The separate Railway production project has:

| Service | Observed identity | Role |
| --- | --- | --- |
| `ma-gateway` | Deployment `52662f15-33cf-464e-bcca-e2817f9122e1`, image `sha256:32806efccb4944ce71921f6e0ac0fbf6c0e18dfdf27bed4368ecc2cc22a10f4f` | Provider ingestion and owner-change enqueue. |
| `close-owner-since-worker` | Deployment `0f48aa2a-5720-4384-9b5f-451f04ece144`, image `sha256:1d9c704f77b391786bd9a698289b724cceceba8de411da516fea3e282deac21c` | Genuine Current Owner Since tracking. Preserve it across QA transfers. |
| `close-status-maintenance-worker` | Deployment `0e4c04d7-546c-4064-902e-61a026fb9b15`, source `d780d08116c5fd3da0b6585e0d7bda6a1e029ede` | Hourly `17 * * * *` HOT/status maintenance, one replica, separate ready `/data` volume. Preserve it. |

Observed deployment identities and instance states are capture-time facts, not continuous
health certification. No configuration, environment value or service was changed.

None of the selected published CRM sources has a shared workflow-hold hook. The SMS
session is implementing candidates in its separate worktree. Production adoption or
explicit coordinated quiescence of every relevant writer is a milestone 2 activation
gate. Source-level absence was verified; it is not a claim that manual/provider writes
can participate in an application lock. Those races still require live rechecks and
recovery instead of stale rollback.

## Selected production storage and serialization

Local processes and separate Railway services cannot share one SQLite/file lock.
Use the existing managed PostgreSQL control connection with the shared owner's
`PostgresStore`. The common pilot fence is a session advisory lock:

```sql
SELECT pg_advisory_lock(hashtextextended($1,0));
-- $1 = company_id + '/' + organization_id
```

This intentionally serializes the pilot organization across hosts. Every participating
writer uses that exact key and holds it through fresh reads, intent persistence, provider
writes and readback. Intents autocommit before provider calls. Expiry does not clear a
hold. Only the exact workflow/token may be released following acknowledged handoff.
QA never clears SMS-rest. Original batch text and permanent
`[STL1 lane1_release <releaseId>]` remain intact.

The existing connection was verified with TLS certificate/hostname validation and a
forced repeatable-read/read-only transaction. Existing ownership tables have forced
RLS and the runtime role can SELECT/INSERT/UPDATE them. The new schemas are absent;
the runtime role cannot create them. Permission metadata does not authorize DDL or
prove permissions on future tables. The shared schema's migration, tenant binding,
table/sequence grants and the separate QA journal schema require concrete review before
installation. No account or secret is requested, and no migration/grant ran.

The preliminary QA bridge currently imports SQLite `Store`. Its previous local tests
are retained evidence, but **it cannot be activated in production under this decision**.
Replace that bridge with the agreed PostgreSQL fence in milestone 2, pin the final
shared module revision, then repeat the integration/race/replay proof. No such adapter
implementation was started during milestone 0.

Current Owner Since continues to be maintained by the existing worker. A QA hold must
not disable genuine ownership-clock updates. Source freshness limits must be agreed
before activation; a single observed scan checkpoint is not an invented freshness SLA.

## Source and field contract

Keep `Lead Source - Company` as the existing acquisition-channel field. Its choices
contain channels such as Facebook Ads/Instagram/Other and do not identify webinar
origin. Freeze its actual value, including null, without rewriting it.

Read and freeze existing `Entry Source`, which `lane2_state.py` derives from Handraiser
and Funnel Name. The verified choices are `Lead-Magnet`, `List-Swap-Ingest`, `Q&A`,
`Reactivation-Email`, `Reactivation-SMS`, `Rep-Outbound`, `Typeform`, `VM-Drop`, `Webinar`,
and `Website-Apply`. User-approved representation is Anthony for all verified `Webinar`
origin, including WWWS/external webinars; Mike for another explicitly verified choice.
Missing, invalid or conflicting origin is held, never defaulted to Mike. Missing
acquisition channel remains missing evidence and does not erase verified origin.

This reads two existing fields for their separate meanings; no new acquisition field,
choice value, source writer or historical source repair is created. Both values must be
preserved in the release/call evidence. Changes while claiming admission stop the action.

Lead Batch remains a text field with composable markers. Original closer/source belong
in the durable release journal before owner changes. The admission code must not hand
write Entry Source, Owner Team, Sales Team Lane or Current Owner Since.

## Later integration gates and owners

| Gate | Owner / exact next action | Required before |
| --- | --- | --- |
| Source/clock/deal/calendar coverage | This release session: validate the planner against the selected manifest, current ownership evidence and complete native reads; keep unknowns explicit. | Milestone 1 acceptance |
| QA identity and coverage | Anthony confirms named QA rep, absence coverage and webinar follow-up owner. | Milestone 2 admission / milestone 3 education |
| QA calendar and operating limits | Joe/Anthony confirm holiday policy, entry-day counting, cutoff, source-age/action-latency limits, proposal lifetime and capacity. Five business days in America/Chicago is confirmed. | Milestone 2 admission |
| Exceptions | Joe supplies written exception policy/evidence. Reason/end-date field, 14-day maximum and one extension remain proposed, not approved defaults. | Applicable release acceptance/admission |
| Shared writer adoption | SMS/shared-writer session owns assigners, reconcilers, views and outbound exclusions; coordinate hourly maintenance owner and preserve its schedule. | Milestone 2 admission |
| Schema/grants and QA bridge | Shared owner supplies final reviewed migration/permissions; this release session adapts QA to PostgreSQL and proves durable/recovery behavior. | Milestone 2 admission |
| New-release cohort | User approves exact fresh changes, explicit cutoff/allowlist and maximum admissions. No old Lost events or overdue clocks enter the pilot. | Controlled milestone 2 admission |
| Tier intake | User/system owner confirms existing tier-to-rep policy and acknowledgement. Current Lane 2 assigner allocates by Recapture State; age-based Lead Tier tags do not establish that intake. The SMS session is already asking this question; no duplicate routing policy is chosen here. | Milestone 3 |
| Education registration | Jess/Stephen's marketing team identifies current GHL/Zapier/Zoom owner, next occurrence and confirmed registrant receipt. Existing docs describe form → GHL → Zapier/Zoom; live provider integration is not certified. | Milestone 3 |
| Legacy invitation fence | Jess/marketing confirms how the existing Anthony Thursday Q&A Lane 1/Ever Had Call invitation fence relates to released leads. Do not bypass it or treat an invitation tag as registration. | Milestone 3 |
| Booking credit | This release session maps all consumers. SteelTrap scheduled 720-hour NLB and separate MTD 60-day selection are distinct; release override requires verified release and distinct canonical booking/actor evidence. Qualification/show authority and actual collection attribution remain decisions. | Milestone 4 |
| Avoma/feedback | Dom confirms QA call/type mapping, taxonomy, report grain/week/recipients/delivery. Existing gateway Avoma and VOC seams are identified; no reporting definitions are invented. | Milestone 5 |
| Qualified-ready | Joe and Anthony provide written criteria before any classifier/decision logic is built. Eventual bookings exclude the original closer. | Milestone 6 |

## Evidence and validation

Private evidence under `../evidence/milestone0-20261021/` contains the sanitized inventory,
exact selected source files, read-only storage identity/permissions/checkpoint, and three
additional field-definition GETs. Credential values, HTTP authentication and cron request
headers/bodies were never persisted. Earlier five-lead evidence remains private and was
reused rather than re-audited.

`contract.json` pins evidence hashes; `writer-map.json` and `field-manifest.json` contain
the reviewable contract. Validation checks JSON structure, checksums, source identities,
and Python syntax. No feature tests were rerun or later-stage workflow code changed.
Production writes, job invocations, ledger writes, migrations and deployments: **zero**.
