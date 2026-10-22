import { describe, expect, it } from 'vitest'
import { buildFirstCallPreview, runFirstCallPreview, type FirstCallEvidence } from '../src/release/firstCallPreview.js'

import { org, assigned, sample } from './firstCallFixtures.js'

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
  it('counts the first canceled booking without any QA handoff', () => {
    const raw = sample(); raw.rows[0].meetings[0].status = 'canceled'
    const result = buildFirstCallPreview(raw)
    expect(result.proposedDateChanges[0].after).toBe('2026-09-21T18:30:00.000Z')
    expect(result.rows[0].clock.state).toBe('verified')
    expect(result.proposedTagAndOwnerChanges).toEqual([])
  })
  it('counts the first meeting regardless of a reschedule title', () => {
    const raw = sample(); raw.rows[0].meetings[0].title = 'Rescheduled Call'; raw.rows[0].meetings[0].salesCallTier = null
    expect(buildFirstCallPreview(raw).proposedDateChanges[0].after).toBe('2026-09-21T18:30:00.000Z')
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
  it('holds an invalid displayed date independently of valid assignment evidence', () => {
    const raw = sample(); raw.rows[0].lead['custom.cf_since'] = 'malformed'; raw.rows[0].fresh = { ...raw.rows[0].lead }
    const result = buildFirstCallPreview(raw)
    expect(result.rows[0].dateIssues).toContain('current_owned_since_value_invalid')
    expect(result.proposedDateChanges).toEqual([])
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
