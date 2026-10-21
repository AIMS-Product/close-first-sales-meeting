import { evaluateRelease, type ReleasePolicy } from './releasePolicy.js'
import { digest, ownershipScanFresh, type AdmissionPlan, type AdmissionPort, type AdmissionSnapshot, type Change } from './qaAdmission.js'
import type { SharedHoldBridge } from './sharedHoldBridge.js'
import { CloseReleaseReader } from './closeReleaseReader.js'

/** Validate expected intermediate states while preserving all unrelated protection reads. */
export function admissionProgressSafe(plan: AdmissionPlan, fresh: AdmissionSnapshot,
  policy: ReleasePolicy, completed: number): boolean {
  if (fresh.organizationId !== plan.organizationId || fresh.release.leadId !== plan.leadId ||
      fresh.sourceValue !== plan.sourceValue || fresh.originValue !== plan.originValue || fresh.sourceEvidenceIssues.length ||
      !ownershipScanFresh(fresh.ownershipScanAt, fresh.capturedAt, plan.maximumOwnershipScanAgeMs) ||
      !fresh.release.stable || fresh.holds === null ||
      fresh.holds.some(hold => hold.owner !== 'qa' || hold.reason !== plan.releaseId)) return false
  if (completed > 0 && fresh.holds.length !== 1) return false
  const expectedLead: Record<string, unknown> = {}
  let targetStatus = plan.initialSnapshot.targetStatusId
  let targetOwner = plan.originalCloserId
  for (const change of plan.changes) if (change.kind === 'lead') Object.assign(expectedLead, change.before)
  for (const change of plan.changes.slice(0, completed)) {
    if (change.kind === 'lead') Object.assign(expectedLead, change.after)
    else { targetStatus = String(change.after.status_id); targetOwner = String(change.after.user_id) }
  }
  const ownerChange = plan.changes.find(change => change.kind === 'lead' && Object.values(change.after).includes(plan.qaRepId))!
  const ownerKey = Object.keys(ownerChange.after).find(key => key.startsWith('custom.'))!
  const batchChange = plan.changes.find(change => change.kind === 'lead' && Object.values(change.after).some(value => String(value).includes('[STL1 ')))!
  const batchKey = Object.keys(batchChange.after)[0]
  if (fresh.release.ownerId !== expectedLead[ownerKey] || fresh.release.statusId !== expectedLead.status_id ||
      fresh.batchValue !== expectedLead[batchKey] || fresh.targetStatusId !== targetStatus) return false
  if (completed === 0 && fresh.leadRevision !== plan.expectedLeadRevision) return false
  const ownerChanged = fresh.release.ownerId === plan.qaRepId
  if (!ownerChanged && (fresh.release.sinceAt !== plan.originalOwnerSince ||
      fresh.release.ownershipProof?.eventId !== plan.ownerEventId ||
      fresh.release.ownershipProof.ownerId !== plan.originalCloserId)) return false
  const originalTarget = plan.initialSnapshot.release.deals.find(deal => deal.id === plan.targetDealId)
  const currentTarget = fresh.release.deals.find(deal => deal.id === plan.targetDealId)
  if (!originalTarget || !currentTarget || currentTarget.statusType === 'won' || currentTarget.statusType === 'unknown' ||
      currentTarget.ownerId !== targetOwner || currentTarget.pipelineId !== originalTarget.pipelineId) return false
  const result = evaluateRelease({ ...fresh.release, ownerId: plan.originalCloserId,
    sinceAt: plan.originalOwnerSince, statusId: plan.initialSnapshot.release.statusId,
    ownershipProof: plan.initialSnapshot.release.ownershipProof,
    manualLost: plan.initialSnapshot.release.manualLost,
    deals: fresh.release.deals.map(deal => deal.id === plan.targetDealId ? { ...deal, ownerId: originalTarget.ownerId,
      statusType: originalTarget.statusType } : deal),
  }, policy, fresh.capturedAt)
  return result.decision === 'eligible' && result.targetDealId === plan.targetDealId && result.pilot === 'new_release'
}

export class CoordinatedCloseAdmissionPort implements AdmissionPort {
  private schemaVerified = false
  private preparedCompleted = -1
  constructor(private readonly plan: AdmissionPlan, private readonly policy: ReleasePolicy,
    private readonly bridge: SharedHoldBridge, private readonly readFresh: () => Promise<AdmissionSnapshot>,
    private readonly apiKey: string, private readonly request: typeof fetch = fetch) {}
  async acquireQaHold(plan: AdmissionPlan, enteredAt: string): Promise<void> { await this.bridge.acquire(plan, enteredAt) }
  private async read(): Promise<AdmissionSnapshot> {
    const response = await this.bridge.command({ operation: 'read' })
    if (!Array.isArray(response.holds)) throw new Error('shared_holds_unknown')
    const snapshot = await this.readFresh()
    snapshot.holds = response.holds.map((hold: { workflow: string; token: string }) => ({ owner: hold.workflow, reason: hold.token }))
    return snapshot
  }
  async revalidate(plan: AdmissionPlan, completed: number): Promise<boolean> {
    this.preparedCompleted = -1
    if (!this.schemaVerified) { await this.verifySchema(); this.schemaVerified = true }
    const safe = plan.digest === this.plan.digest && admissionProgressSafe(plan, await this.read(), this.policy, completed)
    if (safe) this.preparedCompleted = completed
    return safe
  }
  private async verifySchema(): Promise<void> {
    const reader = new CloseReleaseReader(this.apiKey, this.plan.organizationId, this.request)
    const owner = this.plan.changes.find(change => change.kind === 'lead' && Object.values(change.after).includes(this.plan.qaRepId))!
    const ownerId = Object.keys(owner.after).find(key => key.startsWith('custom.'))!.slice(7)
    const batch = this.plan.changes.find(change => change.kind === 'lead' && Object.values(change.after).some(value => String(value).includes('[STL1 ')))!
    const batchId = Object.keys(batch.after)[0].slice(7)
    for (const [id, type] of [[ownerId, 'user'], [batchId, 'text'], [this.plan.sourceFieldId, 'choices'], [this.plan.originFieldId, 'choices']]) {
      const field = await reader.read(`/api/v1/custom_field/lead/${id}/`)
      if (field.organization_id !== this.plan.organizationId || field.id !== id || field.type !== type || field.accepts_multiple_values !== false)
        throw new Error('admission_field_schema_mismatch')
    }
    const statuses = await reader.read('/api/v1/status/opportunity/')
    const targetChange = this.plan.changes.find(change => change.kind === 'opportunity')!
    const target = (statuses.data as Record<string, unknown>[] | undefined)?.find(status => status.id === targetChange.after.status_id)
    if (!target || target.type !== 'lost' || target.pipeline_id !== this.policy.pipelineId || target.organization_id !== this.plan.organizationId)
      throw new Error('target_lost_status_schema_mismatch')
    const leadStatuses = await reader.read('/api/v1/status/lead/')
    const leadStatus = (leadStatuses.data as Record<string, unknown>[] | undefined)?.find(status => status.id === this.policy.lostStatusId)
    if (!leadStatus || leadStatus.organization_id !== this.plan.organizationId ||
        String(leadStatus.label).replace(/[^\p{L}\p{N} ]/gu, '').trim().toLowerCase() !== 'lost')
      throw new Error('lead_lost_status_schema_mismatch')
  }
  async verify(plan: AdmissionPlan, completed: number): Promise<boolean> { return this.revalidate(plan, completed) }
  async write(change: Change): Promise<void> {
    if (!this.apiKey || !this.schemaVerified || this.preparedCompleted < 0 || this.preparedCompleted >= this.plan.changes.length ||
        digest(this.plan.changes[this.preparedCompleted]) !== digest(change) ||
        !/^(lead|oppo)_\w+$/.test(change.id)) throw new Error('unapproved_close_change')
    // Check the shared fence is still alive. Never retry a PUT with an uncertain outcome.
    const state = await this.bridge.command({ operation: 'read' })
    if (!Array.isArray(state.holds) || state.holds.length !== 1 || state.holds[0].workflow !== 'qa' || state.holds[0].token !== this.plan.releaseId)
      throw new Error('qa_hold_missing_or_competing')
    this.preparedCompleted = -1
    const response = await this.request(`https://api.close.com/api/v1/${change.kind}/${change.id}/`, {
      method: 'PUT', headers: { Authorization: `Basic ${Buffer.from(`${this.apiKey}:`).toString('base64')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(change.after), signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) throw new Error(`close_write_http_${response.status}`)
    await response.arrayBuffer()
  }
}
