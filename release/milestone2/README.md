# Milestone 2 — QA admission implementation

**Pending clock implementation amendment (October 21):** Joe’s rule now uses the scheduled date of the first closer call, moving with its reschedules and restarting for each ownership stint. If that call is canceled without a replacement, the clock remains unset until a verified replacement is booked; its scheduled date becomes the anchor. The implementation below uses the earlier assignment clock and must not activate until amended and revalidated. See [clock design](../designs/first-scheduled-closer-call-clock-2026-10-21.md).

**Built and tested locally. Milestone 2 acceptance remains open; production writes,
activation and deployment are OFF. Milestone 3 has not advanced.**

The source plan closes milestone 2 only after a controlled lead completes QA admission
with independent production readback and duplicate/concurrent-retry proof. The user
has authorized implementation, while reserving production writes for approval of a
concrete preview. No production admission or migration was attempted.

## Implemented

| Requirement | Implementation and proof |
| --- | --- |
| Original closer before transfer | PostgreSQL episode commits original closer, genuine owner interval/event, explicit target, both source values, represented person and approved plan before any Close mutation. |
| Persistent release tag and QA hold | Append permanent `[STL1 lane1_release <releaseId>]` and temporary `[STH1 qa <releaseId>]` to existing Lead Batch text. Preserve every existing character/other marker. A durable `qa` hold commits before the first Close write. |
| Coordinated changes | At most three ordered Close PUTs: marker projection; explicitly identified non-won target → Lost/QA owner; lead → Lost/QA owner. Every action has a committed intent, fresh protection checks and independent readback. Known blocked/won leads receive no proposed changes. |
| Shared assigner protection | Replace the SQLite bridge with the shared owner's hash-pinned `PostgresStore`, fixed company/org tenant and exact common session advisory lock. A real shared guard in another process waits for the fence, then rejects its write on the durable QA hold. No shared files were edited. |
| Five business days | Approved America/Chicago calendar is mandatory. Journal actual admission start separately from preview time and confirmation time. If the actual start would change the approved deadline, reject and refresh the preview. Pending/recovery episodes do not authorize downstream timers. |
| Shared acquisition/origin | Preserve Lead Source - Company, including null. Freeze existing Entry Source independently: all Webinar origins, including external/WWWS → Anthony; explicit other known origins → Mike. Missing/invalid/conflicting origin stays held; neither field is rewritten. |
| Freshness and ownership | Exact-lead read-only worker proof, scan checkpoint and current roster; hold while that lead has unfinished/error ownership-worker control state. Recheck that configured QA is active. Do not apply SMS's active-closer exclusion to releases. |
| Limits and replay | Stable pilot ID owns both admission and Close-write budgets across policy versions. Pending/recovery cases consume the admission budget; uncertain writes consume the write budget. Exact approved digest, bounded allowlist, cutoff, freshness and activation receipts are required. Completed replay performs zero provider writes. |
| Recovery and operator list | Read-only exact-episode inspection and bounded QA worklist include pending/recovery records before they appear in the owner-based Close queue. No automatic retry, stale rollback, hold removal or expiry-clear operation exists. |
| Production composition | Exact-lead runtime reader, storage preflight, coordinated read-only preview and explicit admission entry point. Storage preflight never installs schemas or grants. Every required writer must have current deployment/quiescence evidence. |

`qaRuntime.ts` composes existing credentials/control state with the restored paginated
reader and the admission coordinator. No production CLI, schedule or automatic
activation was added. `policy.example.json` and `activation.example.json` are
nonexecutable configuration templates: staffing, policy, cutoff, cohort and deployment
receipts remain unresolved.

## Local verification

**145 tests passed across 10 files; zero failed or skipped.** TypeScript checking,
emitted build and Python compilation passed. See `validation.json` for exact source,
module, report and evidence hashes.

The fixture is the private local PostgreSQL Unix socket under
`/private/tmp/lane1-qa-pg-20261021`, database `postgres`, port 55439, with TCP listening
disabled. It cannot fall back to production credentials. The shared module is pinned
to candidate SHA-256:

`c7675f84311df8b66431219979674391a31d49a75950a1f3b015853150db18d9`

Tests exercise the actual shared PostgreSQL store/fence, QA journal, coordinator and
Close adapter with simulated Close responses. They prove:

- Original closer is committed before provider writes; original text/source and
  persistent tag survive transfer.
- Concurrent complete admission attempts and subsequent replay issue only three PUTs.
- A new future meeting, a newly won target or timeout after a provider-side change
  stops the episode, retains the durable hold and original closer, and refuses replay.
- The actual competing shared guard cannot assign a held lead. SMS-rest remains intact,
  including an expired due date; QA exposes no SMS hold removal operation.
- Changed module/tenant, lost IPC process, unknown shared-writer intent, stale scanner,
  inactive QA, roster drift and source conflicts fail closed.
- Read-only recovery/worklist, actual entry time, cutoff crossing, stable pilot limits,
  schema version, TLS and tenant preflight checks behave as required.

The local database runs under the fixture's existing owner, so it does not certify the
production runtime role's grants or RLS enforcement. Candidate DDL includes forced
company/org RLS; production role behavior must be verified through the approved
migration/readback path. No production account was created.

## Bounded read-only preview

Private evidence, ignored by Git because it contains CRM identities:

- `../evidence/milestone2-live-20261021/raw.json`
- `../evidence/milestone2-review-20261021-final-v2/preview.html`
- `../evidence/milestone2-review-20261021-final-v2/preview.json`
- `../evidence/milestone2-review-20261021-final-v2/manifest.json`
- `../evidence/milestone2-storage-20261021/storage.json`
- `../evidence/milestone2-accepted-code-tests.json`

Five current owner intervals nearest 30 days were read with **28 Close GETs**, a
TLS-verified repeatable-read/read-only transaction, and exact-lead operational queue
checks. No provider event history or immutable audit ledger was queried. Headline
results: **3 blocked, 2 unknown; 0 eligible/executable admissions**. One blocked record
has protected won evidence; it receives zero proposed changes. All acquisition values
are null; observed Entry Sources are Website-Apply/Rep-Outbound and therefore map to
Mike without changing acquisition source. Webinar/Anthony cases are covered by fixtures.

The two unknown records show diagnostic before/after field mappings and original-closer
capture. Missing QA identity means final owner values cannot be supplied; no calendar
means no deadline can be proposed. These are **not executable approval packets**.
No launch cutoff, pilot cohort or backlog admission was invented.

**Exact proposed production changes: `[]`. Actual production writes: zero.**

The fresh storage preflight at **2026-10-21 17:14:02 UTC** verified database
`databricks_postgres`, existing role `st_gateway_writer`, TLS, read-only mode and
repeatable-read isolation. Both new control schemas are absent. No DDL or grants ran.

## Remaining acceptance gates

| Gate | Required next evidence |
| --- | --- |
| QA assignee and absence coverage | User designated Osheana Mitchell on October 21; matching active company/Close identity verified in `qa-assignee.json`. Absence coverage remains unresolved. |
| Calendar | Approve Chicago holidays, entry-day counting and daily cutoff. No fixture calendar becomes a production default. |
| Joe's exceptions | Written policy or written pilot-case decision plus a trusted evidence adapter. Reason/end-date, 14-day maximum and one extension remain unapproved proposals. |
| Owner/manual-event evidence | Approve measurable scan/preview freshness limits. Early Lost also requires trusted human actor/event/time in the current owner's interval. |
| Tag and pilot | Review existing Lead Batch marker mapping, then approve a fresh new-release cutoff, explicit allowlist, stable pilot identity, maximum admissions/Close writes and exact changes. Backlog stays excluded. |
| Durable installation | Review `../sql/001_qa_journal.sql`, `../sql/002_qa_runtime_grants.sql` and the SMS owner's separate shared-store DDL through the existing authorized migration path. Verify existing-role permissions and forced RLS after installation. |
| Writer coordination | Final shared module is still provisional. Deploy/review guards or explicitly quiesce every required writer, using the same tenant fence/store, then pin the final revision. Current local hooks do not certify deployed services. |
| Controlled live proof | After approval: one allowed new release, independent Close/journal/hold readback, concurrent/duplicate zero-action proof and recovery checks. Only then close milestone 2. |

`writer-readiness.json` records read-only candidate observations. In particular,
`no_show_recovery.py` and `outcome_sync.py` have no direct hook observed. Assigner
candidates use `lane2_state` transitively; VP terminal owner-clearing is removed in its
candidate. The candidate HOT transport has a guard, but adoption by the deployed
hourly service is unproved. External sales dispatch and ordinary dial lists still
require deployment evidence. The other session owns those changes. Marketing email/
invitation behavior and the HOT schedule were not changed here.

## Pause, inspect and resume

Withhold/disable admission authorization to pause new admissions. Leave journal rows,
QA/SMS holds, release markers and pending deadlines intact. Use `inspectQaEpisode` for
one exact release and `readQaWorklist` for a bounded designated-QA list. Inspection
proposes zero actions and never clears a hold. A failed/pending episode requires an
operator-reviewed reconciliation; there is no blind resume or stale rollback. An
expired hold is due for review and is never automatically cleared.

Any later booking must exclude the captured original closer. Milestone 3 routing and
timers, credit/cash, Avoma/reports and the written qualified-ready criteria remain
outside this implementation and inactive.

## Reproduce

With the private local PostgreSQL fixture running:

```sh
QA_TEST_PG_SOCKET=/private/tmp/lane1-qa-pg-20261021/socket \
QA_SHARED_HOLD_MODULE='/Users/dellis2/Desktop/Repos/Stephen Close/.worktrees/anthony-sms-90day-rest/workflow_holds.py' \
QA_SHARED_HOLD_SHA256=c7675f84311df8b66431219979674391a31d49a75950a1f3b015853150db18d9 \
npm test
npm run check
npm run build
python3 -m py_compile shared_hold_bridge.py read_qa_sample.py
```

Render saved evidence without network or credentials:

```sh
npm run preview -- --input evidence/milestone2-live-20261021/raw.json --output evidence/new-qa-review
```

`milestone2/read_storage.mjs --env-file <existing-env-file> --output <new-directory>`
is a read-only preflight after building. It has no install/apply option. The ordinary
read-only QA preview intentionally retains `shared_hold_read_unknown` while the shared
store is absent; it never creates an empty substitute store.
