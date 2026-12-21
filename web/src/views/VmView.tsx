import { useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { MemoryStick } from 'lucide-react'
import { Button, cn, CountBadge, EmptyState, Kpi, Pill, RecencyRank, Section, Segmented, td, th, Tip } from '../ui/primitives'
import { pidTone, REGION_TONE, TONE } from '../ui/semantics'
import { plural, shortHex } from '../format'
import { Split } from '../ui/Split'
import type { Cycle, TlbEntry, VmDetail, VmStats } from '../sim/types'
import { TranslationFlow } from './TranslationFlow'

interface Props {
  vm: VmDetail | null
  prevVm: VmDetail | null
  history: Cycle[]
  stats: VmStats | undefined
  enabled: boolean
  exited: boolean
  onEnable: () => void
}

export function VmView({ vm, prevVm, history, stats, enabled, exited, onEnable }: Props) {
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
      {/* live counters only: the page size, frame count and policies are in the page's info box */}
      <div className="grid shrink-0 grid-cols-2 gap-2 lg:grid-cols-4">
        <Kpi label="Frames in use" value={<>{used}<span className="text-fg-2"> / {vm.frames.length}</span></>} />
        <Kpi label="Page faults" value={(stats?.pageFaults ?? 0).toLocaleString()} />
        <Kpi label="Evictions" value={(stats?.evictions ?? 0).toLocaleString()} />
        <Kpi label="Dirty write-backs" value={(stats?.writebacks ?? 0).toLocaleString()} />
      </div>
      {exited && <p className="shrink-0 px-1 text-xs text-tamber">Program exited: frames released; page table shown as at exit.</p>}
      <TranslationFlow history={history} pageSize={vm.pageSize} tlbEntries={vm.tlb.length} multi={vm.processes.length > 1} regionOf={regionOf} />
      <div className="md:min-h-0 md:flex-1">
      <Split id="vm" orientation="vertical" initial={0.55} minFirst={140} minSecond={120} stacked={['auto', '60vh']}>
      <Split id="vm-top" initial={0.6} minFirst={240} minSecond={220}>
        <Section title="Physical frames" className="h-full" actions={<CountBadge>{used} / {vm.frames.length} used</CountBadge>}>
          <Frames vm={vm} prev={prevVm} regionOf={regionOf} />
        </Section>
        <Section title="TLB" className="h-full" bodyClassName="flex flex-col"
                 actions={vm.tlb.length > 0 && stats && (
                   <span className="num text-2xs text-fg-2">
                     <span className="text-fg">{plural(stats.tlbHits, 'hit')}</span> · <span className="text-fg">{plural(stats.tlbMisses, 'miss', 'misses')}</span> ·{' '}
                     <span className="text-fg">{tlbTotal ? ((100 * stats.tlbHits) / tlbTotal).toFixed(1) + '%' : '–'}</span>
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

// A small dot in the region's colour; the name itself stays neutral text.
function Region({ name }: { name: string }) {
  if (!name) return null
  return (
    <span className="inline-flex items-center gap-1.5 capitalize">
      <span className={cn('size-1.5 shrink-0 rounded-full', TONE[REGION_TONE[name] ?? 'slate'].bar)} aria-hidden />{name}
    </span>
  )
}

function Frames({ vm, prev, regionOf }: { vm: VmDetail; prev: VmDetail | null; regionOf: (pid: number, vpn: number) => string }) {
  const allocated = vm.frames.map((f, i) => ({ f, i })).filter((x) => x.f.allocated)
  // 1 = most recently used / loaded
  const rank = (key: 'loadSeq' | 'lastUse') =>
    new Map([...allocated].sort((a, b) => (b.f[key] ?? 0) - (a.f[key] ?? 0)).map((x, r) => [x.i, r + 1]))
  const fifo = rank('loadSeq'), lru = rank('lastUse')
  const policy = vm.policy.toLowerCase()
  const full = allocated.length === vm.frames.length
  const lastOf = (m: Map<number, number>) => [...m].find(([, r]) => r === m.size)?.[0]
  const victim = !full ? -1 : policy === 'fifo' ? lastOf(fifo) : policy === 'lru' ? lastOf(lru) : policy === 'clock' ? vm.clockHand : -1
  const multi = vm.processes.length > 1
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(84px,1fr))] gap-1.5 p-2">
      {vm.frames.map((f, i) => {
        if (!f.allocated)
          return (
            <div key={i} className="flex h-[68px] flex-col rounded border border-dashed border-line px-1.5 py-1">
              <span className="num text-2xs text-fg-2">F{i}</span>
              <span className="m-auto text-2xs text-fg-2">free</span>
            </div>
          )
        const before = prev?.frames[i]
        const loaded = !!before && (!before.allocated || before.vpn !== f.vpn || before.pid !== f.pid)
        const region = regionOf(f.pid!, f.vpn!)
        const order = policy === 'lru' ? <RecencyRank policy="lru" n={lru.get(i)!} /> : policy === 'fifo' ? <RecencyRank policy="fifo" n={fifo.get(i)!} />
          : policy === 'clock' && vm.clockHand === i ? <span className="text-[10px] text-fg-2">hand ▸</span> : null
        const details = (
          <div className="space-y-0.5">
            <div>Frame {i}{multi && ` · process ${f.pid}`}{region && ` · ${region}`}</div>
            <div className="num">VPN {shortHex(f.vpn!)} · base VA {shortHex(f.vpn! * vm.pageSize)}</div>
            <div>{f.referenced ? 'Referenced' : 'Not referenced'} · {f.dirty ? 'dirty (written back when evicted)' : 'clean'}</div>
            {victim === i && <div className="text-tamber">Next victim if a page must be evicted</div>}
          </div>
        )
        return (
          <Tip key={`${i}-${f.pid}-${f.vpn}`} content={details}>
            <div tabIndex={0}
                 className={cn('flex h-[68px] min-w-0 flex-col rounded border bg-elevated px-1.5 py-1 outline-none focus-visible:ring-1 focus-visible:ring-focus',
                   loaded ? 'flash-bad border-tred/50' : victim === i ? 'border-tamber/60' : 'border-line')}>
              <div className="flex items-center gap-1">
                <span className="num text-2xs text-fg-2">F{i}</span>
                {multi && <span className={cn('num rounded-[3px] px-1 text-[10px] leading-4 font-semibold', TONE[pidTone(f.pid!)].soft, TONE[pidTone(f.pid!)].text)}>P{f.pid}</span>}
                <span className="ml-auto">{order}</span>
              </div>
              <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
                <span className={cn('size-1.5 shrink-0 rounded-full', TONE[REGION_TONE[region] ?? 'slate'].bar)} aria-hidden />
                <span className="num truncate text-xs text-fg">{shortHex(f.vpn!)}</span>
              </div>
              <div className="mt-auto flex gap-1">
                {f.referenced && <span className="rounded-[3px] bg-hover px-1 text-[10px] leading-4 text-fg">Ref</span>}
                {f.dirty && <span className="rounded-[3px] bg-tamber-bg px-1 text-[10px] leading-4 text-tamber">Dirty</span>}
              </div>
            </div>
          </Tip>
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
    <div className="min-h-0 flex-1 overflow-auto">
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
                <td className={cn(td, 'num text-right text-fg-2')}>{i}</td>
                <td className={cn(td, 'num', !e.valid && 'text-fg-3')}>{e.valid ? e.pid : '–'}</td>
                <td className={cn(td, 'num', !e.valid && 'text-fg-3')} title={e.valid ? `base VA ${shortHex(e.vpn! * pageSize)}` : undefined}>{e.valid ? shortHex(e.vpn!) : '–'}</td>
                <td className={cn(td, 'num', !e.valid && 'text-fg-3')}>{e.valid ? e.frame : '–'}</td>
                <td className={cn(td, e.valid ? 'text-fg' : 'text-fg-3')}>{e.valid ? 'yes' : 'no'}</td>
                <td className={cn(td, 'num text-fg-2')}>
                  <span className="inline-flex items-center gap-2">
                    {e.valid && <RecencyRank policy="lru" n={ages.get(i)!} />}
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

const COLS = 'grid-cols-[96px_110px_96px_72px_70px_96px_56px_84px_minmax(0,1fr)]'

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
               <span className="num text-2xs text-fg-2">{proc?.pages.filter((p) => p.present).length ?? 0} / {proc?.pages.length ?? 0} resident</span>
             </>}>
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto">
        <div className={cn('sticky top-0 z-10 grid min-w-[700px]', COLS)}>
          {['VPN', 'Base VA', 'Region', 'Present', 'Frame', 'Perms', 'Dirty', 'Referenced', ''].map((h, i) => <div key={i} className={cn(th, 'flex items-center')}>{h}</div>)}
        </div>
        <div className="relative min-w-[700px]" style={{ height: virtual.getTotalSize() }}>
          {virtual.getVirtualItems().map((v) => {
            const e = rows[v.index]
            const region = regionOf(proc.pid, e.vpn)
            return (
              <div key={e.vpn} className={cn('absolute inset-x-0 grid items-center border-b border-line-subtle text-xs text-fg', COLS, !e.present && 'opacity-50')}
                   style={{ top: v.start, height: v.size }}>
                <span className="num px-2">{shortHex(e.vpn)}</span>
                <span className="num px-2 text-fg-2">{shortHex(e.vpn * vm.pageSize)}</span>
                <span className="px-2"><Region name={region} /></span>
                <span className={cn('px-2', !e.present && 'text-fg-3')}>{e.present ? 'yes' : 'no'}</span>
                <span className={cn('num px-2', !e.present && 'text-fg-3')}>{e.present ? e.frame : '–'}</span>
                <span className="flex gap-0.5 px-2"><Perm on={e.read} label="R" /><Perm on={e.write} label="W" /><Perm on={e.exec} label="X" /></span>
                <span className="px-2">{e.present && e.dirty ? <Pill tone="amber">D</Pill> : ''}</span>
                <span className="px-2">{e.present && e.referenced ? <span className="inline-block size-1.5 rounded-full bg-fg" aria-label="referenced" /> : ''}</span>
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
  const name = label === 'R' ? 'read' : label === 'W' ? 'write' : 'execute'
  return (
    <span aria-label={`${name} ${on ? 'allowed' : 'not allowed'}`}
          className={cn('num inline-flex size-[18px] items-center justify-center rounded-[3px] text-2xs',
            on ? 'bg-hover text-fg ring-1 ring-inset ring-line-strong' : 'text-fg-3/60')}>{label}</span>
  )
}
