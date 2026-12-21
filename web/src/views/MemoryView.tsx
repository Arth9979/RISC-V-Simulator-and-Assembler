import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Search } from 'lucide-react'
import { cn, Pill, Segmented, Tip } from '../ui/primitives'

// header cells without their own border: the header row draws one rule across the column gaps
const hcell = 'flex h-7 items-center px-2 text-2xs font-medium whitespace-nowrap text-fg-2'
import { parseAddress, shortHex } from '../format'
import type { MemAccess, Region } from '../sim/types'

const ROW_BYTES = 16
const MAX_ROWS = 65536 // 1 MiB per view

interface Props {
  fetch: (addr: number, words: number) => Promise<number[]>
  regions: Region[]
  symbols: Record<string, number>
  pc: number
  sp: number
  brk: number | null
  access: MemAccess | undefined
  cycle: number
  version: number
  jump: { addr: number; nonce: number } | null
  picker?: ReactNode            // which process's memory (when there are several)
}

type Unit = 'word' | 'byte'
type Format = 'hex' | 'dec' | 'ascii'
interface View { name: string; start: number; end: number }

const hex2 = (b: number) => b.toString(16).padStart(2, '0')
const hex8 = (w: number) => (w >>> 0).toString(16).padStart(8, '0')
const ascii = (b: number) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '·')

export function MemoryView({ fetch, regions, symbols, pc, sp, brk, access, cycle, version, jump, picker }: Props) {
  const regionView = (name: string): View | null => {
    const r = regions.find((x) => x.name === name)
    if (!r) return null
    const end = Math.max(r.end, r.start + 256) // an empty heap still shows its first bytes
    return { name, start: r.start, end: Math.min(end, r.start + MAX_ROWS * ROW_BYTES) }
  }
  const [view, setView] = useState<View>(() => regionView('data') ?? regionView('code') ?? { name: 'data', start: 0x10000000, end: 0x10000400 })
  const [unit, setUnit] = useState<Unit>('word')
  const [format, setFormat] = useState<Format>('hex')
  const [query, setQuery] = useState('')
  const [bad, setBad] = useState(false)
  const [words, setWords] = useState<Map<number, number>>(new Map())
  const scroller = useRef<HTMLDivElement>(null)

  const rows = Math.max(1, Math.ceil((view.end - view.start) / ROW_BYTES))
  const virtual = useVirtualizer({ count: rows, getScrollElement: () => scroller.current, estimateSize: () => 24, overscan: 16 })
  const items = virtual.getVirtualItems()
  const first = items[0]?.index ?? 0
  const last = items[items.length - 1]?.index ?? 0

  // fetch the visible rows (and again after every step)
  useEffect(() => {
    let live = true
    const from = view.start + first * ROW_BYTES
    const count = ((last - first + 1) * ROW_BYTES) / 4
    fetch(from, count).then((ws) => {
      if (!live) return
      setWords((old) => {
        const m = new Map(old)
        ws.forEach((w, i) => m.set(from + 4 * i, w))
        return m
      })
    })
    return () => {
      live = false
    }
  }, [fetch, view.start, first, last, version])

  useEffect(() => setWords(new Map()), [view.start, view.end])

  const goTo = (addr: number) => {
    const aligned = (addr & ~(ROW_BYTES - 1)) >>> 0
    const r = regions.find((x) => aligned >= x.start && aligned < Math.max(x.end, x.start + 256))
    const v: View = r ? regionView(r.name)! : { name: 'address', start: Math.max(0, aligned - 2048), end: Math.min(0x100000000, aligned + 2048) }
    setView(v)
    requestAnimationFrame(() => virtual.scrollToIndex(Math.floor((aligned - v.start) / ROW_BYTES), { align: 'center' }))
  }

  useEffect(() => {
    if (jump) goTo(jump.addr)
    // only when a new jump is requested
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump?.nonce])

  const search = () => {
    const a = parseAddress(query, symbols)
    setBad(a === null)
    if (a !== null) goTo(a)
  }

  const pointers = useMemo(() => {
    const m = new Map<number, { label: string; tone: 'blue' | 'green' | 'purple' }[]>()
    const add = (addr: number | null, label: string, tone: 'blue' | 'green' | 'purple') => {
      if (addr === null) return
      const row = (addr & ~(ROW_BYTES - 1)) >>> 0
      m.set(row, [...(m.get(row) ?? []), { label, tone }])
    }
    add(pc, 'PC', 'blue')
    add(sp, 'SP', 'green')
    add(brk, 'BRK', 'purple')
    return m
  }, [pc, sp, brk])

  const byteAt = (addr: number) => {
    const w = words.get(addr & ~3)
    return w === undefined ? undefined : (w >>> (8 * (addr & 3))) & 0xff
  }
  const accessed = (addr: number, size: number) =>
    access && addr < access.addr + access.size && access.addr < addr + size ? (access.write ? 'flash-write' : 'flash-read') : ''

  const cellsPerRow = unit === 'word' ? 4 : 16
  const cellBytes = unit === 'word' ? 4 : 1
  const fmtWord = (w: number) => format === 'hex' ? hex8(w) : format === 'dec' ? String(w | 0)
    : [0, 1, 2, 3].map((k) => ascii((w >>> (8 * k)) & 0xff)).join('')
  const fmtByte = (b: number) => format === 'hex' ? hex2(b) : format === 'dec' ? String(b) : ascii(b)
  // fixed columns, grouped on the left (the address column also holds the PC / SP / BRK markers)
  const gridCols = unit === 'word'
    ? 'grid-cols-[150px_repeat(4,96px)_140px] gap-x-4'
    : 'grid-cols-[150px_repeat(16,26px)_140px] gap-x-1'

  const segments = (['code', 'data', 'heap', 'stack'] as const).map((n) => ({ n, v: regionView(n) }))

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1.5">
        {picker}
        <div className="flex gap-1" role="group" aria-label="Jump to segment">
          {segments.map(({ n, v }) => (
            <Tip key={n} content={v ? <>{n[0].toUpperCase() + n.slice(1)} starts at <span className="num">{shortHex(v.start)}</span></> : `No ${n} segment`}>
              <button type="button" aria-disabled={!v} onClick={() => v && setView(v)}
                      className={cn('h-6 rounded border px-2 text-xs font-medium capitalize transition-colors aria-disabled:opacity-35',
                        view.name === n ? 'border-line-strong bg-hover text-fg' : 'border-line bg-elevated text-fg-2 hover:text-fg')}>
                {n}
              </button>
            </Tip>
          ))}
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-fg-2" aria-hidden />
          <input value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()}
                 placeholder="Go to address or label" aria-label="Go to address or label"
                 className={cn('control num w-48 pl-7 placeholder:font-sans placeholder:text-fg-2', bad && 'border-tred')} />
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Segmented label="Cell size" value={unit} onChange={setUnit}
                     options={[{ value: 'word', label: 'Word' }, { value: 'byte', label: 'Byte' }]} />
          <Segmented label="Display format" value={format} onChange={setFormat}
                     options={[{ value: 'hex', label: 'Hex' }, { value: 'dec', label: 'Dec' }, { value: 'ascii', label: 'ASCII' }]} />
        </div>
      </div>
      <div className="flex items-center gap-2 border-b border-line-subtle px-3 py-1 text-2xs text-fg-2">
        <span className="font-medium text-fg-2 capitalize">{view.name}</span>
        <span className="num">{shortHex(view.start)} – {shortHex(view.end - 1)}</span>
        <span className="num">({(view.end - view.start).toLocaleString()} bytes)</span>
        <span className="ml-auto flex items-center gap-3">
          <span className="flex items-center gap-1"><span className="size-2 rounded-xs bg-tblue" />read this cycle</span>
          <span className="flex items-center gap-1"><span className="size-2 rounded-xs bg-tgreen" />written this cycle</span>
        </span>
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto">
        <div className={cn('sticky top-0 z-10 grid min-w-max border-b border-line bg-surface', gridCols)}>
          <div className={hcell}>Address</div>
          {Array.from({ length: cellsPerRow }, (_, i) => (
            <div key={i} className={cn(hcell, 'num justify-end')}>+{(i * cellBytes).toString(16).toUpperCase()}</div>
          ))}
          <div className={hcell}>ASCII</div>
        </div>
        <div className="relative min-w-max" style={{ height: virtual.getTotalSize() }}>
          {items.map((it) => {
            const row = (view.start + it.index * ROW_BYTES) >>> 0
            const ptr = pointers.get(row)
            const bytes = Array.from({ length: ROW_BYTES }, (_, k) => byteAt(row + k))
            return (
              <div key={row} className={cn('absolute inset-x-0 grid items-center border-b border-line-subtle text-xs', gridCols, ptr && 'bg-elevated')}
                   style={{ top: it.start, height: it.size }}>
                <div className="flex items-center gap-1.5 px-2">
                  <span className="num text-fg-2">{hex8(row)}</span>
                  {ptr?.map((p) => <Pill key={p.label} tone={p.tone}>{p.label}</Pill>)}
                </div>
                {Array.from({ length: cellsPerRow }, (_, c) => {
                  const addr = row + c * cellBytes
                  const flash = accessed(addr, cellBytes)
                  let text = '········'.slice(0, unit === 'word' ? 8 : 2)
                  let zero = true
                  if (unit === 'word') {
                    const w = words.get(addr)
                    if (w !== undefined) { text = fmtWord(w); zero = w === 0 }
                  } else {
                    const b = bytes[c]
                    if (b !== undefined) { text = fmtByte(b); zero = b === 0 }
                  }
                  return (
                    <div key={flash ? `${c}-${cycle}` : c} className="num pr-0.5 text-right">
                      {/* the read / write highlight hugs the value rather than filling the cell */}
                      <span className={cn('rounded px-1.5 py-0.5', zero ? 'text-fg-3' : 'text-fg', flash)}>{text}</span>
                    </div>
                  )
                })}
                <div className="num px-2 tracking-wider text-fg-2">
                  {bytes.map((b) => (b === undefined ? ' ' : ascii(b))).join('')}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
