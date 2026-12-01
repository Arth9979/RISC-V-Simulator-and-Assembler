import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as Tabs from '@radix-ui/react-tabs'
import { ChevronsRight, FastForward, Pause, Play, RotateCcw, StepForward } from 'lucide-react'
import { Editor } from './editor/Editor'
import { EXAMPLES } from './examples'
import type { Radix } from './format'
import { SimulatorClient } from './sim/client'
import {
  DEFAULT_OPTIONS,
  STAGES,
  type Cycle,
  type Diagnostic,
  type Listing,
  type Options,
  type SimEvent,
  type Snapshot,
  type StageName,
  type Status,
} from './sim/types'
import { PipelinePanel } from './components/PipelinePanel'
import { Registers } from './components/Registers'
import { MemoryTab } from './inspector/MemoryTab'
import { StatsTab } from './inspector/StatsTab'
import { PredictorTab } from './inspector/PredictorTab'
import { VmTab } from './inspector/VmTab'
import { EventsTab } from './inspector/EventsTab'
import { SettingsTab } from './inspector/SettingsTab'
import { Button, cn, CountBadge, Panel, Pill, Segmented, Tip, TooltipProvider } from './ui/primitives'

const STORAGE_SOURCE = 'rvsim.source'
const STORAGE_OPTIONS = 'rvsim.options'
const HISTORY = 40

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function writeStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* storage unavailable (private mode): nothing to persist */
  }
}
function storedOptions(): Options {
  try {
    const v = readStorage(STORAGE_OPTIONS)
    return v ? { ...DEFAULT_OPTIONS, ...JSON.parse(v) } : DEFAULT_OPTIONS
  } catch {
    return DEFAULT_OPTIONS
  }
}

type Tab = 'memory' | 'stats' | 'predictor' | 'vm' | 'events' | 'settings'
type Busy = 'idle' | 'running' | 'animating'

export default function App() {
  const client = useMemo(() => new SimulatorClient(), [])
  const [source, setSource] = useState(() => readStorage(STORAGE_SOURCE) ?? EXAMPLES[0]?.source ?? '.text\n')
  const [options, setOptions] = useState<Options>(storedOptions)
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([])
  const [listing, setListing] = useState<Listing | null>(null)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [prevSnapshot, setPrevSnapshot] = useState<Snapshot | null>(null)
  const [events, setEvents] = useState<SimEvent[]>([])
  const [history, setHistory] = useState<Cycle[]>([])
  const [busy, setBusy] = useState<Busy>('idle')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('memory')
  const [radix, setRadix] = useState<Radix>('hex')
  const [speed, setSpeed] = useState(4)
  const [version, setVersion] = useState(0)
  const [jump, setJump] = useState<{ addr: number; nonce: number } | null>(null)

  const loadedKey = useRef<string | null>(null)
  const stopAnimation = useRef(false)
  const eventsRef = useRef<SimEvent[]>([])
  const snapshotRef = useRef<Snapshot | null>(null)

  const key = JSON.stringify([source, options])
  const loaded = loadedKey.current === key
  const status: Status | null = loaded && snapshot ? snapshot.state.status : null
  const lastCycle = loaded && history.length ? history[history.length - 1] : null
  const pipelined = options.model === 'pipelined'

  useEffect(() => writeStorage(STORAGE_SOURCE, source), [source])
  useEffect(() => writeStorage(STORAGE_OPTIONS, JSON.stringify(options)), [options])
  useEffect(() => {
    client.onProgress = setProgress
  }, [client])

  // Check the program as it is typed.
  useEffect(() => {
    const t = setTimeout(() => {
      client.assemble(source).then((r) => setDiagnostics(r.errors)).catch((e) => setError(String(e)))
    }, 250)
    return () => clearTimeout(t)
  }, [client, source])

  const refresh = useCallback(async () => {
    const s = await client.snapshot(eventsRef.current.length, true)
    eventsRef.current = eventsRef.current.concat(s.events.events)
    setEvents(eventsRef.current)
    setPrevSnapshot(snapshotRef.current)
    snapshotRef.current = s
    setSnapshot(s)
    setVersion((v) => v + 1)
  }, [client])

  const load = useCallback(async (opts: Options, force = false) => {
    const k = JSON.stringify([source, opts])
    if (!force && loadedKey.current === k) return true
    setError(null)
    const r = await client.load([source], ['program.asm'], opts)
    if (!r.ok) {
      loadedKey.current = null
      setDiagnostics(r.errors.filter((e) => e.line > 0))
      const general = r.errors.filter((e) => e.line === 0).map((e) => e.message)
      setError(general.length ? general.join('; ') : 'The program has errors. Fix the marked lines and try again.')
      setSnapshot(null)
      return false
    }
    loadedKey.current = k
    setListing(await client.listing(1))
    setHistory([])
    eventsRef.current = []
    snapshotRef.current = null
    setEvents([])
    await refresh()
    return true
  }, [client, source, refresh])

  const guard = (fn: () => Promise<void>) => fn().catch((e) => setError(String(e)))

  const step = (n: number) => guard(async () => {
    if (!(await load(options))) return
    const r = await client.step(n)
    setHistory((h) => h.concat(r.cycles).slice(-HISTORY))
    await refresh()
  })

  const run = () => guard(async () => {
    if (!(await load(options))) return
    setBusy('running')
    setProgress(0)
    try {
      const r = await client.run()
      setHistory(r.cycles.slice(-HISTORY)) // cycles in between were not recorded: restart the diagram
      await refresh()
    } finally {
      setBusy('idle')
    }
  })

  const animate = () => guard(async () => {
    if (!(await load(options))) return
    setBusy('animating')
    stopAnimation.current = false
    try {
      for (;;) {
        const r = await client.step(1)
        setHistory((h) => h.concat(r.cycles).slice(-HISTORY))
        await refresh()
        if (r.status !== 'running' || stopAnimation.current) break
        await new Promise((res) => setTimeout(res, 1000 / speed))
        if (stopAnimation.current) break
      }
    } finally {
      setBusy('idle')
    }
  })

  const pause = () => {
    stopAnimation.current = true
    if (busy === 'running') client.pause()
  }

  const reset = () => guard(async () => {
    await load(options, true)
  })

  const applyOptions = (o: Options) => {
    setOptions(o)
    guard(async () => {
      await load(o, true)
    })
  }

  const stageLines = useMemo(() => {
    const m = new Map<number, StageName[]>()
    if (!lastCycle || !listing) return m
    for (const st of STAGES) {
      const s = lastCycle.stages[st]
      if (!s.valid || s.pc === undefined) continue
      const line = listing.text[s.pc / 4]?.line
      if (line) m.set(line, [...(m.get(line) ?? []), st])
    }
    return m
  }, [lastCycle, listing])

  const fetchMemory = useCallback((addr: number, words: number) => client.memory(1, addr, words), [client])
  const proc = loaded ? snapshot?.state.processes[0] : undefined
  const vmProc = loaded ? snapshot?.vm?.processes[0] : undefined
  const canStep = busy === 'idle' && status !== 'finished' && status !== 'cycle-limit'
  const stats = loaded ? snapshot?.state.stats : undefined

  const statusPill = busy === 'running' ? <Pill tone="blue">Running · {progress.toLocaleString()}</Pill>
    : busy === 'animating' ? <Pill tone="blue">Animating</Pill>
    : !loaded ? (diagnostics.length ? <Pill tone="red">{diagnostics.length} error{diagnostics.length > 1 ? 's' : ''}</Pill> : <Pill>Ready</Pill>)
    : status === 'finished' ? <Pill tone="green">Finished</Pill>
    : status === 'breakpoint' ? <Pill tone="amber">Breakpoint</Pill>
    : status === 'cycle-limit' ? <Pill tone="red">Cycle limit</Pill>
    : <Pill tone="slate">Paused</Pill>

  return (
    <TooltipProvider>
      <div className="flex h-screen min-h-[640px] flex-col">
        <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-200 bg-white px-3 py-2">
          <div className="flex items-center gap-2">
            <div className="num flex size-6 items-center justify-center rounded-md bg-slate-900 text-2xs font-bold text-white">RV</div>
            <h1 className="text-[13px] font-semibold whitespace-nowrap">RISC-V Simulator</h1>
            <span className="hidden text-xs text-slate-400 sm:inline">RV32IM</span>
          </div>
          <select className="control w-48" value="" aria-label="Open an example program"
                  onChange={(e) => {
                    const ex = EXAMPLES.find((x) => x.id === e.target.value)
                    if (ex) setSource(ex.source)
                  }}>
            <option value="" disabled>Open example…</option>
            {EXAMPLES.map((ex) => <option key={ex.id} value={ex.id}>{ex.title}</option>)}
          </select>
          <div className="flex items-center gap-1">
            <Tip content="Assemble and restart"><Button icon={RotateCcw} onClick={reset} disabled={busy !== 'idle'}>Reset</Button></Tip>
            <Tip content="Advance one clock cycle"><Button icon={StepForward} onClick={() => step(1)} disabled={!canStep}>Step</Button></Tip>
            <Tip content="Advance ten cycles"><Button icon={ChevronsRight} onClick={() => step(10)} disabled={!canStep}>10</Button></Tip>
            {busy === 'idle' ? (
              <>
                <Tip content="Step automatically at the chosen speed"><Button icon={Play} onClick={animate} disabled={!canStep}>Animate</Button></Tip>
                <Tip content="Run to the end"><Button variant="primary" icon={FastForward} onClick={run} disabled={!canStep}>Run</Button></Tip>
              </>
            ) : (
              <Button variant="primary" icon={Pause} onClick={pause}>Pause</Button>
            )}
            <label className="ml-2 flex items-center gap-2 text-xs text-slate-500">
              <input type="range" min={1} max={30} value={speed} onChange={(e) => setSpeed(Number(e.target.value))}
                     className="w-20 accent-slate-900" aria-label="Animation speed" />
              <span className="num w-9">{speed}/s</span>
            </label>
          </div>
          <div className="ml-auto flex items-center gap-3">
            <div className="hidden items-center gap-1 2xl:flex">
              <Pill>{pipelined ? '5-stage' : 'Single-cycle'}</Pill>
              {pipelined && <Pill>{options.forwarding ? 'Forwarding' : 'No forwarding'}</Pill>}
              {pipelined && <Pill>{options.predictor === 'static' ? 'Static BP' : options.predictor === '1bit' ? '1-bit BP' : '2-bit BP'}</Pill>}
              <Pill tone={options.virtualMemory ? 'purple' : 'slate'}>{options.virtualMemory ? `VM · ${options.policy.toUpperCase()}` : 'Ideal memory'}</Pill>
            </div>
            {statusPill}
            <div className="num flex gap-3 text-xs text-slate-500">
              <span>cycle <span className="font-semibold text-slate-900">{(stats?.cycles ?? 0).toLocaleString()}</span></span>
              <span>CPI <span className="font-semibold text-slate-900">{stats?.instructions ? stats.cpi.toFixed(2) : '–'}</span></span>
            </div>
          </div>
        </header>

        {error && (
          <div role="alert" className="flex items-center gap-2 border-b border-red-200 bg-red-50 px-3 py-1.5 text-xs text-red-800">
            <span className="size-1.5 rounded-full bg-red-500" aria-hidden />{error}
            <button className="ml-auto text-red-700 underline" onClick={() => setError(null)}>Dismiss</button>
          </div>
        )}

        <main className="grid min-h-0 flex-1 gap-2 p-2 max-lg:overflow-auto lg:grid-cols-[minmax(340px,5fr)_minmax(0,9fr)]">
          <div className="flex min-h-[520px] flex-col gap-2 lg:min-h-0">
            <Panel title="program.asm" className="flex-1"
                   actions={diagnostics.length ? <Pill tone="red">{diagnostics.length} error{diagnostics.length > 1 ? 's' : ''}</Pill>
                     : !loaded && snapshot ? <Pill tone="amber">Edited · restarts on next step</Pill> : <Pill tone="green">Assembles</Pill>}
                   bodyClassName="overflow-hidden">
              <Editor value={source} onChange={setSource} diagnostics={diagnostics} stageLines={stageLines} />
            </Panel>
            <Panel title="Output" className="h-36 shrink-0"
                   actions={proc?.state === 'terminated' && (proc.reason === 'exit'
                     ? <Pill tone="green">exit code {proc.exitCode}</Pill>
                     : <Pill tone="red">killed</Pill>)}>
              <div className="px-3 py-2">
                {proc?.console ? <pre className="num text-xs whitespace-pre-wrap text-slate-800">{proc.console}</pre>
                  : <span className="text-xs text-slate-400">No output yet. Programs print with ecall (a7 = 1, 4 or 11).</span>}
                {proc?.state === 'terminated' && proc.reason !== 'exit' && <p className="mt-1 text-xs text-red-700">{proc.reason}</p>}
              </div>
            </Panel>
          </div>

          <div className="grid min-h-0 gap-2 lg:grid-rows-[minmax(0,1fr)_minmax(0,1.15fr)]">
            <div className="grid min-h-0 gap-2 xl:grid-cols-[minmax(0,1fr)_300px]">
              <Panel title={pipelined ? 'Pipeline' : 'CPU'} className="min-h-[300px] xl:min-h-0"
                     actions={lastCycle && <span className="num text-2xs text-slate-500">cycle {lastCycle.cycle.toLocaleString()}</span>}>
                <PipelinePanel cycle={lastCycle} history={history} singleCycle={!pipelined} />
              </Panel>
              <Panel title="Registers" className="max-xl:max-h-80"
                     actions={<Segmented label="Register format" value={radix} onChange={setRadix}
                                         options={[{ value: 'hex', label: 'Hex' }, { value: 'dec', label: 'Dec' }, { value: 'udec', label: 'Unsigned' }]} />}>
                {proc ? <Registers registers={proc.registers} pc={proc.pc} radix={radix} cycle={stats?.cycles ?? 0} />
                  : <p className="p-3 text-xs text-slate-400">Registers appear once the program starts.</p>}
              </Panel>
            </div>

            <Tabs.Root value={tab} onValueChange={(v) => setTab(v as Tab)}
                       className="flex min-h-[420px] min-w-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white lg:min-h-0">
              <Tabs.List aria-label="Inspector" className="flex h-9 shrink-0 items-end gap-1 overflow-x-auto border-b border-slate-200 bg-slate-50 px-2 scroll-thin">
                {([
                  ['memory', 'Memory', null],
                  ['stats', 'Statistics', null],
                  ['predictor', 'Predictor', pipelined && stats && stats.mispredictions ? <CountBadge tone="red">{stats.mispredictions}</CountBadge> : null],
                  ['vm', 'Virtual memory', options.virtualMemory
                    ? (stats && snapshot?.state.vm?.pageFaults ? <CountBadge tone="red">{snapshot.state.vm.pageFaults}</CountBadge> : null)
                    : <span className="rounded bg-slate-200 px-1 text-[10px] font-semibold text-slate-500">OFF</span>],
                  ['events', 'Events', loaded && events.length ? <CountBadge>{events.length.toLocaleString()}</CountBadge> : null],
                  ['settings', 'Settings', null],
                ] as [Tab, string, ReactNode][]).map(([id, label, badge]) => (
                  <Tabs.Trigger key={id} value={id}
                    className={cn('-mb-px flex h-8 shrink-0 items-center gap-1.5 border-b-2 border-transparent px-2.5 text-xs font-medium text-slate-500 hover:text-slate-900',
                      'data-[state=active]:border-slate-900 data-[state=active]:text-slate-900')}>
                    {label}{badge}
                  </Tabs.Trigger>
                ))}
              </Tabs.List>
              <div className="min-h-0 flex-1">
                <Tabs.Content value="memory" className="h-full">
                  {proc && vmProc ? (
                    <MemoryTab fetch={fetchMemory} regions={vmProc.regions} symbols={listing?.symbols ?? {}} pc={proc.pc}
                               sp={proc.registers[2]} brk={vmProc.heapBreak > vmProc.heapStart ? vmProc.heapBreak : null}
                               access={lastCycle?.mem} cycle={lastCycle?.cycle ?? 0} version={version} jump={jump} />
                  ) : <NotStarted />}
                </Tabs.Content>
                <Tabs.Content value="stats" className="h-full overflow-auto scroll-thin">
                  {loaded && snapshot ? <StatsTab state={snapshot.state} pipelined={pipelined} forwarding={options.forwarding} /> : <NotStarted />}
                </Tabs.Content>
                <Tabs.Content value="predictor" className="h-full">
                  {loaded && snapshot ? <PredictorTab predictor={snapshot.predictor} stats={snapshot.state.stats} cycle={lastCycle} pipelined={pipelined} /> : <NotStarted />}
                </Tabs.Content>
                <Tabs.Content value="vm" className="h-full">
                  <VmTab vm={loaded ? snapshot?.vm ?? null : null} prevVm={prevSnapshot?.vm ?? null} stats={snapshot?.state.vm}
                         enabled={options.virtualMemory}
                         exited={!!snapshot && snapshot.state.processes.every((p) => p.state === 'terminated')}
                         onEnable={() => applyOptions({ ...options, virtualMemory: true })} />
                </Tabs.Content>
                <Tabs.Content value="events" className="h-full">
                  {loaded ? <EventsTab events={events} total={snapshot?.events.total ?? 0}
                                       onJump={(addr) => { setJump({ addr, nonce: Date.now() }); setTab('memory') }} /> : <NotStarted />}
                </Tabs.Content>
                <Tabs.Content value="settings" className="h-full">
                  <SettingsTab applied={options} onApply={applyOptions} />
                </Tabs.Content>
              </div>
            </Tabs.Root>
          </div>
        </main>
      </div>
    </TooltipProvider>
  )
}

function NotStarted() {
  return <p className="p-4 text-xs text-slate-400">Press Step or Run to start the program.</p>
}
