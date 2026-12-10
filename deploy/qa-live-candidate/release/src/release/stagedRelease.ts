import { createHash } from 'node:crypto'

export const RELEASE_OWNER_FIELD = 'cf_gOfS9pFwext58oberEegLyix8hZzeHrxhCZOVh3P3rd'
export const RELEASE_BATCH_FIELD = 'cf_IruzyS5PO4dZsOKGQSYb4r7PhOEpw1C82FN17ZlmkQy'
export const RELEASE_STAGING_OWNER = 'user_hqv8aEy844FqW29HDFof8hPyBiJx1XBxaDkdUtqc1Qp'
export const RELEASE_ORG = 'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC'
export interface StagedReleasePlan {
  version: 'initial_release_dom.v1' | 'recurring_release_dom.v1'
  leadId: string
  organizationId: string
  originalCloserId: string
  originalCloserName: string
  tag: string
  before: Record<string, string | null>
  after: Record<string, string>
  capturedAt: string
  ageEvidenceDigest: string
  protectionDigest: string
  digest: string
}
export const releaseDigest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** Initial cleanup only: preserve batch text and original closer, then stage under Dom. */
export function planStagedRelease(input: {
  leadId: string; organizationId: string; originalCloserId: string; originalCloserName: string
  currentBatch: unknown; capturedAt: string; ageEvidenceDigest: string; protectionDigest: string
  purpose?: 'initial' | 'recurring'
}): StagedReleasePlan {
  if (input.organizationId !== RELEASE_ORG || !/^lead_\w+$/.test(input.leadId) ||
      !/^user_\w+$/.test(input.originalCloserId) || input.originalCloserId === RELEASE_STAGING_OWNER ||
      !input.originalCloserName.trim() || /[\r\n|]/.test(input.originalCloserName) ||
      !Number.isFinite(Date.parse(input.capturedAt)) ||
      !/^[a-f0-9]{64}$/.test(input.ageEvidenceDigest) || !/^[a-f0-9]{64}$/.test(input.protectionDigest))
    throw new Error('staged_release_scope_invalid')
  if (input.currentBatch != null && typeof input.currentBatch !== 'string')
    throw new Error('batch_field_type_unverified')
  const batch = (input.currentBatch ?? null) as string | null
  if (batch && /Released - |STL1|STH1/.test(batch))
    throw new Error('existing_release_or_hold_requires_review')
  const tag = `Released - ${input.originalCloserName}`
  const content = {
    version: (input.purpose === 'recurring' ? 'recurring_release_dom.v1' : 'initial_release_dom.v1') as StagedReleasePlan['version'],
    leadId: input.leadId, organizationId: input.organizationId,
    originalCloserId: input.originalCloserId, originalCloserName: input.originalCloserName, tag,
    before: { [`custom.${RELEASE_OWNER_FIELD}`]: input.originalCloserId, [`custom.${RELEASE_BATCH_FIELD}`]: batch },
    after: { [`custom.${RELEASE_OWNER_FIELD}`]: RELEASE_STAGING_OWNER,
      [`custom.${RELEASE_BATCH_FIELD}`]: batch ? `${batch} | ${tag}` : tag },
    capturedAt: input.capturedAt, ageEvidenceDigest: input.ageEvidenceDigest, protectionDigest: input.protectionDigest,
  }
  return { ...content, digest: releaseDigest(content) }
}

export function assertStagedReleasePlan(plan: StagedReleasePlan) {
  const expected = planStagedRelease({ leadId: plan.leadId, organizationId: plan.organizationId,
    originalCloserId: plan.originalCloserId, originalCloserName: plan.originalCloserName,
    currentBatch: plan.before[`custom.${RELEASE_BATCH_FIELD}`], capturedAt: plan.capturedAt,
    ageEvidenceDigest: plan.ageEvidenceDigest, protectionDigest: plan.protectionDigest,
    purpose: plan.version === 'recurring_release_dom.v1' ? 'recurring' : 'initial' })
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) :
    value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a],[b]) => a.localeCompare(b)).map(([key,v]) => [key,canonical(v)])) : value
  if (plan.digest !== expected.digest || releaseDigest(canonical(plan)) !== releaseDigest(canonical(expected)))
    throw new Error('staged_release_plan_changed')
}

export interface StagedReleasePorts {
  withFence<T>(plan: StagedReleasePlan, run: () => Promise<T>): Promise<T>
  readFresh(plan: StagedReleasePlan): Promise<{ organizationId: string; leadId: string;
    fields: Record<string, string | null>; protectionsClear: boolean; ageStillEligible: boolean;
    targetMembershipVerified: boolean; assignersVerified: boolean }>
  journal: {
    find(plan: StagedReleasePlan): Promise<'intent' | 'verified' | 'recovery' | null>
    begin(plan: StagedReleasePlan): Promise<void>
    verified(plan: StagedReleasePlan): Promise<void>
    recovery(plan: StagedReleasePlan): Promise<void>
  }
  write(plan: StagedReleasePlan): Promise<void>
}

/** A fresh source read invalidated a candidate before any durable write intent existed. */
export class StagedReleaseNoLongerEligibleError extends Error {
  constructor() { super('staged_release_candidate_changed'); this.name = 'StagedReleaseNoLongerEligibleError' }
}

/** Transport-neutral, approval-gated coordinator. No schedule/activation is installed here. */
export async function applyStagedRelease(plan: StagedReleasePlan, approvedDigest: string | null, ports: StagedReleasePorts) {
  assertStagedReleasePlan(plan)
  if (!approvedDigest || approvedDigest !== plan.digest) throw new Error('exact_staged_release_approval_required')
  return ports.withFence(plan, async () => {
    const state = await ports.journal.find(plan)
    if (state === 'intent' || state === 'recovery') throw new Error('staged_release_reconciliation_required')
    const assertFresh = async (expected: Record<string, string | null>, beforeWrite: boolean) => {
      const fresh = await ports.readFresh(plan)
      if (fresh.organizationId !== plan.organizationId || fresh.leadId !== plan.leadId ||
          !fresh.targetMembershipVerified || !fresh.assignersVerified)
        throw new Error('staged_release_fresh_read_mismatch')
      const sourceChanged = Object.entries(expected).some(([key, value]) => (fresh.fields[key] ?? null) !== value)
      if (beforeWrite && (sourceChanged || !fresh.protectionsClear || !fresh.ageStillEligible))
        throw new StagedReleaseNoLongerEligibleError()
      if (sourceChanged) throw new Error('staged_release_fresh_read_mismatch')
    }
    if (state === 'verified') { await assertFresh(plan.after, false); return { writes: 0 } }
    await assertFresh(plan.before, true)
    await ports.journal.begin(plan)
    try {
      // Check again after durable original-closer capture and immediately before PUT.
      await assertFresh(plan.before, true)
      await ports.write(plan)
      await assertFresh(plan.after, false)
      await ports.journal.verified(plan)
      return { writes: 1 }
    } catch (error) {
      await ports.journal.recovery(plan)
      // Once an intent is durable, keep the existing reconciliation path even if
      // the second read detects a concurrent change. Never turn that into a retry.
      if (error instanceof StagedReleaseNoLongerEligibleError)
        throw new Error('staged_release_reconciliation_required')
      throw error
    }
  })
}

/** Resolve an uncertain outcome using current reads only; never PUT or restore an old image. */
export async function reconcileStagedRelease(plan: StagedReleasePlan, approvedDigest: string | null, ports: StagedReleasePorts) {
  assertStagedReleasePlan(plan)
  if (approvedDigest !== plan.digest) throw new Error('exact_staged_release_approval_required')
  return ports.withFence(plan,async () => {
    if (!await ports.journal.find(plan)) throw new Error('staging_intent_missing')
    const fresh = await ports.readFresh(plan)
    if (fresh.organizationId !== plan.organizationId || fresh.leadId !== plan.leadId ||
        !fresh.targetMembershipVerified || !fresh.assignersVerified ||
        Object.entries(plan.after).some(([key,value]) => fresh.fields[key] !== value))
      throw new Error('staged_release_reconciliation_mismatch')
    await ports.journal.verified(plan)
    return {writes:0}
  })
}

/** One attempt, exactly two lead custom fields; no opportunity or status writes. */
export function createStagedReleaseWriter(apiKey: string, request: typeof fetch = fetch) {
  if (!apiKey) throw new Error('existing_close_credentials_required')
  return async (plan: StagedReleasePlan) => {
    assertStagedReleasePlan(plan)
    const response = await request(`https://api.close.com/api/v1/lead/${plan.leadId}/`, {
      method: 'PUT', headers: { Authorization: `Basic ${Buffer.from(apiKey+':').toString('base64')}`,
        'Content-Type': 'application/json' }, body: JSON.stringify(plan.after), signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) throw new Error('staged_release_write_outcome_unverified')
    await response.arrayBuffer()
  }
}
