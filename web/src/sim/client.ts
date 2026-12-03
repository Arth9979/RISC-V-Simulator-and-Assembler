// Promise-based access to the simulator worker.
import type { Request } from './worker'
import type { Diagnostic, Listing, Options, Snapshot, StepResult } from './types'

type Body<T extends Request['type']> = Omit<Extract<Request, { type: T }>, 'id' | 'type'>

export class SimulatorClient {
  private worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  onProgress: ((cycle: number) => void) | null = null

  constructor() {
    this.worker.onmessage = (e: MessageEvent) => {
      const msg = e.data
      if (msg.type === 'progress') {
        this.onProgress?.(msg.cycle)
        return
      }
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      if (msg.ok) p.resolve(msg.result)
      else p.reject(new Error(msg.error))
    }
  }

  private call<R, T extends Request['type']>(type: T, body: Body<T>): Promise<R> {
    const id = this.nextId++
    return new Promise<R>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.worker.postMessage({ id, type, ...body })
    })
  }

  assemble(source: string) {
    return this.call<{ ok: boolean; errors: Diagnostic[]; listing?: Listing }, 'assemble'>('assemble', { source })
  }
  /** One process per source; `nice` holds each one's nice value (-20 .. 19) for the priority and CFS schedulers. */
  load(sources: string[], names: string[], nice: number[], options: Options) {
    return this.call<{ ok: boolean; errors: Diagnostic[] }, 'load'>('load', { sources, names, nice, options })
  }
  step(n: number) {
    return this.call<StepResult, 'step'>('step', { n })
  }
  run(chunk = 200000) {
    return this.call<StepResult, 'run'>('run', { chunk })
  }
  pause() {
    return this.call<null, 'pause'>('pause', {})
  }
  snapshot(eventsFrom: number, withVm: boolean) {
    return this.call<Snapshot, 'snapshot'>('snapshot', { eventsFrom, withVm })
  }
  memory(pid: number, addr: number, words: number) {
    return this.call<number[], 'memory'>('memory', { pid, addr, words })
  }
  /** Each breakpoint is an address in one process (pid 0: any process). */
  setBreakpoints(bps: { pid: number; pc: number }[]) {
    return this.call<null, 'breakpoints'>('breakpoints', { pids: bps.map((b) => b.pid), pcs: bps.map((b) => b.pc) })
  }
  events(from: number, max = 20000) {
    return this.call<Snapshot['events'], 'events'>('events', { from, max })
  }
  listing(pid: number) {
    return this.call<Listing, 'listing'>('listing', { pid })
  }
  /** Stops the worker; pending calls never settle. */
  dispose() {
    this.worker.terminate()
    this.pending.clear()
  }
}
