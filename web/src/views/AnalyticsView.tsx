import { useState } from 'react'
import { BarChart3, GitBranch } from 'lucide-react'
import { cn, EmptyState, Kpi, Pill, Section, Segmented, td, th, Tip } from '../ui/primitives'
import { rateTone, TONE, type Tone } from '../ui/semantics'
import { plural, shortHex } from '../format'
import { Split } from '../ui/Split'
import type { Cycle, MachineState, PredictorState } from '../sim/types'
import { PredictorFsm } from './PredictorFsm'

const fmt = (n: number) => n.toLocaleString('en-US')
const pct = (a: number, b: number, digits = 1) => (b ? `${((100 * a) / b).toFixed(digits)}%` : '–')

interface Props {
  state: MachineState | null
  predictor: PredictorState | null
  cycle: Cycle | null
  history: Cycle[]
  pipelined: boolean
  forwarding: boolean
}

export function AnalyticsView({ state, predictor, cycle, history, pipelined, forwarding }: Props) {
  if (!state) return <EmptyState icon={BarChart3} title="No statistics yet">Press Step or Run to start the program.</EmptyState>
  const s = state.stats
  return (
    <div className="flex min-h-0 flex-col gap-2 md:h-full">
      <div className="grid shrink-0 grid-cols-2 gap-2 xl:grid-cols-4">
        <Kpi label="Cycles" value={fmt(s.cycles)} sub="since reset" />
        <Kpi label="Instructions retired" value={fmt(s.instructions)} sub={pipelined ? 'reached write-back' : 'completed'} />
        <Kpi label="CPI" value={s.instructions ? s.cpi.toFixed(2) : '–'} sub="cycles / instruction" />
        <Kpi label="IPC" value={s.cycles && s.instructions ? (s.instructions / s.cycles).toFixed(2) : '–'} sub="instructions / cycle" />
      </div>
      <CycleBreakdown state={state} />
      <div className="md:min-h-0 md:flex-1">
        <Split id="analytics" initial={0.5} minFirst={320} minSecond={320}>
          <div className="flex h-full min-h-0 flex-col gap-2 overflow-auto">
            <Mix state={state} />
            <Hazards state={state} pipelined={pipelined} forwarding={forwarding} />
            {state.vm && <VmSummary state={state} />}
            {state.caches && <CacheSummary state={state} />}
          </div>
          <Predictor predictor={predictor} state={state} cycle={cycle} history={history} pipelined={pipelined} />
        </Split>
      </div>
    </div>
  )
}

/**
 * Where the cycles went: one bar whose parts add up to Cycles. Retired instructions count one cycle each;
 * the engine's stall counters give the rest; what is left (pipeline fill and drain, trap and syscall
 * drains, idle cycles) is the last segment.
 */
function CycleBreakdown({ state }: { state: MachineState }) {
  const s = state.stats
  const named = [
    { label: 'Useful (instructions retired)', value: s.instructions, color: 'var(--text-secondary)' },
    { label: 'Data hazards', value: s.dataStallCycles, color: 'var(--cat-1)' },
    { label: 'Branch flushes', value: s.controlStallCycles, color: 'var(--tone-red)' },
    { label: 'Cache misses', value: s.cacheStallCycles, color: 'var(--cat-6)' },
    { label: 'VM (walks, faults, switches)', value: s.vmStallCycles, color: 'var(--cat-4)' },
  ]
  const rest = s.cycles - named.reduce((a, p) => a + p.value, 0)
  if (rest < 0 && import.meta.env.DEV) console.warn(`cycle breakdown: the parts exceed cycles by ${-rest}`, s)
  const parts = [...named, { label: 'Pipeline fill/drain & other', value: Math.max(rest, 0), color: 'var(--border-strong)' }]
  const total = Math.max(parts.reduce((a, p) => a + p.value, 0), 1)
  const share = (v: number) => pct(v, total)
  return (
    <Section title="Where the cycles went" className="shrink-0" bodyClassName="overflow-visible"
             actions={<span className="num text-2xs text-fg-2">{fmt(s.cycles)} cycles</span>}>
      <div className="space-y-2.5 p-3">
        <div className="flex h-3 gap-px overflow-hidden rounded-[3px] bg-canvas" role="img"
             aria-label={parts.map((p) => `${p.label} ${fmt(p.value)} cycles (${share(p.value)})`).join(', ')}>
          {parts.filter((p) => p.value > 0).map((p) => (
            <Tip key={p.label} content={<>{p.label}: <span className="num">{fmt(p.value)}</span> cycles · <span className="num">{share(p.value)}</span></>}>
              <div className="h-full min-w-[2px]" style={{ background: p.color, width: `${(100 * p.value) / total}%` }} />
            </Tip>
          ))}
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
          {parts.map((p) => (
            <span key={p.label} className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-[2px]" style={{ background: p.color }} aria-hidden />
              <span className={p.value ? 'text-fg' : 'text-fg-2'}>{p.label}</span>
              <span className={cn('num', p.value ? 'text-fg-2' : 'text-fg-3')}>{fmt(p.value)} · {share(p.value)}</span>
            </span>
          ))}
        </div>
      </div>
    </Section>
  )
}

function Mix({ state }: { state: MachineState }) {
  const s = state.stats
  // its own categorical palette (--cat-n): the tones mean pipeline stages and outcomes elsewhere
  const mix: { label: string; value: number; color: string }[] = [
    { label: 'ALU', value: s.alu, color: 'var(--cat-1)' },
    { label: 'Multiply / divide', value: s.mulDiv, color: 'var(--cat-2)' },
    { label: 'Loads', value: s.loads, color: 'var(--cat-3)' },
    { label: 'Stores', value: s.stores, color: 'var(--cat-4)' },
    { label: 'Branches', value: s.branches, color: 'var(--cat-5)' },
    { label: 'Jumps', value: s.jumps, color: 'var(--cat-6)' },
    { label: 'System (ecall, ebreak)', value: s.system, color: 'var(--cat-7)' },
  ]
  return (
    <Section title="Instruction mix" className="shrink-0" bodyClassName="overflow-visible">
      <div className="p-3">
        <div className="flex h-2 gap-px overflow-hidden rounded-[2px] bg-canvas" role="img"
             aria-label={mix.map((m) => `${m.label} ${pct(m.value, s.instructions)}`).join(', ')}>
          {mix.filter((m) => m.value > 0).map((m) => (
            <div key={m.label} style={{ background: m.color, width: `${(100 * m.value) / Math.max(s.instructions, 1)}%` }} />
          ))}
        </div>
        <table className="mt-2 w-full">
          <tbody>
            {mix.map((m) => (
              <tr key={m.label}>
                <td className={cn(td, 'pl-0')}>
                  <span className="inline-flex items-center gap-2">
                    <span className="size-2 rounded-[2px]" style={{ background: m.color }} aria-hidden />
                    <span className={m.value ? 'text-fg' : 'text-fg-2'}>{m.label}</span>
                  </span>
                </td>
                <td className={cn(td, 'num text-right', m.value ? 'text-fg' : 'text-fg-3')}>{fmt(m.value)}</td>
                <td className={cn(td, 'num w-16 pr-0 text-right text-fg-2')}>{pct(m.value, s.instructions)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  )
}

function Hazards({ state, pipelined, forwarding }: { state: MachineState; pipelined: boolean; forwarding: boolean }) {
  const s = state.stats
  return (
    <Section title="Pipeline and hazards" className="shrink-0" bodyClassName="overflow-visible">
      {pipelined ? (
        <table className="w-full">
          <tbody>
            <Row label="Load-use stalls" value={s.loadUseStalls} hint={forwarding ? 'cycles waiting for a load result' : 'n/a without forwarding'} tone="slate" />
            <Row label="Data hazard stalls" value={s.rawStalls} hint={forwarding ? 'only without forwarding' : 'cycles waiting for write-back'} tone="slate" />
            <Row label="Branch mispredictions" value={s.mispredictions} hint={s.branches + s.jumps ? `${pct(s.mispredictions, s.branches + s.jumps)} of branches and jumps` : undefined} tone="red" />
            <Row label="Flushed cycles" value={s.controlStallCycles} hint="2 per misprediction" tone="red" />
            <Row label="Forward EX/MEM → EX" value={s.forwardExMem} tone="pink" />
            <Row label="Forward MEM/WB → EX" value={s.forwardMemWbEx} tone="pink" />
            <Row label="Forward MEM/WB → MEM" value={s.forwardMemWbMem} hint="store data" tone="pink" />
          </tbody>
        </table>
      ) : (
        <p className="p-3 text-xs text-fg-2">The single-cycle CPU has no pipeline: every instruction takes one cycle, so there are no hazards or stalls.</p>
      )}
    </Section>
  )
}

function Row({ label, value, hint, tone }: { label: string; value: number; hint?: string; tone: Tone }) {
  return (
    <tr>
      <td className={cn(td, 'pl-3')}>
        <span className="inline-flex items-center gap-2">
          <span className={cn('size-1.5 rounded-full', value ? TONE[tone].bar : 'bg-line-strong')} aria-hidden />
          <span className={value ? 'text-fg' : 'text-fg-2'}>{label}</span>
        </span>
      </td>
      <td className={cn(td, 'text-2xs text-fg-2')}>{hint}</td>
      <td className={cn(td, 'num pr-3 text-right', value ? 'text-fg' : 'text-fg-3')}>{fmt(value)}</td>
    </tr>
  )
}

function VmSummary({ state }: { state: MachineState }) {
  const v = state.vm!
  return (
    <Section title="Virtual memory" className="shrink-0" bodyClassName="overflow-visible">
      <div className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-3">
        <Kpi label="Accesses" value={fmt(v.accesses)} />
        <Kpi label="TLB hit rate" value={pct(v.tlbHits, v.tlbHits + v.tlbMisses)} sub={`${plural(v.tlbHits, 'hit')} · ${plural(v.tlbMisses, 'miss', 'misses')}`} tone={rateTone(v.tlbHits, v.tlbHits + v.tlbMisses)} />
        <Kpi label="Page faults" value={fmt(v.pageFaults)} sub={`${pct(v.pageFaults, v.accesses, 2)} of accesses`} />
        <Kpi label="Evictions" value={fmt(v.evictions)} />
        <Kpi label="Dirty write-backs" value={fmt(v.writebacks)} />
        <Kpi label="VM stall cycles" value={fmt(state.stats.vmStallCycles)} sub={`${pct(state.stats.vmStallCycles, state.stats.cycles)} of cycles`} />
      </div>
    </Section>
  )
}

function CacheSummary({ state }: { state: MachineState }) {
  const c = state.caches!
  const rows = ([['I-cache', c.icache], ['D-cache', c.dcache]] as const).filter(([, v]) => !!v)
  return (
    <Section title="Caches" className="shrink-0" bodyClassName="overflow-visible">
      <div className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-3">
        {rows.map(([name, v]) => (
          <Kpi key={name} label={`${name} hit rate`} value={pct(v!.stats.hits, v!.stats.accesses)}
               sub={`${plural(v!.stats.hits, 'hit')} · ${plural(v!.stats.misses, 'miss', 'misses')}`} tone={rateTone(v!.stats.hits, v!.stats.accesses)} />
        ))}
        {c.dcache && <Kpi label="D-cache write-backs" value={fmt(c.dcache.stats.writebacks + c.dcache.stats.memoryWrites)}
                          sub={c.dcache.stats.memoryWrites ? 'write-through stores' : 'dirty blocks evicted'} />}
        <Kpi label="Cache stall cycles" value={fmt(state.stats.cacheStallCycles)} sub={`${pct(state.stats.cacheStallCycles, state.stats.cycles)} of cycles`} />
      </div>
    </Section>
  )
}

const STATE_NAME = ['Strongly not taken', 'Weakly not taken', 'Weakly taken', 'Strongly taken']
const STATE_CLASS = [
  'bg-hover text-fg-2',
  'bg-hover text-fg-2',
  'bg-tgreen-bg text-tgreen',
  'bg-tgreen-bg text-tgreen ring-1 ring-inset ring-tgreen/40',
]

const MODE: Record<string, string> = { '2bit': '2-bit BTB', '1bit': '1-bit BTB', gshare: 'Gshare', static: 'Static not-taken' }
const PHT_CLASS = ['bg-hover', 'bg-line', 'bg-tgreen/45', 'bg-tgreen']

function Predictor({ predictor, state, cycle, history, pipelined }:
  { predictor: PredictorState | null; state: MachineState; cycle: Cycle | null; history: Cycle[]; pipelined: boolean }) {
  const [showAll, setShowAll] = useState(false)
  const [pinned, setPinned] = useState<number | null>(null)   // the branch whose counter the state diagram shows
  if (!pipelined || !predictor)
    return (
      <Section title="Branch predictor" className="h-full">
        <EmptyState icon={GitBranch} title="No branch predictor in the single-cycle CPU">
          Every instruction completes before the next one is fetched, so there is nothing to predict.
        </EmptyState>
      </Section>
    )
  const s = state.stats
  const control = s.branches + s.jumps
  const correct = control - s.mispredictions
  const accuracy = control ? correct / control : 0
  const gshare = predictor.kind === 'gshare'
  const used = predictor.entries.filter((e) => e.valid).length
  const active = cycle?.bp
  const hasTable = predictor.kind !== 'static'
  const shown = predictor.entries.map((e, i) => ({ e, i })).filter(({ e, i }) => showAll || e.valid || active?.index === i)
  return (
    <Section title="Branch predictor" className="h-full" bodyClassName="flex flex-col"
             actions={<span className="flex gap-1.5">
               <Pill tone="blue">{MODE[predictor.kind] ?? predictor.kind}{gshare && ` · ${predictor.historyBits}-bit history`}</Pill>
               {predictor.rasEntries > 0 && <Pill tone="slate">RAS {predictor.rasEntries}</Pill>}
             </span>}>
      <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-b border-line px-3 py-2">
        {hasTable && <span className="num text-xs text-fg-2">BTB {predictor.entries.length} entries · {used} used</span>}
        {hasTable && <Segmented label="BTB entries shown" value={showAll ? 'all' : 'used'} onChange={(v) => setShowAll(v === 'all')}
                                options={[{ value: 'used', label: 'Used only' }, { value: 'all', label: 'All' }]} />}
        <div className="flex min-w-56 flex-1 items-center gap-2.5">
          <span className="text-2xs text-fg-2">Accuracy</span>
          <div className="flex h-1.5 max-w-40 flex-1 gap-px overflow-hidden rounded-full bg-canvas">
            {control > 0 && <><div className="bg-tgreen" style={{ width: `${accuracy * 100}%` }} /><div className="flex-1 bg-tred" /></>}
          </div>
          <span className="num text-xs text-fg">{control ? `${(accuracy * 100).toFixed(1)}%` : '–'}</span>
          <span className="num text-2xs text-fg-2">{fmt(correct)} / {fmt(control)}</span>
        </div>
        {s.returns > 0 && (
          <span className="num text-2xs text-fg-2" title="Returns (jalr through ra) predicted correctly">
            returns <span className="text-fg">{fmt(s.returns - s.returnMispredictions)} / {fmt(s.returns)}</span>
          </span>
        )}
      </div>
      {/* outside the scrolling part, so it stays in view while a BTB row is picked */}
      {hasTable && <PredictorFsm predictor={predictor} history={history} pinned={pinned} onPin={setPinned} />}
      <div className="min-h-0 flex-1 overflow-auto">
        {gshare && predictor.pht && <Gshare predictor={predictor} active={active} cycle={cycle} />}
        {predictor.rasEntries > 0 && <ReturnStack predictor={predictor} active={active} />}
        {!hasTable ? (
          <EmptyState icon={GitBranch} title="Static prediction">
            Every branch is predicted not taken and jumps redirect in EX, so there is no table. Choose a 1-bit, 2-bit or gshare predictor in Settings.
          </EmptyState>
        ) : (
          <table className="w-full border-separate border-spacing-0">
            <thead className="sticky top-0 z-10">
              <tr>
                <th className={cn(th, 'w-12 text-right')}>#</th>
                <th className={th}>Tag (PC)</th>
                <th className={th}>Target</th>
                {!gshare && <th className={th}>Counter</th>}
                {!gshare && <th className={th}>Predicts</th>}
                <th className={cn(th, 'w-28')}>This cycle</th>
              </tr>
            </thead>
            <tbody>
              {shown.map(({ e, i }) => {
                const isActive = active?.index === i
                const outcome = !isActive ? null
                  : active!.mispredicted ? { tone: 'red' as const, text: 'MISPREDICT' }
                  : active!.hit ? { tone: 'green' as const, text: 'HIT' } : { tone: 'slate' as const, text: 'MISS' }
                const counter = predictor.kind === '2bit' ? e.counter : e.counter ? 3 : 0
                return (
                  <tr key={`${i}-${isActive ? cycle!.cycle : 0}`} aria-selected={e.valid && e.pc === pinned}
                      title={e.valid ? (e.pc === pinned ? 'Pinned in the state diagram' : 'Click to show its counter in the state diagram') : undefined}
                      onClick={() => e.valid && setPinned(e.pc === pinned ? null : e.pc)}
                      className={cn(e.valid && 'cursor-pointer hover:bg-hover', e.valid && e.pc === pinned && 'bg-hover shadow-[inset_2px_0_0_var(--accent-focus)]',
                        isActive && (active!.mispredicted ? 'flash-bad' : 'flash-read'))}>
                    <td className={cn(td, 'num text-right text-fg-2')}>{i}</td>
                    <td className={cn(td, 'num', e.valid ? 'text-fg' : 'text-fg-3')}>{e.valid ? shortHex(e.pc) : '–'}</td>
                    <td className={cn(td, 'num', e.valid ? 'text-fg' : 'text-fg-3')}>{e.valid ? shortHex(e.target) : '–'}</td>
                    {!gshare && (
                      <td className={td}>
                        {e.valid && (
                          <span className={cn('num inline-flex h-[18px] items-center gap-1.5 rounded px-1.5 text-2xs', STATE_CLASS[counter])}
                                title={predictor.kind === '2bit' ? STATE_NAME[counter] : undefined}>
                            {predictor.kind === '2bit' ? counter.toString(2).padStart(2, '0') : String(e.counter)}
                            {predictor.kind === '2bit' && <span className="font-sans">{STATE_NAME[counter]}</span>}
                          </span>
                        )}
                      </td>
                    )}
                    {!gshare && <td className={cn(td, counter >= 2 ? 'text-tgreen' : 'text-fg-2')}>{e.valid && (counter >= 2 ? 'Taken' : 'Not taken')}</td>}
                    <td className={td}>{outcome && <Pill tone={outcome.tone}>{outcome.text}</Pill>}</td>
                  </tr>
                )
              })}
              {shown.length === 0 && (
                <tr><td colSpan={6} className={cn(td, 'text-fg-2')}>No entries yet: the BTB fills as branches and jumps execute.</td></tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </Section>
  )
}

const bits = (v: number, n: number) => v.toString(2).padStart(n, '0')

/** Gshare: the global history register and the pattern history table it indexes (XOR the PC). */
function Gshare({ predictor, active, cycle }: { predictor: PredictorState; active: Cycle['bp'] | undefined; cycle: Cycle | null }) {
  const n = predictor.historyBits ?? 8
  const pht = predictor.pht ?? []
  const cols = pht.length >= 64 ? 32 : pht.length >= 16 ? 16 : pht.length
  const hit = active && active.pht !== undefined ? active.pht : -1
  return (
    <div className="border-b border-line px-3 py-2.5">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="text-2xs text-fg-2">Global history</span>
        <span className="num text-xs tracking-[0.2em] text-fg" title="Outcomes of the last branches, newest on the right (1 = taken)">{bits(predictor.history ?? 0, n)}</span>
        {active?.pht !== undefined && (
          <span className="num text-2xs text-fg-2">
            this cycle: pc/4 {bits((active.pc >>> 2) & (pht.length - 1), n)} XOR history {bits(active.history ?? 0, n)} = counter {active.pht}
          </span>
        )}
      </div>
      <div className="mt-2 grid gap-px" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
           role="img" aria-label={`Pattern history table: ${pht.filter((c) => c >= 2).length} of ${pht.length} counters predict taken`}>
        {pht.map((c, i) => (
          <div key={i === hit ? `${i}-${cycle?.cycle}` : i} title={`counter ${i}: ${bits(c, 2)} ${STATE_NAME[c]}`}
               className={cn('h-2.5 rounded-[1px]', PHT_CLASS[c], i === hit && (active!.mispredicted ? 'ring-1 ring-tred flash-bad' : 'ring-1 ring-fg flash-read'))} />
        ))}
      </div>
      <p className="mt-1.5 text-2xs text-fg-2">
        {pht.length} two-bit counters, green when they predict taken. A branch's direction comes from the counter at
        its PC XOR the history; the BTB below only supplies targets.
      </p>
    </div>
  )
}

/** The return-address stack, top first. */
function ReturnStack({ predictor, active }: { predictor: PredictorState; active: Cycle['bp'] | undefined }) {
  const ret = active?.return
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-3 py-2">
      <span className="text-2xs text-fg-2">Return-address stack</span>
      {predictor.ras.length === 0
        ? <span className="text-2xs text-fg-2">empty</span>
        : predictor.ras.map((a, i) => (
          <span key={i} className={cn('num rounded px-1.5 text-2xs leading-[18px]', i === 0 ? 'bg-tblue-bg text-tblue' : 'bg-hover text-fg-2')}
                title={i === 0 ? 'Top: the next return is predicted to go here' : undefined}>{shortHex(a)}</span>
        ))}
      <span className="num text-2xs text-fg-2">{predictor.ras.length}/{predictor.rasEntries}</span>
      {ret && <Pill tone={active!.mispredicted ? 'red' : 'green'}>{active!.fromRas ? (active!.mispredicted ? 'RETURN MISPREDICT' : 'RETURN HIT') : 'RETURN, STACK EMPTY'}</Pill>}
    </div>
  )
}
