import { useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Download, ListTree, Search } from 'lucide-react'
import { Button, cn, CountBadge, EmptyState, Pill, th } from '../ui/primitives'
import { EVENT_LABEL, EVENT_TONE } from '../ui/semantics'
import { shortHex } from '../format'
import type { EventKind, SimEvent } from '../sim/types'

type Category = 'all' | 'page-fault' | 'eviction' | 'syscall' | 'context-switch' | 'sleep' | 'trap' | 'exit'
const CATEGORIES: { id: Category; label: string; kinds: EventKind[] }[] = [
  { id: 'all', label: 'All', kinds: [] },
  { id: 'page-fault', label: 'Page fault', kinds: ['page-fault'] },
  { id: 'eviction', label: 'Eviction', kinds: ['eviction'] },
  { id: 'syscall', label: 'Syscall', kinds: ['syscall'] },
  { id: 'context-switch', label: 'Switch / queue', kinds: ['context-switch', 'level'] },
  { id: 'sleep', label: 'Sleep / idle', kinds: ['sleep', 'wake', 'idle'] },
  { id: 'trap', label: 'Trap / kill', kinds: ['kill', 'breakpoint'] },
  { id: 'exit', label: 'Exit', kinds: ['exit'] },
]
const GRID = 'grid-cols-[88px_48px_120px_minmax(320px,1fr)_96px]'

interface Props {
  events: SimEvent[]
  total: number
  onJump: (addr: number) => void
}

export function EventsView({ events, total, onJump }: Props) {
  const [category, setCategory] = useState<Category>('all')
  const [query, setQuery] = useState('')
  const [follow, setFollow] = useState(true)
  const scroller = useRef<HTMLDivElement>(null)

  const counts = useMemo(() => {
    const c = new Map<EventKind, number>()
    for (const e of events) c.set(e.kind, (c.get(e.kind) ?? 0) + 1)
    return c
  }, [events])
  const shown = useMemo(() => {
    const kinds = CATEGORIES.find((c) => c.id === category)!.kinds
    const q = query.trim().toLowerCase()
    return events.filter((e) => (kinds.length === 0 || kinds.includes(e.kind)) && (!q || e.text.toLowerCase().includes(q) || String(e.cycle).includes(q)))
  }, [events, category, query])

  const virtual = useVirtualizer({ count: shown.length, getScrollElement: () => scroller.current, estimateSize: () => 28, overscan: 16 })
  useEffect(() => {
    if (follow && shown.length) virtual.scrollToIndex(shown.length - 1, { align: 'end' })
  }, [follow, shown.length, virtual])

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(shown, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'rvsim-events.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  if (events.length === 0)
    return (
      <EmptyState icon={ListTree} title="No kernel events yet">
        System calls, page faults, evictions, context switches, kills and exits appear here as the program runs.
      </EmptyState>
    )

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1.5">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-fg-3" aria-hidden />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter events" aria-label="Filter events"
                 className="control w-44 pl-7" />
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Event categories">
          {CATEGORIES.map((c) => {
            const n = c.id === 'all' ? events.length : c.kinds.reduce((s, k) => s + (counts.get(k) ?? 0), 0)
            if (c.id !== 'all' && n === 0) return null
            return (
              <button key={c.id} type="button" onClick={() => setCategory(c.id)} aria-pressed={category === c.id}
                      className={cn('inline-flex h-6 items-center gap-1.5 rounded border px-2 text-xs font-medium transition-colors',
                        category === c.id ? 'border-line-strong bg-hover text-fg' : 'border-line bg-elevated text-fg-2 hover:text-fg')}>
                {c.label}
                <span className={cn('num text-2xs', 'text-fg-3')}>{n.toLocaleString()}</span>
              </button>
            )
          })}
        </div>
        <label className="ml-auto flex items-center gap-1.5 text-xs text-fg-2">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} className="accent-[var(--accent-focus)]" />
          Auto-scroll
        </label>
        <Button size="sm" icon={Download} onClick={exportJson}>Export JSON</Button>
      </div>
      {total > events.length && (
        <p className="border-b border-line-subtle px-3 py-1 text-2xs text-fg-3">
          Showing the first {events.length.toLocaleString()} of {total.toLocaleString()} events.
        </p>
      )}
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto scroll-thin">
        <div className={cn('sticky top-0 z-10 grid min-w-max', GRID)}>
          <div className={cn(th, 'flex items-center justify-end')}>Cycle</div>
          <div className={cn(th, 'flex items-center')}>PID</div>
          <div className={cn(th, 'flex items-center')}>Type</div>
          <div className={cn(th, 'flex items-center')}>Details</div>
          <div className={cn(th, 'flex items-center')}>Address</div>
        </div>
        <div className="relative min-w-max" style={{ height: virtual.getTotalSize() }}>
          {virtual.getVirtualItems().map((v) => {
            const e = shown[v.index]
            const clickable = e.addr !== undefined
            return (
              <div key={v.index}
                   className={cn('absolute inset-x-0 grid items-center border-b border-line-subtle text-xs', GRID, clickable && 'cursor-pointer hover:bg-hover')}
                   style={{ top: v.start, height: v.size }}
                   onClick={clickable ? () => onJump(e.addr!) : undefined}
                   title={clickable ? 'Show this address in the Memory tab' : undefined}>
                <span className="num px-2 text-right text-fg-3">{e.cycle.toLocaleString()}</span>
                <span className="num px-2">{e.pid}</span>
                <span className="px-2"><Pill tone={EVENT_TONE[e.kind]}>{EVENT_LABEL[e.kind]}</Pill></span>
                <span className="truncate px-2 text-fg">{e.text}</span>
                <span className="num px-2 text-tblue">{clickable ? shortHex(e.addr!) : ''}</span>
              </div>
            )
          })}
        </div>
      </div>
      <div className="flex items-center gap-2 border-t border-line px-3 py-1 text-2xs text-fg-3">
        <CountBadge>{shown.length.toLocaleString()}</CountBadge> shown
      </div>
    </div>
  )
}
