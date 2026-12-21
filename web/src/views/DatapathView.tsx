// The pipelined datapath, live: every wire carries the value the simulator computed this cycle. Hover a
// wire or block for its value, click to pin it in the inspector (unrelated parts dim), drag to pan, wheel
// or pinch to zoom, and step back through recorded cycles.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowRightToLine, ChevronLeft, ChevronRight, Cpu, Maximize, Minus, Plus, Tags, Waypoints, X } from 'lucide-react'
import type { Cycle, StageName } from '../sim/types'
import { cn, EmptyState, IconButton, Tip } from '../ui/primitives'
import { STAGE_TONE, TONE } from '../ui/semantics'
import { COMPACT, useMedia } from '../ui/useMedia'
import { BLOCK, BLOCKS, BYPASS_LABELS, CONSTANTS, JUNCTIONS, PILLARS, PILLAR_W, STAGE_COLUMNS, VIEW, WIRE, WIRES, Y, labelAnchor } from '../datapath/geometry'
import { frameOf, type WireState } from '../datapath/signals'
import { ArrowMarkers, BlockShape, PillarShape, STAGE_VAR, WireShape, wirePath, wireStroke } from '../datapath/svg'

type Target = { kind: 'wire' | 'block' | 'pillar'; id: string }
// Zoom: 'fit' shows the whole drawing; otherwise (x, y) is the drawing point at the top-left corner and s is
// screen pixels per drawing unit, so s = 1 is 100%: every label at its designed size (10px and up).
type Zoom = 'fit' | { x: number; y: number; s: number }
const SESSION_ZOOM = 'rvsim.datapath.zoom'
const MIN_LABEL = 10                    // drawing units: the smallest text in the drawing
const readZoom = (): Zoom | null => {
  try {
    const z = JSON.parse(sessionStorage.getItem(SESSION_ZOOM) ?? 'null')
    return z === 'fit' || (z && Number.isFinite(z.x) && Number.isFinite(z.y) && z.s > 0) ? z : null
  } catch { return null }
}
const INSTR_WIRES = new Set(['instr', 'idInstr'])
const STAGE_NAME: Record<StageName, string> = { IF: 'Fetch', ID: 'Decode', EX: 'Execute', MEM: 'Memory', WB: 'Write back' }

const hex = (v: number) => '0x' + (v >>> 0).toString(16).padStart(8, '0')
const shortHex = (v: number) => '0x' + (v >>> 0).toString(16)

interface Props {
  history: Cycle[]
  pipelined: boolean
}

export function DatapathView({ history, pipelined }: Props) {
  const compact = useMedia(COMPACT)
  const [viewIdx, setViewIdx] = useState<number | null>(null)
  const [zoomState, setZoom] = useState<Zoom | null>(readZoom)   // null: not chosen yet (decided once the size is known)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [labels, setLabels] = useState(false)
  const [showCtrl, setShowCtrl] = useState(true)
  const [hover, setHover] = useState<(Target & { x: number; y: number }) | null>(null)
  const [selected, setSelected] = useState<Target | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const svg = useRef<SVGSVGElement>(null)

  useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const fitScale = size.w && size.h ? Math.min(size.w / VIEW.w, size.h / VIEW.h) : 1
  // First visit this session: the whole drawing if its smallest label is still readable (>= 10px), otherwise
  // 100% from the left, so IF comes first and the rest is a pan away.
  const zoom: Zoom = zoomState ?? (fitScale * MIN_LABEL >= 10 ? 'fit' : { x: 0, y: 0, s: 1 })
  const at = zoom === 'fit' ? { x: 0, y: 0, s: fitScale } : zoom
  const vb = zoom === 'fit' ? { x: 0, y: 0, w: VIEW.w, h: VIEW.h } : { x: at.x, y: at.y, w: (size.w || VIEW.w) / at.s, h: (size.h || VIEW.h) / at.s }
  const atRef = useRef(at)
  atRef.current = at
  useEffect(() => {
    if (zoomState) try { sessionStorage.setItem(SESSION_ZOOM, JSON.stringify(zoomState)) } catch { /* storage unavailable */ }
  }, [zoomState])

  // Follow the newest cycle unless an earlier one is being viewed; forget a position past the end.
  useEffect(() => {
    if (viewIdx !== null && viewIdx >= history.length) setViewIdx(null)
  }, [history.length, viewIdx])
  const idx = viewIdx ?? history.length - 1
  const cycle = idx >= 0 ? history[idx] : null
  const frame = useMemo(() => frameOf(cycle), [cycle])

  // ---------------------------------------------------------------- isolation
  const related = useMemo(() => {
    if (!selected) return null
    const wires = new Set<string>(), blocks = new Set<string>()
    if (selected.kind === 'wire') {
      wires.add(selected.id)
      for (const e of WIRE[selected.id].ends) if (e) blocks.add(e)
    } else {
      blocks.add(selected.id)
      for (const w of WIRES) if (w.ends.includes(selected.id)) { wires.add(w.id); w.ends.forEach((e) => e && blocks.add(e)) }
    }
    return { wires, blocks }
  }, [selected])

  // ---------------------------------------------------------------- zoom and pan
  const toSvg = useCallback((cx: number, cy: number) => {
    const m = svg.current?.getScreenCTM()
    if (!m) return { x: 0, y: 0 }
    const p = new DOMPoint(cx, cy).matrixTransform(m.inverse())
    return { x: p.x, y: p.y }
  }, [])
  // factor > 1 zooms out (as the wheel's deltaY); the point under (cx, cy), or the middle, stays put
  const zoomAt = useCallback((factor: number, cx?: number, cy?: number) => {
    const cur = atRef.current
    const s = Math.min(4, Math.max(0.2, cur.s / factor))
    const rect = svg.current?.getBoundingClientRect()
    const p = cx !== undefined && cy !== undefined ? toSvg(cx, cy) : rect ? toSvg(rect.left + rect.width / 2, rect.top + rect.height / 2) : { x: cur.x, y: cur.y }
    setZoom({ x: p.x - ((p.x - cur.x) * cur.s) / s, y: p.y - ((p.y - cur.y) * cur.s) / s, s })
  }, [toSvg])
  const actualSize = () => {
    const cur = atRef.current, cx = cur.x + size.w / cur.s / 2, cy = cur.y + size.h / cur.s / 2   // keep the middle in place
    setZoom({ x: Math.max(0, cx - size.w / 2), y: Math.max(0, cy - size.h / 2), s: 1 })
  }
  useEffect(() => {
    const el = svg.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      zoomAt(Math.exp(e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)), e.clientX, e.clientY)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [zoomAt, pipelined])

  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<{ moved: boolean; dist?: number }>({ moved: false })
  const onPointerDown = (e: React.PointerEvent) => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    gesture.current = { moved: false }
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      gesture.current.dist = Math.hypot(a.x - b.x, a.y - b.y)
    }
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId)
    if (!prev) return
    const next = { x: e.clientX, y: e.clientY }
    pointers.current.set(e.pointerId, next)
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      const dist = Math.hypot(a.x - b.x, a.y - b.y)
      if (gesture.current.dist) zoomAt(gesture.current.dist / dist, (a.x + b.x) / 2, (a.y + b.y) / 2)
      gesture.current = { moved: true, dist }
      return
    }
    const dx = next.x - prev.x, dy = next.y - prev.y
    if (!gesture.current.moved && Math.hypot(dx, dy) < 3) return
    if (!gesture.current.moved) svg.current?.setPointerCapture(e.pointerId)
    gesture.current.moved = true
    setHover(null)
    const cur = atRef.current
    setZoom({ x: cur.x - dx / cur.s, y: cur.y - dy / cur.s, s: cur.s })
  }
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId)
    if (pointers.current.size < 2) gesture.current.dist = undefined
  }

  // ---------------------------------------------------------------- hover and click
  const show = (t: Target) => (e: React.PointerEvent) => {
    if (gesture.current.moved && pointers.current.size) return
    const r = box.current!.getBoundingClientRect()
    setHover({ ...t, x: e.clientX - r.left, y: e.clientY - r.top })
  }
  const pick = (t: Target) => (e: React.MouseEvent) => {
    e.stopPropagation()
    if (gesture.current.moved) return
    setSelected((s) => (s && s.kind === t.kind && s.id === t.id ? null : t))
  }
  const handlers = (t: Target) => ({ onPointerEnter: show(t), onPointerMove: show(t), onPointerLeave: () => setHover(null), onClick: pick(t) })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setSelected(null)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (!pipelined)
    return (
      <div className="flex h-full items-center justify-center rounded-md border border-line bg-surface">
        <EmptyState icon={Cpu} title="Datapath view: pipeline only">The datapath diagram shows the 5-stage pipeline. Switch the CPU model to the pipeline in Settings.</EmptyState>
      </div>
    )

  // ---------------------------------------------------------------- drawing order: idle, active, emphasised
  const state = (id: string): WireState => frame.wires[id] ?? { active: false }
  const visible = WIRES.filter((w) => showCtrl || w.kind === 'data' || state(w.id).emphasis)
  const rank = (id: string) => (state(id).emphasis ? 2 : state(id).active ? 1 : 0)
  const ordered = [...visible].sort((a, b) => rank(a.id) - rank(b.id))
  const look = (id: string) => {
    const w = WIRE[id], s = state(id)
    return { active: s.active, ctrl: w.kind === 'ctrl', stage: w.stage, emphasis: s.emphasis,
      dim: !!related && !related.wires.has(id), highlight: !!related?.wires.has(id) }
  }
  const junctionLook = (x: number, y: number) => {
    const w = ordered.filter((w) => w.pts.some(([px, py]) => px === x && py === y)).sort((a, b) => rank(b.id) - rank(a.id))[0]
    return w ? wireStroke(look(w.id)) : null
  }
  const historic = viewIdx !== null

  return (
    <div className="relative flex h-full min-h-[420px] gap-2">
      <div ref={box} className="relative min-w-0 flex-1 overflow-hidden rounded-md border border-line" style={{ background: 'var(--dp-canvas)' }}>
        <svg ref={svg} viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} preserveAspectRatio="xMinYMin meet" className="h-full w-full touch-none select-none" role="img"
             aria-label="Pipelined datapath: blocks and wires with this cycle's values"
             onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
             onClick={() => { if (!gesture.current.moved) setSelected(null) }}>
          <ArrowMarkers />
          <rect x={-2000} y={-2000} width={VIEW.w + 4000} height={VIEW.h + 4000} fill="url(#dp-dots)" />

          {/* stage columns and their header strips */}
          {STAGE_COLUMNS.map((c, i) => {
            const h = frame.headers[c.stage]
            const tone = STAGE_VAR[c.stage]
            const badge = !cycle ? null : h.state === 'bubble' ? ['bubble', 'var(--text-secondary)'] : h.state === 'flushed' ? ['flushed', 'var(--tone-red)']
              : h.state === 'stalled' ? ['stalled', 'var(--text-primary)'] : h.state === 'trap' ? [h.trap ?? 'trap', 'var(--tone-red)'] : null
            return (
              <g key={c.stage} pointerEvents="none">
                {i % 2 === 1 && <rect x={c.x0} y={0} width={c.x1 - c.x0} height={VIEW.h} fill="var(--text-primary)" opacity={0.012} />}
                <rect x={c.x0 + 4} y={4} width={c.x1 - c.x0 - 8} height={Y.headerH - 8} rx={4} fill="var(--bg-surface)" stroke="var(--border-subtle)" />
                <rect x={c.x0 + 4} y={4} width={3} height={Y.headerH - 8} rx={1.5} fill={tone} />
                <text x={c.x0 + 14} y={20} fontSize={11} fontWeight={600} fill={tone} fontFamily="var(--dp-mono)">{c.stage}</text>
                <text x={c.x0 + 14 + c.stage.length * 8 + 6} y={20} fontSize={10} fill="var(--text-secondary)" fontFamily="var(--dp-sans)">{STAGE_NAME[c.stage]}</text>
                {h.pc !== undefined && <text x={c.x1 - 10} y={20} textAnchor="end" fontSize={10} fill="var(--text-secondary)" fontFamily="var(--dp-mono)">{hex(h.pc).replace(/^0x0+(?=.)/, '0x')}</text>}
                <text x={c.x0 + 14} y={35} fontSize={11} fill={h.state === 'flushed' ? 'var(--text-muted)' : 'var(--text-primary)'} fontFamily="var(--dp-mono)"
                      textDecoration={h.state === 'flushed' ? 'line-through' : undefined}>
                  {h.text ? clip(h.text, Math.floor((c.x1 - c.x0 - 90) / 6.6)) : ''}
                </text>
                {badge && (
                  <g>
                    <rect x={c.x1 - 12 - badge[0].length * 6.1 - 8} y={25} width={badge[0].length * 6.1 + 8} height={15} rx={3} fill="var(--dp-canvas)" stroke={badge[1]} />
                    <text x={c.x1 - 12 - (badge[0].length * 6.1 + 8) / 2} y={36} textAnchor="middle" fontSize={10} fill={badge[1]} fontFamily="var(--dp-mono)">{badge[0]}</text>
                  </g>
                )}
              </g>
            )
          })}

          {PILLARS.map((p) => {
            const st = frame.pillars[p.id]
            return (
              <PillarShape key={p.id} x={p.x} top={Y.pillarTop} bottom={Y.pillarBot} width={PILLAR_W} stage={p.after} name={p.id} slots={p.slots}
                           hold={st?.hold} flush={st?.flush} bubble={!!cycle && st?.bubble} selected={selected?.id === p.id}
                           dim={!!related && !related.blocks.has(p.id)} handlers={handlers({ kind: 'pillar', id: p.id })} />
            )
          })}

          {ordered.map((w) => (
            <WireShape key={w.id} d={wirePath(w.pts)} look={look(w.id)} arrow={!!w.arrow || !!state(w.id).emphasis}
                       onEnter={show({ kind: 'wire', id: w.id })} onLeave={() => setHover(null)} onClick={pick({ kind: 'wire', id: w.id })} />
          ))}
          {JUNCTIONS.map(([x, y]) => {
            const s = junctionLook(x, y)
            return s && <circle key={`${x},${y}`} cx={x} cy={y} r={3} fill={s.stroke} opacity={s.opacity} pointerEvents="none" />
          })}

          {BLOCKS.map((b) => {
            const s = frame.blocks[b.id]
            return (
              <BlockShape key={b.id} b={b} active={!!s?.active} select={s?.select} op={s?.op} inner={s?.inner} selected={selected?.id === b.id}
                          dim={!!related && !related.blocks.has(b.id)} handlers={handlers({ kind: 'block', id: b.id })} />
            )
          })}
          {CONSTANTS.map((c) => (
            <g key={c.text} pointerEvents="none" opacity={related ? 0.3 : 1}>
              <rect x={c.x - 8} y={c.y - 8} width={16} height={16} rx={3} fill="var(--bg-elevated)" stroke="var(--border-default)" />
              <text x={c.x} y={c.y + 3.5} textAnchor="middle" fontSize={10} fill="var(--text-secondary)" fontFamily="var(--dp-mono)">{c.text}</text>
            </g>
          ))}
          {/* where an active bypass comes from */}
          {BYPASS_LABELS.filter((l) => state(l.wire).emphasis === 'forward' && (!related || related.wires.has(l.wire))).map((l) => {
            const w = l.text.length * 6.1 + 12
            return (
              <g key={l.wire} pointerEvents="none">
                <rect x={l.x - w / 2} y={l.y - 8} width={w} height={16} rx={8} fill="var(--dp-canvas)" stroke="var(--tone-pink)" />
                <text x={l.x} y={l.y + 3.5} textAnchor="middle" fontSize={10} fill="var(--tone-pink)" fontFamily="var(--dp-mono)">{l.text}</text>
              </g>
            )
          })}

          {/* value labels */}
          {labels && ordered.map((w) => {
            const s = state(w.id)
            if (!s.active || (s.value === undefined && !s.text) || (related && !related.wires.has(w.id))) return null
            const text = w.kind === 'ctrl' || (s.text && (w.bits ?? 32) < 32) ? s.text ?? '' : shortHex(s.value ?? 0)
            if (!text) return null
            const [x, y] = labelAnchor(w)
            const width = text.length * 6.1 + 8
            const color = s.emphasis === 'stall' ? 'var(--text-secondary)' : s.emphasis ? wireStroke(look(w.id)).stroke : STAGE_VAR[w.stage]
            return (
              <g key={`l-${w.id}`} pointerEvents="none">
                <rect x={x - width / 2} y={y - 17} width={width} height={14} rx={3} fill="var(--dp-canvas)" stroke={color} strokeWidth={0.75} />
                <text x={x} y={y - 6.5} textAnchor="middle" fontSize={10} fill="var(--text-primary)" fontFamily="var(--dp-mono)">{text}</text>
              </g>
            )
          })}
        </svg>

        {/* view controls */}
        <div className="absolute right-2 bottom-2 flex max-w-[calc(100%-16px)] items-center gap-0.5 overflow-x-auto rounded-md border border-line bg-surface/95 p-1 shadow-sm">
          <IconButton icon={ChevronLeft} label="Previous recorded cycle" disabled={idx <= 0} onClick={() => setViewIdx(Math.max(0, idx - 1))} />
          <span className="num min-w-20 shrink-0 px-1 text-center text-xs text-fg-2">
            {cycle ? <>cycle <span className={historic ? 'font-semibold text-fg underline decoration-dotted underline-offset-2' : 'text-fg'}>{cycle.cycle.toLocaleString()}</span></> : 'no cycles'}
          </span>
          <IconButton icon={ChevronRight} label="Next recorded cycle" disabled={!historic} onClick={() => setViewIdx(idx + 1 >= history.length - 1 ? null : idx + 1)} />
          {historic && (
            <Tip content="Back to the newest cycle">
              <button type="button" onClick={() => setViewIdx(null)}
                      className="flex h-7 shrink-0 items-center gap-1 rounded px-2 text-xs text-fg hover:bg-hover">
                <ArrowRightToLine className="size-3.5" aria-hidden /> Latest
              </button>
            </Tip>
          )}
          <div className="mx-0.5 h-5 w-px shrink-0 bg-line" />
          <IconButton icon={Maximize} label="Fit the whole datapath" onClick={() => setZoom('fit')}
                      className={zoom === 'fit' ? 'bg-hover text-fg' : undefined} aria-pressed={zoom === 'fit'} />
          <IconButton icon={Minus} label="Zoom out" onClick={() => zoomAt(1.25)} />
          <Tip content="Actual size: 100% draws labels at their designed size">
            <button type="button" onClick={actualSize} className="num h-7 w-12 rounded text-2xs text-fg-2 hover:bg-hover">
              {Math.round(at.s * 100)}%
            </button>
          </Tip>
          <IconButton icon={Plus} label="Zoom in" onClick={() => zoomAt(0.8)} />
          <div className="mx-0.5 h-5 w-px bg-line" />
          <IconButton icon={Tags} label={labels ? 'Hide wire values' : 'Show wire values'} onClick={() => setLabels(!labels)}
                      className={labels ? 'bg-hover text-fg' : undefined} aria-pressed={labels} />
          <IconButton icon={Waypoints} label={showCtrl ? 'Hide control lines' : 'Show control lines'} onClick={() => setShowCtrl(!showCtrl)}
                      className={showCtrl ? 'bg-hover text-fg' : undefined} aria-pressed={showCtrl} />
        </div>

        <Legend />
        {!cycle && (
          <p className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 rounded-lg border border-line bg-canvas/90 px-3.5 py-2 text-xs whitespace-nowrap text-fg">
            Step (F10) to see data flow through the datapath.
          </p>
        )}
        {hover && <Tooltip target={hover} frame={frame} x={hover.x} y={hover.y} boxW={box.current?.clientWidth ?? 0} />}
      </div>

      {selected && (
        <Inspector target={selected} frame={frame} onClose={() => setSelected(null)} onSelect={setSelected} compact={compact} />
      )}
    </div>
  )
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, Math.max(1, n - 1)) + '…' : s)

// ---------------------------------------------------------------- hover tooltip
function describeValue(v: number) {
  const signed = v | 0, unsigned = v >>> 0
  return signed === unsigned ? `${signed}` : `${signed} / ${unsigned}`
}

function Tooltip({ target, frame, x, y, boxW }: { target: Target; frame: ReturnType<typeof frameOf>; x: number; y: number; boxW: number }) {
  let title = '', body: ReactNode = null
  if (target.kind === 'wire') {
    const w = WIRE[target.id], s = frame.wires[target.id]
    title = w.name
    body = !s?.active && s?.value === undefined && !s?.text ? <span className="text-fg-2">idle this cycle</span> : (
      <>
        {s?.value !== undefined && (w.bits ?? 32) === 32 && <div className="num text-fg">{hex(s.value)} <span className="text-fg-2">{describeValue(s.value)}</span></div>}
        {s?.text && <div className="num text-fg">{s.text}</div>}
        {!s?.text && s?.value !== undefined && (w.bits ?? 32) < 32 && <div className="num text-fg">{s.value}</div>}
        {s?.value !== undefined && INSTR_WIRES.has(target.id) && <BitFields word={s.value} />}
        {!s?.active && <div className="text-fg-2">not used by this instruction</div>}
      </>
    )
  } else if (target.kind === 'block') {
    const b = BLOCK[target.id], s = frame.blocks[target.id]
    title = b.name
    body = s?.rows.length ? <Rows rows={s.rows.slice(0, 4)} /> : <span className="text-fg-2">idle this cycle</span>
  } else {
    const p = frame.pillars[target.id]
    title = `${target.id} pipeline register`
    body = p?.rows.length ? <Rows rows={p.rows.slice(0, 5)} /> : <span className="text-fg-2">holds a bubble</span>
  }
  const left = x + 280 > boxW ? Math.max(4, x - 270) : x + 14
  return (
    <div className="pointer-events-none absolute z-20 w-64 rounded-md border border-line bg-elevated px-3 py-2 text-xs shadow-lg" style={{ left, top: y + 14 }}>
      <div className="mb-1 font-medium text-fg">{title}</div>
      {body}
      <div className="mt-1.5 text-2xs text-fg-2">Click to pin</div>
    </div>
  )
}

function Rows({ rows }: { rows: [string, string][] }) {
  return (
    <table className="w-full">
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k}><td className="py-0.5 pr-3 align-top whitespace-nowrap text-fg-2">{k}</td><td className="num py-0.5 break-all text-fg">{v}</td></tr>
        ))}
      </tbody>
    </table>
  )
}

/** The instruction word as its fields (R-type layout, with I/S/B/U/J readings left to the immediate generator). */
function BitFields({ word }: { word: number }) {
  const w = word >>> 0
  const f = (hi: number, lo: number) => (w >>> lo) & ((1 << (hi - lo + 1)) - 1)
  const fields: [string, number, number, number][] = [['funct7', 31, 25, f(31, 25)], ['rs2', 24, 20, f(24, 20)], ['rs1', 19, 15, f(19, 15)],
    ['funct3', 14, 12, f(14, 12)], ['rd', 11, 7, f(11, 7)], ['opcode', 6, 0, f(6, 0)]]
  return (
    <div className="mt-1.5 flex overflow-hidden rounded border border-line text-center">
      {fields.map(([name, hi, lo, v]) => (
        <div key={name} className="min-w-0 border-r border-line px-1 py-0.5 last:border-0" style={{ flex: hi - lo + 1 }}>
          <div className="num text-[9px] text-fg-2">{hi}:{lo}</div>
          <div className="num text-2xs text-fg">{v.toString(2).padStart(hi - lo + 1, '0').slice(-7)}</div>
          <div className="truncate text-[9px] text-fg-2">{name}</div>
        </div>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------- inspector
function Inspector({ target, frame, onClose, onSelect, compact }:
  { target: Target; frame: ReturnType<typeof frameOf>; onClose: () => void; onSelect: (t: Target) => void; compact: boolean }) {
  let title = '', stage: StageName = 'IF', about = '', rows: [string, string][] = [], extra: ReactNode = null
  if (target.kind === 'wire') {
    const w = WIRE[target.id], s = frame.wires[target.id]
    title = w.name
    stage = w.stage
    about = `${w.kind === 'ctrl' ? 'Control signal' : (w.bits ?? 32) === 32 ? '32-bit bus' : `${w.bits}-bit field`} from ${endName(w.ends[0])} to ${endName(w.ends[1])}.`
    if (s?.value !== undefined && (w.bits ?? 32) === 32) rows = [['Hex', hex(s.value)], ['Signed', String(s.value | 0)], ['Unsigned', String(s.value >>> 0)]]
    else if (s?.value !== undefined) rows = [['Value', String(s.value)]]
    if (s?.text) rows.push(['Meaning', s.text])
    rows.push(['State', s?.emphasis === 'forward' ? 'forwarding' : s?.emphasis === 'stall' ? 'stall asserted' : s?.emphasis === 'flush' ? 'flush / redirect' : s?.active ? 'active' : 'idle'])
    if (s?.value !== undefined && INSTR_WIRES.has(target.id)) extra = <BitFields word={s.value} />
    extra = (
      <>
        {extra}
        <Connections ids={w.ends.filter(Boolean)} onSelect={onSelect} />
      </>
    )
  } else if (target.kind === 'block') {
    const b = BLOCK[target.id], s = frame.blocks[target.id]
    title = b.name
    stage = b.stage
    about = b.about
    rows = s?.rows ?? []
    extra = <WireList id={target.id} frame={frame} onSelect={onSelect} />
  } else {
    const p = PILLARS.find((x) => x.id === target.id)!
    const s = frame.pillars[target.id]
    title = `${target.id} pipeline register`
    stage = p.after
    about = `Latches everything the instruction leaving ${p.after} needs later. During this cycle it holds the instruction in the next stage.` +
      (s?.hold ? ' Held this cycle by the hazard unit (stall).' : '') + (s?.flush ? ' Flushed this cycle by a misprediction.' : '')
    rows = s?.rows ?? []
    extra = <WireList id={target.id} frame={frame} onSelect={onSelect} />
  }
  return (
    <aside className={cn('flex flex-col overflow-hidden rounded-md border border-line bg-surface',
      compact ? 'absolute inset-x-0 bottom-0 z-30 max-h-[55%] shadow-2xl' : 'w-80 shrink-0')} aria-label="Inspector">
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
        <span className={cn('num rounded px-1.5 text-2xs font-semibold', TONE[STAGE_TONE[stage]].pill)}>{stage}</span>
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium">{title}</h2>
        <IconButton icon={X} label="Close (Esc)" onClick={onClose} />
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3 text-xs">
        <p className="leading-5 text-fg-2">{about}</p>
        {rows.length > 0 ? <Rows rows={rows} /> : <p className="text-fg-2">Idle this cycle.</p>}
        {extra}
      </div>
    </aside>
  )
}

const endName = (id: string) => (id ? BLOCK[id]?.name ?? `${id} register` : 'a branch point')

function Connections({ ids, onSelect }: { ids: string[]; onSelect: (t: Target) => void }) {
  return (
    <div>
      <h3 className="mb-1 text-2xs font-medium text-fg-2">Connects</h3>
      <ul className="space-y-0.5">
        {ids.map((id) => (
          <li key={id}>
            <button type="button" className="text-fg-2 underline decoration-line-strong underline-offset-2 hover:text-fg"
                    onClick={() => onSelect({ kind: BLOCK[id] ? 'block' : 'pillar', id })}>{endName(id)}</button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function WireList({ id, frame, onSelect }: { id: string; frame: ReturnType<typeof frameOf>; onSelect: (t: Target) => void }) {
  const wires = WIRES.filter((w) => w.ends.includes(id))
  if (!wires.length) return null
  return (
    <div>
      <h3 className="mb-1 text-2xs font-medium text-fg-2">Wires</h3>
      <ul className="space-y-0.5">
        {wires.map((w) => {
          const s = frame.wires[w.id]
          const dir = w.ends[1] === id ? 'in' : 'out'
          return (
            <li key={w.id} className="flex items-baseline gap-2">
              <span className="w-6 shrink-0 text-2xs text-fg-2">{dir}</span>
              <button type="button" onClick={() => onSelect({ kind: 'wire', id: w.id })}
                      className={cn('min-w-0 flex-1 truncate text-left hover:text-fg', s?.active ? 'text-fg-2' : 'text-fg-2')}>{w.name}</button>
              <span className="num shrink-0 text-fg">{s?.active ? (s.text && (w.bits ?? 32) < 32 ? s.text : s.value !== undefined ? hex(s.value) : s.text ?? '') : ''}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function Legend() {
  const items: [string, string, boolean?][] = [['IF', STAGE_VAR.IF], ['ID', STAGE_VAR.ID], ['EX', STAGE_VAR.EX], ['MEM', STAGE_VAR.MEM], ['WB', STAGE_VAR.WB],
    ['forward', 'var(--tone-pink)'], ['stall', 'hatch'], ['flush', 'var(--tone-red)'], ['control', 'var(--text-muted)', true], ['idle', 'var(--dp-idle)']]
  return (
    <div className="pointer-events-none absolute bottom-2 left-2 hidden max-w-[calc(100%-470px)] flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-line bg-surface/95 px-2.5 py-1.5 text-2xs text-fg-2 md:flex">
      {items.map(([name, color, dashed]) => (
        <span key={name} className="flex items-center gap-1.5">
          {color === 'hatch'
            ? <span className="hatch-stall h-1.5 w-4 rounded-[1px]" aria-hidden />
            : <svg width="16" height="4" aria-hidden><path d="M0,2 H16" stroke={color} strokeWidth={2} strokeDasharray={dashed ? '3 3' : undefined} /></svg>}
          {name}
        </span>
      ))}
    </div>
  )
}
