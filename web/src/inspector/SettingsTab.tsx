import { useEffect, useState, type ReactNode } from 'react'
import * as Collapsible from '@radix-ui/react-collapsible'
import { ChevronRight, RotateCcw } from 'lucide-react'
import { Button, cn, Segmented, Switch } from '../ui/primitives'
import { DEFAULT_OPTIONS, type Options } from '../sim/types'

const powersOfTwo = (from: number, to: number) => {
  const out: number[] = []
  for (let v = from; v <= to; v *= 2) out.push(v)
  return out
}

interface Props {
  applied: Options
  onApply: (o: Options) => void
}

export function SettingsTab({ applied, onApply }: Props) {
  const [draft, setDraft] = useState(applied)
  useEffect(() => setDraft(applied), [applied])
  const dirty = JSON.stringify(draft) !== JSON.stringify(applied)
  const set = <K extends keyof Options>(k: K, v: Options[K]) => setDraft((d) => ({ ...d, [k]: v }))
  const pipelined = draft.model === 'pipelined'

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-auto p-3 scroll-thin">
        <div className="grid gap-3 xl:grid-cols-2">
          <Card title="CPU and pipeline">
            <Row label="CPU model">
              <Segmented size="md" label="CPU model" value={draft.model} onChange={(v) => set('model', v)}
                         options={[{ value: 'pipelined', label: '5-stage pipeline' }, { value: 'single-cycle', label: 'Single-cycle' }]} />
            </Row>
            <Row label="Data forwarding" hint={pipelined ? 'EX/MEM and MEM/WB bypass paths' : 'pipeline only'}>
              <Switch label="Data forwarding" checked={draft.forwarding} disabled={!pipelined} onChange={(v) => set('forwarding', v)} />
            </Row>
            <Row label="Branch predictor" hint={pipelined ? undefined : 'pipeline only'}>
              <select className="control w-44" value={draft.predictor} disabled={!pipelined}
                      onChange={(e) => set('predictor', e.target.value as Options['predictor'])}>
                <option value="2bit">2-bit BTB</option>
                <option value="1bit">1-bit BTB</option>
                <option value="static">Static not-taken</option>
              </select>
            </Row>
            <Row label="BTB entries">
              <select className="control num w-44" value={draft.btbEntries} disabled={!pipelined || draft.predictor === 'static'}
                      onChange={(e) => set('btbEntries', Number(e.target.value))}>
                {powersOfTwo(1, 1024).map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
            </Row>
            <Row label="Cycle limit" hint="stops runaway programs">
              <NumberInput value={draft.maxCycles} min={100} max={1e9} onChange={(v) => set('maxCycles', v)} />
            </Row>
          </Card>

          <Card title="Virtual memory" action={<Switch label="Enable virtual memory" checked={draft.virtualMemory} onChange={(v) => set('virtualMemory', v)} />}>
            <div className={cn(!draft.virtualMemory && 'pointer-events-none opacity-45')}>
              <Row label="Page size">
                <select className="control num w-44" value={draft.pageSize} onChange={(e) => set('pageSize', Number(e.target.value))}>
                  {powersOfTwo(16, 65536).map((v) => <option key={v} value={v}>{v >= 1024 ? `${v / 1024} KiB` : `${v} B`}</option>)}
                </select>
              </Row>
              <Row label="Physical frames" hint="at least 2">
                <NumberInput value={draft.frames} min={2} max={65536} onChange={(v) => set('frames', v)} />
              </Row>
              <Row label="TLB entries" hint="0 disables the TLB">
                <NumberInput value={draft.tlbEntries} min={0} max={4096} onChange={(v) => set('tlbEntries', v)} />
              </Row>
              <Row label="Replacement policy">
                <select className="control w-44" value={draft.policy} onChange={(e) => set('policy', e.target.value as Options['policy'])}>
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
          </Card>
        </div>

        <Collapsible.Root className="group mt-3 rounded-md border border-slate-200">
          <Collapsible.Trigger className="flex h-8 w-full items-center gap-1.5 bg-slate-50 px-3 text-xs font-semibold text-slate-700">
            <ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" aria-hidden />
            Advanced timing and OS parameters
          </Collapsible.Trigger>
          <Collapsible.Content className="grid gap-x-8 border-t border-slate-200 px-3 py-1 md:grid-cols-2">
            <Row label="Page fault service" hint="cycles"><NumberInput value={draft.faultCycles} min={0} max={1e6} onChange={(v) => set('faultCycles', v)} /></Row>
            <Row label="Dirty write-back" hint="extra cycles"><NumberInput value={draft.writebackCycles} min={0} max={1e6} onChange={(v) => set('writebackCycles', v)} /></Row>
            <Row label="Page-table walk" hint="cycles per TLB miss"><NumberInput value={draft.walkCycles} min={0} max={1e5} onChange={(v) => set('walkCycles', v)} /></Row>
            <Row label="Context switch" hint="cycles"><NumberInput value={draft.switchCycles} min={0} max={1e6} onChange={(v) => set('switchCycles', v)} /></Row>
            <Row label="Time slice" hint="instructions"><NumberInput value={draft.quantum} min={1} max={1e7} onChange={(v) => set('quantum', v)} /></Row>
            <Row label="Stack size" hint="bytes"><NumberInput value={draft.stackBytes} min={256} max={1 << 24} onChange={(v) => set('stackBytes', v)} /></Row>
            <Row label="Heap limit" hint="bytes"><NumberInput value={draft.heapMaxBytes} min={0} max={1 << 26} onChange={(v) => set('heapMaxBytes', v)} /></Row>
          </Collapsible.Content>
        </Collapsible.Root>

        <div className="mt-3">
          <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => setDraft(DEFAULT_OPTIONS)}>Restore defaults</Button>
        </div>
      </div>

      {dirty && (
        <div className="flex items-center gap-3 border-t border-slate-200 bg-amber-50 px-3 py-2">
          <span className="size-1.5 rounded-full bg-amber-500" aria-hidden />
          <span className="text-xs text-amber-900">Unapplied changes. Applying restarts the simulation.</span>
          <div className="ml-auto flex gap-2">
            <Button size="sm" onClick={() => setDraft(applied)}>Discard</Button>
            <Button size="sm" variant="primary" onClick={() => onApply(draft)}>Apply & reset</Button>
          </div>
        </div>
      )}
    </div>
  )
}

function Card({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-md border border-slate-200">
      <header className="flex h-8 items-center border-b border-slate-200 bg-slate-50 px-3">
        <h3 className="text-xs font-semibold text-slate-700">{title}</h3>
        {action && <div className="ml-auto">{action}</div>}
      </header>
      <div className="px-3 py-1">{children}</div>
    </section>
  )
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-9 items-center justify-between gap-4 border-b border-slate-100 py-1 last:border-0">
      <div className="min-w-0">
        <div className="text-[13px] text-slate-800">{label}</div>
        {hint && <div className="text-2xs text-slate-500">{hint}</div>}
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
    <input className="control num w-44 text-right" inputMode="numeric" value={text}
           onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
  )
}
