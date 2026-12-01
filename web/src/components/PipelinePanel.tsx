import { ArrowRight, Cpu } from 'lucide-react'
import { ABI, shortHex } from '../format'
import { STAGES, type Cycle, type StageName } from '../sim/types'
import { cn, EmptyState, Pill } from '../ui/primitives'
import { EVENT_TONE, STAGE_TONE, TONE } from '../ui/semantics'

const STAGE_TITLE: Record<StageName, string> = { IF: 'Fetch', ID: 'Decode', EX: 'Execute', MEM: 'Memory', WB: 'Write back' }

interface Props {
  cycle: Cycle | null
  history: Cycle[]
  singleCycle: boolean
}

export function PipelinePanel({ cycle, history, singleCycle }: Props) {
  if (!cycle)
    return (
      <EmptyState icon={Cpu} title="Pipeline idle">
        Press Step to advance one clock cycle, or Run to execute to the end.
      </EmptyState>
    )
  if (singleCycle) {
    const s = cycle.stages.WB.valid ? cycle.stages.WB : cycle.stages.IF
    return (
      <div className="space-y-3 p-3">
        <div className="max-w-md rounded-md border border-slate-200 p-3">
          <div className="text-2xs font-semibold tracking-wide text-slate-500 uppercase">Executed in cycle {cycle.cycle.toLocaleString()}</div>
          {s.valid ? (
            <div className="mt-1 flex items-center gap-2">
              <code className="text-[13px] font-medium">{s.text ?? s.trap}</code>
              <span className="num text-2xs text-slate-500">{shortHex(s.pc!)}</span>
              {s.trap && <Pill tone="red">{s.trap}</Pill>}
            </div>
          ) : <span className="text-xs text-slate-400">–</span>}
        </div>
        <Activity cycle={cycle} />
      </div>
    )
  }
  return (
    <div className="space-y-3 p-3">
      <div className="grid grid-cols-5 gap-1.5">
        {STAGES.map((st, i) => {
          const s = cycle.stages[st]
          const tone = TONE[STAGE_TONE[st]]
          const squashed = cycle.flushed && (st === 'IF' || st === 'ID') && s.valid
          const held = cycle.stalled && st === 'ID'
          return (
            <div key={st} className={cn('relative flex min-h-[88px] min-w-0 flex-col rounded-md border',
              s.valid ? cn(tone.soft, tone.border) : 'border-dashed border-slate-200 bg-white')}>
              <div className="flex items-center gap-1.5 px-2 pt-1.5">
                <span className={cn('text-2xs font-bold', s.valid ? tone.text : 'text-slate-400')}>{st}</span>
                <span className="truncate text-2xs text-slate-500">{STAGE_TITLE[st]}</span>
                {i < 4 && <ArrowRight className="absolute top-2 -right-[11px] z-10 size-3 text-slate-300" aria-hidden />}
              </div>
              {s.valid ? (
                <div className={cn('flex flex-1 flex-col px-2 pb-1.5', squashed && 'opacity-50')}>
                  <code className={cn('mt-1 text-xs leading-4 font-medium break-words text-slate-900', squashed && 'line-through')}>{s.text ?? s.trap}</code>
                  <span className="num mt-0.5 text-2xs text-slate-500">{shortHex(s.pc!)}</span>
                  <div className="mt-auto flex flex-wrap gap-1 pt-1">
                    {held && <Pill tone="amber">stalled</Pill>}
                    {squashed && <Pill tone="red">squashed</Pill>}
                    {s.mispredicted && <Pill tone="red">mispredicted</Pill>}
                    {s.trap && <Pill tone="red">{s.trap}</Pill>}
                  </div>
                </div>
              ) : (
                <span className="m-auto text-2xs text-slate-400">bubble</span>
              )}
            </div>
          )
        })}
      </div>
      <Activity cycle={cycle} />
      <Diagram history={history} />
    </div>
  )
}

function Activity({ cycle }: { cycle: Cycle }) {
  const rows: { tone: keyof typeof TONE; label: string; text: string }[] = []
  for (const f of cycle.forwards)
    rows.push({ tone: 'purple', label: 'Forward', text: `x${f.reg} (${ABI[f.reg]}) = ${f.value | 0}  ${f.from === 'MEM' ? 'EX/MEM' : 'MEM/WB'} → ${f.to}` })
  if (cycle.mem)
    rows.push({ tone: cycle.mem.write ? 'green' : 'blue', label: cycle.mem.write ? 'Store' : 'Load',
      text: `${cycle.mem.size} byte${cycle.mem.size > 1 ? 's' : ''} at ${shortHex(cycle.mem.addr)} = ${shortHex(cycle.mem.value)}` })
  if (cycle.stalled) rows.push({ tone: 'amber', label: 'Stall', text: 'ID waits for an operand; a bubble enters EX' })
  if (cycle.flushed) rows.push({ tone: 'red', label: 'Flush', text: 'branch or jump mispredicted in EX: IF and ID squashed' })
  for (const e of cycle.events) rows.push({ tone: EVENT_TONE[e.kind], label: 'Kernel', text: e.text })
  if (rows.length === 0) return null
  return (
    <ul className="space-y-1">
      {rows.map((r, i) => (
        <li key={i} className="flex items-center gap-2 text-xs">
          <Pill tone={r.tone} className="w-[58px] justify-center">{r.label}</Pill>
          <span className="num truncate text-slate-700">{r.text}</span>
        </li>
      ))}
    </ul>
  )
}

// Rows: instructions in fetch order; columns: cycles; cells: the stage the instruction was in.
function Diagram({ history }: { history: Cycle[] }) {
  const cycles = history.slice(-16)
  if (cycles.length < 2) return null
  const rows = new Map<number, string>()
  for (const c of cycles)
    for (const st of STAGES) {
      const s = c.stages[st]
      if (s.valid && s.seq !== undefined && !rows.has(s.seq)) rows.set(s.seq, s.text ?? s.trap ?? '')
    }
  const seqs = [...rows.keys()].sort((a, b) => a - b).slice(-10)
  return (
    <div className="overflow-x-auto scroll-thin">
      <table className="border-separate border-spacing-0 text-2xs">
        <thead>
          <tr>
            <th className="sticky left-0 bg-white pr-3 text-left font-semibold tracking-wide text-slate-500 uppercase">Instruction</th>
            {cycles.map((c) => <th key={c.cycle} className="num w-9 pb-1 text-center font-medium text-slate-400">{c.cycle}</th>)}
          </tr>
        </thead>
        <tbody>
          {seqs.map((seq) => (
            <tr key={seq}>
              <td className="sticky left-0 max-w-52 truncate bg-white py-px pr-3"><code className="text-2xs text-slate-700">{rows.get(seq)}</code></td>
              {cycles.map((c) => {
                const st = STAGES.find((s) => c.stages[s].valid && c.stages[s].seq === seq)
                if (!st) return <td key={c.cycle} className="border border-transparent" />
                const squashed = c.flushed && (st === 'IF' || st === 'ID')
                const held = st === 'ID' && c.stalled
                const tone = TONE[STAGE_TONE[st]]
                return (
                  <td key={c.cycle} className="p-px">
                    <div className={cn('flex h-[18px] items-center justify-center rounded-sm border font-semibold', tone.soft, tone.border, tone.text,
                      squashed && 'line-through opacity-50', held && 'border-amber-400 bg-amber-100 text-amber-800')}
                         title={held ? 'stalled' : squashed ? 'squashed' : undefined}>
                      {st}
                    </div>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
