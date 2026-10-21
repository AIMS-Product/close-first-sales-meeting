import { planAdmission, type AdmissionPolicy, type AdmissionSnapshot } from '../src/release/qaAdmission.js'
export const at = '2026-10-21T15:00:00.000Z'
export const policy: AdmissionPolicy = {
  companyId: '88a28173-2a61-4cbb-92ea-f6b8be4592f3', version: 'test-pilot', pilotId: 'test-pilot',
  eligibility: { organizationId: 'orga_test', closerIds: ['user_closer'], pipelineId: 'pipe_sales',
    lostStatusId: 'stat_lost', protectedStatusIds: ['stat_won','stat_dnc'], exceptionPolicyConfirmed: true,
    pilotCutoff: at }, qaRepId: 'user_qa', qaStaffingApproval: 'test-only',
  calendar: { timezone: 'America/Chicago', countEntryDay: false, holidays: [], cutoff: '17:00' },
  calendarApproval: 'test-only', exceptionApproval: 'test-only', sourceFieldId: 'cf_source',
  originFieldId: 'cf_origin', sourceApproval: 'test-only',
  releaseTagFieldId: 'cf_batch', releaseTagFieldApproval: 'test-only', ownerFieldId: 'cf_owner',
  targetLostStatusId: 'stat_opp_lost', sharedHoldRevision: 'a'.repeat(64), writerCoordinationReceipt: 'test-only',
  pilotLeadIds: ['lead_one','lead_two'], maximumAdmissions: 1, maximumCloseWrites: 3, maximumPlanAgeMs: 60000, maximumOwnershipScanAgeMs: 60000,
}
export function sample(leadId = 'lead_one'): AdmissionSnapshot {
  return { organizationId: 'orga_test', leadRevision: at, capturedAt: at, sourceValue: 'Facebook Ads', originValue: 'Webinar', sourceEvidenceIssues: [], ownershipScanAt: at,
    releaseTag: null, batchValue: 'Original batch [STR1 sms_reactivation older]', holds: [], targetStatusId: 'stat_opp_open',
    release: { leadId, ownerId: 'user_closer', sinceAt: '2026-09-21T15:00:00.000Z', createdAt: '2026-01-01T00:00:00Z',
      statusId: 'stat_open', ownershipProof: { ownerId: 'user_closer', sinceAt: '2026-09-21T15:00:00.000Z', eventId: `ev_${leadId}`,
        verifiedAt: at }, deals: [{ id: `oppo_${leadId}`, leadId, ownerId: 'user_closer', pipelineId: 'pipe_sales', statusType: 'active' }],
      meetings: [], dealsComplete: true, meetingsComplete: true, stable: true,
      manualLost: { state: 'none' }, exception: { state: 'none' }, existingOverride: false, readErrors: [] } }
}
export const plan = (leadId = 'lead_one') => planAdmission(sample(leadId), policy, at)
