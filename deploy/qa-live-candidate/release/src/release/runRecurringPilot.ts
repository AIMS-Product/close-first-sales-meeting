import 'dotenv/config'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import { createFirstMeetingSourceReader, createOwnedSinceRuntime } from './ownedSinceRuntime.js'
import { readOwnedSincePins } from './ownedSinceJournal.js'
import { PgStagedReleaseJournal, stagedReleaseStoragePreflight } from './stagedReleaseJournal.js'
import { CloseReleaseReader } from './closeReleaseReader.js'
import { planRecurringRelease, applyRecurringRelease, type RecurringReleasePolicy } from './recurringRelease.js'
import { createStagedReleaseWriter, reconcileStagedRelease, releaseDigest, RELEASE_OWNER_FIELD,
  RELEASE_BATCH_FIELD, RELEASE_STAGING_OWNER, type StagedReleasePlan } from './stagedRelease.js'
import type { FirstCallEvidence } from './firstCallPreview.js'
import type { DateActivation } from './ownedSinceProjection.js'

export interface RecurringPilotConfiguration {
  policy: RecurringReleasePolicy
  python: string
  activation: Parameters<typeof applyRecurringRelease>[0]['activation'] & {configurationDigest:string;ownershipEventIds:Record<string,string>}
  date: Omit<DateActivation,'approvedPlanDigests'|'leadIds'|'pilotId'>
  maximumReleases: number
}
export const recurringConfigurationDigest = (config: RecurringPilotConfiguration) => releaseDigest({
  policy:config.policy,python:config.python,leadIds:config.activation.leadIds,
  ownershipEventIds:config.activation.ownershipEventIds,maximumReleases:config.maximumReleases,
  date:config.date,
})

/** Pending date outcomes must settle before a new release, even when the displayed date already matches. */
export async function assertSettledPilotDateJournal(client: Pick<pg.PoolClient,'query'>,
  scope: {companyId:string;organizationId:string;leadId:string}) {
  const uncertain=await client.query(`select state from crm_release.owned_since_action
    where company_id=$1 and organization_id=$2 and lead_id=$3 and state in ('intent','recovery') limit 1`,
    [scope.companyId,scope.organizationId,scope.leadId])
  if(uncertain.rowCount)throw new Error('prior_date_write_requires_reconciliation')
}

/** One scheduler invocation, bounded to the reviewed pilot. Observe is the default; installation is separate. */
export async function runRecurringPilot(args: string[]) {
  const {values} = parseArgs({args,strict:true,options:{config:{type:'string'},output:{type:'string'},mode:{type:'string',default:'observe'}}})
  if (!values.config || !values.output || !['observe','apply'].includes(values.mode!)) throw new Error('recurring_arguments_invalid')
  const config = JSON.parse(await readFile(resolve(values.config),'utf8')) as RecurringPilotConfiguration
  const p = config.policy, a = config.activation
  if (!p || !a || !a.leadIds?.length || a.leadIds.length > 5 || new Set(a.leadIds).size !== a.leadIds.length ||
      a.leadIds.some(id => !/^lead_\w+$/.test(id)) || a.policyDigest !== releaseDigest(p) ||
      !a.ownershipEventIds || Object.keys(a.ownershipEventIds).length !== a.leadIds.length ||
      a.leadIds.some(id => !/^ev_\w+$/.test(a.ownershipEventIds[id] ?? '')) ||
      a.configurationDigest !== recurringConfigurationDigest(config) ||
      !Number.isInteger(config.maximumReleases) || config.maximumReleases < 1 || config.maximumReleases > 5) throw new Error('bounded_recurring_configuration_required')
  if (values.mode === 'apply' && (!a.enabled || !a.approvalReference || !a.ownershipWorkerReceipt ||
      !a.stagingStorageReceipt || !p.eligibility.pilotCutoff || !p.manualExclusionPolicyReference))
    throw new Error('recurring_cutover_not_approved')
  process.umask(0o077)
  const output = resolve(values.output);await mkdir(output,{recursive:false,mode:0o700})
  const apiKey = process.env.CLOSE_API_KEY
  if (!apiKey) throw new Error('existing_close_credentials_required')
  const ca = process.env.LAKEBASE_SSLROOTCERT ? await readFile(process.env.LAKEBASE_SSLROOTCERT,'utf8') : undefined
  const pool = new pg.Pool({host:process.env.LAKEBASE_HOST,database:process.env.LAKEBASE_DATABASE,
    user:process.env.LAKEBASE_USER,password:process.env.LAKEBASE_PASSWORD,
    ssl:{rejectUnauthorized:true,...(ca?{ca}:{})},max:4,connectionTimeoutMillis:20000})
  const read = createFirstMeetingSourceReader({python:config.python,evidenceDirectory:output})
  const readPilot = async (leadId:string) => {
    const raw = await read({organizationId:p.eligibility.organizationId,leadId})
    if (raw.rows.length !== 1 || raw.rows[0].proof.event_id !== a.ownershipEventIds[leadId])
      throw new Error('reviewed_pilot_ownership_stint_changed')
    return raw
  }
  const close = new CloseReleaseReader(apiKey,p.eligibility.organizationId)
  const datePorts = createOwnedSinceRuntime({pool,apiKey,python:config.python,evidenceDirectory:output})
  const clockOptions = async (raw:FirstCallEvidence) => ({pins:await readOwnedSincePins(pool,
    {companyId:p.companyId,organizationId:raw.organizationId,leadIds:raw.rows.map(r => String(r.lead.id))})})
  const domMember = async () => {
    const response = await fetch(`https://api.close.com/api/v1/organization/${p.eligibility.organizationId}/`,
      {headers:{Authorization:`Basic ${Buffer.from(apiKey+':').toString('base64')}`},signal:AbortSignal.timeout(30000)})
    if (!response.ok) throw new Error('staging_membership_read_failed')
    const org = await response.json() as {id:string;memberships:{user_id?:string;user?:{id:string}}[]}
    return org.id === p.eligibility.organizationId && org.memberships.some(m => (m.user_id ?? m.user?.id) === RELEASE_STAGING_OWNER)
  }
  const staging = () => new PgStagedReleaseJournal(pool,{companyId:p.companyId,organizationId:p.eligibility.organizationId,
    automationId:p.automationId,approvalReference:a.approvalReference ?? '',maximumReleases:config.maximumReleases})
  const stagePorts = () => staging().ports(async plan => {
    const lead = await close.lead(plan.leadId,['id','organization_id',`custom.${RELEASE_OWNER_FIELD}`,`custom.${RELEASE_BATCH_FIELD}`])
    let eligible = false
    if (lead[`custom.${RELEASE_OWNER_FIELD}`] === plan.originalCloserId) {
      const raw = await readPilot(plan.leadId)
      const candidate = planRecurringRelease(raw,p,await clockOptions(raw)).find(r => r.leadId === plan.leadId)
      eligible = !!candidate?.releasePlan && !candidate.gates.length &&
        releaseDigest(candidate.releasePlan.after) === releaseDigest(plan.after)
    }
    const member = await domMember()
    return {organizationId:String(lead.organization_id),leadId:String(lead.id),
      fields:{[`custom.${RELEASE_OWNER_FIELD}`]:lead[`custom.${RELEASE_OWNER_FIELD}`] as string ?? null,
        [`custom.${RELEASE_BATCH_FIELD}`]:lead[`custom.${RELEASE_BATCH_FIELD}`] as string ?? null},
      protectionsClear:eligible,ageStillEligible:eligible,targetMembershipVerified:member,
      assignersVerified:member && !!a.ownershipWorkerReceipt && !!a.stagingStorageReceipt}
  },createStagedReleaseWriter(apiKey))
  const results: unknown[] = []
  try {
    if (values.mode === 'apply') {
      const storage = await stagedReleaseStoragePreflight(pool,p.companyId,p.eligibility.organizationId)
      if (!storage.ready) throw new Error('recurring_storage_not_ready')
    }
    for (const leadId of a.leadIds) {
      try {
        // A completed or uncertain staging episode is inspected before requesting
        // closer-only evidence; after transfer the lead is intentionally outside that reader.
        const client = await pool.connect()
        let stored: {plan:StagedReleasePlan;state:string}|undefined, installed = false
        try {
          await client.query('begin isolation level repeatable read read only')
          await client.query("select set_config('app.company_id',$1,true),set_config('app.close_organization_id',$2,true)",[p.companyId,p.eligibility.organizationId])
          await assertSettledPilotDateJournal(client,{companyId:p.companyId,organizationId:p.eligibility.organizationId,leadId})
          installed = !!(await client.query("select to_regclass('crm_release.staged_release_action')::text as name")).rows[0]?.name
          if (installed) stored = (await client.query(`select plan,state from crm_release.staged_release_action
            where company_id=$1 and organization_id=$2 and lead_id=$3`,[p.companyId,p.eligibility.organizationId,leadId])).rows[0]
        } finally {try{await client.query('rollback')}finally{client.release()}}
        if (stored) {
          if (values.mode === 'apply') {
            const recovery = await reconcileStagedRelease(stored.plan,stored.plan.digest,stagePorts())
            results.push({leadId,reconciled:true,...recovery})
          } else results.push({leadId,existingState:stored.state,writes:0})
          continue
        }
        const raw = await readPilot(leadId)
        const candidate = planRecurringRelease(raw,p,await clockOptions(raw))[0]
        if (values.mode === 'observe') {results.push({storageInstalled:installed,...candidate});continue}
        if (!installed) throw new Error('staging_journal_not_installed')
        const result = await applyRecurringRelease({leadId,policy:p,activation:a,
          readFresh:() => readPilot(leadId),readClockOptions:clockOptions,
          dateActivation:plan => ({...config.date,companyId:p.companyId,organizationId:p.eligibility.organizationId,
            pilotId:plan.pilotId,leadIds:a.leadIds,approvedPlanDigests:[plan.digest]}),datePorts,stagePorts})
        results.push({leadId,...result})
      } catch (error) {
        const message = error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : 'recurring_dependency_or_source_failure'
        results.push({leadId,held:message})
        // An apply dependency failure never starts writes for the next pilot lead.
        if (values.mode === 'apply') throw new Error(message)
      }
    }
    console.log(JSON.stringify({mode:values.mode,sampled:results.length,output}))
  } finally {
    try {await writeFile(join(output,'result.json'),JSON.stringify({mode:values.mode,results,policyDigest:a.policyDigest,
      configurationDigest:a.configurationDigest,productionActivation:values.mode === 'apply',historyQueries:0},null,2)+'\n',{flag:'wx',mode:0o600})}
    finally {await pool.end()}
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  runRecurringPilot(process.argv.slice(2)).catch(error => {console.error(error instanceof Error ? error.message : 'recurring_runtime_failure');process.exitCode=1})
