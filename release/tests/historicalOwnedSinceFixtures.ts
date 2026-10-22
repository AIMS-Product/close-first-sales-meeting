import { harness, at } from './ownedSinceFixtures.js'
import { HISTORICAL_OWNER_WORKER, type HistoricalWorkerProof } from '../src/release/historicalOwnedSincePolicy.js'
import { historicalActivation, historicalBatchDigest, historicalPilotId, type HistoricalDateBatch } from '../src/release/historicalOwnedSinceBatch.js'
import { planOwnedSinceUpdates } from '../src/release/ownedSinceProjection.js'

export function historicalHarness(){
  const h=harness()
  for(const [key,target] of [['owner',HISTORICAL_OWNER_WORKER.ownerFieldId],['since',HISTORICAL_OWNER_WORKER.sinceFieldId]]){
    const old=h.raw.fields[key]
    for(const lead of [h.raw.rows[0].lead,h.raw.rows[0].fresh]){
      const row=lead as Record<string,unknown>
      row[`custom.${target}`]=row[`custom.${old}`];delete row[`custom.${old}`]
    }
    h.raw.fields[key]=target
  }
  h.raw.definitions.since.id=HISTORICAL_OWNER_WORKER.sinceFieldId
  const proof:HistoricalWorkerProof={...HISTORICAL_OWNER_WORKER,capturedAt:at,enabled:true,apply:true}
  Object.assign(h.raw,{historicalWorkerProof:proof})
  const sourceProposalSha256='b'.repeat(64)
  const plan=planOwnedSinceUpdates(h.raw,{pilotId:historicalPilotId(sourceProposalSha256,'lead_one')})[0]
  const body:Omit<HistoricalDateBatch,'digest'>={version:'settled_historical_date_corrections.v1',companyId:plan.companyId,
    organizationId:plan.organizationId,sourceAsOf:at,sourceProposalSha256,workerProof:proof,
    corrections:[{leadName:'Example',ownerName:'Original closer',plan}],excluded:[]}
  const batch={...body,digest:historicalBatchDigest(body)}
  const approval={enabled:true,approvedBatchDigest:batch.digest,approvalReference:'local-test-only',maximumWrites:1}
  return {...h,plan,proof,batch,approval,activation:historicalActivation(plan,proof,'local-test-only')}
}
