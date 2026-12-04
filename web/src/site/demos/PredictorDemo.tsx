// Branch predictors, live: the simulator runs one program under four predictor set-ups, records whether each
// branch and jump was predicted right, and plays the four records back side by side, one cell per branch or jump.
// The program choice includes one where gshare loses, because its bigger table takes longer to warm up.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Pause, Play, RotateCcw } from 'lucide-react'
import { EXAMPLES } from '../../examples'
import type { SimulatorClient } from '../../sim/client'
import { DEFAULT_OPTIONS, type Options } from '../../sim/types'
import { cn } from '../../ui/primitives'
import { appLink } from '../links'
import { Choice, DemoButton, DemoShell, DemoTitle, prefersMotion, useDemoClient, useOnScreen } from './shell'

const SETUPS: { id: string; label: string; options: Partial<Options> }[] = [
  { id: '2bit', label: '2-bit', options: { predictor: '2bit' } },
  { id: 'gshare', label: 'Gshare', options: { predictor: 'gshare' } },
  { id: '2bit-ras', label: '2-bit + RAS', options: { predictor: '2bit', rasEntries: 8 } },
  { id: 'gshare-ras', label: 'Gshare + RAS', options: { predictor: 'gshare', rasEntries: 8 } },
]
const PROGRAMS = [
  { id: 'predictors', label: 'Alternating' },
  { id: 'branches', label: 'Loops' },
  { id: 'bubblesort', label: 'Bubble sort' },
] as const
type ProgramId = (typeof PROGRAMS)[number]['id']
const SWEEP = 7000   // ms to play every branch

/** One record per branch or jump resolved in EX, in order. */
interface Outcome { miss: boolean; ret: boolean }
interface Run { id: string; cycles: number; outcomes: Outcome[] }

export function PredictorDemo({ tabs }: { tabs?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const visible = useOnScreen(box)
  const [program, setProgram] = useState<ProgramId>('predictors')
  const [runs, setRuns] = useState<Run[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [playing, setPlaying] = useState(prefersMotion)
  const [shown, setShown] = useState(0)        // branches revealed so far
  const programRef = useRef(program)
  programRef.current = program

  const runAll = async (c: SimulatorClient) => {
    setBusy(true)
    const ex = EXAMPLES.find((e) => e.id === programRef.current)!
    const out: Run[] = []
    for (const s of SETUPS) {
      const r = await c.load([ex.source], [`${ex.id}.asm`], [0], { ...DEFAULT_OPTIONS, ...s.options })
      if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('; '))
      const outcomes: Outcome[] = []
      let cycles = 0
      for (;;) {
        const step = await c.step(256)
        for (const cy of step.cycles) if (cy.bp) outcomes.push({ miss: cy.bp.mispredicted, ret: !!cy.bp.return })
        cycles = step.cycle
        if (step.status !== 'running') break
      }
      out.push({ id: s.id, cycles, outcomes })
    }
    setRuns(out)
    setBusy(false)
    setShown(prefersMotion() ? 0 : Infinity)
    setPlaying(prefersMotion())
  }
  const { client, ready, guard, failed } = useDemoClient(visible, runAll)
  useEffect(() => { if (ready && client.current) guard(runAll(client.current)) }, [program])   // eslint-disable-line react-hooks/exhaustive-deps

  const total = runs ? Math.max(...runs.map((r) => r.outcomes.length)) : 0
  useEffect(() => {
    if (!runs || !playing || !visible) return
    let raf = 0
    const start = performance.now() - (Math.min(shown, total) / Math.max(1, total)) * SWEEP
    const frame = (now: number) => {
      const e = now - start
      if (e >= SWEEP) { setShown(Infinity); setPlaying(false); return }
      setShown(Math.floor((e / SWEEP) * total))
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [runs, playing, visible, total])   // eslint-disable-line react-hooks/exhaustive-deps

  const done = shown >= total
  const finalMisses = runs?.map((r) => r.outcomes.filter((o) => o.miss).length) ?? []
  const best = finalMisses.length ? Math.min(...finalMisses) : -1
  const ex = EXAMPLES.find((e) => e.id === program)!

  return (
    <DemoShell boxRef={box} title={tabs ?? <DemoTitle name={`${program}.asm`} detail="the same program under four predictors" />}
               status={busy ? 'running four simulations…' : <>branch <span className="text-fg">{Math.min(shown, total).toLocaleString()}</span> of {total.toLocaleString()}</>}
               controls={<>
                 <DemoButton label={playing ? 'Pause' : 'Play'} onClick={() => { if (!playing && done) setShown(0); setPlaying(!playing) }} icon={playing ? Pause : Play} disabled={!runs} />
                 <DemoButton label="Play from the start" onClick={() => { setShown(0); setPlaying(true) }} icon={RotateCcw} disabled={!runs} />
               </>}
               open={appLink(program)} failed={failed}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-3 py-2">
        <Choice label="Program" value={program} options={PROGRAMS.map((p) => ({ value: p.id, label: p.label }))} onChange={setProgram} />
        <span className="flex items-center gap-3 text-2xs text-fg-3">
          <Key className="bg-tgreen/70">predicted right</Key>
          <Key className="bg-tred">mispredicted</Key>
          <Key className="bg-fg-3" tall>taller: a return</Key>
        </span>
      </div>

      <div className="overflow-x-auto scroll-thin">
        <table className="w-full min-w-[560px] text-xs">
          <thead>
            <tr className="text-left text-2xs text-fg-3">
              <th className="w-28 px-3 py-1.5 font-normal">Predictor</th>
              <th className="px-1 py-1.5 font-normal">Every branch and jump, in order</th>
              <th className="w-24 px-3 py-1.5 text-right font-normal" title="Branches and jumps whose next PC was predicted wrongly, 2 cycles each">Mispredicted</th>
              <th className="w-20 px-3 py-1.5 text-right font-normal">Cycles</th>
            </tr>
          </thead>
          <tbody>
            {SETUPS.map((s, i) => {
              const run = runs?.find((r) => r.id === s.id)
              const seen = run ? run.outcomes.slice(0, shown) : []
              const misses = seen.filter((o) => o.miss).length
              return (
                <tr key={s.id} className="border-t border-line-subtle">
                  <td className="px-3 py-1.5 text-fg">{s.label}</td>
                  <td className="px-1 py-1.5">{run ? <Strip outcomes={run.outcomes} shown={shown} total={total} /> : <div className="h-6 rounded-sm bg-elevated" />}</td>
                  <td className={cn('num px-3 py-1.5 text-right', done && finalMisses[i] === best ? 'text-tgreen' : 'text-fg')}>{run ? misses.toLocaleString() : ''}</td>
                  <td className="num px-3 py-1.5 text-right text-fg-2">{run && done ? run.cycles.toLocaleString() : run ? '…' : ''}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="border-t border-line px-3 py-2 text-2xs leading-5 text-fg-3">
        {ex.summary} RAS is an 8-entry return-address stack; gshare uses 8 bits of history. Every run is the simulator in this tab.
        {program === 'bubblesort' && ' Here gshare loses: data-dependent branches spread over its 256 counters, and each one has to be trained.'}
      </p>
    </DemoShell>
  )
}

function Key({ className, tall, children }: { className: string; tall?: boolean; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={cn('inline-block w-1.5 rounded-[1px]', tall ? 'h-3' : 'h-2', className)} aria-hidden />
      {children}
    </span>
  )
}

/** One cell per branch or jump: green right, red wrong; returns drawn full height. */
function Strip({ outcomes, shown, total }: { outcomes: Outcome[]; shown: number; total: number }) {
  const w = 100 / Math.max(1, total)
  const misses = outcomes.filter((o) => o.miss).length
  return (
    <svg viewBox="0 0 100 24" preserveAspectRatio="none" className="block h-6 w-full rounded-sm bg-elevated" role="img"
         aria-label={`${misses} of ${outcomes.length} mispredicted`}>
      {outcomes.slice(0, shown).map((o, i) => (
        <rect key={i} x={i * w} width={Math.max(w - (w > 0.6 ? 0.15 : 0), 0.1)} y={o.ret ? 2 : 6} height={o.ret ? 20 : 12}
              fill={o.miss ? 'var(--tone-red)' : 'var(--tone-green)'} opacity={o.miss ? 0.95 : 0.6} />
      ))}
    </svg>
  )
}
