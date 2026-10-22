# Approved initial release pool — October 22, 2026

**Later handoff amendment:** the user chose Dom Ellis as a temporary holding owner
and `Released - [Original Closer]` as the visible Lead Batch label. See the
[current exact two-field preview](dom-staging-cleanup-preview-2026-10-22.md).
The remaining QA-admission requirements below apply to later QA rollout, not this
temporary staging step. Original pool/evidence counts remain unchanged.

The user explicitly approved adding the exact 856 historically classified leads to
the proposed initial release pool. The merged pool is **3,900 unique leads**:
3,044 previously screened candidates plus 856 additions, with zero overlap.
All **1,277 previously excluded leads** remain excluded, including Tom Schoener
under Scott Seymour. The original 5,177-lead cohort now has no unclassified pool
membership. This closes list classification, not production admission acceptance.

## Evidence basis

| Basis | Leads |
| --- | ---: |
| First scheduled meeting including canceled bookings | 1,734 |
| Verified continuous ownership, no first booking | 1,310 |
| User-approved historical owner observation for this initial wave | 856 |
| Total proposed releases to Osheana Mitchell | **3,900** |

The exact 856 match the earlier unresolved cohort, historical classifications and
fresh protection recheck. Their current owners match the historical observations;
none had an upcoming meeting, future task or manual exclusion at the October 22,
3:29 p.m. Pacific recheck. Their first matching owner observations are 131–188 days
old. The earlier 3,044 retain their 3:01 p.m. protection snapshot.

Historical observations remain observations. The original assignment dates are
unknown; no assignment event, Owned Since date or Lakebase ownership proof was
invented. The additions explicitly carry this one-time user-approved basis, with
null assignment/clock anchors and preserved historical provenance. Earlier source
evidence and reports are unchanged. Their original unresolved counts remain valid
historical snapshots; the new pool is an inclusion overlay.

## Saved proposed pool

Private evidence directory (ignored by Git because it contains CRM identities):
`release/evidence/approved-initial-pool-3900-20261022/`.

- `candidates.json` and `candidates.csv`: exact merged 3,900-lead list.
- `added-856.json`: exact authorized additions and observation provenance.
- `preview.html`: searchable local read-only list; not published.
- `authorization.json`: scope of the user's pool-inclusion instruction.
- `summary.json`, `validation.json`, `manifest.json`: counts, checks and SHA-256 hashes.

The local assembly script validates exact scope, source hashes, owner matches,
protections, duplicates and exclusion preservation. It has no network calls or
production apply mode. Reproduce using a **new** evidence directory:

```sh
python3 release/audit/assemble_approved_initial_pool.py --output release/evidence/approved-initial-pool-NEW
```

## What remains before actual release

1. Prepare the concrete per-lead handoff packet: preserve original closer, append
   the persistent release marker without replacing existing Lead Batch text,
   establish QA hold, and show exact proposed ownership/status changes to Osheana.
2. Verify durable hold/journal installation and protection from competing assigners.
   Existing SMS-rest holds must remain intact. Deployed compatibility remains
   uncertified; this local pool does not resolve the Railway/integration gate.
3. Resolve applicable QA deadline/calendar, absence coverage, source mapping and
   exception gates for the proposed handoff. Osheana's identity is already resolved.
   Do not invent qualification criteria or add these as initial-wave pool exclusions.
4. Refresh current owner, upcoming meeting/task and manual-exclusion protections
   immediately before approved execution; the saved API snapshots are not atomic.
5. Obtain approval for the exact production handoff packet, then perform the
   controlled admission/readback/replay proof required to close milestone 2.

The separate unapproved date-correction packet remains unapplied; it is not part
of pool assembly. Recurring clock deployment, later QA routing/timers, education,
compensation, Avoma and reporting remain separate tracked work. Milestone 3 has
not advanced. **Zero CRM writes, release activation or ledger mutations** occurred.
