// The front page: what the project is, the live simulator (pipeline, datapath, caches, scheduling), and what it models.
import type { ReactNode } from 'react'
import { ArrowRight } from 'lucide-react'
import { EXAMPLES, PROCESS_EXAMPLES, optionFlags, processExample } from '../examples'
import { cn } from '../ui/primitives'
import { STAGE_TONE, TONE } from '../ui/semantics'
import type { StageName } from '../sim/types'
import { LiveDemo } from './LiveDemo'
import { appLink, href } from './links'
import { Tag, TerminalTabs } from './ui'

export default function Home() {
  return (
    <main>
      {/* ------------------------------------------------------------ hero */}
      <section className="mx-auto max-w-6xl px-4 pt-14 pb-10 sm:px-6 sm:pt-20 md:pb-14">
        <p className="eyebrow">Assembler · Pipeline · Caches · Virtual memory · Scheduling</p>
        <h1 className="mt-4 max-w-3xl text-[2.15rem] leading-[1.1] font-semibold tracking-tight text-balance text-fg sm:text-5xl md:text-[3.5rem]">
          RV32IM Pipeline, Memory &amp; OS Simulator
        </h1>
        <p className="mt-5 max-w-2xl text-base leading-7 text-fg-2 sm:text-lg sm:leading-8">
          Write RISC-V assembly and watch it run: pipeline hazards, the datapath wire by wire, caches, demand paging and
          processes under six schedulers, all from the same C++17 core, compiled to WebAssembly and running in your browser.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <a href={appLink()} className="btn-primary h-10 px-4 text-sm">Launch Simulator</a>
          <a href={href('docs/')} className="btn-secondary h-10 px-4 text-sm">Read the Docs</a>
        </div>
        <ul className="mt-8 flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs text-fg-3" aria-label="Specifications">
          {['RV32IM', '5-Stage Pipeline', 'I- & D-Caches', 'Demand Paging & TLB', '6 Schedulers', 'Zero Backend'].map((s, i) => (
            <li key={s} className="flex items-center gap-3">{i > 0 && <span aria-hidden>·</span>}{s}</li>
          ))}
        </ul>
      </section>

      {/* ------------------------------------------------------------ live pipeline */}
      <section className="mx-auto max-w-6xl px-4 sm:px-6" aria-label="Live simulator">
        <LiveDemo />
      </section>

      {/* ------------------------------------------------------------ features */}
      <section className="mx-auto max-w-6xl px-4 py-20 sm:px-6 md:py-28">
        <div className="max-w-2xl">
          <p className="eyebrow">What it models</p>
          <h2 className="mt-3 text-2xl font-semibold tracking-tight text-fg sm:text-3xl">A machine you can watch, cycle by cycle</h2>
          <p className="mt-3 text-fg-2">
            Every structure the simulator models has a view: the pipeline registers and forwarding paths, the datapath
            with each wire's value, the branch predictor's tables, cache sets, physical frames, the TLB and the processes' schedule.
          </p>
        </div>
        <div className="mt-10 grid grid-cols-[minmax(0,1fr)] gap-px overflow-hidden rounded-xl border border-line-subtle bg-line-subtle md:grid-cols-2">
          <Feature n="01" title="5-stage pipeline and its datapath" link={[href('docs/pipeline/'), 'How the pipeline works']}
                   text="Forwarding from EX/MEM and MEM/WB, a one-cycle load-use stall, and branch prediction (1-bit, 2-bit or gshare, with an optional return-address stack) whose mispredictions flush IF and ID. The datapath view draws it as hardware, with the value on every wire and the control signals of each stage.">
            <MiniPipeline />
          </Feature>
          <Feature n="02" title="Instruction and data caches" link={[href('docs/caches/'), 'Sets, ways and write policies']}
                   text="Set-associative caches on physical addresses, with LRU or FIFO replacement and write-back or write-through stores. Each access is split into tag, set and offset; misses and write-backs cost memory cycles that show up in the CPI.">
            <MiniCache />
          </Feature>
          <Feature n="03" title="Demand-paged virtual memory" link={[href('docs/virtual-memory/'), 'Paging, TLB and policies']}
                   text="Pages load on first touch into a fixed pool of frames. FIFO, LRU, Clock and Optimal replacement, a TLB tagged by process, dirty write-backs, and fault time that shows up in the CPI.">
            <MiniPaging />
          </Feature>
          <Feature n="04" title="Processes under six schedulers" link={[href('docs/processes/'), 'Processes and scheduling']}
                   text="Each program runs as a process that can sleep. Round-robin, first-come first-served, priority, a multi-level feedback queue, and Linux's CFS and EEVDF, with nice values and each process's waiting, response and turnaround time.">
            <MiniSchedule />
          </Feature>
          <Feature n="05" title="One address space, precise traps" link={[href('docs/virtual-memory/#address-space'), 'Address space and protection']}
                   text="Every process gets the same protected address space. Traps are taken in MEM, so they are precise; a faulting process is killed and the others carry on.">
            <MemoryMap />
          </Feature>
          <Feature n="06" title="Native CLI, same results in the browser" link={[href('docs/cli/'), 'CLI reference']}
                   text="rvasm, rvsim and vmsim build from the same library the web app compiles to WebAssembly. A test runs both and requires identical results.">
            <CliTabs />
          </Feature>
        </div>
      </section>

      {/* ------------------------------------------------------------ examples */}
      <section className="border-y border-line-subtle bg-surface/40">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 md:py-20">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="eyebrow">Examples</p>
              <h2 className="mt-3 text-2xl font-semibold tracking-tight text-fg">Start from a program that shows something</h2>
            </div>
            <a href={href('examples/')} className="flex items-center gap-1 text-sm text-fg-2 hover:text-fg">
              All {EXAMPLES.length + PROCESS_EXAMPLES.length} examples <ArrowRight className="size-4" aria-hidden />
            </a>
          </div>
          <div className="mt-8 grid gap-4 md:grid-cols-3">
            {['hazards', 'cache', 'scheduling'].map((id) => {
              const px = processExample(id)
              const ex = px ?? EXAMPLES.find((e) => e.id === id)!
              const flags = px ? [px.flags] : optionFlags(EXAMPLES.find((e) => e.id === id)!.options).filter((f) => f !== '--predictor 2bit')
              return (
                <a key={id} href={appLink(id)} className="group flex flex-col rounded-lg border border-line-subtle bg-surface p-5 transition-colors hover:border-line">
                  <h3 className="font-medium text-fg">{ex.title}</h3>
                  <p className="mt-2 flex-1 text-sm leading-6 text-fg-2">{ex.summary}</p>
                  <div className="mt-4 flex flex-wrap gap-1.5">
                    {ex.topics.map((t) => <Tag key={t}>{t}</Tag>)}
                    {flags.map((f) => <Tag key={f} mono>{f}</Tag>)}
                  </div>
                  <span className="mt-5 flex items-center gap-1 text-sm text-fg">
                    Open in Simulator <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
                  </span>
                </a>
              )
            })}
          </div>
        </div>
      </section>

      {/* ------------------------------------------------------------ verification */}
      <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6 md:py-20">
        <div className="grid gap-10 md:grid-cols-[1fr_1.4fr] md:gap-16">
          <div>
            <p className="eyebrow">Verification</p>
            <h2 className="mt-3 text-2xl font-semibold tracking-tight text-fg">Checked against independent models</h2>
            <p className="mt-3 text-fg-2">
              The assembler, both CPU models, the memory manager and the WebAssembly build are each tested against
              something that was written separately.
            </p>
            <a href={href('about/#verification')} className="mt-5 inline-flex items-center gap-1 text-sm text-fg hover:underline">
              How it is tested <ArrowRight className="size-4" aria-hidden />
            </a>
          </div>
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line-subtle bg-line-subtle">
            {[
              ['323', 'regression checks: encodings, programs in every configuration, exact pipeline timing'],
              ['137', 'checks that the WebAssembly build matches native rvsim, cycle by cycle, under every scheduler and predictor'],
              ['RV32IM', 'differential fuzzing against a Python model, with 2–5 tiny frames'],
              ['360', 'cache runs replayed access by access through an independent Python model'],
            ].map(([v, l]) => (
              <div key={l} className="bg-canvas p-5">
                <dt className="sr-only">{l}</dt>
                <dd className="num text-2xl font-semibold tracking-tight text-fg">{v}</dd>
                <dd className="mt-1 text-sm leading-6 text-fg-3">{l}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* ------------------------------------------------------------ closing */}
      <section className="mx-auto max-w-6xl px-4 pb-20 sm:px-6">
        <div className="flex flex-col items-start justify-between gap-6 rounded-xl border border-line-subtle p-6 sm:p-8 md:flex-row md:items-center">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-fg">Nothing to install</h2>
            <p className="mt-1 text-fg-2">The whole simulator runs in this tab. Your program stays on your machine.</p>
          </div>
          <div className="flex flex-wrap gap-3">
            <a href={appLink()} className="btn-primary h-10 px-4 text-sm">Launch Simulator</a>
            <a href={href('examples/')} className="btn-secondary h-10 px-4 text-sm">Browse examples</a>
          </div>
        </div>
      </section>
    </main>
  )
}

function Feature({ n, title, text, link, children }: { n: string; title: string; text: string; link: [string, string]; children: ReactNode }) {
  return (
    <article className="flex min-w-0 flex-col bg-canvas p-5 sm:p-7">
      <p className="num text-xs text-fg-3">{n}</p>
      <h3 className="mt-2 text-lg font-medium tracking-tight text-fg">{title}</h3>
      <p className="mt-2 text-sm leading-6 text-fg-2">{text}</p>
      <div className="mt-6 flex-1">{children}</div>
      <a href={link[0]} className="mt-5 inline-flex items-center gap-1 self-start text-sm text-fg-2 hover:text-fg">
        {link[1]} <ArrowRight className="size-3.5" aria-hidden />
      </a>
    </article>
  )
}

// ---------------------------------------------------------------- feature illustrations
// Drawn with the simulator's colours. The timings are the real ones for these instructions.
type Cell = [number, StageName, ('held' | 'fwd')?]
const PIPE_ROWS: { text: string; cells: Cell[] }[] = [
  { text: 'lw   t0, 0(s0)', cells: [[0, 'IF'], [1, 'ID'], [2, 'EX'], [3, 'MEM'], [4, 'WB']] },
  { text: 'add  t1, t0, t0', cells: [[1, 'IF'], [2, 'ID', 'held'], [3, 'ID'], [4, 'EX', 'fwd'], [5, 'MEM'], [6, 'WB']] },
  { text: 'addi t0, t0, -1', cells: [[3, 'IF'], [4, 'ID'], [5, 'EX'], [6, 'MEM'], [7, 'WB']] },
]

function MiniPipeline() {
  return (
    <div className="overflow-x-auto rounded-lg border border-line-subtle bg-surface p-3 scroll-thin">
      <div className="min-w-[400px]">
        <div className="grid grid-cols-[112px_repeat(8,minmax(0,1fr))] gap-y-1">
          <span />
          {Array.from({ length: 8 }, (_, i) => <span key={i} className="num text-center text-[10px] text-fg-3">{i + 1}</span>)}
          {PIPE_ROWS.map((r) => (
            <Row key={r.text} text={r.text} cells={r.cells} />
          ))}
        </div>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-2xs text-fg-3">
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-sm bg-tamber" />load-use stall in ID</span>
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-sm ring-1 ring-tpink" />t0 forwarded MEM/WB → EX</span>
        </div>
      </div>
    </div>
  )
}

function Row({ text, cells }: { text: string; cells: Cell[] }) {
  return (
    <>
      <code className="truncate pr-2 text-2xs leading-5 text-fg-2">{text}</code>
      {Array.from({ length: 8 }, (_, col) => {
        const c = cells.find((x) => x[0] === col)
        if (!c) return <span key={col} />
        const tone = c[2] === 'held' ? TONE.amber : TONE[STAGE_TONE[c[1]]]
        return (
          <span key={col} className={cn('num mx-px flex h-5 items-center justify-center rounded-[3px] text-[10px] font-semibold', tone.soft, tone.text,
            c[2] === 'fwd' && 'ring-1 ring-tpink ring-inset')}>
            {c[1]}
          </span>
        )
      })}
    </>
  )
}

function MiniPaging() {
  const frames = [
    { page: 'p0', region: 'code', tone: 'blue' as const },
    { page: 'p2', region: 'data', tone: 'amber' as const, dirty: true },
    { page: 'p3', region: 'data', tone: 'amber' as const },
    { page: 'p7', region: 'stack', tone: 'green' as const, victim: true },
  ]
  const tlb = [
    { page: 'p3', frame: 'f2', hit: true },
    { page: 'p5', frame: '–', hit: false },
    { page: 'p2', frame: 'f1', hit: true },
  ]
  return (
    <div className="grid gap-3 sm:grid-cols-[1.3fr_1fr]">
      <div className="rounded-lg border border-line-subtle bg-surface p-3">
        <div className="mb-2 flex items-center justify-between text-2xs text-fg-3"><span>Physical frames</span><span className="num">LRU</span></div>
        <div className="grid grid-cols-2 gap-1.5">
          {frames.map((f, i) => (
            <div key={i} className={cn('rounded-md border px-2 py-1.5', f.victim ? 'border-dashed border-tred/60' : 'border-line')}>
              <div className="num flex items-center justify-between text-[10px] text-fg-3">
                f{i}{f.dirty && <span className="text-tamber">dirty</span>}{f.victim && <span className="text-tred">next victim</span>}
              </div>
              <div className="num mt-0.5 text-xs text-fg">{f.page} <span className={TONE[f.tone].text}>{f.region}</span></div>
            </div>
          ))}
        </div>
      </div>
      <div className="rounded-lg border border-line-subtle bg-surface p-3">
        <div className="mb-2 text-2xs text-fg-3">TLB</div>
        <ul className="space-y-1">
          {tlb.map((t) => (
            <li key={t.page} className={cn('num flex items-center justify-between rounded px-2 py-1 text-xs', t.hit ? 'bg-tgreen-bg' : 'bg-tred-bg')}>
              <span className="text-fg">{t.page} → {t.frame}</span>
              <span className={t.hit ? 'text-tgreen' : 'text-tred'}>{t.hit ? 'hit' : 'miss'}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

// A 2-way cache: an address split into its fields, and the set it selects.
function MiniCache() {
  type Way = { tag: string; lru: boolean; hit?: boolean; dirty?: boolean } | null
  const sets: Way[][] = [
    [{ tag: '0x200000', lru: false }, { tag: '0x200006', lru: true }],
    [{ tag: '0x200004', lru: false, hit: true, dirty: true }, { tag: '0x200002', lru: true }],
    [{ tag: '0x200000', lru: false }, null],
    [null, null],
  ]
  return (
    <div className="rounded-lg border border-line-subtle bg-surface p-3">
      <div className="mb-2 flex items-center justify-between text-2xs text-fg-3"><span>lw 0x10000234</span><span className="num">256 B · 2-way · 32 B blocks</span></div>
      <div className="num flex overflow-hidden rounded border border-line text-[11px]">
        <span className="flex flex-1 flex-col border-r border-line px-2 py-1"><span className="text-[10px] text-fg-3">tag</span><span className="text-fg-2">0x200004</span></span>
        <span className="flex flex-col border-r border-line px-2 py-1"><span className="text-[10px] text-fg-3">set</span><span className="text-tblue">01</span></span>
        <span className="flex flex-col px-2 py-1"><span className="text-[10px] text-fg-3">offset</span><span className="text-tamber">10100</span></span>
      </div>
      <div className="mt-3 grid grid-cols-[auto_1fr_1fr] gap-1 text-2xs">
        {sets.map((ways, s) => (
          <div key={s} className="contents">
            <span className={cn('num pr-1 leading-6', s === 1 ? 'text-tblue' : 'text-fg-3')}>set {s}</span>
            {ways.map((w, i) => (
              <span key={i} className={cn('num flex h-6 items-center justify-between rounded border px-1.5',
                w?.hit ? 'border-tgreen bg-tgreen-bg text-fg' : w ? 'border-line-subtle text-fg-2' : 'border-dashed border-line-subtle text-fg-3')}>
                {w ? w.tag : 'empty'}
                <span className="flex gap-1.5">
                  {w?.dirty && <span className="text-tamber">dirty</span>}
                  {w?.hit && <span className="text-tgreen">hit</span>}
                  {w?.lru && !w.hit && <span className="text-fg-3">LRU</span>}
                </span>
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

// The interactive process's waiting time in the scheduling example, from real runs (time slice 100).
const WAITS: [string, number][] = [['CFS', 56], ['MLFQ', 106], ['EEVDF', 106], ['RR', 442], ['Priority', 442], ['FCFS', 6012]]

function MiniSchedule() {
  const cap = 500   // FCFS runs off the scale
  return (
    <div className="rounded-lg border border-line-subtle bg-surface p-3">
      <div className="mb-2 flex items-center justify-between text-2xs text-fg-3">
        <span>Interactive process: cycles spent waiting</span><span className="num">slice 100</span>
      </div>
      <ul className="space-y-1.5">
        {WAITS.map(([name, v]) => (
          <li key={name} className="grid grid-cols-[64px_1fr_48px] items-center gap-2 text-2xs">
            <span className="text-fg-2">{name}</span>
            <span className="relative h-2.5 overflow-hidden rounded-sm bg-elevated">
              <span className={cn('absolute inset-y-0 left-0 rounded-sm', v > cap ? 'bg-tred' : v < 200 ? 'bg-tgreen' : 'bg-tamber')}
                    style={{ width: `${Math.min(100, (100 * v) / cap)}%` }} />
              {v > cap && <span className="absolute inset-y-0 right-1 flex items-center text-[9px] font-semibold text-canvas">off scale</span>}
            </span>
            <span className="num text-right text-fg">{v.toLocaleString()}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

const CLI = [
  {
    name: 'rvasm',
    code: `$ rvasm examples/fibonacci.asm fib.mc
examples/fibonacci.asm: 17 instructions, 80 data bytes -> fib.mc
$ head -3 fib.mc
;; rvasm machine code for examples/fibonacci.asm
0x0 0x10000297 , auipc x5, 0x10000  # line 6: la   t0, fib
0x4 0x00028293 , addi x5, x5, 0  # line 6: la   t0, fib`,
  },
  {
    name: 'rvsim',
    code: `$ rvsim examples/hazards.asm
status: finished
pid 1 (hazards.asm): exit, exit code 0, 11 instructions
  x2   (sp)  = 0x7fffffdc (2147483612)
  x5   (t0)  = 0x00000005 (5)
  x6   (t1)  = 0x0000000a (10)
  x7   (t2)  = 0x0000000f (15)
  x8   (s0)  = 0x10000000 (268435456)
  x28  (t3)  = 0x0000002a (42)
  x29  (t4)  = 0x00000054 (84)
  x30  (t5)  = 0x0000002a (42)
  x31  (t6)  = 0x00000002 (2)
cycles 18, instructions 11, CPI 1.636
data stalls 1, mispredictions 1 (2 cycles lost)`,
  },
  {
    name: 'vmsim',
    code: `$ vmsim --workload locality --pages 64 --frames 4 --compare
workload=locality pages/proc=64 procs=1 page=256B tlb=4 refs=2000
policy   frames  faults  fault rate evictions  writebacks TLB hit rate cycles
FIFO     4       1525    76.25%     1521       597        23.7%        381950
LRU      4       1525    76.25%     1521       592        23.7%        381450
Clock    4       1524    76.20%     1520       594        23.8%        381440
Optimal  4       1074    53.70%     1070       503        46.3%        277840`,
  },
]

function CliTabs() {
  return <TerminalTabs tabs={CLI} />
}

function MemoryMap() {
  const regions = [
    { name: 'code', addr: '0x00000000', tone: 'blue' as const, flex: 'flex-[2]' },
    { name: 'data', addr: '0x10000000', tone: 'amber' as const, flex: 'flex-[2]' },
    { name: 'heap →', addr: 'sbrk', tone: 'purple' as const, flex: 'flex-[2]' },
    { name: '', addr: '', tone: 'slate' as const, flex: 'flex-[3]', gap: true },
    { name: '← stack', addr: '0x80000000', tone: 'green' as const, flex: 'flex-[2]' },
  ]
  return (
    <div className="rounded-lg border border-line-subtle bg-surface p-3">
      <div className="mb-2 flex items-center justify-between text-2xs text-fg-3"><span>Address space, every process</span><span className="num">4 GiB</span></div>
      <div className="flex h-10 gap-0.5">
        {regions.map((r, i) => (
          <div key={i} className={cn('flex min-w-0 items-center justify-center rounded-[3px] text-2xs font-medium', r.flex,
            r.gap ? 'border border-dashed border-line text-fg-3' : [TONE[r.tone].soft, TONE[r.tone].text])}>
            <span className="truncate px-1">{r.gap ? 'unmapped' : r.name}</span>
          </div>
        ))}
      </div>
      <div className="num mt-1.5 flex justify-between text-[10px] text-fg-3">
        <span>0x00000000</span><span className="hidden sm:inline">0x10000000</span><span>0x80000000</span>
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-1.5 text-2xs">
        {[['Store to code', 'killed'], ['Jump to data', 'killed'], ['Misaligned load', 'killed'], ['Page not present', 'loaded, restarted']].map(([what, result]) => (
          <li key={what} className="flex items-center justify-between rounded border border-line-subtle px-2 py-1">
            <span className="text-fg-2">{what}</span>
            <span className={result === 'killed' ? 'text-tred' : 'text-tgreen'}>{result}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
