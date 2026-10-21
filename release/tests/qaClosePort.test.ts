import { describe, it, expect, vi } from 'vitest'
import { CoordinatedCloseAdmissionPort } from '../src/release/qaClosePort.js'
import { qaQueueQuery } from '../src/release/qaQueue.js'
import { plan, policy, sample } from './qaFixtures.js'

function harness(targetType = 'lost') {
  const proposal = plan()
  const request = vi.fn<typeof fetch>().mockImplementation(async (url, options) => {
    if (options?.method === 'PUT') return new Response('{}', { status: 200 })
    const path = new URL(url as string).pathname
    let data: object
    if (path.includes('/custom_field/')) {
      const id = path.split('/').at(-2)!
      data = { id, organization_id: 'orga_test', type: { cf_owner: 'user', cf_batch: 'text', cf_source: 'choices', cf_origin: 'choices' }[id], accepts_multiple_values: false }
    } else if (path.includes('/status/opportunity/')) {
      data = { data: [{ id: 'stat_opp_lost', type: targetType, pipeline_id: 'pipe_sales', organization_id: 'orga_test' }] }
    } else data = { data: [{ id: 'stat_lost', label: 'Lost', organization_id: 'orga_test' }] }
    return new Response(JSON.stringify(data), { status: 200 })
  })
  let holds: any[] = []
  const bridge = { command: async () => ({ holds }), acquire: async () => { holds = [{ workflow: 'qa', token: proposal.releaseId }] } }
  const port = new CoordinatedCloseAdmissionPort(proposal, policy.eligibility, bridge as any, async () => sample(), 'test', request)
  return { port, proposal, request, bridge }
}
describe('bounded Close admission writer', () => {
  it('requires fresh schema/protection checks and the exact live QA hold before a single PUT', async () => {
    const h = harness()
    await expect(h.port.write(h.proposal.changes[0])).rejects.toThrow('unapproved_close_change')
    expect(await h.port.revalidate(h.proposal, 0)).toBe(true)
    await expect(h.port.write(h.proposal.changes[0])).rejects.toThrow('qa_hold_missing_or_competing')
    await h.bridge.acquire()
    await h.port.write(h.proposal.changes[0])
    expect(h.request.mock.calls.filter(call => call[1]?.method === 'PUT')).toHaveLength(1)
    await expect(h.port.write(h.proposal.changes[0])).rejects.toThrow('unapproved_close_change')
  })
  it('rejects a configured won status before any mutation', async () => {
    const h = harness('won')
    await expect(h.port.revalidate(h.proposal, 0)).rejects.toThrow('target_lost_status_schema_mismatch')
    expect(h.request.mock.calls.every(call => call[1]?.method === 'GET')).toBe(true)
  })
  it('does not retry uncertain PUT responses', async () => {
    const h = harness()
    await h.port.revalidate(h.proposal, 0); await h.bridge.acquire()
    h.request.mockRejectedValueOnce(new Error('network_timeout'))
    await expect(h.port.write(h.proposal.changes[0])).rejects.toThrow('network_timeout')
    expect(h.request.mock.calls.filter(call => call[1]?.method === 'PUT')).toHaveLength(1)
    await expect(h.port.write(h.proposal.changes[0])).rejects.toThrow()
  })
  it('builds a QA-specific query requiring designated owner and QA marker', () => {
    const query = JSON.stringify(qaQueueQuery('user_qa'))
    expect(query).toContain('STH1 qa')
    expect(query).toContain('user_qa')
    expect(() => qaQueueQuery('')).toThrow()
  })
})
