import { describe, it, expect } from 'vitest'
import { mkdtemp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { SharedHoldBridge, type SharedHoldConfiguration } from '../src/release/sharedHoldBridge.js'
import { plan } from './qaFixtures.js'

const shared = process.env.QA_SHARED_HOLD_MODULE
describe('shared owner implementation integration', () => {
  async function configuration(): Promise<SharedHoldConfiguration> {
    if (!shared?.endsWith('/workflow_holds.py')) throw new Error('reviewed_shared_hold_module_required')
    const root = await mkdtemp('/private/tmp/lane1-qa-holds-')
    const moduleSha256 = createHash('sha256').update(await readFile(shared)).digest('hex')
    const config = { python: '/usr/bin/python3', modulePath: shared, moduleSha256, databasePath: join(root, 'holds.sqlite') }
    execFileSync(config.python, ['-c', `import importlib.util,sys
spec=importlib.util.spec_from_file_location('holds',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
s=m.Store(sys.argv[2]);s.close()`, shared, config.databasePath])
    return config
  }
  it('persists the exact QA token and never offers another workflow hold removal', async () => {
    const config = await configuration(); const proposal = plan()
    await SharedHoldBridge.locked(config, proposal, async bridge => {
      await bridge.acquire(proposal)
      const state = await bridge.command({ operation: 'read' })
      expect(state.holds).toHaveLength(1)
      expect(state.holds[0]).toMatchObject({ workflow: 'qa', token: proposal.releaseId })
    })
    await SharedHoldBridge.locked(config, proposal, async bridge => {
      expect((await bridge.command({ operation: 'read' })).holds[0].token).toBe(proposal.releaseId)
      await expect(bridge.acquire(proposal)).rejects.toThrow()
    })
  })
  it('blocks QA admission in the presence of SMS-rest and leaves its token intact', async () => {
    const config = await configuration(); const proposal = plan()
    execFileSync(config.python, ['-c', `import importlib.util,sys
spec=importlib.util.spec_from_file_location('holds',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
s=m.Store(sys.argv[2])
with s.serialized():s.acquire('lead_one','sms_rest','sms_token','2026-10-21T15:00:00Z')
s.close()`, shared!, config.databasePath])
    await SharedHoldBridge.locked(config, proposal, async bridge => { await expect(bridge.acquire(proposal)).rejects.toThrow() })
    await SharedHoldBridge.locked(config, proposal, async bridge => {
      expect((await bridge.command({ operation: 'read' })).holds.map((hold: any) => [hold.workflow, hold.token])).toEqual([['sms_rest', 'sms_token']])
    })
  })
  it('refuses a changed shared implementation hash before acquiring anything', async () => {
    const config = await configuration()
    await expect(SharedHoldBridge.locked({ ...config, moduleSha256: 'wrong' }, plan(), async () => {})).rejects.toThrow()
  })
  it('serializes independent processes using the shared outer lock', async () => {
    const config = await configuration(); const proposal = plan()
    let secondEntered = false; let second: Promise<void> | undefined
    await SharedHoldBridge.locked(config, proposal, async () => {
      second = SharedHoldBridge.locked(config, proposal, async () => { secondEntered = true })
      await new Promise(resolve => setTimeout(resolve, 150))
      expect(secondEntered).toBe(false)
    })
    await second
    expect(secondEntered).toBe(true)
  })
})
