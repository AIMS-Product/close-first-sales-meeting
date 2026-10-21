import pg from 'pg'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { planAdmission, type AdmissionPlan } from '../src/release/qaAdmission.js'
import type { SharedHoldConfiguration } from '../src/release/sharedHoldBridge.js'
import { at, policy, sample } from './qaFixtures.js'
import { REQUIRED_WRITERS, type QaActivationManifest } from '../src/release/qaActivation.js'

export const TENANT_ORG = 'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC'
export function localPool(): pg.Pool {
  const host = process.env.QA_TEST_PG_SOCKET
  if (!host?.startsWith('/private/tmp/lane1-qa-pg-')) throw new Error('local_qa_test_database_required')
  return new pg.Pool({ host, database: 'postgres', port: 55439, user: process.env.USER, max: 5 })
}
export async function sharedFixture(pool: pg.Pool) {
  const modulePath = process.env.QA_SHARED_HOLD_MODULE
  if (!modulePath?.endsWith('/workflow_holds.py')) throw new Error('reviewed_shared_hold_module_required')
  const moduleSha256 = createHash('sha256').update(await readFile(modulePath)).digest('hex')
  if (moduleSha256 !== process.env.QA_SHARED_HOLD_SHA256) throw new Error('reviewed_shared_test_pin_required')
  const holds: SharedHoldConfiguration = { python: '/Users/dellis2/Desktop/Repos/Stephen Close/.local-automation-venv/bin/python',
    modulePath, moduleSha256, databaseName: 'postgres', localTestSocket: process.env.QA_TEST_PG_SOCKET }
  // Install the owner's candidate DDL only into the strictly local fixture. Production grants are separately gated.
  const ddl = (await readFile(join(dirname(modulePath), 'sql/sms_rest_control.sql'), 'utf8'))
    .replace(/^GRANT .*;$/gm, '')
  await pool.query(ddl)
  return holds
}
export function pgSample(leadId = 'lead_one') { return { ...sample(leadId), organizationId: TENANT_ORG } }
export function pgPlan(holds: SharedHoldConfiguration, leadId = 'lead_one'): AdmissionPlan {
  return planAdmission(pgSample(leadId), { ...policy, sharedHoldRevision: holds.moduleSha256,
    eligibility: { ...policy.eligibility, organizationId: TENANT_ORG } }, at)
}
export async function resetHolds(pool: pg.Pool) {
  await pool.query('truncate crm_workflow_control.sales_hold,crm_workflow_control.workflow_write,crm_workflow_control.sms_cycle')
}
export function pgActivation(plan: AdmissionPlan): QaActivationManifest {
  return {companyId:plan.companyId,organizationId:plan.organizationId,approvalReference:'local-test-only',
    sharedModuleSha256:plan.sharedHoldRevision,journalSchemaVersion:'2',storageReadinessReceipt:'local-test-only',
    maximumEvidenceAgeMs:60000,ownershipTrackingPreservedReceipt:'local-test-only',hotSchedulePreservedReceipt:'local-test-only',
    writers:REQUIRED_WRITERS.map(writer=>({writer,mode:'guarded',backend:'postgres',runtimeRevision:'local-test-only',
      sharedModuleSha256:plan.sharedHoldRevision,tenantFence:`${plan.companyId}/${plan.organizationId}`,
      receipt:'local-test-only',verifiedAt:at,quiescedUntil:null}))}
}
