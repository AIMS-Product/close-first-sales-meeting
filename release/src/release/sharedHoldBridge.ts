import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import type { AdmissionPlan } from './qaAdmission.js'

export interface SharedHoldConfiguration {
  python: string
  modulePath: string
  moduleSha256: string
  databasePath: string
}
export class SharedHoldBridge {
  private readonly lines: string[] = []
  private readonly waiting: { resolve: (value: any) => void; reject: (error: Error) => void }[] = []
  private failure?: Error
  private constructor(private readonly child: ChildProcessWithoutNullStreams) {
    createInterface({ input: child.stdout }).on('line', line => {
      const next = this.waiting.shift()
      if (next) { try { next.resolve(JSON.parse(line)) } catch { next.reject(new Error('invalid_shared_hold_response')) } }
      else this.lines.push(line)
    })
    child.stderr.resume()
    child.on('error', error => this.fail(error))
    child.on('exit', () => this.fail(new Error('shared_hold_bridge_closed')))
  }
  private fail(error: Error) { this.failure = error; for (const waiter of this.waiting.splice(0)) waiter.reject(error) }
  private receive(): Promise<any> {
    if (this.lines.length) return Promise.resolve(JSON.parse(this.lines.shift()!))
    if (this.failure) return Promise.reject(this.failure)
    return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }))
  }
  static async locked<T>(configuration: SharedHoldConfiguration, plan: AdmissionPlan,
    action: (bridge: SharedHoldBridge) => Promise<T>): Promise<T> {
    const child = spawn(configuration.python, [fileURLToPath(new URL('../../shared_hold_bridge.py', import.meta.url)),
      configuration.modulePath, configuration.moduleSha256, configuration.databasePath, plan.leadId], { stdio: 'pipe' })
    const bridge = new SharedHoldBridge(child)
    try {
      const ready = await bridge.receive()
      if (!ready.locked) throw new Error('shared_serialization_not_acquired')
      return await action(bridge)
    } finally { child.stdin.end(); child.kill() }
  }
  async command(value: object): Promise<any> {
    this.child.stdin.write(JSON.stringify(value) + '\n')
    return this.receive()
  }
  async acquire(plan: AdmissionPlan): Promise<void> {
    const result = await this.command({ operation: 'acquire_qa', release_id: plan.releaseId,
      entered_at: plan.enteredAt, deadline: plan.deadline, original_closer_id: plan.originalCloserId })
    if (!result.acquired) throw new Error('qa_hold_not_acquired')
  }
}
