import { describe, it, expect, vi } from 'vitest'
import { CloseReleaseReader } from '../src/release/closeReleaseReader.js'
import { QaSnapshotReader } from '../src/release/qaSnapshotReader.js'
import { sample, policy } from './qaFixtures.js'

function reader(failMeetings = false, changeSource = false, legacyWon = false) {
  let leadReads = 0
  const request = vi.fn<typeof fetch>().mockImplementation(async url => {
    const path = new URL(url as string).pathname
    if (path.includes('/lead/lead_one/')) {
      leadReads++
      return new Response(JSON.stringify({ id: 'lead_one', organization_id: 'orga_test', status_id: 'stat_open',
        date_created: '2026-01-01T00:00:00Z', date_updated: '2026-10-21T15:00:00Z',
        'custom.cf_owner': 'user_closer', 'custom.cf_since': '2026-09-21T15:00:00.000Z',
        'custom.cf_source': changeSource && leadReads > 1 ? 'Other' : 'Webinar', 'custom.cf_override': 'No' }))
    }
    if (path.includes('/meeting/')) return failMeetings ? new Response('{}', { status: 403 }) :
      new Response(JSON.stringify({ data: [], has_more: false }))
    return new Response(JSON.stringify({ data: [{ id: 'oppo_target', lead_id: 'lead_one', organization_id: 'orga_test',
      user_id: 'user_closer', pipeline_id: 'pipe_sales', status_type: 'active',
      status_id: legacyWon ? 'stat_ZA4DFlp3JeGCpqLVoQxIEGfd3WNxAqdM5RrHQrzrpm6' : 'stat_open' }], has_more: false }))
  })
  const close = new CloseReleaseReader('test', 'orga_test', request, async () => {}, 0)
  return new QaSnapshotReader(close, { ownerFieldId: 'cf_owner', sinceFieldId: 'cf_since', sourceFieldId: 'cf_source', originFieldId: 'cf_origin',
    batchFieldId: 'cf_batch', overrideFieldId: 'cf_override', eligibility: policy.eligibility },
    new Map([['stat_open','active']]), async () => sample().release.ownershipProof, async () => ({ state: 'none' }))
}
describe('fresh QA snapshots', () => {
  it('reuses exact-target complete reads and treats No override as clear', async () => {
    const snapshot = await reader().read('lead_one', 'oppo_target')
    expect(snapshot.targetStatusId).toBe('stat_open')
    expect(snapshot.release).toMatchObject({ stable: true, dealsComplete: true, meetingsComplete: true, existingOverride: false })
    expect(snapshot.holds).toBeNull()
  })
  it('holds partial calendar reads and source changes between lead reads', async () => {
    expect((await reader(true).read('lead_one')).release.readErrors).toContain('complete_calendar_read_failed')
    expect((await reader(false, true).read('lead_one')).release.stable).toBe(false)
  })
  it('protects the legacy won status even though Close types it active', async () => {
    expect((await reader(false, false, true).read('lead_one')).release.deals[0].statusType).toBe('won')
  })
})
