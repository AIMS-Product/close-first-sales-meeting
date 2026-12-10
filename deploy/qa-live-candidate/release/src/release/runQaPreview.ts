import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { fieldValue } from '../ownership/ownerSincePolicy.js'
import { evaluateRelease, type ReleaseSnapshot } from './releasePolicy.js'
import { planAdmission, RELEASE_TAG, type AdmissionPolicy, type AdmissionSnapshot } from './qaAdmission.js'
import { readQaSources } from './qaSource.js'
import { compareBoundedEvidence } from './boundedReleasePreview.js'
import { qaQueueQuery } from './qaQueue.js'

const LEGACY_WON = 'stat_ZA4DFlp3JeGCpqLVoQxIEGfd3WNxAqdM5RrHQrzrpm6'
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const escape = (value: unknown) => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

/** Offline renderer consumes bounded read evidence. There is no apply flag or writer import. */
export async function runQaPreview(args: string[]): Promise<void> {
  const values = parseArgs({ args, strict: true, options: { input: { type: 'string' }, output: { type: 'string' } } }).values
  if (!values.input || !values.output) throw new Error('input_and_output_required')
  const input = await readFile(resolve(values.input), 'utf8')
  const raw = JSON.parse(input)
  compareBoundedEvidence(raw)
  if (!Array.isArray(raw.rows) || raw.rows.length > 5 || raw.closeMutationRequests !== 0 || raw.databaseDataWrites !== 0 ||
      raw.historyRequests !== 0 || raw.databaseIdentity.read_only !== 'on') throw new Error('bounded_readonly_evidence_required')
  const findLost = (rows: any[]) => rows.filter(row =>
    String(row.label ?? row.name).replace(/[^\p{L}\p{N} ]/gu, '').trim().toLowerCase() === 'lost')
  const leadLost = findLost(raw.statuses.lead)
  const oppLost = findLost(raw.statuses.opportunity).filter((row: any) => row.pipeline_id === 'pipe_78hyBUVS7IKikGEmstObu1')
  if (leadLost.length !== 1 || oppLost.length !== 1) throw new Error('lost_status_mapping_requires_review')
  const policy: AdmissionPolicy = {
    companyId: raw.companyId, version: 'qa-admission-preview-20261021', pilotId: null,
    eligibility: { organizationId: raw.organizationId, closerIds: raw.closerIds,
      pipelineId: 'pipe_78hyBUVS7IKikGEmstObu1', lostStatusId: leadLost[0].id,
      protectedStatusIds: raw.statuses.lead.filter((row: any) => /do not contact|closed.*won|\bstop\b/i.test(String(row.label ?? row.name))).map((row: any) => row.id),
      exceptionPolicyConfirmed: false, pilotCutoff: null },
    qaRepId: null, qaStaffingApproval: null, calendarApproval: null, exceptionApproval: null,
    sourceFieldId: raw.fields.source, originFieldId: raw.fields.origin ?? null,
    sourceApproval: 'User 2026-10-21: All webinar-origin leads; milestone0/field-manifest.json',
    releaseTagFieldId: raw.fields.batch, releaseTagFieldApproval: null, ownerFieldId: raw.fields.owner,
    targetLostStatusId: oppLost[0].id, sharedHoldRevision: 'v1-local-candidate', writerCoordinationReceipt: null,
    pilotLeadIds: [], maximumAdmissions: 1, maximumCloseWrites: 3, maximumPlanAgeMs: null, maximumOwnershipScanAgeMs: null,
  }
  const results = raw.rows.map((row: any) => {
    const owner = fieldValue(row.lead, raw.fields.owner)
    const since = fieldValue(row.lead, raw.fields.since)
    const batch = fieldValue(row.lead, raw.fields.batch)
    const release: ReleaseSnapshot = {
      leadId: row.lead.id, ownerId: typeof owner === 'string' ? owner : null,
      sinceAt: typeof since === 'string' ? since : null, createdAt: row.lead.date_created, statusId: row.lead.status_id,
      ownershipProof: { ownerId: row.proof.owner_id, sinceAt: new Date(row.proof.since_at).toISOString(),
        eventId: row.proof.event_id, verifiedAt: row.proof.verified_at ? new Date(row.proof.verified_at).toISOString() : null },
      deals: row.deals.map((deal: any) => {
        const definition = raw.statuses.opportunity.find((status: any) => status.id === deal.status_id)
        return { id: deal.id, leadId: deal.lead_id, ownerId: deal.user_id, pipelineId: deal.pipeline_id,
          statusType: deal.status_id === LEGACY_WON ? 'won' : definition?.type === deal.status_type ? deal.status_type : 'unknown' }
      }),
      meetings: row.meetings.map((meeting: any) => ({ id: meeting.id, leadId: meeting.lead_id,
        startsAt: meeting.starts_at, endsAt: meeting.ends_at, status: meeting.status, source: meeting.source ?? null })),
      dealsComplete: true, meetingsComplete: true, stable: JSON.stringify(row.lead) === JSON.stringify(row.fresh),
      manualLost: { state: row.lead.status_id === policy.eligibility.lostStatusId ? 'unverified' : 'none' },
      exception: { state: 'unknown' }, existingOverride: Boolean(fieldValue(row.lead, raw.fields.override)),
      readErrors: typeof row.proof.ownership_unfinished !== 'boolean' ? ['ownership_queue_evidence_unknown'] :
        row.proof.ownership_unfinished ? ['ownership_worker_pending_or_error'] : [],
    }
    const eligibility = evaluateRelease(release, policy.eligibility, row.capturedAt)
    const snapshot: AdmissionSnapshot = { release, organizationId: row.lead.organization_id,
      leadRevision: row.lead.date_updated, capturedAt: row.capturedAt,
      ...readQaSources(row.lead, raw.fields.source, raw.fields.origin ?? ''),
      ownershipScanAt: raw.ownershipScanAt ? new Date(raw.ownershipScanAt).toISOString() : null,
      releaseTag: String(batch ?? '').includes('[STL1 lane1_release ') ? RELEASE_TAG : null,
      batchValue: typeof batch === 'string' ? batch : null, holds: null,
      targetStatusId: row.deals.find((deal: any) => deal.id === eligibility.targetDealId)?.status_id ?? null }
    return { eligibility, proposal: planAdmission(snapshot, policy, row.capturedAt) }
  })
  const summary = { mode: 'read_only_gated_proposal', sampled: results.length,
    executableAdmissions: results.filter((row: any) => row.proposal.executable).length,
    closeMutationRequests: 0, databaseDataWrites: 0, historyRequests: 0, productionActivation: false,
    pilotCutoff: null, approvedPilotAllowlist: [], backlogAdmission: false, proposedProductionChanges: [],
    qaQueue: policy.qaRepId ? qaQueueQuery(policy.qaRepId) : null,
    inputSha256: sha(input), gates: [...new Set(results.flatMap((row: any) => row.proposal.gates))],
    sourceValues: [...new Set(results.map((row: any) => row.proposal.sourceValue))],
    originValues: [...new Set(results.map((row: any) => row.proposal.originValue))],
    representedPeople: [...new Set(results.map((row: any) => row.proposal.representedPerson))],
    decisionCounts: Object.fromEntries(['eligible','blocked','unknown'].map(decision=>[decision,results.filter((row:any)=>row.eligibility.decision===decision).length])),
    note: 'Existing near-30-day records are diagnostic only; no backlog or current record is admitted.' }
  if (summary.executableAdmissions !== 0) throw new Error('unapproved_preview_became_executable')
  const output = resolve(values.output)
  await mkdir(output, { recursive: false, mode: 0o700 })
  const html = `<!doctype html><meta charset="utf-8"><title>QA admission preview</title>
    <style>body{font:16px system-ui;max-width:1100px;margin:40px auto;padding:20px;color:#152536}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f1f5f9;padding:16px}section{border-top:1px solid #cbd5e1;padding-top:20px}li{margin:8px 0}</style>
    <h1>Milestone 2 — Lane 1 → QA admission preview</h1><p>October 21, 2026 · ${results.length} current records · <b>0 executable admissions; 0 production writes.</b></p>
    <p>Original closer/source enter the durable journal before a QA hold and any Close changes. Lead Batch retains its existing text and receives permanent STL1 and temporary STH1 QA markers. The explicitly selected opportunity becomes Lost and is assigned to QA; then the lead becomes Lost and is assigned to QA. The actual admission start is journaled under the shared PostgreSQL fence. Five Central business days requires an approved calendar; a crossed deadline boundary requires a fresh preview. Every step rechecks all meetings and deals; uncertain writes retain the hold for recovery.</p>
    <h2>Activation gates</h2><ul>${summary.gates.map(gate => `<li>${escape(gate)}</li>`).join('')}</ul>
    <p>Missing QA identity means no owner assignment can be finalized. Missing calendar means no deadline is proposed. Joe's exception policy, pilot cutoff/allowlist, approved freshness/action limits, durable deployment and all writer acknowledgements need resolution. The user-approved source rule is Webinar Entry Source → Anthony (including external/WWWS); explicit other origins → Mike. Acquisition channel remains unchanged. Tier/registration work remains in milestone 3. Pending, failed or merely tagged releases confer no booking-credit override.</p>
    ${results.map((row: any) => `<section><h2>${escape(row.proposal.leadId)}</h2><p>Decision: ${escape(row.eligibility.decision)} · Trigger: ${escape(row.eligibility.triggerAt)} · Acquisition: ${escape(row.proposal.sourceValue)} · Entry Source: ${escape(row.proposal.originValue)} · On behalf of: ${escape(row.proposal.representedPerson)}</p><p>Original closer captured: ${escape(row.proposal.originalCloserId)}. Target deal: ${escape(row.proposal.targetDealId || 'unresolved')}.</p><p>Gated field proposals below are diagnostic, and are not an apply packet:</p><pre>${escape(JSON.stringify(row.proposal.changes, null, 2))}</pre><p>${escape(row.proposal.gates.join('; '))}</p></section>`).join('')}
    <h2>Milestone boundary</h2><p>This is a bounded diagnostic preview with zero approved production changes. Original-closer capture, source snapshots, persistent release/QA markers, ordered target/lead writes, a PostgreSQL hold and the deadline are implemented locally. Staffing, calendar, exception, migration/grant, writer-deployment and pilot approvals remain required. No production admission/readback has been certified. Milestone 3 and later remain inactive; qualified-ready logic is unbuilt.</p>`
  await writeFile(resolve(output, 'preview.html'), html, { mode: 0o600, flag: 'wx' })
  const previewJson = JSON.stringify({ summary, policy, results }, null, 2)
  await writeFile(resolve(output, 'preview.json'), previewJson, { mode: 0o600, flag: 'wx' })
  await writeFile(resolve(output, 'manifest.json'), JSON.stringify({ summary, htmlSha256: sha(html), previewSha256: sha(previewJson), inputSha256: sha(input) }, null, 2), { mode: 0o600, flag: 'wx' })
  console.log(JSON.stringify(summary))
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  runQaPreview(process.argv.slice(2)).catch(error => { console.error(error instanceof Error ? error.message : 'preview_failed'); process.exitCode = 1 })
