/** Initial wave only. Never passed to the recurring release writer. */
import { OWNER_WINDOW_MS } from '../src/release/releasePolicy.js'
import { utcTimestamp } from '../src/ownership/ownerSincePolicy.js'
import { futureTaskProtection } from './initial_cleanup_policy.js'

type Row = Record<string, unknown>
export interface WaveInput {
  since: unknown
  manualExclusion: unknown
  meetings: Row[]
  tasks: Row[]
  meetingsComplete: boolean
  tasksComplete: boolean
  stable: boolean
  asOf: string
}
const instant = (value: unknown): number | null => {
  try { return typeof value === 'string' ? Date.parse(utcTimestamp(value)) : null }
  catch { return null }
}
export function initialWaveDecision(input: WaveInput) {
  const now = instant(input.asOf)
  if (now === null) throw new Error('invalid_as_of')
  const reasons: string[] = [], issues: string[] = []
  const since = instant(input.since)
  if (since === null) issues.push('owned_since_missing_or_invalid')
  else if (now - since < OWNER_WINDOW_MS) reasons.push('under_30_days')
  if (input.manualExclusion === 'Yes') reasons.push('approved_release_exclusion')
  else if (![null, undefined, ''].includes(input.manualExclusion as null | undefined | string))
    issues.push('manual_exclusion_value_unverified')
  if (!input.stable) issues.push('relevant_lead_fields_changed_during_capture')
  if (since !== null && now - since >= OWNER_WINDOW_MS && !input.meetingsComplete) issues.push('calendar_coverage_incomplete')
  if (!input.tasksComplete) issues.push('task_coverage_incomplete')
  const meetingIds: string[] = [], taskIds: string[] = []
  for (const meeting of input.meetings) {
    if (meeting.status === 'canceled') continue
    const start = instant(meeting.starts_at), end = instant(meeting.ends_at)
    if (start === null || (meeting.ends_at != null && (end === null || end < start)))
      issues.push('meeting_date_unverified')
    if ((start !== null && start >= now) || (start !== null && end !== null && start < now && end > now))
      meetingIds.push(String(meeting.id))
    // Unknown ongoing/upcoming status without usable dates cannot prove no meeting.
    if (['upcoming', 'in-progress'].includes(String(meeting.status)) && start === null)
      issues.push('meeting_date_unverified')
  }
  if (meetingIds.length) reasons.push('upcoming_or_in_progress_meeting')
  for (const task of input.tasks) {
    const reason = futureTaskProtection(task, input.asOf)
    if (reason?.endsWith('_unverified')) issues.push(reason)
    else if (reason) taskIds.push(String(task.id))
  }
  if (taskIds.length) reasons.push('upcoming_task')
  return { decision: reasons.length ? 'excluded' as const : issues.length ? 'unresolved' as const : 'candidate' as const,
    ageDays: since === null ? null : (now - since) / 86_400_000,
    reasons: [...new Set(reasons)], issues: [...new Set(issues)], meetingIds, taskIds }
}
