import { useEffect, useState, type ReactNode } from 'react'
import * as Collapsible from '@radix-ui/react-collapsible'
import { ChevronRight, RotateCcw } from 'lucide-react'
import { Button, cn, Drawer, Segmented, Switch } from '../ui/primitives'
import { DEFAULT_OPTIONS, type Options } from '../sim/types'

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
}

export function SettingsDrawer({ open, onOpenChange, applied, onApply }: Props) {
  const [draft, setDraft] = useState(applied)
  useEffect(() => {
    if (open) setDraft(applied)
  }, [open, applied])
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
      <Group title="CPU and pipeline">
        <Row label="CPU model">
          <Segmented size="md" label="CPU model" value={draft.model} onChange={(v) => set('model', v)}
                     options={[{ value: 'pipelined', label: '5-stage pipeline' }, { value: 'single-cycle', label: 'Single-cycle' }]} />
        </Row>
        <Row label="Data forwarding" hint={pipelined ? 'EX/MEM and MEM/WB bypass paths' : 'pipeline only'}>
          <Switch label="Data forwarding" checked={draft.forwarding} disabled={!pipelined} onChange={(v) => set('forwarding', v)} />
        </Row>
        <Row label="Branch predictor" hint={pipelined ? undefined : 'pipeline only'}>
          <select className="control w-40" value={draft.predictor} disabled={!pipelined}
                  onChange={(e) => set('predictor', e.target.value as Options['predictor'])}>
            <option value="2bit">2-bit BTB</option>
            <option value="1bit">1-bit BTB</option>
            <option value="static">Static not-taken</option>
          </select>
        </Row>
        <Row label="BTB entries">
          <select className="control num w-40" value={draft.btbEntries} disabled={!pipelined || draft.predictor === 'static'}
                  onChange={(e) => set('btbEntries', Number(e.target.value))}>
            {powersOfTwo(1, 1024).map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </Row>
        <Row label="Cycle limit" hint="stops runaway programs">
          <NumberInput value={draft.maxCycles} min={100} max={1e9} onChange={(v) => set('maxCycles', v)} />
        </Row>
      </Group>

      <Group title="Virtual memory" action={<Switch label="Enable virtual memory" checked={draft.virtualMemory} onChange={(v) => set('virtualMemory', v)} />}>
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

      <Collapsible.Root className="group border-b border-line">
        <Collapsible.Trigger className="flex h-10 w-full items-center gap-1.5 px-4 text-xs font-medium text-fg-2 hover:text-fg">
          <ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" aria-hidden />
          Advanced timing and OS parameters
        </Collapsible.Trigger>
        <Collapsible.Content className="px-4 pb-2">
          <Row label="Page fault service" hint="cycles"><NumberInput value={draft.faultCycles} min={0} max={1e6} onChange={(v) => set('faultCycles', v)} /></Row>
          <Row label="Dirty write-back" hint="extra cycles"><NumberInput value={draft.writebackCycles} min={0} max={1e6} onChange={(v) => set('writebackCycles', v)} /></Row>
          <Row label="Page-table walk" hint="cycles per TLB miss"><NumberInput value={draft.walkCycles} min={0} max={1e5} onChange={(v) => set('walkCycles', v)} /></Row>
          <Row label="Context switch" hint="cycles"><NumberInput value={draft.switchCycles} min={0} max={1e6} onChange={(v) => set('switchCycles', v)} /></Row>
          <Row label="Time slice" hint="instructions"><NumberInput value={draft.quantum} min={1} max={1e7} onChange={(v) => set('quantum', v)} /></Row>
          <Row label="Stack size" hint="bytes"><NumberInput value={draft.stackBytes} min={256} max={1 << 24} onChange={(v) => set('stackBytes', v)} /></Row>
          <Row label="Heap limit" hint="bytes"><NumberInput value={draft.heapMaxBytes} min={0} max={1 << 26} onChange={(v) => set('heapMaxBytes', v)} /></Row>
        </Collapsible.Content>
      </Collapsible.Root>
    </Drawer>
  )
}

function Group({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-line px-4 py-3">
      <header className="mb-1 flex items-center">
        <h3 className="text-2xs font-medium tracking-wide text-fg-3 uppercase">{title}</h3>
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
        {hint && <div className="text-2xs text-fg-3">{hint}</div>}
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
