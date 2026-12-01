import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  type Snapshot,
  type StageName,
  type Status,
} from './sim/types'
import { PipelinePanel } from './components/PipelinePanel'
import { MemoryPanel, RadixToggle, RegistersPanel } from './components/StatePanels'
import { ConsolePanel, EventsPanel, PredictorPanel, StatsPanel, VmPanel } from './components/InfoPanels'
import { SettingsPanel } from './components/SettingsPanel'

const STORAGE_SOURCE = 'rvsim.source'
const STORAGE_OPTIONS = 'rvsim.options'
const HISTORY = 40

function stored<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key)
    return v ? { ...fallback, ...JSON.parse(v) } : fallback
  } catch {
    return fallback
  }
}
function storedText(key: string, fallback: string) {
  try {
    return localStorage.getItem(key) ?? fallback
  } catch {
    return fallback
  }
}
function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* private mode: nothing to do */
  }
}

type Tab = 'memory' | 'stats' | 'predictor' | 'vm' | 'events' | 'settings'
type Busy = 'idle' | 'running' | 'animating'

export default function App() {
  const client = useMemo(() => new SimulatorClient(), [])
  const [source, setSource] = useState(() => storedText(STORAGE_SOURCE, EXAMPLES[0]?.source ?? '.text\n'))
  const [options, setOptions] = useState<Options>(() => stored(STORAGE_OPTIONS, DEFAULT_OPTIONS))
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([])
  const [listing, setListing] = useState<Listing | null>(null)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [events, setEvents] = useState<string[]>([])
  const [history, setHistory] = useState<Cycle[]>([])
  const [busy, setBusy] = useState<Busy>('idle')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('memory')
  const [radix, setRadix] = useState<Radix>('hex')
  const [speed, setSpeed] = useState(4) // animation: cycles per second
  const [version, setVersion] = useState(0)

  const loadedKey = useRef<string | null>(null)
  const stopAnimation = useRef(false)
  const eventsRef = useRef<string[]>([])

  const key = JSON.stringify([source, options])
  const loaded = loadedKey.current === key
  const status: Status | null = loaded && snapshot ? snapshot.state.status : null
  const lastCycle = history.length ? history[history.length - 1] : null

  useEffect(() => save(STORAGE_SOURCE, source), [source])
  useEffect(() => save(STORAGE_OPTIONS, JSON.stringify(options)), [options])
  useEffect(() => {
    client.onProgress = setProgress
  }, [client])

  // Check the program while it is typed.
  useEffect(() => {
    const t = setTimeout(() => {
      client.assemble(source).then((r) => setDiagnostics(r.errors)).catch((e) => setError(String(e)))
    }, 250)
    return () => clearTimeout(t)
  }, [client, source])

  const refresh = useCallback(async () => {
    const s = await client.snapshot(eventsRef.current.length, options.virtualMemory)
    eventsRef.current = eventsRef.current.concat(s.events.events)
    setEvents(eventsRef.current)
    setSnapshot(s)
    setVersion((v) => v + 1)
  }, [client, options.virtualMemory])

  // Load the program (again) if the source or settings changed since the last load.
  const ensureLoaded = useCallback(async (force = false) => {
    if (!force && loadedKey.current === key) return true
    setError(null)
    const r = await client.load([source], ['program.asm'], options)
    if (!r.ok) {
      loadedKey.current = null
      setDiagnostics(r.errors.filter((e) => e.line > 0))
      const general = r.errors.filter((e) => e.line === 0).map((e) => e.message)
      setError(general.length ? general.join('; ') : 'The program has errors: see the marked lines.')
      setSnapshot(null)
      return false
    }
    loadedKey.current = key
    setListing(await client.listing(1))
    setHistory([])
    eventsRef.current = []
    setEvents([])
    await refresh()
    return true
  }, [client, key, source, options, refresh])

  const guard = useCallback(async (fn: () => Promise<void>) => {
    try {
      await fn()
    } catch (e) {
      setError(String(e))
    }
  }, [])

  const step = (n: number) => guard(async () => {
    if (!(await ensureLoaded())) return
    const r = await client.step(n)
    setHistory((h) => h.concat(r.cycles).slice(-HISTORY))
    await refresh()
  })

  const run = () => guard(async () => {
    if (!(await ensureLoaded())) return
    setBusy('running')
    setProgress(0)
    try {
      const r = await client.run()
      setHistory(r.cycles.slice(-HISTORY)) // the cycles in between were not recorded: start the diagram afresh
      await refresh()
    } finally {
      setBusy('idle')
    }
  })

  const animate = () => guard(async () => {
    if (!(await ensureLoaded())) return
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
    await ensureLoaded(true)
  })

  // Source lines of the instructions in each pipeline stage, for the editor markers.
  const stageLines = useMemo(() => {
    const m = new Map<number, StageName[]>()
    if (!lastCycle || !listing || !loaded) return m
    for (const st of STAGES) {
      const s = lastCycle.stages[st]
      if (!s.valid || s.pc === undefined) continue
      const line = listing.text[s.pc / 4]?.line
      if (line) m.set(line, [...(m.get(line) ?? []), st])
    }
    return m
  }, [lastCycle, listing, loaded])

  const fetchMemory = useCallback((addr: number, words: number) => client.memory(1, addr, words), [client])
  const proc = snapshot?.state.processes[0]
  const canStep = busy === 'idle' && status !== 'finished' && status !== 'cycle-limit'
  const statusText = busy === 'running' ? `running… cycle ${progress.toLocaleString()}`
    : !loaded ? (diagnostics.length ? `${diagnostics.length} error${diagnostics.length > 1 ? 's' : ''}` : 'not started')
    : status === 'finished' ? 'finished' : status === 'breakpoint' ? 'at breakpoint'
    : status === 'cycle-limit' ? 'stopped: cycle limit' : 'paused'

  return (
    <div className="app">
      <header className="toolbar">
        <h1>RISC-V simulator</h1>
        <label className="examples">
          <span className="visually-hidden">Example program</span>
          <select value="" onChange={(e) => {
            const ex = EXAMPLES.find((x) => x.id === e.target.value)
            if (ex) setSource(ex.source)
          }}>
            <option value="" disabled>Load an example…</option>
            {EXAMPLES.map((ex) => <option key={ex.id} value={ex.id}>{ex.title}</option>)}
          </select>
        </label>
        <div className="actions">
          <button onClick={reset} disabled={busy !== 'idle'} title="Assemble and restart">Reset</button>
          <button onClick={() => step(1)} disabled={!canStep} title="One clock cycle">Step</button>
          <button onClick={() => step(10)} disabled={!canStep}>+10</button>
          {busy === 'idle'
            ? <>
                <button onClick={animate} disabled={!canStep} title="Step automatically">Animate</button>
                <button className="primary" onClick={run} disabled={!canStep}>Run</button>
              </>
            : <button className="primary" onClick={pause}>Pause</button>}
          <label className="speed" title="Animation speed">
            <input type="range" min={1} max={30} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} />
            <span>{speed}/s</span>
          </label>
        </div>
        <div className={`status status-${status ?? 'idle'}`} role="status">
          {statusText}
          {snapshot && loaded && <span className="muted"> · cycle {snapshot.state.stats.cycles.toLocaleString()} · CPI {snapshot.state.stats.instructions ? snapshot.state.stats.cpi.toFixed(2) : '-'}</span>}
        </div>
      </header>

      {error && <div className="error-banner" role="alert">{error}</div>}

      <main className="layout">
        <section className="pane editor-pane" aria-label="Program">
          <Editor value={source} onChange={setSource} diagnostics={diagnostics} stageLines={stageLines} />
          {!loaded && snapshot && <div className="hint">The program or settings changed: the next Step or Run restarts it.</div>}
          <div className="console-pane">
            <h2>Output</h2>
            <ConsolePanel state={loaded ? snapshot?.state ?? null : null} />
          </div>
        </section>

        <section className="pane" aria-label="Pipeline">
          <h2>{options.model === 'pipelined' ? 'Pipeline' : 'CPU'}</h2>
          <PipelinePanel cycle={loaded ? lastCycle : null} history={history} singleCycle={options.model !== 'pipelined'} />
        </section>

        <section className="pane" aria-label="Registers">
          <div className="pane-head">
            <h2>Registers</h2>
            <RadixToggle radix={radix} onChange={setRadix} />
          </div>
          {proc && loaded ? <RegistersPanel registers={proc.registers} pc={proc.pc} radix={radix} /> : <p className="muted">Not started.</p>}
        </section>

        <section className="pane tabs-pane">
          <div className="tabs" role="tablist">
            {(['memory', 'stats', 'predictor', 'vm', 'events', 'settings'] as Tab[]).map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
                {{ memory: 'Memory', stats: 'Statistics', predictor: 'Predictor', vm: 'Virtual memory', events: 'Events', settings: 'Settings' }[t]}
              </button>
            ))}
          </div>
          <div className="tab-body" role="tabpanel">
            {tab === 'settings' && <SettingsPanel options={options} onChange={setOptions} />}
            {tab !== 'settings' && (!snapshot || !loaded) && <p className="muted">Step or run the program first.</p>}
            {snapshot && loaded && tab === 'memory' && (
              <MemoryPanel fetch={fetchMemory} symbols={listing?.symbols ?? {}} radix={radix} version={version} />
            )}
            {snapshot && loaded && tab === 'stats' && <StatsPanel state={snapshot.state} />}
            {snapshot && loaded && tab === 'predictor' && <PredictorPanel predictor={snapshot.predictor} />}
            {snapshot && loaded && tab === 'vm' && <VmPanel vm={snapshot.vm} enabled={options.virtualMemory} exited={snapshot.state.processes.every((p) => p.state === 'terminated')} />}
            {snapshot && loaded && tab === 'events' && <EventsPanel events={events} total={snapshot.events.total} />}
          </div>
        </section>
      </main>
    </div>
  )
}
