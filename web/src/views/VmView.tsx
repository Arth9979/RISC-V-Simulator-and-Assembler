import { useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { MemoryStick } from 'lucide-react'
import { Button, cn, CountBadge, EmptyState, Pill, Section, Segmented, td, th } from '../ui/primitives'
import { pidTone, REGION_TONE, TONE } from '../ui/semantics'
import { shortHex } from '../format'
import { Split } from '../ui/Split'
import type { TlbEntry, VmDetail, VmStats } from '../sim/types'

interface Props {
  vm: VmDetail | null
  prevVm: VmDetail | null
  stats: VmStats | undefined
  enabled: boolean
  exited: boolean
  onEnable: () => void
}

export function VmView({ vm, prevVm, stats, enabled, exited, onEnable }: Props) {
  if (!enabled)
    return (
      <div className="flex h-full items-center justify-center rounded-md border border-line bg-surface">
        <EmptyState icon={MemoryStick} title="Virtual memory is off"
                    action={<Button variant="primary" onClick={onEnable}>Enable virtual memory</Button>}>
          Memory is ideal: every page is always resident and address translation is free. Enable demand paging to
          simulate a limited number of physical frames, a TLB and page replacement. This restarts the program.
        </EmptyState>
      </div>
    )
  if (!vm)
    return (
      <div className="flex h-full items-center justify-center rounded-md border border-line bg-surface">
        <EmptyState icon={MemoryStick} title="Not started">Step or run the program to watch paging.</EmptyState>
      </div>
    )
  const regionOf = (pid: number, vpn: number) => {
    const addr = vpn * vm.pageSize
    return vm.processes.find((p) => p.pid === pid)?.regions.find((r) => addr >= r.start && addr < r.end)?.name ?? ''
  }
  const used = vm.frames.filter((f) => f.allocated).length
  const tlbTotal = stats ? stats.tlbHits + stats.tlbMisses : 0
  return (
    <div className="flex min-h-0 flex-col gap-2 md:h-full">
      <div className="num flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1 rounded-md border border-line bg-surface px-3 py-2 text-xs text-fg-2">
        <span><span className="text-fg">{vm.pageSize}</span> B pages</span>
        <span><span className="text-fg">{vm.frames.length}</span> frames</span>
        <span><span className="text-fg">{vm.policy}</span> replacement</span>
        {stats && <span>page faults <span className={stats.pageFaults ? 'text-tred' : 'text-fg'}>{stats.pageFaults.toLocaleString()}</span></span>}
        {stats && <span>evictions <span className="text-fg">{stats.evictions.toLocaleString()}</span></span>}
        {stats && <span>dirty write-backs <span className={stats.writebacks ? 'text-tamber' : 'text-fg'}>{stats.writebacks.toLocaleString()}</span></span>}
        {exited && <span className="ml-auto text-tamber">Program exited: frames released; page table shown as at exit</span>}
      </div>
      <div className="md:min-h-0 md:flex-1">
      <Split id="vm" orientation="vertical" initial={0.55} minFirst={140} minSecond={120} stacked={['auto', '60vh']}>
      <Split id="vm-top" initial={0.6} minFirst={240} minSecond={220}>
        <Section title="Physical frames" className="h-full" actions={<CountBadge>{used} / {vm.frames.length} used</CountBadge>}>
          <Frames vm={vm} prev={prevVm} regionOf={regionOf} />
        </Section>
        <Section title="TLB" className="h-full" bodyClassName="flex flex-col"
                 actions={vm.tlb.length > 0 && (
                   <span className="num text-2xs text-fg-2">
                     <span className="text-tgreen">{stats?.tlbHits.toLocaleString() ?? 0}</span> hits ·{' '}
                     <span className="text-tred">{stats?.tlbMisses.toLocaleString() ?? 0}</span> misses ·{' '}
                     <span className="text-fg">{tlbTotal ? ((100 * stats!.tlbHits) / tlbTotal).toFixed(1) + '%' : '–'}</span>
                   </span>
                 )}>
          <Tlb entries={vm.tlb} prev={prevVm?.tlb} pageSize={vm.pageSize} />
        </Section>
      </Split>
        <PageTable vm={vm} regionOf={regionOf} />
      </Split>
      </div>
    </div>
  )
}

function Frames({ vm, prev, regionOf }: { vm: VmDetail; prev: VmDetail | null; regionOf: (pid: number, vpn: number) => string }) {
  const allocated = vm.frames.map((f, i) => ({ f, i })).filter((x) => x.f.allocated)
  const rank = (key: 'loadSeq' | 'lastUse') =>
    new Map([...allocated].sort((a, b) => (a.f[key] ?? 0) - (b.f[key] ?? 0)).map((x, r) => [x.i, r + 1]))
  const fifo = rank('loadSeq'), lru = rank('lastUse')
  const policy = vm.policy.toLowerCase()
  const full = allocated.length === vm.frames.length
  const firstOf = (m: Map<number, number>) => [...m].find(([, r]) => r === 1)?.[0]
  const victim = !full ? -1 : policy === 'fifo' ? firstOf(fifo) : policy === 'lru' ? firstOf(lru) : policy === 'clock' ? vm.clockHand : -1
  const multi = vm.processes.length > 1
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(128px,1fr))] gap-1.5 p-2">
      {vm.frames.map((f, i) => {
        if (!f.allocated)
          return (
            <div key={i} className="flex h-[74px] flex-col rounded border border-dashed border-line px-2 py-1.5">
              <span className="num text-2xs text-fg-3">F{i}</span>
              <span className="m-auto text-2xs text-fg-3">free</span>
            </div>
          )
        const before = prev?.frames[i]
        const loaded = !!before && (!before.allocated || before.vpn !== f.vpn || before.pid !== f.pid)
        const region = regionOf(f.pid!, f.vpn!)
        const meta = policy === 'lru' ? `LRU #${lru.get(i)}` : policy === 'clock' ? (vm.clockHand === i ? 'hand ▸' : `R=${f.referenced ? 1 : 0}`) : `in #${fifo.get(i)}`
        return (
          <div key={`${i}-${f.pid}-${f.vpn}`}
               className={cn('flex h-[74px] flex-col rounded border bg-elevated px-2 py-1.5',
                 loaded ? 'flash-bad border-tred/50' : victim === i ? 'border-tamber/60' : 'border-line')}
               title={victim === i ? 'next victim if a page must be evicted' : undefined}>
            <div className="flex items-center gap-1.5">
              <span className="num text-2xs text-fg-3">F{i}</span>
              {multi && <Pill tone={pidTone(f.pid!)}>P{f.pid}</Pill>}
              <span className={cn('text-2xs capitalize', TONE[REGION_TONE[region] ?? 'slate'].text)}>{region}</span>
              <span className="ml-auto flex gap-0.5">
                {f.dirty && <Pill tone="amber" title="dirty">D</Pill>}
                {f.referenced && <Pill tone="green" title="referenced">R</Pill>}
              </span>
            </div>
            <div className="num mt-1 text-[13px] text-fg">{shortHex(f.vpn! * vm.pageSize)}</div>
            <div className="num mt-auto flex text-2xs text-fg-3">
              {meta}
              {victim === i && <span className="ml-auto text-tamber">next victim</span>}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function Tlb({ entries, prev, pageSize }: { entries: TlbEntry[]; prev?: TlbEntry[]; pageSize: number }) {
  if (entries.length === 0) return <p className="p-3 text-xs text-fg-2">The TLB is disabled (0 entries): every access walks the page table.</p>
  const ages = new Map(entries.map((e, i) => ({ e, i })).filter((x) => x.e.valid)
    .sort((a, b) => (b.e.stamp ?? 0) - (a.e.stamp ?? 0)).map((x, r) => [x.i, r + 1]))
  return (
    <div className="min-h-0 flex-1 overflow-auto scroll-thin">
      <table className="w-full border-separate border-spacing-0">
        <thead className="sticky top-0">
          <tr>
            <th className={cn(th, 'w-10 text-right')}>Slot</th><th className={th}>PID</th><th className={th}>VPN</th>
            <th className={th}>PFN</th><th className={th}>Valid</th><th className={th}>Recency</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e, i) => {
            const p = prev?.[i]
            const filled = !!p && e.valid && (!p.valid || p.vpn !== e.vpn || p.pid !== e.pid)
            const invalidated = !!p && p.valid && !e.valid
            const hit = !!p && e.valid && !filled && (e.stamp ?? 0) > (p.stamp ?? 0)
            return (
              <tr key={`${i}-${e.stamp ?? 0}-${e.valid}`} className={cn(filled || invalidated ? 'flash-bad' : hit && 'flash-write')}>
                <td className={cn(td, 'num text-right text-fg-3')}>{i}</td>
                <td className={cn(td, 'num', !e.valid && 'text-fg-3')}>{e.valid ? e.pid : '–'}</td>
                <td className={cn(td, 'num', !e.valid && 'text-fg-3')} title={e.valid ? `page ${shortHex(e.vpn! * pageSize)}` : undefined}>{e.valid ? shortHex(e.vpn!) : '–'}</td>
                <td className={cn(td, 'num', !e.valid && 'text-fg-3')}>{e.valid ? e.frame : '–'}</td>
                <td className={cn(td, e.valid ? 'text-fg' : 'text-fg-3')}>{e.valid ? 'yes' : 'no'}</td>
                <td className={cn(td, 'num text-fg-2')}>
                  <span className="inline-flex items-center gap-2">
                    {e.valid && (ages.get(i) === 1 ? 'newest' : `#${ages.get(i)}`)}
                    {hit && <Pill tone="green">HIT</Pill>}
                    {filled && <Pill tone="red">MISS</Pill>}
                    {invalidated && <Pill tone="red">INVALIDATED</Pill>}
                  </span>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

const COLS = 'grid-cols-[120px_90px_80px_70px_96px_60px_60px_minmax(0,1fr)]'

function PageTable({ vm, regionOf }: { vm: VmDetail; regionOf: (pid: number, vpn: number) => string }) {
  const [pid, setPid] = useState(vm.processes[0]?.pid ?? 1)
  const [filter, setFilter] = useState<'present' | 'all'>('all')
  const proc = vm.processes.find((p) => p.pid === pid) ?? vm.processes[0]
  const rows = useMemo(() => (proc?.pages ?? []).filter((p) => filter === 'all' || p.present), [proc, filter])
  const scroller = useRef<HTMLDivElement>(null)
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => scroller.current, estimateSize: () => 26, overscan: 12 })
  return (
    <Section title="Page table" className="h-full" bodyClassName="flex flex-col overflow-hidden"
             actions={<>
               {vm.processes.length > 1 && (
                 <select className="control h-6" value={pid} onChange={(e) => setPid(Number(e.target.value))} aria-label="Process">
                   {vm.processes.map((p) => <option key={p.pid} value={p.pid}>pid {p.pid} · {p.name}</option>)}
                 </select>
               )}
               <Segmented label="Pages shown" value={filter} onChange={setFilter}
                          options={[{ value: 'all', label: 'All valid' }, { value: 'present', label: 'Present only' }]} />
               <span className="num text-2xs text-fg-3">{proc?.pages.filter((p) => p.present).length ?? 0} / {proc?.pages.length ?? 0} resident</span>
             </>}>
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto scroll-thin">
        <div className={cn('sticky top-0 z-10 grid min-w-[640px]', COLS)}>
          {['VPN', 'Region', 'Present', 'Frame', 'Perms', 'Dirty', 'Ref', ''].map((h, i) => <div key={i} className={cn(th, 'flex items-center')}>{h}</div>)}
        </div>
        <div className="relative min-w-[640px]" style={{ height: virtual.getTotalSize() }}>
          {virtual.getVirtualItems().map((v) => {
            const e = rows[v.index]
            const region = regionOf(proc.pid, e.vpn)
            return (
              <div key={e.vpn} className={cn('absolute inset-x-0 grid items-center border-b border-line-subtle text-xs', COLS, !e.present && 'text-fg-3')}
                   style={{ top: v.start, height: v.size }}>
                <span className="num px-2">{shortHex(e.vpn * vm.pageSize)}</span>
                <span className={cn('px-2 capitalize', e.present && TONE[REGION_TONE[region] ?? 'slate'].text)}>{region}</span>
                <span className="px-2">{e.present ? <Pill tone="blue">yes</Pill> : 'no'}</span>
                <span className="num px-2">{e.present ? e.frame : '–'}</span>
                <span className="flex gap-0.5 px-2"><Perm on={e.read} label="R" /><Perm on={e.write} label="W" /><Perm on={e.exec} label="X" /></span>
                <span className="px-2">{e.present && e.dirty ? <Pill tone="amber">D</Pill> : ''}</span>
                <span className="px-2">{e.present && e.referenced ? <Pill tone="green">R</Pill> : ''}</span>
                <span />
              </div>
            )
          })}
        </div>
      </div>
    </Section>
  )
}

function Perm({ on, label }: { on: boolean; label: string }) {
  return (
    <span className={cn('num inline-flex size-[18px] items-center justify-center rounded-[3px] text-2xs',
      on ? 'bg-hover text-fg ring-1 ring-inset ring-line-strong' : 'text-fg-3/60')}>{label}</span>
  )
}
