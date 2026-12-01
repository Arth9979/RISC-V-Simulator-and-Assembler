import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ChevronsRight, Code2, FastForward, Moon, PanelLeftClose, PanelLeftOpen, Pause, Play, RotateCcw, Settings, StepForward, Sun, Terminal,
} from 'lucide-react'
import { Editor } from './editor/Editor'
import { EXAMPLES } from './examples'
import type { Radix } from './format'
import { SimulatorClient } from './sim/client'
import {
  DEFAULT_OPTIONS, STAGES,
  type Cycle, type Diagnostic, type Listing, type Options, type SimEvent, type Snapshot, type StageName, type Status,
} from './sim/types'
import { PipelineView } from './views/PipelineView'
import { MemoryView } from './views/MemoryView'
import { VmView } from './views/VmView'
import { AnalyticsView } from './views/AnalyticsView'
import { EventsView } from './views/EventsView'
import { SettingsDrawer } from './views/SettingsDrawer'
import { Button, cn, CountBadge, IconButton, Pill, Tip, TooltipProvider } from './ui/primitives'

const STORAGE_SOURCE = 'rvsim.source'
const STORAGE_OPTIONS = 'rvsim.options'
const STORAGE_THEME = 'rvsim.theme'
const STORAGE_SIDEBAR = 'rvsim.sidebar'
const HISTORY = 48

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

// ---------------------------------------------------------------- pages (hash routes)
const PAGES = ['pipeline', 'memory', 'vm', 'analytics', 'events'] as const
type Page = (typeof PAGES)[number]
const PAGE_TITLE: Record<Page, string> = { pipeline: 'Pipeline', memory: 'Memory', vm: 'Virtual memory', analytics: 'Analytics', events: 'Events' }

function pageFromHash(): Page {
  const p = window.location.hash.replace(/^#\/?/, '') as Page
  return PAGES.includes(p) ? p : 'pipeline'
}
function usePage(): [Page, (p: Page) => void] {
  const [page, setPage] = useState<Page>(pageFromHash)
  useEffect(() => {
    const on = () => setPage(pageFromHash())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return [page, (p: Page) => { window.location.hash = `/${p}` }]
}

type Busy = 'idle' | 'running' | 'animating'
type SidebarState = 'code' | 'output' | 'closed'

export default function App() {
  const client = useMemo(() => new SimulatorClient(), [])
  const [page, goTo] = usePage()
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (readStorage(STORAGE_THEME) === 'light' ? 'light' : 'dark'))
  const [sidebar, setSidebar] = useState<SidebarState>(() => {
    const s = readStorage(STORAGE_SIDEBAR)
    return s === 'output' || s === 'closed' ? s : 'code'
  })
  const [settingsOpen, setSettingsOpen] = useState(false)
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

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    writeStorage(STORAGE_THEME, theme)
  }, [theme])
  useEffect(() => writeStorage(STORAGE_SIDEBAR, sidebar), [sidebar])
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
      if (!general.length) setSidebar('code')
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
  const reset = () => guard(async () => { await load(options, true) })
  const applyOptions = (o: Options) => {
    setOptions(o)
    guard(async () => { await load(o, true) })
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
  const stats = loaded ? snapshot?.state.stats : undefined
  const canStep = busy === 'idle' && status !== 'finished' && status !== 'cycle-limit'
  const hasOutput = !!proc?.console

  const statusPill = busy === 'running' ? <Pill tone="blue">Running · {progress.toLocaleString()}</Pill>
    : busy === 'animating' ? <Pill tone="blue">Animating</Pill>
    : !loaded ? (diagnostics.length ? <Pill tone="red">{diagnostics.length} error{diagnostics.length > 1 ? 's' : ''}</Pill> : <Pill>Ready</Pill>)
    : status === 'finished' ? <Pill tone="green">Finished</Pill>
    : status === 'breakpoint' ? <Pill tone="amber">Breakpoint</Pill>
    : status === 'cycle-limit' ? <Pill tone="red">Cycle limit</Pill>
    : <Pill>Paused</Pill>

  const badges: Record<Page, ReactNode> = {
    pipeline: null,
    memory: null,
    vm: !options.virtualMemory ? <span className="rounded-[3px] border border-line px-1 text-[10px] text-fg-3">OFF</span>
      : loaded && snapshot?.state.vm?.pageFaults ? <CountBadge>{snapshot.state.vm.pageFaults.toLocaleString()}</CountBadge> : null,
    analytics: pipelined && stats?.mispredictions ? <CountBadge>{stats.mispredictions.toLocaleString()}</CountBadge> : null,
    events: loaded && events.length ? <CountBadge>{events.length.toLocaleString()}</CountBadge> : null,
  }

  return (
    <TooltipProvider>
      <div className="flex h-screen min-h-[600px] flex-col">
        {/* ---------------------------------------------------------- control bar */}
        <header className="flex h-11 shrink-0 items-center gap-3 border-b border-line bg-surface px-3">
          <div className="flex items-center gap-2 pr-1">
            <div className="num flex size-6 items-center justify-center rounded border border-line-strong text-[10px] font-semibold text-fg">RV</div>
            <h1 className="hidden text-[13px] font-medium whitespace-nowrap md:block">RISC-V Simulator</h1>
          </div>
          <select className="control w-44" value="" aria-label="Open an example program"
                  onChange={(e) => {
                    const ex = EXAMPLES.find((x) => x.id === e.target.value)
                    if (ex) {
                      setSource(ex.source)
                      if (sidebar === 'closed') setSidebar('code')
                    }
                  }}>
            <option value="" disabled>Open example…</option>
            {EXAMPLES.map((ex) => <option key={ex.id} value={ex.id}>{ex.title}</option>)}
          </select>
          <div className="h-5 w-px bg-line" aria-hidden />
          <div className="flex items-center gap-1">
            <Tip content="Assemble and restart"><Button icon={RotateCcw} onClick={reset} disabled={busy !== 'idle'}>Reset</Button></Tip>
            <Tip content="One clock cycle"><Button icon={StepForward} onClick={() => step(1)} disabled={!canStep}>Step</Button></Tip>
            <Tip content="Ten clock cycles"><Button icon={ChevronsRight} onClick={() => step(10)} disabled={!canStep}>10</Button></Tip>
            {busy === 'idle' ? (
              <>
                <Tip content="Step automatically at the chosen speed"><Button icon={Play} onClick={animate} disabled={!canStep}>Animate</Button></Tip>
                <Tip content="Run to the end"><Button variant="primary" icon={FastForward} onClick={run} disabled={!canStep}>Run</Button></Tip>
              </>
            ) : (
              <Button variant="primary" icon={Pause} onClick={pause}>Pause</Button>
            )}
            <label className="ml-2 hidden items-center gap-2 text-2xs text-fg-3 lg:flex" title="Animation speed">
              <input type="range" min={1} max={30} value={speed} onChange={(e) => setSpeed(Number(e.target.value))}
                     className="w-20 accent-[var(--accent-focus)]" aria-label="Animation speed" />
              <span className="num w-8">{speed}/s</span>
            </label>
          </div>
          <div className="ml-auto flex items-center gap-3">
            {statusPill}
            <div className="num hidden gap-3 text-xs text-fg-3 sm:flex">
              <span>cycle <span className="text-fg">{(stats?.cycles ?? 0).toLocaleString()}</span></span>
              <span>CPI <span className="text-fg">{stats?.instructions ? stats.cpi.toFixed(2) : '–'}</span></span>
            </div>
            <div className="h-5 w-px bg-line" aria-hidden />
            <IconButton icon={theme === 'dark' ? Sun : Moon} label={theme === 'dark' ? 'Light theme' : 'Dark theme'}
                        onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} />
            <IconButton icon={Settings} label="Settings" onClick={() => setSettingsOpen(true)} />
          </div>
        </header>

        {error && (
          <div role="alert" className="flex items-center gap-2 border-b border-tred/30 bg-tred-bg px-3 py-1.5 text-xs text-tred">
            {error}
            <button className="ml-auto underline" onClick={() => setError(null)}>Dismiss</button>
          </div>
        )}

        <div className="flex min-h-0 flex-1">
          {/* ---------------------------------------------------------- program sidebar */}
          {sidebar === 'closed' ? (
            <nav className="flex w-10 shrink-0 flex-col items-center gap-1 border-r border-line bg-surface py-2" aria-label="Program">
              <IconButton icon={PanelLeftOpen} label="Show program" onClick={() => setSidebar('code')} />
              <IconButton icon={Code2} label="Code" onClick={() => setSidebar('code')} />
              <div className="relative">
                <IconButton icon={Terminal} label="Output" onClick={() => setSidebar('output')} />
                {hasOutput && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-focus" aria-hidden />}
              </div>
            </nav>
          ) : (
            <aside className="flex w-[clamp(320px,32vw,540px)] shrink-0 flex-col border-r border-line bg-surface" aria-label="Program">
              <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line px-2">
                <SideTab active={sidebar === 'code'} onClick={() => setSidebar('code')} icon={Code2}>program.asm</SideTab>
                <SideTab active={sidebar === 'output'} onClick={() => setSidebar('output')} icon={Terminal}>
                  Output{hasOutput && <span className="size-1.5 rounded-full bg-focus" aria-hidden />}
                </SideTab>
                <div className="ml-auto flex items-center gap-1">
                  {sidebar === 'code' && (diagnostics.length
                    ? <Pill tone="red">{diagnostics.length} error{diagnostics.length > 1 ? 's' : ''}</Pill>
                    : !loaded && snapshot ? <Pill tone="amber">edited · restarts on next step</Pill> : null)}
                  <IconButton icon={PanelLeftClose} label="Hide program" onClick={() => setSidebar('closed')} />
                </div>
              </div>
              <div className={cn('min-h-0 flex-1', sidebar !== 'code' && 'hidden')}>
                <Editor value={source} onChange={setSource} diagnostics={diagnostics} stageLines={stageLines} />
              </div>
              {sidebar === 'output' && <Output proc={proc} />}
            </aside>
          )}

          {/* ---------------------------------------------------------- workspace */}
          <div className="flex min-w-0 flex-1 flex-col">
            <nav className="flex h-10 shrink-0 items-end gap-1 overflow-x-auto border-b border-line bg-surface px-2 scroll-thin" aria-label="Views">
              {PAGES.map((p) => (
                <a key={p} href={`#/${p}`} aria-current={page === p ? 'page' : undefined}
                   className={cn('-mb-px flex h-9 shrink-0 items-center gap-1.5 border-b-2 px-3 text-[13px] transition-colors',
                     page === p ? 'border-focus text-fg' : 'border-transparent text-fg-2 hover:text-fg')}>
                  {PAGE_TITLE[p]}{badges[p]}
                </a>
              ))}
              <div className="ml-auto hidden items-center gap-1 self-center pr-1 xl:flex">
                <ConfigChip>{pipelined ? '5-stage' : 'single-cycle'}</ConfigChip>
                {pipelined && <ConfigChip>{options.forwarding ? 'forwarding' : 'no forwarding'}</ConfigChip>}
                {pipelined && <ConfigChip>{options.predictor === 'static' ? 'static BP' : `${options.predictor} BP`}</ConfigChip>}
                <ConfigChip>{options.virtualMemory ? `VM ${options.frames}×${options.pageSize} B ${options.policy.toUpperCase()}` : 'ideal memory'}</ConfigChip>
              </div>
            </nav>
            <main className="min-h-0 flex-1 overflow-auto p-2 scroll-thin">
              {page === 'pipeline' && (
                <PipelineView cycle={lastCycle} history={loaded ? history : []} singleCycle={!pipelined} proc={proc} radix={radix} onRadix={setRadix} />
              )}
              {page === 'memory' && (
                <div className="h-full overflow-hidden rounded-md border border-line bg-surface">
                  {proc && vmProc ? (
                    <MemoryView fetch={fetchMemory} regions={vmProc.regions} symbols={listing?.symbols ?? {}} pc={proc.pc}
                                sp={proc.registers[2]} brk={vmProc.heapBreak > vmProc.heapStart ? vmProc.heapBreak : null}
                                access={lastCycle?.mem} cycle={lastCycle?.cycle ?? 0} version={version} jump={jump} />
                  ) : <NotStarted />}
                </div>
              )}
              {page === 'vm' && (
                <VmView vm={loaded ? snapshot?.vm ?? null : null} prevVm={prevSnapshot?.vm ?? null} stats={loaded ? snapshot?.state.vm : undefined}
                        enabled={options.virtualMemory} exited={!!proc && proc.state === 'terminated'}
                        onEnable={() => applyOptions({ ...options, virtualMemory: true })} />
              )}
              {page === 'analytics' && (
                <AnalyticsView state={loaded ? snapshot?.state ?? null : null} predictor={loaded ? snapshot?.predictor ?? null : null}
                               cycle={lastCycle} pipelined={pipelined} forwarding={options.forwarding} />
              )}
              {page === 'events' && (
                <div className="h-full overflow-hidden rounded-md border border-line bg-surface">
                  {loaded ? (
                    <EventsView events={events} total={snapshot?.events.total ?? 0}
                                onJump={(addr: number) => { setJump({ addr, nonce: Date.now() }); goTo('memory') }} />
                  ) : <NotStarted />}
                </div>
              )}
            </main>
          </div>
        </div>
      </div>
      <SettingsDrawer open={settingsOpen} onOpenChange={setSettingsOpen} applied={options} onApply={applyOptions} />
    </TooltipProvider>
  )
}

function SideTab({ active, onClick, icon: Icon, children }: { active: boolean; onClick: () => void; icon: typeof Code2; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
            className={cn('flex h-7 items-center gap-1.5 rounded px-2 text-xs transition-colors', active ? 'bg-hover text-fg' : 'text-fg-2 hover:text-fg')}>
      <Icon className="size-3.5" strokeWidth={1.75} aria-hidden />
      {children}
    </button>
  )
}

function Output({ proc }: { proc: Snapshot['state']['processes'][number] | undefined }) {
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3 scroll-thin">
      {proc?.console ? <pre className="num text-xs whitespace-pre-wrap text-fg">{proc.console}</pre>
        : <p className="text-xs text-fg-3">No output yet. Programs print with ecall: a7 = 1 (int), 4 (string), 11 (char).</p>}
      {proc?.state === 'terminated' && (
        <p className={cn('mt-3 border-t border-line pt-2 text-xs', proc.reason === 'exit' ? 'text-tgreen' : 'text-tred')}>
          {proc.reason === 'exit' ? `Exited with code ${proc.exitCode}` : `Killed: ${proc.reason}`}
        </p>
      )}
    </div>
  )
}

function ConfigChip({ children }: { children: ReactNode }) {
  return <span className="num rounded-[3px] border border-line px-1.5 text-2xs leading-[18px] text-fg-3">{children}</span>
}

function NotStarted() {
  return <p className="p-4 text-xs text-fg-3">Press Step or Run to start the program.</p>
}
