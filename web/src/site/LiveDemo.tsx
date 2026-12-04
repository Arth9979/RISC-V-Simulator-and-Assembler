// The front page's live window: the real simulator (WebAssembly, in a worker) running in one of five views.
// Only the chosen tab is mounted, so only one simulator runs at a time.
import { useState } from 'react'
import { cn } from '../ui/primitives'
import { CacheDemo } from './demos/CacheDemo'
import { DatapathDemo, PipelineDemo } from './demos/PipelineDemo'
import { PredictorDemo } from './demos/PredictorDemo'
import { SchedulerDemo } from './demos/SchedulerDemo'

const TABS = [
  { id: 'pipeline', label: 'Pipeline', caption: 'The simulator core is stepping this loop one clock cycle at a time. Blue fetch, green decode, amber execute, purple memory, teal write-back; pink marks forwarding and red squashed wrong-path work.' },
  { id: 'datapath', label: 'Datapath', caption: 'The same pipeline drawn as hardware: muxes, the ALU, the pipeline registers and the hazard and forwarding units, with the value on every wire.' },
  { id: 'prediction', label: 'Prediction', caption: 'One program under four branch predictors, every branch and jump in order: gshare learns the alternating branch, and the return-address stack gets every return right.' },
  { id: 'cache', label: 'Caches', caption: 'A matrix summed by rows and then by columns through a 256-byte direct-mapped data cache. Switch to 1 KiB to watch the column misses disappear.' },
  { id: 'scheduling', label: 'Scheduling', caption: 'One interactive and one CPU-bound process, simulated under all six schedulers and played back on one clock.' },
] as const
type Tab = (typeof TABS)[number]['id']

export function LiveDemo() {
  const [tab, setTab] = useState<Tab>('pipeline')
  const tabs = (
    <div role="tablist" aria-label="Live demo" className="-my-1 flex gap-0.5 overflow-x-auto scroll-thin">
      {TABS.map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
                className={cn('h-7 shrink-0 rounded px-2.5 text-xs transition-colors',
                  tab === t.id ? 'bg-hover text-fg' : 'text-fg-3 hover:text-fg')}>
          {t.label}
        </button>
      ))}
    </div>
  )
  const Demo = { pipeline: PipelineDemo, datapath: DatapathDemo, prediction: PredictorDemo, cache: CacheDemo, scheduling: SchedulerDemo }[tab]
  return (
    <>
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)!.label}>
        <Demo key={tab} tabs={tabs} />
      </div>
      <p className="mt-3 text-xs leading-5 text-fg-3">Live: {TABS.find((t) => t.id === tab)!.caption}</p>
    </>
  )
}
