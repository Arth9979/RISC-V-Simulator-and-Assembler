// Six schedulers, live: the simulator runs the same two processes (one interactive, one CPU-bound) under every
// policy, then the six schedules play back side by side on one clock, with the interactive process's waiting
// time counting up as it goes. Change the time slice or the CPU-bound process's nice value and they run again.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Pause, Play, RotateCcw } from 'lucide-react'
import { processExample } from '../../examples'
import type { SimulatorClient } from '../../sim/client'
import { SCHEDULERS } from '../../sim/schedulers'
import { DEFAULT_OPTIONS, type ProcessState, type Scheduler } from '../../sim/types'
import { cn } from '../../ui/primitives'
import { pidTone, TONE } from '../../ui/semantics'
import { schedule, sleeps, type Segment } from '../../views/ProcessesView'
import { appLink } from '../links'
import { Choice, DemoButton, DemoShell, DemoTitle, prefersMotion, useDemoClient, useOnScreen } from './shell'

const EX = processExample('scheduling')!
const SWEEP = 9000   // ms for the playhead to cross the longest run; it then stops on the final numbers

interface Run {
  id: Scheduler
  cycles: number
  procs: ProcessState[]
  segments: Segment[]
  asleep: Segment[]
}

const overlap = (segs: Segment[], pid: number, t: number) =>
  segs.reduce((a, s) => (s.pid === pid ? a + Math.max(0, Math.min(s.to, t) - s.from) : a), 0)

/** Cycles the process had been ready but not running by time t. */
function waitedBy(run: Run, pid: number, t: number) {
  const p = run.procs.find((x) => x.pid === pid)
  if (!p) return 0
  if (p.sched.end >= 0 && t >= p.sched.end) return p.sched.waitCycles
  return Math.max(0, t - overlap(run.segments, pid, t) - overlap(run.asleep, pid, t))
}

export function SchedulerDemo({ tabs }: { tabs?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const visible = useOnScreen(box)
  const [quantum, setQuantum] = useState(100)
  const [nice, setNice] = useState(0)
  const [runs, setRuns] = useState<Run[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [playing, setPlaying] = useState(prefersMotion)
  const [t, setT] = useState(0)
  const settings = useRef({ quantum, nice })
  settings.current = { quantum, nice }

  const runAll = async (c: SimulatorClient) => {
    setBusy(true)
    const out: Run[] = []
    for (const s of SCHEDULERS) {
      const { quantum, nice } = settings.current
      const r = await c.load(EX.files.map((f) => f.source), EX.files.map((f) => f.name), [nice, 0], { ...DEFAULT_OPTIONS, scheduler: s.id, quantum })
      if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('; '))
      await c.run()
      const snap = await c.snapshot(0, false)
      const cycles = snap.state.stats.cycles
      const procs = snap.state.processes
      const first = procs.find((p) => p.sched.firstRun === 0)?.pid ?? 1
      out.push({ id: s.id, cycles, procs, segments: schedule(snap.events.events, cycles, first), asleep: sleeps(snap.events.events, cycles) })
    }
    setRuns(out)
    setBusy(false)
    setT(prefersMotion() ? 0 : Math.max(...out.map((r) => r.cycles)))
    setPlaying(prefersMotion())
  }
  const { client, ready, failed, guard } = useDemoClient(visible, runAll)
  const rerun = () => { if (client.current) guard(runAll(client.current)) }
  useEffect(() => { if (ready) rerun() }, [quantum, nice])   // eslint-disable-line react-hooks/exhaustive-deps

  const max = runs ? Math.max(...runs.map((r) => r.cycles)) : 1
  // the playhead: crosses the longest run in SWEEP ms
  useEffect(() => {
    if (!runs || !playing || !visible) return
    let raf = 0
    let start = performance.now() - (t / max) * SWEEP
    const frame = (now: number) => {
      const e = now - start
      if (e >= SWEEP) {
        setT(max)
        setPlaying(false)
        return
      }
      setT((e / SWEEP) * max)
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [runs, playing, visible, max])   // eslint-disable-line react-hooks/exhaustive-deps

  const best = useMemo(() => runs && Math.min(...runs.map((r) => waitedBy(r, 2, Infinity))), [runs])

  return (
    <DemoShell boxRef={box} title={tabs ?? <DemoTitle name="interactive.asm + cruncher.asm" detail="the same two processes under every policy" />}
               status={busy ? 'running six simulations…' : <>cycle <span className="text-fg">{Math.round(t).toLocaleString()}</span></>}
               controls={<>
                 <DemoButton label={playing ? 'Pause' : 'Play'} onClick={() => { if (!playing && t >= max) setT(0); setPlaying(!playing) }} icon={playing ? Pause : Play} disabled={!runs} />
                 <DemoButton label="Play from the start" onClick={() => { setT(0); setPlaying(true) }} icon={RotateCcw} disabled={!runs} />
               </>}
               open={appLink('scheduling')} failed={failed}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-3 py-2">
        <Choice label="Time slice" value={quantum} options={[50, 100, 200].map((v) => ({ value: v, label: String(v) }))} onChange={setQuantum} />
        <Choice label="CPU-bound nice" value={nice} options={[-5, 0, 5].map((v) => ({ value: v, label: v > 0 ? `+${v}` : String(v) }))} onChange={setNice} />
        <span className="flex items-center gap-3 text-2xs text-fg-3">
          {EX.files.map((f, i) => (
            <span key={f.name} className="flex items-center gap-1.5">
              <span className={cn('num font-semibold', TONE[pidTone(i + 1)].text)}>P{i + 1}</span>
              {i === 0 ? 'CPU-bound' : 'interactive: prints, then sleeps 350 cycles, six times'}
            </span>
          ))}
        </span>
      </div>

      <div className="overflow-x-auto scroll-thin">
        <table className="w-full min-w-[620px] text-xs">
          <thead>
            <tr className="text-left text-2xs text-fg-3">
              <th className="w-24 px-3 py-1.5 font-normal">Policy</th>
              <th className="px-1 py-1.5 font-normal">Who had the CPU (thin line: asleep)</th>
              <th className="w-24 px-3 py-1.5 text-right font-normal" title="Cycles the interactive process was ready but another one ran">P2 waited</th>
              <th className="w-24 px-3 py-1.5 text-right font-normal" title="When the interactive process finished">P2 done at</th>
            </tr>
          </thead>
          <tbody>
            {SCHEDULERS.map((s) => {
              const run = runs?.find((r) => r.id === s.id)
              const p2 = run?.procs.find((p) => p.pid === 2)
              const done = p2 && p2.sched.end >= 0 && t >= p2.sched.end
              const waited = run ? waitedBy(run, 2, t) : 0
              return (
                <tr key={s.id} className="border-t border-line-subtle">
                  <td className="px-3 py-1.5" title={s.label}><span className="text-fg">{s.short}</span></td>
                  <td className="px-1 py-1.5">{run ? <Lanes run={run} max={max} t={t} /> : <div className="h-7 rounded-sm bg-elevated" />}</td>
                  <td className={cn('num px-3 py-1.5 text-right', done && waited === best ? 'text-tgreen' : 'text-fg')}>{run ? Math.round(waited).toLocaleString() : ''}</td>
                  <td className="num px-3 py-1.5 text-right text-fg-2">{done ? p2!.sched.end.toLocaleString() : run ? '…' : ''}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="border-t border-line px-3 py-2 text-2xs leading-5 text-fg-3">
        All six are real runs of the simulator in this tab, on one time scale. FCFS makes the interactive process wait for the
        whole CPU-bound run; round-robin makes it wait a slice after every wake-up. CFS, MLFQ and EEVDF let it in almost at once,
        each for a different reason. Nice only matters to Priority, CFS and EEVDF.
      </p>
    </DemoShell>
  )
}

const LANE = 14

function Lanes({ run, max, t }: { run: Run; max: number; t: number }) {
  const x = (c: number) => (100 * Math.min(c, t)) / max
  const shown = (s: Segment) => s.from < t
  return (
    <svg viewBox={`0 0 100 ${2 * LANE}`} preserveAspectRatio="none" className="block h-7 w-full rounded-sm bg-elevated" role="img"
         aria-label={`${run.id}: finished at cycle ${run.cycles}`}>
      <line x1={0} x2={100} y1={LANE} y2={LANE} stroke="var(--border-subtle)" vectorEffect="non-scaling-stroke" />
      {run.asleep.filter(shown).map((s, i) => (
        <rect key={`s${i}`} x={x(s.from)} width={Math.max(0, x(s.to) - x(s.from))} y={(s.pid - 1) * LANE + LANE / 2 - 0.75} height={1.5}
              fill={`var(--tone-${pidTone(s.pid)})`} opacity={0.55} />
      ))}
      {run.segments.filter((s) => s.pid && shown(s)).map((s, i) => (
        <rect key={i} x={x(s.from)} width={Math.max(0.15, x(s.to) - x(s.from))} y={(s.pid - 1) * LANE + 3} height={LANE - 6}
              fill={`var(--tone-${pidTone(s.pid)})`} opacity={0.85} />
      ))}
      {t < max && <line x1={x(t)} x2={x(t)} y1={0} y2={2 * LANE} stroke="var(--color-fg-2)" strokeWidth={1} vectorEffect="non-scaling-stroke" opacity={0.7} />}
    </svg>
  )
}
