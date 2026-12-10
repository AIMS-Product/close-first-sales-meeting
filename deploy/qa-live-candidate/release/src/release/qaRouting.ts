import { utcTimestamp } from '../ownership/ownerSincePolicy.js'
import type { AdmissionPlan } from './qaAdmission.js'

type Route = 'wait' | 'review' | 'tier_request' | 'lost_request' | 'registration_request' | 'education'
export interface RoutingDecision {
  route: Route
  reason: string
  retainReleaseTag: true
  retainHold: true
}
const decision = (route: Route, reason: string): RoutingDecision => ({ route, reason, retainReleaseTag: true, retainHold: true })
export interface QaOutcome {
  kind: 'researching' | 'no_longer_interested' | 'education'
  actorId: string
  evidenceId: string
  recordedAt: string
}
export interface QaRoutingEvidence {
  admissionState: 'qa' | 'pending' | 'recovery'
  protections: 'clear' | 'blocked' | 'unknown'
  outcome?: QaOutcome
  connection: 'none' | 'connected' | 'unknown'
  callsComplete: boolean
}

/** Human dispositions only. Qualified-ready decisions intentionally have no representation. */
export function planQaRoute(plan: AdmissionPlan, evidence: QaRoutingEvidence, at: string): RoutingDecision {
  const now = Date.parse(utcTimestamp(at))
  if (evidence.admissionState !== 'qa' || evidence.protections !== 'clear')
    return decision('review', 'verified_admission_and_fresh_protections_required')
  if (!plan.deadline || now < Date.parse(plan.enteredAt)) return decision('review', 'invalid_qa_timer')
  if (evidence.outcome) {
    const outcome = evidence.outcome
    if (outcome.actorId !== plan.qaRepId || !outcome.evidenceId ||
        Date.parse(utcTimestamp(outcome.recordedAt)) < Date.parse(plan.enteredAt) ||
        Date.parse(utcTimestamp(outcome.recordedAt)) > now) return decision('review', 'outcome_evidence_invalid')
    const routes = { researching: 'tier_request', no_longer_interested: 'lost_request', education: 'registration_request' } as const
    return decision(routes[outcome.kind] ?? 'review', outcome.kind)
  }
  if (now < Date.parse(plan.deadline)) return decision('wait', 'qa_window_open')
  if (!evidence.callsComplete || evidence.connection === 'unknown') return decision('review', 'connection_evidence_incomplete')
  return evidence.connection === 'none' ? decision('tier_request', 'day_five_no_connection') : decision('review', 'connected_without_disposition')
}

export interface EducationEvidence {
  releaseVerified: boolean
  protections: 'clear' | 'blocked' | 'unknown'
  registration: 'pending' | 'unknown' | 'confirmed'
  receiptId: string | null
  occurrenceId: string | null
  webinarAt: string | null
  followupRepId: string | null
  followupAssignmentAcknowledged: boolean
  bookingsComplete: boolean
  meetingBookedAfterWebinar: boolean
}
export function planEducationRoute(evidence: EducationEvidence, at: string): RoutingDecision {
  if (!evidence.releaseVerified || evidence.registration !== 'confirmed' || !evidence.receiptId || !evidence.occurrenceId ||
      !evidence.webinarAt || !evidence.followupRepId || !evidence.followupAssignmentAcknowledged)
    return decision('review', 'confirmed_registration_and_followup_required')
  const due = Date.parse(utcTimestamp(evidence.webinarAt)) + 30 * 86400000
  if (Date.parse(utcTimestamp(at)) < due) return decision('education', 'webinar_followup_window_open')
  if (evidence.protections !== 'clear') return decision('review', 'fresh_meeting_and_deal_protections_required')
  if (!evidence.bookingsComplete) return decision('review', 'booking_read_incomplete')
  return evidence.meetingBookedAfterWebinar ? decision('education', 'meeting_already_booked') : decision('tier_request', 'webinar_plus_30_days_no_booking')
}

/** Hold release is an explicit later integration step, scoped to this workflow only. */
export function tierAcknowledgement(plan: AdmissionPlan, receipt: {
  releaseId: string; leadId: string; assignedRepId: string; intakeReceiptId: string; releaseTagRetained: boolean
}): { owner: 'qa'; releaseId: string } {
  if (receipt.releaseId !== plan.releaseId || receipt.leadId !== plan.leadId || !receipt.intakeReceiptId ||
      !/^user_\w+$/.test(receipt.assignedRepId) || !receipt.releaseTagRetained)
    throw new Error('tier_intake_not_acknowledged')
  return { owner: 'qa', releaseId: plan.releaseId }
}
