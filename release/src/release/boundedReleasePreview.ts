import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { fieldValue, utcTimestamp } from '../ownership/ownerSincePolicy.js'
import { evaluateRelease, type ReleaseSnapshot, type ReleasePolicy } from './releasePolicy.js'
import { qaDeadline } from './businessDays.js'

type Row = Record<string, unknown>
interface EvidenceRow {
  lead: Row; fresh: Row; proof: Row; deals: Row[]; meetings: Row[]; capturedAt: string
  dealsComplete?: boolean; meetingsComplete?: boolean
}
export interface BoundedEvidence {
  companyId: string; organizationId: string; closerIds: string[]; fields: Record<string, string>
  databaseIdentity: Row; statuses: { lead: Row[]; opportunity: Row[] }; rows: EvidenceRow[]
  httpTrace: { method: string; path: string; http_status: number }[]
  closeMutationRequests: number; databaseDataWrites: number; historyRequests: number
}
const COMPANY = '88a28173-2a61-4cbb-92ea-f6b8be4592f3'
const ORG = 'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC'
const LEGACY_WON = 'stat_ZA4DFlp3JeGCpqLVoQxIEGfd3WNxAqdM5RrHQrzrpm6'
const LOST = 'stat_aR2jBa8YnTNZmHAnPsnlQuinBdaXpSBCkZGP3UvoBlV'
const DNC = 'stat_U9MI7pqsvIjceTv3pCU7b1EghO8Q83h1HUcL6fGVyi6'
const LEAD_WON = 'stat_0oW3iRpVp9z5DJq0cuwI1HgR0XhHAhykEPPIq4TFsxd'
const text = (value: unknown) => typeof value === 'string' ? value : null
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const count = (values: string[]) => Object.fromEntries([...new Set(values)].sort().map(key => [key, values.filter(value => value === key).length]))
function sourceInstant(value: unknown): number | null {
  if (typeof value !== 'string') return null
  try { return Date.parse(utcTimestamp(value)) } catch { return null }
}
function validate(raw: BoundedEvidence): void {
  if (raw.companyId !== COMPANY || raw.organizationId !== ORG || !Array.isArray(raw.rows) ||
      raw.rows.length < 1 || raw.rows.length > 5 || new Set(raw.rows.map(row => row.lead.id)).size !== raw.rows.length ||
      raw.closeMutationRequests !== 0 || raw.databaseDataWrites !== 0 || raw.historyRequests !== 0 ||
      raw.databaseIdentity?.read_only !== 'on' || raw.databaseIdentity?.isolation !== 'repeatable read' ||
      !Array.isArray(raw.httpTrace) || raw.httpTrace.some(request =>
        !(request.method==='GET'||(request.method==='POST'&&request.path==='/data/search/')) ||
        request.http_status !== 200 || request.path.startsWith('/event/')) ||
      !Array.isArray(raw.closerIds) || !raw.closerIds.length || raw.closerIds.some(id => !/^user_\w+$/.test(id)) ||
      new Set(raw.closerIds).size !== raw.closerIds.length)
    throw new Error('bounded_readonly_scoped_evidence_required')
  for (const rows of [raw.statuses.lead, raw.statuses.opportunity]) {
    if (!Array.isArray(rows) || rows.some(row => row.organization_id !== ORG) ||
        new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('status_scope_or_identity_mismatch')
  }
  if (![LOST, DNC, LEAD_WON].every(id => raw.statuses.lead.some(row => row.id === id)))
    throw new Error('protected_status_contract_missing')
  for (const row of raw.rows) {
    if (row.lead.organization_id !== ORG || row.fresh.organization_id !== ORG || row.fresh.id !== row.lead.id ||
        row.proof.lead_id !== row.lead.id || row.dealsComplete !== true || row.meetingsComplete !== true ||
        !/^lead_\w+$/.test(String(row.lead.id)) ||
        [...row.deals, ...row.meetings].some(object => object.organization_id !== ORG || object.lead_id !== row.lead.id))
      throw new Error('complete_lead_scope_required')
    utcTimestamp(row.capturedAt)
  }
}

/** Offline, at most five already-read leads. No admission, journal or writer imports. */
export function compareBoundedEvidence(raw: BoundedEvidence) {
  validate(raw)
  const policy: ReleasePolicy = { organizationId: ORG, closerIds: raw.closerIds,
    pipelineId: 'pipe_78hyBUVS7IKikGEmstObu1', lostStatusId: LOST, protectedStatusIds: [DNC, LEAD_WON],
    exceptionPolicyConfirmed: false, pilotCutoff: null }
  const definitions = new Map(raw.statuses.opportunity.map(status => [status.id, status.type]))
  const rows = raw.rows.map(row => {
    const value = (key: string) => fieldValue(row.lead, raw.fields[key])
    const release: ReleaseSnapshot = {
      leadId: String(row.lead.id), ownerId: text(value('owner')), sinceAt: text(value('since')),
      createdAt: String(row.lead.date_created), statusId: String(row.lead.status_id),
      ownershipProof: { ownerId: text(row.proof.owner_id), sinceAt: text(row.proof.since_at),
        eventId: String(row.proof.event_id), verifiedAt: text(row.proof.verified_at) },
      deals: row.deals.map(deal => {
        const definition = definitions.get(deal.status_id)
        const statusType = deal.status_id === LEGACY_WON ? 'won' :
          definition === deal.status_type && ['won','lost','active'].includes(String(definition)) ? definition : 'unknown'
        return { id: String(deal.id), statusId: String(deal.status_id), leadId: String(deal.lead_id),
          ownerId: text(deal.user_id), pipelineId: String(deal.pipeline_id), statusType: statusType as 'won'|'lost'|'active'|'unknown' }
      }),
      meetings: row.meetings.map(meeting => ({ id: String(meeting.id), leadId: String(meeting.lead_id),
        startsAt: text(meeting.starts_at), endsAt: text(meeting.ends_at), status: String(meeting.status), source: text(meeting.source) })),
      dealsComplete: true, meetingsComplete: true, stable: JSON.stringify(row.lead) === JSON.stringify(row.fresh),
      manualLost: { state: row.lead.status_id === LOST ? 'unverified' : 'none' },
      exception: { state: 'unknown' }, existingOverride: ![undefined, null, '', 'No'].includes(value('override') as string),
      readErrors: [],
    }
    // psycopg serializes timestamptz with a space; normalize trusted DB timestamps, not CRM fields.
    for (const key of ['sinceAt','verifiedAt'] as const) {
      const stamp = release.ownershipProof![key]
      const instant = stamp ? new Date(stamp) : null
      release.ownershipProof![key] = instant && Number.isFinite(instant.getTime()) ? instant.toISOString() : null
    }
    const result = evaluateRelease(release, policy, row.capturedAt)
    const now = Date.parse(row.capturedAt)
    const since = sourceInstant(release.sinceAt)
    // Independent direct predicates compare source rows at the same recorded boundary.
    // This does not assert that an unverified/manual event or an unresolved policy is safe.
    const checks = {
      ageDays: since === null ? null : (now - since) / 86400000,
      futureOrInProgressMeeting: row.meetings.some(meeting => {
        const start = sourceInstant(meeting.starts_at), end = sourceInstant(meeting.ends_at)
        return meeting.status !== 'canceled' && start !== null &&
          (start >= now || (start < now && end !== null && end > now))
      }),
      wonDeal: row.deals.some(deal => deal.status_id === LEGACY_WON || definitions.get(deal.status_id) === 'won'),
      otherActiveDeal: (()=>{
        const active=row.deals.filter(deal=>definitions.get(deal.status_id)==='active'&&deal.status_id!==LEGACY_WON)
        // A lone foreign-owned deal has no verified release target. The policy
        // holds it as missing-target evidence; two active deals guarantee "other".
        return active.length>1 || (result.targetDealId!==null && active.some(deal=>deal.id!==result.targetDealId))
      })(),
    }
    const comparisons = {
      age: checks.ageDays === result.ageDays,
      futureMeeting: checks.futureOrInProgressMeeting === result.blockedReasons.includes('future_or_in_progress_meeting'),
      wonDeal: checks.wonDeal === result.blockedReasons.includes('won_deal'),
      otherActiveDeal: checks.otherActiveDeal === result.blockedReasons.includes('other_active_deal'),
      unknownHold: result.unknownReasons.includes('exception_policy_or_evidence_unconfirmed') && !result.pilotCandidate,
      noBacklogAdmission: result.pilot === (result.triggerAt ? 'cutoff_unset' : 'not_due') && !result.pilotCandidate,
    }
    const failed = Object.entries(comparisons).filter(([, passed]) => !passed).map(([key]) => key)
    if (failed.length) throw new Error(`bounded_source_comparison_failed:${release.leadId}:${failed.join(',')}`)
    return { observedAt: row.capturedAt, result, directSourceChecks: checks, comparisons, proposedChanges: [],
      qaDeadline: qaDeadline(row.capturedAt), manualLostEvidence: release.manualLost.state }
  })
  return { summary: { mode: 'milestone_1_observe_only', evaluated: rows.length,
    decisions: count(rows.map(row => row.result.decision)),
    blockedReasons: count(rows.flatMap(row => row.result.blockedReasons)),
    unknownReasons: count(rows.flatMap(row => row.result.unknownReasons)),
    leadsWithUnknowns: rows.filter(row => row.result.unknownReasons.length).length,
    dueTriggers: rows.filter(row => row.result.triggerAt).length,
    comparisonsPassed: rows.length * 6, pilotCandidates: 0, executableAdmissions: 0,
    proposedChanges: [], pilotCutoff: null, productionActivation: false,
    closeGetRequests: raw.httpTrace.length, closeMutationRequests: 0, databaseDataWrites: 0, historyRequests: 0,
    scope: 'At most five current owner intervals nearest 30 days. Diagnostic sample, not a population audit or launch cohort.' },
    policy, databaseIdentity: raw.databaseIdentity, rows }
}

export async function runBoundedReleasePreview(args: string[]) {
  const { values } = parseArgs({ args, strict: true, options: { input: { type: 'string' }, output: { type: 'string' } } })
  if (!values.input || !values.output) throw new Error('input_and_output_required')
  const input = await readFile(resolve(values.input), 'utf8')
  const preview = compareBoundedEvidence(JSON.parse(input))
  const report = ['# Milestone 1 — bounded observe-only comparison', '',
    `Compared ${preview.summary.evaluated} leads at their recorded observation times; ${preview.summary.comparisonsPassed} source checks passed.`, '',
    '**Exact proposed production changes: none. Zero executable admissions.**', '',
    '## Counts', '', '```json', JSON.stringify(preview.summary, null, 2), '```', '',
    '## Per-lead decisions', '', ...preview.rows.flatMap(row => [
      `### ${row.result.leadId}`, '', `Observed: ${row.observedAt}. Decision: **${row.result.decision}**.`, '',
      `Owner since: ${row.result.ownerSince}; age: ${row.result.ageDays?.toFixed(4)} days.`, '',
      `Explicit target deal: ${row.result.targetDealId ?? 'unresolved'}. Trigger: ${row.result.triggerAt ?? 'none'}.`, '',
      `Blocked: ${row.result.blockedReasons.join(', ') || 'none'}.`, '',
      `Unknown: ${row.result.unknownReasons.join(', ') || 'none'}.`, '',
      'Pilot candidate: false. QA deadline: unconfigured. Proposed changes: [].', '',
    ]), '## Limits and next acceptance gates', '',
    'The bounded sample supplements the fixture matrix; it does not certify the entire closer population. The current active Lane 1 roster is evaluated under the 30-day rule, with no SMS active-closer exclusion. All returned meeting/deal pages completed. Close reads are not an atomic provider snapshot; every later write needs fresh protections.', '',
    'Joe’s exception policy and trusted manual-Lost event evidence remain unresolved. Unrecognized calendar statuses remain held. The five-business-day calculator is tested with explicit fixture calendars; holiday, entry-day and cutoff approval remains required before live use. No pilot cutoff is assumed, so existing overdue records remain untouched.', '',
    'Milestone 2 additionally requires QA staffing, agreed source-origin mapping adoption, the PostgreSQL hold/journal adapter, writer coordination, migrations/grants review, an approved fresh cohort and independent controlled admission/readback/replay. It has not been started by this report.', '',
  ].join('\n')
  const output = resolve(values.output)
  await mkdir(output, { recursive: false, mode: 0o700 })
  const files = { 'preview.json': JSON.stringify(preview, null, 2), 'report.md': report }
  for (const [name, contents] of Object.entries(files)) await writeFile(resolve(output, name), contents, { mode: 0o600, flag: 'wx' })
  await writeFile(resolve(output, 'manifest.json'), JSON.stringify({ inputSha256: hash(input),
    files: Object.fromEntries(Object.entries(files).map(([name, contents]) => [name, hash(contents)])) }, null, 2), { mode: 0o600, flag: 'wx' })
  console.log(JSON.stringify(preview.summary))
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  runBoundedReleasePreview(process.argv.slice(2)).catch(error => { console.error(error instanceof Error ? error.message : 'preview_failed'); process.exitCode = 1 })
