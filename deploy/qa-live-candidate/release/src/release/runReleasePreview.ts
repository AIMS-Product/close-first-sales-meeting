import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { config as loadEnv } from 'dotenv'
import pg from 'pg'
import { fieldValue, utcTimestamp } from '../ownership/ownerSincePolicy.js'
import { CloseReleaseReader } from './closeReleaseReader.js'
import { qaDeadline, type BusinessCalendar } from './businessDays.js'
import { evaluateRelease, type OwnershipProof, type ReleasePolicy, type ReleaseResult, type ReleaseSnapshot } from './releasePolicy.js'

type Row = Record<string, unknown>
interface Configuration {
  companyId: string
  organizationId: string
  databaseHost: string
  databaseName: string
  ownerFieldId: string
  sinceFieldId: string
  overrideFieldId: string | null
  pipelineId: string
  lostStatusId: string
  protectedStatusIds: string[]
  pilotCutoff: string | null
  businessCalendar?: BusinessCalendar
  exceptions?: { approvalReference: string; untilFieldId: string; reasonFieldId: string }
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
export const ROSTER_SQL = `select u.id::text as company_user_id,u.display_name,u.status,u.sales_team_lane,a.provider_user_id
from app.company_users u join app.company_user_provider_accounts a
on a.company_id=u.company_id and a.company_user_id=u.id
where u.company_id=$1::uuid and a.provider='close' and a.source_domain='crm'
and u.sales_team_lane=1 and u.status='active' order by a.provider_user_id`
export const OWNERSHIP_SQL = `select lead_id,owner_id,event_id,since_at,verified_at
from app.close_owner_since_current where company_id=$1::uuid and owner_id=any($2::text[])
order by lead_id`

async function captureControlState(configuration: Configuration) {
  const env = process.env
  if (env['LAKEBASE_HOST'] !== configuration.databaseHost || env['LAKEBASE_DATABASE'] !== configuration.databaseName)
    throw new Error('database_scope_mismatch')
  const client = new pg.Client({
    host: env['LAKEBASE_HOST'], port: Number(env['LAKEBASE_PORT'] ?? 5432),
    user: env['LAKEBASE_USER'], password: env['LAKEBASE_PASSWORD'], database: env['LAKEBASE_DATABASE'],
    ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 15000,
    options: '-c default_transaction_read_only=on -c statement_timeout=30000',
  })
  try {
    await client.connect()
    await client.query('begin isolation level repeatable read read only')
    await client.query("select set_config('app.company_id',$1,true)", [configuration.companyId])
    const identity = (await client.query(`select current_user,current_database(),
      current_setting('transaction_read_only') as read_only,
      current_setting('transaction_isolation') as isolation,
      transaction_timestamp() as captured_at,txid_current_snapshot()::text as snapshot`)).rows[0]
    if (identity.read_only !== 'on' || identity.isolation !== 'repeatable read')
      throw new Error('readonly_snapshot_required')
    const roster: Row[] = (await client.query(ROSTER_SQL, [configuration.companyId])).rows
    const closerIds = roster.map(rep => String(rep['provider_user_id']))
    if (!closerIds.length || closerIds.some(id => !/^user_\w+$/.test(id)) || new Set(closerIds).size !== closerIds.length)
      throw new Error('invalid_or_ambiguous_roster')
    const ownership: Row[] = (await client.query(OWNERSHIP_SQL, [configuration.companyId, closerIds])).rows
    const proofs = new Map<string, OwnershipProof>(ownership.map(row => [String(row['lead_id']), {
      ownerId: String(row['owner_id']), eventId: String(row['event_id']),
      sinceAt: row['since_at'] ? new Date(String(row['since_at'])).toISOString() : null,
      verifiedAt: row['verified_at'] ? new Date(String(row['verified_at'])).toISOString() : null,
    }]))
    return { roster, closerIds, proofs, evidence: {
      identity, roster, rosterSha256: hash(JSON.stringify(roster)),
      ownershipRows: ownership.length, ownershipSha256: hash(JSON.stringify(ownership)),
      rosterQuerySha256: hash(ROSTER_SQL), ownershipQuerySha256: hash(OWNERSHIP_SQL), databaseDataWrites: 0,
    } }
  } finally {
    try { await client.query('rollback') } finally { await client.end() }
  }
}

export function validateConfiguration(value: unknown): Configuration {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_configuration')
  const configuration = value as Configuration
  if (!/^[a-f\d-]{36}$/i.test(configuration.companyId) || !/^orga_\w+$/.test(configuration.organizationId) ||
      !/^cf_\w+$/.test(configuration.ownerFieldId) || !/^cf_\w+$/.test(configuration.sinceFieldId) ||
      configuration.ownerFieldId === configuration.sinceFieldId || !/^pipe_\w+$/.test(configuration.pipelineId) ||
      !/^stat_\w+$/.test(configuration.lostStatusId) || !Array.isArray(configuration.protectedStatusIds) ||
      configuration.protectedStatusIds.some(id => !/^stat_\w+$/.test(id)) ||
      !configuration.databaseHost || !configuration.databaseName ||
      (configuration.overrideFieldId !== null && !/^cf_\w+$/.test(configuration.overrideFieldId)))
    throw new Error('invalid_configuration_scope')
  if (configuration.pilotCutoff !== null) utcTimestamp(configuration.pilotCutoff)
  if (configuration.exceptions && (!configuration.exceptions.approvalReference?.trim() ||
      !/^cf_\w+$/.test(configuration.exceptions.untilFieldId) ||
      !/^cf_\w+$/.test(configuration.exceptions.reasonFieldId))) throw new Error('unapproved_exception_configuration')
  qaDeadline('2026-10-20T12:00:00Z', configuration.businessCalendar)
  return configuration
}

async function preflight(reader: CloseReleaseReader, configuration: Configuration) {
  for (const [id, type] of [[configuration.ownerFieldId, 'user'], [configuration.sinceFieldId, 'datetime']]) {
    const field = await reader.read(`/api/v1/custom_field/lead/${id}/`)
    if (field['organization_id'] !== configuration.organizationId || field['id'] !== id ||
        field['type'] !== type || field['accepts_multiple_values'] === true)
      throw new Error('owner_field_contract_mismatch')
  }
  if (configuration.overrideFieldId)
    await reader.read(`/api/v1/custom_field/lead/${configuration.overrideFieldId}/`)
  if (configuration.exceptions) {
    for (const id of [configuration.exceptions.untilFieldId, configuration.exceptions.reasonFieldId]) {
      const field = await reader.read(`/api/v1/custom_field/lead/${id}/`)
      if (field['organization_id'] !== configuration.organizationId || field['id'] !== id)
        throw new Error('exception_field_scope_mismatch')
    }
  }
  const leadStatuses = await reader.read('/api/v1/status/lead/')
  const opportunityStatuses = await reader.read('/api/v1/status/opportunity/')
  if (!Array.isArray(leadStatuses['data']) || !Array.isArray(opportunityStatuses['data']))
    throw new Error('status_definitions_incomplete')
  const leadIds = new Set((leadStatuses['data'] as Row[]).map(row => String(row['id'])))
  if ([configuration.lostStatusId, ...configuration.protectedStatusIds].some(id => !leadIds.has(id)))
    throw new Error('configured_lead_status_missing')
  const rows = opportunityStatuses['data'] as Row[]
  if (!rows.some(row => row['pipeline_id'] === configuration.pipelineId)) throw new Error('target_pipeline_missing')
  if (rows.some(row => row['organization_id'] !== configuration.organizationId))
    throw new Error('status_scope_mismatch')
  return { leadStatuses: leadStatuses['data'], opportunityStatuses: rows,
    statusTypes: new Map(rows.map(row => [String(row['id']), String(row['type'])])) }
}

function safeError(error: unknown): string {
  return error instanceof Error && /^[a-z_0-9]+$/.test(error.message) ? error.message : 'read_or_validation_failed'
}
const rawString = (value: unknown): string | null => typeof value === 'string' && value ? value : null

async function readSnapshot(input: {
  lead: Row; reader: CloseReleaseReader; configuration: Configuration;
  proof: OwnershipProof | null; statusTypes: Map<string, string>; fields: string[];
}): Promise<ReleaseSnapshot> {
  const { lead, reader, configuration, proof } = input
  const leadId = String(lead['id'])
  const snapshot: ReleaseSnapshot = {
    leadId, ownerId: rawString(fieldValue(lead, configuration.ownerFieldId)),
    sinceAt: rawString(fieldValue(lead, configuration.sinceFieldId)),
    createdAt: String(lead['date_created']), statusId: String(lead['status_id']),
    ownershipProof: proof, deals: [], meetings: [], dealsComplete: false, meetingsComplete: false,
    stable: false, manualLost: { state: lead['status_id'] === configuration.lostStatusId ? 'unverified' : 'none' },
    exception: { state: configuration.exceptions ? 'none' : 'unknown' },
    existingOverride: configuration.overrideFieldId ? Boolean(fieldValue(lead, configuration.overrideFieldId)) : false,
    readErrors: [],
  }
  const reads = await Promise.allSettled([reader.deals(leadId, input.statusTypes), reader.meetings(leadId)])
  if (reads[0].status === 'fulfilled') { snapshot.deals = reads[0].value; snapshot.dealsComplete = true }
  else snapshot.readErrors.push(`deals_${safeError(reads[0].reason)}`)
  if (reads[1].status === 'fulfilled') { snapshot.meetings = reads[1].value; snapshot.meetingsComplete = true }
  else snapshot.readErrors.push(`meetings_${safeError(reads[1].reason)}`)
  try {
    const fresh = await reader.lead(leadId, input.fields)
    snapshot.stable = fresh['date_updated'] === lead['date_updated'] && fresh['status_id'] === lead['status_id'] &&
      fieldValue(fresh, configuration.ownerFieldId) === fieldValue(lead, configuration.ownerFieldId) &&
      fieldValue(fresh, configuration.sinceFieldId) === fieldValue(lead, configuration.sinceFieldId)
  } catch (error) { snapshot.readErrors.push(`lead_${safeError(error)}`) }
  if (configuration.exceptions) {
    const until = rawString(fieldValue(lead, configuration.exceptions.untilFieldId))
    const reason = rawString(fieldValue(lead, configuration.exceptions.reasonFieldId))
    snapshot.exception = until && reason ? { state: 'approved', until } :
      until || reason ? { state: 'unknown' } : { state: 'none' }
  }
  return snapshot
}

function increment(counts: Record<string, number>, key: string) { counts[key] = (counts[key] ?? 0) + 1 }
const csv = (values: unknown[]) => values.map(value => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',')

export async function runPreview(args: string[]): Promise<void> {
  const parsed = parseArgs({ args, strict: true, options: {
    policy: { type: 'string' }, output: { type: 'string' }, 'env-file': { type: 'string' },
    concurrency: { type: 'string', default: '12' }, limit: { type: 'string' },
  } }).values
  if (!parsed.policy || !parsed.output) throw new Error('supply_policy_and_output')
  const concurrency = Number(parsed.concurrency)
  const limit = parsed.limit ? Number(parsed.limit) : Infinity
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 24 ||
      (limit !== Infinity && (!Number.isInteger(limit) || limit < 1))) throw new Error('invalid_preview_bounds')
  if (parsed['env-file']) loadEnv({ path: parsed['env-file'], quiet: true })
  const policySource = await readFile(resolve(parsed.policy), 'utf8')
  const configuration = validateConfiguration(JSON.parse(policySource))
  const reader = new CloseReleaseReader(process.env['CLOSE_API_KEY'] ?? '', configuration.organizationId)
  const store = await captureControlState(configuration)
  const asOf = new Date().toISOString()
  const definitions = await preflight(reader, configuration)
  const fields = ['id', 'organization_id', 'status_id', 'date_created', 'date_updated',
    `custom.${configuration.ownerFieldId}`, `custom.${configuration.sinceFieldId}`,
    ...(configuration.overrideFieldId ? [`custom.${configuration.overrideFieldId}`] : []),
    ...(configuration.exceptions ? [`custom.${configuration.exceptions.untilFieldId}`, `custom.${configuration.exceptions.reasonFieldId}`] : [])]
  const inventory = await reader.inventory(store.closerIds, configuration.ownerFieldId, fields, asOf)
  const selected = inventory.slice(0, limit)
  const policy: ReleasePolicy = {
    organizationId: configuration.organizationId, closerIds: store.closerIds,
    pipelineId: configuration.pipelineId, lostStatusId: configuration.lostStatusId,
    protectedStatusIds: configuration.protectedStatusIds,
    exceptionPolicyConfirmed: Boolean(configuration.exceptions), pilotCutoff: configuration.pilotCutoff,
  }
  const output = resolve(parsed.output)
  await mkdir(output, { recursive: false, mode: 0o700 })
  const evidence: { result: ReleaseResult; snapshot: ReleaseSnapshot; hypotheticalQaDeadline: string | null }[] = []
  let cursor = 0
  const progress = setInterval(() => console.log(JSON.stringify({ stage: 'release_preview', examined: evidence.length,
    total: selected.length, closeMutations: reader.audit.mutationRequests })), 30_000)
  try {
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (cursor < selected.length) {
        const lead = selected[cursor++]
        const snapshot = await readSnapshot({ lead, reader, configuration,
          proof: store.proofs.get(String(lead['id'])) ?? null, statusTypes: definitions.statusTypes, fields })
        const result = evaluateRelease(snapshot, policy, asOf)
        evidence.push({ result, snapshot, hypotheticalQaDeadline: qaDeadline(asOf, configuration.businessCalendar) })
      }
    }))
  } finally { clearInterval(progress) }
  evidence.sort((a, b) => a.result.leadId.localeCompare(b.result.leadId))
  const decisions: Record<string, number> = {}, blocked: Record<string, number> = {}, unknown: Record<string, number> = {}
  const byCloser: Record<string, Record<string, number>> = {}
  for (const { result } of evidence) {
    increment(decisions, result.decision)
    for (const reason of result.blockedReasons) increment(blocked, reason)
    for (const reason of result.unknownReasons) increment(unknown, reason)
    const owner = result.ownerId ?? 'unowned'
    byCloser[owner] ??= {}
    increment(byCloser[owner], result.decision)
  }
  const summary = {
    readOnly: true, asOf, finishedAt: new Date().toISOString(), inventory: inventory.length, evaluated: evidence.length,
    completeInventoryEvaluated: evidence.length === inventory.length, activeLane1Closers: store.closerIds.length,
    decisions, blockedReasons: blocked, unknownReasons: unknown, byCloser,
    leadsWithUnknowns: evidence.filter(row => row.result.unknownReasons.length > 0).length,
    pilotCandidates: evidence.filter(row => row.result.pilotCandidate).length,
    passesKnownChecksExceptExceptionPolicy: evidence.filter(row => row.result.wouldPassWithoutExceptionPolicy).length,
    backlogAtObservation: evidence.filter(row => row.result.backlogAtObservation).length,
    pilotCutoff: policy.pilotCutoff, pilotAdmissionEnabled: false,
    exceptionPolicyConfirmed: policy.exceptionPolicyConfirmed,
    qaDeadlineConfigured: Boolean(configuration.businessCalendar),
    manualLostProvenanceConfirmed: false, qualificationLogicBuilt: false,
    httpAudit: reader.audit, databaseDataWrites: 0, policySha256: hash(policySource),
  }
  const detail = [csv(['lead_id', 'close_url', 'owner_id', 'decision', 'blocked_reasons', 'unknown_reasons', 'owner_since',
    'age_days', 'target_deal_id', 'trigger', 'trigger_at', 'pilot_classification', 'pilot_candidate', 'overdue_at_observation', 'passes_except_exception_policy'])]
  for (const { result } of evidence) detail.push(csv([result.leadId, `https://app.close.com/lead/${result.leadId}/`, result.ownerId,
    result.decision, result.blockedReasons.join(';'), result.unknownReasons.join(';'), result.ownerSince,
    result.ageDays?.toFixed(3), result.targetDealId, result.trigger, result.triggerAt, result.pilot,
    result.pilotCandidate, result.backlogAtObservation, result.wouldPassWithoutExceptionPolicy]))
  const report = [
    '# Lane 1 release eligibility — read-only preview', '',
    `Observed against ${asOf}; completed ${summary.finishedAt}.`, '',
    '**Zero Close mutation requests and zero database data writes. No leads were released, assigned, tagged, registered, or booked.**', '',
    `Scope: ${evidence.length.toLocaleString()} of ${inventory.length.toLocaleString()} observed leads owned by ${store.closerIds.length} currently active Lane 1 closers in the company roster. Inactive/former closers and owners outside that roster are outside this preview.`, '',
    '| Decision | Leads |', '| --- | ---: |',
    ...Object.entries(decisions).map(([key, count]) => `| ${key} | ${count.toLocaleString()} |`), '',
    `${summary.passesKnownChecksExceptExceptionPolicy.toLocaleString()} leads pass the known age, ownership, deal, meeting, and override checks but remain held while Joe's exception policy is unconfirmed. These are not approved releases.`, '',
    '## Pilot and operating gates', '',
    `- Pilot cutoff: ${policy.pilotCutoff ?? 'not configured; no pilot admission'}. ${summary.backlogAtObservation.toLocaleString()} leads have a known trigger before this observation and are backlog at this boundary. Backfilling an ownership date does not admit the lead to the pilot.`,
    `- Joe exception policy: ${policy.exceptionPolicyConfirmed ? 'configured with approval reference' : 'unconfirmed; proposed 14-day/one-extension limits are not applied'}. Existing reassignment overrides are held for review, not assumed Joe approval.`,
    `- QA holiday/entry-day/cutoff convention: ${summary.qaDeadlineConfigured ? 'explicit configuration supplied' : 'not configured; no deadline guessed'}. Five business days in America/Chicago is supported by the calculator.`,
    '- Manual Lost: current Lost status alone cannot prove a human-triggered release or its date. Early manual-Lost cases remain unknown until trusted manual-event provenance is supplied. A verified 30-day ownership trigger can be evaluated independently.',
    '- Qualified-and-ready logic is unbuilt. QA staffing, writer coordination, and downstream routing are outside this observe-only milestone.', '',
    '## Protection and uncertainty reasons', '', '| Reason | Leads |', '| --- | ---: |',
    ...Object.entries({ ...blocked, ...unknown }).sort((a, b) => b[1] - a[1]).map(([reason, count]) => `| ${reason} | ${count.toLocaleString()} |`), '',
    'Reason counts overlap: a lead can have several protections and evidence gaps. Known blockers take precedence in the headline decision; every unknown reason is retained in the detail.', '',
    '## Evidence and limits', '',
    'Ownership clocks must match both the current Close field/owner and the verified worker intent with a provider event identity. All opportunity pages and all meeting pages are read; won deals always block. The target is the unique active deal owned by the current closer in the configured pipeline, otherwise the unique lost deal. Multiple candidates hold for review; every other active deal blocks regardless of owner or pipeline. Canceled meetings are ignored; actual future/in-progress meetings block even with stale status.', '',
    'The current lead revision, owner, status and ownership date are checked again after the related-object reads. This is a multi-request live preview, not an atomic Close snapshot or a release authorization. Meetings/deals may change after observation; live protections must be re-read before any later apply. Partial or failed pages are held unknown. The database read used a separate repeatable-read, read-only transaction with the existing credentials.', '',
    'See [lead detail](lead-detail.csv), [summary](summary.json), [full evidence](evidence.json), and [source identity](source-identity.json).',
  ].join('\n') + '\n'
  const files: Record<string, string> = { 'summary.json': JSON.stringify(summary, null, 2),
    'evidence.json': JSON.stringify(evidence), 'source-identity.json': JSON.stringify(store.evidence, null, 2),
    'policy.json': policySource, 'status-definitions.json': JSON.stringify({ lead: definitions.leadStatuses, opportunities: definitions.opportunityStatuses }),
    'lead-detail.csv': detail.join('\n') + '\n', 'report.md': report }
  for (const [name, contents] of Object.entries(files)) await writeFile(resolve(output, name), contents, { mode: 0o600, flag: 'wx' })
  await writeFile(resolve(output, 'manifest.json'), JSON.stringify({ readOnly: true,
    files: Object.fromEntries(Object.entries(files).map(([name, contents]) => [name, hash(contents)])) }, null, 2), { mode: 0o600, flag: 'wx' })
  console.log(JSON.stringify({ stage: 'release_preview_complete', ...summary, output }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runPreview(process.argv.slice(2)).catch(error => {
    console.error(JSON.stringify({ event: 'release_preview_failed', code: safeError(error), closeMutations: 0 }))
    process.exitCode = 1
  })
}
