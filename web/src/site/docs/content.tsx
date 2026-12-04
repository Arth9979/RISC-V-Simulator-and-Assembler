// The documentation pages. Facts here follow README.md and VIRTUAL_MEMORY.md in the repository.
import type { ComponentType } from 'react'
import { CodeBlock } from '../ui'
import { href } from '../links'
import { CacheDemo } from '../demos/CacheDemo'
import { DatapathDemo, PipelineDemo } from '../demos/PipelineDemo'
import { PredictorDemo } from '../demos/PredictorDemo'
import { SchedulerDemo } from '../demos/SchedulerDemo'
import { C, Callout, H2, H3, Table, Try } from './parts'

export interface DocPage {
  slug: string          // path under docs/, '' for the overview
  title: string
  summary: string
  Body: ComponentType
}

// ---------------------------------------------------------------- overview
function Overview() {
  return (
    <>
      <p>
        The project is an RV32IM toolchain for learning computer architecture: an assembler, a simulator with two CPU
        models and optional virtual memory, and a web app that runs the same simulator in the browser.
      </p>
      <H2 id="pieces">The pieces</H2>
      <Table head={['Tool', 'What it does']} rows={[
        [<C>rvasm</C>, 'Assembles RISC-V assembly into a .mc machine-code listing.'],
        [<C>rvsim</C>, 'Runs .asm or .mc programs on the 5-stage pipeline or the single-cycle CPU, with optional demand paging and several processes.'],
        [<C>vmsim</C>, 'Drives the virtual memory manager without a CPU, for page-replacement experiments.'],
        ['Web app', 'The simulator compiled to WebAssembly, with views of the pipeline, datapath, memory, paging, caches, processes, statistics and kernel events.'],
      ]} />
      <p>
        All of them sit on one C++17 library in <C>src/</C> that has no global state and does no file or console I/O.
        The command-line tools add argument parsing and output; the web app adds JavaScript bindings and a user interface.
      </p>

      <H2 id="first-program">Your first program</H2>
      <p>In the web app, type a program in the editor and press Step (F10) to advance one clock cycle, or Run (F5).</p>
      <CodeBlock lang="asm" code={`.data
msg:    .string "sum = "
.text
        li   t0, 0              # sum
        li   t1, 1              # i
        li   t2, 10
loop:   add  t0, t0, t1
        addi t1, t1, 1
        ble  t1, t2, loop
        la   a0, msg
        li   a7, 4              # print_string
        ecall
        mv   a0, t0             # 55
        li   a7, 1              # print_int
        ecall`} />
      <p>The same program on the command line:</p>
      <CodeBlock lang="shell" code={`$ rvsim sum.asm
$ rvsim sum.asm --single-cycle
$ rvsim sum.asm --vm --frames 4 --policy clock`} />

      <H2 id="sharing">Sharing a program</H2>
      <p>
        The share button next to Open and Save in the web app makes a link that opens your programs with your settings,
        breakpoints and the page you are on. Everything is packed, compressed, into the part of the link after
        the <C>#</C>, which browsers never send to a server: nothing is uploaded or stored, and the link keeps working as
        long as the site exists. Anyone with the link can read the code. Opening a link asks first if it would replace
        unsaved edits.
      </p>

      <H2 id="where-next">Where to go next</H2>
      <ul>
        <li><a href={href('docs/assembly/')}>Assembly language</a>: instructions, pseudo-instructions, directives and system calls.</li>
        <li><a href={href('docs/pipeline/')}>CPU and pipeline</a>: forwarding, stalls, branch prediction and traps.</li>
        <li><a href={href('docs/caches/')}>Caches</a>: sets, ways, replacement and write policies, and miss costs.</li>
        <li><a href={href('docs/virtual-memory/')}>Virtual memory</a>: paging, the TLB, replacement policies and the address space.</li>
        <li><a href={href('docs/processes/')}>Processes and scheduling</a>: sleeping, nice values and six schedulers.</li>
        <li><a href={href('docs/mc-format/')}>.mc machine format</a> and the <a href={href('docs/cli/')}>CLI reference</a>.</li>
      </ul>

      <H2 id="building">Building from source</H2>
      <p>The tools need a C++17 compiler and CMake 3.16 or later:</p>
      <CodeBlock lang="shell" code={`$ cmake -S . -B build -G Ninja
$ cmake --build build`} />
      <p>The web app also needs the Emscripten SDK and Node.js 20.19 or later:</p>
      <CodeBlock lang="shell" code={`$ cd web
$ npm install
$ npm run wasm     # compile the C++ core to WebAssembly
$ npm run dev      # development server on http://localhost:5173`} />
      <Callout title="Windows">
        The MSYS2 UCRT64 toolchain works. If you build from Git Bash, put <C>/c/msys64/ucrt64/bin</C> first on{' '}
        <C>PATH</C>: Git Bash's own <C>mingw64/bin</C> DLLs make GCC fail without an error message.
      </Callout>
    </>
  )
}

// ---------------------------------------------------------------- assembly language
function Assembly() {
  return (
    <>
      <p><C>rvasm</C> accepts GNU-style RISC-V assembly. The simulator assembles <C>.asm</C> files the same way, on the fly.</p>
      <Try example="hazards">Try in Simulator</Try>

      <H2 id="instructions">Instructions</H2>
      <p>All of RV32I and RV32M, plus <C>fence</C> (a no-op), <C>ecall</C>, <C>ebreak</C>, the Zicsr instructions, <C>mret</C> and <C>wfi</C>.</p>
      <Table head={['Group', 'Instructions']} rows={[
        ['Arithmetic', <><C>add</C> <C>sub</C> <C>addi</C> <C>lui</C> <C>auipc</C></>],
        ['Logic and shifts', <><C>and</C> <C>or</C> <C>xor</C> <C>andi</C> <C>ori</C> <C>xori</C> <C>sll</C> <C>srl</C> <C>sra</C> <C>slli</C> <C>srli</C> <C>srai</C></>],
        ['Compare', <><C>slt</C> <C>sltu</C> <C>slti</C> <C>sltiu</C></>],
        ['Loads and stores', <><C>lb</C> <C>lh</C> <C>lw</C> <C>lbu</C> <C>lhu</C> <C>sb</C> <C>sh</C> <C>sw</C></>],
        ['Branches and jumps', <><C>beq</C> <C>bne</C> <C>blt</C> <C>bge</C> <C>bltu</C> <C>bgeu</C> <C>jal</C> <C>jalr</C></>],
        ['Multiply and divide', <><C>mul</C> <C>mulh</C> <C>mulhsu</C> <C>mulhu</C> <C>div</C> <C>divu</C> <C>rem</C> <C>remu</C></>],
        ['System', <><C>ecall</C> <C>ebreak</C> <C>fence</C></>],
        ['CSRs and machine mode', <><C>csrrw</C> <C>csrrs</C> <C>csrrc</C> <C>csrrwi</C> <C>csrrsi</C> <C>csrrci</C> <C>mret</C> <C>wfi</C></>],
      ]} />
      <p>
        A CSR operand is a name (<C>mstatus</C>, <C>mepc</C>, <C>cycle</C>, ...) or a number. User programs can read
        the counters <C>cycle</C>, <C>time</C> and <C>instret</C>; the other CSRs, <C>mret</C> and <C>wfi</C> need
        machine mode (<C>rvsim --bare</C>).
      </p>

      <H2 id="pseudo-instructions">Pseudo-instructions</H2>
      <Table head={['Pseudo-instruction', 'Expands to']} rows={[
        [<C>nop</C>, <C>addi x0, x0, 0</C>],
        [<C>li rd, imm</C>, <><C>addi</C>, or <C>lui</C> + <C>addi</C> for large values</>],
        [<C>la rd, symbol</C>, <><C>auipc</C> + <C>addi</C></>],
        [<><C>mv</C> <C>not</C> <C>neg</C></>, <><C>addi</C>, <C>xori</C>, <C>sub</C></>],
        [<><C>seqz</C> <C>snez</C> <C>sltz</C> <C>sgtz</C></>, <><C>sltiu</C>, <C>sltu</C>, <C>slt</C></>],
        [<><C>beqz</C> <C>bnez</C> <C>blez</C> <C>bgez</C> <C>bltz</C> <C>bgtz</C></>, 'a branch against x0'],
        [<><C>bgt</C> <C>ble</C> <C>bgtu</C> <C>bleu</C></>, 'a branch with the operands swapped'],
        [<><C>j</C> <C>jr</C> <C>ret</C></>, <><C>jal x0</C>, <C>jalr x0</C></>],
        [<><C>call label</C> <C>tail label</C></>, <><C>jal ra, label</C>, <C>jal x0, label</C></>],
        [<><C>csrr rd, csr</C> <C>csrw csr, rs</C></>, <><C>csrrs rd, csr, x0</C>, <C>csrrw x0, csr, rs</C></>],
        [<><C>csrs</C> <C>csrc</C> <C>csrwi</C> <C>csrsi</C> <C>csrci</C></>, <><C>csrrs</C>, <C>csrrc</C> and the immediate forms, with <C>rd = x0</C></>],
        [<><C>rdcycle</C> <C>rdtime</C> <C>rdinstret</C></>, <><C>csrrs rd, cycle/time/instret, x0</C> (and the <C>h</C> forms)</>],
      ]} />
      <p><C>jal label</C> and <C>jalr rs</C> default <C>rd</C> to <C>ra</C>.</p>

      <H2 id="operands">Registers and operands</H2>
      <ul>
        <li>Registers: <C>x0</C> to <C>x31</C>, the ABI names (<C>zero</C>, <C>ra</C>, <C>sp</C>, <C>a0</C>, <C>t0</C>, <C>s0</C>, ...) and <C>fp</C>.</li>
        <li>Immediates: decimal, <C>0x</C> hex, <C>0b</C> binary, or a character such as <C>'c'</C>.</li>
        <li>Symbols, and sums or differences such as <C>table+8</C>.</li>
        <li><C>%hi(sym)</C> and <C>%lo(sym)</C>.</li>
        <li>Memory operands as <C>offset(reg)</C> or <C>(reg)</C>, or the offset and base register as separate operands: <C>lw x5 8 x2</C>.</li>
        <li>Operands separated by commas or, in a statement without any comma, by spaces: <C>add x1 x2 x3</C>.</li>
      </ul>

      <H2 id="directives">Directives</H2>
      <Table head={['Directive', 'Meaning']} rows={[
        [<><C>.text</C> <C>.data</C></>, 'Switch section.'],
        [<><C>.byte</C> <C>.half</C> <C>.word</C> <C>.dword</C></>, 'Integers of 1, 2, 4 and 8 bytes.'],
        [<><C>.ascii</C> <C>.asciz</C> <C>.string</C></>, 'Strings; .asciz and .string add a NUL.'],
        [<><C>.space</C> <C>.zero</C></>, 'Reserve zeroed bytes.'],
        [<><C>.align</C> <C>.p2align</C> <C>.balign</C></>, 'Alignment: a power of two, or bytes for .balign.'],
        [<><C>.equ</C> <C>.set</C></>, 'Define a constant.'],
        [<><C>.globl</C> and similar</>, 'Accepted and ignored.'],
      ]} />
      <p>Labels may appear in <C>.text</C> and <C>.data</C>, several on one line, and before a statement.</p>

      <H2 id="system-calls">System calls</H2>
      <p><C>ecall</C> takes the call number in <C>a7</C>:</p>
      <Table head={['a7', 'Call']} rows={[
        [<C>1</C>, <><C>print_int(a0)</C></>],
        [<C>4</C>, <><C>print_string(a0)</C>, NUL-terminated</>],
        [<C>9</C>, <><C>sbrk(a0)</C>: grow or shrink the heap; returns the old break in <C>a0</C>, or -1</>],
        [<C>10</C>, <><C>exit</C> with code 0</>],
        [<C>11</C>, <><C>print_char(a0)</C></>],
        [<><C>17</C>, <C>93</C></>, <><C>exit(a0)</C></>],
        [<C>32</C>, <><C>sleep(a0)</C>: give up the CPU for <C>a0</C> cycles; <C>a0</C> = 0 yields to the next ready process</>],
      ]} />
      <p>A program also ends when it runs past its last instruction. <C>ebreak</C> stops the run; the next step resumes after it.</p>
      <Try example="syscalls">Try system calls and sbrk</Try>

      <H2 id="errors">Errors</H2>
      <p>
        Every error is reported as <C>file:line: error: message</C> and <C>rvasm</C> exits with status 1: unknown
        instructions, bad registers, out-of-range immediates, undefined or duplicate labels, and RV64-only instructions.
        In the web app the same messages appear on the editor lines as you type.
      </p>
    </>
  )
}

// ---------------------------------------------------------------- pipeline
function Pipeline() {
  return (
    <>
      <p>
        The simulator has two CPU models that share the decoder, the ALU and the memory system: a 5-stage pipeline
        (the default) and a single-cycle CPU (<C>--single-cycle</C>).
      </p>
      <Try example="hazards">Step through every hazard</Try>
      <PipelineDemo />

      <H2 id="stages">The five stages</H2>
      <Table head={['Stage', 'Work']} rows={[
        [<C>IF</C>, 'Fetch at the predicted PC.'],
        [<C>ID</C>, 'Decode and read registers. Hazard detection stalls here.'],
        [<C>EX</C>, 'ALU, multiply and divide. Branches and jumps resolve here.'],
        [<C>MEM</C>, 'Loads and stores. Traps are taken here.'],
        [<C>WB</C>, 'Write the register file. The instruction retires.'],
      ]} />
      <p>
        The register file is written in the first half of a cycle and read in the second, so an instruction in ID reads
        a value written back in the same cycle.
      </p>

      <H2 id="forwarding">Forwarding</H2>
      <p>
        With forwarding on (the default), results go from EX/MEM and MEM/WB to EX, and from MEM/WB to MEM for the data of
        a store. A dependent ALU instruction never waits.
      </p>
      <CodeBlock lang="asm" code={`addi t0, zero, 5
add  t1, t0, t0     # t0 from EX/MEM -> EX
add  t2, t1, t0     # t1 from EX/MEM, t0 from MEM/WB`} />

      <H2 id="stalls">Stalls</H2>
      <p>
        A load followed by an instruction that uses its result stalls one cycle, even with forwarding: the value exists
        only at the end of MEM. A store of the loaded value does not stall, because the data is forwarded from MEM/WB to MEM.
      </p>
      <CodeBlock lang="asm" code={`lw   t3, 0(s0)
add  t4, t3, t3     # one stall, then t3 from MEM/WB -> EX
lw   t5, 0(s0)
sw   t5, 0(s0)      # no stall: MEM/WB -> MEM`} />
      <p>
        Without forwarding (<C>--no-forwarding</C>), a dependent instruction waits in ID until its producer has written back.
      </p>
      <Try example="loop">Watch a load-use stall</Try>

      <H2 id="branch-prediction">Branch prediction</H2>
      <p>
        Fetch looks up a direct-mapped branch target buffer (<C>--btb</C>, 16 entries by default) with a 2-bit
        saturating counter per entry. A branch resolves in EX; when the prediction was wrong, IF and ID are squashed and
        fetch restarts at the right address, so a misprediction costs 2 cycles.
      </p>
      <Table head={['--predictor', 'Behaviour']} rows={[
        [<C>2bit</C>, 'Default. Two wrong predictions in a row are needed to change direction.'],
        [<C>1bit</C>, 'Predicts what the branch did last time; a loop exit costs two mispredictions.'],
        [<C>gshare</C>, 'Directions come from a table of 2-bit counters indexed by the PC XOR the global history; the BTB only supplies targets.'],
        [<C>static</C>, 'Always not taken.'],
      ]} />
      <p>
        A counter per branch can only learn which way that branch usually goes. Gshare keeps a global history
        register: the outcomes of the last few conditional branches, one bit each (<C>--history</C>, 8 by default).
        It XORs the history with the PC to pick one of <C>2^history</C> two-bit counters, so the same branch uses a
        different counter depending on what came before it and can learn patterns: a branch that alternates, a loop
        that always runs four times, a branch that agrees with an earlier one. The price is warm-up. Every history
        pattern trains its own counter, so on short programs with data-dependent branches gshare can do worse than
        a 2-bit counter.
      </p>
      <p>
        Returns are the other weak spot. A <C>ret</C> goes back to whichever call came last, but the BTB only
        remembers where it went the previous time. The return-address stack (<C>--ras N</C>, off by default) follows
        the RISC-V hints: a <C>jal</C> or <C>jalr</C> that writes <C>ra</C> or <C>t0</C> pushes the return
        address, and a <C>jalr</C> that reads one of them without writing it pops and predicts that address. A full
        stack overwrites its oldest entry, so recursion deeper than the stack mispredicts the outermost returns.
      </p>
      <p>
        Fetch updates the history and the stack speculatively, with the predicted outcome. Each fetched instruction
        keeps a copy of the history and the stack pointer from before it. When a branch turns out mispredicted, both
        go back to that branch's copy and are updated again with what it really did. As in hardware, the stack restores
        its pointer and its top entry. That is exact for the two wrong-path instructions a misprediction squashes.
        The counters and the BTB learn in EX, once the branch has resolved.
      </p>
      <PredictorDemo />
      <Try example="predictors">Gshare and the return-address stack</Try>
      <Try example="branches">Compare the predictors on nested loops</Try>

      <H2 id="retirement">Retirement and statistics</H2>
      <p>
        Instructions are counted when they retire in WB, so squashed wrong-path work never appears in the instruction
        count, the mix or the CPI.
      </p>

      <H2 id="traps">Precise traps</H2>
      <p>
        Every trap is taken when the instruction reaches MEM: page faults on fetch, load or store, misaligned accesses,
        illegal instructions and <C>ecall</C>. Everything older has written back by then and nothing younger has had an
        effect, so the younger stages are squashed and the state is exactly that before the instruction.
      </p>

      <H2 id="breakpoints">Breakpoints</H2>
      <p>
        <C>--break ADDR</C> (or a click left of a line number in the web app) pauses the run when the instruction at
        that address is fetched in the pipeline, or just before it executes in the single-cycle CPU. Every process's
        code starts at address 0, so with several processes <C>--break 2:0x10</C> names the process; a plain address
        stops in any of them. In the web app a breakpoint belongs to the process of its editor tab.
      </p>

      <H2 id="datapath-view">The datapath view</H2>
      <p>
        The simulator's <strong>Datapath</strong> page draws this pipeline with its four pipeline registers, the forwarding
        and hazard units, and every multiplexer, and shows what each wire carries in the current cycle. Hover a wire or
        block for its value, or click it to pin it in the inspector; unconnected parts dim. <C>--trace</C> reports the
        same signals for every cycle on the command line. Below, the hazards example runs live.
      </p>
      <DatapathDemo />

      <H2 id="single-cycle">Single-cycle CPU</H2>
      <p>
        One instruction per cycle, CPI 1 apart from virtual-memory delays. It is useful as a reference: a program must
        produce the same registers and memory on both models.
      </p>
    </>
  )
}

// ---------------------------------------------------------------- caches
function Caches() {
  return (
    <>
      <p>
        An instruction cache and a data cache can sit between the CPU and memory. Both are off by default: then every
        memory access takes one cycle. Turned on, a hit still takes one cycle, and a miss freezes the pipeline while the
        block comes from memory.
      </p>
      <CacheDemo />

      <H2 id="organisation">Organisation</H2>
      <p>
        A cache of <em>size</em> bytes holds blocks of <em>block</em> bytes in <em>sets</em> of <em>ways</em> lines each,
        so sets = size / (block × ways). An address splits into three fields:
      </p>
      <Table head={['Field', 'Bits', 'Use']} rows={[
        ['offset', <>log₂(block)</>, 'Byte within the block.'],
        ['set index', <>log₂(sets)</>, 'Which set the block must go in.'],
        ['tag', 'the rest', 'Identifies the block among those that share the set.'],
      ]} />
      <p>
        One way is a <strong>direct-mapped</strong> cache; one set holding every line is <strong>fully associative</strong>.
        The Cache page shows each access split into these fields, which set and way it used, and every line's tag,
        valid and dirty bits.
      </p>

      <H2 id="replacement">Replacement</H2>
      <p>
        When a set is full, <C>lru</C> (default) evicts the line used longest ago and <C>fifo</C> the line loaded
        longest ago. The Cache page numbers the lines of each set in that order and marks the next victim.
      </p>

      <H2 id="write-policies">Write policies</H2>
      <Table head={['Policy', 'Store hit', 'Store miss', 'Memory traffic']} rows={[
        ['Write-back (default)', 'Marks the line dirty.', 'Loads the block (write-allocate), then marks it dirty.', 'A dirty block is written when evicted.'],
        [<C>--write-through</C>, 'Updates the line.', 'Does not load the block (no-write-allocate).', 'Every store goes to memory; there is no write buffer.'],
      ]} />

      <H2 id="timing">Timing</H2>
      <p>
        <C>--mem-cycles</C> (20 by default) is the memory latency. A miss costs one memory access, a dirty eviction one more,
        and a write-through store one. These cycles freeze the whole pipeline, like page-fault service, and are counted as
        cache stall cycles, so they show up in the CPI. An instruction-cache miss and a data-cache miss in the same cycle are
        serviced one after the other.
      </p>
      <Callout title="Timing only">
        The caches track which blocks are present but the data always comes from memory. A cache can change how many
        cycles a program takes, never what it computes; the tests check that every program gives identical results with
        and without caches.
      </Callout>

      <H2 id="physical-addresses">Physical addresses</H2>
      <p>
        Both caches are indexed and tagged with physical addresses: frame × page size + offset. That works with virtual
        memory and with several processes sharing the cache. When a frame receives a different page, its blocks are
        invalidated (dirty ones written back first). Without <C>--vm</C>, pages are given frames in the order they are first
        touched, so the code page is usually frame 0 and the data page frame 1.
      </p>

      <H2 id="command-line">On the command line</H2>
      <CodeBlock lang="shell" code={`$ rvsim examples/cache.asm --dcache 256:16:1 --icache 256:16:2
I-cache: 6355 accesses, 6344 hits (99.8%), 11 misses, 0 write-backs, 220 stall cycles
D-cache: 768 accesses, 384 hits (50.0%), 384 misses, 64 write-backs, 8960 stall cycles
$ rvsim examples/cache.asm --dcache 1024:16:1
D-cache: 768 accesses, 704 hits (91.7%), 64 misses, 0 write-backs, 1280 stall cycles`} />
      <p>
        <C>--trace</C> records each cycle's accesses (address, hit, set, way, tag, eviction, write-back, cycles); the
        final JSON state has each cache's statistics.
      </p>
    </>
  )
}

// ---------------------------------------------------------------- virtual memory
function VirtualMemory() {
  return (
    <>
      <p>
        Virtual memory is off by default. Without it every process still has the same address space and protection,
        but memory is ideal: pages are always present and translation is free. With <C>--vm</C> pages load on demand
        into a limited number of frames.
      </p>
      <Try example="paging">Try page thrashing</Try>

      <H2 id="address-space">Address space</H2>
      <Table head={['Region', 'Addresses', 'Access']} rows={[
        ['code', <><C>0x00000000</C> to the end of the program</>, 'read, execute'],
        ['data', <><C>0x10000000</C> to the end of <C>.data</C>, rounded up to a page</>, 'read, write'],
        ['heap', 'right after the data, grown with sbrk', 'read, write'],
        ['stack', <>the 8 KiB below <C>0x80000000</C>; <C>sp</C> starts at <C>0x7FFFFFDC</C></>, 'read, write'],
      ]} />
      <p>
        A load or store outside these regions, a store to code, a jump to data, a misaligned access or an illegal
        instruction kills the process, in every mode. A correct program therefore behaves identically whatever the
        configuration; only timing and paging statistics change.
      </p>

      <H2 id="paging">Demand paging</H2>
      <ul>
        <li>Each process has a flat page table with valid, present, frame, read/write/execute, dirty and referenced bits.</li>
        <li>All processes share one pool of frames. Pages load on first touch: code and initial data from a backing store, heap and stack pages zero-filled.</li>
        <li>Dirty pages are written back when evicted and read back when needed again.</li>
        <li>Faults are <strong>non-resident</strong> (the page is loaded and the instruction restarts), <strong>invalid address</strong> or <strong>protection violation</strong> (the process is killed).</li>
      </ul>
      <Callout title="How a fault travels down the pipeline">
        Fetch checks the page tables without side effects. A missing page turns the fetched instruction into a
        poisoned one; if a branch flushes it first, nothing happens. On the correct path it reaches MEM, the trap is
        taken, the kernel services the fault, and fetch resumes at the faulting instruction.
      </Callout>

      <H2 id="replacement">Replacement policies</H2>
      <Table head={['--policy', 'Victim']} rows={[
        [<C>fifo</C>, 'The page loaded longest ago.'],
        [<C>lru</C>, 'The page used longest ago. Default.'],
        [<C>clock</C>, 'Second chance: the hand skips and clears referenced pages.'],
        [<C>opt</C>, 'The page used furthest in the future. The simulator first runs the workload once to record its references.'],
      ]} />
      <p>
        Replacement is global across processes. A data fault never evicts the code page of the instruction being
        restarted, so virtual memory needs at least 2 frames.
      </p>

      <H2 id="tlb">TLB</H2>
      <p>
        The TLB is fully associative (<C>--tlb</C>, 4 entries by default; 0 turns it off), tagged with the process id, and
        evicts FIFO or LRU (<C>--tlb-policy</C>). Entries are invalidated when their page is evicted. A miss costs a page walk
        of <C>--walk-cycles</C>. <C>--tlb-flush</C> flushes it on every context switch instead of relying on the tags.
      </p>

      <H2 id="timing">Timing</H2>
      <Table head={['Event', 'Option', 'Default cycles']} rows={[
        ['Page walk on a TLB miss', <C>--walk-cycles</C>, '10'],
        ['Page fault service', <C>--fault-cycles</C>, '200'],
        ['Extra for a dirty victim', <C>--wb-cycles</C>, '100'],
        ['Context switch', <C>--switch-cycles</C>, '50'],
      ]} />
      <p>These freeze the whole pipeline, so they show up in the CPI.</p>

      <H2 id="processes">Processes</H2>
      <p>
        Several programs can run at once as processes, each in its own address space. How they share the CPU, and the
        schedulers to choose from, are on <a href={href('docs/processes/')}>Processes and scheduling</a>.
      </p>

      <H2 id="limits">Limits</H2>
      <ul>
        <li>Single-level page tables; no copy-on-write, shared memory or memory-mapped files; one hardware thread.</li>
        <li>Page tables live in the simulator, so a TLB miss is a fixed delay rather than real memory accesses.</li>
        <li>A fault service blocks the CPU; disk I/O does not overlap with another process.</li>
        <li>The heap starts at the first page boundary after the data, so where <C>sbrk</C> places it depends on the page size.</li>
      </ul>
    </>
  )
}

// ---------------------------------------------------------------- processes and scheduling
function Processes() {
  return (
    <>
      <p>
        Each program runs as a process with its own address space. Processes can sleep, and a scheduler decides which
        one has the CPU. Six policies are built in, from round-robin to the EEVDF scheduler Linux has used since 6.6.
      </p>

      <H2 id="processes">Several programs at once</H2>
      <p>
        Several programs on the command line run as processes, each with its own address space, sharing the CPU under a
        scheduler (<C>--sched</C>, round-robin by default). The time slice (<C>--quantum</C>, 100 by default) counts retired
        instructions, which keeps the schedule independent of pipeline timing; that is what makes the Optimal policy's
        pre-run valid. A process that faults fatally is killed and the others carry on.
      </p>
      <CodeBlock lang="shell" code={`$ rvsim examples/processes/counter.asm examples/processes/summer.asm --vm --frames 4 --quantum 50
status: finished
pid 1 (counter.asm): exit, exit code 1300, 1506 instructions
pid 2 (summer.asm): exit, exit code 0, 1007 instructions
  output: 20100`} />
      <p>
        In the web app every editor tab is a process: <strong>+</strong> next to the tabs adds an empty program, an
        example or a file (up to 8), and <em>Open example → Two processes</em> loads the pair above. The
        <strong> Processes</strong> page lists each process with its state, exit code, instructions and share of the CPU, and
        draws the schedule as a timeline of turns. The register and memory panels have a process picker that follows
        the running process by default, the Output tab shows each process's console, and the timing diagram tags every
        instruction with its process. The time slice and switch cost are under Settings, Processes.
      </p>
      <p>
        A context switch saves the registers and PC, flushes the pipeline and resets the branch predictor, since every
        process's code starts at 0 and the predictor is indexed by PC alone (the history and the return-address stack are cleared too). With virtual memory it also costs
        <C> --switch-cycles</C>; on ideal memory only the pipeline refill.
      </p>

      <H2 id="scheduling">Scheduling</H2>
      <Table head={['--sched', 'Policy', 'Picks', 'Preempts']} rows={[
        [<C>rr</C>, 'Round-robin', 'the front of the ready queue', <>after <C>--quantum</C> instructions; the process goes to the back</>],
        [<C>fcfs</C>, 'First-come, first-served', 'the front of the ready queue', 'never: a process runs until it exits or sleeps'],
        [<C>priority</C>, 'Priority', 'the lowest nice value', <>at once when a better process is ready; equal ones share round-robin; worse ones can starve</>],
        [<C>cfs</C>, 'Completely Fair Scheduler', 'the smallest virtual runtime', <>when the running process has used its share of the target latency, or a waking process is well behind</>],
        [<C>mlfq</C>, 'Multi-level feedback queue', 'the front of the highest non-empty queue', <>when a process in a higher queue is ready; within a queue after its slice</>],
        [<C>eevdf</C>, 'Earliest Eligible Virtual Deadline First', 'the earliest virtual deadline among processes owed CPU time', <>when the running process reaches its deadline, or a waking one would be picked</>],
      ]} />
      <SchedulerDemo />
      <p>
        <C>--nice PID:N</C> sets a process's nice value, from -20 (favoured) to 19, for the priority, CFS and EEVDF policies. CFS is
        the scheduler Linux used from 2.6.23 to 6.5: a process's virtual runtime grows by 1024 / weight per instruction,
        where the weight comes from Linux's table (nice 0 is 1024, each step about 1.25×), so CPU time is shared in
        proportion to weight. <C>--quantum</C> becomes the target latency: every runnable process should run once per
        latency, for a slice in proportion to its weight but at least an eighth of the latency. A process that wakes from
        a sleep is placed at most half a latency behind the others, so it gets the CPU soon without taking it over.
      </p>
      <p>
        The multi-level feedback queue follows the rules in <em>Operating Systems: Three Easy Pieces</em>: three round-robin
        queues, with slices of <C>--quantum</C>, twice and four times that. Every process starts in the top queue and moves
        down one once it has used its queue's allotment. The allotment keeps counting across sleeps, so sleeping just
        before it runs out does not help. Every 20 quanta of instructions, a priority boost puts every process back on
        top, so CPU-bound ones cannot starve. Nice values are not used.
      </p>
      <p>
        EEVDF replaced CFS in Linux 6.6. Virtual runtime grows as before. A process's lag is the weighted average
        vruntime minus its own, and only processes with lag of zero or more are eligible. Each asks for <C>--quantum</C>
        instructions, giving a virtual deadline of vruntime + quantum × 1024 / weight; the eligible process with the
        earliest deadline runs. A lower nice value gives both a larger share and earlier deadlines. A process keeps its lag
        while asleep, so sleeping neither loses its place nor builds up credit. The JSON output adds <C>level</C> for MLFQ
        and <C>lag</C> and <C>deadline</C> for EEVDF.
      </p>
      <p>
        Processes become interesting to schedule once they sleep. <C>ecall</C> 32 sleeps for <C>a0</C> cycles (0 yields);
        when every live process is asleep the CPU idles. With an interactive program next to a CPU-bound one, the
        interactive one waits much less after each wake-up under CFS than under round-robin, and FCFS makes it wait for
        the whole CPU-bound run:
      </p>
      <CodeBlock lang="shell" code={`$ rvsim examples/processes/cruncher.asm examples/processes/interactive.asm --sched cfs
status: finished
pid 1 (cruncher.asm): exit, exit code 104, 6005 instructions
  nice 0: ran 6054 cycles, waited 138, slept 0; first ran at cycle 0, finished at 6192
pid 2 (interactive.asm): exit, exit code 0, 71 instructions
  nice 0: ran 138 cycles, waited 56, slept 2100; first ran at cycle 55, finished at 2294
  output: 1 ...`} />
      <p>
        The interactive process waits 56 cycles in total under <C>cfs</C>, 106 under <C>mlfq</C> and <C>eevdf</C> (both make it
        wait for the cruncher's first slice, then let it in at once on every wake-up), 442 under <C>rr</C> and 6,012
        under <C>fcfs</C>.
        Every process arrives at cycle 0: <em>waited</em> counts cycles it was ready while another one ran, <em>first ran</em> is
        its response time and <em>finished</em> its turnaround time. The <C>--json</C> output has the same figures under
        each process's <C>sched</C>, plus its virtual runtime, and a <C>readyQueue</C>.
      </p>
      <p>
        On the web app's Processes page, the scheduler switch and the nice column change the policy; after a
        finished run they run the programs again at once, so policies can be compared with one click. The page shows each
        process's waiting, response and turnaround time, for CFS and EEVDF the virtual runtime and fair share (with lag and deadline for EEVDF), for MLFQ the queue,
        which process runs next, and when each one slept and when the CPU idled.
      </p>
      <Try example="scheduling">Open Interactive vs CPU-bound in the simulator</Try>
    </>
  )
}

// ---------------------------------------------------------------- .mc format
function McFormat() {
  return (
    <>
      <p>
        <C>rvasm</C> writes a <C>.mc</C> file: one line per instruction, then the symbols and the data segment.{' '}
        <C>rvsim</C> loads <C>.mc</C> files directly, so you can assemble once and simulate many times.
      </p>
      <CodeBlock lang="text" title="fib.mc" code={`;; rvasm machine code for examples/fibonacci.asm
0x0 0x10000297 , auipc x5, 0x10000  # line 6: la   t0, fib
0x4 0x00028293 , addi x5, x5, 0  # line 6: la   t0, fib
0x8 0x00000313 , addi x6, x0, 0  # line 7: li   t1, 0
...
0x40 0x00000073 , ecall  # line 23: ecall
0x44 0xffffffff , TERMINATE # end of text segment
;; SYMBOL fib 0x10000000
;; SYMBOL loop 0x00000014
;; SYMBOL main 0x00000000
;; DATA SEGMENT (starting at address 0x10000000)
Address: 10000000 | Data: 0x00 0x00 0x00 0x00`} />

      <H2 id="instruction-lines">Instruction lines</H2>
      <Table head={['Field', 'Example', 'Meaning']} rows={[
        ['Address', <C>0x4</C>, 'Byte address in the code segment.'],
        ['Word', <C>0x00028293</C>, 'The 32-bit instruction.'],
        ['Disassembly', <C>addi x5, x5, 0</C>, 'Re-assembles to the same word.'],
        ['Source', <C># line 6: la t0, fib</C>, 'The source line it came from; a pseudo-instruction gives several lines.'],
      ]} />
      <p>A <C>0xffffffff</C> <C>TERMINATE</C> line marks the end of the text segment.</p>

      <H2 id="symbols-data">Symbols and data</H2>
      <p>
        <C>;; SYMBOL name address</C> lines list the labels. The data segment follows as <C>Address: | Data:</C> lines of
        bytes, starting at <C>0x10000000</C>.
      </p>
      <CodeBlock lang="shell" code={`$ rvasm examples/fibonacci.asm fib.mc
examples/fibonacci.asm: 17 instructions, 80 data bytes -> fib.mc
$ rvsim fib.mc`} />
    </>
  )
}

// ---------------------------------------------------------------- CLI
function Cli() {
  return (
    <>
      <H2 id="rvasm">rvasm</H2>
      <CodeBlock lang="shell" code={`$ rvasm input.asm [output.mc]`} />
      <p>Without an output file the listing is written next to the input, with a <C>.mc</C> extension. Exit status 1 on an assembly error.</p>

      <H2 id="rvsim">rvsim</H2>
      <CodeBlock lang="shell" code={`$ rvsim [options] program.asm|program.mc [more programs...]`} />
      <H3 id="rvsim-cpu">CPU</H3>
      <Table head={['Option', 'Default', 'Meaning']} rows={[
        [<C>--single-cycle</C>, 'off', 'One instruction per cycle instead of the 5-stage pipeline. Also --no-pipeline.'],
        [<C>--no-forwarding</C>, 'off', 'Pipeline without forwarding paths.'],
        [<C>--predictor P</C>, <C>2bit</C>, <><C>static</C>, <C>1bit</C>, <C>2bit</C> or <C>gshare</C>.</>],
        [<C>--btb N</C>, '16', 'Branch target buffer entries.'],
        [<C>--history N</C>, '8', 'Gshare history bits, 1 to 16; the table has 2^N counters.'],
        [<C>--ras N</C>, '0', 'Return-address stack entries, 0 to 64; 0 turns it off.'],
        [<C>--bare</C>, 'off', 'Machine mode: the program starts in M-mode and handles its own traps through mtvec, with the CLINT timer, a console at 0x03000000 and a halt register at 0x03000004. One program only.'],
        [<C>--max-cycles N</C>, '10000000', 'Stop a runaway program (exit status 3).'],
        [<C>--break [PID:]ADDR</C>, '–', 'Pause when the instruction at ADDR is fetched, in process PID if given (any process otherwise). Repeatable.'],
      ]} />
      <H3 id="rvsim-processes">Processes</H3>
      <Table head={['Option', 'Default', 'Meaning']} rows={[
        [<C>--sched P</C>, <C>rr</C>, <><C>rr</C>, <C>fcfs</C>, <C>priority</C>, <C>cfs</C>, <C>mlfq</C> or <C>eevdf</C>. See <a href={href('docs/processes/') + '#scheduling'}>Scheduling</a>.</>],
        [<C>--quantum N</C>, '100', 'Retired instructions per time slice; the target latency for cfs.'],
        [<C>--nice PID:N</C>, '0', 'Nice value of a process, -20 to 19, for priority, cfs and eevdf. Repeatable.'],
      ]} />
      <H3 id="rvsim-memory">Memory</H3>
      <Table head={['Option', 'Default', 'Meaning']} rows={[
        [<C>--vm</C>, 'off', 'Demand paging with the options below.'],
        [<C>--page-size N</C>, '256', 'Bytes, a power of two from 16 to 65536.'],
        [<C>--frames N</C>, '16', 'Physical frames shared by all processes, at least 2.'],
        [<C>--tlb N</C>, '4', 'TLB entries; 0 turns the TLB off.'],
        [<C>--policy P</C>, <C>lru</C>, <><C>fifo</C>, <C>lru</C>, <C>clock</C> or <C>opt</C>.</>],
        [<C>--tlb-policy P</C>, <C>lru</C>, <><C>fifo</C> or <C>lru</C>.</>],
        [<C>--tlb-flush</C>, 'off', 'Flush the TLB on a context switch.'],
        [<C>--fault-cycles N</C>, '200', 'Time to service a page fault.'],
        [<C>--wb-cycles N</C>, '100', 'Extra time when the victim is dirty.'],
        [<C>--walk-cycles N</C>, '10', 'Page walk on a TLB miss.'],
        [<C>--switch-cycles N</C>, '50', 'Context switch.'],
        [<C>--stack-bytes N</C>, '8192', 'Stack size.'],
        [<C>--heap-max N</C>, '262144', 'Largest heap sbrk may grow.'],
      ]} />
      <p>The older <C>--vm-&lt;name&gt;</C> spellings (<C>--vm-frames</C>, ...) are accepted too.</p>
      <H3 id="rvsim-caches">Caches</H3>
      <Table head={['Option', 'Default', 'Meaning']} rows={[
        [<C>--icache SIZE[:BLOCK[:WAYS]]</C>, 'off', 'Instruction cache, e.g. 1024:16:2. Block 16 bytes and 2 ways unless given.'],
        [<C>--dcache SIZE[:BLOCK[:WAYS]]</C>, 'off', 'Data cache.'],
        [<C>--cache SIZE[:BLOCK[:WAYS]]</C>, 'off', 'Both caches.'],
        [<C>--cache-policy P</C>, <C>lru</C>, <><C>lru</C> or <C>fifo</C>.</>],
        [<C>--write-through</C>, 'off', 'Write-through, no-write-allocate instead of write-back, write-allocate.'],
        [<C>--mem-cycles N</C>, '20', 'Memory latency of a miss, a dirty write-back or a write-through store.'],
      ]} />
      <H3 id="rvsim-output">Output</H3>
      <Table head={['Option', 'Meaning']} rows={[
        [<C>--json FILE</C>, <>The final state as JSON (<C>-</C> for stdout): status, configuration, statistics, every process's registers, exit code, console output and memory, virtual-memory statistics and the kernel event log.</>],
        [<C>--trace FILE</C>, 'One JSON line per cycle: the instruction in each stage, stalls, flushes, forwarding paths and kernel events.'],
        [<C>--dump ADDR:N</C>, 'Include N words from ADDR in the JSON memory dump. Repeatable; replaces the default of 64 data words and the top 64 stack words.'],
        [<><C>-q</C>, <C>--quiet</C></>, 'No summary on stdout.'],
      ]} />
      <H3 id="exit-status">Exit status</H3>
      <Table head={['Status', 'Meaning']} rows={[
        [<C>0</C>, 'Finished, or stopped at a breakpoint or ebreak.'],
        [<C>1</C>, 'Load or assembly error.'],
        [<C>2</C>, 'Bad usage.'],
        [<C>3</C>, 'Cycle limit reached.'],
      ]} />
      <CodeBlock lang="shell" code={`$ rvsim prog.asm --no-forwarding --predictor 1bit
$ rvsim prog.asm --json state.json --trace cycles.jsonl
$ rvsim a.asm b.asm --vm --frames 4 --page-size 256 --policy lru --quantum 50`} />

      <H2 id="vmsim">vmsim</H2>
      <p>Drives the memory manager without a CPU: generated workloads, replayed traces and self-checks.</p>
      <CodeBlock lang="shell" code={`$ vmsim --workload locality --pages 64 --frames 4,8,16 --compare
$ vmsim --trace refs.txt --frames 8 --policy clock
$ vmsim --selftest`} />
      <Table head={['Option', 'Default', 'Meaning']} rows={[
        [<C>--workload W</C>, <C>locality</C>, <><C>locality</C> (80% of references to a drifting hot set), <C>seq</C>, <C>random</C> or <C>loop</C>.</>],
        [<C>--pages N</C>, '32', 'Pages each process touches.'],
        [<C>--refs N</C>, '2000', 'References to generate.'],
        [<C>--procs N</C>, '1', 'Processes.'],
        [<C>--loop-pages N</C>, '6', 'Pages in the loop workload.'],
        [<C>--write-ratio N</C>, '30', 'Percentage of writes.'],
        [<C>--seed N</C>, '1', 'Random seed.'],
        [<C>--frames A,B,...</C>, '16', 'One run per frame count.'],
        [<C>--compare</C>, 'off', 'Run every policy and print a table.'],
        [<C>--csv</C>, 'off', 'Print the table as CSV.'],
        [<C>--trace FILE</C>, '–', <>Replay references: lines of <C>pid R|W|F address</C>.</>],
        [<C>--dump-trace FILE</C>, '–', 'Write the generated references in that format.'],
        [<C>--log FILE</C>, '–', 'Log every memory-manager event.'],
        [<C>--selftest</C>, '–', 'Run the built-in checks.'],
      ]} />
      <p>
        <C>--page-size</C>, <C>--tlb</C>, <C>--tlb-policy</C>, <C>--policy</C>, <C>--walk-cycles</C>, <C>--fault-cycles</C>{' '}
        and <C>--wb-cycles</C> work as in <C>rvsim</C>.
      </p>
    </>
  )
}

export const DOCS: DocPage[] = [
  { slug: '', title: 'Overview', summary: 'What the tools are and how to start.', Body: Overview },
  { slug: 'assembly/', title: 'Assembly language', summary: 'Instructions, pseudo-instructions, directives and system calls.', Body: Assembly },
  { slug: 'pipeline/', title: 'CPU and pipeline', summary: 'Forwarding, stalls, branch prediction and precise traps.', Body: Pipeline },
  { slug: 'caches/', title: 'Caches', summary: 'Sets, ways, replacement, write policies and what a miss costs.', Body: Caches },
  { slug: 'virtual-memory/', title: 'Virtual memory', summary: 'Demand paging, the TLB, replacement policies and the address space.', Body: VirtualMemory },
  { slug: 'processes/', title: 'Processes and scheduling', summary: 'Several programs at once, sleeping, and six schedulers from round-robin to EEVDF.', Body: Processes },
  { slug: 'mc-format/', title: '.mc machine format', summary: 'The listing rvasm writes and rvsim reads.', Body: McFormat },
  { slug: 'cli/', title: 'CLI reference', summary: 'Every option of rvasm, rvsim and vmsim.', Body: Cli },
]
