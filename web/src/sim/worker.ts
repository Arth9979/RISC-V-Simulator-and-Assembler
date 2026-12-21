// Runs the WebAssembly simulator off the main thread, so long runs never freeze the page.
// Protocol: the page posts {id, type, ...}; the worker answers {id, ok, result} or {id, ok: false, error}.
// While a 'run' is in progress the worker also posts {type: 'progress', cycle}; a 'pause' request stops it.
import createRvsim from '../generated/rvsim.mjs'
import type { MainModule, Simulator } from '../generated/rvsim.mjs'
import type { Options, StepResult } from './types'

export type Request =
  | { id: number; type: 'assemble'; source: string }
  | { id: number; type: 'load'; sources: string[]; names: string[]; nice: number[]; options: Options }
  | { id: number; type: 'step'; n: number }
  | { id: number; type: 'run'; chunk: number }
  | { id: number; type: 'pause' }
  | { id: number; type: 'snapshot'; eventsFrom: number; withVm: boolean }
  | { id: number; type: 'memory'; pid: number; addr: number; words: number }
  | { id: number; type: 'events'; from: number; max: number }
  | { id: number; type: 'listing'; pid: number }
  | { id: number; type: 'breakpoints'; pids: number[]; pcs: number[] }

let module: MainModule | null = null
let sim: Simulator | null = null
let pauseRequested = false
const ready = createRvsim().then((m) => {
  module = m
  sim = new m.Simulator()
})

function list(values: string[]) {
  const l = new module!.StringList()
  for (const v of values) l.push_back(v)
  return l
}

const reply = (id: number, result: unknown) => postMessage({ id, ok: true, result })

async function runChunks(id: number, chunk: number) {
  pauseRequested = false
  let result: StepResult
  for (let chunks = 1; ; chunks++) {
    result = JSON.parse(sim!.run(chunk)) as StepResult
    result.truncated ||= chunks > 1 // the cycles of the earlier chunks are gone
    if (result.status !== 'running' || pauseRequested) break
    postMessage({ type: 'progress', cycle: result.cycle })
    await new Promise((r) => setTimeout(r, 0)) // let a 'pause' message in
  }
  reply(id, result)
}

onmessage = async (e: MessageEvent<Request>) => {
  const req = e.data
  try {
    await ready
    const s = sim!
    switch (req.type) {
      case 'assemble':
        return reply(req.id, JSON.parse(s.assemble(req.source)))
      case 'load': {
        const n = new module!.IntList()
        for (const v of req.nice) n.push_back(v)
        s.setNice(n)
        n.delete()
        const a = list(req.sources), b = list(req.names)
        const r = JSON.parse(s.load(a, b, req.options))
        a.delete()
        b.delete()
        return reply(req.id, r)
      }
      case 'step':
        return reply(req.id, JSON.parse(s.step(req.n)))
      case 'run':
        return runChunks(req.id, req.chunk)
      case 'pause':
        pauseRequested = true
        return reply(req.id, null)
      case 'snapshot':
        return reply(req.id, {
          state: JSON.parse(s.state(false)),
          predictor: JSON.parse(s.predictor()),
          vm: req.withVm ? JSON.parse(s.vm()) : null,
          cache: JSON.parse(s.cache()),
          events: JSON.parse(s.events(req.eventsFrom, 5000)),
        })
      case 'memory':
        return reply(req.id, JSON.parse(s.memory(req.pid, req.addr, req.words)))
      case 'events':
        return reply(req.id, JSON.parse(s.events(req.from, req.max)))
      case 'listing':
        return reply(req.id, JSON.parse(s.listing(req.pid)))
      case 'breakpoints': {
        const pids = new module!.UIntList(), pcs = new module!.UIntList()
        req.pids.forEach((pid, i) => { pids.push_back(pid); pcs.push_back(req.pcs[i]) })
        s.setProcessBreakpoints(pids, pcs)
        pids.delete()
        pcs.delete()
        return reply(req.id, null)
      }
    }
  } catch (err) {
    postMessage({ id: req.id, ok: false, error: String(err) })
  }
}
