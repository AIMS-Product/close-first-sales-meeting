import { describe, expect, it } from 'vitest'
import { compareBoundedEvidence, runBoundedReleasePreview, type BoundedEvidence } from '../src/release/boundedReleasePreview.js'

const org = 'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC'
function evidence(): BoundedEvidence {
  const lead = { id: 'lead_one', organization_id: org, date_created: '2020-01-01T00:00:00Z',
    status_id: 'stat_open', 'custom.cf_owner': 'user_closer', 'custom.cf_since': '2026-09-21T15:00:00Z' }
  return { companyId: '88a28173-2a61-4cbb-92ea-f6b8be4592f3', organizationId: org, closerIds: ['user_closer'],
    fields: { owner: 'cf_owner', since: 'cf_since', override: 'cf_override' },
    databaseIdentity: { read_only: 'on', isolation: 'repeatable read' },
    statuses: { lead: ['stat_aR2jBa8YnTNZmHAnPsnlQuinBdaXpSBCkZGP3UvoBlV',
      'stat_U9MI7pqsvIjceTv3pCU7b1EghO8Q83h1HUcL6fGVyi6', 'stat_0oW3iRpVp9z5DJq0cuwI1HgR0XhHAhykEPPIq4TFsxd']
      .map(id => ({ id, organization_id: org })), opportunity: [{ id: 'stat_active', organization_id: org, type: 'active' }] },
    rows: [{ lead, fresh: { ...lead }, capturedAt: '2026-10-21T15:00:00Z',
      proof: { lead_id: 'lead_one', owner_id: 'user_closer', since_at: '2026-09-21 15:00:00+00:00',
        event_id: 'ev_current', verified_at: '2026-10-21 14:00:00+00:00' },
      deals: [{ id: 'oppo_target', organization_id: org, lead_id: 'lead_one', user_id: 'user_closer',
        pipeline_id: 'pipe_78hyBUVS7IKikGEmstObu1', status_id: 'stat_active', status_type: 'active' }],
      meetings: [], dealsComplete: true, meetingsComplete: true }],
    httpTrace: [{ method: 'GET', path: '/lead/lead_one/', http_status: 200 }],
    closeMutationRequests: 0, databaseDataWrites: 0, historyRequests: 0 }
}
describe('bounded milestone 1 evidence renderer', () => {
  it('compares recorded source predicates and exposes all unknown counts with zero proposals', () => {
    const result = compareBoundedEvidence(evidence())
    expect(result.summary).toMatchObject({ evaluated: 1, decisions: { unknown: 1 }, leadsWithUnknowns: 1,
      comparisonsPassed: 6, pilotCandidates: 0, executableAdmissions: 0, proposedChanges: [] })
    expect(result.rows[0]).toMatchObject({ qaDeadline: null, result: { targetDealId: 'oppo_target', pilotCandidate: false } })
  })
  it('compares not-yet-due leads without treating them as cutoff failures', () => {
    const raw = evidence()
    raw.rows[0].capturedAt = '2026-10-21T14:59:59Z'
    expect(compareBoundedEvidence(raw).summary.decisions).toEqual({ blocked: 1 })
  })
  it('renders malformed ownership as an explicit unknown, without dropping the lead', () => {
    const raw = evidence()
    raw.rows[0].lead['custom.cf_since'] = 'malformed'
    raw.rows[0].fresh = { ...raw.rows[0].lead }
    const result = compareBoundedEvidence(raw)
    expect(result.rows[0].result.unknownReasons).toContain('ownership_provenance_missing_or_mismatched')
    expect(result.rows[0].result.ageDays).toBeNull()
    expect(result.summary.leadsWithUnknowns).toBe(1)
  })
  it('checks actual future and won protections against recorded rows', () => {
    const raw = evidence()
    raw.statuses.opportunity.push({ id: 'stat_won', organization_id: org, type: 'won' })
    raw.rows[0].deals.push({ ...raw.rows[0].deals[0], id: 'oppo_won', status_id: 'stat_won', status_type: 'won' })
    raw.rows[0].meetings.push({ id: 'acti_future', organization_id: org, lead_id: 'lead_one',
      starts_at: '2026-10-22T15:00:00Z', status: 'upcoming' })
    expect(compareBoundedEvidence(raw).rows[0].result.blockedReasons).toEqual(['future_or_in_progress_meeting', 'won_deal'])
  })
  it('holds a lone foreign-owned active deal as missing-target evidence without claiming a known other deal',()=>{
    const raw=evidence();raw.rows[0].deals[0].user_id='user_other'
    const result=compareBoundedEvidence(raw).rows[0]
    expect(result.result.targetDealId).toBeNull()
    expect(result.result.unknownReasons).toContain('missing_target_deal')
    expect(result.result.blockedReasons).not.toContain('other_active_deal')
    expect(result.directSourceChecks.otherActiveDeal).toBe(false)
  })
  it.each(['dealsComplete', 'meetingsComplete'] as const)('rejects missing completeness %s', key => {
    const raw = evidence(); delete raw.rows[0][key]
    expect(() => compareBoundedEvidence(raw)).toThrow('complete_lead_scope_required')
  })
  it('rejects foreign/duplicate leads, unverified database transactions and samples over five', () => {
    for (const mutate of [
      (raw: BoundedEvidence) => { raw.rows[0].fresh.organization_id = 'orga_other' },
      (raw: BoundedEvidence) => { raw.rows.push(raw.rows[0]) },
      (raw: BoundedEvidence) => { raw.databaseIdentity.read_only = 'off' },
      (raw: BoundedEvidence) => { raw.rows = Array(6).fill(raw.rows[0]) },
    ]) { const raw = evidence(); mutate(raw); expect(() => compareBoundedEvidence(raw)).toThrow() }
  })
  it('rejects any recorded production write or history request', () => {
    for (const key of ['closeMutationRequests', 'databaseDataWrites', 'historyRequests'] as const) {
      const raw = evidence(); raw[key] = 1
      expect(() => compareBoundedEvidence(raw)).toThrow('bounded_readonly_scoped_evidence_required')
    }
    const raw = evidence(); raw.httpTrace[0].method = 'PUT'
    expect(() => compareBoundedEvidence(raw)).toThrow()
  })
  it('rejects an apply flag before reading any files', async () => {
    await expect(runBoundedReleasePreview(['--apply'])).rejects.toThrow()
  })
})
