// Architecture and verification.
import type { ReactNode } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { GITHUB, githubFile } from './links'
import { PageHeader } from './ui'

export default function About() {
  return (
    <main className="mx-auto max-w-6xl px-4 py-12 sm:px-6 md:py-16">
      <PageHeader eyebrow="About" title="One core, two front ends">
        The simulator is a C++17 library with no global state and no I/O. The command-line tools link it natively; the
        web app compiles it to WebAssembly and runs it in a worker. Both produce the same results, and a test checks that.
      </PageHeader>

      {/* ------------------------------------------------------------ stack diagram */}
      <section className="mt-12" aria-labelledby="stack">
        <h2 id="stack" className="sr-only">System stack</h2>
        <div className="rounded-xl border border-line-subtle bg-surface p-4 sm:p-6">
          <StackWide />
          <StackTall />
        </div>
      </section>

      {/* ------------------------------------------------------------ layers */}
      <Block id="layers" eyebrow="Architecture" title="Layers">
        <Table head={['Layer', 'Where', 'Responsibility']} rows={[
          ['ISA', 'src/isa.*', 'RV32IM decode, encode, execute and disassemble, from one instruction table.'],
          ['Assembler', 'src/assembler.*', 'Two passes, pseudo-instructions, expressions, file:line diagnostics.'],
          ['Program', 'src/program.*', 'The program image; .mc reader and writer.'],
          ['Machine', 'src/machine.*', 'The 5-stage pipeline and single-cycle CPU, branch target buffer, breakpoints, and the kernel: traps, system calls, sleep and six schedulers.'],
          ['Memory manager', 'src/vmm.*', 'Page tables, frames, TLB, replacement policies, system calls, processes.'],
          ['Caches', 'src/cache.*', 'Set-associative instruction and data caches on physical addresses (timing only).'],
          ['Report', 'src/report.*', 'Final state and per-cycle trace as JSON.'],
          ['Command line', 'src/cli, src/tools', 'rvasm, rvsim and vmsim.'],
          ['Bindings', 'src/wasm/bindings.cpp', 'An embind Simulator class; keeps the last 256 cycles of a run for the timing diagram.'],
          ['Web app', 'web/src', 'React and TypeScript. The simulator runs in a Web Worker, so long runs never block the page.'],
        ]} />
      </Block>

      {/* ------------------------------------------------------------ decisions */}
      <Block id="decisions" eyebrow="Design" title="Decisions and their trade-offs">
        <dl className="grid gap-px overflow-hidden rounded-xl border border-line-subtle bg-line-subtle md:grid-cols-2">
          {[
            ['One address space in every mode', 'Code, data, heap and stack have the same addresses and protection with or without virtual memory. A correct program behaves identically in every configuration; only timing and paging statistics change.'],
            ['Precise traps in MEM', 'Faults, misaligned accesses, illegal instructions and ecall are taken when the instruction reaches MEM. Everything older has written back and nothing younger has had an effect.'],
            ['Retire-time statistics', 'Instructions are counted in WB, so squashed wrong-path work never shows up in the instruction count, mix or CPI.'],
            ['Deterministic preemption', 'Time slices count retired instructions, not cycles, so the schedule does not depend on pipeline timing. That is what lets the Optimal policy record the future in a pre-run.'],
            ['Single-level page tables', 'Page tables live in C++ rather than in simulated memory, so a TLB miss is a fixed page-walk delay instead of real memory accesses.'],
            ['No backend', 'Everything runs in the browser. The site is static files on GitHub Pages, and programs never leave the machine.'],
          ].map(([t, d]) => (
            <div key={t} className="bg-canvas p-5">
              <dt className="font-medium text-fg">{t}</dt>
              <dd className="mt-1.5 text-sm leading-6 text-fg-2">{d}</dd>
            </div>
          ))}
        </dl>
      </Block>

      {/* ------------------------------------------------------------ verification */}
      <Block id="verification" eyebrow="Verification" title="How it is tested">
        <p className="max-w-2xl text-fg-2">
          Every test compares the simulator with something written independently. GitHub Actions runs all of them on
          every push, then builds this site and deploys it from main.
        </p>
        <div className="mt-6">
          <Table head={['Test', 'Checks', 'Against']} rows={[
            [<File path="tests/run_tests.py" />, '298 checks: the assembler word for word, bad input, CRLF files and re-assembly of its own disassembly; every # EXPECT program on every CPU and VM configuration; exact pipeline timing and datapath signals; kernel behaviour.',
              'An independent reference encoder and expected results'],
            [<File path="tests/fuzz.py" />, 'Random programs on every CPU and VM configuration, with 2 to 5 tiny frames; also several programs running as processes.',
              'A Python RV32IM model'],
            [<File path="tests/test_vmm.py" />, 'FIFO, LRU, Clock and Optimal replacement and the TLB.', 'Independent Python models'],
            [<File path="tests/test_cache.py" />, 'Every cache access of 360 runs (test programs, examples, random-access programs; 5 configurations; both CPU models): hit, set, way, eviction, write-back and cycles, and results identical to a run without caches.', 'A Python cache model'],
            [<File path="tests/test_wasm.mjs" />, '104 checks that the WebAssembly build gives exactly the same results as the native simulator, cycle by cycle.', 'Native rvsim'],
            [<File path="tests/test_share.mjs" />, 'Share links survive a round trip; damaged, oversized and hostile links are rejected or cleaned before they reach the simulator.', 'Expected payloads'],
            [<code>vmsim --selftest</code>, 'Built-in memory manager checks: faults, protection, pinning, eviction order.', 'Expected results'],
          ]} />
        </div>
        <p className="mt-4 max-w-2xl text-sm text-fg-3">
          The central property: virtual memory must be invisible to a correct program. Its registers and memory have
          to match the model exactly however few frames it gets.
        </p>
      </Block>

      {/* ------------------------------------------------------------ limits */}
      <Block id="limits" eyebrow="Scope" title="Limits">
        <ul className="grid gap-x-10 gap-y-2 text-sm leading-6 text-fg-2 md:grid-cols-2">
          {[
            'RV32IM only: no floating point, compressed instructions, CSRs or privilege modes.',
            'The kernel is C++ code, not RISC-V code running on the simulated CPU.',
            'No copy-on-write, shared memory or memory-mapped files; one hardware thread; no I/O to block on except sleep.',
            'A fault service blocks the CPU; disk I/O does not overlap with another process.',
            'Caches are a timing model with blocking misses and no write buffer; there is one level, no L2.',
          ].map((l) => <li key={l} className="flex gap-2"><span className="text-fg-3" aria-hidden>–</span>{l}</li>)}
        </ul>
      </Block>

      {/* ------------------------------------------------------------ source */}
      <section className="mt-16">
        <a href={GITHUB} className="group flex flex-col gap-4 rounded-xl border border-line-subtle p-6 transition-colors hover:border-line sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <p className="num text-sm text-fg-3">github.com/Arth9979</p>
            <p className="mt-1 text-lg font-medium text-fg">RISC-V-Simulator-and-Assembler</p>
            <p className="mt-1 text-sm text-fg-2">C++17 core, CLI tools, tests and this website.</p>
          </div>
          <span className="btn-secondary h-9 self-start px-3.5 text-sm sm:self-center">
            View source <ArrowUpRight className="size-4" aria-hidden />
          </span>
        </a>
      </section>
    </main>
  )
}

function Block({ id, eyebrow, title, children }: { id: string; eyebrow: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="mt-16 scroll-mt-20 md:mt-20" aria-labelledby={`${id}-title`}>
      <p className="eyebrow">{eyebrow}</p>
      <h2 id={`${id}-title`} className="mt-2 mb-6 text-2xl font-semibold tracking-tight text-fg">{title}</h2>
      {children}
    </section>
  )
}

function File({ path }: { path: string }) {
  return <a href={githubFile(path)} className="font-mono text-[13px] whitespace-nowrap text-fg underline decoration-line-strong underline-offset-2 hover:decoration-fg">{path}</a>
}

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="-mx-4 overflow-x-auto px-4 scroll-thin sm:mx-0 sm:px-0">
      <table className="doc-table min-w-[640px]">
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className={j === 0 ? 'w-[180px] font-mono text-[13px] whitespace-nowrap !text-fg' : j === 2 ? 'w-[220px]' : undefined}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ---------------------------------------------------------------- stack diagrams (wide and narrow screens)
function Box({ x, y, w, h = 64, title, sub, tone }: { x: number; y: number; w: number; h?: number; title: string; sub: string; tone?: string }) {
  return (
    <g>
      <rect x={x + 0.5} y={y + 0.5} width={w} height={h} rx={6} fill="var(--bg-canvas)" stroke={tone ?? 'var(--border-strong)'} />
      <text x={x + 14} y={y + 27} fill="var(--text-primary)" fontSize={14} fontWeight={500} fontFamily="Inter Variable, Inter, system-ui, sans-serif">{title}</text>
      <text x={x + 14} y={y + 47} fill="var(--text-secondary)" fontSize={11.5} fontFamily="JetBrains Mono Variable, ui-monospace, monospace">{sub}</text>
    </g>
  )
}

function Arrow({ d, label, lx, ly, dashed }: { d: string; label?: string; lx?: number; ly?: number; dashed?: boolean }) {
  return (
    <g>
      <path d={d} fill="none" stroke="var(--text-muted)" strokeDasharray={dashed ? '4 4' : undefined} markerEnd={dashed ? undefined : 'url(#arrow)'} />
      {label && <text x={lx} y={ly} fill="var(--text-muted)" fontSize={11} fontFamily="JetBrains Mono Variable, ui-monospace, monospace">{label}</text>}
    </g>
  )
}

const ArrowHead = () => (
  <defs>
    <marker id="arrow" viewBox="0 0 8 8" refX={7} refY={4} markerWidth={8} markerHeight={8} orient="auto-start-reverse">
      <path d="M0,0 L8,4 L0,8" fill="none" stroke="var(--text-muted)" />
    </marker>
  </defs>
)

function StackWide() {
  return (
    <svg viewBox="0 0 900 270" className="hidden w-full md:block" role="img"
         aria-label="The C++17 core in src/ is built two ways: natively into rvasm, rvsim and vmsim, and with Emscripten into WebAssembly, which runs in a Web Worker driven by the React UI in web/.">
      <ArrowHead />
      <Box x={10} y={103} w={200} title="C++17 core" sub="src/  isa · machine · vmm" tone="var(--tone-blue)" />
      <Box x={300} y={20} w={250} title="Native CLI" sub="rvasm · rvsim · vmsim" />
      <Box x={300} y={186} w={180} title="Emscripten" sub="WebAssembly + embind" />
      <Box x={530} y={186} w={160} title="Web Worker" sub="sim/worker.ts" />
      <Box x={740} y={186} w={150} title="React UI" sub="web/src" />
      <Arrow d="M211,135 H250 V52 H296" label="g++ / clang" lx={222} ly={44} />
      <Arrow d="M250,135 V218 H296" label="emcc" lx={258} ly={210} />
      <Arrow d="M481,218 H526" />
      <Arrow d="M691,218 H736" label="postMessage" lx={694} ly={208} />
      <Arrow d="M425,85 V185" dashed />
      <text x={434} y={130} fill="var(--tone-green)" fontSize={11} fontFamily="JetBrains Mono Variable, ui-monospace, monospace">test_wasm.mjs</text>
      <text x={434} y={146} fill="var(--text-muted)" fontSize={11} fontFamily="JetBrains Mono Variable, ui-monospace, monospace">identical results</text>
    </svg>
  )
}

function StackTall() {
  return (
    <svg viewBox="0 0 340 470" className="mx-auto block w-full max-w-sm md:hidden" role="img"
         aria-label="The C++17 core is built natively into the CLI tools and with Emscripten into WebAssembly, which runs in a Web Worker driven by the React UI.">
      <ArrowHead />
      <Box x={70} y={4} w={200} title="C++17 core" sub="src/" tone="var(--tone-blue)" />
      <Box x={4} y={120} w={150} title="Native CLI" sub="rvasm rvsim vmsim" />
      <Box x={186} y={120} w={150} title="Emscripten" sub="WASM + embind" />
      <Box x={186} y={250} w={150} title="Web Worker" sub="sim/worker.ts" />
      <Box x={186} y={380} w={150} title="React UI" sub="web/src" />
      <Arrow d="M170,69 V92 H79 V116" />
      <Arrow d="M170,92 H261 V116" />
      <Arrow d="M261,185 V246" />
      <Arrow d="M261,315 V376" label="postMessage" lx={268} ly={350} />
      <Arrow d="M155,152 H185" dashed />
      <text x={4} y={210} fill="var(--tone-green)" fontSize={11} fontFamily="JetBrains Mono Variable, ui-monospace, monospace">test_wasm.mjs:</text>
      <text x={4} y={226} fill="var(--text-muted)" fontSize={11} fontFamily="JetBrains Mono Variable, ui-monospace, monospace">identical results</text>
    </svg>
  )
}
