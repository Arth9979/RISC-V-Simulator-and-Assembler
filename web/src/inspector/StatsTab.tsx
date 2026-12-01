import { cn, Kpi, td } from '../ui/primitives'
import { TONE, type Tone } from '../ui/semantics'
import type { MachineState } from '../sim/types'

const fmt = (n: number) => n.toLocaleString('en-US')
const pct = (a: number, b: number, digits = 1) => (b ? `${((100 * a) / b).toFixed(digits)}%` : '–')

export function StatsTab({ state, pipelined, forwarding }: { state: MachineState; pipelined: boolean; forwarding: boolean }) {
  const s = state.stats
  const pipelineStalls = s.dataStallCycles + s.controlStallCycles
  const mix: { label: string; value: number; tone: Tone }[] = [
    { label: 'ALU', value: s.alu, tone: 'blue' },
    { label: 'Multiply / divide', value: s.mulDiv, tone: 'purple' },
    { label: 'Loads', value: s.loads, tone: 'teal' },
    { label: 'Stores', value: s.stores, tone: 'green' },
    { label: 'Branches', value: s.branches, tone: 'amber' },
    { label: 'Jumps', value: s.jumps, tone: 'red' },
    { label: 'System (ecall, ebreak)', value: s.system, tone: 'slate' },
  ]
  const total = s.instructions

  return (
    <div className="space-y-3 p-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        <Kpi label="Cycles" value={fmt(s.cycles)} />
        <Kpi label="Instructions retired" value={fmt(total)} />
        <Kpi label="CPI" value={total ? s.cpi.toFixed(3) : '–'} sub="cycles / instruction" />
        <Kpi label="IPC" value={s.cycles && total ? (total / s.cycles).toFixed(3) : '–'} sub="instructions / cycle" />
        <Kpi label="Stall cycles" value={fmt(pipelineStalls)} sub={`${pct(pipelineStalls, s.cycles)} of all cycles`}
             tone={pipelineStalls ? 'amber' : undefined} />
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <section className="rounded-md border border-slate-200">
          <h3 className="border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700">Instruction mix</h3>
          <div className="p-3">
            <div className="flex h-2.5 overflow-hidden rounded-sm bg-slate-100" role="img"
                 aria-label={mix.map((m) => `${m.label} ${pct(m.value, total)}`).join(', ')}>
              {mix.filter((m) => m.value > 0).map((m) => (
                <div key={m.label} className={TONE[m.tone].bar} style={{ width: `${(100 * m.value) / Math.max(total, 1)}%` }} />
              ))}
            </div>
            <table className="mt-2 w-full">
              <tbody>
                {mix.map((m) => (
                  <tr key={m.label}>
                    <td className={cn(td, 'pl-0')}>
                      <span className="inline-flex items-center gap-2">
                        <span className={cn('size-2 rounded-xs', TONE[m.tone].bar)} aria-hidden />
                        {m.label}
                      </span>
                    </td>
                    <td className={cn(td, 'num text-right')}>{fmt(m.value)}</td>
                    <td className={cn(td, 'num w-16 pr-0 text-right text-slate-500')}>{pct(m.value, total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-md border border-slate-200">
          <h3 className="border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700">Pipeline and hazards</h3>
          {pipelined ? (
            <table className="w-full">
              <tbody>
                <Row label="Load-use stalls" value={s.loadUseStalls} hint={forwarding ? 'cycles waiting for a load result' : 'n/a without forwarding'} tone="amber" />
                <Row label="Data hazard stalls" value={s.rawStalls} hint={forwarding ? 'only without forwarding' : 'cycles waiting for write-back'} tone="amber" />
                <Row label="Branch mispredictions" value={s.mispredictions}
                     hint={`${pct(s.mispredictions, s.branches + s.jumps)} of ${fmt(s.branches + s.jumps)} branches and jumps`} tone="red" />
                <Row label="Flushed cycles" value={s.controlStallCycles} hint="2 per misprediction" tone="red" />
                <Row label="Forward EX/MEM → EX" value={s.forwardExMem} tone="purple" />
                <Row label="Forward MEM/WB → EX" value={s.forwardMemWbEx} tone="purple" />
                <Row label="Forward MEM/WB → MEM" value={s.forwardMemWbMem} hint="store data" tone="purple" />
                <Row label="Branches taken" value={s.branchesTaken} hint={pct(s.branchesTaken, s.branches) + ' of branches'} />
              </tbody>
            </table>
          ) : (
            <p className="p-3 text-xs text-slate-500">The single-cycle CPU has no pipeline: every instruction takes one cycle, so there are no hazards or stalls.</p>
          )}
        </section>
      </div>

      {state.vm && (
        <section className="rounded-md border border-slate-200">
          <h3 className="border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700">Virtual memory</h3>
          <div className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-3 xl:grid-cols-6">
            <Kpi label="Accesses" value={fmt(state.vm.accesses)} />
            <Kpi label="TLB hit rate" value={pct(state.vm.tlbHits, state.vm.tlbHits + state.vm.tlbMisses)}
                 sub={`${fmt(state.vm.tlbHits)} hits / ${fmt(state.vm.tlbMisses)} misses`} tone="green" />
            <Kpi label="Page faults" value={fmt(state.vm.pageFaults)} sub={pct(state.vm.pageFaults, state.vm.accesses, 2) + ' of accesses'} tone="red" />
            <Kpi label="Evictions" value={fmt(state.vm.evictions)} />
            <Kpi label="Dirty write-backs" value={fmt(state.vm.writebacks)} tone={state.vm.writebacks ? 'amber' : undefined} />
            <Kpi label="VM stall cycles" value={fmt(s.vmStallCycles)} sub={pct(s.vmStallCycles, s.cycles) + ' of all cycles'} />
          </div>
        </section>
      )}
    </div>
  )
}

function Row({ label, value, hint, tone }: { label: string; value: number; hint?: string; tone?: Tone }) {
  return (
    <tr>
      <td className={cn(td, 'pl-3')}>
        <div className="flex items-center gap-2">
          <span className={cn('size-1.5 rounded-full', value && tone ? TONE[tone].dot : 'bg-slate-300')} aria-hidden />
          {label}
        </div>
      </td>
      <td className={cn(td, 'w-1/3 text-2xs text-slate-500')}>{hint}</td>
      <td className={cn(td, 'num pr-3 text-right font-medium')}>{fmt(value)}</td>
    </tr>
  )
}

