// The direction counter of one branch as a state machine: its states, the state it is in, the transition its
// last outcome made (green: it had been predicted right, red: mispredicted) and its recent outcomes. It follows
// the branch resolved last, or one pinned from the BTB table.
import { useId } from 'react'
import { Pin, PinOff } from 'lucide-react'
import { cn, IconButton } from '../ui/primitives'
import { shortHex } from '../format'
import type { Cycle, PredictorState } from '../sim/types'

const NAMES4 = ['Strongly not taken', 'Weakly not taken', 'Weakly taken', 'Strongly taken']
const NAMES2 = ['Not taken', 'Taken']

interface Outcome { cycle: number; pc: number; text: string; taken: boolean; mispredicted: boolean; before?: number; after: number; index: number; pht?: number }

/** The conditional branches resolved in the history, oldest first (jumps have no direction counter). */
export function branchOutcomes(history: Cycle[]): Outcome[] {
  const out: Outcome[] = []
  for (const c of history) {
    const b = c.bp
    if (!b || !b.branch || b.counterAfter === undefined) continue
    out.push({ cycle: c.cycle, pc: b.pc, text: c.stages.EX.text ?? '', taken: b.taken, mispredicted: b.mispredicted,
               before: b.counterBefore, after: b.counterAfter, index: b.index, pht: b.pht })
  }
  return out
}

interface Props {
  predictor: PredictorState
  history: Cycle[]
  pinned: number | null
  onPin: (pc: number | null) => void
}

export function PredictorFsm({ predictor, history, pinned, onPin }: Props) {
  const all = branchOutcomes(history)
  const pc = pinned ?? all.at(-1)?.pc
  const mine = pc === undefined ? [] : all.filter((o) => o.pc === pc)
  const last = mine.at(-1)
  const states = predictor.kind === '1bit' ? 2 : 4
  const gshare = predictor.kind === 'gshare'
  // the state now: the BTB entry's counter (1-bit / 2-bit), or the PHT counter this branch trained last (gshare)
  const entry = pc !== undefined && !gshare ? predictor.entries.find((e) => e.valid && e.pc === pc) : undefined
  const current = entry ? entry.counter : last?.after
  const latestCycle = history.at(-1)?.cycle
  // a pinned BTB row can be a jump: always taken, so it has a target but no direction counter
  let jump: Cycle | undefined
  if (!last && pc !== undefined) for (let i = history.length - 1; i >= 0 && !jump; i--) if (history[i].bp?.pc === pc && !history[i].bp!.branch) jump = history[i]
  const justNow = !!last && last.cycle === latestCycle
  const names = states === 2 ? NAMES2 : NAMES4

  const header = (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="text-2xs text-fg-2">Counter of</span>
      {pc === undefined ? <span className="text-xs text-fg-2">no branch yet</span> : (
        <span className="num truncate text-xs text-fg">{last?.text || jump?.stages.EX.text || 'pc'} <span className="text-fg-2">@ {shortHex(pc)}</span></span>
      )}
      {gshare && last?.pht !== undefined && <span className="num text-2xs text-fg-2">· PHT {last.pht} (it depends on the history)</span>}
      <span className="ml-auto flex items-center gap-1">
        {pinned !== null && <span className="text-2xs text-fg-2">pinned</span>}
        {pinned !== null
          ? <IconButton size="sm" icon={PinOff} label="Follow the latest branch" onClick={() => onPin(null)} />
          : pc !== undefined && <IconButton size="sm" icon={Pin} label="Pin this branch" tip="Pin this branch (or click a BTB row)" onClick={() => onPin(pc)} />}
      </span>
    </div>
  )

  return (
    <div className="flex flex-col gap-1.5 border-b border-line px-3 py-2">
      {header}
      {pc === undefined || !last ? (
        <p className="text-2xs text-fg-2">
          {pc === undefined ? 'Step until a conditional branch reaches EX: its counter is trained there.'
            : jump ? 'A jump: it is always taken, so there is no direction to predict. Its BTB entry only holds the target.'
            : 'No outcome of this branch in the cycles kept. Step or run until it executes again.'}
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <Diagram states={states} names={names} current={current} last={last} flash={justNow ? last!.cycle : undefined} />
          <div className="flex min-w-0 flex-col gap-1">
            <div className="text-2xs text-fg-2">
              {current === undefined ? 'Not in the predictor now (its BTB entry was replaced)' : (
                <>Now <span className="num text-fg">{states === 2 ? current : current.toString(2).padStart(2, '0')}</span>{' '}
                  <span className="text-fg">{names[current].toLowerCase()}</span>: predicts{' '}
                  <span className={current >= states / 2 ? 'text-tgreen' : 'text-fg'}>{current >= states / 2 ? 'taken' : 'not taken'}</span> next time</>
              )}
            </div>
            {last && (
              <div className="text-2xs text-fg-2">
                Last: <span className="text-fg">{last.taken ? 'taken' : 'not taken'}</span>,{' '}
                <span className={last.mispredicted ? 'text-tred' : 'text-tgreen'}>{last.mispredicted ? 'mispredicted' : 'predicted right'}</span>
                {last.before === undefined && ' · new entry, set weakly toward the outcome'}
                <span className="num"> · cycle {last.cycle.toLocaleString()}</span>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1" aria-label="Recent outcomes, oldest first">
              {mine.slice(-16).map((o) => (
                <span key={o.cycle} title={`cycle ${o.cycle}: ${o.taken ? 'taken' : 'not taken'}, ${o.mispredicted ? 'mispredicted' : 'predicted right'}`}
                      className={cn('num flex size-[18px] items-center justify-center rounded-[3px] text-[10px] font-semibold',
                        o.mispredicted ? 'bg-tred-bg text-tred ring-1 ring-inset ring-tred/50' : 'bg-hover',
                        !o.mispredicted && (o.taken ? 'text-tgreen' : 'text-fg-2'))}>
                  {o.taken ? 'T' : 'N'}
                </span>
              ))}
              {mine.length > 0 && <span className="ml-1 text-2xs text-fg-2">red: mispredicted</span>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const BOX_W = 50, BOX_H = 30, GAP = 26, MARGIN = 26, TOP = 24

function Diagram({ states, names, current, last, flash }: { states: number; names: string[]; current?: number; last?: Outcome; flash?: number }) {
  const id = useId().replace(/:/g, '')
  const width = 2 * MARGIN + states * BOX_W + (states - 1) * GAP
  const height = TOP * 2 + BOX_H
  const x = (i: number) => MARGIN + i * (BOX_W + GAP)
  const yTop = TOP, yBottom = TOP + BOX_H
  // the transition the last outcome made
  const moved = last && last.before !== undefined ? { from: last.before, to: last.after, taken: last.taken } : null
  const tone = last?.mispredicted ? 'var(--tone-red)' : 'var(--tone-green)'
  const isMove = (from: number, taken: boolean) => !!moved && moved.from === from && moved.taken === taken
  const stroke = (on: boolean) => (on ? tone : 'var(--border-strong)')
  const marker = (on: boolean) => `url(#${id}-${on ? (last?.mispredicted ? 'bad' : 'ok') : 'idle'})`

  const arcs = []
  for (let i = 0; i < states - 1; i++) {
    const a = x(i) + BOX_W - 12, b = x(i + 1) + 12, mid = (a + b) / 2
    const t = isMove(i, true), n = isMove(i + 1, false)
    arcs.push(<path key={`t${i}`} d={`M ${a} ${yTop} Q ${mid} ${yTop - 20} ${b} ${yTop}`} fill="none" stroke={stroke(t)} strokeWidth={t ? 2 : 1} markerEnd={marker(t)} />)
    arcs.push(<path key={`n${i}`} d={`M ${b} ${yBottom} Q ${mid} ${yBottom + 20} ${a} ${yBottom}`} fill="none" stroke={stroke(n)} strokeWidth={n ? 2 : 1} markerEnd={marker(n)} />)
  }
  // saturated: taken in the top state, not taken in the bottom one
  const hi = states - 1
  const loopT = isMove(hi, true), loopN = isMove(0, false)
  const rx = x(hi) + BOX_W, lx = x(0)
  arcs.push(<path key="lt" d={`M ${rx} ${yTop + 6} C ${rx + 24} ${yTop - 6}, ${rx + 24} ${yBottom + 6}, ${rx + 1} ${yBottom - 6}`} fill="none" stroke={stroke(loopT)} strokeWidth={loopT ? 2 : 1} markerEnd={marker(loopT)} />)
  arcs.push(<path key="ln" d={`M ${lx} ${yBottom - 6} C ${lx - 24} ${yBottom + 6}, ${lx - 24} ${yTop - 6}, ${lx - 1} ${yTop + 6}`} fill="none" stroke={stroke(loopN)} strokeWidth={loopN ? 2 : 1} markerEnd={marker(loopN)} />)

  return (
    // shrinks to fit a narrow panel, never grows past its natural size
    <svg key={flash} viewBox={`0 0 ${width} ${height}`} className="h-auto w-full shrink-0 overflow-visible" style={{ maxWidth: width * 1.25 }} role="img"
         aria-label={`${states}-state counter${current !== undefined ? `, now ${names[current]}` : ''}`}>
      <defs>
        {[['idle', 'var(--border-strong)'], ['ok', 'var(--tone-green)'], ['bad', 'var(--tone-red)']].map(([k, c]) => (
          <marker key={k} id={`${id}-${k}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0,0 L8,4 L0,8 z" fill={c} />
          </marker>
        ))}
      </defs>
      <text x={width / 2} y={9} textAnchor="middle" className="fill-fg-2 text-[10px]">taken →</text>
      <text x={width / 2} y={height - 2} textAnchor="middle" className="fill-fg-2 text-[10px]">← not taken</text>
      {arcs}
      {Array.from({ length: states }, (_, i) => {
        const on = i === current
        const predictsTaken = i >= states / 2
        return (
          <g key={i}>
            <title>{names[i]}</title>
            <rect x={x(i)} y={yTop} width={BOX_W} height={BOX_H} rx={4}
                  fill={predictsTaken ? 'var(--tone-green-bg)' : 'var(--bg-hover)'}
                  stroke={on ? 'var(--accent-focus)' : 'var(--border-default)'} strokeWidth={on ? 2 : 1} />
            <text x={x(i) + BOX_W / 2} y={yTop + BOX_H / 2} textAnchor="middle" dominantBaseline="central"
                  className={cn('num text-[13px] font-semibold', predictsTaken ? 'fill-tgreen' : 'fill-fg')}>
              {states === 2 ? String(i) : i.toString(2).padStart(2, '0')}
            </text>
          </g>
        )
      })}
    </svg>
  )
}
