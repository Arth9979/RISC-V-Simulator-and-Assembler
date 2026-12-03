// Processes: every program in the editor runs as its own process. A table of their state and a timeline
// of which one had the CPU, rebuilt from the kernel's context-switch events.
import { useMemo } from 'react'
import { Cpu, Plus, Users } from 'lucide-react'
import { shortHex } from '../format'
import type { ProcessState, SimEvent } from '../sim/types'
import { Button, cn, EmptyState, Kpi, Pill, Section, td, th } from '../ui/primitives'
import { pidTone, TONE } from '../ui/semantics'

interface Props {
  processes: ProcessState[]
  events: SimEvent[]
  cycles: number
  quantum: number
  switchCycles: number
  virtualMemory: boolean
  tlbFlush: boolean
  contextSwitches: number
  shownPid: number
  programs: string[]              // file names, before the first step
  canAdd: boolean
  onAdd: () => void
  onOpenExample: () => void
  onShow: (pid: number, page: 'pipeline' | 'memory') => void
}

interface Segment { pid: number; from: number; to: number }

/** Who had the CPU when: process 1 starts; every context-switch event (logged with the incoming pid) starts a new segment. */
export function schedule(events: SimEvent[], cycles: number): Segment[] {
  const out: Segment[] = []
  let pid = 1, from = 0
  for (const e of events) {
    if (e.kind !== 'context-switch') continue
    if (e.cycle > from) out.push({ pid, from, to: e.cycle })
    pid = e.pid
    from = e.cycle
  }
  if (cycles > from) out.push({ pid, from, to: cycles })
  return out
}

export function ProcessesView(p: Props) {
  const { processes, events, cycles } = p
  const segments = useMemo(() => schedule(events, cycles), [events, cycles])
  const cpu = useMemo(() => {
    const m = new Map<number, number>()
    for (const s of segments) m.set(s.pid, (m.get(s.pid) ?? 0) + s.to - s.from)
    return m
  }, [segments])

  if (!processes.length)
    return (
      <div className="flex h-full items-center justify-center rounded-md border border-line bg-surface">
        <EmptyState icon={Users} title="Not started"
                    action={p.programs.length < 2 && <Button icon={Plus} onClick={p.onOpenExample}>Open the Two processes example</Button>}>
          {p.programs.length > 1
            ? <>Each editor tab runs as its own process: {p.programs.map((n, i) => `P${i + 1} ${n}`).join(', ')}. Step or run to start them.</>
            : <>Each editor tab runs as its own process. Add a program with + above the editor, then step or run.</>}
        </EmptyState>
      </div>
    )

  const live = processes.filter((x) => x.state !== 'terminated').length
  const multi = processes.length > 1
  return (
    <div className="flex min-h-0 flex-col gap-2 md:h-full">
      <div className="grid shrink-0 grid-cols-2 gap-2 lg:grid-cols-4">
        <Kpi label="Processes" value={processes.length} sub={live ? `${live} still running` : 'all finished'} />
        <Kpi label="Context switches" value={p.contextSwitches.toLocaleString()} tone={p.contextSwitches ? 'purple' : undefined}
             sub={multi ? 'round-robin in pid order' : 'one process: nothing to switch'} />
        <Kpi label="Time slice" value={`${p.quantum.toLocaleString()}`} sub="instructions retired per turn" />
        <Kpi label="Switch cost" value={p.virtualMemory ? `${p.switchCycles} cycles` : '0 cycles'}
             sub={p.virtualMemory ? 'plus the pipeline refill' : 'ideal memory: only the pipeline refill'} />
      </div>

      <Section title="Processes" className="shrink-0" bodyClassName="overflow-x-auto scroll-thin">
        <table className="w-full min-w-[640px] text-xs">
          <thead>
            <tr>
              <th className={th}>Process</th>
              <th className={th}>State</th>
              <th className={cn(th, 'text-right')}>PC</th>
              <th className={cn(th, 'text-right')}>Instructions</th>
              <th className={cn(th, 'text-right')} title="Cycles in which this process held the CPU, including stalls">CPU cycles</th>
              {p.virtualMemory && <th className={cn(th, 'text-right')}>Page faults</th>}
              <th className={th}><span className="sr-only">Show</span></th>
            </tr>
          </thead>
          <tbody>
            {processes.map((x) => {
              const share = cpu.get(x.pid) ?? 0
              return (
                <tr key={x.pid} className={cn(x.pid === p.shownPid && multi && 'bg-hover')}>
                  <td className={td}>
                    <span className="flex items-center gap-2">
                      <Pill tone={pidTone(x.pid)}>P{x.pid}</Pill>
                      <span className="num truncate text-fg">{x.name}</span>
                    </span>
                  </td>
                  <td className={td}><StateCell proc={x} /></td>
                  <td className={cn(td, 'num text-right text-fg-2')}>{shortHex(x.pc)}</td>
                  <td className={cn(td, 'num text-right')}>{x.instructions.toLocaleString()}</td>
                  <td className={cn(td, 'num text-right')}>
                    {share.toLocaleString()} <span className="text-fg-3">{cycles ? `${((100 * share) / cycles).toFixed(0)}%` : ''}</span>
                  </td>
                  {p.virtualMemory && <td className={cn(td, 'num text-right')}>{(x.vm?.pageFaults ?? 0).toLocaleString()}</td>}
                  <td className={cn(td, 'text-right')}>
                    <span className="inline-flex gap-1">
                      <Button size="sm" variant="ghost" onClick={() => p.onShow(x.pid, 'pipeline')}>Registers</Button>
                      <Button size="sm" variant="ghost" onClick={() => p.onShow(x.pid, 'memory')}>Memory</Button>
                    </span>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </Section>

      <Section title="Schedule" className="min-h-[220px] md:min-h-0 md:flex-1" bodyClassName="overflow-auto scroll-thin"
               actions={multi && <span className="num text-2xs text-fg-3">{segments.length.toLocaleString()} turns · {cycles.toLocaleString()} cycles</span>}>
        {multi ? (
          <div className="space-y-4 p-3">
            <Timeline processes={processes} segments={segments} events={events} cycles={cycles} />
            <Explain {...p} />
          </div>
        ) : (
          <EmptyState icon={Cpu} title="One process"
                      action={<div className="flex flex-wrap justify-center gap-2">
                        <Button icon={Plus} onClick={p.onAdd} disabled={!p.canAdd}>Add a process</Button>
                        <Button onClick={p.onOpenExample}>Open the Two processes example</Button>
                      </div>}>
            It has the CPU to itself. Each editor tab runs as its own process with its own address space; with two or more,
            they take turns here.
          </EmptyState>
        )}
      </Section>
    </div>
  )
}

function StateCell({ proc }: { proc: ProcessState }) {
  if (proc.state === 'running') return <Pill tone="blue">running</Pill>
  if (proc.state === 'ready') return <Pill>ready</Pill>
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

function Timeline({ processes, segments, events, cycles }: { processes: ProcessState[]; segments: Segment[]; events: SimEvent[]; cycles: number }) {
  const total = Math.max(cycles, 1)
  const x = (c: number) => (100 * c) / total
  const ends = events.filter((e) => e.kind === 'exit' || e.kind === 'kill')
  const lane = new Map(processes.map((p, i) => [p.pid, i]))
  const height = processes.length * LANE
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
            {processes.slice(1).map((_, i) => (
              <line key={i} x1={0} x2={100} y1={(i + 1) * LANE} y2={(i + 1) * LANE} stroke="var(--border-subtle)" vectorEffect="non-scaling-stroke" />
            ))}
            {segments.map((s, i) => {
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
          <span>bar: holds the CPU</span>
          <span className="flex items-center gap-1.5"><span className="h-3 w-0.5 rounded-full bg-tgreen" />exit</span>
          <span className="flex items-center gap-1.5"><span className="h-3 w-0.5 rounded-full bg-tred" />killed</span>
          <span>hover a bar for its cycles</span>
        </div>
      </div>
    </div>
  )
}

function Explain({ quantum, switchCycles, virtualMemory, tlbFlush }: Props) {
  return (
    <div className="max-w-3xl space-y-2 border-t border-line-subtle pt-3 text-xs leading-5 text-fg-2">
      <p>
        <span className="text-fg">Round-robin.</span> A process keeps the CPU until it has retired {quantum.toLocaleString()} instructions
        (the time slice, in Settings), exits or is killed; then the next live process in pid order runs. The slice counts
        instructions rather than cycles, so stalls and misses never change the schedule.
      </p>
      <p>
        <span className="text-fg">A context switch</span> saves the registers and PC, flushes the pipeline and resets the branch
        predictor (every process's code starts at address 0, so old predictions would be wrong).{' '}
        {virtualMemory
          ? <>With virtual memory it also costs {switchCycles} cycles{tlbFlush ? ' and flushes the TLB (the TLB flush setting is on)' : '; TLB entries survive it because they are tagged with the pid'}.</>
          : <>On ideal memory it costs nothing beyond the pipeline refill; turn on virtual memory to charge a switch cost and watch the processes compete for frames.</>}
      </p>
      <p>
        <span className="text-fg">Address spaces.</span> Every process has the same virtual layout (code at 0, data at 0x10000000,
        stack below 0x80000000) but its own pages, so the same address holds different values in each.
      </p>
    </div>
  )
}
