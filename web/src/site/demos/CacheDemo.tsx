// The data cache, live: the locality example (a 16x16 matrix summed by rows, then by columns) stepping through
// a direct-mapped cache. Each access is split into tag, set and offset, the sets fill and get evicted, and the
// hit rate of each phase shows why access order matters.
import { useRef, useState, type ReactNode } from 'react'
import { Pause, Play, RotateCcw } from 'lucide-react'
import { EXAMPLES } from '../../examples'
import type { SimulatorClient } from '../../sim/client'
import { DEFAULT_OPTIONS, type CacheAccess, type CacheView, type Options } from '../../sim/types'
import { cn } from '../../ui/primitives'
import { appLink } from '../links'
import { Choice, DemoButton, DemoShell, DemoTitle, prefersMotion, useDemoClient, useOnScreen, useTicker } from './shell'

const EX = EXAMPLES.find((e) => e.id === 'cache')!
type Phase = 'fill' | 'rows' | 'columns'
const PHASES: { id: Phase; label: string; what: string }[] = [
  { id: 'fill', label: 'Fill', what: 'stores, row by row' },
  { id: 'rows', label: 'Row order', what: 'loads 4 bytes apart' },
  { id: 'columns', label: 'Column order', what: 'loads 64 bytes apart' },
]
interface Seen { addr: number; paddr: number; hit: boolean; write: boolean; set: number; tag: number; offset: number; phase: Phase; evicted?: number }
const SPEEDS = [{ value: 3, label: 'Slow' }, { value: 24, label: 'Fast' }, { value: 160, label: 'Faster' }]
const hex = (v: number, pad = 8) => '0x' + (v >>> 0).toString(16).padStart(pad, '0')
const bits = (v: number, n: number) => (v >>> 0).toString(2).padStart(n, '0').slice(-n)
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '–')

export function CacheDemo({ tabs }: { tabs?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const visible = useOnScreen(box)
  const [size, setSize] = useState<256 | 1024>(256)
  const [speed, setSpeed] = useState(24)
  const [playing, setPlaying] = useState(prefersMotion)
  const [cache, setCache] = useState<CacheView | null>(null)
  const [recent, setRecent] = useState<Seen[]>([])
  const [counts, setCounts] = useState<Record<Phase, [number, number]>>({ fill: [0, 0], rows: [0, 0], columns: [0, 0] })
  const [cycle, setCycle] = useState(0)
  const finished = useRef(false)
  const symbols = useRef<Record<string, number>>({})
  const sizeRef = useRef(size)
  sizeRef.current = size

  const options = (s: number): Options => ({ ...DEFAULT_OPTIONS, ...EX.options, dcacheSize: s })
  const reset = async (c: SimulatorClient, s = sizeRef.current) => {
    const r = await c.load([EX.source], ['cache.asm'], [0], options(s))
    if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('; '))
    symbols.current = (await c.listing(1)).symbols
    finished.current = false
    setRecent([])
    setCounts({ fill: [0, 0], rows: [0, 0], columns: [0, 0] })
    setCycle(0)
    setCache((await c.snapshot(0, false)).cache?.dcache ?? null)
  }
  const { client, ready, failed, guard } = useDemoClient(visible, reset)
  const phaseOf = (pc: number): Phase => (pc >= (symbols.current.col_j ?? Infinity) ? 'columns' : pc >= (symbols.current.row_i ?? Infinity) ? 'rows' : 'fill')

  const refresh = async (c: SimulatorClient) => {
    const snap = await c.snapshot(0, false)
    setCache(snap.cache?.dcache ?? null)
    setCycle(snap.state.stats.cycles)
  }
  const tick = async () => {
    const c = client.current
    if (!c) return
    if (finished.current) {
      await reset(c)
      return
    }
    const r = await c.step(speed)
    const seen: Seen[] = []
    for (const cy of r.cycles) {
      const d: CacheAccess | undefined = cy.cache?.d
      if (!d) continue
      seen.push({ addr: d.vaddr, paddr: d.addr, hit: d.hit, write: d.write, set: d.set, tag: d.tag, offset: d.offset, phase: phaseOf(cy.stages.MEM.pc ?? 0),
                  evicted: d.evicted ? d.evictedAddr : undefined })
    }
    if (seen.length) {
      setRecent((x) => x.concat(seen).slice(-96))
      setCounts((n) => {
        const out = { ...n }
        for (const s of seen) out[s.phase] = [out[s.phase][0] + (s.hit ? 1 : 0), out[s.phase][1] + 1]
        return out
      })
    }
    await refresh(c)
    if (r.status !== 'running') finished.current = true
    return finished.current ? 3000 : undefined
  }
  useTicker(playing && visible && ready, tick, 300)

  /** Start over and run (without drawing) to the first instruction of a phase. */
  const jump = async (phase: Phase) => {
    const c = client.current
    if (!c) return
    setPlaying(false)
    await reset(c)
    if (phase === 'fill') return
    await c.setBreakpoints([{ pid: 0, pc: symbols.current[phase === 'rows' ? 'row_i' : 'col_j'] }])
    await c.run()
    await c.setBreakpoints([])
    await refresh(c)
    setPlaying(true)
  }

  const last = recent[recent.length - 1]
  const sets = cache?.sets ?? size / 16
  const lines = cache?.lines ?? []
  const current: Phase = last?.phase ?? 'fill'
  const stats = cache?.stats
  const cols = sets > 16 ? 'grid-cols-8' : 'grid-cols-4 sm:grid-cols-8'

  return (
    <DemoShell boxRef={box} title={tabs ?? <DemoTitle name="cache.asm" detail="data cache · direct-mapped · 16-byte blocks" />}
               status={<>cycle <span className="text-fg">{cycle.toLocaleString()}</span>{finished.current && <span className="text-tgreen"> · finished</span>}</>}
               controls={<>
                 <DemoButton label={playing ? 'Pause' : 'Play'} onClick={() => setPlaying(!playing)} icon={playing ? Pause : Play} />
                 <DemoButton label="Start over" onClick={() => { if (client.current) guard(reset(client.current)) }} icon={RotateCcw} />
               </>}
               open={appLink('cache') + '#/cache'} failed={failed}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-3 py-2">
        <Choice label="Data cache" value={size} options={[{ value: 256, label: '256 B' }, { value: 1024, label: '1 KiB' }]}
                onChange={(v) => { setSize(v); if (client.current) guard(reset(client.current, v)) }} />
        <Choice label="Speed" value={speed} options={SPEEDS} onChange={setSpeed} />
        <span className="flex items-center gap-1.5 text-2xs text-fg-3">
          <span>Jump to</span>
          {PHASES.map((p) => (
            <button key={p.id} type="button" onClick={() => guard(jump(p.id))} disabled={!ready}
                    className="h-5 rounded border border-line px-1.5 text-2xs text-fg-2 hover:text-fg disabled:opacity-40">{p.label}</button>
          ))}
        </span>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        <div className="space-y-4 border-b border-line p-3 lg:border-r lg:border-b-0">
          {/* the last access, split into its fields */}
          <div>
            <p className="text-2xs text-fg-3">Last access</p>
            {last ? (
              <>
                <p className="num mt-1 flex items-center gap-2 text-sm text-fg">
                  {last.write ? 'sw' : 'lw'} {hex(last.addr)}
                  <span className={cn('rounded px-1.5 text-2xs font-medium', last.hit ? 'bg-tgreen-bg text-tgreen' : 'bg-tred-bg text-tred')}>{last.hit ? 'hit' : 'miss'}</span>
                </p>
                <p className="num mt-0.5 text-2xs text-fg-3">physical {hex(last.paddr)}: the cache is indexed and tagged by it</p>
                <div className="num mt-2 flex overflow-hidden rounded border border-line text-[11px]">
                  <Field label="tag" value={'0x' + last.tag.toString(16)} tone="text-fg-2" grow />
                  <Field label={`set (${cache?.indexBits ?? 4} bits)`} value={bits(last.set, cache?.indexBits ?? 4)} tone="text-tblue" />
                  <Field label="offset (4 bits)" value={bits(last.offset, 4)} tone="text-tamber" />
                </div>
                <p className="mt-1.5 text-2xs text-fg-3">
                  {last.hit ? `set ${last.set} already holds this block` : last.evicted !== undefined
                    ? `set ${last.set} held another block (${hex(last.evicted)}): evicted` : `set ${last.set} was empty: loaded`}
                </p>
              </>
            ) : <p className="mt-1 text-2xs text-fg-3">{visible ? 'Waiting for the first load or store…' : ' '}</p>}
          </div>

          {/* hit rate per phase: the point of the example */}
          <div>
            <p className="text-2xs text-fg-3">Hit rate by phase</p>
            <ul className="mt-1.5 space-y-1.5">
              {PHASES.map((p) => {
                const [h, n] = counts[p.id]
                return (
                  <li key={p.id} className={cn('rounded border px-2 py-1.5', p.id === current ? 'border-line-strong' : 'border-line-subtle')}>
                    <div className="flex items-baseline justify-between gap-2 text-xs">
                      <span className={p.id === current ? 'text-fg' : 'text-fg-2'}>{p.label} <span className="text-2xs text-fg-3">{p.what}</span></span>
                      <span className="num text-fg">{pct(h, n)}</span>
                    </div>
                    <div className="mt-1 h-1 overflow-hidden rounded-full bg-line-subtle">
                      <div className="h-full rounded-full bg-tgreen transition-[width]" style={{ width: n ? `${(100 * h) / n}%` : 0 }} />
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>
          {stats && (
            <p className="num text-2xs text-fg-3">
              {stats.accesses.toLocaleString()} accesses · {stats.misses.toLocaleString()} misses · {stats.writebacks} write-backs ·{' '}
              {stats.stallCycles.toLocaleString()} stall cycles
            </p>
          )}
        </div>

        <div className="min-w-0 p-3">
          <p className="text-2xs text-fg-3">{sets} sets × 1 way · each shows the tag of the block it holds</p>
          <div className={cn('mt-2 grid gap-1', cols)}>
            {Array.from({ length: sets }, (_, set) => {
              const [valid, dirty, tag] = lines[set] ?? [false, false, 0]
              const hot = last && last.set === set
              return (
                <div key={set} title={valid ? `set ${set}: block ${hex(((tag << (cache?.indexBits ?? 4)) | set) << 4)}${dirty ? ', dirty' : ''}` : `set ${set}: empty`}
                     className={cn('num rounded border px-1.5 py-1 text-[10px] leading-4',
                       hot ? (last.hit ? 'border-tgreen bg-tgreen-bg' : 'border-tred bg-tred-bg') : 'border-line-subtle')}>
                  <div className="flex justify-between text-fg-3"><span>{set}</span>{dirty && <span className="text-tamber">D</span>}</div>
                  <div className={valid ? 'text-fg' : 'text-fg-3'}>{valid ? '0x' + tag.toString(16) : '–'}</div>
                </div>
              )
            })}
          </div>
          <p className="mt-4 text-2xs text-fg-3">The last {recent.length} accesses, oldest first</p>
          <div className="mt-1.5 flex flex-wrap gap-[3px]" aria-label={`${recent.filter((r) => r.hit).length} hits in the last ${recent.length} accesses`}>
            {recent.map((r, i) => (
              <span key={i} className={cn('size-2.5 rounded-[2px]', r.hit ? 'bg-tgreen' : 'bg-tred', r.write && 'opacity-60')}
                    title={`${r.write ? 'store' : 'load'} ${hex(r.addr)}: ${r.hit ? 'hit' : 'miss'}`} />
            ))}
          </div>
        </div>
      </div>
      <p className="border-t border-line px-3 py-2 text-2xs leading-5 text-fg-3">
        Row order uses all four words of a block before moving on: one miss, then three hits. Column order jumps 64 bytes,
        so with 256 bytes the cache holds four rows and every load misses. With 1 KiB the whole matrix fits and the column loop
        hits too.
      </p>
    </DemoShell>
  )
}

function Field({ label, value, tone, grow }: { label: string; value: string; tone: string; grow?: boolean }) {
  return (
    <span className={cn('flex flex-col border-r border-line px-2 py-1 last:border-r-0', grow && 'flex-1')}>
      <span className="text-[10px] text-fg-3">{label}</span>
      <span className={tone}>{value}</span>
    </span>
  )
}

