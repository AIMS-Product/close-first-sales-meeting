import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import type { AdmissionPlan } from './qaAdmission.js'

const RESPONSE_TIMEOUT_MS = 45_000
export interface SharedHoldConfiguration {
  python: string
  modulePath: string
  moduleSha256: string
  databaseName: string
  /** Local fixture only; production always uses existing TLS-verified Lakebase credentials. */
  localTestSocket?: string
}
export interface HoldState extends Record<string, unknown> {
  holds: { workflow: string; token: string }[]
  uncertainWrites: number
}
export class SharedHoldBridge {
  private readonly lines: string[] = []
  private readonly waiting: { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }[] = []
  private failure?: Error
  private constructor(private readonly child: ChildProcessWithoutNullStreams, private readonly leadId: string) {
    createInterface({ input: child.stdout }).on('line', line => {
      const next = this.waiting.shift()
      if (next) this.decode(line, next.resolve, next.reject)
      else this.lines.push(line)
    })
    child.stderr.resume()
    child.on('error', () => this.fail(new Error('shared_hold_bridge_unavailable')))
    child.on('exit', () => this.fail(new Error('shared_hold_bridge_closed')))
  }
  private decode(line: string, resolve: (value: Record<string, unknown>) => void, reject: (error: Error) => void) {
    try {
      const response = JSON.parse(line)
      if (!response || typeof response !== 'object' || response.error) throw new Error('shared_hold_command_failed')
      resolve(response)
    } catch { reject(new Error('shared_hold_command_failed')) }
  }
  private fail(error: Error) { this.failure = error; for (const waiter of this.waiting.splice(0)) waiter.reject(error) }
  private receive(): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.fail(new Error('shared_hold_response_timeout')); this.child.kill(); reject(this.failure) }, RESPONSE_TIMEOUT_MS)
      const finish = (value: Record<string, unknown>) => { clearTimeout(timer); resolve(value) }
      const abort = (error: Error) => { clearTimeout(timer); reject(error) }
      if (this.lines.length) this.decode(this.lines.shift()!, finish, abort)
      else if (this.failure) abort(this.failure)
      else this.waiting.push({ resolve: finish, reject: abort })
    })
  }
  static async locked<T>(configuration: SharedHoldConfiguration, plan: AdmissionPlan,
    action: (bridge: SharedHoldBridge) => Promise<T>): Promise<T> {
    if (!/^[a-f0-9]{64}$/.test(configuration.moduleSha256) || configuration.moduleSha256 !== plan.sharedHoldRevision)
      throw new Error('approved_shared_module_pin_required')
    if (configuration.localTestSocket && (!configuration.localTestSocket.startsWith('/private/tmp/lane1-qa-pg-') || configuration.databaseName !== 'postgres'))
      throw new Error('local_test_database_required')
    const tenant = `${plan.companyId}/${plan.organizationId}`
    const child = spawn(configuration.python, [fileURLToPath(new URL('../../shared_hold_bridge.py', import.meta.url)),
      configuration.modulePath, configuration.moduleSha256, tenant, configuration.databaseName, configuration.localTestSocket ?? ''], { stdio: 'pipe' })
    const bridge = new SharedHoldBridge(child, plan.leadId)
    try {
      const ready = await bridge.receive()
      if (!ready.locked || ready.backend !== 'postgres' || ready.tenant !== tenant || ready.database !== configuration.databaseName)
        throw new Error('shared_serialization_not_acquired')
      return await action(bridge)
    } finally {
      child.stdin.end()
      // EOF exits the Python context manager and releases the session fence.
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(() => { child.kill(); resolve() }, 2000)
          child.once('exit', () => { clearTimeout(timer); resolve() })
        })
      }
    }
  }
  async command(value: { operation: 'read' }): Promise<HoldState>
  async command(value: Record<string, unknown>): Promise<Record<string, unknown>>
  async command(value: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.failure || this.child.stdin.destroyed) throw new Error('shared_hold_bridge_closed')
    this.child.stdin.write(JSON.stringify({ ...value, lead_id: this.leadId }) + '\n')
    const result = await this.receive()
    if (result.uncertainWrites !== undefined && result.uncertainWrites !== 0) throw new Error('shared_writer_requires_reconciliation')
    return result
  }
  async acquire(plan: AdmissionPlan, enteredAt: string = plan.enteredAt): Promise<void> {
    const result = await this.command({ operation: 'acquire_qa', release_id: plan.releaseId,
      entered_at: enteredAt, deadline: plan.deadline, original_closer_id: plan.originalCloserId,
      source: plan.sourceValue, entry_source: plan.originValue, represented_person: plan.representedPerson })
    if (!result.acquired) throw new Error('qa_hold_not_acquired')
  }
}
