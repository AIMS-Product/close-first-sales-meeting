import { describe, it, expect } from 'vitest'
import { planAdmission } from '../src/release/qaAdmission.js'
import { admissionProgressSafe } from '../src/release/qaClosePort.js'
import { planQaRoute, planEducationRoute, tierAcknowledgement } from '../src/release/qaRouting.js'
import { at, policy, sample, plan } from './qaFixtures.js'

describe('QA admission proposal', () => {
  it('preserves original closer/source, composes permanent and QA markers, coordinates statuses and owners', () => {
    const result = plan()
    expect(result.gates).toEqual([])
    expect(result.originalCloserId).toBe('user_closer')
    expect(result.sourceValue).toBe('Facebook Ads')
    expect(result.originValue).toBe('Webinar')
    expect(result.representedPerson).toBe('Anthony')
    expect(result.deadline).toBe('2026-10-28T22:00:00.000Z')
    expect(result.changes).toHaveLength(3)
    expect(result.changes[0].after['custom.cf_batch']).toBe(`Original batch [STR1 sms_reactivation older] ${result.persistentReleaseMarker} [STH1 qa ${result.releaseId}]`)
    expect(result.changes[1].after).toEqual({ status_id: 'stat_opp_lost', user_id: 'user_qa' })
    expect(result.changes[2].after).toEqual({ status_id: 'stat_lost', 'custom.cf_owner': 'user_qa' })
  })
  it('maps an explicit other entry origin to Mike while preserving acquisition', () => {
    expect(planAdmission({ ...sample(), originValue: 'Typeform' }, policy, at).representedPerson).toBe('Mike')
  })
  it.each([
    ['qaRepId', null], ['qaStaffingApproval', null], ['calendar', undefined], ['calendarApproval', null],
    ['exceptionApproval', null], ['sourceFieldId', null], ['sourceApproval', null],
    ['releaseTagFieldId', null], ['releaseTagFieldApproval', null], ['sharedHoldRevision', null],
    ['writerCoordinationReceipt', null], ['pilotLeadIds', []], ['maximumAdmissions', 0],
  ])('fails closed on missing activation gate %s', (key, value) => {
    expect(planAdmission(sample(), { ...policy, [key]: value }, at).executable).toBe(false)
  })
  it('holds unknown source, other holds, malformed markers, stale owner/revision and backlog', () => {
    for (const patch of [{ originValue: null }, { holds: null }, { holds: [{ owner: 'sms_rest', reason: 'rest' }] },
      { batchValue: '[STH1 malformed]' }, { capturedAt: '2026-10-20T15:00:00Z' }])
      expect(planAdmission({ ...sample(), ...patch }, policy, at).executable).toBe(false)
    expect(planAdmission(sample(), { ...policy, eligibility: { ...policy.eligibility, pilotCutoff: '2026-10-21T15:00:01Z' } }, at).gates)
      .toContain('pilot_backlog_excluded')
  })
  it('keeps same ownership interval identity across manual/timer and policy revisions', () => {
    expect(planAdmission(sample(), { ...policy, version: 'later' }, at).releaseId).toBe(plan().releaseId)
  })
})

describe('fresh intermediate protection checks', () => {
  it('accepts each expected intermediate state and rejects a newly scheduled calendar meeting', () => {
    const proposal = plan(); const fresh = sample()
    expect(admissionProgressSafe(proposal, fresh, policy.eligibility, 0)).toBe(true)
    fresh.holds = [{ owner: 'qa', reason: proposal.releaseId }]
    fresh.batchValue = String(proposal.changes[0].after['custom.cf_batch'])
    expect(admissionProgressSafe(proposal, fresh, policy.eligibility, 1)).toBe(true)
    fresh.targetStatusId = 'stat_opp_lost'; fresh.release.deals[0].statusType = 'lost'; fresh.release.deals[0].ownerId = 'user_qa'
    expect(admissionProgressSafe(proposal, fresh, policy.eligibility, 2)).toBe(true)
    fresh.release.ownerId = 'user_qa'; fresh.release.statusId = 'stat_lost'; fresh.release.sinceAt = at
    expect(admissionProgressSafe(proposal, fresh, policy.eligibility, 3)).toBe(true)
    fresh.release.meetings = [{ id: 'acti_future', leadId: 'lead_one', startsAt: '2026-10-22T15:00:00Z', endsAt: null, status: 'upcoming', source: 'calendar' }]
    expect(admissionProgressSafe(proposal, fresh, policy.eligibility, 3)).toBe(false)
  })
  it('rejects won/other-active deals, source change, foreign holds and unexpected owner', () => {
    const proposal = plan()
    for (const mutate of [
      (s: ReturnType<typeof sample>) => { s.release.deals[0].statusType = 'won' },
      (s: ReturnType<typeof sample>) => { s.release.deals.push({ ...s.release.deals[0], id: 'oppo_other' }) },
      (s: ReturnType<typeof sample>) => { s.sourceValue = 'Other' },
      (s: ReturnType<typeof sample>) => { s.holds = [{ owner: 'sms_rest', reason: 'rest' }] },
      (s: ReturnType<typeof sample>) => { s.release.ownerId = 'user_different' },
    ]) { const fresh = sample(); mutate(fresh); expect(admissionProgressSafe(proposal, fresh, policy.eligibility, 0)).toBe(false) }
  })
})

describe('human dispositions and anchored timers', () => {
  it.each([['researching','tier_request'],['no_longer_interested','lost_request'],['education','registration_request']] as const)
    ('routes %s with preserved hold/tag', (kind, route) => {
      expect(planQaRoute(plan(), { admissionState: 'qa', protections: 'clear', connection: 'connected', callsComplete: true,
        outcome: { kind, actorId: 'user_qa', evidenceId: 'acti_call', recordedAt: at } }, at))
        .toMatchObject({ route, retainHold: true, retainReleaseTag: true })
    })
  it('routes day-five no connection; connected or incomplete evidence stays reviewable', () => {
    const proposal = plan(); const due = proposal.deadline!
    expect(planQaRoute(proposal, { admissionState: 'qa', protections: 'clear', connection: 'none', callsComplete: true }, due).route).toBe('tier_request')
    expect(planQaRoute(proposal, { admissionState: 'qa', protections: 'clear', connection: 'connected', callsComplete: true }, due).route).toBe('review')
    expect(planQaRoute(proposal, { admissionState: 'qa', protections: 'clear', connection: 'none', callsComplete: false }, due).route).toBe('review')
    expect(planQaRoute(proposal, { admissionState: 'qa', protections: 'clear', connection: 'none', callsComplete: true }, at).route).toBe('wait')
  })
  it('requires actual registration and follow-up assignment, then anchors 30 days to webinar', () => {
    const evidence = { releaseVerified: true, protections: 'clear' as const, registration: 'confirmed' as const, receiptId: 'receipt', occurrenceId: 'occurrence',
      webinarAt: '2026-10-22T15:00:00Z', followupRepId: 'user_followup', followupAssignmentAcknowledged: true,
      bookingsComplete: true, meetingBookedAfterWebinar: false }
    expect(planEducationRoute({ ...evidence, registration: 'pending' }, at).route).toBe('review')
    expect(planEducationRoute(evidence, '2026-11-21T14:59:59Z').route).toBe('education')
    expect(planEducationRoute(evidence, '2026-11-21T15:00:00Z').route).toBe('tier_request')
    expect(planEducationRoute({ ...evidence, meetingBookedAfterWebinar: true }, '2026-11-21T15:00:00Z').route).toBe('education')
    expect(planEducationRoute({ ...evidence, bookingsComplete: false }, '2026-11-21T15:00:00Z').route).toBe('review')
  })
  it('requires acknowledged tier receipt and only returns the QA hold identity', () => {
    const proposal = plan()
    const receipt = { releaseId: proposal.releaseId, leadId: proposal.leadId, assignedRepId: 'user_tier', intakeReceiptId: 'tier_receipt', releaseTagRetained: true }
    expect(tierAcknowledgement(proposal, receipt)).toEqual({ owner: 'qa', releaseId: proposal.releaseId })
    expect(() => tierAcknowledgement(proposal, { ...receipt, releaseTagRetained: false })).toThrow()
  })
})
