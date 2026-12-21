// Processes: every program in the editor runs as its own process. A table of their state and timing, a
// timeline of which one had the CPU (rebuilt from the kernel's events), and the scheduling policy.
import { useEffect, useMemo, useState } from 'react'
import * as Collapsible from '@radix-ui/react-collapsible'
import { ChevronRight, Cpu, MemoryStick, Plus, Binary, Users } from 'lucide-react'
import { MLFQ_BOOST, MLFQ_LEVELS, niceWeight, schedulerInfo, SCHEDULERS } from '../sim/schedulers'
import type { Options, ProcessState, Scheduler, SimEvent } from '../sim/types'
import { Button, cn, EmptyState, IconButton, Kpi, Pill, Section, Segmented, td, th, Tip } from '../ui/primitives'
import { pidTone, TONE } from '../ui/semantics'

interface Props {
  processes: ProcessState[]
  readyQueue: number[]
  events: SimEvent[]
  cycles: number
  idleCycles: number
  options: Pick<Options, 'scheduler' | 'quantum' | 'switchCycles' | 'virtualMemory' | 'tlbFlush'>
  contextSwitches: number
  shownPid: number
  programs: { name: string; nice: number }[]   // the editor tabs, which become processes 1, 2, ...
  canAdd: boolean
  onAdd: () => void
  onOpenExample: (id: string) => void
  onShow: (pid: number, page: 'pipeline' | 'memory') => void
  onNice: (index: number, nice: number) => void
  onScheduler: (s: Scheduler) => void
}

export interface Segment { pid: number; from: number; to: number }   // pid 0: the CPU idled

/**
 * Who had the CPU when. `first` runs from cycle 0; every context-switch event (logged with the incoming pid)
 * starts a new turn; an idle event starts an idle stretch, which the next wake-up ends (the process that
 * slept resumes unless a context switch at the same cycle says otherwise).
 */
export function schedule(events: SimEvent[], cycles: number, first = 1): Segment[] {
  const out: Segment[] = []
  let pid = first, from = 0, beforeIdle = first
  const turn = (next: number, at: number) => {
    if (at > from) out.push({ pid, from, to: at })
    pid = next
    from = at
  }
  for (const e of events) {
    if (e.kind === 'context-switch') turn(e.pid, e.cycle)
    else if (e.kind === 'idle') {
      beforeIdle = pid
      turn(0, e.cycle)
    } else if (e.kind === 'wake' && pid === 0) turn(beforeIdle, e.cycle)
  }
  if (cycles > from) out.push({ pid, from, to: cycles })
  return out
}

/** When each process slept: from its sleep event to its wake-up (or now). */
export function sleeps(events: SimEvent[], cycles: number): Segment[] {
  const out: Segment[] = []
  const since = new Map<number, number>()
  for (const e of events) {
    if (e.kind === 'sleep' && e.text !== 'yield') since.set(e.pid, e.cycle)
    else if (e.kind === 'wake' && since.has(e.pid)) {
      out.push({ pid: e.pid, from: since.get(e.pid)!, to: e.cycle })
      since.delete(e.pid)
    }
  }
  for (const [pid, from] of since) out.push({ pid, from, to: cycles })
  return out
}

/** The ready queue in the order the scheduler would pick from it. */
function pickOrder(queue: number[], procs: Map<number, ProcessState>, scheduler: Scheduler): number[] {
  const key = (pid: number): number[] => {
    const s = procs.get(pid)?.sched
    if (!s) return [0]
    switch (scheduler) {
      case 'priority': return [s.nice]
      case 'cfs': return [s.vruntime]
      case 'mlfq': return [s.level ?? 0]
      case 'eevdf': return (s.lag ?? 0) >= 0 ? [0, s.deadline ?? 0] : [1, s.vruntime]   // eligible ones first
      default: return [0]
    }
  }
  const compare = (a: number[], b: number[]) => a.reduce((r, v, i) => r || v - (b[i] ?? 0), 0)
  return queue.map((pid, i) => ({ pid, i, k: key(pid) })).sort((a, b) => compare(a.k, b.k) || a.i - b.i).map((x) => x.pid)
}

/** MLFQ queue changes: moves down (per process) and boosts (everyone). */
function levelChanges(events: SimEvent[]) {
  return {
    down: events.filter((e) => e.kind === 'level' && e.text.startsWith('moved down')),
    boosts: events.filter((e) => e.kind === 'level' && e.text.startsWith('priority boost')),
  }
}

const decimal = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })

const fmt = (n: number) => (n < 0 ? '–' : Math.round(n).toLocaleString())
const average = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)

export function ProcessesView(p: Props) {
  const { processes, events, cycles, options } = p
  const info = schedulerInfo(options.scheduler)
  const first = processes.find((x) => x.sched.firstRun === 0)?.pid ?? 1
  const segments = useMemo(() => schedule(events, cycles, first), [events, cycles, first])
  const asleep = useMemo(() => sleeps(events, cycles), [events, cycles])
  const byPid = useMemo(() => new Map(processes.map((x) => [x.pid, x])), [processes])
  const started = processes.length > 0
  const multi = Math.max(processes.length, p.programs.length) > 1

  if (!started && p.programs.length < 2)
    return (
      <div className="flex h-full items-center justify-center rounded-md border border-line bg-surface">
        <EmptyState icon={Users} title="One program"
                    action={<div className="flex flex-wrap justify-center gap-2">
                      <Button icon={Plus} onClick={p.onAdd} disabled={!p.canAdd}>Add a process</Button>
                      <Button onClick={() => p.onOpenExample('scheduling')}>Open Interactive vs CPU-bound</Button>
                    </div>}>
          Each editor tab runs as its own process. Add a program with + above the editor, or open an example with two,
          then step or run to watch them share the CPU.
        </EmptyState>
      </div>
    )

  const live = processes.filter((x) => x.state !== 'terminated').length
  const finished = processes.filter((x) => x.sched.end >= 0)
  const totalWeight = p.programs.reduce((a, f) => a + niceWeight(f.nice), 0)
  const order = pickOrder(p.readyQueue, byPid, options.scheduler)
  const sched = options.scheduler
  const weighted = sched === 'cfs' || sched === 'eevdf'
  const orderNote = { rr: '', fcfs: '', priority: 'lowest nice first', cfs: 'smallest vruntime first', mlfq: 'highest queue first',
                      eevdf: 'earliest deadline among the eligible (lag ≥ 0) first' }[sched]

  return (
    <div className="flex min-h-0 flex-col gap-2 md:h-full">
      <div className="grid shrink-0 grid-cols-2 gap-2 lg:grid-cols-4">
        <Kpi label="Processes" value={started ? processes.length : p.programs.length}
             sub={!started ? 'not started' : live ? `${live} still running` : 'all finished'} />
        <Kpi label="Average waiting" value={started ? fmt(average(processes.map((x) => x.sched.waitCycles))) : '–'}
             sub={finished.length && finished.length === processes.length
               ? `turnaround ${fmt(average(finished.map((x) => x.sched.end)))}`
               : 'cycles ready, not running'} />
        <Kpi label="Context switches" value={p.contextSwitches.toLocaleString()}
             sub={p.contextSwitches ? `one every ${fmt(Math.round(cycles / p.contextSwitches))} cycles` : undefined} />
        <Kpi label={info.slice} value={options.quantum.toLocaleString()} sub={info.sliceHint} />
      </div>

      <Section title="Processes" className="shrink-0" bodyClassName="overflow-x-auto"
               actions={<Segmented label="Scheduler" value={options.scheduler} onChange={p.onScheduler}
                                   options={SCHEDULERS.map((s) => ({ value: s.id, label: s.short }))} />}>
        <table className="w-full text-xs">
          <thead>
            <tr>
              <th rowSpan={2} className={th}>Process</th>
              <th rowSpan={2} className={th} title="-20 (favoured) to 19; used by the priority, CFS and EEVDF schedulers">Nice</th>
              <th rowSpan={2} className={th}>State</th>
              {sched === 'mlfq' && <th rowSpan={2} className={th} title="Queue 0 is the top. Instructions used of the queue's allotment">Queue</th>}
              <th rowSpan={2} className={cn(th, 'text-right')}>Instructions</th>
              <th rowSpan={2} className={cn(th, 'text-right')} title="Cycles in which this process held the CPU, including stalls and switch costs">CPU</th>
              {weighted && <th rowSpan={2} className={cn(th, 'text-right')} title={(sched === 'cfs' ? 'Instructions run × 1024 / weight. The smallest runs next' : 'Instructions run × 1024 / weight') + '. Hover a value for its fair share'}>vruntime</th>}
              {sched === 'eevdf' && <th rowSpan={2} className={cn(th, 'text-right')} title="Average vruntime minus its own: CPU time it is owed (positive) or ahead by. Eligible at 0 or more">Lag</th>}
              {sched === 'eevdf' && <th rowSpan={2} className={cn(th, 'text-right')} title="vruntime + request × 1024 / weight. The eligible process with the earliest one runs">Deadline</th>}
              <th colSpan={3} className={cn(th, 'text-center')}>Timing (cycles)</th>
              {options.virtualMemory && <th rowSpan={2} className={cn(th, 'text-right')}>Page faults</th>}
              <th rowSpan={2} className={cn(th, 'sticky right-0 bg-surface')}><span className="sr-only">Show</span></th>
            </tr>
            <tr>
              <th className={cn(th, 'text-right')} title="Cycles ready to run but waiting for the CPU">Waiting</th>
              <th className={cn(th, 'text-right')} title="Cycle it first got the CPU (all processes arrive at cycle 0)">Response</th>
              <th className={cn(th, 'text-right')} title="Cycle it exited (all processes arrive at cycle 0)">Turnaround</th>
            </tr>
          </thead>
          <tbody>
            {p.programs.map((f, i) => {
              const pid = i + 1
              const x = byPid.get(pid)
              const s = x?.sched
              return (
                <tr key={pid} className={cn(pid === p.shownPid && multi && started && 'bg-hover')}>
                  <td className={td}>
                    <span className="flex items-center gap-2">
                      <Pill tone={pidTone(pid)}>P{pid}</Pill>
                      <span className="num truncate text-fg">{x?.name ?? f.name}</span>
                    </span>
                  </td>
                  <td className={td}>
                    <NiceInput value={f.nice} onChange={(v) => p.onNice(i, v)} label={`Nice value of P${pid}`}
                               muted={!info.usesNice} />
                  </td>
                  <td className={td}>{x ? <StateCell proc={x} /> : <span className="text-fg-2">not started</span>}</td>
                  {sched === 'mlfq' && (
                    <td className={td}>
                      {s && x?.state !== 'terminated' && (
                        <span className="flex items-center gap-2">
                          <Pill tone={(s.level ?? 0) === 0 ? 'blue' : (s.level ?? 0) === 1 ? 'purple' : 'slate'}>Q{s.level ?? 0}</Pill>
                          <span className="num text-fg-2">{(s.used ?? 0).toLocaleString()} / {(options.quantum * 2 ** (s.level ?? 0)).toLocaleString()}</span>
                        </span>
                      )}
                    </td>
                  )}
                  <td className={cn(td, 'num text-right')}>{x ? x.instructions.toLocaleString() : ''}</td>
                  <td className={cn(td, 'num text-right')}>
                    {s && <>{s.runCycles.toLocaleString()} <span className="text-fg-2">{cycles ? `${((100 * s.runCycles) / cycles).toFixed(0)}%` : ''}</span></>}
                  </td>
                  {weighted && (
                    <td className={cn(td, 'num text-right')}>
                      <Tip content={<>Fair share <span className="num">{((100 * niceWeight(f.nice)) / totalWeight).toFixed(0)}%</span>: weight {niceWeight(f.nice)} of {totalWeight}</>}>
                        <span tabIndex={0} className="underline decoration-line-strong decoration-dotted underline-offset-2">{s ? decimal(s.vruntime) : '–'}</span>
                      </Tip>
                    </td>
                  )}
                  {sched === 'eevdf' && (
                    <td className={cn(td, 'num text-right', s && x?.state !== 'terminated' && ((s.lag ?? 0) >= 0 ? 'text-tgreen' : 'text-fg-2'))}
                        title={s && x?.state !== 'terminated' ? ((s.lag ?? 0) >= 0 ? 'eligible' : 'not eligible: it has had more than its share') : undefined}>
                      {s && x?.state !== 'terminated' ? `${(s.lag ?? 0) > 0 ? '+' : ''}${decimal(s.lag ?? 0)}` : ''}
                    </td>
                  )}
                  {sched === 'eevdf' && <td className={cn(td, 'num text-right')}>{s && x?.state !== 'terminated' ? decimal(s.deadline ?? 0) : ''}</td>}
                  <td className={cn(td, 'num text-right')}>{s ? fmt(s.waitCycles) : ''}</td>
                  <td className={cn(td, 'num text-right')}>{s ? fmt(s.firstRun) : ''}</td>
                  <td className={cn(td, 'num text-right')}>{s ? fmt(s.end) : ''}</td>
                  {options.virtualMemory && <td className={cn(td, 'num text-right')}>{x ? (x.vm?.pageFaults ?? 0).toLocaleString() : ''}</td>}
                  <td className={cn(td, 'sticky right-0 text-right', pid === p.shownPid && multi && started ? 'bg-hover' : 'bg-surface')}>
                    {x && (
                      <span className="inline-flex gap-0.5">
                        <IconButton icon={Binary} size="sm" label={`Show P${pid}'s registers`} onClick={() => p.onShow(pid, 'pipeline')} />
                        <IconButton icon={MemoryStick} size="sm" label={`Show P${pid}'s memory`} onClick={() => p.onShow(pid, 'memory')} />
                      </span>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {started && live > 1 && (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line-subtle px-2 py-1.5 text-2xs text-fg-2">
            <span>Ready, next to run first:</span>
            {order.length
              ? order.map((pid, i) => (
                <span key={pid} className="flex items-center gap-2">
                  {i > 0 && <span aria-hidden>→</span>}
                  <span className={cn('num font-semibold', TONE[pidTone(pid)].text)}>P{pid}</span>
                </span>
              ))
              : <span>none (the others are asleep)</span>}
            {orderNote && order.length > 0 && <span>· {orderNote}</span>}
          </p>
        )}
      </Section>

      <Section title="Schedule" className="min-h-[220px] md:min-h-0 md:flex-1" bodyClassName="overflow-auto"
               actions={started && <span className="num text-2xs text-fg-2">{segments.filter((s) => s.pid).length.toLocaleString()} turns · {cycles.toLocaleString()} cycles</span>}>
        <div className="p-3">
          {started ? <Timeline processes={processes} segments={segments} asleep={asleep} events={events} cycles={cycles} /> : (
            <EmptyState icon={Cpu} title="Not started">
              Step or run to start the {p.programs.length} processes. Switching the scheduler or a nice value restarts them.
            </EmptyState>
          )}
        </div>
        <Explain {...p} />
      </Section>
    </div>
  )
}

function NiceInput({ value, onChange, label, muted }: { value: number; onChange: (v: number) => void; label: string; muted: boolean }) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = () => {
    const v = Math.round(Number(text))
    if (Number.isFinite(v) && text.trim() !== '') onChange(Math.min(19, Math.max(-20, v)))
    else setText(String(value))
  }
  return (
    <input type="number" min={-20} max={19} step={1} value={text} aria-label={label}
           title={muted ? 'Only the priority, CFS and EEVDF schedulers use nice values' : '-20 (favoured) to 19'}
           className={cn('control num h-6 w-12 px-1.5 text-right', muted && 'opacity-50')}
           onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
  )
}

function StateCell({ proc }: { proc: ProcessState }) {
  if (proc.state === 'running') return <Pill tone="blue">running</Pill>
  if (proc.state === 'ready') return <Pill>ready</Pill>
  if (proc.state === 'sleeping')
    return <span className="flex items-center gap-2"><Pill tone="teal">sleeping</Pill>{proc.sched.wakeAt !== undefined && <span className="num text-fg-2">until {proc.sched.wakeAt.toLocaleString()}</span>}</span>
  if (proc.reason === 'exit') return <span className="flex items-center gap-2"><Pill tone="green">exited</Pill><span className="num text-fg-2">code {proc.exitCode}</span></span>
  return <span className="flex min-w-0 items-center gap-2"><Pill tone="red">killed</Pill><span className="truncate text-fg-2" title={proc.reason}>{proc.reason}</span></span>
}

/** 1, 2, 5 x 10^k: about six labelled ticks across the run. */
function ticks(max: number): number[] {
  if (max <= 0) return [0]
  const raw = max / 6
  const p = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? p * 10
  const out: number[] = []
  for (let v = 0; v <= max; v += step) out.push(v)
  return out
}

const LANE = 22

function Timeline({ processes, segments, asleep, events, cycles }:
  { processes: ProcessState[]; segments: Segment[]; asleep: Segment[]; events: SimEvent[]; cycles: number }) {
  const total = Math.max(cycles, 1)
  const x = (c: number) => (100 * c) / total
  const ends = events.filter((e) => e.kind === 'exit' || e.kind === 'kill')
  const lane = new Map(processes.map((p, i) => [p.pid, i]))
  const height = processes.length * LANE
  const idle = segments.filter((s) => s.pid === 0)
  const { down, boosts } = useMemo(() => levelChanges(events), [events])
  return (
    <div className="flex gap-2">
      <div className="w-28 shrink-0 pt-px sm:w-36" aria-hidden>
        {processes.map((p) => (
          <div key={p.pid} className="flex items-center gap-1.5 truncate text-2xs" style={{ height: LANE }}>
            <span className={cn('num font-semibold', TONE[pidTone(p.pid)].text)}>P{p.pid}</span>
            <span className="num truncate text-fg-2">{p.name}</span>
          </div>
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <div className="relative rounded-sm bg-elevated" style={{ height }}>
          <svg className="absolute inset-0 size-full" viewBox={`0 0 100 ${height}`} preserveAspectRatio="none"
               role="img" aria-label={`Schedule: ${segments.length} turns over ${cycles} cycles`}>
            {idle.map((s, i) => (
              <rect key={`i${i}`} x={x(s.from)} width={Math.max(x(s.to) - x(s.from), 0.15)} y={0} height={height} fill="var(--border-subtle)" opacity={0.6}>
                <title>{`CPU idle: cycles ${s.from.toLocaleString()}–${s.to.toLocaleString()} (${(s.to - s.from).toLocaleString()})`}</title>
              </rect>
            ))}
            {processes.slice(1).map((_, i) => (
              <line key={i} x1={0} x2={100} y1={(i + 1) * LANE} y2={(i + 1) * LANE} stroke="var(--border-subtle)" vectorEffect="non-scaling-stroke" />
            ))}
            {asleep.map((s, i) => (
              <rect key={`s${i}`} x={x(s.from)} width={Math.max(x(s.to) - x(s.from), 0.15)} y={(lane.get(s.pid) ?? 0) * LANE + LANE / 2 - 1} height={2}
                    fill={`var(--tone-${pidTone(s.pid)})`} opacity={0.55}>
                <title>{`P${s.pid} asleep: cycles ${s.from.toLocaleString()}–${s.to.toLocaleString()}`}</title>
              </rect>
            ))}
            {segments.filter((s) => s.pid).map((s, i) => {
              const row = lane.get(s.pid) ?? 0
              return (
                <rect key={i} x={x(s.from)} width={Math.max(x(s.to) - x(s.from), 0.15)} y={row * LANE + 4} height={LANE - 8}
                      fill={`var(--tone-${pidTone(s.pid)})`} opacity={0.85}>
                  <title>{`P${s.pid}: cycles ${s.from.toLocaleString()}–${s.to.toLocaleString()} (${(s.to - s.from).toLocaleString()})`}</title>
                </rect>
              )
            })}
          </svg>
          {ends.map((e, i) => (
            <span key={i} title={`P${e.pid} ${e.kind === 'exit' ? 'exited' : 'was killed'} at cycle ${e.cycle.toLocaleString()}`}
                  className={cn('absolute -ml-px w-0.5 rounded-full', e.kind === 'exit' ? 'bg-tgreen' : 'bg-tred')}
                  style={{ left: `${Math.min(x(e.cycle), 100)}%`, top: (lane.get(e.pid) ?? 0) * LANE + 1, height: LANE - 2 }} />
          ))}
          {boosts.map((e, i) => (
            <span key={`b${i}`} title={`Priority boost at cycle ${e.cycle.toLocaleString()}: every process back to queue 0`}
                  className="absolute top-0 -ml-px h-full border-l border-dashed"
                  style={{ left: `${Math.min(x(e.cycle), 100)}%`, borderColor: 'var(--tone-amber)' }} />
          ))}
          {down.map((e, i) => (
            <span key={`d${i}`} title={`P${e.pid} at cycle ${e.cycle.toLocaleString()}: ${e.text}`}
                  className="absolute h-1.5 w-2 -translate-x-1/2"
                  style={{ left: `${Math.min(x(e.cycle), 100)}%`, top: (lane.get(e.pid) ?? 0) * LANE + LANE - 6,
                           background: 'var(--tone-amber)', clipPath: 'polygon(0 0, 100% 0, 50% 100%)' }} />
          ))}
        </div>
        <div className="relative mt-1 h-4">
          {ticks(cycles).map((t) => (
            <span key={t} className="num absolute -translate-x-1/2 text-[10px] text-fg-2 first:translate-x-0" style={{ left: `${x(t)}%` }}>
              {t.toLocaleString()}
            </span>
          ))}
        </div>
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-2xs text-fg-2">
          <span className="flex items-center gap-1.5">
            <span className="flex h-2.5 w-4 overflow-hidden rounded-sm opacity-85">
              {processes.slice(0, 4).map((q) => <span key={q.pid} className="h-full flex-1" style={{ background: `var(--tone-${pidTone(q.pid)})` }} />)}
            </span>holds the CPU
          </span>
          {asleep.length > 0 && (
            <span className="flex items-center gap-1.5">
              <span className="flex h-0.5 w-4 overflow-hidden rounded-full opacity-55">
                {processes.slice(0, 4).map((q) => <span key={q.pid} className="h-full flex-1" style={{ background: `var(--tone-${pidTone(q.pid)})` }} />)}
              </span>asleep
            </span>
          )}
          {idle.length > 0 && <span className="flex items-center gap-1.5"><span className="h-3 w-4 rounded-sm bg-line-subtle" />CPU idle</span>}
          <span className="flex items-center gap-1.5"><span className="h-3 w-0.5 rounded-full bg-tgreen" />exit</span>
          <span className="flex items-center gap-1.5"><span className="h-3 w-0.5 rounded-full bg-tred" />killed</span>
          {down.length > 0 && (
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-2" style={{ background: 'var(--tone-amber)', clipPath: 'polygon(0 0, 100% 0, 50% 100%)' }} />moved down a queue
            </span>
          )}
          {boosts.length > 0 && <span className="flex items-center gap-1.5"><span className="h-3 border-l border-dashed" style={{ borderColor: 'var(--tone-amber)' }} />priority boost</span>}
          <span>hover a bar for its cycles</span>
        </div>
      </div>
    </div>
  )
}

const EXPLAIN_SEEN = 'rvsim.schedulerHelpSeen'

function Explain({ options }: Props) {
  const { quantum, switchCycles, virtualMemory, tlbFlush, scheduler } = options
  const policy = {
    rr: <>
      <span className="text-fg">Round-robin.</span> A process keeps the CPU until it has retired {quantum.toLocaleString()} instructions
      (the time slice), exits, sleeps or is killed; then it goes to the back of the ready queue and the one at the front runs.
      A process that wakes up joins the back too, so it may wait up to a full slice for each process ahead of it.
    </>,
    fcfs: <>
      <span className="text-fg">First-come, first-served.</span> Processes run in the order they became ready, each until it exits
      or sleeps. Nothing is preempted, so one long process makes every process behind it wait (the convoy effect), however
      little work they have. The time slice is not used.
    </>,
    priority: <>
      <span className="text-fg">Priority.</span> The ready process with the lowest nice value runs, and a better one that wakes up
      takes the CPU at once. Processes with the same nice value take turns every {quantum.toLocaleString()} instructions. A
      worse one runs only while every better one is asleep or has exited, so it can starve.
    </>,
    cfs: <>
      <span className="text-fg">Completely Fair Scheduler</span> (Linux 2.6.23 to 6.5). Each process has a virtual runtime: the
      instructions it has run × 1024 / its weight. The one with the smallest runs next (Linux keeps them sorted in a
      red-black tree). Nice 0 has weight 1024 and each nice step changes it by about 1.25×, so nice 5 against nice 0 gets
      335 / (335 + 1024) ≈ 25% of the CPU. Every runnable process should run once per target latency
      ({quantum.toLocaleString()} instructions), for a slice in proportion to its weight but at
      least {Math.max(1, Math.floor(quantum / 8)).toLocaleString()}. A process that wakes from a sleep is placed at most half
      a latency behind the others: it gets the CPU quickly but cannot take it over.
    </>,
    mlfq: <>
      <span className="text-fg">Multi-level feedback queue</span> (the rules from Operating Systems: Three Easy Pieces). There
      are {MLFQ_LEVELS} round-robin queues; queue 0 is served first, and a process that becomes ready in a higher queue
      preempts a lower one at once. Every process starts in queue 0. Once it has used its queue's allotment
      ({quantum.toLocaleString()} instructions in queue 0, {(quantum * 2).toLocaleString()} in queue 1,
      {' '}{(quantum * 4).toLocaleString()} in queue 2) it moves down one. The allotment keeps counting across sleeps, so
      a program cannot stay on top by sleeping just before it runs out; short bursts between sleeps keep an interactive
      process in queue 0 for a long time. Nobody knows in advance how long a process will run; the queues work it out from
      what it has done. Every {(quantum * MLFQ_BOOST).toLocaleString()} instructions, every process goes back to queue 0
      (the priority boost), so CPU-bound ones cannot starve. Nice values are not used.
    </>,
    eevdf: <>
      <span className="text-fg">Earliest Eligible Virtual Deadline First</span> (Linux 6.6 onward, replacing CFS). Virtual
      runtime grows as under CFS. A process's lag is the weighted average vruntime minus its own: positive when it has had
      less than its fair share. Only processes with lag ≥ 0 are eligible. Each asks for {quantum.toLocaleString()} instructions
      at a time, which gives it a virtual deadline of vruntime + {quantum.toLocaleString()} × 1024 / weight. The eligible
      process with the earliest deadline runs, and the choice is made again when the running one reaches its deadline or
      another wakes up. Weight still sets the share of the CPU, but a lower nice value also means an earlier deadline, so
      a favoured process gets the CPU sooner, not only for longer. A sleeper keeps its lag: it neither loses its place nor
      builds up credit by sleeping.
    </>,
  }[scheduler]
  // open the first time it is seen, collapsed after that
  const [open, setOpen] = useState(() => !localStorage.getItem(EXPLAIN_SEEN))
  useEffect(() => localStorage.setItem(EXPLAIN_SEEN, '1'), [])
  return (
    <Collapsible.Root open={open} onOpenChange={setOpen} className="border-t border-line-subtle">
      <Collapsible.Trigger className="group flex h-9 w-full items-center gap-1.5 px-3 text-xs font-medium text-fg-2 hover:text-fg">
        <ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" aria-hidden />
        How {schedulerInfo(scheduler).short} works
      </Collapsible.Trigger>
      <Collapsible.Content className="max-w-[68ch] space-y-2 px-3 pb-3 text-xs leading-[1.6] text-fg-2">
      <p>{policy}</p>
      <p>
        <span className="text-fg">Sleeping.</span> A program gives up the CPU with <span className="num text-fg">ecall</span> 32:
        sleep for <span className="num text-fg">a0</span> cycles, or yield with <span className="num text-fg">a0</span> = 0. When every
        live process is asleep the CPU idles. Time slices count instructions rather than cycles, so stalls and misses do not
        change the schedule; sleeps do, because they are measured in cycles.
      </p>
      <p>
        <span className="text-fg">A context switch</span> saves the registers and PC, flushes the pipeline and resets the branch
        predictor (every process's code starts at address 0, so old predictions would be wrong).{' '}
        {virtualMemory
          ? <>With virtual memory it also costs {switchCycles} cycles{tlbFlush ? ' and flushes the TLB (the TLB flush setting is on)' : '; TLB entries survive it because they are tagged with the pid'}.</>
          : <>On ideal memory it costs nothing beyond the pipeline refill; turn on virtual memory to charge a switch cost and watch the processes compete for frames.</>}
      </p>
      <p>
        <span className="text-fg">Waiting, response and turnaround.</span> Every process arrives at cycle 0. Waiting counts the cycles
        it was ready but another process had the CPU; response is when it first ran; turnaround is when it exited.
      </p>
      </Collapsible.Content>
    </Collapsible.Root>
  )
}
