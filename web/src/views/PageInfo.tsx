// The configuration behind the page on screen, in one place on every page: a button at the right end of the
// view tabs shows a one-line summary and opens the details. Settings that never change during a run live
// here instead of taking a row of stat cards; the live counters stay on the pages.
import { Fragment, useState, type ReactNode } from 'react'
import * as PopoverPrimitive from '@radix-ui/react-popover'
import { ChevronDown, Info, Settings } from 'lucide-react'
import { Button, cn } from '../ui/primitives'
import { schedulerInfo, MLFQ_BOOST, MLFQ_LEVELS } from '../sim/schedulers'
import type { Options } from '../sim/types'

export type SettingsSection = 'cpu' | 'vm' | 'cache' | 'processes'
type InfoPage = 'pipeline' | 'datapath' | 'vm' | 'cache' | 'memory' | 'processes' | 'analytics' | 'events'

interface Fact { label: string; value: ReactNode; hint?: ReactNode }
interface Block { title?: string; facts: Fact[] }
interface PageConfig { title: string; summary: string; blocks: Block[]; section: SettingsSection }

const log2 = (n: number) => Math.round(Math.log2(n))
const bytes = (n: number) => (n >= 1024 && n % 1024 === 0 ? `${n / 1024} KiB` : `${n.toLocaleString()} B`)
const POLICY: Record<Options['policy'], string> = { lru: 'LRU', fifo: 'FIFO', clock: 'Clock (second chance)', opt: 'Optimal' }
const PREDICTOR: Record<Options['predictor'], string> = { '2bit': '2-bit counters', '1bit': '1-bit', gshare: 'Gshare', static: 'Static (not taken)' }
const PREDICTOR_SHORT: Record<Options['predictor'], string> = { '2bit': '2-bit BP', '1bit': '1-bit BP', gshare: 'gshare', static: 'static BP' }

function cpu(o: Options): PageConfig {
  const pipelined = o.model === 'pipelined'
  const summary = [
    pipelined ? '5-stage' : 'single-cycle',
    pipelined && (o.forwarding ? 'forwarding' : 'no forwarding'),
    pipelined && PREDICTOR_SHORT[o.predictor] + (o.rasEntries ? ' + RAS' : ''),
    o.bare && 'machine mode',
  ].filter(Boolean).join(' · ')
  const facts: Fact[] = [
    { label: 'CPU', value: pipelined ? '5-stage pipeline' : 'Single-cycle', hint: pipelined ? 'IF, ID, EX, MEM, WB' : 'one instruction per cycle' },
  ]
  if (pipelined) {
    facts.push({ label: 'Forwarding', value: o.forwarding ? 'On' : 'Off',
                 hint: o.forwarding ? 'EX/MEM and MEM/WB → EX, MEM/WB → MEM' : 'a dependent instruction waits for write-back' })
    facts.push({ label: 'Branch predictor', value: PREDICTOR[o.predictor], hint: o.predictor === 'static' ? undefined : 'trained in EX; a miss costs 2 cycles' })
    if (o.predictor !== 'static') facts.push({ label: 'BTB', value: `${o.btbEntries} entries`, hint: 'direct-mapped, tagged by pc' })
    if (o.predictor === 'gshare') facts.push({ label: 'Global history', value: `${o.historyBits} bits`, hint: `${(2 ** o.historyBits).toLocaleString()} two-bit counters` })
    facts.push({ label: 'Return-address stack', value: o.rasEntries ? `${o.rasEntries} entries` : 'Off' })
  }
  facts.push({ label: 'Privilege', value: o.bare ? 'Machine mode' : 'User processes',
               hint: o.bare ? 'the program handles its own traps (mtvec)' : 'the built-in kernel serves ecall and faults' })
  facts.push({ label: 'Cycle limit', value: o.maxCycles.toLocaleString() })
  return { title: 'CPU', summary, blocks: [{ facts }], section: 'cpu' }
}

function vm(o: Options): PageConfig {
  const offset = log2(o.pageSize)
  return {
    title: 'Virtual memory',
    summary: `${o.frames} × ${bytes(o.pageSize)} · ${o.policy === 'clock' ? 'Clock' : POLICY[o.policy]} · ${o.tlbEntries ? `TLB ${o.tlbEntries}` : 'no TLB'}`,
    section: 'vm',
    blocks: [
      { title: 'Paging', facts: [
        { label: 'Page size', value: bytes(o.pageSize) },
        { label: 'Address split', value: `VPN 31–${offset} · offset ${offset - 1}–0`, hint: `${32 - offset}-bit page number, ${offset}-bit offset` },
        { label: 'Physical frames', value: o.frames.toLocaleString(), hint: `${bytes(o.frames * o.pageSize)} of physical memory, shared by every process` },
        { label: 'Replacement', value: POLICY[o.policy], hint: 'global: any process’s page can be evicted' },
      ] },
      { title: 'TLB', facts: o.tlbEntries ? [
        { label: 'Entries', value: o.tlbEntries.toLocaleString(), hint: 'fully associative' },
        { label: 'Replacement', value: o.tlbPolicy.toUpperCase() },
        { label: 'Context switch', value: o.tlbFlush ? 'Flushed' : 'Kept', hint: o.tlbFlush ? undefined : 'entries are tagged with the pid' },
      ] : [{ label: 'Entries', value: 'None', hint: 'translation costs nothing' }] },
      { title: 'Costs, in cycles', facts: [
        { label: 'Page fault', value: o.faultCycles.toLocaleString(), hint: 'load the page from the backing store' },
        { label: 'Dirty write-back', value: `+${o.writebackCycles.toLocaleString()}`, hint: 'when the evicted page was written' },
        { label: 'TLB miss', value: o.tlbEntries ? o.walkCycles.toLocaleString() : '–', hint: o.tlbEntries ? 'walk the page table' : undefined },
        { label: 'Context switch', value: o.switchCycles.toLocaleString() },
      ] },
    ],
  }
}

function caches(o: Options): PageConfig {
  const one = (name: string, size: number, block: number, ways: number): Block => {
    const sets = size / (block * ways)
    const kind = sets === 1 && ways > 1 ? 'fully associative' : ways === 1 ? 'direct-mapped' : `${ways}-way set associative`
    const off = log2(block), idx = log2(sets)
    return { title: name, facts: [
      { label: 'Size', value: bytes(size), hint: `${sets.toLocaleString()} set${sets === 1 ? '' : 's'} × ${ways} way${ways === 1 ? '' : 's'} × ${block} B blocks` },
      { label: 'Organisation', value: kind },
      { label: 'Address split', value: `tag ${32 - idx - off} · index ${idx} · offset ${off}`, hint: 'bits of the physical address' },
    ] }
  }
  const on = [o.icache && `I$ ${bytes(o.icacheSize)} ${o.icacheWays === 1 ? 'DM' : `${o.icacheWays}-way`}`,
              o.dcache && `D$ ${bytes(o.dcacheSize)} ${o.dcacheWays === 1 ? 'DM' : `${o.dcacheWays}-way`}`].filter(Boolean)
  return {
    title: 'Caches',
    summary: on.length ? `${on.join(' · ')} · ${o.writePolicy}` : 'caches off',
    section: 'cache',
    blocks: [
      ...(o.icache ? [one('Instruction cache', o.icacheSize, o.icacheBlock, o.icacheWays)] : []),
      ...(o.dcache ? [one('Data cache', o.dcacheSize, o.dcacheBlock, o.dcacheWays)] : []),
      { title: 'Both', facts: [
        { label: 'Replacement', value: o.cachePolicy.toUpperCase() },
        { label: 'Write policy', value: o.writePolicy === 'write-back' ? 'Write-back' : 'Write-through',
          hint: o.writePolicy === 'write-back' ? 'write-allocate; dirty blocks written when evicted' : 'no-write-allocate; every store goes to memory' },
        { label: 'Memory latency', value: `${o.memoryCycles} cycles`, hint: 'per miss, write-back or write-through store' },
        { label: 'Effect', value: 'Timing only', hint: 'a cache never changes what a program computes' },
      ] },
    ],
  }
}

function memory(o: Options): PageConfig {
  return {
    title: 'Address space',
    summary: o.virtualMemory ? `paged · ${o.frames} × ${bytes(o.pageSize)}` : 'ideal memory',
    section: 'vm',
    blocks: [
      { title: 'Every process', facts: [
        { label: 'Code', value: '0x00000000', hint: 'read and execute' },
        { label: 'Data', value: '0x10000000', hint: 'read and write' },
        { label: 'Heap', value: 'after the data', hint: `grows with sbrk (ecall 9), up to ${bytes(o.heapMaxBytes)}` },
        { label: 'Stack', value: 'below 0x80000000', hint: `${bytes(o.stackBytes)}; sp starts at 0x7fffffdc` },
      ] },
      { title: 'Memory', facts: [
        o.virtualMemory
          ? { label: 'Paging', value: `${o.frames} frames × ${bytes(o.pageSize)}`, hint: `${POLICY[o.policy]} replacement; details on the Virtual memory page` }
          : { label: 'Paging', value: 'Off', hint: 'every page is resident and translation is free' },
      ] },
    ],
  }
}

function processes(o: Options): PageConfig {
  const s = schedulerInfo(o.scheduler)
  const facts: Fact[] = [
    { label: 'Scheduler', value: s.label },
    { label: s.slice, value: o.scheduler === 'fcfs' ? '–' : `${o.quantum.toLocaleString()} instructions`, hint: s.sliceHint },
  ]
  if (o.scheduler === 'mlfq') facts.push({ label: 'Queues', value: `${MLFQ_LEVELS}`, hint: `a boost to the top every ${MLFQ_BOOST} quanta` })
  if (s.usesNice) facts.push({ label: 'Nice values', value: 'Used', hint: 'set them in the Processes table' })
  facts.push({ label: 'Context switch', value: o.virtualMemory ? `${o.switchCycles.toLocaleString()} cycles` : 'Free',
               hint: o.virtualMemory ? undefined : 'it costs cycles only with virtual memory on' })
  return { title: 'Scheduling', summary: o.scheduler === 'fcfs' ? s.short : `${s.short} · ${o.quantum.toLocaleString()}`, section: 'processes', blocks: [{ facts }] }
}

export function pageConfig(page: InfoPage, o: Options): PageConfig | null {
  switch (page) {
    case 'pipeline': case 'datapath': case 'analytics': return cpu(o)
    case 'vm': return vm(o)
    case 'cache': return caches(o)
    case 'memory': return memory(o)
    case 'processes': return processes(o)
    default: return null
  }
}

export function PageInfo({ config, onOpenSettings }: { config: PageConfig; onOpenSettings: (s: SettingsSection) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>
        <button type="button" aria-label={`${config.title} configuration: ${config.summary}`}
                className={cn('flex h-7 min-w-0 items-center gap-1.5 rounded border px-2 text-2xs transition-colors',
                  open ? 'border-line-strong bg-hover text-fg' : 'border-line text-fg-2 hover:bg-hover hover:text-fg')}>
          <Info className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
          <span className="num hidden truncate sm:inline">{config.summary}</span>
          <ChevronDown className="size-3 shrink-0 opacity-70" aria-hidden />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        {/* focus the panel, not its Settings button (which would show a focus ring); Tab still reaches it */}
        <PopoverPrimitive.Content align="end" sideOffset={6} collisionPadding={8} tabIndex={-1}
          onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement | null)?.focus() }}
          className="z-50 flex max-h-[min(560px,var(--radix-popover-content-available-height))] w-[340px] flex-col rounded-md border border-line bg-surface shadow-lg shadow-black/25 focus:outline-none">
          <header className="flex h-9 shrink-0 items-center border-b border-line px-3">
            <h2 className="text-xs font-semibold">{config.title}</h2>
            <span className="ml-auto text-2xs text-fg-2">this run’s settings</span>
          </header>
          <div className="min-h-0 overflow-auto px-3 py-1">
            {config.blocks.map((b, i) => (
              <Fragment key={i}>
                {b.title && <h3 className="pt-2.5 pb-1 text-2xs font-medium tracking-wide text-fg-2 uppercase">{b.title}</h3>}
                <dl className="divide-y divide-line-subtle">
                  {b.facts.map((f) => (
                    <div key={f.label} className="flex items-baseline gap-3 py-1.5">
                      <dt className="shrink-0 text-xs text-fg-2">{f.label}</dt>
                      <dd className="ml-auto min-w-0 text-right">
                        <div className="num text-xs text-fg">{f.value}</div>
                        {f.hint && <div className="text-2xs leading-4 text-fg-2">{f.hint}</div>}
                      </dd>
                    </div>
                  ))}
                </dl>
              </Fragment>
            ))}
          </div>
          <footer className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-2">
            <span className="text-2xs text-fg-2">Changing them restarts the program.</span>
            <Button size="sm" icon={Settings} className="ml-auto" onClick={() => { setOpen(false); onOpenSettings(config.section) }}>Settings</Button>
          </footer>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}
