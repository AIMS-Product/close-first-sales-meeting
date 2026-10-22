/** Read-only validation of an execution chunk against the approved pool and current sources. */
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { assertStagedReleasePlan, releaseDigest, RELEASE_BATCH_FIELD as BATCH,
  RELEASE_OWNER_FIELD as OWNER, RELEASE_ORG, type StagedReleasePlan } from '../src/release/stagedRelease.js'
import { resolveFirstCallClock } from '../src/release/firstCallClock.js'
import { initialWaveDecision } from './initial_wave_policy.js'
type Row = Record<string, any>
const directory = resolve(process.argv[2] ?? '')
if (process.argv.length !== 3) throw Error('chunk_directory_required')
const root = resolve(directory, '../../../..')
const read = async (path: string) => JSON.parse(await readFile(path, 'utf8'))
const raw = await read(join(directory, 'preflight.json'))
const plans: StagedReleasePlan[] = raw.plans
const pool: Row[] = await read(join(root, 'evidence/approved-initial-pool-3900-20261022/candidates.json'))
const frozen = new Map(pool.map(row => [row.leadId, row]))
const proofMap = new Map<string, Row>(raw.proofs.map((row: Row) => [row.lead_id, row]))
const leads = new Map<string, Row>(raw.leads.map((row: Row) => [row.id, row]))
if (!plans.length || plans.length > 50 || new Set(plans.map(p => p.leadId)).size !== plans.length ||
  raw.organizationId !== RELEASE_ORG || !raw.meetingsComplete || !raw.tasksComplete || raw.productionWrites !== 0)
  throw Error('chunk_capture_contract_invalid')
const instant = (value: any) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null
const results = plans.map(plan => {
  assertStagedReleasePlan(plan)
  const candidate = frozen.get(plan.leadId), lead = leads.get(plan.leadId), proof = proofMap.get(plan.leadId)
  if (!candidate || !lead || lead.organization_id !== RELEASE_ORG || candidate.ownerId !== plan.originalCloserId ||
      candidate.ownerName !== plan.originalCloserName) throw Error('chunk_scope_changed')
  const issues: string[] = []
  if ((lead['custom.'+OWNER] ?? null) !== plan.before['custom.'+OWNER] ||
      (lead['custom.'+BATCH] ?? null) !== plan.before['custom.'+BATCH]) issues.push('approved_before_values_changed')
  const meetings = raw.meetings.filter((meeting: Row) => meeting.lead_id === plan.leadId)
  let anchor: string | null = null
  if (candidate.poolAdmissionBasis === 'user_approved_initial_wave_historical_ownership') anchor = candidate.firstKnownOwnedAt
  else {
    if (!proof || proof.owner_id !== candidate.ownerId || proof.event_id !== candidate.ownershipEventId ||
        instant(proof.since_at) !== instant(candidate.genuineAssignedAt)) issues.push('ownership_stint_changed')
    const clock = resolveFirstCallClock({organizationId:RELEASE_ORG,leadId:plan.leadId,ownerId:plan.originalCloserId,
      ownershipEventId:proof?.event_id ?? '',assignedAt:instant(proof?.since_at) ?? '',closerIds:raw.closerIds,
      meetings,complete:!issues.length,asOf:raw.asOf})
    if (clock.state === 'verified') anchor = clock.scheduledAt
    else if (clock.state === 'awaiting_first_booking') anchor = instant(proof?.since_at)
    else issues.push(...clock.reasons)
  }
  const decision = initialWaveDecision({since:anchor,manualExclusion:lead['custom.'+raw.exclusionFieldId],meetings,
    tasks:raw.tasks.filter((task: Row) => task.lead_id === plan.leadId),meetingsComplete:true,tasksComplete:true,
    stable:!issues.length,asOf:raw.asOf})
  return {leadId:plan.leadId,clear:decision.decision === 'candidate' && !issues.length,
    reasons:[...decision.reasons,...decision.issues,...issues],effectiveAnchor:anchor,
    evidenceDigest:releaseDigest({lead,proof,meetings,decision})}
})
await writeFile(join(directory,'checks.json'),JSON.stringify({asOf:raw.asOf,results,productionWrites:0},null,2)+'\n',{flag:'wx',mode:0o600})
console.log(JSON.stringify({checked:results.length,clear:results.filter(r => r.clear).length}))
