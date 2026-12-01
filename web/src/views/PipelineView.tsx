import { useEffect, useRef } from 'react'
import { Cpu } from 'lucide-react'
import { ABI, formatWord, hex, shortHex, type Radix } from '../format'
import { STAGES, type Cycle, type ProcessState, type StageName } from '../sim/types'
import { cn, EmptyState, Pill, Section, Segmented } from '../ui/primitives'
import { EVENT_TONE, STAGE_TONE, TONE, type Tone } from '../ui/semantics'

const STAGE_TITLE: Record<StageName, string> = { IF: 'Fetch', ID: 'Decode', EX: 'Execute', MEM: 'Memory', WB: 'Write back' }

interface Props {
  cycle: Cycle | null
  history: Cycle[]
  singleCycle: boolean
  proc: ProcessState | undefined
  radix: Radix
  onRadix: (r: Radix) => void
}

export function PipelineView({ cycle, history, singleCycle, proc, radix, onRadix }: Props) {
  return (
    <div className="grid h-full min-h-0 gap-2 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="flex min-h-0 flex-col gap-2">
        <Section title={singleCycle ? 'Single-cycle CPU' : 'Stages'} className="shrink-0" bodyClassName="overflow-visible"
                 actions={cycle && <span className="num text-2xs text-fg-3">cycle {cycle.cycle.toLocaleString()}</span>}>
          {!cycle ? (
            <EmptyState icon={Cpu} title="Pipeline idle">Press Step to advance one clock cycle, or Run to execute to the end.</EmptyState>
          ) : (
            <div className="space-y-3 p-3">
              {singleCycle ? <SingleCycle cycle={cycle} /> : <Stages cycle={cycle} />}
              <Activity cycle={cycle} />
            </div>
          )}
        </Section>
        {!singleCycle && (
          <Section title="Timing diagram" className="min-h-48 flex-1"
                   actions={<span className="text-2xs text-fg-3">recent cycles · newest on the right</span>}>
            <Diagram history={history} />
          </Section>
        )}
      </div>
      <Section title="Registers" className="max-lg:max-h-[720px]"
               actions={<Segmented label="Register format" value={radix} onChange={onRadix}
                                   options={[{ value: 'hex', label: 'Hex' }, { value: 'dec', label: 'Dec' }, { value: 'udec', label: 'Unsigned' }]} />}>
        {proc ? <Registers registers={proc.registers} pc={proc.pc} radix={radix} cycle={cycle?.cycle ?? 0} />
          : <p className="p-3 text-xs text-fg-3">Registers appear once the program starts.</p>}
      </Section>
    </div>
  )
}

function SingleCycle({ cycle }: { cycle: Cycle }) {
  const s = cycle.stages.WB.valid ? cycle.stages.WB : cycle.stages.IF
  return (
    <div className="max-w-md rounded-md border border-line bg-elevated p-3">
      <div className="text-2xs text-fg-2">Executed this cycle</div>
      {s.valid ? (
        <div className="mt-1 flex items-center gap-2">
          <code className="text-[13px]">{s.text ?? s.trap}</code>
          <span className="num text-2xs text-fg-3">{shortHex(s.pc!)}</span>
          {s.trap && <Pill tone="red">{s.trap}</Pill>}
        </div>
      ) : <span className="text-xs text-fg-3">–</span>}
    </div>
  )
}

function Stages({ cycle }: { cycle: Cycle }) {
  return (
    <div className="grid grid-cols-5 gap-2">
      {STAGES.map((st) => {
        const s = cycle.stages[st]
        const tone = TONE[STAGE_TONE[st]]
        const squashed = cycle.flushed && (st === 'IF' || st === 'ID') && s.valid
        const held = cycle.stalled && st === 'ID'
        if (!s.valid)
          return (
            <div key={st} className="flex min-h-[92px] flex-col rounded-md border border-dashed border-line px-2.5 py-2">
              <StageLabel st={st} tone={tone.text} muted />
              <span className="m-auto text-2xs text-fg-3">bubble</span>
            </div>
          )
        return (
          <div key={st} className={cn('relative flex min-h-[92px] min-w-0 flex-col overflow-hidden rounded-md border border-line bg-elevated px-2.5 py-2',
            'before:absolute before:inset-x-0 before:top-0 before:h-0.5', tone.top)}>
            <StageLabel st={st} tone={tone.text} />
            <div className={cn('flex flex-1 flex-col', squashed && 'opacity-45')}>
              <code className={cn('mt-1.5 text-xs leading-4 break-words text-fg', squashed && 'line-through')}>{s.text ?? s.trap}</code>
              <span className="num mt-0.5 text-2xs text-fg-3">{shortHex(s.pc!)}</span>
            </div>
            <div className="flex flex-wrap gap-1 pt-1.5 empty:hidden">
              {held && <Pill tone="amber">stalled</Pill>}
              {squashed && <Pill tone="red">squashed</Pill>}
              {s.mispredicted && <Pill tone="red">mispredicted</Pill>}
              {s.trap && <Pill tone="red">{s.trap}</Pill>}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function StageLabel({ st, tone, muted }: { st: StageName; tone: string; muted?: boolean }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <span className={cn('num text-2xs font-semibold', muted ? 'text-fg-3' : tone)}>{st}</span>
      <span className="truncate text-2xs text-fg-3">{STAGE_TITLE[st]}</span>
    </div>
  )
}

function Activity({ cycle }: { cycle: Cycle }) {
  const rows: { tone: Tone; label: string; text: string }[] = []
  for (const f of cycle.forwards)
    rows.push({ tone: 'purple', label: 'Forward', text: `x${f.reg} (${ABI[f.reg]}) = ${f.value | 0}   ${f.from === 'MEM' ? 'EX/MEM' : 'MEM/WB'} → ${f.to}` })
  if (cycle.mem)
    rows.push({ tone: cycle.mem.write ? 'green' : 'blue', label: cycle.mem.write ? 'Store' : 'Load',
      text: `${cycle.mem.size} byte${cycle.mem.size > 1 ? 's' : ''} at ${shortHex(cycle.mem.addr)} = ${shortHex(cycle.mem.value)}` })
  if (cycle.stalled) rows.push({ tone: 'amber', label: 'Stall', text: 'ID waits for an operand; a bubble enters EX' })
  if (cycle.flushed) rows.push({ tone: 'red', label: 'Flush', text: 'mispredicted in EX: IF and ID squashed' })
  for (const e of cycle.events) rows.push({ tone: EVENT_TONE[e.kind], label: 'Kernel', text: e.text })
  if (rows.length === 0) return <p className="text-2xs text-fg-3">No forwarding, memory access, stall or flush this cycle.</p>
  return (
    <ul className="space-y-1">
      {rows.map((r, i) => (
        <li key={i} className="flex items-center gap-2 text-xs">
          <Pill tone={r.tone} className="w-[58px] justify-center">{r.label}</Pill>
          <span className="num truncate text-fg-2">{r.text}</span>
        </li>
      ))}
    </ul>
  )
}

// Rows: instructions in fetch order; columns: cycles; cells: the stage the instruction was in.
function Diagram({ history }: { history: Cycle[] }) {
  const cycles = history.slice(-24)
  if (cycles.length < 2)
    return <p className="p-3 text-xs text-fg-3">Step a few cycles to build the diagram. Run only keeps the final cycle.</p>
  const rows = new Map<number, string>()
  for (const c of cycles)
    for (const st of STAGES) {
      const s = c.stages[st]
      if (s.valid && s.seq !== undefined && !rows.has(s.seq)) rows.set(s.seq, s.text ?? s.trap ?? '')
    }
  const seqs = [...rows.keys()].sort((a, b) => a - b).slice(-18)
  return (
    <div className="p-3">
      <table className="border-separate border-spacing-px">
        <thead>
          <tr>
            <th className="sticky left-0 z-10 bg-surface pr-3 text-left text-2xs font-medium text-fg-2">Instruction</th>
            {cycles.map((c) => <th key={c.cycle} className="num w-9 pb-1 text-center text-2xs font-normal text-fg-3">{c.cycle}</th>)}
          </tr>
        </thead>
        <tbody>
          {seqs.map((seq) => (
            <tr key={seq}>
              <td className="sticky left-0 z-10 max-w-56 truncate bg-surface pr-3"><code className="text-2xs text-fg-2">{rows.get(seq)}</code></td>
              {cycles.map((c) => {
                const st = STAGES.find((s) => c.stages[s].valid && c.stages[s].seq === seq)
                if (!st) return <td key={c.cycle} className="h-5 bg-canvas/40" />
                const squashed = c.flushed && (st === 'IF' || st === 'ID')
                const held = st === 'ID' && c.stalled
                const tone = held ? TONE.amber : squashed ? TONE.red : TONE[STAGE_TONE[st]]
                return (
                  <td key={c.cycle} className={cn('num h-5 text-center text-2xs font-semibold', tone.soft, tone.text, squashed && 'line-through')}
                      title={held ? 'stalled in ID' : squashed ? 'squashed' : undefined}>
                    {st}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-3 flex flex-wrap gap-3 text-2xs text-fg-3">
        {STAGES.map((st) => (
          <span key={st} className="flex items-center gap-1.5">
            <span className={cn('size-2 rounded-[2px]', TONE[STAGE_TONE[st]].bar)} />{STAGE_TITLE[st]}
          </span>
        ))}
        <span className="flex items-center gap-1.5"><span className="size-2 rounded-[2px] bg-tamber" />stalled</span>
        <span className="flex items-center gap-1.5"><span className="size-2 rounded-[2px] bg-tred" />squashed</span>
      </div>
    </div>
  )
}

function usePrevious<T>(value: T): T | undefined {
  const ref = useRef<T | undefined>(undefined)
  const prev = ref.current
  useEffect(() => {
    ref.current = value
  }, [value])
  return prev
}

function Registers({ registers, pc, radix, cycle }: { registers: number[]; pc: number; radix: Radix; cycle: number }) {
  const prev = usePrevious(registers)
  return (
    <div className="text-xs">
      <div className="flex h-6 items-center border-b border-line px-3">
        <span className="num w-9 text-fg-2">pc</span>
        <span className="num ml-auto text-tblue">{hex(pc)}</span>
      </div>
      {registers.map((v, r) => {
        const changed = !!prev && prev[r] !== v
        return (
          <div key={changed ? `${r}-${cycle}` : r}
               className={cn('flex h-5 items-center border-b border-line-subtle px-3 last:border-0', changed && 'flash-change')}>
            <span className="num w-9 text-fg-3">x{r}</span>
            <span className="w-10 text-fg-2">{ABI[r]}</span>
            <span className={cn('num ml-auto', v === 0 ? 'text-fg-3' : 'text-fg')}>{formatWord(v, radix)}</span>
          </div>
        )
      })}
    </div>
  )
}
