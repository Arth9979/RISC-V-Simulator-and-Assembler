import { useEffect, useState, type ReactNode } from 'react'
import * as Collapsible from '@radix-ui/react-collapsible'
import { ChevronRight, RotateCcw } from 'lucide-react'
import { Button, cn, Drawer, Segmented, Switch } from '../ui/primitives'
import { DEFAULT_OPTIONS, type Options } from '../sim/types'
import { SCHEDULERS, schedulerInfo } from '../sim/schedulers'
import type { SettingsSection } from './PageInfo'

const powersOfTwo = (from: number, to: number) => {
  const out: number[] = []
  for (let v = from; v <= to; v *= 2) out.push(v)
  return out
}

interface Props {
  open: boolean
  onOpenChange: (v: boolean) => void
  applied: Options
  onApply: (o: Options) => void
  section?: SettingsSection     // open at this group, with its first control focused
}

export function SettingsDrawer({ open, onOpenChange, applied, onApply, section }: Props) {
  const [draft, setDraft] = useState(applied)
  useEffect(() => {
    if (open) setDraft(applied)
  }, [open, applied])
  useEffect(() => {
    if (!open || !section) return
    // after the dialog has focused its own panel
    const t = setTimeout(() => {
      const group = document.getElementById(`settings-${section}`)
      group?.scrollIntoView({ block: 'start' })
      group?.querySelector<HTMLElement>('[data-state="on"], button, select, input')?.focus()
    }, 0)
    return () => clearTimeout(t)
  }, [open, section])
  const dirty = JSON.stringify(draft) !== JSON.stringify(applied)
  const set = <K extends keyof Options>(k: K, v: Options[K]) => setDraft((d) => ({ ...d, [k]: v }))
  const pipelined = draft.model === 'pipelined'

  const footer = (
    <footer className="flex h-12 shrink-0 items-center gap-2 border-t border-line px-4">
      {dirty ? <span className="text-xs text-tamber">Unapplied changes · applying restarts the program</span>
        : <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => setDraft(DEFAULT_OPTIONS)}>Restore defaults</Button>}
      <div className="ml-auto flex gap-2">
        {dirty && <Button onClick={() => setDraft(applied)}>Discard</Button>}
        <Button variant="primary" disabled={!dirty} onClick={() => { onApply(draft); onOpenChange(false) }}>Apply & reset</Button>
      </div>
    </footer>
  )

  return (
    <Drawer open={open} onOpenChange={onOpenChange} title="Settings" footer={footer}>
      <Group id="settings-cpu" title="CPU and pipeline">
        <Row label="CPU model">
          <Segmented size="md" label="CPU model" value={draft.model} onChange={(v) => set('model', v)}
                     options={[{ value: 'pipelined', label: '5-stage pipeline' }, { value: 'single-cycle', label: 'Single-cycle' }]} />
        </Row>
        <Row label="Data forwarding" hint={pipelined ? 'EX/MEM and MEM/WB bypass paths' : 'pipeline only'}>
          <Switch label="Data forwarding" checked={draft.forwarding} disabled={!pipelined} onChange={(v) => set('forwarding', v)} />
        </Row>
        <Row label="Machine mode" hint="one program, which handles its own traps (mtvec, mret, the timer)">
          <Switch label="Machine mode" checked={draft.bare} onChange={(v) => set('bare', v)} />
        </Row>
        <Row label="Branch predictor" hint={pipelined ? undefined : 'pipeline only'}>
          <select className="control w-40" value={draft.predictor} disabled={!pipelined}
                  onChange={(e) => set('predictor', e.target.value as Options['predictor'])}>
            <option value="2bit">2-bit BTB</option>
            <option value="1bit">1-bit BTB</option>
            <option value="gshare">Gshare</option>
            <option value="static">Static not-taken</option>
          </select>
        </Row>
        <Row label="BTB entries">
          <select className="control num w-40" value={draft.btbEntries} disabled={!pipelined || draft.predictor === 'static'}
                  onChange={(e) => set('btbEntries', Number(e.target.value))}>
            {powersOfTwo(1, 1024).map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </Row>
        <Row label="Global history" hint={draft.predictor === 'gshare' ? `${2 ** draft.historyBits} counters` : 'gshare only'}>
          <select className="control num w-40" value={draft.historyBits} disabled={!pipelined || draft.predictor !== 'gshare'}
                  onChange={(e) => set('historyBits', Number(e.target.value))}>
            {Array.from({ length: 16 }, (_, i) => i + 1).map((v) => <option key={v} value={v}>{v} {v === 1 ? 'bit' : 'bits'}</option>)}
          </select>
        </Row>
        <Row label="Return-address stack" hint="predicts ret from the matching call">
          <select className="control num w-40" value={draft.rasEntries} disabled={!pipelined}
                  onChange={(e) => set('rasEntries', Number(e.target.value))}>
            {[0, 1, 2, 4, 8, 16, 32].map((v) => <option key={v} value={v}>{v ? `${v} entries` : 'Off'}</option>)}
          </select>
        </Row>
        <Row label="Cycle limit" hint="stops runaway programs">
          <NumberInput value={draft.maxCycles} min={100} max={1e9} onChange={(v) => set('maxCycles', v)} />
        </Row>
      </Group>

      <Group id="settings-vm" title="Virtual memory" action={<Switch label="Enable virtual memory" checked={draft.virtualMemory} onChange={(v) => set('virtualMemory', v)} />}>
        <div className={cn(!draft.virtualMemory && 'pointer-events-none opacity-40')}>
          <Row label="Page size">
            <select className="control num w-40" value={draft.pageSize} onChange={(e) => set('pageSize', Number(e.target.value))}>
              {powersOfTwo(16, 65536).map((v) => <option key={v} value={v}>{v >= 1024 ? `${v / 1024} KiB` : `${v} B`}</option>)}
            </select>
          </Row>
          <Row label="Physical frames" hint="at least 2"><NumberInput value={draft.frames} min={2} max={65536} onChange={(v) => set('frames', v)} /></Row>
          <Row label="TLB entries" hint="0 disables the TLB"><NumberInput value={draft.tlbEntries} min={0} max={4096} onChange={(v) => set('tlbEntries', v)} /></Row>
          <Row label="Replacement policy">
            <select className="control w-40" value={draft.policy} onChange={(e) => set('policy', e.target.value as Options['policy'])}>
              <option value="lru">LRU</option>
              <option value="fifo">FIFO</option>
              <option value="clock">Clock (second chance)</option>
              <option value="opt">Optimal</option>
            </select>
          </Row>
          <Row label="TLB replacement">
            <Segmented size="md" label="TLB replacement" value={draft.tlbPolicy} onChange={(v) => set('tlbPolicy', v)}
                       options={[{ value: 'lru', label: 'LRU' }, { value: 'fifo', label: 'FIFO' }]} />
          </Row>
          <Row label="Flush TLB on context switch" hint="otherwise entries are tagged by pid">
            <Switch label="Flush TLB on context switch" checked={draft.tlbFlush} onChange={(v) => set('tlbFlush', v)} />
          </Row>
        </div>
      </Group>

      <Group id="settings-cache" title="Caches">
        <p className="pb-1 text-2xs leading-4 text-fg-2">Timing only: a cache changes how long a program takes, never what it computes.</p>
        <CacheRows name="Instruction cache" on={draft.icache} size={draft.icacheSize} block={draft.icacheBlock} ways={draft.icacheWays}
                   onChange={(on, size, block, ways) => setDraft((d) => ({ ...d, icache: on, icacheSize: size, icacheBlock: block, icacheWays: ways }))} />
        <CacheRows name="Data cache" on={draft.dcache} size={draft.dcacheSize} block={draft.dcacheBlock} ways={draft.dcacheWays}
                   onChange={(on, size, block, ways) => setDraft((d) => ({ ...d, dcache: on, dcacheSize: size, dcacheBlock: block, dcacheWays: ways }))} />
        <div className={cn(!draft.icache && !draft.dcache && 'pointer-events-none opacity-40')}>
          <Row label="Replacement">
            <Segmented size="md" label="Cache replacement" value={draft.cachePolicy} onChange={(v) => set('cachePolicy', v)}
                       options={[{ value: 'lru', label: 'LRU' }, { value: 'fifo', label: 'FIFO' }]} />
          </Row>
          <Row label="Write policy" hint={draft.writePolicy === 'write-back' ? 'write-allocate; dirty blocks written on eviction' : 'no-write-allocate; every store goes to memory'}>
            <Segmented size="md" label="Write policy" value={draft.writePolicy} onChange={(v) => set('writePolicy', v)}
                       options={[{ value: 'write-back', label: 'Write-back' }, { value: 'write-through', label: 'Write-through' }]} />
          </Row>
          <Row label="Memory latency" hint="cycles per miss or memory write">
            <NumberInput value={draft.memoryCycles} min={0} max={10000} onChange={(v) => set('memoryCycles', v)} />
          </Row>
        </div>
      </Group>

      <Group id="settings-processes" title="Processes">
        <p className="pb-1 text-2xs leading-4 text-fg-2">Each editor tab runs as a process. Set each one's nice value on the Processes page.</p>
        <Row label="Scheduler">
          <select className="control w-40" value={draft.scheduler} onChange={(e) => set('scheduler', e.target.value as Options['scheduler'])}>
            {SCHEDULERS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </Row>
        <Row label={schedulerInfo(draft.scheduler).slice} hint={schedulerInfo(draft.scheduler).sliceHint}>
          <NumberInput value={draft.quantum} min={1} max={1e7} onChange={(v) => set('quantum', v)} />
        </Row>
        <Row label="Context switch" hint={draft.virtualMemory ? 'cycles' : 'cycles, with virtual memory on'}>
          <NumberInput value={draft.switchCycles} min={0} max={1e6} onChange={(v) => set('switchCycles', v)} />
        </Row>
      </Group>

      <Collapsible.Root className="group border-b border-line">
        <Collapsible.Trigger className="flex h-10 w-full items-center gap-1.5 px-4 text-xs font-medium text-fg-2 hover:text-fg">
          <ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" aria-hidden />
          Advanced timing and OS parameters
        </Collapsible.Trigger>
        <Collapsible.Content className="px-4 pb-2">
          <Row label="Page fault service" hint="cycles"><NumberInput value={draft.faultCycles} min={0} max={1e6} onChange={(v) => set('faultCycles', v)} /></Row>
          <Row label="Dirty write-back" hint="extra cycles"><NumberInput value={draft.writebackCycles} min={0} max={1e6} onChange={(v) => set('writebackCycles', v)} /></Row>
          <Row label="Page-table walk" hint="cycles per TLB miss"><NumberInput value={draft.walkCycles} min={0} max={1e5} onChange={(v) => set('walkCycles', v)} /></Row>
          <Row label="Stack size" hint="bytes"><NumberInput value={draft.stackBytes} min={256} max={1 << 24} onChange={(v) => set('stackBytes', v)} /></Row>
          <Row label="Heap limit" hint="bytes"><NumberInput value={draft.heapMaxBytes} min={0} max={1 << 26} onChange={(v) => set('heapMaxBytes', v)} /></Row>
        </Collapsible.Content>
      </Collapsible.Root>
    </Drawer>
  )
}

const kib = (v: number) => (v >= 1024 ? `${v / 1024} KiB` : `${v} B`)

/** One cache: on/off, size, block size and associativity (only combinations that make sense). */
function CacheRows({ name, on, size, block, ways, onChange }:
  { name: string; on: boolean; size: number; block: number; ways: number; onChange: (on: boolean, size: number, block: number, ways: number) => void }) {
  const fit = (s: number, b: number, w: number): [number, number, number] => {
    const bb = Math.min(b, s)
    return [s, bb, Math.max(1, Math.min(w, s / bb))]
  }
  const change = (s: number, b: number, w: number) => onChange(on, ...fit(s, b, w))
  const sets = size / (block * ways)
  return (
    <div className="border-t border-line-subtle py-1 first-of-type:border-0">
      <Row label={name} hint={on ? `${sets} set${sets === 1 ? '' : 's'} × ${ways} way${ways === 1 ? '' : 's'}${ways === size / block ? ' (fully associative)' : ways === 1 ? ' (direct-mapped)' : ''}` : 'off: every access takes one cycle'}>
        <Switch label={name} checked={on} onChange={(v) => onChange(v, size, block, ways)} />
      </Row>
      <div className={cn('grid grid-cols-3 gap-2 pb-1', !on && 'pointer-events-none opacity-40')}>
        <label className="text-2xs text-fg-2">Size
          <select className="control num mt-1 w-full" value={size} onChange={(e) => change(Number(e.target.value), block, ways)}>
            {powersOfTwo(32, 65536).map((v) => <option key={v} value={v}>{kib(v)}</option>)}
          </select>
        </label>
        <label className="text-2xs text-fg-2">Block
          <select className="control num mt-1 w-full" value={block} onChange={(e) => change(size, Number(e.target.value), ways)}>
            {powersOfTwo(4, Math.min(256, size)).map((v) => <option key={v} value={v}>{v} B</option>)}
          </select>
        </label>
        <label className="text-2xs text-fg-2">Ways
          <select className="control num mt-1 w-full" value={ways} onChange={(e) => change(size, block, Number(e.target.value))}>
            {powersOfTwo(1, Math.min(64, size / block)).map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
      </div>
    </div>
  )
}

function Group({ id, title, action, children }: { id?: string; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="border-b border-line px-4 py-3">
      <header className="mb-1 flex items-center">
        <h3 className="text-2xs font-medium tracking-wide text-fg-2 uppercase">{title}</h3>
        {action && <div className="ml-auto">{action}</div>}
      </header>
      {children}
    </section>
  )
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-10 items-center justify-between gap-4 py-1">
      <div className="min-w-0">
        <div className="text-[13px] text-fg">{label}</div>
        {hint && <div className="text-2xs text-fg-2">{hint}</div>}
      </div>
      {children}
    </div>
  )
}

function NumberInput({ value, min, max, onChange }: { value: number; min: number; max: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = () => {
    const v = Math.round(Number(text))
    if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)))
    else setText(String(value))
  }
  return (
    <input className="control num w-40 text-right" inputMode="numeric" value={text} aria-label="value"
           onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
  )
}
