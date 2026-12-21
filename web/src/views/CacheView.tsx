// Caches: what each cache holds (sets x ways), the access made this cycle broken into tag, set index and
// offset, and the running statistics.
import { useEffect, useMemo, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Layers } from 'lucide-react'
import type { CacheAccess, CacheDetail, CacheView as CacheState } from '../sim/types'
import { Button, cn, EmptyState, Kpi, Pill, RecencyRank, Section } from '../ui/primitives'
import { rateTone } from '../ui/semantics'
import { plural } from '../format'

const hex = (v: number, pad = 8) => '0x' + (v >>> 0).toString(16).padStart(pad, '0')
const short = (v: number) => '0x' + (v >>> 0).toString(16)
const kib = (v: number) => (v >= 1024 ? `${v / 1024} KiB` : `${v} B`)
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : '–')
const ROW_H = 30

interface Props {
  detail: CacheDetail | null
  access?: { i?: CacheAccess; d?: CacheAccess }
  cycle: number
  enabled: boolean
  onEnable: () => void
}

export function CachesView({ detail, access, cycle, enabled, onEnable }: Props) {
  if (!enabled)
    return (
      <div className="flex h-full items-center justify-center rounded-md border border-line bg-surface">
        <EmptyState icon={Layers} title="Caches are off" action={<Button variant="primary" onClick={onEnable}>Enable 1 KiB I- and D-caches</Button>}>
          Every memory access takes one cycle. Turn the caches on to see hits, misses, evictions and write-backs, and what they
          cost; sizes and policies are in Settings. This restarts the program.
        </EmptyState>
      </div>
    )
  if (!detail || (!detail.icache && !detail.dcache))
    return (
      <div className="flex h-full items-center justify-center rounded-md border border-line bg-surface">
        <EmptyState icon={Layers} title="Not started">Step or run the program to fill the caches.</EmptyState>
      </div>
    )
  const all: [string, CacheState | null, CacheAccess | undefined][] = [['Instruction cache', detail.icache, access?.i], ['Data cache', detail.dcache, access?.d]]
  const caches = all.filter((c): c is [string, CacheState, CacheAccess | undefined] => !!c[1])
  return (
    <div className="flex min-h-0 flex-col gap-2 md:h-full">
      <div className={cn('grid shrink-0 gap-2', caches.length > 1 ? 'grid-cols-2 lg:grid-cols-4' : 'grid-cols-2')}>
        {caches.map(([name, c]) => (
          <Kpi key={name} label={`${name.split(' ')[0]} hit rate`} value={pct(c.stats.hits, c.stats.accesses)}
               sub={`${plural(c.stats.hits, 'hit')} · ${plural(c.stats.misses, 'miss', 'misses')}`} tone={rateTone(c.stats.hits, c.stats.accesses)} />
        ))}
        {caches.map(([name, c]) => (
          <Kpi key={name + 's'} label={`${name.split(' ')[0]} stall cycles`} value={c.stats.stallCycles.toLocaleString()}
               sub={`Miss penalty: ${detail.memoryCycles} cycles`} />
        ))}
      </div>
      <div className={cn('grid min-h-0 flex-1 gap-2', caches.length > 1 && 'lg:grid-cols-2')}>
        {caches.map(([name, c, a]) => <CachePanel key={name} name={name} cache={c} access={a} cycle={cycle} memoryCycles={detail.memoryCycles} />)}
      </div>
    </div>
  )
}

function CachePanel({ name, cache, access, cycle, memoryCycles }: { name: string; cache: CacheState; access?: CacheAccess; cycle: number; memoryCycles: number }) {
  const scroller = useRef<HTMLDivElement>(null)
  const rows = useVirtualizer({ count: cache.sets, getScrollElement: () => scroller.current, estimateSize: () => ROW_H, overscan: 8 })
  // Keep the set being accessed in view.
  useEffect(() => {
    if (access) rows.scrollToIndex(access.set, { align: 'auto' })
  }, [access, cycle, rows])
  // recency within each set: 1 = most recently used (LRU) or loaded (FIFO); the highest number goes next
  const order = useMemo(() => {
    const out: number[] = Array.from({ length: cache.lines.length }, () => 0)
    for (let s = 0; s < cache.sets; s++) {
      const ways = Array.from({ length: cache.ways }, (_, w) => s * cache.ways + w).filter((i) => cache.lines[i][0])
      const key = (i: number) => (cache.replacement === 'lru' ? cache.lines[i][3] : cache.lines[i][4])
      ways.sort((x, y) => key(y) - key(x)).forEach((i, k) => { out[i] = k + 1 })
    }
    return out
  }, [cache])
  const kind = cache.sets === 1 && cache.ways > 1 ? 'fully associative' : cache.ways === 1 ? 'direct-mapped' : `${cache.ways}-way`

  return (
    <Section title={name} className="min-h-[420px] md:min-h-0" bodyClassName="flex flex-col overflow-hidden"
             actions={<span className="num text-2xs text-fg-2">{kib(cache.size)} · {cache.block} B blocks · {kind} · {cache.replacement.toUpperCase()} · {cache.write}</span>}>
      <AccessCard cache={cache} access={access} memoryCycles={memoryCycles} />
      <div className="num flex h-7 shrink-0 items-center border-y border-line bg-elevated text-2xs text-fg-2">
        <span className="w-14 shrink-0 px-3">set</span>
        {Array.from({ length: Math.min(cache.ways, 8) }, (_, w) => <span key={w} className="min-w-28 flex-1 px-2">way {w}</span>)}
        {cache.ways > 8 && <span className="px-2">+{cache.ways - 8} more →</span>}
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto">
        <div className="relative" style={{ height: rows.getTotalSize(), minWidth: 56 + cache.ways * 112 }}>
          {rows.getVirtualItems().map((v) => {
            const s = v.index
            const here = access?.set === s
            return (
              <div key={s} className={cn('absolute inset-x-0 flex items-stretch border-b border-line-subtle', here && 'bg-hover')} style={{ top: v.start, height: ROW_H }}>
                <span className={cn('num flex w-14 shrink-0 items-center px-3 text-2xs', here ? 'text-fg' : 'text-fg-2')}>{s}</span>
                {Array.from({ length: cache.ways }, (_, w) => {
                  const i = s * cache.ways + w
                  const [valid, dirty, tag] = cache.lines[i]
                  const touched = here && access!.way === w
                  const flash = touched ? (access!.hit ? 'flash-write' : 'flash-bad') : undefined
                  return (
                    <div key={touched ? `${w}-${cycle}` : w}
                         className={cn('num flex min-w-28 flex-1 items-center gap-1.5 border-l border-line-subtle px-2 text-2xs', flash,
                           touched && 'ring-1 ring-inset', touched && (access!.hit ? 'ring-tgreen/60' : 'ring-tred/60'))}
                         title={valid ? `tag ${short(tag)} · block ${hex((tag * cache.sets + s) * cache.block)}${dirty ? ' · dirty' : ''}` : 'empty'}>
                      {valid ? (
                        <>
                          <span className="text-fg">{short(tag)}</span>
                          <span className="truncate text-fg-2">{short((tag * cache.sets + s) * cache.block)}</span>
                          <span className="ml-auto flex items-center gap-1">
                            {dirty && <span className="rounded-[3px] bg-tamber-bg px-1 text-[10px] text-tamber">D</span>}
                            {cache.ways > 1 && <RecencyRank policy={cache.replacement === 'lru' ? 'lru' : 'fifo'} n={order[i]} />}
                          </span>
                        </>
                      ) : <span className="text-fg-3">–</span>}
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
    </Section>
  )
}

/** The access this cycle: address fields, result, and what it cost. */
function AccessCard({ cache, access, memoryCycles }: { cache: CacheState; access?: CacheAccess; memoryCycles: number }) {
  const tagBits = 32 - cache.indexBits - cache.offsetBits
  const fields: [string, number, string, string][] = [
    ['tag', tagBits, access ? short(access.tag) : '–', 'bg-tblue-bg text-tblue'],
    ...(cache.indexBits ? [['set', cache.indexBits, access ? String(access.set) : '–', 'bg-tpurple-bg text-tpurple'] as [string, number, string, string]] : []),
    ['offset', cache.offsetBits, access ? String(access.offset) : '–', 'bg-tslate-bg text-fg-2'],
  ]
  const bar = (
    <div className={cn('flex overflow-hidden rounded border border-line text-center', !access && 'opacity-40 grayscale')} aria-label="Address fields">
      {fields.map(([name, bits, value, cls]) => (
        <div key={name} className={cn('min-w-[92px] px-2 py-1 whitespace-nowrap', cls)} style={{ flex: Math.max(bits, 5) }}>
          <div className="num text-xs">{value}</div>
          <div className="text-[10px] opacity-80">{name} · {bits} bit{bits === 1 ? '' : 's'}</div>
        </div>
      ))}
    </div>
  )
  // the same height with or without an access, so both panels' set tables start level
  if (!access)
    return (
      <div className="min-h-[150px] shrink-0 space-y-2 px-3 py-3">
        <p className="flex h-[18px] items-center text-xs text-fg-2">No access this cycle</p>
        {bar}
      </div>
    )
  return (
    <div className="min-h-[150px] shrink-0 space-y-2 px-3 py-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Pill tone={access.hit ? 'green' : 'red'}>{access.hit ? 'hit' : 'miss'}</Pill>
        <span className="text-fg-2">{access.write ? 'store to' : 'read of'}</span>
        <span className="num text-fg">{hex(access.vaddr)}</span>
        <span className="num text-fg-2" title="Caches use physical addresses: frame × page size + offset">physical {hex(access.addr)}</span>
        <span className="num ml-auto text-fg-2">{access.cycles ? `+${access.cycles} cycles` : 'no stall'}</span>
      </div>
      {bar}
      <p className="text-2xs leading-4 text-fg-2">
        {access.hit ? `Found in set ${access.set}, way ${access.way}.`
          : access.allocated ? <>Block loaded into set {access.set}, way {access.way} ({memoryCycles} cycles)
              {access.evicted && <>, replacing {short(access.evictedAddr ?? 0)}{access.writeback ? <span className="text-tamber"> (dirty: written back first, {memoryCycles} cycles)</span> : ' (clean)'}</>}.</>
          : 'Write miss: no-write-allocate, so the block is not loaded.'}
        {access.write && cache.write === 'write-through' && ` The store also goes to memory (${memoryCycles} cycles).`}
      </p>
    </div>
  )
}
