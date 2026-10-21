import { describe, expect, it } from 'vitest'
import { buildFirstCallPreview, runFirstCallPreview, type FirstCallEvidence } from '../src/release/firstCallPreview.js'

const org = 'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC'
const assigned = '2026-09-20T12:00:00Z'
function sample(): FirstCallEvidence {
  const lead = { id: 'lead_one', display_name: 'Example lead', organization_id: org, date_created: '2026-01-01T00:00:00Z',
    status_id: 'stat_open', 'custom.cf_owner': 'user_closer', 'custom.cf_since': assigned, 'custom.cf_batch': 'Keep this text' }
  return { companyId: '88a28173-2a61-4cbb-92ea-f6b8be4592f3', organizationId: org,
    closerIds: ['user_closer'], closerRoster: [{ provider_user_id: 'user_closer', display_name: 'Original closer' }],
    firstCallEvidence: true, firstCallClassificationSha256: 'a'.repeat(64),
    fields: { owner: 'cf_owner', since: 'cf_since', override: 'cf_override', batch: 'cf_batch' },
    databaseIdentity: { read_only: 'on', isolation: 'repeatable read' }, statuses: {
      lead: ['stat_aR2jBa8YnTNZmHAnPsnlQuinBdaXpSBCkZGP3UvoBlV', 'stat_U9MI7pqsvIjceTv3pCU7b1EghO8Q83h1HUcL6fGVyi6',
        'stat_0oW3iRpVp9z5DJq0cuwI1HgR0XhHAhykEPPIq4TFsxd'].map(id => ({ id, organization_id: org })),
      opportunity: [{ id: 'stat_active', organization_id: org, type: 'active' }] },
    rows: [{ lead, fresh: { ...lead }, proof: { lead_id: 'lead_one', owner_id: 'user_closer',
      event_id: 'ev_current', since_at: assigned, verified_at: '2026-10-21T12:00:00Z', ownership_unfinished: false },
      capturedAt: '2026-10-21T18:30:00Z', dealsComplete: true, meetingsComplete: true,
      deals: [{ id: 'oppo_target', organization_id: org, lead_id: 'lead_one', user_id: 'user_closer',
        pipeline_id: 'pipe_78hyBUVS7IKikGEmstObu1', status_id: 'stat_active', status_type: 'active' }],
      meetings: [{ id: 'acti_first', organization_id: org, lead_id: 'lead_one', source: 'calendar',
        starts_at: '2026-09-21T18:30:00Z', ends_at: null, status: 'completed', users: ['user_closer'],
        user_id: 'user_closer', attendees: [], title: 'Vendingpreneurs Consultation', salesCallTier: 'closer',
        date_created: '2026-09-20T15:00:00Z', date_updated: '2026-09-21T20:00:00Z' }] }],
    httpTrace: [{ method: 'GET', path: '/lead/lead_one/', http_status: 200 }],
    closeMutationRequests: 0, databaseDataWrites: 0, historyRequests: 0 }
}

describe('bounded first-call date preview', () => {
  it('shows the exact date field before/after and keeps assignment provenance separately', () => {
    const result = buildFirstCallPreview(sample())
    expect(result.summary).toMatchObject({ evaluated: 1, proposedDateUpdates: 1, executableChanges: 0, productionWrites: 0 })
    expect(result.proposedDateChanges).toEqual([{ leadId: 'lead_one', fieldId: 'cf_since', fieldName: 'Current Owner Since',
      before: assigned, after: '2026-09-21T18:30:00.000Z' }])
    expect(result.rows[0]).toMatchObject({ genuineAssignedAt: '2026-09-20T12:00:00.000Z', ownershipEventId: 'ev_current',
      originalCloserId: 'user_closer', leadBatch: { before: 'Keep this text', after: 'Keep this text' },
      qaRepId: null, proposedTagAndOwnerChanges: [], executable: false })
  })
  it('proposes unsetting a canceled first-call clock, without any QA handoff', () => {
    const raw = sample(); raw.rows[0].meetings[0].status = 'canceled'
    const result = buildFirstCallPreview(raw)
    expect(result.proposedDateChanges[0].after).toBeNull()
    expect(result.rows[0].clock.state).toBe('awaiting_replacement')
    expect(result.proposedTagAndOwnerChanges).toEqual([])
  })
  it('holds an unlinked replacement with no proposed date change', () => {
    const raw = sample(); raw.rows[0].meetings[0].title = 'Rescheduled Call'; raw.rows[0].meetings[0].salesCallTier = null
    expect(buildFirstCallPreview(raw).proposedDateChanges).toEqual([])
  })
  it('does not propose an unchanged date written with an equivalent offset', () => {
    const raw = sample(); const value = '2026-09-21T13:30:00-05:00'
    raw.rows[0].lead['custom.cf_since'] = value; raw.rows[0].fresh['custom.cf_since'] = value
    raw.rows[0].proof.since_at = value
    expect(buildFirstCallPreview(raw).proposedDateChanges).toEqual([])
  })
  it.each(['won', 'active'])('preserves the existing other %s deal protection', type => {
    const raw = sample(); raw.statuses.opportunity.push({ id: 'stat_other', organization_id: org, type })
    raw.rows[0].deals.push({ ...raw.rows[0].deals[0], id: 'oppo_other', user_id: 'user_other', status_id: 'stat_other', status_type: type })
    const result = buildFirstCallPreview(raw)
    expect(result.rows[0].releaseIssues).toContain(type === 'won' ? 'won_deal' : 'other_active_deal')
    if (type === 'won') expect(result.proposedDateChanges).toEqual([])
  })
  it('retains actual future calendar protection even if that meeting is an unrelated follow-up', () => {
    const raw = sample(); raw.rows[0].meetings.push({ ...raw.rows[0].meetings[0], id: 'acti_followup',
      starts_at: '2026-10-22T18:30:00Z', title: 'Follow-up', salesCallTier: null, status: 'upcoming' })
    const result = buildFirstCallPreview(raw)
    expect(result.rows[0].clock.scheduledAt).toBe('2026-09-21T18:30:00.000Z')
    expect(result.rows[0].releaseIssues).toContain('future_or_in_progress_meeting')
  })
  it.each([
    (raw: FirstCallEvidence) => { raw.rows[0].proof.event_id = 'snapshot_only' },
    (raw: FirstCallEvidence) => { raw.rows[0].proof.since_at = 'malformed' },
    (raw: FirstCallEvidence) => { raw.rows[0].proof.ownership_unfinished = true },
    (raw: FirstCallEvidence) => { delete raw.rows[0].proof.ownership_unfinished },
    (raw: FirstCallEvidence) => { raw.rows[0].fresh['custom.cf_owner'] = 'user_other' },
  ])('holds date writes on stale, unproved or unfinished ownership %#', mutate => {
    const raw = sample(); mutate(raw)
    expect(buildFirstCallPreview(raw).proposedDateChanges).toEqual([])
  })
  it('reuses strict sample bounds and source completeness checks', () => {
    const raw = sample(); raw.rows = Array(6).fill(raw.rows[0])
    expect(() => buildFirstCallPreview(raw)).toThrow('bounded_readonly_scoped_evidence_required')
  })
  it('requires native clock evidence, a unique roster and pinned classification source', () => {
    for (const mutate of [
      (raw: FirstCallEvidence) => { raw.firstCallClassificationSha256 = '' },
      (raw: FirstCallEvidence) => { raw.closerRoster.push(raw.closerRoster[0]) },
    ]) { const raw = sample(); mutate(raw); expect(() => buildFirstCallPreview(raw)).toThrow() }
  })
  it('exposes no execute/apply flag', async () => {
    await expect(runFirstCallPreview(['--apply'])).rejects.toThrow()
  })
})
