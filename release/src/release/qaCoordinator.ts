import { admitQa, type AdmissionAuthorization, type AdmissionJournal, type AdmissionPlan, type AdmissionSnapshot } from './qaAdmission.js'
import { CoordinatedCloseAdmissionPort } from './qaClosePort.js'
import { SharedHoldBridge, type SharedHoldConfiguration } from './sharedHoldBridge.js'
import type { ReleasePolicy } from './releasePolicy.js'

/** Runtime entry seam; deployment must supply the approved manifest and bounded fresh reader.
 * No environment switch, schedule or production CLI activates this seam.
 */
export async function admitQaCoordinated(input: {
  plan: AdmissionPlan; journal: AdmissionJournal; authorization: AdmissionAuthorization;
  holds: SharedHoldConfiguration; eligibility: ReleasePolicy;
  readFresh: () => Promise<AdmissionSnapshot>; apiKey: string;
}): Promise<'pending' | 'qa' | 'recovery'> {
  return SharedHoldBridge.locked(input.holds, input.plan, bridge => {
    const port = new CoordinatedCloseAdmissionPort(input.plan, input.eligibility, bridge, input.readFresh, input.apiKey)
    return admitQa(input.plan, input.journal, port, input.authorization)
  })
}
