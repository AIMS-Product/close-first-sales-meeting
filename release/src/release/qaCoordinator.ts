import { admitQa, type AdmissionAuthorization, type AdmissionJournal, type AdmissionPlan, type AdmissionSnapshot } from './qaAdmission.js'
import { CoordinatedCloseAdmissionPort } from './qaClosePort.js'
import { SharedHoldBridge, type SharedHoldConfiguration } from './sharedHoldBridge.js'
import type { ReleasePolicy } from './releasePolicy.js'
import { qaActivationGates, type QaActivationManifest } from './qaActivation.js'
import { digest } from './qaAdmission.js'

/** Runtime entry seam; deployment must supply the approved manifest and bounded fresh reader.
 * No environment switch, schedule or production CLI activates this seam.
 */
export async function admitQaCoordinated(input: {
  plan: AdmissionPlan; journal: AdmissionJournal; authorization: AdmissionAuthorization;
  holds: SharedHoldConfiguration; eligibility: ReleasePolicy;
  readFresh: () => Promise<AdmissionSnapshot>; apiKey: string;
  activation: QaActivationManifest;
  clock?: () => number; request?: typeof fetch;
}): Promise<'pending' | 'qa' | 'recovery'> {
  const { digest: supplied, ...content } = input.plan
  if (!input.authorization.enabled || !input.authorization.approvalReference ||
      input.authorization.approvedPreviewDigest !== supplied || digest(content) !== supplied ||
      !input.plan.executable || input.plan.gates.length) throw new Error('qa_admission_disabled_or_unapproved')
  if (digest(input.plan.eligibility) !== digest(input.eligibility)) throw new Error('approved_eligibility_policy_changed')
  if (qaActivationGates(input.plan, input.activation, new Date((input.clock ?? Date.now)()).toISOString()).length)
    throw new Error('qa_deployment_activation_gates_unresolved')
  return SharedHoldBridge.locked(input.holds, input.plan, bridge => {
    const port = new CoordinatedCloseAdmissionPort(input.plan, input.eligibility, bridge, input.readFresh, input.apiKey,input.request)
    return admitQa(input.plan, input.journal, port, input.authorization,input.clock)
  })
}
