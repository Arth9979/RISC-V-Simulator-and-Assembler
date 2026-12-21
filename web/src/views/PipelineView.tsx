import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowRightToLine, ChartGantt, Cpu } from 'lucide-react'
import { ABI, shortHex } from '../format'
import { STAGES, type Cycle, type Forward, type StageName } from '../sim/types'
import { Button, cn, EmptyState, Pill, Section } from '../ui/primitives'
import { EVENT_TONE, pidTone, STAGE_TONE, TONE, type Tone } from '../ui/semantics'
import { Split } from '../ui/Split'
import { COMPACT, useMedia } from '../ui/useMedia'

const STAGE_TITLE: Record<StageName, string> = { IF: 'Fetch', ID: 'Decode', EX: 'Execute', MEM: 'Memory', WB: 'Write back' }

interface Props {
  cycle: Cycle | null
  history: Cycle[]
  singleCycle: boolean
}

export function PipelineView({ cycle, history, singleCycle }: Props) {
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
  const diagram = (
    <Section title="Timing diagram" className="h-full" bodyClassName="overflow-hidden"
             actions={history.length > 0 && <span className="num text-2xs text-fg-2">{history.length.toLocaleString()} cycle{history.length > 1 ? 's' : ''} recorded · scroll for earlier ones</span>}>
      <Diagram history={history} labelWidth={compact ? 140 : undefined} />
    </Section>
  )
  return (
    singleCycle ? stages : (
      <Split id="pipeline-stages" orientation="vertical" initial={0.36} minFirst={110} minSecond={120} stacked={['auto', '60vh']}>
        {stages}
        {diagram}
      </Split>
    )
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
    <div className="min-w-[520px]">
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
              {st === 'IF' && cycle.breakpoint && <Pill tone="red">breakpoint</Pill>}
            </div>
          </div>
        )
      })}
    </div>
    <ForwardArcs forwards={cycle.forwards} cycle={cycle.cycle} />
    </div>
    </div>
  )
}

const CARD_GAP = 8          // gap-2 between the stage cards
const ARC_BAND = 30
const ORDER: Record<StageName, number> = { IF: 0, ID: 1, EX: 2, MEM: 3, WB: 4 }

/**
 * Forwarding this cycle, as arcs under the stage cards: from the pipeline register holding the value (EX/MEM
 * under MEM, MEM/WB under WB) back to the stage that uses it, labelled with the register. The band keeps its
 * height when nothing is forwarded, so the cards do not jump.
 */
function ForwardArcs({ forwards, cycle }: { forwards: Forward[]; cycle: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  // one arc per path; rs1 and rs2 can both come the same way
  const paths = new Map<string, { from: StageName; to: StageName; list: Forward[] }>()
  for (const f of forwards) {
    const k = f.from + f.to
    if (!paths.has(k)) paths.set(k, { from: f.from, to: f.to, list: [] })
    paths.get(k)!.list.push(f)
  }
  const col = (width - 4 * CARD_GAP) / 5
  const cx = (st: StageName) => ORDER[st] * (col + CARD_GAP) + col / 2
  const arcs = [...paths.values()].map((p) => {
    const span = ORDER[p.from] - ORDER[p.to]
    const depth = span > 1 ? 24 : 13
    const regs = [...new Set(p.list.map((f) => f.reg))]
    const x1 = cx(p.from) - 12, x2 = cx(p.to) + (p.from === 'WB' && p.to === 'EX' ? 4 : 16)
    const title = regs.map((r) => `x${r} (${ABI[r]}) = ${p.list.find((f) => f.reg === r)!.value | 0}`).join(', ') +
      `: forwarded from ${p.from === 'MEM' ? 'EX/MEM' : 'MEM/WB'} to ${p.to}`
    return { ...p, depth, x1, x2, regs, title }
  })
  return (
    <div ref={ref} className="relative" style={{ height: ARC_BAND }} aria-label={arcs.length ? arcs.map((a) => a.title).join('; ') : undefined}>
      {width > 0 && arcs.length > 0 && (
        <svg key={cycle} width={width} height={ARC_BAND} className="absolute inset-0 overflow-visible" aria-hidden>
          <defs>
            <marker id="fwd-head" viewBox="0 0 8 8" refX="4" refY="0" markerWidth="7" markerHeight="7" orient="0">
              <path d="M0,8 L4,0 L8,8 z" fill="var(--tone-pink)" />
            </marker>
          </defs>
          {arcs.map((a) => (
            <path key={a.from + a.to} d={`M ${a.x1} 0 C ${a.x1} ${a.depth * 1.33}, ${a.x2} ${a.depth * 1.33}, ${a.x2} 1`}
                  fill="none" stroke="var(--tone-pink)" strokeWidth={1.5} markerEnd="url(#fwd-head)" />
          ))}
        </svg>
      )}
      {width > 0 && arcs.map((a) => (
        <span key={a.from + a.to} title={a.title}
              className="num absolute -translate-x-1/2 -translate-y-1/2 rounded-[3px] bg-surface px-1 text-[10px] leading-3 font-semibold text-tpink"
              style={{ left: (a.x1 + a.x2) / 2, top: a.depth }}>
          {a.regs.map((r) => `x${r}`).join(' ')}
        </span>
      ))}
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
  if (cycle.breakpoint) rows.push({ tone: 'red', label: 'Break', text: `breakpoint: instruction at ${shortHex(cycle.stages.IF.pc ?? cycle.pc)} fetched; press Step or Run to continue` })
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
// Each stage an instruction spends in a cycle is a solid block in the stage's colour, on a grid of cycle
// columns and instruction rows. A stall is a hatched block; a squashed stage an outline struck through.
const LABEL_W = 210
const SIZES = {
  md: { row: 40, col: 56, header: 32, padX: 5, padY: 6, radius: 6, text: 'text-xs', label: 'text-xs' },
  sm: { row: 26, col: 40, header: 24, padX: 3, padY: 3, radius: 4, text: 'text-[10px]', label: 'text-2xs' },
}

interface Row { seq: number; pid: number; text: string; cells: { col: number; st: StageName; squashed: boolean; held: boolean }[] }

export function Diagram({ history, labelWidth = LABEL_W, size = 'md' }: { history: Cycle[]; labelWidth?: number; size?: keyof typeof SIZES }) {
  const z = SIZES[size]
  const ROW_H = z.row, COL_W = z.col, HEADER_H = z.header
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
    return <EmptyState icon={ChartGantt} title="No cycles yet">Step (F10) or Run (F5) to record.</EmptyState>

  const width = labelWidth + history.length * COL_W
  // a 1px line at the left edge of every cycle column, starting where the label column ends
  const columnLines = {
    backgroundImage: 'linear-gradient(to right, var(--border-subtle) 1px, transparent 1px)',
    backgroundSize: `${COL_W}px 100%`,
    backgroundPosition: `${labelWidth}px 0`,
  }
  return (
    <div className="relative h-full">
      <div ref={scroller} onScroll={onScroll} className="h-full overflow-auto">
        <div className="relative" style={{ width, height: HEADER_H + rowsV.getTotalSize(), ...columnLines }}>
          {/* cycle numbers */}
          <div className="sticky top-0 z-20 border-b border-line bg-surface" style={{ width, height: HEADER_H, ...columnLines }}>
            <div className="sticky left-0 z-30 flex h-full items-center border-r border-line bg-surface px-3 text-2xs font-medium text-fg-2" style={{ width: labelWidth }}>
              Instruction
            </div>
            {colsV.getVirtualItems().map((v) => (
              <div key={v.index} className={cn('num absolute top-0 flex h-full items-center justify-center text-fg-2', z.label)}
                   style={{ left: labelWidth + v.start, width: COL_W }}>
                {history[v.index].cycle}
              </div>
            ))}
          </div>
          {/* instructions */}
          {rowsV.getVirtualItems().map((v) => {
            const r = rows[v.index]
            return (
              <div key={r.seq} className="absolute left-0 border-b border-line-subtle" style={{ top: HEADER_H + v.start, height: ROW_H, width }}>
                <div className="sticky left-0 z-10 flex h-full items-center border-r border-line bg-surface px-3" style={{ width: labelWidth }}>
                  {multi && <span className={cn('num mr-1.5 shrink-0 text-[10px] font-semibold', TONE[pidTone(r.pid)].text)}>P{r.pid}</span>}
                  <code className={cn('truncate text-fg', z.label)} title={r.text}>{r.text}</code>
                </div>
                {r.cells.map((c) => {
                  const cycle = history[c.col].cycle
                  return (
                    <div key={c.col}
                         title={c.held ? `cycle ${cycle}: stalled in ID, waiting for an operand` : c.squashed ? `cycle ${cycle}: ${STAGE_TITLE[c.st]}, squashed (wrong path)` : `cycle ${cycle}: ${STAGE_TITLE[c.st]}`}
                         className={cn('num absolute flex items-center justify-center font-semibold', z.text,
                           c.held ? 'hatch-stall border border-line-strong bg-elevated text-fg'
                             : c.squashed ? 'border border-tred/70 text-tred line-through'
                             : [TONE[STAGE_TONE[c.st]].bar, 'text-on-tone'])}
                         style={{ left: labelWidth + c.col * COL_W + z.padX, top: z.padY, width: COL_W - 2 * z.padX, height: ROW_H - 1 - 2 * z.padY, borderRadius: z.radius }}>
                      {c.held ? 'STALL' : c.st}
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
