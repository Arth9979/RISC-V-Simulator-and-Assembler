// The pipeline, live: the real simulator (WebAssembly, in a worker) stepping a short loop one cycle at a time,
// drawn with the simulator's own components. Also the base for the datapath demo, which steps the same way.
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Pause, Play, RotateCcw, StepForward } from 'lucide-react'
import { EXAMPLES } from '../../examples'
import type { SimulatorClient } from '../../sim/client'
import { DEFAULT_OPTIONS, STAGES, type Cycle, type Listing, type StageName } from '../../sim/types'
import { Activity, Diagram, Stages } from '../../views/PipelineView'
import { DatapathView } from '../../views/DatapathView'
import { cn } from '../../ui/primitives'
import { STAGE_TONE, TONE } from '../../ui/semantics'
import { COMPACT, useMedia } from '../../ui/useMedia'
import { appLink } from '../links'
import { highlightAsm } from '../ui'
import { DemoButton, DemoShell, DemoTitle, prefersMotion, useDemoClient, useOnScreen, useTicker } from './shell'

const LOOP = EXAMPLES.find((e) => e.id === 'loop')!
const HAZARDS = EXAMPLES.find((e) => e.id === 'hazards')!
const REST = 2500    // ms before starting over

/** A program stepped one cycle per tick, starting over when it finishes. */
function useStepping(source: string, name: string, tick: number) {
  const box = useRef<HTMLDivElement>(null)
  const visible = useOnScreen(box)
  const finished = useRef(false)
  const [listing, setListing] = useState<Listing | null>(null)
  const [history, setHistory] = useState<Cycle[]>([])
  const [playing, setPlaying] = useState(prefersMotion)
  const restart = async (c: SimulatorClient) => {
    const r = await c.load([source], [name], [0], DEFAULT_OPTIONS)
    if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('; '))
    finished.current = false
    setHistory([])
    setListing(await c.listing(1))
  }
  const { client, ready, failed, guard } = useDemoClient(visible, restart)
  const step = async () => {
    const c = client.current
    if (!c) return
    if (finished.current) return restart(c)
    const r = await c.step(1)
    setHistory((h) => h.concat(r.cycles).slice(-400))
    if (r.status !== 'running') finished.current = true
  }
  useTicker(playing && visible && ready, async () => {
    await step()
    return finished.current ? REST : tick
  }, tick)
  const controls = (
    <>
      <DemoButton label={playing ? 'Pause' : 'Play'} onClick={() => setPlaying(!playing)} icon={playing ? Pause : Play} />
      <DemoButton label="Step one cycle" onClick={() => { setPlaying(false); if (ready) guard(step()) }} icon={StepForward} />
      <DemoButton label="Start over" onClick={() => { if (client.current) guard(restart(client.current)) }} icon={RotateCcw} />
    </>
  )
  const cycle = history.length ? history[history.length - 1] : null
  const status = <>cycle <span className="text-fg">{cycle?.cycle ?? 0}</span>{finished.current && <span className="text-tgreen"> · finished</span>}</>
  return { box, visible, failed, listing, history, cycle, controls, status }
}

export function PipelineDemo({ tabs }: { tabs?: ReactNode }) {
  const s = useStepping(LOOP.source, 'loop.asm', 600)
  const compact = useMedia(COMPACT)
  // the program without its comments (the line numbers stay those of the file)
  const lines = useMemo(() => LOOP.source.replace(/\n$/, '').split('\n')
    .map((text, i) => ({ n: i + 1, text: text.replace(/\s*#.*$/, '') }))
    .filter((l) => l.text.trim()), [])
  const stagesByLine = useMemo(() => {
    const m = new Map<number, StageName[]>()
    if (!s.cycle || !s.listing) return m
    for (const st of STAGES) {
      const slot = s.cycle.stages[st]
      if (!slot.valid || slot.pc === undefined) continue
      const line = s.listing.text[slot.pc / 4]?.line
      if (line) m.set(line, [...(m.get(line) ?? []), st])
    }
    return m
  }, [s.cycle, s.listing])

  return (
    <DemoShell boxRef={s.box} title={tabs ?? <DemoTitle name="loop.asm" detail="5-stage · forwarding · 2-bit BTB" />}
               status={s.status} controls={s.controls} open={appLink('loop')} failed={s.failed}>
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
            {s.cycle ? <Stages cycle={s.cycle} /> : <div className="h-[92px] rounded-md border border-dashed border-line" />}
            <div className="min-h-[52px]">
              {s.cycle ? <Activity cycle={s.cycle} /> : <p className="text-2xs text-fg-3">{s.visible ? 'Starting the simulator…' : ' '}</p>}
            </div>
          </div>
          <div className="h-[216px]">
            <Diagram history={s.history} labelWidth={compact ? 118 : 160} />
          </div>
        </div>
      </div>
    </DemoShell>
  )
}

/** The datapath drawing, live, on the hazards example: forwarding, a load-use stall and a misprediction. */
export function DatapathDemo({ tabs }: { tabs?: ReactNode }) {
  const s = useStepping(HAZARDS.source, 'hazards.asm', 1400)
  return (
    <DemoShell boxRef={s.box} title={tabs ?? <DemoTitle name="hazards.asm" detail="5-stage datapath · every wire's value this cycle" />}
               status={s.status} controls={s.controls} open={appLink('hazards') + '#/datapath'} failed={s.failed}>
      <div className="h-[460px] p-2 sm:h-[520px]">
        {s.history.length
          ? <DatapathView history={s.history} pipelined />
          : <div className="flex h-full items-center justify-center rounded-md border border-dashed border-line text-2xs text-fg-3">
              {s.visible ? 'Starting the simulator…' : ' '}
            </div>}
      </div>
      <p className="border-t border-line px-3 py-2 text-2xs leading-5 text-fg-3">
        Each wire carries the value the simulator computed this cycle. Hover a wire or block for its value, click to pin it,
        drag to pan and scroll to zoom.
      </p>
    </DemoShell>
  )
}
