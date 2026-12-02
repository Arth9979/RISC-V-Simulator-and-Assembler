import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  BookOpen, ChevronsRight, Code2, Download, FastForward, FolderOpen, Keyboard, Moon, PanelLeftClose, PanelLeftOpen, Pause, Play, RotateCcw,
  Settings, StepForward, Sun, Terminal,
} from 'lucide-react'
import { Editor, type EditorApi } from './editor/Editor'
import { EXAMPLES } from './examples'
import type { Radix } from './format'
import { SimulatorClient } from './sim/client'
import {
  DEFAULT_OPTIONS, STAGES,
  type Cycle, type Diagnostic, type Listing, type Options, type SimEvent, type Snapshot, type StageName, type Status,
} from './sim/types'
import { PipelineView } from './views/PipelineView'
import { DatapathView } from './views/DatapathView'
import { CachesView } from './views/CacheView'
import { MemoryView } from './views/MemoryView'
import { VmView } from './views/VmView'
import { AnalyticsView } from './views/AnalyticsView'
import { EventsView } from './views/EventsView'
import { SettingsDrawer } from './views/SettingsDrawer'
import { Button, cn, CountBadge, IconButton, Kbd, Modal, Pill, Tip, TooltipProvider } from './ui/primitives'
import { Split } from './ui/Split'
import { COMPACT, useMedia } from './ui/useMedia'

const STORAGE_SOURCE = 'rvsim.source'
const STORAGE_NAME = 'rvsim.filename'
const STORAGE_OPTIONS = 'rvsim.options'
const STORAGE_THEME = 'rvsim.theme'
const STORAGE_SIDEBAR = 'rvsim.sidebar'
const STORAGE_BREAKPOINTS = 'rvsim.breakpoints'
const HISTORY = 2000 // cycles kept for the timing diagram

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
function readJson<T>(key: string, fallback: T): T {
  try {
    const v = readStorage(key)
    return v ? (JSON.parse(v) as T) : fallback
  } catch {
    return fallback
  }
}

// ---------------------------------------------------------------- pages (hash routes)
const PAGES = ['pipeline', 'datapath', 'memory', 'vm', 'cache', 'analytics', 'events'] as const
type Page = (typeof PAGES)[number]
const PAGE_TITLE: Record<Page, string> = { pipeline: 'Pipeline', datapath: 'Datapath', memory: 'Memory', vm: 'Virtual memory', cache: 'Cache', analytics: 'Analytics', events: 'Events' }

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

const SHORTCUTS: [string[], string][] = [
  [['F10'], 'Step one cycle'],
  [['Shift', 'F10'], 'Step ten cycles'],
  [['F5'], 'Run to the end (or the next breakpoint) · Pause while running'],
  [['F6'], 'Animate · stop animating'],
  [['Esc'], 'Pause'],
  [['Shift', 'F5'], 'Reset (assemble and restart)'],
  [['F9'], 'Toggle a breakpoint on the current editor line'],
  [['Alt', '1 – 7'], 'Pipeline, Datapath, Memory, Virtual memory, Cache, Analytics, Events'],
  [['Ctrl', 'B'], 'Show or hide the program sidebar'],
  [['Ctrl', 'S'], 'Save the program as a .asm file'],
  [['Ctrl', 'O'], 'Open a .asm file'],
  [['?'], 'This list'],
]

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
  const [helpOpen, setHelpOpen] = useState(false)
  const [source, setSource] = useState(() => readStorage(STORAGE_SOURCE) ?? EXAMPLES[0]?.source ?? '.text\n')
  const [fileName, setFileName] = useState(() => readStorage(STORAGE_NAME) ?? 'program.asm')
  const [baseline, setBaseline] = useState(source) // last program loaded from an example or a file
  const [pendingReplace, setPendingReplace] = useState<{ source: string; name: string; options?: Options } | null>(null)
  const compact = useMedia(COMPACT)
  const [breakpoints, setBreakpoints] = useState<number[]>(() => readJson(STORAGE_BREAKPOINTS, []))
  const [options, setOptions] = useState<Options>(() => ({ ...DEFAULT_OPTIONS, ...readJson<Partial<Options>>(STORAGE_OPTIONS, {}) }))
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([])
  const [liveListing, setLiveListing] = useState<Listing | null>(null)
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
  const editorApi = useRef<EditorApi | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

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
  useEffect(() => writeStorage(STORAGE_NAME, fileName), [fileName])
  useEffect(() => writeStorage(STORAGE_OPTIONS, JSON.stringify(options)), [options])
  useEffect(() => writeStorage(STORAGE_BREAKPOINTS, JSON.stringify(breakpoints)), [breakpoints])
  useEffect(() => {
    client.onProgress = setProgress
  }, [client])

  // Check the program as it is typed; the listing maps editor lines to addresses (for breakpoints).
  useEffect(() => {
    const t = setTimeout(() => {
      client.assemble(source).then((r) => {
        setDiagnostics(r.errors)
        if (r.ok && r.listing) setLiveListing(r.listing)
      }).catch((e) => setError(String(e)))
    }, 250)
    return () => clearTimeout(t)
  }, [client, source])

  // Breakpoints live on editor lines; the simulator wants the address of the first instruction of each line.
  useEffect(() => {
    if (!liveListing) return
    const pcs: number[] = []
    for (const line of breakpoints) {
      const entry = liveListing.text.find((t) => t.line === line)
      if (entry) pcs.push(entry.pc)
    }
    client.setBreakpoints(pcs).catch((e) => setError(String(e)))
  }, [client, breakpoints, liveListing])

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
    const r = await client.load([source], [fileName], opts)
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
  }, [client, source, fileName, refresh])

  const guard = (fn: () => Promise<void>) => fn().catch((e) => setError(String(e)))
  const canStep = busy === 'idle' && status !== 'finished' && status !== 'cycle-limit'

  const step = (n: number) => guard(async () => {
    if (!canStep || !(await load(options))) return
    const r = await client.step(n)
    setHistory((h) => h.concat(r.cycles).slice(-HISTORY))
    await refresh()
  })

  const run = () => guard(async () => {
    if (!canStep || !(await load(options))) return
    setBusy('running')
    setProgress(0)
    try {
      const r = await client.run()
      // a run returns its last 256 cycles; older ones in between were not recorded
      setHistory((h) => (r.cycles.length && h.length && r.cycles[0].cycle === h[h.length - 1].cycle + 1 ? h.concat(r.cycles) : r.cycles).slice(-HISTORY))
      await refresh()
    } finally {
      setBusy('idle')
    }
  })

  const animate = () => guard(async () => {
    if (!canStep || !(await load(options))) return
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
  const reset = () => guard(async () => { if (busy === 'idle') await load(options, true) })
  const applyOptions = (o: Options) => {
    setOptions(o)
    guard(async () => { await load(o, true) })
  }

  // ---------------------------------------------------------------- programs: examples and files
  const replaceSource = (next: string, name: string, opts?: Options, edited = source !== baseline) => {
    if (edited && source.trim() && source !== next) {
      setPendingReplace({ source: next, name, options: opts })
      return
    }
    doReplace(next, name, opts)
  }
  const doReplace = (next: string, name: string, opts?: Options) => {
    setSource(next)
    setBaseline(next)
    setFileName(name)
    setBreakpoints([])
    if (opts) setOptions(opts)
    if (sidebar === 'closed' && !compact) setSidebar('code')
  }

  // Links from the website open an example with its recommended settings: /app/?example=<id>
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const ex = EXAMPLES.find((x) => x.id === params.get('example'))
    if (!ex) return
    window.history.replaceState(null, '', window.location.pathname + window.location.hash)
    // the program kept from the last visit counts as unsaved work unless it is one of the examples
    const own = !EXAMPLES.some((x) => x.source === source)
    replaceSource(ex.source, `${ex.id}.asm`, { ...DEFAULT_OPTIONS, ...ex.options }, own)
    // runs once, on the first render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const openFile = async (f: File) => {
    if (f.size > 2 << 20) {
      setError(`${f.name} is larger than 2 MB; that is not an assembly program.`)
      return
    }
    replaceSource(await f.text(), f.name)
  }
  const saveFile = () => {
    const url = URL.createObjectURL(new Blob([source], { type: 'text/plain' }))
    const a = document.createElement('a')
    a.href = url
    a.download = /\.(asm|s)$/i.test(fileName) ? fileName : `${fileName}.asm`
    a.click()
    URL.revokeObjectURL(url)
    setBaseline(source)
  }

  // ---------------------------------------------------------------- keyboard shortcuts
  const actions = useRef({ step, run, animate, pause, reset, saveFile })
  actions.current = { step, run, animate, pause, reset, saveFile }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const a = actions.current
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))
      if (e.key === 'F10') { e.preventDefault(); a.step(e.shiftKey ? 10 : 1) }
      else if (e.key === 'F5') { e.preventDefault(); if (e.shiftKey) a.reset(); else if (busy !== 'idle') a.pause(); else a.run() }
      else if (e.key === 'F6') { e.preventDefault(); if (busy === 'animating') a.pause(); else if (busy === 'idle') a.animate() }
      else if (e.key === 'F9') { e.preventDefault(); editorApi.current?.toggleBreakpointAtCursor() }
      else if (e.key === 'Escape' && busy !== 'idle') a.pause()
      else if (e.altKey && /^[1-7]$/.test(e.key)) { e.preventDefault(); goTo(PAGES[Number(e.key) - 1]) }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); setSidebar((s) => (s === 'closed' ? 'code' : 'closed')) }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); a.saveFile() }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); fileInput.current?.click() }
      else if (e.key === '?' && !typing) { e.preventDefault(); setHelpOpen(true) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, goTo])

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
  const showAddress = (addr: number) => { setJump({ addr, nonce: Date.now() }); goTo('memory') }
  const proc = loaded ? snapshot?.state.processes[0] : undefined
  const vmProc = loaded ? snapshot?.vm?.processes[0] : undefined
  const stats = loaded ? snapshot?.state.stats : undefined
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
    datapath: null,
    memory: null,
    vm: !options.virtualMemory ? <span className="rounded-[3px] border border-line px-1 text-[10px] text-fg-3">OFF</span>
      : loaded && snapshot?.state.vm?.pageFaults ? <CountBadge>{snapshot.state.vm.pageFaults.toLocaleString()}</CountBadge> : null,
    cache: !options.icache && !options.dcache ? <span className="rounded-[3px] border border-line px-1 text-[10px] text-fg-3">OFF</span>
      : loaded && stats?.cacheStallCycles ? <CountBadge>{((snapshot?.state.caches?.icache?.stats.misses ?? 0) + (snapshot?.state.caches?.dcache?.stats.misses ?? 0)).toLocaleString()}</CountBadge> : null,
    analytics: pipelined && stats?.mispredictions ? <CountBadge>{stats.mispredictions.toLocaleString()}</CountBadge> : null,
    events: loaded && events.length ? <CountBadge>{events.length.toLocaleString()}</CountBadge> : null,
  }

  const sidebarPanel = (
    <aside className="flex h-full flex-col border-r border-line bg-surface" aria-label="Program">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line px-2">
        <SideTab active={sidebar === 'code'} onClick={() => setSidebar('code')} icon={Code2}>
          <span className="max-w-40 truncate">{fileName}</span>{source !== baseline && <span className="text-fg-3" title="edited">•</span>}
        </SideTab>
        <SideTab active={sidebar === 'output'} onClick={() => setSidebar('output')} icon={Terminal}>
          Output{hasOutput && <span className="size-1.5 rounded-full bg-focus" aria-hidden />}
        </SideTab>
        <div className="ml-auto flex items-center gap-1">
          {sidebar === 'code' && (diagnostics.length
            ? <Pill tone="red">{diagnostics.length} error{diagnostics.length > 1 ? 's' : ''}</Pill>
            : !loaded && snapshot ? <Pill tone="amber">edited · restarts on next step</Pill>
            : breakpoints.length ? <Pill tone="red" title="click the gutter or press F9 to toggle">{breakpoints.length} breakpoint{breakpoints.length > 1 ? 's' : ''}</Pill> : null)}
          <IconButton icon={PanelLeftClose} label="Hide program (Ctrl+B)" onClick={() => setSidebar('closed')} />
        </div>
      </div>
      <div className={cn('min-h-0 flex-1', sidebar !== 'code' && 'hidden')}>
        <Editor value={source} onChange={setSource} diagnostics={diagnostics} stageLines={stageLines}
                breakpoints={breakpoints} onBreakpoints={setBreakpoints} apiRef={editorApi} />
      </div>
      {sidebar === 'output' && <Output proc={proc} />}
    </aside>
  )

  const workspace = (
    <div className="flex h-full min-w-0 flex-col">
      <nav className="flex h-10 shrink-0 items-end gap-1 overflow-x-auto border-b border-line bg-surface px-2 scroll-thin" aria-label="Views">
        {PAGES.map((p, i) => (
          <a key={p} href={`#/${p}`} aria-current={page === p ? 'page' : undefined} title={`Alt+${i + 1}`}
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
          {(options.icache || options.dcache) && <ConfigChip>{[options.icache && `I$ ${options.icacheSize / 1024 >= 1 ? options.icacheSize / 1024 + 'K' : options.icacheSize + 'B'}`,
            options.dcache && `D$ ${options.dcacheSize / 1024 >= 1 ? options.dcacheSize / 1024 + 'K' : options.dcacheSize + 'B'}`].filter(Boolean).join(' ')}</ConfigChip>}
        </div>
      </nav>
      <main className="min-h-0 flex-1 overflow-auto p-2 scroll-thin">
        {page === 'pipeline' && (
          <PipelineView cycle={lastCycle} history={loaded ? history : []} singleCycle={!pipelined} proc={proc}
                        regions={vmProc?.regions ?? []} radix={radix} onRadix={setRadix} onShowAddress={showAddress} />
        )}
        {page === 'datapath' && <DatapathView history={loaded ? history : []} pipelined={pipelined} />}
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
        {page === 'cache' && (
          <CachesView detail={loaded ? snapshot?.cache ?? null : null} access={lastCycle?.cache} cycle={lastCycle?.cycle ?? 0}
                      enabled={options.icache || options.dcache} onEnable={() => applyOptions({ ...options, icache: true, dcache: true })} />
        )}
        {page === 'analytics' && (
          <AnalyticsView state={loaded ? snapshot?.state ?? null : null} predictor={loaded ? snapshot?.predictor ?? null : null}
                         cycle={lastCycle} pipelined={pipelined} forwarding={options.forwarding} />
        )}
        {page === 'events' && (
          <div className="h-full overflow-hidden rounded-md border border-line bg-surface">
            {loaded ? <EventsView events={events} total={snapshot?.events.total ?? 0} onJump={showAddress} /> : <NotStarted />}
          </div>
        )}
      </main>
    </div>
  )

  return (
    <TooltipProvider>
      <div className="flex h-dvh min-h-[480px] flex-col">
        {/* ---------------------------------------------------------- control bar */}
        <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-surface px-3 py-1.5 md:h-11 md:flex-nowrap md:py-0">
          <a href="../" className="flex items-center gap-2 pr-1" title="RISC-V Simulator home">
            <span className="num flex size-6 items-center justify-center rounded border border-line-strong text-[10px] font-semibold text-fg">RV</span>
            <h1 className="hidden text-[13px] font-medium whitespace-nowrap 2xl:block">RISC-V Simulator</h1>
          </a>
          <select className="control w-36 min-w-0 md:w-40" value="" aria-label="Open an example program"
                  onChange={(e) => {
                    const ex = EXAMPLES.find((x) => x.id === e.target.value)
                    if (ex) replaceSource(ex.source, `${ex.id}.asm`)
                  }}>
            <option value="" disabled>Open example…</option>
            {EXAMPLES.map((ex) => <option key={ex.id} value={ex.id}>{ex.title}</option>)}
          </select>
          <div className="flex items-center">
            <IconButton icon={FolderOpen} label="Open a .asm file (Ctrl+O)" onClick={() => fileInput.current?.click()} />
            <IconButton icon={Download} label="Save the program (Ctrl+S)" onClick={saveFile} />
            <input ref={fileInput} type="file" accept=".asm,.s,.S,.txt" className="hidden" aria-hidden tabIndex={-1}
                   onChange={(e) => {
                     const f = e.target.files?.[0]
                     if (f) openFile(f)
                     e.target.value = ''
                   }} />
          </div>
          <div className="hidden h-5 w-px bg-line md:block" aria-hidden />
          <div className="order-last -mx-3 flex w-[calc(100%+1.5rem)] items-center gap-1 overflow-x-auto border-t border-line-subtle px-3 pt-1.5 md:order-none md:mx-0 md:w-auto md:overflow-visible md:border-0 md:p-0">
            <Tip content={<>Assemble and restart <Kbd>Shift+F5</Kbd></>}><Button icon={RotateCcw} onClick={reset} disabled={busy !== 'idle'}>Reset</Button></Tip>
            <Tip content={<>One clock cycle <Kbd>F10</Kbd></>}><Button icon={StepForward} onClick={() => step(1)} disabled={!canStep}>Step</Button></Tip>
            <Tip content={<>Ten clock cycles <Kbd>Shift+F10</Kbd></>}><Button icon={ChevronsRight} onClick={() => step(10)} disabled={!canStep}>10</Button></Tip>
            {busy === 'idle' ? (
              <>
                <Tip content={<>Step automatically <Kbd>F6</Kbd></>}><Button icon={Play} onClick={animate} disabled={!canStep}>Animate</Button></Tip>
                <Tip content={<>Run to the end or the next breakpoint <Kbd>F5</Kbd></>}><Button variant="primary" icon={FastForward} onClick={run} disabled={!canStep}>Run</Button></Tip>
              </>
            ) : (
              <Tip content={<>Pause <Kbd>Esc</Kbd></>}><Button variant="primary" icon={Pause} onClick={pause}>Pause</Button></Tip>
            )}
            <label className="ml-2 hidden items-center gap-2 text-2xs text-fg-3 lg:flex" title="Animation speed">
              <input type="range" min={1} max={60} value={speed} onChange={(e) => setSpeed(Number(e.target.value))}
                     className="w-20 accent-[var(--accent-focus)]" aria-label="Animation speed" />
              <span className="num w-8">{speed}/s</span>
            </label>
          </div>
          <div className="ml-auto flex items-center gap-1 md:gap-3">
            {statusPill}
            <div className="num hidden gap-3 text-xs text-fg-3 sm:flex">
              <span>cycle <span className="text-fg">{(stats?.cycles ?? 0).toLocaleString()}</span></span>
              <span>CPI <span className="text-fg">{stats?.instructions ? stats.cpi.toFixed(2) : '–'}</span></span>
            </div>
            <div className="hidden h-5 w-px bg-line md:block" aria-hidden />
            <a href="../docs/" aria-label="Documentation" title="Documentation"
               className="inline-flex size-7 shrink-0 items-center justify-center rounded text-fg-2 transition-colors hover:bg-hover hover:text-fg">
              <BookOpen className="size-4" strokeWidth={1.75} aria-hidden />
            </a>
            <IconButton icon={Keyboard} label="Keyboard shortcuts (?)" onClick={() => setHelpOpen(true)} className="hidden md:inline-flex" />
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
          {sidebar === 'closed' ? (
            <>
              <nav className="flex w-10 shrink-0 flex-col items-center gap-1 border-r border-line bg-surface py-2" aria-label="Program">
                <IconButton icon={PanelLeftOpen} label="Show program (Ctrl+B)" onClick={() => setSidebar('code')} />
                <IconButton icon={Code2} label="Code" onClick={() => setSidebar('code')} />
                <div className="relative">
                  <IconButton icon={Terminal} label="Output" onClick={() => setSidebar('output')} />
                  {hasOutput && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-focus" aria-hidden />}
                </div>
              </nav>
              <div className="min-w-0 flex-1">{workspace}</div>
            </>
          ) : compact ? (
            <div className="min-w-0 flex-1">{sidebarPanel}</div>
          ) : (
            <Split id="shell" initial={0.32} minFirst={280} minSecond={420}>
              {sidebarPanel}
              {workspace}
            </Split>
          )}
        </div>
      </div>

      <SettingsDrawer open={settingsOpen} onOpenChange={setSettingsOpen} applied={options} onApply={applyOptions} />

      <Modal open={helpOpen} onOpenChange={setHelpOpen} title="Keyboard shortcuts">
        <table className="w-full text-xs">
          <tbody>
            {SHORTCUTS.map(([keys, what]) => (
              <tr key={what} className="border-b border-line-subtle last:border-0">
                <td className="py-1.5 pr-4 whitespace-nowrap">
                  {keys.map((k, i) => <span key={k}>{i > 0 && <span className="px-1 text-fg-3">+</span>}<Kbd>{k}</Kbd></span>)}
                </td>
                <td className="py-1.5 text-fg-2">{what}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 text-2xs text-fg-3">
          Breakpoints: click left of a line number in the editor. In the pipeline the run pauses when that instruction is fetched;
          in the single-cycle CPU just before it executes. Drag the gaps between panels to resize them; double-click a gap to reset.
        </p>
      </Modal>

      <Modal open={!!pendingReplace} onOpenChange={(v) => !v && setPendingReplace(null)} title="Replace your program?"
             footer={<>
               <Button onClick={() => { saveFile(); }}>Save a copy first</Button>
               <Button onClick={() => setPendingReplace(null)}>Cancel</Button>
               <Button variant="primary" onClick={() => { doReplace(pendingReplace!.source, pendingReplace!.name, pendingReplace!.options); setPendingReplace(null) }}>Replace</Button>
             </>}>
        <p className="text-xs leading-5 text-fg-2">
          The editor has changes that are not saved to a file. Opening <span className="num text-fg">{pendingReplace?.name}</span> replaces them.
        </p>
      </Modal>
    </TooltipProvider>
  )
}

function SideTab({ active, onClick, icon: Icon, children }: { active: boolean; onClick: () => void; icon: typeof Code2; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
            className={cn('flex h-7 min-w-0 items-center gap-1.5 rounded px-2 text-xs transition-colors', active ? 'bg-hover text-fg' : 'text-fg-2 hover:text-fg')}>
      <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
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
  return <p className="p-4 text-xs text-fg-3">Press Step (F10) or Run (F5) to start the program.</p>
}
