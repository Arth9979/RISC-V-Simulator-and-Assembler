// Processes: every program in the editor runs as its own process. A table of their state and timing, a
// timeline of which one had the CPU (rebuilt from the kernel's events), and the scheduling policy.
import { useEffect, useMemo, useState } from 'react'
import { Cpu, Plus, Users } from 'lucide-react'
import { niceWeight, schedulerInfo, SCHEDULERS } from '../sim/schedulers'
import type { Options, ProcessState, Scheduler, SimEvent } from '../sim/types'
import { Button, cn, EmptyState, Kpi, Pill, Section, Segmented, td, th } from '../ui/primitives'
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

interface Segment { pid: number; from: number; to: number }   // pid 0: the CPU idled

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
function sleeps(events: SimEvent[], cycles: number): Segment[] {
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
  const key = (pid: number) => {
    const s = procs.get(pid)?.sched
    return scheduler === 'priority' ? s?.nice ?? 0 : scheduler === 'cfs' ? s?.vruntime ?? 0 : 0
  }
  return queue.map((pid, i) => ({ pid, i })).sort((a, b) => key(a.pid) - key(b.pid) || a.i - b.i).map((x) => x.pid)
}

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
  const sliceText = options.scheduler === 'fcfs' ? 'unused: no preemption' : options.scheduler === 'cfs' ? 'shared out by weight' : 'instructions per turn'

  return (
    <div className="flex min-h-0 flex-col gap-2 md:h-full">
      <div className="grid shrink-0 grid-cols-2 gap-2 lg:grid-cols-4">
        <Kpi label="Processes" value={started ? processes.length : p.programs.length}
             sub={!started ? 'not started' : live ? `${live} still running` : 'all finished'} />
        <Kpi label="Average waiting" value={started ? fmt(average(processes.map((x) => x.sched.waitCycles))) : '–'}
             sub={finished.length && finished.length === processes.length
               ? `turnaround ${fmt(average(finished.map((x) => x.sched.end)))}`
               : 'cycles ready, not running'} />
        <Kpi label="Context switches" value={p.contextSwitches.toLocaleString()} tone={p.contextSwitches ? 'purple' : undefined}
             sub={p.idleCycles ? `CPU idle ${p.idleCycles.toLocaleString()} cycles` : 'no idle time'} />
        <Kpi label={options.scheduler === 'cfs' ? 'Target latency' : 'Time slice'} value={options.quantum.toLocaleString()} sub={sliceText} />
      </div>

      <Section title="Processes" className="shrink-0" bodyClassName="overflow-x-auto scroll-thin"
               actions={<Segmented label="Scheduler" value={options.scheduler} onChange={p.onScheduler}
                                   options={SCHEDULERS.map((s) => ({ value: s.id, label: s.short }))} />}>
        <table className="w-full min-w-[820px] text-xs">
          <thead>
            <tr>
              <th className={th}>Process</th>
              <th className={th} title="-20 (favoured) to 19; used by the priority and CFS schedulers">Nice</th>
              <th className={th}>State</th>
              <th className={cn(th, 'text-right')}>Instructions</th>
              <th className={cn(th, 'text-right')} title="Cycles in which this process held the CPU, including stalls and switch costs">CPU</th>
              {options.scheduler === 'cfs' && <th className={cn(th, 'text-right')} title="Its weight over the total: the share CFS aims for while all of them are runnable">Fair share</th>}
              {options.scheduler === 'cfs' && <th className={cn(th, 'text-right')} title="Instructions run × 1024 / weight. The smallest runs next">vruntime</th>}
              <th className={cn(th, 'text-right')} title="Cycles ready to run but waiting for the CPU">Waiting</th>
              <th className={cn(th, 'text-right')} title="Cycle it first got the CPU (all processes arrive at cycle 0)">Response</th>
              <th className={cn(th, 'text-right')} title="Cycle it exited (all processes arrive at cycle 0)">Turnaround</th>
              {options.virtualMemory && <th className={cn(th, 'text-right')}>Page faults</th>}
              <th className={th}><span className="sr-only">Show</span></th>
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
                  <td className={td}>{x ? <StateCell proc={x} /> : <span className="text-fg-3">not started</span>}</td>
                  <td className={cn(td, 'num text-right')}>{x ? x.instructions.toLocaleString() : ''}</td>
                  <td className={cn(td, 'num text-right')}>
                    {s && <>{s.runCycles.toLocaleString()} <span className="text-fg-3">{cycles ? `${((100 * s.runCycles) / cycles).toFixed(0)}%` : ''}</span></>}
                  </td>
                  {options.scheduler === 'cfs' && (
                    <td className={cn(td, 'num text-right text-fg-2')} title={`weight ${niceWeight(f.nice)} of ${totalWeight}`}>
                      {((100 * niceWeight(f.nice)) / totalWeight).toFixed(0)}%
                    </td>
                  )}
                  {options.scheduler === 'cfs' && <td className={cn(td, 'num text-right')}>{s ? s.vruntime.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : ''}</td>}
                  <td className={cn(td, 'num text-right')}>{s ? fmt(s.waitCycles) : ''}</td>
                  <td className={cn(td, 'num text-right')}>{s ? fmt(s.firstRun) : ''}</td>
                  <td className={cn(td, 'num text-right')}>{s ? fmt(s.end) : ''}</td>
                  {options.virtualMemory && <td className={cn(td, 'num text-right')}>{x ? (x.vm?.pageFaults ?? 0).toLocaleString() : ''}</td>}
                  <td className={cn(td, 'text-right')}>
                    {x && (
                      <span className="inline-flex gap-1">
                        <Button size="sm" variant="ghost" onClick={() => p.onShow(pid, 'pipeline')}>Registers</Button>
                        <Button size="sm" variant="ghost" onClick={() => p.onShow(pid, 'memory')}>Memory</Button>
                      </span>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {started && live > 1 && (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line-subtle px-2 py-1.5 text-2xs text-fg-3">
            <span>Ready, next to run first:</span>
            {order.length
              ? order.map((pid, i) => (
                <span key={pid} className="flex items-center gap-2">
                  {i > 0 && <span aria-hidden>→</span>}
                  <span className={cn('num font-semibold', TONE[pidTone(pid)].text)}>P{pid}</span>
                </span>
              ))
              : <span>none (the others are asleep)</span>}
            {options.scheduler === 'cfs' && order.length > 0 && <span>· smallest vruntime first</span>}
            {options.scheduler === 'priority' && order.length > 0 && <span>· lowest nice first</span>}
          </p>
        )}
      </Section>

      <Section title="Schedule" className="min-h-[220px] md:min-h-0 md:flex-1" bodyClassName="overflow-auto scroll-thin"
               actions={started && <span className="num text-2xs text-fg-3">{segments.filter((s) => s.pid).length.toLocaleString()} turns · {cycles.toLocaleString()} cycles</span>}>
        {started ? (
          <div className="space-y-4 p-3">
            <Timeline processes={processes} segments={segments} asleep={asleep} events={events} cycles={cycles} />
            <Explain {...p} />
          </div>
        ) : (
          <div className="space-y-4 p-3">
            <EmptyState icon={Cpu} title="Not started">
              Step or run to start the {p.programs.length} processes. Switching the scheduler or a nice value restarts them.
            </EmptyState>
            <Explain {...p} />
          </div>
        )}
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
           title={muted ? 'Only the priority and CFS schedulers use nice values' : '-20 (favoured) to 19'}
           className={cn('control num h-6 w-14 text-right', muted && 'opacity-50')}
           onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
  )
}

function StateCell({ proc }: { proc: ProcessState }) {
  if (proc.state === 'running') return <Pill tone="blue">running</Pill>
  if (proc.state === 'ready') return <Pill>ready</Pill>
  if (proc.state === 'sleeping')
    return <span className="flex items-center gap-2"><Pill tone="teal">sleeping</Pill>{proc.sched.wakeAt !== undefined && <span className="num text-fg-3">until {proc.sched.wakeAt.toLocaleString()}</span>}</span>
  if (proc.reason === 'exit') return <span className="flex items-center gap-2"><Pill tone="green">exited</Pill><span className="num text-fg-3">code {proc.exitCode}</span></span>
  return <span className="flex min-w-0 items-center gap-2"><Pill tone="red">killed</Pill><span className="truncate text-fg-3" title={proc.reason}>{proc.reason}</span></span>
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
        </div>
        <div className="relative mt-1 h-4">
          {ticks(cycles).map((t) => (
            <span key={t} className="num absolute -translate-x-1/2 text-[10px] text-fg-3 first:translate-x-0" style={{ left: `${x(t)}%` }}>
              {t.toLocaleString()}
            </span>
          ))}
        </div>
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-2xs text-fg-3">
          <span className="flex items-center gap-1.5"><span className="h-2.5 w-4 rounded-sm bg-fg-3/60" />holds the CPU</span>
          {asleep.length > 0 && <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded-full bg-fg-3/60" />asleep</span>}
          {idle.length > 0 && <span className="flex items-center gap-1.5"><span className="h-3 w-4 rounded-sm bg-line-subtle" />CPU idle</span>}
          <span className="flex items-center gap-1.5"><span className="h-3 w-0.5 rounded-full bg-tgreen" />exit</span>
          <span className="flex items-center gap-1.5"><span className="h-3 w-0.5 rounded-full bg-tred" />killed</span>
          <span>hover a bar for its cycles</span>
        </div>
      </div>
    </div>
  )
}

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
  }[scheduler]
  return (
    <div className="max-w-3xl space-y-2 border-t border-line-subtle pt-3 text-xs leading-5 text-fg-2">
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
    </div>
  )
}
