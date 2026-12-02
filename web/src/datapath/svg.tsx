// SVG primitives for datapath schematics: wires, multiplexers, ALUs, adders, memories, control units and
// pipeline registers. Layouts (geometry.ts) place them; colours come from the theme tokens in index.css.
import type { StageName } from '../sim/types'
import type { Block } from './geometry'
import { muxInputY, muxOutY } from './geometry'
import type { Emphasis } from './signals'

export const STAGE_VAR: Record<StageName, string> = {
  IF: 'var(--tone-blue)', ID: 'var(--tone-green)', EX: 'var(--tone-amber)', MEM: 'var(--tone-purple)', WB: 'var(--tone-teal)',
}
const EMPHASIS_VAR: Record<Emphasis, string> = { forward: 'var(--tone-purple)', stall: 'var(--tone-amber)', flush: 'var(--tone-red)' }

/** Orthogonal polyline with 3px rounded corners. */
export function wirePath(pts: [number, number][], r = 3): string {
  let d = `M${pts[0][0]},${pts[0][1]}`
  for (let i = 1; i < pts.length; i++) {
    const [x, y] = pts[i]
    if (i < pts.length - 1) {
      const [px, py] = pts[i - 1], [nx, ny] = pts[i + 1]
      const a = Math.min(r, Math.hypot(x - px, y - py) / 2), b = Math.min(r, Math.hypot(nx - x, ny - y) / 2)
      const ux = Math.sign(x - px), uy = Math.sign(y - py), vx = Math.sign(nx - x), vy = Math.sign(ny - y)
      d += ` L${x - ux * a},${y - uy * a} Q${x},${y} ${x + vx * b},${y + vy * b}`
    } else d += ` L${x},${y}`
  }
  return d
}

export interface WireLook {
  active: boolean
  ctrl: boolean
  stage: StageName
  emphasis?: Emphasis
  dim?: boolean            // isolated view: not connected to the selection
  highlight?: boolean      // isolated view: part of the selection
}

export function wireStroke(l: WireLook) {
  const color = l.emphasis ? EMPHASIS_VAR[l.emphasis] : l.active ? STAGE_VAR[l.stage] : 'var(--dp-idle)'
  const width = l.emphasis === 'forward' ? 2.5 : l.emphasis ? 2 : l.active ? (l.ctrl ? 1.25 : 2) : 1
  return {
    stroke: color,
    strokeWidth: l.highlight ? width + 0.75 : width,
    strokeDasharray: l.ctrl ? '3 3' : undefined,
    opacity: l.dim ? 0.15 : l.active || l.emphasis ? 1 : 0.55,
  }
}

/** A wire: a background-coloured halo (so crossings read as breaks), the line, and a wide invisible hit area. */
export function WireShape({ d, look, arrow, onEnter, onLeave, onClick }:
  { d: string; look: WireLook; arrow?: boolean; onEnter?: (e: React.PointerEvent) => void; onLeave?: () => void; onClick?: (e: React.MouseEvent) => void }) {
  const s = wireStroke(look)
  return (
    <g>
      <path d={d} fill="none" stroke="var(--dp-canvas)" strokeWidth={s.strokeWidth + 4} strokeLinejoin="round" opacity={look.dim ? 0.5 : 1} />
      <path d={d} fill="none" {...s} strokeLinejoin="round" markerEnd={arrow ? `url(#dp-arrow-${look.emphasis ?? 'none'})` : undefined} />
      <path d={d} fill="none" stroke="transparent" strokeWidth={12} className="cursor-pointer" pointerEvents="stroke"
            onPointerEnter={onEnter} onPointerMove={onEnter} onPointerLeave={onLeave} onClick={onClick} />
    </g>
  )
}

export function ArrowMarkers() {
  return (
    <defs>
      {(['forward', 'stall', 'flush', 'none'] as const).map((k) => (
        <marker key={k} id={`dp-arrow-${k}`} viewBox="0 0 8 8" refX={7} refY={4} markerWidth={6} markerHeight={6} orient="auto">
          <path d="M1,1 L7,4 L1,7" fill="none" stroke={k === 'none' ? 'var(--text-muted)' : EMPHASIS_VAR[k]} strokeWidth={1.5} />
        </marker>
      ))}
      <pattern id="dp-dots" width={20} height={20} patternUnits="userSpaceOnUse">
        <circle cx={1} cy={1} r={0.9} fill="var(--dp-dot)" />
      </pattern>
    </defs>
  )
}

// ---------------------------------------------------------------- blocks
interface BlockProps {
  b: Block
  active: boolean
  dim?: boolean
  selected?: boolean
  select?: number
  op?: string
  handlers: { onPointerEnter: (e: React.PointerEvent) => void; onPointerMove: (e: React.PointerEvent) => void; onPointerLeave: () => void; onClick: (e: React.MouseEvent) => void }
}

const fill = (kind: Block['kind']) => (kind === 'unit' ? 'var(--dp-unit)' : 'var(--bg-surface)')
const stroke = (active: boolean, selected?: boolean, stage?: StageName) =>
  selected ? 'var(--accent-focus)' : active && stage ? `color-mix(in srgb, ${STAGE_VAR[stage]} 55%, var(--border-default))` : 'var(--border-default)'

export function BlockShape({ b, active, dim, selected, select, op, handlers }: BlockProps) {
  const { x, y, w, h } = b
  const common = { fill: fill(b.kind), stroke: stroke(active, selected, b.stage), strokeWidth: 1.5, ...handlers, className: 'cursor-pointer' }
  const label = (text: string, cx: number, cy: number, size = 10, color = 'var(--text-secondary)') =>
    <text x={cx} y={cy} textAnchor="middle" fontSize={size} fill={color} fontFamily="var(--dp-mono)" pointerEvents="none">{text}</text>
  let body
  switch (b.kind) {
    case 'mux': {
      const n = b.inputs?.length ?? 2
      const oy = muxOutY(b)
      body = (
        <>
          <path d={`M${x},${y} L${x + w},${y + 8} L${x + w},${y + h - 8} L${x},${y + h} Z`} strokeLinejoin="round" {...common} />
          {Array.from({ length: n }, (_, i) => label(String(i), x + 6, muxInputY(b, i) + 3, 8, 'var(--text-muted)'))}
          {select !== undefined && active && (
            <path d={`M${x + 2},${muxInputY(b, select)} L${x + 11},${muxInputY(b, select)} L${x + w - 2},${oy}`} fill="none"
                  stroke={STAGE_VAR[b.stage]} strokeWidth={1.75} pointerEvents="none" />
          )}
        </>
      )
      break
    }
    case 'alu':
    case 'adder': {
      const notch = b.kind === 'alu' ? 12 : 8
      body = (
        <>
          <path d={`M${x},${y} L${x + w},${y + h * 0.28} L${x + w},${y + h * 0.72} L${x},${y + h} L${x},${y + h * 0.58} L${x + notch},${y + h / 2} L${x},${y + h * 0.42} Z`}
                strokeLinejoin="round" {...common} />
          {b.kind === 'alu'
            ? <>{label('ALU', x + w / 2 + 6, y + h / 2 - 8, 9, 'var(--text-muted)')}{label(op ?? '', x + w / 2 + 6, y + h / 2 + 8, 11, active ? 'var(--text-primary)' : 'var(--text-muted)')}</>
            : label('+', x + w / 2 + 4, y + h / 2 + 4, 13, 'var(--text-secondary)')}
        </>
      )
      break
    }
    case 'memory':
      body = (
        <>
          <rect x={x} y={y} width={w} height={h} rx={4} {...common} />
          <path d={`M${x + 1},${y + 22} H${x + w - 1}`} stroke="var(--border-subtle)" pointerEvents="none" />
          <rect x={x + 0.75} y={y + 0.75} width={w - 1.5} height={21} rx={3.5} fill="var(--bg-elevated)" pointerEvents="none" />
          <text x={x + w / 2} y={y + 15} textAnchor="middle" fontSize={10.5} fill="var(--text-primary)" fontFamily="var(--dp-sans)" pointerEvents="none">{b.name}</text>
          {b.pins?.map((p) => (
            <text key={p.label} x={p.x} y={p.y} textAnchor={p.anchor ?? 'start'} fontSize={9.5} fill="var(--text-secondary)" fontFamily="var(--dp-mono)" pointerEvents="none">{p.label}</text>
          ))}
        </>
      )
      break
    case 'unit':
      body = (
        <>
          <rect x={x} y={y} width={w} height={h} rx={6} {...common} strokeDasharray="4 2" />
          <text x={x + w / 2} y={y + h / 2 + 4} textAnchor="middle" fontSize={10.5} fill={active ? 'var(--text-primary)' : 'var(--text-secondary)'}
                fontFamily="var(--dp-sans)" pointerEvents="none">{b.name}</text>
        </>
      )
      break
    case 'reg':
      body = (
        <>
          <rect x={x} y={y} width={w} height={h} rx={3} {...common} fill="var(--bg-elevated)" />
          <path d={`M${x + w / 2 - 6},${y + h} L${x + w / 2},${y + h - 7} L${x + w / 2 + 6},${y + h}`} fill="none" stroke="var(--text-muted)" pointerEvents="none" />
          {label(b.name, x + w / 2, y + h / 2 + 3, 11, 'var(--text-primary)')}
        </>
      )
      break
  }
  return <g opacity={dim ? 0.25 : 1} aria-label={b.name}>{body}</g>
}

export function PillarShape({ x, top, bottom, width, stage, name, slots, hold, flush, bubble, dim, selected, handlers }: {
  x: number; top: number; bottom: number; width: number; stage: StageName; name: string; slots: readonly (readonly [string, number])[]
  hold?: boolean; flush?: boolean; bubble?: boolean; dim?: boolean; selected?: boolean; handlers: BlockProps['handlers']
}) {
  const outline = flush ? 'var(--tone-red)' : hold ? 'var(--tone-amber)' : selected ? 'var(--accent-focus)' : 'var(--border-strong)'
  const tag = flush ? 'FLUSH' : hold ? 'HOLD' : bubble ? 'bubble' : null
  const ys = slots.map((s) => s[1])
  return (
    <g opacity={dim ? 0.3 : 1} className="cursor-pointer" {...handlers} aria-label={`${name} pipeline register`}>
      <rect x={x} y={top} width={width} height={bottom - top} rx={2} fill={flush ? 'var(--tone-red-bg)' : 'var(--bg-elevated)'} stroke={outline} strokeWidth={flush || hold ? 1.5 : 1} />
      <rect x={x} y={top} width={width} height={2} fill={STAGE_VAR[stage]} pointerEvents="none" />
      {ys.slice(1).map((y, i) => {
        const mid = (ys[i] + y) / 2
        return <path key={y} d={`M${x + 1},${mid} H${x + width - 1}`} stroke="var(--border-subtle)" pointerEvents="none" />
      })}
      {slots.map(([label, y]) => (
        <text key={label} x={x + width / 2} y={y - 6} textAnchor="middle" fontSize={7.5} fill="var(--text-muted)" fontFamily="var(--dp-mono)" pointerEvents="none">{label}</text>
      ))}
      <text x={x + width / 2} y={top - 6} textAnchor="middle" fontSize={10} fill="var(--text-secondary)" fontFamily="var(--dp-mono)" pointerEvents="none">{name}</text>
      {tag && (
        <g pointerEvents="none">
          <rect x={x + 2} y={bottom - 17} width={width - 4} height={13} rx={2} fill="var(--dp-canvas)" stroke={flush ? 'var(--tone-red)' : hold ? 'var(--tone-amber)' : 'var(--border-default)'} />
          <text x={x + width / 2} y={bottom - 7.5} textAnchor="middle" fontSize={8} fill={flush ? 'var(--tone-red)' : hold ? 'var(--tone-amber)' : 'var(--text-muted)'} fontFamily="var(--dp-mono)">{tag}</text>
        </g>
      )}
    </g>
  )
}
