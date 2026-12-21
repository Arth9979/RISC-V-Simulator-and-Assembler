import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowRightToLine, Cpu } from 'lucide-react'
import { ABI, formatWord, hex, shortHex, type Radix } from '../format'
import { STAGES, type Cycle, type ProcessState, type Region, type StageName } from '../sim/types'
import { Button, cn, EmptyState, Pill, Section, Segmented } from '../ui/primitives'
import { EVENT_TONE, pidTone, STAGE_TONE, TONE, type Tone } from '../ui/semantics'
import { Split } from '../ui/Split'
import { COMPACT, useMedia } from '../ui/useMedia'

const STAGE_TITLE: Record<StageName, string> = { IF: 'Fetch', ID: 'Decode', EX: 'Execute', MEM: 'Memory', WB: 'Write back' }

interface Props {
  cycle: Cycle | null
  history: Cycle[]
  singleCycle: boolean
  proc: ProcessState | undefined
  regions: Region[]
  radix: Radix
  onRadix: (r: Radix) => void
  onShowAddress: (addr: number) => void
  picker?: ReactNode            // which process's registers (when there are several)
}

export function PipelineView({ cycle, history, singleCycle, proc, regions, radix, onRadix, onShowAddress, picker }: Props) {
  const compact = useMedia(COMPACT)
  const stages = (
    <Section title={singleCycle ? 'Single-cycle CPU' : 'Stages'} className="h-full"
             actions={cycle && <span className="num text-2xs text-fg-2">cycle {cycle.cycle.toLocaleString()}</span>}>
      {!cycle ? (
        <EmptyState icon={Cpu} title="Pipeline idle">Press Step (F10) to advance one clock cycle, or Run (F5) to execute to the end.</EmptyState>
      ) : (
        <div className="space-y-3 p-3">
          {singleCycle ? <SingleCycle cycle={cycle} /> : <Stages cycle={cycle} />}
          <Activity cycle={cycle} />
        </div>
      )}
    </Section>
  )
  const registers = (
    <Section title="Registers" className="h-full"
             actions={<div className="flex items-center gap-2">{picker}<Segmented label="Register format" value={radix} onChange={onRadix}
                                 options={[{ value: 'hex', label: 'Hex' }, { value: 'dec', label: 'Dec' }, { value: 'udec', label: 'Unsigned' }]} /></div>}>
      {proc ? <Registers registers={proc.registers} pc={proc.pc} radix={radix} cycle={cycle?.cycle ?? 0} regions={regions} onShowAddress={onShowAddress} />
        : <p className="p-3 text-xs text-fg-2">Registers appear once the program starts.</p>}
    </Section>
  )
  const diagram = (
    <Section title="Timing diagram" className="h-full" bodyClassName="overflow-hidden"
             actions={<span className="num text-2xs text-fg-2">{history.length.toLocaleString()} cycles recorded · scroll for earlier ones</span>}>
      <Diagram history={history} labelWidth={compact ? 140 : undefined} />
    </Section>
  )
  return (
    <Split id="pipeline" initial={0.76} minFirst={360} minSecond={230}>
      {singleCycle ? stages : (
        <Split id="pipeline-stages" orientation="vertical" initial={0.36} minFirst={110} minSecond={120} stacked={['auto', '60vh']}>
          {stages}
          {diagram}
        </Split>
      )}
      {registers}
    </Split>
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
          <span className="num text-2xs text-fg-2">{shortHex(s.pc!)}</span>
          {s.trap && <Pill tone="red">{s.trap}</Pill>}
        </div>
      ) : <span className="text-xs text-fg-3">–</span>}
    </div>
  )
}

export function Stages({ cycle }: { cycle: Cycle }) {
  return (
    <div className="-mx-1 overflow-x-auto px-1">
    <div className="grid min-w-[520px] grid-cols-5 gap-2">
      {STAGES.map((st) => {
        const s = cycle.stages[st]
        const tone = TONE[STAGE_TONE[st]]
        const squashed = cycle.flushed && (st === 'IF' || st === 'ID') && s.valid
        const held = cycle.stalled && st === 'ID'
        if (!s.valid)
          return (
            <div key={st} className="flex min-h-[92px] flex-col rounded-md border border-dashed border-line px-2.5 py-2">
              <StageLabel st={st} tone={tone.text} muted />
              <span className="m-auto text-2xs text-fg-2">bubble</span>
            </div>
          )
        return (
          <div key={st} className={cn('relative flex min-h-[92px] min-w-0 flex-col overflow-hidden rounded-md border border-line bg-elevated px-2.5 py-2',
            'before:absolute before:inset-x-0 before:top-0 before:h-0.5', tone.top)}>
            <StageLabel st={st} tone={tone.text} />
            <div className={cn('flex flex-1 flex-col', squashed && 'opacity-45')}>
              <code className={cn('mt-1.5 text-xs leading-4 break-words text-fg', squashed && 'line-through')}>{s.text ?? s.trap}</code>
              <span className="num mt-0.5 text-2xs text-fg-2">{shortHex(s.pc!)}</span>
            </div>
            <div className="flex flex-wrap gap-1 pt-1.5 empty:hidden">
              {held && <Pill><span className="hatch-stall size-2 rounded-[1px]" aria-hidden />stalled</Pill>}
              {squashed && <Pill tone="red">squashed</Pill>}
              {s.mispredicted && <Pill tone="red">mispredicted</Pill>}
              {s.trap && <Pill tone="red">{s.trap}</Pill>}
              {st === 'IF' && cycle.breakpoint && <Pill tone="amber">breakpoint</Pill>}
            </div>
          </div>
        )
      })}
    </div>
    </div>
  )
}

function StageLabel({ st, tone, muted }: { st: StageName; tone: string; muted?: boolean }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <span className={cn('num text-2xs font-semibold', muted ? 'text-fg-3' : tone)}>{st}</span>
      <span className="truncate text-2xs text-fg-2">{STAGE_TITLE[st]}</span>
    </div>
  )
}

export function Activity({ cycle }: { cycle: Cycle }) {
  const rows: { tone: Tone; label: string; text: string }[] = []
  for (const f of cycle.forwards)
    rows.push({ tone: 'pink', label: 'Forward', text: `x${f.reg} (${ABI[f.reg]}) = ${f.value | 0}   ${f.from === 'MEM' ? 'EX/MEM' : 'MEM/WB'} → ${f.to}` })
  if (cycle.mem)
    rows.push({ tone: cycle.mem.write ? 'green' : 'blue', label: cycle.mem.write ? 'Store' : 'Load',
      text: `${cycle.mem.size} byte${cycle.mem.size > 1 ? 's' : ''} at ${shortHex(cycle.mem.addr)} = ${shortHex(cycle.mem.value)}` })
  for (const [k, a] of [['I-cache', cycle.cache?.i], ['D-cache', cycle.cache?.d]] as const)
    if (a && !a.hit) rows.push({ tone: 'red', label: 'Miss', text: `${k} miss at ${shortHex(a.addr)}: +${a.cycles} cycles${a.writeback ? ' (dirty block written back)' : ''}` })
  if (cycle.stalled) rows.push({ tone: 'slate', label: 'Stall', text: 'ID waits for an operand; a bubble enters EX' })
  if (cycle.flushed) rows.push({ tone: 'red', label: 'Flush', text: 'mispredicted in EX: IF and ID squashed' })
  if (cycle.breakpoint) rows.push({ tone: 'amber', label: 'Break', text: `breakpoint: instruction at ${shortHex(cycle.stages.IF.pc ?? cycle.pc)} fetched; press Step or Run to continue` })
  for (const e of cycle.events) rows.push({ tone: EVENT_TONE[e.kind], label: 'Kernel', text: e.text })
  if (rows.length === 0) return <p className="text-2xs text-fg-2">No forwarding, memory access, stall or flush this cycle.</p>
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

// ---------------------------------------------------------------- timing diagram
// Rows: instructions in fetch order. Columns: recorded cycles. Both axes scroll; only visible rows render.
const ROW_H = 22
const COL_W = 34
const LABEL_W = 210
const HEADER_H = 24

interface Row { seq: number; pid: number; text: string; cells: { col: number; st: StageName; squashed: boolean; held: boolean }[] }

export function Diagram({ history, labelWidth = LABEL_W }: { history: Cycle[]; labelWidth?: number }) {
  const scroller = useRef<HTMLDivElement>(null)
  const [follow, setFollow] = useState(true)
  const rows = useMemo(() => {
    const bySeq = new Map<number, Row>()
    history.forEach((c, col) => {
      for (const st of STAGES) {
        const s = c.stages[st]
        if (!s.valid || s.seq === undefined) continue
        let r = bySeq.get(s.seq)
        if (!r) bySeq.set(s.seq, (r = { seq: s.seq, pid: c.pid, text: s.text ?? s.trap ?? '', cells: [] }))
        r.cells.push({ col, st, squashed: c.flushed && (st === 'IF' || st === 'ID'), held: st === 'ID' && c.stalled })
      }
    })
    return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
  }, [history])
  const multi = useMemo(() => rows.some((r) => r.pid !== rows[0].pid), [rows])

  const rowsV = useVirtualizer({ count: rows.length, getScrollElement: () => scroller.current, estimateSize: () => ROW_H, overscan: 10 })
  const colsV = useVirtualizer({ horizontal: true, count: history.length, getScrollElement: () => scroller.current, estimateSize: () => COL_W, overscan: 8 })

  // Follow the newest cycle unless the user has scrolled away from it.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && follow) {
      el.scrollLeft = el.scrollWidth
      el.scrollTop = el.scrollHeight
    }
  }, [history.length, follow])
  useEffect(() => {
    if (history.length === 0) setFollow(true)
  }, [history.length])
  // The diagram is a diagonal: scrolling to earlier cycles also brings the instructions of those cycles into view.
  const lastLeft = useRef(0)
  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - COL_W
    if (atEnd !== follow) setFollow(atEnd)
    if (Math.abs(el.scrollLeft - lastLeft.current) >= 1 && !atEnd) {
      const firstCol = Math.max(0, Math.floor(el.scrollLeft / COL_W))
      let lo = 0, hi = rows.length - 1
      while (lo < hi) { // first row that is still in the pipeline at or after the first visible cycle
        const mid = (lo + hi) >> 1
        const lastCol = rows[mid].cells[rows[mid].cells.length - 1]?.col ?? 0
        if (lastCol < firstCol) lo = mid + 1
        else hi = mid
      }
      el.scrollTop = lo * ROW_H
    }
    lastLeft.current = el.scrollLeft
  }

  if (history.length < 1)
    return <p className="p-3 text-xs text-fg-2">Step or run the program to record cycles. Scroll left to see earlier ones.</p>

  const width = labelWidth + history.length * COL_W
  return (
    <div className="relative h-full">
      <div ref={scroller} onScroll={onScroll} className="h-full overflow-auto">
        <div className="relative" style={{ width, height: HEADER_H + rowsV.getTotalSize() }}>
          {/* cycle numbers */}
          <div className="sticky top-0 z-20 bg-surface" style={{ width, height: HEADER_H }}>
            <div className="sticky left-0 z-30 flex h-full items-center border-r border-line-subtle bg-surface px-3 text-2xs font-medium text-fg-2" style={{ width: labelWidth }}>
              Instruction
            </div>
            {colsV.getVirtualItems().map((v) => (
              <div key={v.index} className="num absolute top-0 flex h-full items-center justify-center text-2xs text-fg-2"
                   style={{ left: labelWidth + v.start, width: COL_W }}>
                {history[v.index].cycle}
              </div>
            ))}
          </div>
          {/* instructions */}
          {rowsV.getVirtualItems().map((v) => {
            const r = rows[v.index]
            return (
              <div key={r.seq} className="absolute left-0" style={{ top: HEADER_H + v.start, height: ROW_H, width }}>
                <div className="sticky left-0 z-10 flex h-full items-center border-r border-line-subtle bg-surface px-3" style={{ width: labelWidth }}>
                  {multi && <span className={cn('num mr-1.5 shrink-0 text-[10px] font-semibold', TONE[pidTone(r.pid)].text)}>P{r.pid}</span>}
                  <code className="truncate text-2xs text-fg-2" title={r.text}>{r.text}</code>
                </div>
                {r.cells.map((c) => {
                  const tone = c.squashed ? TONE.red : TONE[STAGE_TONE[c.st]]
                  return (
                    <div key={c.col} title={c.held ? `cycle ${history[c.col].cycle}: stalled in ID` : c.squashed ? 'squashed' : `cycle ${history[c.col].cycle}: ${STAGE_TITLE[c.st]}`}
                         className={cn('num absolute top-px flex items-center justify-center text-2xs font-semibold',
                           c.held ? 'hatch-stall bg-surface text-fg' : [tone.soft, tone.text], c.squashed && 'line-through')}
                         style={{ left: labelWidth + c.col * COL_W + 1, width: COL_W - 2, height: ROW_H - 2 }}>
                      {c.st}
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
      {!follow && (
        <Button size="sm" icon={ArrowRightToLine} className="absolute right-3 bottom-3 z-30" onClick={() => setFollow(true)}>
          Latest
        </Button>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- registers
function usePrevious<T>(value: T): T | undefined {
  const ref = useRef<T | undefined>(undefined)
  const prev = ref.current
  useEffect(() => {
    ref.current = value
  }, [value])
  return prev
}

function Registers({ registers, pc, radix, cycle, regions, onShowAddress }:
  { registers: number[]; pc: number; radix: Radix; cycle: number; regions: Region[]; onShowAddress: (a: number) => void }) {
  const prev = usePrevious(registers)
  const isAddress = (v: number) => v !== 0 && regions.some((r) => v >= r.start && v < Math.max(r.end, r.start + 1))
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
            <span className="num w-9 text-fg-2">x{r}</span>
            <span className="w-10 text-fg-2">{ABI[r]}</span>
            {isAddress(v) ? (
              <button type="button" onClick={() => onShowAddress(v)} title="Show this address in Memory"
                      className="num ml-auto text-fg underline decoration-line-strong underline-offset-2 hover:text-tblue hover:decoration-tblue">
                {formatWord(v, radix)}
              </button>
            ) : (
              <span className={cn('num ml-auto', v === 0 ? 'text-fg-3' : 'text-fg')}>{formatWord(v, radix)}</span>
            )}
          </div>
        )
      })}
    </div>
  )
}
