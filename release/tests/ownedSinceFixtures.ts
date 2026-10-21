import { vi } from 'vitest'
import { sample } from './firstCallFixtures.js'
import { planOwnedSinceUpdates, type DateActivation, type DateJournal,
  type DateProjectionPorts, type OwnedSincePlan } from '../src/release/ownedSinceProjection.js'

export const at = '2026-10-21T18:30:00Z'
export function evidence() {
  const raw = sample() as ReturnType<typeof sample> & {
    ownershipScanAt: string; definitions: Record<string, Record<string, unknown>>
  }
  raw.ownershipScanAt = at
  raw.definitions = { since: { id: raw.fields.since, organization_id: raw.organizationId, name: 'Current Owner Since', type: 'datetime' } }
  return raw
}
export function activation(plan: OwnedSincePlan): DateActivation {
  return { companyId: plan.companyId, organizationId: plan.organizationId, pilotId: plan.pilotId,
    approvedPlanDigests: [plan.digest], leadIds: [plan.leadId], maximumWrites: 5,
    maximumPlanAgeMs: 60000, maximumSourceAgeMs: 60000, maximumOwnershipScanAgeMs: 60000, approvalReference: 'local-test-only',
    ownershipWorker: { revision: 'local-test-only', coordinationReceipt: 'local-test-only', delegatedLeadIds: [plan.leadId], delegatedCloserIds: [plan.ownerId] },
    sharedAssignmentFenceReceipt: 'local-test-only' }
}
export function harness() {
  const raw = evidence()
  const plan = planOwnedSinceUpdates(raw, { pilotId: 'date-test' })[0]
  let state: 'intent' | 'verified' | 'recovery' | null = null
  let pin: { ownershipEventId: string; activityId: string } | undefined
  const journal: DateJournal = {
    withFence: async (_plan, run) => run(), pin: vi.fn(async () => pin), find: vi.fn(async () => state),
    begin: vi.fn(async next => { state = 'intent'; pin = next.firstCallActivityId ?
      { ownershipEventId: next.ownerEventId, activityId: next.firstCallActivityId } : undefined }),
    verified: vi.fn(async () => { state = 'verified' }), recovery: vi.fn(async () => { state = 'recovery' }),
  }
  const writeDate = vi.fn(async (next: OwnedSincePlan) => {
    const key = `custom.${raw.fields.since}`
    raw.rows[0].lead[key] = next.after
    raw.rows[0].fresh[key] = next.after
  })
  const ports: DateProjectionPorts = { journal, writeDate, readFresh: vi.fn(async () => structuredClone(raw)), now: () => at }
  return { raw, plan, ports, writeDate, journal, activation: activation(plan), state: () => state }
}
