import { BarChart3, GitBranch } from 'lucide-react'
import { cn, EmptyState, Kpi, Pill, Section, td, th } from '../ui/primitives'
import { TONE, type Tone } from '../ui/semantics'
import { shortHex } from '../format'
import { Split } from '../ui/Split'
import type { Cycle, MachineState, PredictorState } from '../sim/types'

const fmt = (n: number) => n.toLocaleString('en-US')
const pct = (a: number, b: number, digits = 1) => (b ? `${((100 * a) / b).toFixed(digits)}%` : '–')

interface Props {
  state: MachineState | null
  predictor: PredictorState | null
  cycle: Cycle | null
  pipelined: boolean
  forwarding: boolean
}

export function AnalyticsView({ state, predictor, cycle, pipelined, forwarding }: Props) {
  if (!state) return <EmptyState icon={BarChart3} title="No statistics yet">Press Step or Run to start the program.</EmptyState>
  const s = state.stats
  const stalls = s.dataStallCycles + s.controlStallCycles
  return (
    <div className="flex min-h-0 flex-col gap-2 md:h-full">
      <div className="grid shrink-0 grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        <Kpi label="Cycles" value={fmt(s.cycles)} />
        <Kpi label="Instructions retired" value={fmt(s.instructions)} />
        <Kpi label="CPI" value={s.instructions ? s.cpi.toFixed(3) : '–'} sub="cycles / instruction" />
        <Kpi label="IPC" value={s.cycles && s.instructions ? (s.instructions / s.cycles).toFixed(3) : '–'} sub="instructions / cycle" />
        <Kpi label="Stall cycles" value={fmt(stalls)} sub={`${pct(stalls, s.cycles)} of all cycles`} tone={stalls ? 'amber' : undefined} />
      </div>
      <div className="md:min-h-0 md:flex-1">
        <Split id="analytics" initial={0.5} minFirst={320} minSecond={320}>
          <div className="flex h-full min-h-0 flex-col gap-2 overflow-auto scroll-thin">
            <Mix state={state} />
            <Hazards state={state} pipelined={pipelined} forwarding={forwarding} />
            {state.vm && <VmSummary state={state} />}
            {state.caches && <CacheSummary state={state} />}
          </div>
          <Predictor predictor={predictor} state={state} cycle={cycle} pipelined={pipelined} />
        </Split>
      </div>
    </div>
  )
}

function Mix({ state }: { state: MachineState }) {
  const s = state.stats
  const mix: { label: string; value: number; tone: Tone }[] = [
    { label: 'ALU', value: s.alu, tone: 'blue' },
    { label: 'Multiply / divide', value: s.mulDiv, tone: 'purple' },
    { label: 'Loads', value: s.loads, tone: 'teal' },
    { label: 'Stores', value: s.stores, tone: 'green' },
    { label: 'Branches', value: s.branches, tone: 'amber' },
    { label: 'Jumps', value: s.jumps, tone: 'red' },
    { label: 'System (ecall, ebreak)', value: s.system, tone: 'slate' },
  ]
  return (
    <Section title="Instruction mix" className="shrink-0" bodyClassName="overflow-visible">
      <div className="p-3">
        <div className="flex h-2 gap-px overflow-hidden rounded-[2px] bg-canvas" role="img"
             aria-label={mix.map((m) => `${m.label} ${pct(m.value, s.instructions)}`).join(', ')}>
          {mix.filter((m) => m.value > 0).map((m) => (
            <div key={m.label} className={TONE[m.tone].bar} style={{ width: `${(100 * m.value) / Math.max(s.instructions, 1)}%` }} />
          ))}
        </div>
        <table className="mt-2 w-full">
          <tbody>
            {mix.map((m) => (
              <tr key={m.label}>
                <td className={cn(td, 'pl-0')}>
                  <span className="inline-flex items-center gap-2">
                    <span className={cn('size-2 rounded-[2px]', TONE[m.tone].bar)} aria-hidden />
                    <span className={m.value ? 'text-fg' : 'text-fg-3'}>{m.label}</span>
                  </span>
                </td>
                <td className={cn(td, 'num text-right', m.value ? 'text-fg' : 'text-fg-3')}>{fmt(m.value)}</td>
                <td className={cn(td, 'num w-16 pr-0 text-right text-fg-3')}>{pct(m.value, s.instructions)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  )
}

function Hazards({ state, pipelined, forwarding }: { state: MachineState; pipelined: boolean; forwarding: boolean }) {
  const s = state.stats
  return (
    <Section title="Pipeline and hazards" className="shrink-0" bodyClassName="overflow-visible">
      {pipelined ? (
        <table className="w-full">
          <tbody>
            <Row label="Load-use stalls" value={s.loadUseStalls} hint={forwarding ? 'cycles waiting for a load result' : 'n/a without forwarding'} tone="amber" />
            <Row label="Data hazard stalls" value={s.rawStalls} hint={forwarding ? 'only without forwarding' : 'cycles waiting for write-back'} tone="amber" />
            <Row label="Branch mispredictions" value={s.mispredictions} hint={`${pct(s.mispredictions, s.branches + s.jumps)} of branches and jumps`} tone="red" />
            <Row label="Flushed cycles" value={s.controlStallCycles} hint="2 per misprediction" tone="red" />
            <Row label="Forward EX/MEM → EX" value={s.forwardExMem} tone="pink" />
            <Row label="Forward MEM/WB → EX" value={s.forwardMemWbEx} tone="pink" />
            <Row label="Forward MEM/WB → MEM" value={s.forwardMemWbMem} hint="store data" tone="pink" />
          </tbody>
        </table>
      ) : (
        <p className="p-3 text-xs text-fg-2">The single-cycle CPU has no pipeline: every instruction takes one cycle, so there are no hazards or stalls.</p>
      )}
    </Section>
  )
}

function Row({ label, value, hint, tone }: { label: string; value: number; hint?: string; tone: Tone }) {
  return (
    <tr>
      <td className={cn(td, 'pl-3')}>
        <span className="inline-flex items-center gap-2">
          <span className={cn('size-1.5 rounded-full', value ? TONE[tone].bar : 'bg-line-strong')} aria-hidden />
          <span className={value ? 'text-fg' : 'text-fg-2'}>{label}</span>
        </span>
      </td>
      <td className={cn(td, 'text-2xs text-fg-3')}>{hint}</td>
      <td className={cn(td, 'num pr-3 text-right', value ? 'text-fg' : 'text-fg-3')}>{fmt(value)}</td>
    </tr>
  )
}

function VmSummary({ state }: { state: MachineState }) {
  const v = state.vm!
  return (
    <Section title="Virtual memory" className="shrink-0" bodyClassName="overflow-visible">
      <div className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-3">
        <Kpi label="Accesses" value={fmt(v.accesses)} />
        <Kpi label="TLB hit rate" value={pct(v.tlbHits, v.tlbHits + v.tlbMisses)} sub={`${fmt(v.tlbHits)} hits · ${fmt(v.tlbMisses)} misses`} tone="green" />
        <Kpi label="Page faults" value={fmt(v.pageFaults)} sub={`${pct(v.pageFaults, v.accesses, 2)} of accesses`} tone={v.pageFaults ? 'red' : undefined} />
        <Kpi label="Evictions" value={fmt(v.evictions)} />
        <Kpi label="Dirty write-backs" value={fmt(v.writebacks)} tone={v.writebacks ? 'amber' : undefined} />
        <Kpi label="VM stall cycles" value={fmt(state.stats.vmStallCycles)} sub={`${pct(state.stats.vmStallCycles, state.stats.cycles)} of cycles`} />
      </div>
    </Section>
  )
}

function CacheSummary({ state }: { state: MachineState }) {
  const c = state.caches!
  const rows = ([['I-cache', c.icache], ['D-cache', c.dcache]] as const).filter(([, v]) => !!v)
  return (
    <Section title="Caches" className="shrink-0" bodyClassName="overflow-visible">
      <div className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-3">
        {rows.map(([name, v]) => (
          <Kpi key={name} label={`${name} hit rate`} value={pct(v!.stats.hits, v!.stats.accesses)}
               sub={`${fmt(v!.stats.hits)} hits · ${fmt(v!.stats.misses)} misses`} tone="green" />
        ))}
        {c.dcache && <Kpi label="D-cache write-backs" value={fmt(c.dcache.stats.writebacks + c.dcache.stats.memoryWrites)}
                          sub={c.dcache.stats.memoryWrites ? 'write-through stores' : 'dirty blocks evicted'} tone={c.dcache.stats.writebacks ? 'amber' : undefined} />}
        <Kpi label="Cache stall cycles" value={fmt(state.stats.cacheStallCycles)} sub={`${pct(state.stats.cacheStallCycles, state.stats.cycles)} of cycles`} />
      </div>
    </Section>
  )
}

const STATE_NAME = ['Strongly not taken', 'Weakly not taken', 'Weakly taken', 'Strongly taken']
const STATE_CLASS = [
  'bg-hover text-fg-2',
  'bg-hover text-fg-2',
  'bg-tgreen-bg text-tgreen',
  'bg-tgreen-bg text-tgreen ring-1 ring-inset ring-tgreen/40',
]

function Predictor({ predictor, state, cycle, pipelined }: { predictor: PredictorState | null; state: MachineState; cycle: Cycle | null; pipelined: boolean }) {
  if (!pipelined || !predictor)
    return (
      <Section title="Branch predictor" className="h-full">
        <EmptyState icon={GitBranch} title="No branch predictor in the single-cycle CPU">
          Every instruction completes before the next one is fetched, so there is nothing to predict.
        </EmptyState>
      </Section>
    )
  const s = state.stats
  const control = s.branches + s.jumps
  const correct = control - s.mispredictions
  const accuracy = control ? correct / control : 0
  const mode = predictor.kind === '2bit' ? '2-bit BTB' : predictor.kind === '1bit' ? '1-bit BTB' : 'Static not-taken'
  const used = predictor.entries.filter((e) => e.valid).length
  const active = cycle?.bp
  return (
    <Section title="Branch predictor" className="h-full" bodyClassName="flex flex-col"
             actions={<Pill tone="blue">{mode}</Pill>}>
      <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-b border-line px-3 py-2">
        {predictor.kind !== 'static' && <span className="num text-xs text-fg-2">{predictor.entries.length} entries · {used} used · direct-mapped</span>}
        <div className="flex min-w-56 flex-1 items-center gap-2.5">
          <span className="text-2xs text-fg-2">Accuracy</span>
          <div className="flex h-1.5 max-w-40 flex-1 gap-px overflow-hidden rounded-full bg-canvas">
            {control > 0 && <><div className="bg-tgreen" style={{ width: `${accuracy * 100}%` }} /><div className="flex-1 bg-tred" /></>}
          </div>
          <span className="num text-xs text-fg">{control ? `${(accuracy * 100).toFixed(1)}%` : '–'}</span>
          <span className="num text-2xs text-fg-3">{fmt(correct)} / {fmt(control)}</span>
        </div>
      </div>
      {predictor.kind === 'static' ? (
        <EmptyState icon={GitBranch} title="Static prediction">
          Every branch is predicted not taken and jumps redirect in EX, so there is no table. Choose a 1-bit or 2-bit predictor in Settings.
        </EmptyState>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto scroll-thin">
          <table className="w-full border-separate border-spacing-0">
            <thead className="sticky top-0 z-10">
              <tr>
                <th className={cn(th, 'w-12 text-right')}>#</th>
                <th className={th}>Tag (PC)</th>
                <th className={th}>Target</th>
                <th className={th}>Counter</th>
                <th className={th}>Predicts</th>
                <th className={cn(th, 'w-28')}>This cycle</th>
              </tr>
            </thead>
            <tbody>
              {predictor.entries.map((e, i) => {
                const isActive = active?.index === i
                const outcome = !isActive ? null
                  : active!.mispredicted ? { tone: 'red' as const, text: 'MISPREDICT' }
                  : active!.hit ? { tone: 'green' as const, text: 'HIT' } : { tone: 'slate' as const, text: 'MISS' }
                const counter = predictor.kind === '2bit' ? e.counter : e.counter ? 3 : 0
                return (
                  <tr key={`${i}-${isActive ? cycle!.cycle : 0}`} className={cn(isActive && (active!.mispredicted ? 'flash-bad' : 'flash-read'))}>
                    <td className={cn(td, 'num text-right text-fg-3')}>{i}</td>
                    <td className={cn(td, 'num', e.valid ? 'text-fg' : 'text-fg-3')}>{e.valid ? shortHex(e.pc) : '–'}</td>
                    <td className={cn(td, 'num', e.valid ? 'text-fg' : 'text-fg-3')}>{e.valid ? shortHex(e.target) : '–'}</td>
                    <td className={td}>
                      {e.valid && (
                        <span className={cn('num inline-flex h-[18px] items-center gap-1.5 rounded px-1.5 text-2xs', STATE_CLASS[counter])}
                              title={predictor.kind === '2bit' ? STATE_NAME[counter] : undefined}>
                          {predictor.kind === '2bit' ? counter.toString(2).padStart(2, '0') : String(e.counter)}
                          {predictor.kind === '2bit' && <span className="font-sans">{STATE_NAME[counter]}</span>}
                        </span>
                      )}
                    </td>
                    <td className={cn(td, counter >= 2 ? 'text-tgreen' : 'text-fg-2')}>{e.valid && (counter >= 2 ? 'Taken' : 'Not taken')}</td>
                    <td className={td}>{outcome && <Pill tone={outcome.tone}>{outcome.text}</Pill>}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  )
}
