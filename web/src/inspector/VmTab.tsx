import { useMemo, useRef, useState } from 'react'
import * as Tabs from '@radix-ui/react-tabs'
import { useVirtualizer } from '@tanstack/react-virtual'
import { MemoryStick } from 'lucide-react'
import { Button, cn, CountBadge, EmptyState, Pill, Segmented, td, th } from '../ui/primitives'
import { pidTone, TONE } from '../ui/semantics'
import { shortHex } from '../format'
import type { TlbEntry, VmDetail, VmStats } from '../sim/types'

interface Props {
  vm: VmDetail | null
  prevVm: VmDetail | null
  stats: VmStats | undefined
  enabled: boolean
  exited: boolean
  onEnable: () => void
}

const REGION_TONE: Record<string, 'blue' | 'amber' | 'purple' | 'green' | 'slate'> = {
  code: 'blue', data: 'amber', heap: 'purple', stack: 'green',
}

export function VmTab({ vm, prevVm, stats, enabled, exited, onEnable }: Props) {
  const [sub, setSub] = useState('frames')
  if (!enabled)
    return (
      <EmptyState icon={MemoryStick} title="Virtual memory is off"
                  action={<Button variant="primary" onClick={onEnable}>Enable virtual memory</Button>}>
        Memory is ideal: every page is always resident and address translation is free. Enable demand paging to
        simulate a limited number of physical frames, a TLB and page replacement.
      </EmptyState>
    )
  if (!vm) return <EmptyState icon={MemoryStick} title="Not started">Step or run the program to see paging.</EmptyState>

  const regionOf = (pid: number, vpn: number) => {
    const addr = vpn * vm.pageSize
    return vm.processes.find((p) => p.pid === pid)?.regions.find((r) => addr >= r.start && addr < r.end)?.name ?? ''
  }
  const used = vm.frames.filter((f) => f.allocated).length
  const tlbTotal = stats ? stats.tlbHits + stats.tlbMisses : 0

  return (
    <Tabs.Root value={sub} onValueChange={setSub} className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-3 py-1.5">
        <Tabs.List aria-label="Virtual memory views" className="inline-flex rounded-md bg-slate-100 p-0.5 ring-1 ring-slate-200 ring-inset">
          {[['frames', 'Physical frames', `${used}/${vm.frames.length}`], ['tlb', 'TLB', String(vm.tlb.length)], ['pages', 'Page table', '']].map(([v, label, n]) => (
            <Tabs.Trigger key={v} value={v}
              className="flex h-6 items-center gap-1.5 rounded-[5px] px-2.5 text-xs font-medium text-slate-500 hover:text-slate-900 data-[state=active]:bg-white data-[state=active]:text-slate-900 data-[state=active]:shadow-xs">
              {label}{n && <CountBadge>{n}</CountBadge>}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <div className="num ml-auto flex flex-wrap gap-x-4 text-2xs text-slate-500">
          <span>{vm.pageSize} B pages</span>
          <span>{vm.policy} replacement</span>
          {stats && <span>{stats.pageFaults.toLocaleString()} faults</span>}
        </div>
      </div>
      {exited && (
        <p className="border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800">
          The program has exited and its frames were released. The page table shows its state at exit; step through the program to watch paging live.
        </p>
      )}
      <Tabs.Content value="frames" className="min-h-0 flex-1 overflow-auto p-3 scroll-thin">
        <Frames vm={vm} prev={prevVm} regionOf={regionOf} />
      </Tabs.Content>
      <Tabs.Content value="tlb" className="flex min-h-0 flex-1 flex-col">
        <div className="flex gap-6 border-b border-slate-100 px-3 py-2 text-xs">
          <span>Hits <span className="num font-semibold text-green-700">{stats?.tlbHits.toLocaleString() ?? 0}</span></span>
          <span>Misses <span className="num font-semibold text-red-700">{stats?.tlbMisses.toLocaleString() ?? 0}</span></span>
          <span>Hit rate <span className="num font-semibold">{tlbTotal ? ((100 * stats!.tlbHits) / tlbTotal).toFixed(1) + '%' : '–'}</span></span>
        </div>
        <Tlb entries={vm.tlb} prev={prevVm?.tlb} pageSize={vm.pageSize} />
      </Tabs.Content>
      <Tabs.Content value="pages" className="flex min-h-0 flex-1 flex-col">
        <PageTable vm={vm} regionOf={regionOf} />
      </Tabs.Content>
    </Tabs.Root>
  )
}

// ------------------------------------------------------------------- frames
function Frames({ vm, prev, regionOf }: { vm: VmDetail; prev: VmDetail | null; regionOf: (pid: number, vpn: number) => string }) {
  const allocated = vm.frames.map((f, i) => ({ f, i })).filter((x) => x.f.allocated)
  const rank = (key: 'loadSeq' | 'lastUse') => {
    const order = [...allocated].sort((a, b) => (a.f[key] ?? 0) - (b.f[key] ?? 0))
    return new Map(order.map((x, r) => [x.i, r + 1]))
  }
  const fifo = rank('loadSeq'), lru = rank('lastUse')
  const policy = vm.policy.toLowerCase()
  const full = allocated.length === vm.frames.length
  const victim = !full ? -1
    : policy === 'fifo' ? [...fifo].find(([, r]) => r === 1)?.[0]
    : policy === 'lru' ? [...lru].find(([, r]) => r === 1)?.[0]
    : policy === 'clock' ? vm.clockHand : -1
  const multi = vm.processes.length > 1

  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-2">
      {vm.frames.map((f, i) => {
        const before = prev?.frames[i]
        const loaded = !!before && f.allocated && (!before.allocated || before.vpn !== f.vpn || before.pid !== f.pid)
        if (!f.allocated)
          return (
            <div key={i} className="flex h-[78px] flex-col rounded-md border border-dashed border-slate-300 px-2 py-1.5">
              <span className="num text-2xs font-semibold text-slate-500">F{i}</span>
              <span className="m-auto text-xs text-slate-400">Free</span>
            </div>
          )
        const region = regionOf(f.pid!, f.vpn!)
        return (
          <div key={`${i}-${f.pid}-${f.vpn}`}
               className={cn('relative flex h-[78px] flex-col gap-1 rounded-md border bg-white px-2 py-1.5',
                 loaded ? 'flash-bad border-red-300' : 'border-slate-200',
                 victim === i && 'ring-1 ring-amber-400 ring-offset-1')}
               title={victim === i ? 'Next victim if a page must be evicted' : undefined}>
            <div className="flex items-center gap-1.5">
              <span className="num text-2xs font-semibold text-slate-500">F{i}</span>
              {multi && <Pill tone={pidTone(f.pid!)}>P{f.pid}</Pill>}
              <span className={cn('text-2xs font-medium capitalize', TONE[REGION_TONE[region] ?? 'slate'].text)}>{region}</span>
              <span className="ml-auto flex gap-0.5">
                {f.dirty && <Pill tone="amber" title="Dirty: written since it was loaded">D</Pill>}
                {f.referenced && <Pill tone="green" title="Referenced bit">R</Pill>}
              </span>
            </div>
            <div className="num text-[13px] font-medium">{shortHex(f.vpn! * vm.pageSize)}</div>
            <div className="num mt-auto text-2xs text-slate-500">
              {policy === 'lru' ? `LRU rank ${lru.get(i)}` : policy === 'clock' ? (vm.clockHand === i ? 'clock hand ▸' : `R=${f.referenced ? 1 : 0}`) : `loaded #${fifo.get(i)}`}
              {victim === i && <span className="ml-1 font-semibold text-amber-700">next victim</span>}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ------------------------------------------------------------------- TLB
function Tlb({ entries, prev, pageSize }: { entries: TlbEntry[]; prev?: TlbEntry[]; pageSize: number }) {
  if (entries.length === 0) return <p className="p-3 text-xs text-slate-500">The TLB is disabled (0 entries): every access walks the page table.</p>
  const ages = new Map(entries.map((e, i) => ({ e, i })).filter((x) => x.e.valid)
    .sort((a, b) => (b.e.stamp ?? 0) - (a.e.stamp ?? 0)).map((x, r) => [x.i, r + 1]))
  return (
    <div className="min-h-0 flex-1 overflow-auto scroll-thin">
      <table className="w-full border-separate border-spacing-0">
        <thead className="sticky top-0">
          <tr>
            <th className={cn(th, 'w-14 text-right')}>Slot</th><th className={th}>PID</th><th className={th}>VPN</th>
            <th className={th}>Page</th><th className={th}>PFN</th><th className={th}>Valid</th><th className={th}>Recency</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e, i) => {
            const p = prev?.[i]
            const filled = !!p && e.valid && (!p.valid || p.vpn !== e.vpn || p.pid !== e.pid)
            const invalidated = !!p && p.valid && !e.valid
            const hit = !!p && e.valid && !filled && (e.stamp ?? 0) > (p.stamp ?? 0)
            const flash = filled || invalidated ? 'flash-bad' : hit ? 'flash-write' : ''
            return (
              <tr key={`${i}-${e.stamp ?? 0}-${e.valid}`} className={cn(flash, !e.valid && 'text-slate-400')}>
                <td className={cn(td, 'num text-right text-slate-500')}>{i}</td>
                <td className={cn(td, 'num')}>{e.valid ? e.pid : '–'}</td>
                <td className={cn(td, 'num')}>{e.valid ? shortHex(e.vpn!) : '–'}</td>
                <td className={cn(td, 'num')}>{e.valid ? shortHex(e.vpn! * pageSize) : '–'}</td>
                <td className={cn(td, 'num')}>{e.valid ? e.frame : '–'}</td>
                <td className={td}>{e.valid ? 'yes' : 'no'}</td>
                <td className={cn(td, 'num')}>
                  {e.valid && (ages.get(i) === 1 ? <span className="font-medium text-slate-700">most recent</span> : `#${ages.get(i)}`)}
                  {hit && <Pill tone="green" className="ml-2">HIT</Pill>}
                  {filled && <Pill tone="red" className="ml-2">MISS · filled</Pill>}
                  {invalidated && <Pill tone="red" className="ml-2">invalidated</Pill>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

// ------------------------------------------------------------------- page table
function PageTable({ vm, regionOf }: { vm: VmDetail; regionOf: (pid: number, vpn: number) => string }) {
  const [pid, setPid] = useState(vm.processes[0]?.pid ?? 1)
  const [filter, setFilter] = useState<'present' | 'all'>('all')
  const proc = vm.processes.find((p) => p.pid === pid) ?? vm.processes[0]
  const rows = useMemo(() => (proc?.pages ?? []).filter((p) => filter === 'all' || p.present), [proc, filter])
  const scroller = useRef<HTMLDivElement>(null)
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => scroller.current, estimateSize: () => 28, overscan: 12 })

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-3 py-1.5">
        {vm.processes.length > 1 && (
          <select className="control" value={pid} onChange={(e) => setPid(Number(e.target.value))} aria-label="Process">
            {vm.processes.map((p) => <option key={p.pid} value={p.pid}>pid {p.pid} · {p.name}</option>)}
          </select>
        )}
        <Segmented label="Pages shown" value={filter} onChange={setFilter}
                   options={[{ value: 'all', label: 'All valid' }, { value: 'present', label: 'Present only' }]} />
        <span className="num ml-auto text-2xs text-slate-500">
          {(proc?.pages.filter((p) => p.present).length ?? 0)} of {proc?.pages.length ?? 0} pages resident
        </span>
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto scroll-thin">
        <div className="grid min-w-[560px] grid-cols-[110px_80px_80px_60px_90px_60px_50px] text-xs">
          {['VPN', 'Region', 'Present', 'Frame', 'Perms', 'Dirty', 'Ref'].map((h) => (
            <div key={h} className={cn(th, 'sticky top-0 z-10 flex items-center')}>{h}</div>
          ))}
        </div>
        <div className="relative min-w-[560px]" style={{ height: virtual.getTotalSize() }}>
          {virtual.getVirtualItems().map((v) => {
            const e = rows[v.index]
            const region = regionOf(proc.pid, e.vpn)
            return (
              <div key={e.vpn} className={cn('absolute inset-x-0 grid grid-cols-[110px_80px_80px_60px_90px_60px_50px] items-center border-b border-slate-100 px-0 text-xs', !e.present && 'text-slate-400')}
                   style={{ top: v.start, height: v.size }}>
                <span className="num px-2">{shortHex(e.vpn * vm.pageSize)}</span>
                <span className={cn('px-2 capitalize', e.present && TONE[REGION_TONE[region] ?? 'slate'].text)}>{region}</span>
                <span className="px-2">{e.present ? <Pill tone="blue">yes</Pill> : 'no'}</span>
                <span className="num px-2">{e.present ? e.frame : '–'}</span>
                <span className="flex gap-0.5 px-2">
                  <Perm on={e.read} label="R" /><Perm on={e.write} label="W" /><Perm on={e.exec} label="X" />
                </span>
                <span className="px-2">{e.present && e.dirty ? <Pill tone="amber">D</Pill> : ''}</span>
                <span className="px-2">{e.present && e.referenced ? <Pill tone="green">R</Pill> : ''}</span>
              </div>
            )
          })}
        </div>
      </div>
    </>
  )
}

function Perm({ on, label }: { on: boolean; label: string }) {
  return (
    <span className={cn('num inline-flex size-[18px] items-center justify-center rounded text-2xs font-semibold',
      on ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-300')}>{label}</span>
  )
}

