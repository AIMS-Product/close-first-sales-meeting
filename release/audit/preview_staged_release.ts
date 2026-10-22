/** Exact two-field proposal for the frozen initial pool; saved evidence only, no apply mode. */
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { resolveFirstCallClock } from '../src/release/firstCallClock.js'
import { initialWaveDecision } from './initial_wave_policy.js'
import { planStagedRelease, releaseDigest, RELEASE_OWNER_FIELD as OWNER, RELEASE_BATCH_FIELD as BATCH,
  RELEASE_STAGING_OWNER } from '../src/release/stagedRelease.js'
type Row = Record<string, any>
const directory = resolve(process.argv[2] ?? '')
if (process.argv.length !== 3) throw Error('saved_capture_directory_required')
const read = async (name: string): Promise<any> => JSON.parse(await readFile(join(directory,name),'utf8'))
const sha = (value: Buffer) => createHash('sha256').update(value).digest('hex')
const capture = await read('capture.json'), manifest = await read('capture-manifest.json')
for (const [name, hash] of Object.entries(manifest.files)) {
  if (!/^[\w.-]+\.json$/.test(name) || sha(await readFile(join(directory,name))) !== hash) throw Error('capture_hash_changed')
}
const poolBytes = await readFile(resolve(directory,'../..',capture.poolPath))
if (sha(poolBytes) !== capture.poolSha256) throw Error('approved_pool_changed')
const pool: Row[] = JSON.parse(poolBytes.toString()), start = await read('leads-start.json'), end = await read('leads-end.json')
const ownership = await read('ownership-end.json'), oldOwnership = await read('ownership-start.json')
const meetings = await read('meetings.json'), tasks = await read('tasks-clear.json'), defs = await read('definitions.json')
const exclusion = 'cf_dOgbJRRRYimvIh9POsEsQpGhX7rI3Dm8gz0RheQeL73'
if (capture.productionWrites !== 0 || capture.activation !== false || pool.length !== 3900 ||
  ownership.identity.read_only !== 'on' || oldOwnership.identity.read_only !== 'on' ||
  !meetings.complete || !tasks.complete ||
  defs.owner.id !== OWNER || defs.owner.type !== 'user' || defs.owner.accepts_multiple_values !== false ||
  defs.batch.id !== BATCH || defs.batch.type !== 'text' || defs.batch.accepts_multiple_values !== false ||
  Object.values(defs).some((d: any) => d.organization_id !== capture.organizationId)) throw Error('capture_contract_unverified')
const index = (rows: Row[], key: string) => {
  const result = new Map<string,Row>(rows.map(r => [r[key],r]))
  if (result.size !== rows.length) throw Error('duplicate_source_identity')
  return result
}
const leads = index(end.rows,'id'), previous = index(start.rows,'id'), proofs = index(ownership.proofs,'lead_id'), older = index(oldOwnership.proofs,'lead_id')
if (leads.size !== 3900 || previous.size !== 3900 || capture.leadIds.length !== 3900 ||
    pool.some(row => !leads.has(row.leadId) || !previous.has(row.leadId))) throw Error('frozen_pool_coverage_incomplete')
const covered = new Set<string>(meetings.lead_ids)
const group = (rows: Row[]) => {
  const result = new Map<string,Row[]>(), ids = new Set<string>()
  for (const row of rows) {
    if (!row.id || ids.has(row.id) || row.organization_id !== capture.organizationId) throw Error('protection_scope_invalid')
    ids.add(row.id); result.set(row.lead_id,[...(result.get(row.lead_id) ?? []),row])
  }
  return result
}
const calendars = group(meetings.rows), taskMap = group(tasks.rows)
const same = (a: unknown,b: unknown) => releaseDigest(a) === releaseDigest(b)
const value = (lead: Row,field: string) => lead['custom.'+field] ?? null
const relevant = (lead: Row) => [value(lead,OWNER),value(lead,BATCH),value(lead,exclusion)]
const instant = (date: any) => typeof date === 'string' && Number.isFinite(Date.parse(date)) ? new Date(date).toISOString() : null
const rows = pool.map(candidate => {
  const id = candidate.leadId, lead = leads.get(id)!, before = previous.get(id)!, proof = proofs.get(id), old = older.get(id)
  if (lead.organization_id !== capture.organizationId || before.organization_id !== capture.organizationId) throw Error('foreign_lead')
  const issues: string[] = []
  if (value(lead,OWNER) !== candidate.ownerId) issues.push('current_owner_changed_since_approved_pool')
  let anchor: string | null = null, basis = candidate.clockBasis, clock = null
  if (candidate.poolAdmissionBasis === 'user_approved_initial_wave_historical_ownership') {
    anchor = candidate.firstKnownOwnedAt
  } else {
    if (!proof || !old || proof.owner_id !== candidate.ownerId || proof.event_id !== candidate.ownershipEventId ||
        instant(proof.since_at) !== instant(candidate.genuineAssignedAt) ||
        !same([proof.owner_id,proof.event_id,proof.since_at],[old.owner_id,old.event_id,old.since_at]))
      issues.push('ownership_stint_changed_or_unverified')
    clock = resolveFirstCallClock({organizationId:capture.organizationId,leadId:id,ownerId:candidate.ownerId,
      ownershipEventId:proof?.event_id ?? '',assignedAt:instant(proof?.since_at) ?? '',
      closerIds:capture.closerIds,meetings:calendars.get(id) ?? [],complete:covered.has(id) && !issues.length,asOf:capture.asOf})
    if (clock.state === 'verified') { anchor = clock.scheduledAt; basis = 'first_scheduled_meeting_including_canceled' }
    else if (clock.state === 'awaiting_first_booking') { anchor = instant(proof?.since_at); basis = 'continuous_ownership_no_first_booking' }
    else issues.push(...clock.reasons)
  }
  const decision = initialWaveDecision({since:anchor,manualExclusion:value(lead,exclusion),meetings:calendars.get(id) ?? [],
    tasks:taskMap.get(id) ?? [],meetingsComplete:covered.has(id),tasksComplete:tasks.complete,
    stable:same(relevant(lead),relevant(before)),asOf:capture.asOf})
  let plan = null
  if (decision.decision === 'candidate' && !issues.length) {
    try {
      plan = planStagedRelease({leadId:id,organizationId:capture.organizationId,originalCloserId:candidate.ownerId,
        originalCloserName:candidate.ownerName,currentBatch:value(lead,BATCH),capturedAt:capture.asOf,
        ageEvidenceDigest:releaseDigest({candidate,clock}),protectionDigest:releaseDigest({decision,lead,asOf:capture.asOf})})
    } catch (error) { issues.push(error instanceof Error ? error.message : 'plan_invalid') }
  }
  return {leadId:id,name:lead.display_name,originalCloser:candidate.ownerName,ageBasis:basis,
    ...decision,issues:[...decision.issues,...issues],decision:decision.decision === 'candidate' && issues.length ? 'unresolved' : decision.decision,
    tag:plan?.tag ?? null,plan,executable:false}
})
const plans = rows.flatMap(row => row.plan ? [row.plan] : [])
const counts = (values: string[]) => Object.fromEntries([...new Set(values)].sort().map(key => [key,values.filter(v => v === key).length]))
const summary = {asOf:capture.asOf,poolScope:rows.length,proposed:plans.length,
  excluded:rows.filter(r => r.decision === 'excluded').length,unresolved:rows.filter(r => r.decision === 'unresolved').length,
  proposedByOriginalCloser:counts(rows.filter(r => r.plan).map(r => r.originalCloser)),
  reasons:counts(rows.flatMap(r => [...r.reasons,...r.issues])),
  targetOwner:{id:RELEASE_STAGING_OWNER,name:'Dom Ellis',purpose:'Temporary holding owner until QA rollout'},
  exactChangedFields:['Lead Owner','Lead Batch'],tagFormat:'Released - [Original Closer Name]',
  fieldAssignments:plans.length*2,maximumLeadPutRequests:plans.length,
  productionWrites:0,activation:false,approvalRequired:true,
  batchDigest:releaseDigest(plans.map(p => p.digest)),
  priorExcludedLeadsAdded:0,qaAdmissionStarted:false,
  recurringMaintenance:'Deferred until cleanup is approved and verified; no schedule/deployment changed.'}
const save = (name: string,data: unknown) => writeFile(join(directory,name),JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600})
await save('staged-screening.json',rows);await save('staged-plans.json',plans);await save('staged-summary.json',summary)
await save('staged-approval.example.json',{batchDigest:summary.batchDigest,approved:false,approvalReference:null})
const esc = (v: unknown) => String(v ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
await writeFile(join(directory,'staged-preview.html'),`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Release to Dom — two-field preview</title><style>body{font:15px system-ui;color:#172338;background:#f7f8fa;margin:30px}main{background:white;padding:24px}table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:10px;border-bottom:1px solid #ddd}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f1f4f7;padding:16px}.scroll{overflow-x:auto}input{padding:12px;width: min(500px,90%);margin:16px 0}</style><main><h1>Release to Dom · ${plans.length.toLocaleString()} proposed leads</h1><p>Temporary holding owner: <strong>Dom Ellis</strong>. Lead Batch appends <strong>Released - [Original Closer]</strong>, preserving existing text.</p><p><strong>No production changes. Approval pending.</strong> Snapshot ${esc(capture.asOf)}. ${summary.excluded} excluded, ${summary.unresolved} unresolved within the frozen 3,900. Tom remains outside this pool.</p><p>Exactly two custom fields per lead in one request. The existing owner-since worker may subsequently update the ownership date; existing owner-to-opportunity automation can later synchronize non-won opportunity owners to the new lead owner. This proposal sends no date, status or opportunity updates.</p><p>No QA admission/deadline starts. Historical-owner additions retain their approved evidence basis without invented assignment dates.</p><details><summary>Summary and approval digest</summary><pre>${esc(JSON.stringify(summary,null,2))}</pre></details><label for="search">Find a lead or closer</label><br><input id="search" type="search" placeholder="Search"><div class="scroll"><table><thead><tr><th>Lead</th><th>Original closer</th><th>Result</th><th>Exact before / after</th></tr></thead><tbody>${rows.map(row => `<tr><td>${esc(row.name)}<br>${esc(row.leadId)}</td><td>${esc(row.originalCloser)}</td><td>${esc(row.plan?'Proposed':row.decision)}<br>${esc([...row.reasons,...row.issues].join(', '))}</td><td><details><summary>${esc(row.tag ?? 'No change')}</summary><pre>${esc(JSON.stringify(row.plan?{before:row.plan.before,after:row.plan.after}:null,null,2))}</pre></details></td></tr>`).join('')}</tbody></table></div></main><script>const rows=[...document.querySelectorAll('tbody tr')];document.querySelector('#search').addEventListener('input',e=>{for(const row of rows)row.hidden=!row.textContent.toLowerCase().includes(e.target.value.toLowerCase())})</script></html>`,{flag:'wx',mode:0o600})
await save('staged-manifest.json',{captureManifestSha256:sha(await readFile(join(directory,'capture-manifest.json'))),
  files:Object.fromEntries(await Promise.all(['staged-screening.json','staged-plans.json','staged-summary.json','staged-approval.example.json','staged-preview.html'].map(async name => [name,sha(await readFile(join(directory,name)))])))})
console.log(JSON.stringify(summary,null,2))
