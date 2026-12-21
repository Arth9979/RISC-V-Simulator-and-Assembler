import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  BookOpen, Check, Code2, Copy, Download, FastForward, FilePlus2, FolderOpen, Keyboard, Moon, PanelLeftClose, PanelLeftOpen,
  PanelRight, Pause, Play, Plus, RotateCcw, Settings, Share2, StepForward, Sun, Terminal, X,
} from 'lucide-react'
import { Editor, type EditorApi } from './editor/Editor'
import { EXAMPLES, PROCESS_EXAMPLE, PROCESS_EXAMPLES, processExample } from './examples'
import type { Radix } from './format'
import { changedOptions, decodeShare, encodeShare, FRAGMENT, MAX_PROGRAMS, uniqueName } from './share'
import { SimulatorClient } from './sim/client'
import { schedulerInfo } from './sim/schedulers'
import {
  DEFAULT_OPTIONS, STAGES,
  type Cycle, type Diagnostic, type Listing, type Options, type ProcessState, type Scheduler, type SimEvent, type Snapshot, type StageName, type Status,
} from './sim/types'
import { PipelineView } from './views/PipelineView'
import { DatapathView } from './views/DatapathView'
import { CachesView } from './views/CacheView'
import { MemoryView } from './views/MemoryView'
import { VmView } from './views/VmView'
import { ProcessesView } from './views/ProcessesView'
import { AnalyticsView } from './views/AnalyticsView'
import { EventsView } from './views/EventsView'
import { SettingsDrawer } from './views/SettingsDrawer'
import { RegistersPanel } from './views/RegistersPanel'
import { Button, cn, IconButton, Kbd, Modal, Pill, StatusPill, Tip, TooltipProvider } from './ui/primitives'
import { pidTone, TONE } from './ui/semantics'
import { Split } from './ui/Split'
import { COMPACT, useMedia } from './ui/useMedia'

const STORAGE_FILES = 'rvsim.files'
const STORAGE_OPTIONS = 'rvsim.options'
const STORAGE_THEME = 'rvsim.theme'
const STORAGE_SIDEBAR = 'rvsim.sidebar'
const SESSION_REGISTERS = 'rvsim.registers'   // sessionStorage: the registers panel is open ('1') or closed ('0')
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

// ---------------------------------------------------------------- programs: one editor tab per process
interface ProgramFile {
  id: string              // stable across renames and reordering (the editor keeps per-file state by it)
  name: string
  source: string
  saved: string           // the text last opened or saved: edits since then would be lost by replacing it
  breakpoints: number[]   // editor line numbers
  nice: number            // -20 .. 19: its priority under the priority, CFS and EEVDF schedulers
}
interface Workspace { files: ProgramFile[]; active: number }

let nextFileId = 0
const makeFile = (name: string, source: string, breakpoints: number[] = [], nice = 0): ProgramFile =>
  ({ id: `f${++nextFileId}`, name, source, saved: source, breakpoints, nice: clampNice(nice) })
export const clampNice = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.min(19, Math.max(-20, Math.round(n))) : 0)
const edited = (f: ProgramFile) => f.source !== f.saved && f.source.trim() !== ''

const NEW_PROGRAM = `# A process of its own: same virtual addresses as the others, separate pages.
.text
        li   t0, 0
        li   t1, 100
loop:   addi t0, t0, 1
        blt  t0, t1, loop
        mv   a0, t0
        li   a7, 93          # exit(a0)
        ecall
`

function initialWorkspace(): Workspace {
  const stored = readJson<{ files?: Partial<ProgramFile>[]; active?: number } | null>(STORAGE_FILES, null)
  const files = (Array.isArray(stored?.files) ? stored.files : [])
    .filter((f) => typeof f?.name === 'string' && typeof f.source === 'string')
    .slice(0, MAX_PROGRAMS)
    .map((f) => ({ ...makeFile(f.name!, f.source!, Array.isArray(f.breakpoints) ? f.breakpoints : [], f.nice), saved: typeof f.saved === 'string' ? f.saved : f.source! }))
  if (files.length) return { files, active: Math.min(Math.max(stored?.active ?? 0, 0), files.length - 1) }
  // earlier versions kept a single program under these keys
  const source = readStorage('rvsim.source') ?? EXAMPLES[0]?.source ?? '.text\n'
  return { files: [makeFile(readStorage('rvsim.filename') ?? 'program.asm', source, readJson<number[]>('rvsim.breakpoints', []))], active: 0 }
}

// ---------------------------------------------------------------- pages (hash routes)
const PAGES = ['pipeline', 'datapath', 'vm', 'cache', 'memory', 'processes', 'analytics', 'events'] as const
type Page = (typeof PAGES)[number]
// Tabs in groups, with a thin divider between: execution · an access's path (translate, cache, memory) · processes · measurements
const PAGE_GROUPS: Page[][] = [['pipeline', 'datapath'], ['vm', 'cache', 'memory'], ['processes'], ['analytics', 'events']]
const PAGE_TITLE: Record<Page, string> = {
  pipeline: 'Pipeline', datapath: 'Datapath', memory: 'Memory', vm: 'Virtual memory', cache: 'Cache', processes: 'Processes', analytics: 'Analytics', events: 'Events',
}
const isPage = (p: unknown): p is Page => PAGES.includes(p as Page)

function pageFromHash(): Page {
  const p = window.location.hash.replace(/^#\/?/, '')
  return isPage(p) ? p : 'pipeline'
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
  [['Alt', '1 – 8'], 'The views, in tab order (views of subsystems that are off are skipped)'],
  [['Ctrl', 'B'], 'Show or hide the program sidebar'],
  [['Alt', 'R'], 'Show or hide the registers panel'],
  [['Ctrl', 'S'], 'Save the program in this tab as a .asm file'],
  [['Ctrl', 'O'], 'Open a .asm file into this tab'],
  [['?'], 'This list'],
]

type Busy = 'idle' | 'running' | 'animating'
type SidebarState = 'code' | 'output' | 'closed'
interface Confirm { title: string; body: ReactNode; action: string; run: () => void; save: ProgramFile[] }

export default function App() {
  const client = useMemo(() => new SimulatorClient(), [])
  const [page, goTo] = usePage()
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (readStorage(STORAGE_THEME) === 'light' ? 'light' : 'dark'))
  const [sidebar, setSidebar] = useState<SidebarState>(() => {
    const s = readStorage(STORAGE_SIDEBAR)
    return s === 'output' || s === 'closed' ? s : 'code'
  })
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsSection, setSettingsSection] = useState<'cpu' | undefined>()
  const [registersOpen, setRegistersOpen] = useState(() => {
    try { return sessionStorage.getItem(SESSION_REGISTERS) !== '0' } catch { return true }
  })
  const [eventsSeen, setEventsSeen] = useState(0)   // events in the log when the Events view was last open
  const [helpOpen, setHelpOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [ws, setWs] = useState<Workspace>(initialWorkspace)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const compact = useMedia(COMPACT)
  const [options, setOptions] = useState<Options>(() => ({ ...DEFAULT_OPTIONS, ...readJson<Partial<Options>>(STORAGE_OPTIONS, {}) }))
  const [checks, setChecks] = useState<Record<string, { errors: Diagnostic[]; listing: Listing | null }>>({})
  const [listings, setListings] = useState<Listing[]>([])   // per pid - 1, from the last load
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
  const [viewPid, setViewPid] = useState<number | null>(null)  // null: follow the running process

  const loadedKey = useRef<string | null>(null)
  const stopAnimation = useRef(false)
  const eventsRef = useRef<SimEvent[]>([])
  const snapshotRef = useRef<Snapshot | null>(null)
  const editorApi = useRef<EditorApi | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const fileMode = useRef<'replace' | 'add'>('replace')
  const checkCache = useRef(new Map<string, { errors: Diagnostic[]; listing: Listing | null }>())

  const { files } = ws
  const file = files[ws.active] ?? files[0]
  const multi = files.length > 1
  const key = JSON.stringify([files.map((f) => [f.name, f.source, f.nice]), options])
  const loaded = loadedKey.current === key
  const status: Status | null = loaded && snapshot ? snapshot.state.status : null
  const lastCycle = loaded && history.length ? history[history.length - 1] : null
  const pipelined = options.model === 'pipelined'
  const diagnostics = checks[file.id]?.errors ?? []

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    writeStorage(STORAGE_THEME, theme)
  }, [theme])
  useEffect(() => writeStorage(STORAGE_SIDEBAR, sidebar), [sidebar])
  useEffect(() => {
    try { sessionStorage.setItem(SESSION_REGISTERS, registersOpen ? '1' : '0') } catch { /* storage unavailable */ }
  }, [registersOpen])
  useEffect(() => writeStorage(STORAGE_FILES, JSON.stringify({ files: files.map((f) => ({ name: f.name, source: f.source, saved: f.saved, breakpoints: f.breakpoints, nice: f.nice })), active: ws.active })), [files, ws.active])
  useEffect(() => writeStorage(STORAGE_OPTIONS, JSON.stringify(options)), [options])
  useEffect(() => {
    client.onProgress = setProgress
  }, [client])

  const updateFile = useCallback((id: string, patch: Partial<ProgramFile>) =>
    setWs((w) => ({ ...w, files: w.files.map((f) => (f.id === id ? { ...f, ...patch } : f)) })), [])

  // Check every program as it is typed; the listings map editor lines to addresses (for breakpoints).
  const sourcesKey = JSON.stringify(files.map((f) => [f.id, f.source]))
  useEffect(() => {
    let live = true
    const t = setTimeout(async () => {
      try {
        const cache = checkCache.current
        if (cache.size > 64) cache.clear()
        const results: [string, { errors: Diagnostic[]; listing: Listing | null }][] = []
        for (const f of files) {
          let r = cache.get(f.source)
          if (!r) {
            const a = await client.assemble(f.source)
            r = { errors: a.errors, listing: a.ok && a.listing ? a.listing : null }
            cache.set(f.source, r)
          }
          results.push([f.id, r])
        }
        // while a program has errors, keep its last good listing so breakpoints still map to addresses
        if (live) setChecks((prev) => Object.fromEntries(results.map(([id, r]) => [id, { errors: r.errors, listing: r.listing ?? prev[id]?.listing ?? null }])))
      } catch (e) {
        if (live) setError(String(e))
      }
    }, 250)
    return () => {
      live = false
      clearTimeout(t)
    }
    // files is read through sourcesKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, sourcesKey])

  // Breakpoints live on editor lines; the simulator wants (pid, address of the line's first instruction).
  const bpKey = JSON.stringify(files.map((f) => f.breakpoints))
  useEffect(() => {
    const bps: { pid: number; pc: number }[] = []
    files.forEach((f, i) => {
      const l = checks[f.id]?.listing
      if (!l) return
      for (const line of f.breakpoints) {
        const entry = l.text.find((t) => t.line === line)
        if (entry) bps.push({ pid: i + 1, pc: entry.pc })
      }
    })
    client.setBreakpoints(bps).catch((e) => setError(String(e)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, bpKey, checks])

  const refresh = useCallback(async () => {
    const s = await client.snapshot(eventsRef.current.length, true)
    let log = eventsRef.current.concat(s.events.events)
    // a long run can log more events than one snapshot carries
    for (let k = 0; k < 50 && log.length < s.events.total; k++) {
      const more = await client.events(log.length)
      if (!more.events.length) break
      log = log.concat(more.events)
    }
    eventsRef.current = log
    setEvents(log)
    setPrevSnapshot(snapshotRef.current)
    snapshotRef.current = s
    setSnapshot(s)
    setVersion((v) => v + 1)
  }, [client])

  const load = useCallback(async (opts: Options, force = false) => {
    const k = JSON.stringify([files.map((f) => [f.name, f.source, f.nice]), opts])
    if (!force && loadedKey.current === k) return true
    setError(null)
    const r = await client.load(files.map((f) => f.source), files.map((f) => f.name), files.map((f) => f.nice), opts)
    if (!r.ok) {
      loadedKey.current = null
      const general = r.errors.filter((e) => e.line === 0).map((e) => e.message)
      setError(general.length ? general.join('; ') : 'The program has errors. Fix the marked lines and try again.')
      setSnapshot(null)
      if (!general.length) {
        const bad = files.findIndex((f) => r.errors.some((e) => e.file === f.name && e.line > 0))
        if (bad >= 0) setWs((w) => ({ ...w, active: bad }))
        setSidebar('code')
      }
      return false
    }
    loadedKey.current = k
    setListings(await Promise.all(files.map((_, i) => client.listing(i + 1))))
    setViewPid(null)
    setHistory([])
    eventsRef.current = []
    snapshotRef.current = null
    setEvents([])
    setEventsSeen(0)
    await refresh()
    return true
  }, [client, files, refresh])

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

  // Changing the scheduler or a nice value after a finished run runs the programs again, so policies can be
  // compared with one click. The run starts once the change has rendered (run() reads the new state).
  const rerun = useRef(false)
  const rerunIfFinished = () => { rerun.current = status === 'finished' && busy === 'idle' }
  useEffect(() => {
    if (!rerun.current) return
    rerun.current = false
    run()
    // only when the programs or options change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  const applyOptions = (o: Options) => {
    setOptions(o)
    guard(async () => { await load(o, true) })
  }

  // ---------------------------------------------------------------- programs: examples, files, tabs, links
  const ask = (c: Omit<Confirm, 'save'>, at: ProgramFile[]) => {
    const unsaved = at.filter(edited)
    if (unsaved.length) setConfirm({ ...c, save: unsaved })
    else c.run()
  }

  /** Replace every tab (an example with several processes, a share link, ?example=). */
  const replaceAll = (programs: { name: string; source: string; breakpoints?: number[]; nice?: number }[], opts?: Options, active = 0, open?: Page) => {
    const run = () => {
      const taken = new Set<string>()
      setWs({ files: programs.map((p) => makeFile(uniqueName(p.name, taken), p.source, p.breakpoints, p.nice)), active })
      if (opts) setOptions(opts)
      if (open) goTo(open)
      if (sidebar === 'closed' && !compact) setSidebar('code')
    }
    const same = programs.length === files.length && programs.every((p, i) => p.source === files[i].source)
    if (same) run()
    else ask({ title: programs.length > 1 || multi ? 'Replace your programs?' : 'Replace your program?', action: 'Replace', run,
      body: <>Opening {programs.length > 1 ? `${programs.length} programs` : <span className="num text-fg">{programs[0].name}</span>} replaces every tab.</> }, files)
  }

  /** Replace the program in the current tab (an example from the menu, a file). */
  const replaceActive = (name: string, source: string) => {
    const target = file
    const run = () => {
      const taken = new Set(files.filter((f) => f.id !== target.id).map((f) => f.name))
      updateFile(target.id, { name: uniqueName(name, taken), source, saved: source, breakpoints: [] })
      if (sidebar === 'closed' && !compact) setSidebar('code')
    }
    if (source === target.source) run()
    else ask({ title: 'Replace this program?', action: 'Replace', run,
      body: <>Opening <span className="num text-fg">{name}</span> replaces <span className="num text-fg">{target.name}</span> in this tab.</> }, [target])
  }

  const addProgram = (name: string, source: string) => {
    if (files.length >= MAX_PROGRAMS) return
    setWs((w) => {
      const f = makeFile(uniqueName(name, new Set(w.files.map((x) => x.name))), source)
      return { files: [...w.files, f], active: w.files.length }
    })
    setAddOpen(false)
    setSidebar('code')
  }

  const closeProgram = (i: number) => {
    const target = files[i]
    ask({ title: `Close ${target.name}?`, action: 'Close', body: <>It has changes that are not saved to a file.</>,
      run: () => setWs((w) => {
        const rest = w.files.filter((f) => f.id !== target.id)
        const active = w.active > i ? w.active - 1 : Math.min(w.active, rest.length - 1)
        return { files: rest, active }
      }) }, [target])
  }

  const openExample = (id: string) => {
    const px = processExample(id)
    if (px) replaceAll(px.files, { ...options, ...px.options }, 0, 'processes')
    else {
      const ex = EXAMPLES.find((x) => x.id === id)
      if (ex) replaceActive(`${ex.id}.asm`, ex.source)
    }
  }
  const openProcessExample = (id = PROCESS_EXAMPLE.id) => {
    const px = processExample(id) ?? PROCESS_EXAMPLE
    replaceAll(px.files, { ...options, ...px.options }, 0, 'processes')
  }

  // Links into the app: /app/?example=<id> (from the website) and #s=... (share links). Share links can
  // also arrive while the app is open, when one is pasted into the address bar.
  const openLink = useRef<() => void>(() => {})
  openLink.current = () => {
    const params = new URLSearchParams(window.location.search)
    const id = params.get('example')
    if (id) {
      window.history.replaceState(null, '', window.location.pathname + window.location.hash)
      const px = processExample(id)
      if (px) replaceAll(px.files, { ...DEFAULT_OPTIONS, ...px.options }, 0, 'processes')
      const ex = EXAMPLES.find((x) => x.id === id)
      if (ex) replaceAll([{ name: `${ex.id}.asm`, source: ex.source }], { ...DEFAULT_OPTIONS, ...ex.options })
    }
    const hash = window.location.hash
    if (hash.startsWith(FRAGMENT)) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search + '#/pipeline')
      decodeShare(hash, DEFAULT_OPTIONS as unknown as Record<string, unknown>)
        .then((p) => replaceAll(p.programs, { ...DEFAULT_OPTIONS, ...(p.options as Partial<Options>) }, p.active ?? 0, isPage(p.page) ? p.page : 'pipeline'))
        .catch(() => setError('This share link is damaged or incomplete (it may have been cut off when it was copied), so it could not be opened.'))
    }
  }
  useEffect(() => {
    openLink.current()
    const on = () => openLink.current()
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])

  const openFile = async (f: File) => {
    if (f.size > 2 << 20) {
      setError(`${f.name} is larger than 2 MB; that is not an assembly program.`)
      return
    }
    const text = await f.text()
    if (fileMode.current === 'add') addProgram(f.name, text)
    else replaceActive(f.name, text)
  }
  const download = (f: ProgramFile) => {
    const url = URL.createObjectURL(new Blob([f.source], { type: 'text/plain' }))
    const a = document.createElement('a')
    a.href = url
    a.download = /\.(asm|s)$/i.test(f.name) ? f.name : `${f.name}.asm`
    a.click()
    URL.revokeObjectURL(url)
    updateFile(f.id, { saved: f.source })
  }
  const saveFile = () => download(file)
  const pickFile = (mode: 'replace' | 'add') => {
    fileMode.current = mode
    fileInput.current?.click()
  }

  // ---------------------------------------------------------------- views: a subsystem that is off has no tab
  const pageShown = (p: Page) => (p === 'vm' ? options.virtualMemory : p === 'cache' ? options.icache || options.dcache : true)
  const visiblePages = PAGES.filter(pageShown)
  const shownNow = pageShown(page)
  useEffect(() => {
    if (!shownNow) goTo('pipeline')
    // goTo only sets the hash
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownNow])
  useEffect(() => {
    if (page === 'events') setEventsSeen(events.length)
  }, [page, events.length])
  const openSettings = (section?: 'cpu') => { setSettingsSection(section); setSettingsOpen(true) }

  // ---------------------------------------------------------------- keyboard shortcuts
  const actions = useRef({ step, run, animate, pause, reset, saveFile, visiblePages })
  actions.current = { step, run, animate, pause, reset, saveFile, visiblePages }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const a = actions.current
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))
      if (e.key === 'F10') { e.preventDefault(); a.step(e.shiftKey ? 10 : 1) }
      else if (e.key === 'F5') { e.preventDefault(); if (e.shiftKey) a.reset(); else if (busy !== 'idle') a.pause(); else a.run() }
      else if (e.key === 'F6') { e.preventDefault(); if (busy === 'animating') a.pause(); else if (busy === 'idle') a.animate() }
      else if (e.key === 'F9') { e.preventDefault(); editorApi.current?.toggleBreakpointAtCursor() }
      else if (e.key === 'Escape' && busy !== 'idle') a.pause()
      else if (e.altKey && /^Digit[1-8]$/.test(e.code)) {
        e.preventDefault()
        const p = a.visiblePages[Number(e.code.slice(5)) - 1]
        if (p) goTo(p)
      }
      else if (e.altKey && e.code === 'KeyR') { e.preventDefault(); setRegistersOpen((o) => !o) }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); setSidebar((s) => (s === 'closed' ? 'code' : 'closed')) }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); a.saveFile() }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); fileMode.current = 'replace'; fileInput.current?.click() }
      else if (e.key === '?' && !typing) { e.preventDefault(); setHelpOpen(true) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, goTo])

  // ---------------------------------------------------------------- processes
  const procs: ProcessState[] = loaded ? snapshot?.state.processes ?? [] : []
  const runningPid = procs.find((p) => p.state === 'running')?.pid ?? lastCycle?.pid ?? 1
  const shownPid = viewPid !== null && procs.some((p) => p.pid === viewPid) ? viewPid : runningPid
  const proc = procs.find((p) => p.pid === shownPid)
  const vmProc = loaded ? snapshot?.vm?.processes.find((p) => p.pid === shownPid) : undefined
  const stats = loaded ? snapshot?.state.stats : undefined
  const hasOutput = procs.some((p) => p.console)

  // Editor highlights: the stages holding instructions of the program in this tab.
  const stageLines = useMemo(() => {
    const m = new Map<number, StageName[]>()
    const l = listings[ws.active]
    if (!lastCycle || !l || lastCycle.pid !== ws.active + 1) return m
    for (const st of STAGES) {
      const s = lastCycle.stages[st]
      if (!s.valid || s.pc === undefined) continue
      const line = l.text[s.pc / 4]?.line
      if (line) m.set(line, [...(m.get(line) ?? []), st])
    }
    return m
  }, [lastCycle, listings, ws.active])

  const fetchMemory = useCallback((addr: number, words: number) => client.memory(shownPid, addr, words), [client, shownPid])
  const showAddress = (addr: number) => { setJump({ addr, nonce: Date.now() }); goTo('memory') }
  const picker = procs.length > 1
    ? <ProcessPicker procs={procs} value={viewPid} running={runningPid} onChange={setViewPid} />
    : undefined

  // dot: grey ready · green running · amber paused (also at a breakpoint) · muted finished · red errors
  const statusPill = busy === 'running' ? <StatusPill state="running">Running · {progress.toLocaleString()}</StatusPill>
    : busy === 'animating' ? <StatusPill state="running">Animating</StatusPill>
    : !loaded ? (diagnostics.length ? <StatusPill state="error">{diagnostics.length} error{diagnostics.length > 1 ? 's' : ''}</StatusPill> : <StatusPill state="ready">Ready</StatusPill>)
    : status === 'finished' ? <StatusPill state="done">Finished</StatusPill>
    : status === 'breakpoint' ? <StatusPill state="paused">Breakpoint{multi ? ` · P${lastCycle?.pid ?? runningPid}` : ''}</StatusPill>
    : status === 'cycle-limit' ? <StatusPill state="error">Cycle limit</StatusPill>
    : <StatusPill state="paused">Paused</StatusPill>

  // Tab markers with one meaning each. A dot: this view has something new this cycle (absolutely placed,
  // so tabs never move). Events: how many were logged since the Events view was last open.
  const dots: Partial<Record<Page, string>> = {}
  if (lastCycle) {
    if (lastCycle.events.some((e) => e.kind === 'page-fault' || e.kind === 'eviction')) dots.vm = 'Page fault or eviction this cycle'
    if ([lastCycle.cache?.i, lastCycle.cache?.d].some((a) => a && !a.hit)) dots.cache = 'Cache miss this cycle'
    if (lastCycle.mem?.write) dots.memory = 'Memory written this cycle'
    if (lastCycle.events.some((e) => e.kind === 'context-switch' || e.kind === 'exit' || e.kind === 'kill' || e.kind === 'sleep' || e.kind === 'wake'))
      dots.processes = 'Scheduler event this cycle'
  }
  const unseen = loaded && page !== 'events' ? Math.max(0, events.length - eventsSeen) : 0

  const tabs = (
    <div className="flex h-8 shrink-0 items-stretch overflow-x-auto border-b border-line bg-canvas" role="tablist" aria-label="Programs, one process each">
      {files.map((f, i) => {
        const active = i === ws.active
        const bad = !!checks[f.id]?.errors.length
        return (
          <div key={f.id} className={cn('flex shrink-0 items-center border-r border-line-subtle', active ? 'bg-surface text-fg' : 'text-fg-2 hover:text-fg')}>
            <Tip content={<>{multi ? `Process ${i + 1}: ${f.name}` : f.name}{bad ? ' · has errors' : edited(f) ? ' · edited since it was opened or saved' : ''}</>}>
              <button type="button" role="tab" aria-selected={active} onClick={() => setWs((w) => ({ ...w, active: i }))}
                      className={cn('flex h-full items-center gap-1.5 border-t-2 pr-1 pl-2.5 text-xs', active ? 'border-focus' : 'border-transparent', !multi && 'pr-3')}>
                {multi && <span className={cn('num text-[10px] font-semibold', TONE[pidTone(i + 1)].text)}>P{i + 1}</span>}
                <span className="num max-w-36 truncate">{f.name}</span>
                {bad ? <span className="size-1.5 rounded-full bg-tred"><span className="sr-only">has errors</span></span>
                  : edited(f) ? <span className="text-fg-2"><span aria-hidden>•</span><span className="sr-only">edited</span></span> : null}
              </button>
            </Tip>
            {multi && (
              <IconButton icon={X} label={`Close ${f.name}`} tip="Close" size="sm" onClick={() => closeProgram(i)} className="mr-1" />
            )}
          </div>
        )
      })}
      <Tip content={files.length >= MAX_PROGRAMS ? `At most ${MAX_PROGRAMS} processes` : 'Add a program that runs as another process'}>
        {/* aria-disabled rather than disabled, so the tooltip still explains why at the limit */}
        <button type="button" onClick={() => files.length < MAX_PROGRAMS && setAddOpen(true)} aria-disabled={files.length >= MAX_PROGRAMS}
                aria-label={multi ? 'Add a process' : undefined}
                className="flex shrink-0 items-center gap-1 px-2.5 text-xs text-fg-2 hover:text-fg aria-disabled:opacity-40 aria-disabled:hover:text-fg-2">
          <Plus className="size-3.5" aria-hidden />{!multi && <span>Process</span>}
        </button>
      </Tip>
    </div>
  )

  const sidebarPanel = (
    <aside className="flex h-full flex-col border-r border-line bg-surface" aria-label="Program">
      <div className="flex h-10 shrink-0 items-stretch gap-1 border-b border-line px-2">
        <SideTab active={sidebar === 'code'} onClick={() => setSidebar('code')} icon={Code2}>Code</SideTab>
        <SideTab active={sidebar === 'output'} onClick={() => setSidebar('output')} icon={Terminal}>
          Output{hasOutput && <span className="size-1.5 rounded-full bg-focus" aria-hidden />}
        </SideTab>
        <div className="ml-auto flex items-center gap-1 self-center">
          {sidebar === 'code' && (diagnostics.length
            ? <Pill tone="red">{diagnostics.length} error{diagnostics.length > 1 ? 's' : ''}</Pill>
            : !loaded && snapshot ? <Pill tone="amber">edited · restarts on next step</Pill>
            : file.breakpoints.length ? <Tip content={<>Click the gutter or press <Kbd>F9</Kbd> to toggle</>}><span className="inline-flex"><Pill tone="red">{file.breakpoints.length} breakpoint{file.breakpoints.length > 1 ? 's' : ''}</Pill></span></Tip> : null)}
          <IconButton icon={PanelLeftClose} label="Hide program" tip={<>Hide program <Kbd>Ctrl+B</Kbd></>} onClick={() => setSidebar('closed')} />
        </div>
      </div>
      {sidebar === 'code' && tabs}
      <div className={cn('min-h-0 flex-1', sidebar !== 'code' && 'hidden')}>
        <Editor docId={file.id} value={file.source} onChange={(v) => updateFile(file.id, { source: v })} diagnostics={diagnostics} stageLines={stageLines} cycle={lastCycle?.cycle}
                breakpoints={file.breakpoints} onBreakpoints={(b) => updateFile(file.id, { breakpoints: b })} apiRef={editorApi} />
      </div>
      {sidebar === 'output' && <Output procs={procs} />}
    </aside>
  )

  const workspace = (
    <div className="flex h-full min-w-0 flex-col">
      {/* The active underline is drawn inside the tab (inset shadow), so nothing pokes past the bar: an x-scrolling
          box with even 1px of vertical overflow shows a vertical scrollbar too. */}
      <nav className="flex h-10 shrink-0 items-stretch overflow-x-auto overflow-y-hidden border-b border-line bg-surface px-2" aria-label="Views">
        {PAGE_GROUPS.map((g) => g.filter(pageShown)).filter((g) => g.length).map((g, gi) => (
          <Fragment key={g[0]}>
            {gi > 0 && <span className="mx-2 h-4 w-px shrink-0 self-center bg-line" aria-hidden />}
            {g.map((p) => {
              const note = p === 'events' ? (unseen ? `${unseen.toLocaleString()} new since you last looked` : null) : dots[p]
              return (
                <Tip key={p} content={<>{PAGE_TITLE[p]} <Kbd>Alt+{visiblePages.indexOf(p) + 1}</Kbd>{note && <span className="text-fg-2"> · {note}</span>}</>}>
                  <a href={`#/${p}`} aria-current={page === p ? 'page' : undefined}
                     className={cn('relative flex shrink-0 items-center px-3 text-[13px] transition-colors',
                       p === 'events' && 'pr-8',   // room for the count, whether or not it shows
                       page === p ? 'text-fg shadow-[inset_0_-2px_0_var(--accent-focus)]' : 'text-fg-2 hover:text-fg')}>
                    {PAGE_TITLE[p]}
                    {p !== 'events' && dots[p] && <span className="absolute top-2.5 right-1 size-1.5 rounded-full bg-focus" aria-hidden />}
                    {p === 'events' && unseen > 0 && (
                      <span className="num absolute top-1/2 right-1.5 flex h-4 min-w-4 -translate-y-1/2 items-center justify-center rounded bg-hover px-1 text-[10px] font-medium text-fg-2">
                        {unseen > 99 ? '99+' : unseen}
                      </span>
                    )}
                    {note && <span className="sr-only"> ({note})</span>}
                  </a>
                </Tip>
              )
            })}
          </Fragment>
        ))}
        {/* chips that do not fit wrap onto a second line, which is clipped: they drop out from the right instead of squeezing */}
        <div className="ml-auto hidden h-[20px] min-w-0 flex-1 flex-wrap justify-end gap-1 self-center overflow-hidden pl-2 xl:flex">
          {pipelined && <ConfigChip>{options.forwarding ? 'forwarding' : 'no forwarding'}</ConfigChip>}
          {pipelined && <ConfigChip>{options.predictor === 'static' ? 'static BP' : `${options.predictor} BP`}{options.rasEntries > 0 && ' + RAS'}</ConfigChip>}
          {multi && <ConfigChip>{schedulerInfo(options.scheduler).short}{options.scheduler === 'fcfs' ? '' : ` ${options.quantum}`}</ConfigChip>}
          <ConfigChip>{options.virtualMemory ? `VM ${options.frames}×${options.pageSize} B ${options.policy.toUpperCase()}` : 'ideal memory'}</ConfigChip>
          {(options.icache || options.dcache) && <ConfigChip>{[options.icache && `I$ ${options.icacheSize / 1024 >= 1 ? options.icacheSize / 1024 + 'K' : options.icacheSize + 'B'}`,
            options.dcache && `D$ ${options.dcacheSize / 1024 >= 1 ? options.dcacheSize / 1024 + 'K' : options.dcacheSize + 'B'}`].filter(Boolean).join(' ')}</ConfigChip>}
        </div>
      </nav>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <main className="min-h-0 min-w-0 flex-1 overflow-auto p-2">
        {page === 'pipeline' && <PipelineView cycle={lastCycle} history={loaded ? history : []} singleCycle={!pipelined} />}
        {page === 'datapath' && <DatapathView history={loaded ? history : []} pipelined={pipelined} />}
        {page === 'memory' && (
          <div className="h-full overflow-hidden rounded-md border border-line bg-surface">
            {proc && vmProc ? (
              <MemoryView key={shownPid} fetch={fetchMemory} regions={vmProc.regions} symbols={listings[shownPid - 1]?.symbols ?? {}} pc={proc.pc}
                          sp={proc.registers[2]} brk={vmProc.heapBreak > vmProc.heapStart ? vmProc.heapBreak : null} picker={picker}
                          access={lastCycle?.pid === shownPid ? lastCycle.mem : undefined} cycle={lastCycle?.cycle ?? 0} version={version} jump={jump} />
            ) : <NotStarted />}
          </div>
        )}
        {page === 'vm' && (
          <VmView vm={loaded ? snapshot?.vm ?? null : null} prevVm={prevSnapshot?.vm ?? null} stats={loaded ? snapshot?.state.vm : undefined}
                  enabled={options.virtualMemory} exited={procs.length > 0 && procs.every((p) => p.state === 'terminated')}
                  onEnable={() => applyOptions({ ...options, virtualMemory: true })} />
        )}
        {page === 'cache' && (
          <CachesView detail={loaded ? snapshot?.cache ?? null : null} access={lastCycle?.cache} cycle={lastCycle?.cycle ?? 0}
                      enabled={options.icache || options.dcache} onEnable={() => applyOptions({ ...options, icache: true, dcache: true })} />
        )}
        {page === 'processes' && (
          <ProcessesView processes={procs} readyQueue={loaded ? snapshot?.state.readyQueue ?? [] : []} events={loaded ? events : []}
                         cycles={stats?.cycles ?? 0} idleCycles={stats?.idleCycles ?? 0} options={options}
                         contextSwitches={stats?.contextSwitches ?? 0} shownPid={shownPid} programs={files.map((f) => ({ name: f.name, nice: f.nice }))}
                         canAdd={files.length < MAX_PROGRAMS} onAdd={() => setAddOpen(true)} onOpenExample={openProcessExample}
                         onShow={(pid, p) => { setViewPid(pid); goTo(p) }}
                         onNice={(i, nice) => { rerunIfFinished(); updateFile(files[i].id, { nice }) }}
                         onScheduler={(scheduler) => { rerunIfFinished(); setOptions((o) => ({ ...o, scheduler })) }} />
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
      {registersOpen && (
        <aside className="h-72 shrink-0 px-2 pb-2 md:h-auto md:w-[280px] md:py-2 md:pr-2 md:pl-0">
          <RegistersPanel registers={proc?.registers ?? null} pc={proc?.pc ?? null} radix={radix} onRadix={setRadix}
                          cycle={lastCycle?.cycle ?? 0} regions={vmProc?.regions ?? []} onShowAddress={showAddress}
                          onClose={() => setRegistersOpen(false)} picker={picker} />
        </aside>
      )}
      </div>
    </div>
  )

  return (
    <TooltipProvider>
      <div className="flex h-dvh min-h-[480px] flex-col">
        {/* ---------------------------------------------------------- control bar */}
        <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-surface px-3 py-1.5 md:h-11 md:flex-nowrap md:py-0">
          <Tip content="RISC-V Simulator home">
          <a href="../" className="flex items-center gap-2 pr-1" aria-label="RISC-V Simulator home">
            <span className="num flex size-6 items-center justify-center rounded border border-line-strong text-[10px] font-semibold text-fg">RV</span>
            <h1 className="hidden text-[13px] font-medium whitespace-nowrap 2xl:block">RISC-V Simulator</h1>
          </a>
          </Tip>
          <select className="control w-36 min-w-0 md:w-40" value="" aria-label="Open an example program"
                  onChange={(e) => openExample(e.target.value)}>
            <option value="" disabled>Open example…</option>
            {EXAMPLES.map((ex) => <option key={ex.id} value={ex.id}>{ex.title}</option>)}
            <optgroup label="Several processes">
              {PROCESS_EXAMPLES.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
            </optgroup>
          </select>
          <div className="flex items-center">
            <IconButton icon={FolderOpen} label="Open a .asm file into this tab" tip={<>Open a .asm file into this tab <Kbd>Ctrl+O</Kbd></>} onClick={() => pickFile('replace')} />
            <IconButton icon={Download} label="Save this tab's program" tip={<>Save this tab's program <Kbd>Ctrl+S</Kbd></>} onClick={saveFile} />
            <IconButton icon={Share2} label="Share a link to these programs" onClick={() => setShareOpen(true)} />
            <input ref={fileInput} type="file" accept=".asm,.s,.S,.txt" className="hidden" aria-hidden tabIndex={-1}
                   onChange={(e) => {
                     const f = e.target.files?.[0]
                     if (f) openFile(f)
                     e.target.value = ''
                   }} />
          </div>
          <div className="hidden h-5 w-px bg-line md:block" aria-hidden />
          <div className="order-last -mx-3 flex w-[calc(100%+1.5rem)] items-center gap-1 overflow-x-auto border-t border-line-subtle px-3 pt-1.5 md:order-none md:mx-0 md:w-auto md:overflow-visible md:border-0 md:p-0">
            {/* [Reset] | [Step ×10] | [Animate · Speed] | [Run]: each control keeps its place while running */}
            <Tip content={<>Assemble and restart <Kbd>Shift+F5</Kbd></>}><Button icon={RotateCcw} onClick={reset} disabled={busy !== 'idle'}>Reset</Button></Tip>
            <ToolbarDivider />
            <div className="flex shrink-0" role="group" aria-label="Step">
              <Tip content={<>One clock cycle <Kbd>F10</Kbd></>}><Button joined="left" icon={StepForward} onClick={() => step(1)} disabled={!canStep}>Step</Button></Tip>
              <Tip content={<>Step 10 cycles <Kbd>Shift+F10</Kbd></>}><Button joined="right" onClick={() => step(10)} disabled={!canStep} aria-label="Step 10 cycles">×10</Button></Tip>
            </div>
            <ToolbarDivider />
            {busy === 'animating'
              ? <Tip content={<>Stop animating <Kbd>F6</Kbd></>}><Button icon={Pause} onClick={pause}>Pause</Button></Tip>
              : <Tip content={<>Step automatically <Kbd>F6</Kbd></>}><Button icon={Play} onClick={animate} disabled={!canStep}>Animate</Button></Tip>}
            <Tip content="Animation speed: cycles per second while animating">
              <label className="ml-1 hidden items-center gap-1.5 text-2xs text-fg-2 lg:flex">
                <span>Speed</span>
                <input type="range" min={1} max={60} value={speed} onChange={(e) => setSpeed(Number(e.target.value))}
                       className="w-20 accent-[var(--accent-focus)]" aria-label="Animation speed" />
                <span className="num w-8">{speed}/s</span>
              </label>
            </Tip>
            <ToolbarDivider />
            {busy === 'running'
              ? <Tip content={<>Pause <Kbd>Esc</Kbd></>}><Button variant="primary" icon={Pause} onClick={pause}>Pause</Button></Tip>
              : <Tip content={<>Run to the end or the next breakpoint <Kbd>F5</Kbd></>}><Button variant="primary" icon={FastForward} onClick={run} disabled={!canStep}>Run</Button></Tip>}
          </div>
          <div className="ml-auto flex items-center gap-1 md:gap-3">
            {statusPill}
            <div className="num hidden shrink-0 items-center gap-1.5 text-xs whitespace-nowrap text-fg-2 sm:flex">
              <Tip content="Change in Settings">
                <button type="button" onClick={() => openSettings('cpu')}
                        className="-mx-1 rounded px-1 py-0.5 transition-colors hover:bg-hover hover:text-fg">{pipelined ? '5-stage' : 'single-cycle'}</button>
              </Tip>
              <span aria-hidden>·</span>
              <span>cycle <span className="text-fg">{(stats?.cycles ?? 0).toLocaleString()}</span></span>
              <span aria-hidden>·</span>
              <span>CPI <span className="text-fg">{stats?.instructions ? stats.cpi.toFixed(2) : '–'}</span></span>
            </div>
            <div className="hidden h-5 w-px bg-line md:block" aria-hidden />
            <Tip content="Documentation">
              <a href="../docs/" aria-label="Documentation"
                 className="inline-flex size-7 shrink-0 items-center justify-center rounded text-fg-2 transition-colors hover:bg-hover hover:text-fg">
                <BookOpen className="size-4" strokeWidth={1.75} aria-hidden />
              </a>
            </Tip>
            <IconButton icon={Keyboard} label="Keyboard shortcuts" tip={<>Keyboard shortcuts <Kbd>?</Kbd></>} onClick={() => setHelpOpen(true)} className="hidden md:inline-flex" />
            <IconButton icon={theme === 'dark' ? Sun : Moon} label={theme === 'dark' ? 'Light theme' : 'Dark theme'}
                        onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} />
            <IconButton icon={PanelRight} label={registersOpen ? 'Hide registers' : 'Show registers'} tip={<>{registersOpen ? 'Hide' : 'Show'} registers <Kbd>Alt+R</Kbd></>}
                        onClick={() => setRegistersOpen((o) => !o)} aria-pressed={registersOpen} className={registersOpen ? 'text-fg' : undefined} />
            <IconButton icon={Settings} label="Settings" onClick={() => openSettings()} />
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
                <IconButton icon={PanelLeftOpen} label="Show program" tip={<>Show program <Kbd>Ctrl+B</Kbd></>} onClick={() => setSidebar('code')} />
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
            <Split id="shell" initial={0.38} minFirst={280} minSecond={420}>
              {sidebarPanel}
              {workspace}
            </Split>
          )}
        </div>
      </div>

      <SettingsDrawer open={settingsOpen} onOpenChange={setSettingsOpen} applied={options} onApply={applyOptions} section={settingsSection} />

      <Modal open={helpOpen} onOpenChange={setHelpOpen} title="Keyboard shortcuts">
        <table className="w-full text-xs">
          <tbody>
            {SHORTCUTS.map(([keys, what]) => (
              <tr key={what} className="border-b border-line-subtle last:border-0">
                <td className="py-1.5 pr-4 whitespace-nowrap">
                  {keys.map((k, i) => <span key={k}>{i > 0 && <span className="px-1 text-fg-2">+</span>}<Kbd>{k}</Kbd></span>)}
                </td>
                <td className="py-1.5 text-fg-2">{what}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 text-2xs text-fg-2">
          Breakpoints: click left of a line number in the editor; each one belongs to the process of its tab. In the pipeline
          the run pauses when that instruction is fetched; in the single-cycle CPU just before it executes. Drag the gaps
          between panels to resize them; double-click a gap to reset.
        </p>
      </Modal>

      <AddProcess open={addOpen} onOpenChange={setAddOpen} count={files.length} scheduler={options.scheduler}
                  onEmpty={() => addProgram(`program${files.length + 1}.asm`, NEW_PROGRAM)}
                  onExample={(id) => { const ex = EXAMPLES.find((x) => x.id === id); if (ex) addProgram(`${ex.id}.asm`, ex.source) }}
                  onFile={() => { setAddOpen(false); pickFile('add') }} />

      <ShareDialog open={shareOpen} onOpenChange={setShareOpen} files={files} active={ws.active} options={options} page={page} />

      <Modal open={!!confirm} onOpenChange={(v) => !v && setConfirm(null)} title={confirm?.title ?? ''}
             footer={<>
               <Button onClick={() => confirm?.save.forEach(download)}>Save {confirm && confirm.save.length > 1 ? 'copies' : 'a copy'} first</Button>
               <Button onClick={() => setConfirm(null)}>Cancel</Button>
               <Button variant="primary" onClick={() => { confirm?.run(); setConfirm(null) }}>{confirm?.action}</Button>
             </>}>
        <p className="text-xs leading-5 text-fg-2">
          {confirm?.body}{' '}
          {confirm && confirm.save.length > 0 && <>Unsaved changes in {confirm.save.map((f, i) => <span key={f.id}>{i > 0 && ', '}<span className="num text-fg">{f.name}</span></span>)} will be lost.</>}
        </p>
      </Modal>
    </TooltipProvider>
  )
}

function SideTab({ active, onClick, icon: Icon, children }: { active: boolean; onClick: () => void; icon: typeof Code2; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
            className={cn('flex min-w-0 items-center gap-1.5 px-2 text-xs transition-colors',
              active ? 'text-fg shadow-[inset_0_-2px_0_var(--accent-focus)]' : 'text-fg-2 hover:text-fg')}>
      <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
      {children}
    </button>
  )
}

function ProcessPicker({ procs, value, running, onChange }: { procs: ProcessState[]; value: number | null; running: number; onChange: (pid: number | null) => void }) {
  return (
    <select className="control h-6 max-w-44 text-2xs" aria-label="Process to show" value={value ?? 0}
            onChange={(e) => onChange(Number(e.target.value) || null)}>
      <option value={0}>Running process (P{running})</option>
      {procs.map((p) => <option key={p.pid} value={p.pid}>P{p.pid} · {p.name}</option>)}
    </select>
  )
}

function Exit({ proc }: { proc: ProcessState }) {
  if (proc.state !== 'terminated') return null
  return (
    <p className={cn('mt-2 text-xs', proc.reason === 'exit' ? 'text-tgreen' : 'text-tred')}>
      {proc.reason === 'exit' ? `Exited with code ${proc.exitCode}` : `Killed: ${proc.reason}`}
    </p>
  )
}

function Output({ procs }: { procs: ProcessState[] }) {
  const hint = <p className="text-xs text-fg-2">No output yet. Programs print with ecall: a7 = 1 (int), 4 (string), 11 (char).</p>
  if (procs.length <= 1) {
    const proc = procs[0]
    return (
      <div className="min-h-0 flex-1 overflow-auto p-3">
        {proc?.console ? <pre className="num text-xs whitespace-pre-wrap text-fg">{proc.console}</pre> : hint}
        {proc && proc.state === 'terminated' && <div className="mt-3 border-t border-line pt-1"><Exit proc={proc} /></div>}
      </div>
    )
  }
  return (
    <div className="min-h-0 flex-1 divide-y divide-line overflow-auto">
      {procs.map((p) => (
        <section key={p.pid} className="p-3" aria-label={`Output of process ${p.pid}`}>
          <header className="mb-1.5 flex items-center gap-2 text-2xs">
            <Pill tone={pidTone(p.pid)}>P{p.pid}</Pill>
            <span className="num truncate text-fg-2">{p.name}</span>
            <span className="ml-auto text-fg-2">{p.state}</span>
          </header>
          {p.console ? <pre className="num text-xs whitespace-pre-wrap text-fg">{p.console}</pre> : <p className="text-2xs text-fg-2">No output.</p>}
          <Exit proc={p} />
        </section>
      ))}
    </div>
  )
}

function AddProcess({ open, onOpenChange, count, scheduler, onEmpty, onExample, onFile }:
  { open: boolean; onOpenChange: (v: boolean) => void; count: number; scheduler: Scheduler; onEmpty: () => void; onExample: (id: string) => void; onFile: () => void }) {
  return (
    <Modal open={open} onOpenChange={onOpenChange} title={`Add process ${count + 1}`} width="max-w-lg">
      <p className="text-xs leading-5 text-fg-2">
        Every tab runs as its own process with its own address space. They share the CPU under
        the {schedulerInfo(scheduler).label.toLowerCase()} scheduler; the Processes page shows them taking turns and lets you change it.
      </p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <Button icon={FilePlus2} onClick={onEmpty} className="justify-start">Empty program</Button>
        <Button icon={FolderOpen} onClick={onFile} className="justify-start">Open a .asm file…</Button>
      </div>
      <h3 className="mt-4 mb-1.5 text-2xs font-medium tracking-wide text-fg-2 uppercase">Or an example</h3>
      <ul className="divide-y divide-line-subtle rounded border border-line">
        {EXAMPLES.map((ex) => (
          <li key={ex.id}>
            <button type="button" onClick={() => onExample(ex.id)} className="w-full px-3 py-2 text-left hover:bg-hover">
              <span className="block text-xs text-fg">{ex.title}</span>
              <span className="block text-2xs leading-4 text-fg-2">{ex.summary}</span>
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  )
}

function ShareDialog({ open, onOpenChange, files, active, options, page }:
  { open: boolean; onOpenChange: (v: boolean) => void; files: ProgramFile[]; active: number; options: Options; page: Page }) {
  const [link, setLink] = useState('')
  const [copied, setCopied] = useState<boolean | null>(null)
  const changed = changedOptions(options, DEFAULT_OPTIONS)
  const bps = files.reduce((n, f) => n + f.breakpoints.length, 0)
  useEffect(() => {
    if (!open) return
    let live = true
    setLink('')
    setCopied(null)
    encodeShare({
      programs: files.map((f) => ({ name: f.name, source: f.source, breakpoints: f.breakpoints, nice: f.nice })),
      options: changed, page: page === 'pipeline' ? undefined : page, active,
    }).then((text) => {
      if (!live) return
      const url = window.location.origin + window.location.pathname + FRAGMENT + text
      setLink(url)
      // copied straight away when the browser allows it; otherwise the button does it
      navigator.clipboard?.writeText(url).then(() => live && setCopied(true), () => {})
    })
    return () => { live = false }
    // the link is made once per opening
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const copy = () => navigator.clipboard?.writeText(link).then(() => setCopied(true), () => setCopied(false))
  const what = [
    files.length > 1 ? `these ${files.length} programs` : <span key="n" className="num text-fg">{files[0].name}</span>,
    Object.keys(changed).length ? `your settings (${Object.keys(changed).length} changed)` : 'the default settings',
    bps ? `${bps} breakpoint${bps > 1 ? 's' : ''}` : null,
    page !== 'pipeline' ? `the ${PAGE_TITLE[page]} page` : null,
  ].filter(Boolean)
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Share" width="max-w-lg">
      <p className="text-xs leading-5 text-fg-2">
        The link opens {what.map((w, i) => <span key={i}>{i > 0 && (i === what.length - 1 ? ' and ' : ', ')}{w}</span>)}.
        The code travels inside the link itself, after the #, so nothing is uploaded or stored anywhere; anyone with the link can read it.
      </p>
      <div className="mt-3 flex gap-2">
        <input readOnly value={link || 'Making the link…'} aria-label="Share link" onFocus={(e) => e.target.select()}
               className="control num min-w-0 flex-1 text-2xs" />
        <Button variant="primary" icon={copied ? Check : Copy} onClick={copy} disabled={!link}>{copied ? 'Copied' : 'Copy'}</Button>
      </div>
      <p className={cn('mt-2 text-2xs', copied === false ? 'text-tred' : 'text-fg-2')}>
        {copied === false ? 'The browser blocked the clipboard: select the link and copy it.'
          : link ? `${link.length.toLocaleString()} characters${link.length > 8000 ? '. Some chat apps cut long links; for large programs, share the .asm files instead.' : ''}` : ' '}
      </p>
    </Modal>
  )
}

function ToolbarDivider() {
  return <div className="mx-1 h-5 w-px shrink-0 bg-line" aria-hidden />
}

function ConfigChip({ children }: { children: ReactNode }) {
  return <span className="num rounded-[3px] border border-line px-1.5 text-2xs leading-[18px] whitespace-nowrap text-fg-2">{children}</span>
}

function NotStarted() {
  return <p className="p-4 text-xs text-fg-2">Press Step (F10) or Run (F5) to start the program.</p>
}
