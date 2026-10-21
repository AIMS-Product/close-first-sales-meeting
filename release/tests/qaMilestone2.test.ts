import { describe,it,expect } from 'vitest'
import { at,policy,sample,plan } from './qaFixtures.js'
import { planAdmission } from '../src/release/qaAdmission.js'
import { readQaSources,representedPerson,ENTRY_SOURCES } from '../src/release/qaSource.js'
import { admissionProgressSafe } from '../src/release/qaClosePort.js'
import { qaActivationGates,REQUIRED_WRITERS,type QaActivationManifest } from '../src/release/qaActivation.js'
import { admitQaCoordinated } from '../src/release/qaCoordinator.js'
import { previewQaLead } from '../src/release/qaRuntime.js'

function deployment(): QaActivationManifest {
  const proposal = plan()
  return { companyId: proposal.companyId,organizationId: proposal.organizationId,
    approvalReference: 'local-test-only',sharedModuleSha256: proposal.sharedHoldRevision,
    journalSchemaVersion: '2',storageReadinessReceipt: 'local-test-only',maximumEvidenceAgeMs: 60000,
    ownershipTrackingPreservedReceipt: 'local-test-only',hotSchedulePreservedReceipt: 'local-test-only',
    writers: REQUIRED_WRITERS.map(writer => ({ writer,mode: 'guarded',backend:'postgres',runtimeRevision:'test',
      sharedModuleSha256: proposal.sharedHoldRevision,tenantFence:`${proposal.companyId}/${proposal.organizationId}`,
      receipt:'local-test-only',verifiedAt:at,quiescedUntil:null })) }
}
describe('milestone 2 source and admission gates', () => {
  it('represents every webinar origin on Anthony’s behalf, independently of acquisition channel', () => {
    for (const sourceValue of ['Facebook Ads','Other',null]) {
      const proposal = planAdmission({ ...sample(),sourceValue },policy,at)
      expect(proposal.representedPerson).toBe('Anthony')
      expect(proposal.sourceValue).toBe(sourceValue)
      expect(proposal.executable).toBe(true)
    }
  })
  it('maps only explicit known other origins to Mike and holds unknown origins', () => {
    for (const origin of ENTRY_SOURCES.filter(value => value !== 'Webinar')) expect(representedPerson(origin)).toBe('Mike')
    for (const originValue of [null,'WWWS','unknown','']) {
      expect(planAdmission({ ...sample(),originValue },policy,at).gates).toContain('entry_source_missing_or_unmapped')
    }
  })
  it('detects flat/nested conflicts, arrays and invalid acquisition values', () => {
    const sources = readQaSources({ 'custom.cf_source':'Facebook Ads','custom.cf_origin':'Webinar',
      custom:{ cf_origin:'Typeform' } },'cf_source','cf_origin')
    expect(sources.sourceEvidenceIssues).toContain('entry_source_conflicting_values')
    expect(planAdmission({ ...sample(),...sources },policy,at).executable).toBe(false)
    expect(readQaSources({ 'custom.cf_origin':['Webinar'] },'cf_source','cf_origin').sourceEvidenceIssues).toContain('entry_source_invalid_value')
    expect(readQaSources({ 'custom.cf_source':'Webinar' },'cf_source','cf_origin').sourceEvidenceIssues).toContain('acquisition_source_invalid_value')
  })
  it('retains source fields as evidence and never includes source/clock rewrites', () => {
    const proposal = plan()
    expect(proposal.originFieldId).toBe('cf_origin')
    for (const change of proposal.changes) {
      expect(Object.keys(change.after)).not.toContain('custom.cf_source')
      expect(Object.keys(change.after)).not.toContain('custom.cf_origin')
      expect(Object.keys(change.after)).not.toContain('custom.cf_since')
    }
  })
  it('proposes zero changes for protected won records, future meetings and not-yet-due leads',()=>{
    for(const mutate of [
      (s:ReturnType<typeof sample>)=>{s.release.deals[0].statusType='won'},
      (s:ReturnType<typeof sample>)=>{s.release.statusId='stat_won'},
      (s:ReturnType<typeof sample>)=>{s.release.meetings=[{id:'acti_future',leadId:'lead_one',startsAt:at,endsAt:null,status:'upcoming',source:'calendar'}]},
      (s:ReturnType<typeof sample>)=>{s.release.sinceAt='2026-10-20T15:00:00Z';s.release.ownershipProof!.sinceAt=s.release.sinceAt},
    ]){const snapshot=sample();mutate(snapshot);expect(planAdmission(snapshot,policy,at).changes).toEqual([])}
  })
  it.each([null,'invalid','2026-10-21T15:00:01Z','2026-10-21T14:58:59Z'])('holds unavailable or stale ownership scan %s', ownershipScanAt => {
    expect(planAdmission({ ...sample(),ownershipScanAt },policy,at).gates).toContain('ownership_scan_stale_or_unknown')
  })
  it('rejects origin changes, missing scan, conflicting origin and foreign holds at every step', () => {
    for (const change of [ { originValue:'Typeform' },{ ownershipScanAt:null },
      { sourceEvidenceIssues:['entry_source_conflicting_values'] },{ holds:[{ owner:'sms_rest',reason:'token' }] } ]) {
      expect(admissionProgressSafe(plan(),{ ...sample(),...change },policy.eligibility,0)).toBe(false)
    }
  })
  it('requires a stable pilot ID, explicit write limit, scan freshness and distinct field mappings', () => {
    for (const patch of [{ pilotId:null },{ maximumCloseWrites:0 },{ maximumOwnershipScanAgeMs:null },{ originFieldId:'cf_batch' }])
      expect(planAdmission(sample(),{ ...policy,...patch },at).executable).toBe(false)
  })
})
describe('milestone 2 activation cannot be inferred from local tests', () => {
  it('requires every deployed writer acknowledgement with common tenant fence and module pin', () => {
    expect(qaActivationGates(plan(),deployment(),at)).toEqual([])
    for (const writer of REQUIRED_WRITERS) {
      const manifest = deployment();manifest.writers=manifest.writers.filter(row=>row.writer!==writer)
      expect(qaActivationGates(plan(),manifest,at)).toContain(`writer_${writer}_unverified`)
    }
  })
  it('holds provisional, stale, conflicting and expired quiescence receipts', () => {
    for (const patch of [{ mode:'unresolved' as const },{ backend:null },{ sharedModuleSha256:'wrong' },
      { tenantFence:'other' },{ verifiedAt:'2026-10-21T14:58:00Z' },
      { mode:'quiesced' as const,quiescedUntil:at }]) {
      const manifest=deployment();Object.assign(manifest.writers[0],patch)
      expect(qaActivationGates(plan(),manifest,at).length).toBeGreaterThan(0)
    }
  })
  it('requires preservation of ownership tracking and the existing HOT schedule', () => {
    const manifest=deployment();manifest.hotSchedulePreservedReceipt=null
    expect(qaActivationGates(plan(),manifest,at)).toContain('existing_maintenance_preservation_unverified')
  })
  it('rejects disabled or unapproved admission before opening shared state', async () => {
    await expect(admitQaCoordinated({ plan:plan(),authorization:{ enabled:false,approvalReference:'',approvedPreviewDigest:'' } } as any))
      .rejects.toThrow('qa_admission_disabled_or_unapproved')
  })
  it('keeps an ordinary read-only runtime preview nonexecutable without a shared hold read', async () => {
    const proposal=await previewQaLead(async()=>({...sample(),holds:null}),policy,'lead_one')
    expect(proposal.gates).toContain('shared_hold_read_unknown')
  })
})
