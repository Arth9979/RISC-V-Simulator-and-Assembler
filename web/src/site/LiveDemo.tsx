// The front page's live pipeline: the real simulator (WebAssembly, in a worker) stepping a short loop,
// drawn with the simulator's own components. It only runs while it is on screen.
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Pause, Play, RotateCcw, StepForward } from 'lucide-react'
import { EXAMPLES } from '../examples'
import { SimulatorClient } from '../sim/client'
import { DEFAULT_OPTIONS, STAGES, type Cycle, type Listing, type StageName } from '../sim/types'
import { Activity, Diagram, Stages } from '../views/PipelineView'
import { cn } from '../ui/primitives'
import { STAGE_TONE, TONE } from '../ui/semantics'
import { COMPACT, useMedia } from '../ui/useMedia'
import { appLink } from './links'
import { highlightAsm } from './ui'

const DEMO = EXAMPLES.find((e) => e.id === 'loop')!
const TICK = 600     // ms per cycle
const REST = 2500    // ms before starting over

export function LiveDemo() {
  const box = useRef<HTMLDivElement>(null)
  const client = useRef<SimulatorClient | null>(null)
  const finished = useRef(false)
  const [listing, setListing] = useState<Listing | null>(null)
  const [history, setHistory] = useState<Cycle[]>([])
  const [playing, setPlaying] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [visible, setVisible] = useState(false)
  const [failed, setFailed] = useState(false)
  const compact = useMedia(COMPACT)

  const restart = async () => {
    const c = client.current!
    const r = await c.load([DEMO.source], ['loop.asm'], [0], DEFAULT_OPTIONS)
    if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('; '))
    finished.current = false
    setHistory([])
    setListing(await c.listing(1))
  }
  const step = async () => {
    if (finished.current) {
      await restart()
      return
    }
    const r = await client.current!.step(1)
    setHistory((h) => h.concat(r.cycles))
    if (r.status !== 'running') finished.current = true
  }

  // Start the worker the first time the demo scrolls into view; pause while it is off screen or the tab is hidden.
  useEffect(() => {
    const el = box.current!
    let onScreen = false
    const update = () => setVisible(onScreen && document.visibilityState === 'visible')
    const io = new IntersectionObserver(([e]) => {
      onScreen = e.isIntersecting
      update()
    }, { threshold: 0.15 })
    io.observe(el)
    document.addEventListener('visibilitychange', update)
    return () => {
      io.disconnect()
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  useEffect(() => {
    if (!visible || client.current) return
    client.current = new SimulatorClient()
    restart().catch(() => setFailed(true))
  }, [visible])

  useEffect(() => {
    if (!playing || !visible || !listing) return
    let timer = 0
    let cancelled = false
    const tick = () => {
      step().then(() => {
        if (!cancelled) timer = window.setTimeout(tick, finished.current ? REST : TICK)
      }).catch(() => setFailed(true))
    }
    timer = window.setTimeout(tick, TICK)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
    // step and restart only use refs and state setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, visible, listing])

  const cycle = history.length ? history[history.length - 1] : null
  // the program without its comments (the line numbers stay those of the file)
  const lines = useMemo(() => DEMO.source.replace(/\n$/, '').split('\n')
    .map((text, i) => ({ n: i + 1, text: text.replace(/\s*#.*$/, '') }))
    .filter((l) => l.text.trim()), [])
  const stagesByLine = useMemo(() => {
    const m = new Map<number, StageName[]>()
    if (!cycle || !listing) return m
    for (const st of STAGES) {
      const s = cycle.stages[st]
      if (!s.valid || s.pc === undefined) continue
      const line = listing.text[s.pc / 4]?.line
      if (line) m.set(line, [...(m.get(line) ?? []), st])
    }
    return m
  }, [cycle, listing])

  return (
    <div ref={box} className="overflow-hidden rounded-xl border border-line bg-surface">
      {/* window bar */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-2">
        <span className="num text-xs text-fg">loop.asm</span>
        <span className="num hidden text-2xs text-fg-3 sm:inline">5-stage · forwarding · 2-bit BTB</span>
        <span className="num ml-auto text-2xs text-fg-3" aria-live="off">
          cycle <span className="text-fg">{cycle?.cycle ?? 0}</span>
          {finished.current && <span className="text-tgreen"> · finished</span>}
        </span>
        <div className="flex items-center gap-0.5">
          <DemoButton label={playing ? 'Pause' : 'Play'} onClick={() => setPlaying(!playing)} icon={playing ? Pause : Play} />
          <DemoButton label="Step one cycle" onClick={() => { setPlaying(false); if (listing) step().catch(() => setFailed(true)) }} icon={StepForward} />
          <DemoButton label="Start over" onClick={() => { if (listing) restart().catch(() => setFailed(true)) }} icon={RotateCcw} />
        </div>
        <a href={appLink('loop')} className="btn-secondary h-7 px-2.5 text-xs">
          Open in Simulator <ArrowRight className="size-3.5" aria-hidden />
        </a>
      </div>

      {failed ? (
        <p className="p-6 text-sm text-fg-3">The simulator could not start in this browser. It needs WebAssembly and module workers.</p>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,300px)_minmax(0,1fr)]">
          {/* source, with the stages its instructions are in */}
          <div className="border-b border-line py-2 lg:border-r lg:border-b-0">
            <pre className="overflow-x-auto font-mono text-[12.5px] leading-6 scroll-thin">
              {lines.map(({ n, text }) => {
                const stages = stagesByLine.get(n)
                const last = stages?.[stages.length - 1]
                return (
                  <div key={n} className={cn('flex items-center gap-3 pr-2 pl-3 whitespace-pre', last && TONE[STAGE_TONE[last]].soft)}>
                    <span className="w-4 shrink-0 text-right text-2xs text-fg-3 select-none">{n}</span>
                    <span className="min-w-0 flex-1">{highlightAsm(text)}</span>
                    {stages && (
                      <span className="flex shrink-0 gap-1">
                        {stages.map((st) => <span key={st} className={cn('num text-[10px] font-semibold', TONE[STAGE_TONE[st]].text)}>{st}</span>)}
                      </span>
                    )}
                  </div>
                )
              })}
            </pre>
          </div>
          <div className="min-w-0">
            <div className="space-y-3 border-b border-line p-3">
              {cycle ? <Stages cycle={cycle} /> : <div className="h-[92px] rounded-md border border-dashed border-line" />}
              <div className="min-h-[52px]">
                {cycle ? <Activity cycle={cycle} /> : <p className="text-2xs text-fg-3">{visible ? 'Starting the simulator…' : ' '}</p>}
              </div>
            </div>
            <div className="h-[216px]">
              <Diagram history={history} labelWidth={compact ? 118 : 160} />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function DemoButton({ label, onClick, icon: Icon }: { label: string; onClick: () => void; icon: typeof Play }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label}
            className="inline-flex size-7 items-center justify-center rounded text-fg-2 transition-colors hover:bg-hover hover:text-fg">
      <Icon className="size-3.5" strokeWidth={2} aria-hidden />
    </button>
  )
}
