import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Pool } from 'pg'
import { utcTimestamp } from '../ownership/ownerSincePolicy.js'
import type { FirstCallEvidence } from './firstCallPreview.js'
import { PgOwnedSinceJournal } from './ownedSinceJournal.js'
import type { DateProjectionPorts, OwnedSincePlan } from './ownedSinceProjection.js'
import type { HistoricalWorkerProof } from './historicalOwnedSincePolicy.js'

export const OWNED_SINCE_FIELD = 'cf_2tuoNM0K9ND9na49hMsj02KI7732MuKSiFX2thJuIgU'
export const OWNED_SINCE_ORG = 'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC'
const run = promisify(execFile)

export function createOwnedSinceDateWriter(apiKey: string, request: typeof fetch = fetch) {
  if (!apiKey) throw new Error('existing_close_credentials_required')
  return async (plan: OwnedSincePlan) => {
    if (plan.organizationId !== OWNED_SINCE_ORG || plan.fieldId !== OWNED_SINCE_FIELD || !/^lead_\w+$/.test(plan.leadId))
      throw new Error('date_write_scope_mismatch')
    const after = plan.after === null ? null : utcTimestamp(plan.after)
    // Exactly one datetime field, one attempt. Timeouts and all non-2xx results go to recovery.
    const response = await request(`https://api.close.com/api/v1/lead/${plan.leadId}/`, {
      method: 'PUT', headers: { Authorization: `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}`,
        'Content-Type': 'application/json' }, body: JSON.stringify({ [`custom.${OWNED_SINCE_FIELD}`]: after }),
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) throw new Error('close_date_write_outcome_unverified')
    await response.arrayBuffer()
  }
}

/** Native proof is read-only and cached for at most 30 seconds; no Railway mutation. */
export function createHistoricalOwnedSinceRuntime(input: Parameters<typeof createOwnedSinceRuntime>[0]): DateProjectionPorts {
  const ports=createOwnedSinceRuntime(input)
  let proof: HistoricalWorkerProof|undefined
  const nativeRead=ports.readFresh
  ports.readFresh=async plan=>{
    const raw=await nativeRead(plan)
    if(!proof || Date.now()-Date.parse(proof.capturedAt)>30_000){
      try{
        const result=await run(input.python,[fileURLToPath(new URL('../../first-call/read_historical_worker.py',import.meta.url))],
          {timeout:60_000,maxBuffer:16*1024,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}})
        proof=JSON.parse(result.stdout) as HistoricalWorkerProof
      }catch{throw new Error('historical_worker_proof_unavailable')}
    }
    return {...raw,historicalWorkerProof:proof}
  }
  return ports
}

/** Exact-lead native reads using the existing Python runtime, credentials and bounded collector. */
export function createOwnedSinceRuntime(input: { pool: Pool; apiKey: string; python: string; evidenceDirectory: string }): DateProjectionPorts {
  return {journal:new PgOwnedSinceJournal(input.pool),writeDate:createOwnedSinceDateWriter(input.apiKey),
    now:() => new Date().toISOString(),readFresh:createFirstMeetingSourceReader(input)}
}

export function createFirstMeetingSourceReader(input: {python: string; evidenceDirectory: string}) {
  if (!input.python.endsWith('/.local-automation-venv/bin/python')) throw new Error('existing_python_runtime_required')
  let metadataCacheFrom: string | undefined
  return async (plan: Pick<OwnedSincePlan,'leadId'|'organizationId'>): Promise<FirstCallEvidence> => {
      if (plan.organizationId !== OWNED_SINCE_ORG || !/^lead_\w+$/.test(plan.leadId)) throw new Error('date_read_scope_mismatch')
      const directory = await mkdtemp(join(input.evidenceDirectory, 'owned-since-read-'))
      const output = join(directory, 'capture')
      try {
        await run(input.python, [fileURLToPath(new URL('../../read_qa_sample.py', import.meta.url)),
          '--lead-id', plan.leadId, '--first-call', '--limit', '1', '--output', output,
          ...(metadataCacheFrom ? ['--metadata-cache-from', metadataCacheFrom] : [])],
        { timeout: 120_000, maxBuffer: 64 * 1024, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } })
      } catch { throw new Error('fresh_owned_since_source_unavailable') }
      const source = join(output, 'raw.json')
      const raw = JSON.parse(await readFile(source, 'utf8')) as FirstCallEvidence
      // Only field/status definitions may be reused, with their original native
      // timestamp and source hash. Every lead/calendar/deal/owner read stays live.
      metadataCacheFrom = source
      return raw
  }
}
