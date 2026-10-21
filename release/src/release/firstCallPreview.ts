import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { fieldValue, utcTimestamp } from '../ownership/ownerSincePolicy.js'
import { compareBoundedEvidence, type BoundedEvidence } from './boundedReleasePreview.js'
import { FIRST_CALL_CLOCK_VERSION, resolveFirstCallClock } from './firstCallClock.js'

type Row = Record<string, unknown>
export type FirstCallEvidence = BoundedEvidence & {
  firstCallEvidence: true
  firstCallClassificationSha256: string
  closerRoster: { provider_user_id: string; display_name: string }[]
}
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const text = (value: unknown) => typeof value === 'string' ? value : null
const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
const date = (value: string | null) => {
  if (value === null) return 'Unset'
  const instant = new Date(value)
  if (!Number.isFinite(instant.getTime())) return 'Unverified date'
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).format(instant)
}
const releaseLabel = (row: { releaseIssues: string[]; clock: { state: string; thirtyDaysReached: boolean } }) => {
  if (row.releaseIssues.includes('won_deal')) return 'Protected: won deal — no changes'
  if (row.releaseIssues.includes('protected_lead_status')) return 'Protected lead status — no changes'
  if (row.releaseIssues.includes('future_or_in_progress_meeting')) return 'Blocked: future meeting'
  if (row.releaseIssues.includes('other_active_deal')) return 'Blocked: another active deal'
  if (row.clock.state === 'unknown') return 'Hold: confirm first call / reschedule'
  if (row.clock.state === 'awaiting_replacement') return 'Waiting for replacement; no countdown'
  if (row.clock.state === 'awaiting_first_booking') return 'Waiting for first call booking'
  return row.clock.thirtyDaysReached ? '30 days reached; QA handoff pending' : 'Not yet 30 days'
}

/** Reuses the bounded eligibility comparison; only the date proposal uses the new clock. */
export function buildFirstCallPreview(raw: FirstCallEvidence) {
  const previous = compareBoundedEvidence(raw)
  if (raw.firstCallEvidence !== true || !/^[a-f0-9]{64}$/.test(raw.firstCallClassificationSha256) ||
      !Array.isArray(raw.closerRoster) || raw.closerIds.some(id =>
        raw.closerRoster.filter(rep => rep.provider_user_id === id && rep.display_name).length !== 1))
    throw new Error('native_first_call_evidence_and_classification_required')
  const rows = raw.rows.map((row, index) => {
    const old = previous.rows[index].result
    let assignedAt: string | null = null
    try { assignedAt = utcTimestamp(String(row.proof.since_at).replace(' ', 'T')) }
    catch { assignedAt = null }
    const clock = resolveFirstCallClock({ organizationId: raw.organizationId,
      leadId: old.leadId, ownerId: old.ownerId ?? '', ownershipEventId: String(row.proof.event_id),
      assignedAt: assignedAt ?? '', closerIds: raw.closerIds, meetings: row.meetings, complete: row.meetingsComplete === true,
      asOf: row.capturedAt })
    const dateIssues = old.unknownReasons.filter(reason =>
      ['ownership_provenance_missing_or_mismatched', 'lead_changed_during_read', 'incomplete_meeting_read',
        'duplicate_or_missing_meeting_identity', 'meeting_scope_mismatch'].includes(reason))
    if (assignedAt === null) dateIssues.push('assignment_source_date_invalid')
    if (row.proof.ownership_unfinished !== false) dateIssues.push('ownership_worker_pending_or_unknown')
    // A clock correction is not a reason to edit protected/won records in this pilot.
    dateIssues.push(...old.blockedReasons.filter(reason => ['won_deal', 'protected_lead_status'].includes(reason)))
    if (clock.state === 'unknown') dateIssues.push(...clock.reasons)
    const before = text(fieldValue(row.lead, raw.fields.since))
    const after = clock.scheduledAt
    const proposedDateChange = dateIssues.length || (before === null && after === null) ||
      (before !== null && after !== null && utcTimestamp(before) === after) ? null : {
        leadId: old.leadId, fieldId: raw.fields.since, fieldName: 'Current Owner Since', before, after,
      }
    const releaseIssues = [...old.blockedReasons.filter(reason => reason !== 'ownership_under_30_days'),
      ...old.unknownReasons, ...dateIssues]
    if (!clock.thirtyDaysReached) releaseIssues.push(clock.state === 'verified' ? 'first_call_under_30_days' : 'first_call_clock_unset')
    releaseIssues.push('qa_rep_not_designated', 'shared_assigner_and_date_writer_cutover_pending', 'pilot_cutoff_and_allowlist_unapproved')
    return { leadId: old.leadId, leadName: text(row.lead.display_name) ?? old.leadId,
      originalCloserId: old.ownerId,
      originalCloserName: raw.closerRoster.find(rep => rep.provider_user_id === old.ownerId)?.display_name ?? old.ownerId,
      genuineAssignedAt: assignedAt, ownershipEventId: old.ownershipEventId,
      currentOwnedSince: before, proposedOwnedSince: dateIssues.length ? undefined : after,
      clock, dateIssues: [...new Set(dateIssues)].sort(), proposedDateChange,
      observedAt: row.capturedAt, releaseIssues: [...new Set(releaseIssues)].sort(),
      targetDealId: old.targetDealId, meetingEvidence: row.meetings.map(meeting => ({
        id: meeting.id, title: meeting.title, startsAt: meeting.starts_at, status: meeting.status,
        users: meeting.users, salesCallTier: meeting.salesCallTier, sourceRevision: meeting.date_updated,
      })),
      leadBatch: { before: fieldValue(row.lead, raw.fields.batch) ?? null, after: fieldValue(row.lead, raw.fields.batch) ?? null },
      qaRepId: null, qaAssignment: 'Pending designated QA rep', proposedTagAndOwnerChanges: [], executable: false,
    }
  })
  return { version: FIRST_CALL_CLOCK_VERSION, mode: 'read_only_date_preview',
    summary: { evaluated: rows.length, proposedDateUpdates: rows.filter(row => row.proposedDateChange).length,
      firstCallDatesResolved: rows.filter(row => row.clock.state === 'verified').length,
      awaitingReplacement: rows.filter(row => row.clock.state === 'awaiting_replacement').length,
      heldForDateReview: rows.filter(row => row.dateIssues.length).length,
      thirtyDaysReached: rows.filter(row => row.clock.thirtyDaysReached).length,
      executableChanges: 0, productionWrites: 0, historyRequests: 0, ledgerWrites: 0 },
    productionActivation: false, pilotCutoff: null, classificationSha256: raw.firstCallClassificationSha256,
    proposedDateChanges: rows.flatMap(row => row.proposedDateChange ? [row.proposedDateChange] : []),
    proposedTagAndOwnerChanges: [], executableChanges: [], rows }
}

function render(preview: ReturnType<typeof buildFirstCallPreview>) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Owned Since — five-lead preview</title>
<style>body{font:16px system-ui;max-width:1250px;margin:40px auto;padding:0 24px;color:#222;background:#fafafa}h1{font-size:28px}table{border-collapse:collapse;width:100%;background:white}th,td{padding:14px;border:1px solid #ddd;text-align:left;vertical-align:top}th{background:#eee}small{color:#555}details{margin:24px 0;padding:16px;background:white;border:1px solid #ddd}pre{white-space:pre-wrap;overflow-wrap:anywhere}code{overflow-wrap:anywhere}</style>
<h1>Owned Since — five-lead preview</h1><p><strong>Read-only. Nothing has been changed.</strong> All displayed dates use Pacific time. QA rep: pending.</p>
<p>${preview.summary.proposedDateUpdates} proposed date updates · ${preview.summary.heldForDateReview} held / protected · 0 executable releases.<br><small>Captured ${escape(date(preview.rows[0].observedAt))}. Lead Batch and ownership are unchanged.</small></p>
<table><thead><tr><th>Lead / original closer</th><th>Owned Since: current → proposed</th><th>30-day date</th><th>Release status at capture</th></tr></thead><tbody>${preview.rows.map(row => `<tr><td>${escape(row.leadName)}<br><small>${escape(row.originalCloserName)}</small></td><td>${escape(date(row.currentOwnedSince))} →<br><strong>${row.dateIssues.length ? 'No change — held / protected' : escape(date(row.proposedOwnedSince ?? null))}</strong></td><td>${escape(date(row.clock.releaseAt))}<br><small>${row.dateIssues.length ? 'For reference only' : ''}</small></td><td>${escape(releaseLabel(row))}</td></tr>`).join('')}</tbody></table>
<h2>Exact proposals and appointment evidence</h2>${preview.rows.map(row => `<details><summary>${escape(row.leadName)}</summary><p>Lead Batch: unchanged. Owner: unchanged pending QA designation and approved release.</p><pre>${escape(JSON.stringify({ proposedDateChange: row.proposedDateChange, dateIssues: row.dateIssues, originalCloser: row.originalCloserId, genuineAssignment: row.genuineAssignedAt, ownershipEvent: row.ownershipEventId, currentBatch: row.leadBatch.before, targetDeal: row.targetDealId, meetings: row.meetingEvidence }, null, 2))}</pre></details>`).join('')}
<h2>Before date writes or QA handoff</h2><p>The existing owner worker and shared assignment guards still use assignment time. Their coordinated cutover is pending; applying these dates alone would be overwritten or mistaken for an ownership change. Genuine assignment evidence stays intact internally.</p>
<p>QA designation, Joe's exception handling, new-release cutoff/allowlist and shared-writer readiness remain open. No historical release intake is proposed. Later QA routing, education, compensation and reporting are outside this V1 preview.</p></html>`
}

export async function runFirstCallPreview(args: string[]) {
  const { values } = parseArgs({ args, strict: true, options: { input: { type: 'string' }, output: { type: 'string' } } })
  if (!values.input || !values.output) throw new Error('input_and_output_required')
  const input = await readFile(resolve(values.input), 'utf8')
  const raw = JSON.parse(input) as FirstCallEvidence
  const classification = Buffer.concat(await Promise.all(['update_field.py', 'lane2_roster.py']
    .map(file => readFile(new URL(`../../../${file}`, import.meta.url)))))
  if (hash(classification) !== raw.firstCallClassificationSha256) throw new Error('classification_source_changed_refresh_preview')
  const preview = buildFirstCallPreview(raw)
  const output = resolve(values.output)
  await mkdir(output, { recursive: false, mode: 0o700 })
  const files = { 'preview.json': JSON.stringify(preview, null, 2), 'preview.html': render(preview) }
  for (const [name, contents] of Object.entries(files))
    await writeFile(resolve(output, name), contents, { mode: 0o600, flag: 'wx' })
  await writeFile(resolve(output, 'manifest.json'), JSON.stringify({ inputSha256: hash(input),
    sourceInput: resolve(values.input), files: Object.fromEntries(Object.entries(files).map(([name, contents]) => [name, hash(contents)])),
    productionWrites: 0, executableChanges: [] }, null, 2), { mode: 0o600, flag: 'wx' })
  console.log(JSON.stringify(preview.summary))
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  runFirstCallPreview(process.argv.slice(2)).catch(error => { console.error(error instanceof Error ? error.message : 'preview_failed'); process.exitCode = 1 })
