import { fieldValue } from '../ownership/ownerSincePolicy.js'
import { CloseReleaseReader } from './closeReleaseReader.js'
import { evaluateRelease, type OwnershipProof, type ReleasePolicy, type ReleaseSnapshot } from './releasePolicy.js'
import { RELEASE_TAG, type AdmissionSnapshot } from './qaAdmission.js'
import { readQaSources } from './qaSource.js'

interface SnapshotConfiguration {
  ownerFieldId: string
  sinceFieldId: string
  sourceFieldId: string
  originFieldId: string
  batchFieldId: string
  overrideFieldId: string
  eligibility: ReleasePolicy
}
const string = (value: unknown) => typeof value === 'string' && value ? value : null

/** Current per-lead reads reuse the restored paginated reader, never a full-cohort/history scan. */
export class QaSnapshotReader {
  constructor(private readonly close: CloseReleaseReader, private readonly configuration: SnapshotConfiguration,
    private readonly statusTypes: Map<string, string>,
    private readonly proof: (leadId: string) => Promise<OwnershipProof | null>,
    private readonly exception: (lead: Record<string, unknown>) => Promise<ReleaseSnapshot['exception']> = async () => ({ state: 'unknown' }),
    private readonly scan: () => Promise<string | null> = async () => null) {}
  async read(leadId: string, explicitTargetId?: string): Promise<AdmissionSnapshot> {
    const c = this.configuration
    const fields = ['id','organization_id','status_id','date_created','date_updated',
      ...[c.ownerFieldId,c.sinceFieldId,c.sourceFieldId,c.originFieldId,c.batchFieldId,c.overrideFieldId].map(id => `custom.${id}`)]
    const before = await this.close.lead(leadId, fields)
    const release: ReleaseSnapshot = {
      leadId, ownerId: string(fieldValue(before, c.ownerFieldId)), sinceAt: string(fieldValue(before, c.sinceFieldId)),
      createdAt: String(before.date_created), statusId: String(before.status_id), ownershipProof: await this.proof(leadId),
      deals: [], meetings: [], dealsComplete: false, meetingsComplete: false, stable: false,
      manualLost: { state: before.status_id === c.eligibility.lostStatusId ? 'unverified' : 'none' },
      exception: await this.exception(before), existingOverride: false, readErrors: [],
    }
    const override = fieldValue(before, c.overrideFieldId)
    release.existingOverride = override !== undefined && override !== null && override !== '' && override !== 'No'
    const reads = await Promise.allSettled([this.close.deals(leadId, this.statusTypes), this.close.meetings(leadId)])
    if (reads[0].status === 'fulfilled') { release.deals = reads[0].value; release.dealsComplete = true }
    else release.readErrors.push('complete_deal_read_failed')
    if (reads[1].status === 'fulfilled') { release.meetings = reads[1].value; release.meetingsComplete = true }
    else release.readErrors.push('complete_calendar_read_failed')
    const after = await this.close.lead(leadId, fields)
    release.stable = JSON.stringify(before) === JSON.stringify(after)
    const capturedAt = new Date().toISOString()
    const target = explicitTargetId ?? evaluateRelease(release, c.eligibility, capturedAt).targetDealId
    const batch = string(fieldValue(before, c.batchFieldId))
    return { release, organizationId: this.close.organizationId, leadRevision: String(before.date_updated), capturedAt,
      ...readQaSources(before, c.sourceFieldId, c.originFieldId), ownershipScanAt: await this.scan(), batchValue: batch,
      releaseTag: batch?.includes('[STL1 lane1_release ') ? RELEASE_TAG : null, holds: null,
      targetStatusId: release.deals.find(deal => deal.id === target)?.statusId ?? null }
  }
}
