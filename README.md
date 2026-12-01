# RISC-V Assembler and Simulator

An RV32IM toolchain for learning computer architecture:

- **`rvasm`**: an assembler that turns RISC-V assembly into `.mc` machine-code listings.
- **`rvsim`**: a simulator with two CPU models, a 5-stage pipeline (forwarding, hazard detection, branch prediction) and a single-cycle CPU. It also has optional virtual memory (demand paging, TLB, FIFO/LRU/Clock/Optimal replacement) and runs several programs as processes.
- **`vmsim`**: drives the virtual memory manager without a CPU, for policy experiments.

The simulator core is a library (`src/`) with no global state and no file or console I/O. The command-line tools sit on top of it, and so does the **web app** (`web/`), which runs the same core compiled to WebAssembly entirely in the browser.

## Building

You need a C++17 compiler and CMake 3.16+. The code is tested with GCC (16 on Windows/MSYS2, and the default GCC on Ubuntu in CI).

```bash
cmake -S . -B build -G Ninja        # or omit -G Ninja to use the default generator
cmake --build build
```

On Windows, the MSYS2 UCRT64 toolchain works (`pacman -S mingw-w64-ucrt-x86_64-gcc mingw-w64-ucrt-x86_64-cmake mingw-w64-ucrt-x86_64-ninja`). MinGW builds link the C++ runtime statically, so the programs run regardless of which runtime DLLs are on `PATH`. If you build from **Git Bash**, put MSYS2 first on `PATH` (`export PATH=/c/msys64/ucrt64/bin:$PATH`): Git Bash lists its own `mingw64/bin` early, and its DLLs make GCC fail without an error message. PowerShell and the Command Prompt are not affected.

## Web app

The web app is a dark, high-density workbench, with a light theme available as a toggle:

- **Top bar** (always visible): Step, Step 10, Animate (adjustable speed), Run, Pause and Reset, plus status, cycle count and CPI. A gear opens Settings in a side drawer, with every command-line option applied by an explicit Apply & reset.
- **Program sidebar** (collapsible): the editor, with live error checking and markers showing which pipeline stage each line's instruction is in, or the program's output.
- **Pages** (with their own URLs, so the back button works):
  - *Pipeline:* stage cards, this cycle's forwarding, memory access, stalls and flushes, a timing diagram, and all 32 registers.
  - *Memory:* code, data, heap and stack views; word or byte cells; hex, dec or ASCII; the word read or written this cycle highlighted; PC, SP and heap-break markers.
  - *Virtual memory:* physical frames with replacement metadata and the next victim, the TLB with hit and miss flashes, and the page table.
  - *Analytics:* CPI, IPC, instruction mix, hazard and forwarding counts, and the branch predictor table with accuracy.
  - *Events:* a filterable kernel event log with JSON export; clicking an event opens its address in Memory.

More features:
- **Resizable panels:** drag the gaps between panels to resize them, or use the arrow keys on a focused gap; double-click a gap to reset. Sizes are remembered.
- **Pipeline history:** the timing diagram keeps up to 2,000 recorded cycles (a Run records its last 256). Scroll left for earlier cycles; the matching instructions scroll into view with them.
- **Breakpoints:** click left of a line number, or press F9, to set one; Run and Animate pause when that instruction is fetched.
- **Files:** open and save `.asm` files with Ctrl+O and Ctrl+S. Before an example or a file replaces unsaved edits, the app asks first.
- **Register links:** a register holding an address links to it in Memory.
- **Keyboard shortcuts** (press `?` for the full list):
  - F10 to step;
  - F5 to run or pause;
  - F6 to animate;
  - Shift+F5 to reset;
  - Alt+1–5 to switch pages;
  - Ctrl+B to toggle the sidebar.

Colours mean the same thing everywhere: blue fetch and reads, green decode, hits and writes, amber execute, stalls and dirty pages, purple memory and forwarding, teal write-back, red flushes, faults and kills.

It is built with React, TypeScript, Tailwind CSS, Radix UI and CodeMirror. Building it needs the [Emscripten SDK](https://emscripten.org/docs/getting_started/downloads.html) and Node.js 20.19+:

```bash
cd web
npm install
npm run wasm      # compile the C++ core to web/src/generated/rvsim.mjs (rerun after changing src/)
npm run dev       # development server at http://localhost:5173
npm run build     # static site in web/dist
```

The simulator runs in a Web Worker, so long runs never freeze the page. `tests/test_wasm.mjs` checks that the WebAssembly build gives exactly the same results as the native `rvsim`.

## Usage

```bash
build/rvsim program.asm                       # assemble on the fly and run on the pipeline
build/rvsim examples/fib.mc --single-cycle    # .mc files are loaded directly
build/rvsim prog.asm --no-forwarding --predictor 1bit
build/rvsim prog.asm --json state.json --trace cycles.jsonl
build/rvsim a.asm b.asm --vm --frames 4 --page-size 256 --policy lru --quantum 50   # two processes
build/rvasm program.asm program.mc            # just assemble
```

`rvsim --help` lists every option. The exit status is 0 when the program finished (or stopped at an `ebreak`), 1 on a load or assembly error, 2 on bad usage, and 3 when the cycle limit (`--max-cycles`, default 10 million) was reached.

### Output

Without options, `rvsim` prints a summary: how each process ended, its non-zero registers, its console output, cycles, CPI, stalls and mispredictions.

- `--json FILE` (`-` for stdout) writes the full final state as JSON:
  - status;
  - configuration;
  - statistics;
  - for every process, its registers, exit code or kill reason, console output and memory words. By default these are the first 64 words of data and the top 64 words of stack; choose others with `--dump ADDR:WORDS`.
  - virtual memory statistics;
  - the kernel event log.
- `--trace FILE` writes one JSON line per cycle with:
  - the instruction in each stage (IF, ID, EX, MEM, WB);
  - whether ID stalled or a misprediction flushed IF/ID;
  - every forwarding path used;
  - kernel events.

## The machine

### Memory

Every process has the same address space in every mode:

| Region | Addresses | Access |
|---|---|---|
| code | `0x00000000` up to the end of the program | read, execute |
| data | `0x10000000` up to the end of `.data` (rounded up to a page) | read, write |
| heap | right after the data, grown with `sbrk` | read, write |
| stack | the 8 KiB below `0x80000000` (`--stack-bytes`); `sp` starts at `0x7FFFFFDC` | read, write |

Any of the following kills the process, in every mode:

- a load or store outside these regions;
- a store to the code segment;
- a jump to data;
- a misaligned access;
- an illegal instruction.

So a program behaves identically whatever the configuration, and only timing and paging statistics change. Without `--vm`, memory is ideal: pages are always present and translation is free. With `--vm`, see [VIRTUAL_MEMORY.md](VIRTUAL_MEMORY.md).

### Program end and system calls

A program ends when it runs past its last instruction, or with an exit system call. `ecall` takes the call number in `a7`:

| a7 | Call |
|---|---|
| 1 | `print_int(a0)` |
| 4 | `print_string(a0)` (NUL-terminated) |
| 9 | `sbrk(a0)`: grow or shrink the heap; returns the old break in `a0`, or -1 |
| 10 | `exit` (code 0) |
| 11 | `print_char(a0)` |
| 17, 93 | `exit(a0)` |

`ebreak` stops the run, and the next step resumes after it.

### CPU models

- **Pipeline** (default): IF, ID, EX, MEM, WB.
  - The register file is written in the first half of a cycle and read in the second.
  - With forwarding, results go from EX/MEM and MEM/WB to EX, and from MEM/WB to MEM for store data. A load followed by an instruction that uses its result stalls one cycle; a store of the loaded value does not stall.
  - Without forwarding, a dependent instruction waits in ID until its producer writes back.
  - Branches and jumps resolve in EX. A misprediction costs 2 cycles.
  - The branch predictor is a direct-mapped branch target buffer (`--btb`, default 16 entries) with 2-bit counters. `--predictor 1bit` and `--predictor static` (always not taken) are the alternatives.
  - Instructions are counted when they retire, so wrong-path work never shows up in the statistics.
  - Every trap is taken when the instruction reaches MEM, so traps are precise.
- **Single-cycle** (`--single-cycle`): one instruction per cycle. It uses the same decoder, ALU and memory system as the pipeline.

## Assembly language

`rvasm` accepts GNU-style RISC-V assembly:

- **Instructions:** all of RV32I and RV32M (`mul`, `mulh`, `mulhsu`, `mulhu`, `div`, `divu`, `rem`, `remu`), plus `fence` (a no-op), `ecall` and `ebreak`.
- **Pseudo-instructions:** `nop`, `li`, `la`, `mv`, `not`, `neg`, `seqz`, `snez`, `sltz`, `sgtz`, `beqz`, `bnez`, `blez`, `bgez`, `bltz`, `bgtz`, `bgt`, `ble`, `bgtu`, `bleu`, `j`, `jr`, `ret`, `call`, `tail`. `jal label` and `jalr rs` default `rd` to `ra`.
- **Registers:** `x0` to `x31`, ABI names (`zero`, `ra`, `sp`, `a0`, `t0`, `s0`, ...) and `fp`.
- **Operands:**
  - immediates in decimal, `0x` hex, `0b` binary or `'c'` characters;
  - symbols, and sums or differences such as `table+8`;
  - `%hi(sym)` and `%lo(sym)`;
  - memory operands as `offset(reg)` or `(reg)`.
- **Directives:**
  - sections: `.text`, `.data`;
  - data: `.byte`, `.half`, `.word`, `.dword`, `.ascii`, `.asciz`/`.string`, `.space`/`.zero`;
  - alignment: `.align`/`.p2align` (power of two) and `.balign`;
  - constants: `.equ`/`.set`;
  - ignored: `.globl` and similar.
- **Labels:** may appear in `.text` and `.data`, several to a line, and before a statement.
- **Errors:** every error is reported as `file:line: error: message`, and the assembler exits with status 1. This covers unknown instructions, bad registers, out-of-range immediates, undefined or duplicate labels, and RV64-only instructions.

### `.mc` format

```
0x0 0x00500093 , addi x1, x0, 5  # line 3: addi x1, x0, 5
...
0x18 0xffffffff , TERMINATE # end of text segment
;; SYMBOL loop 0x00000008
;; DATA SEGMENT (starting at address 0x10000000)
Address: 10000000 | Data: 0x01 0x02 0x03 0x04
```

Each instruction line gives the address, the instruction word, its disassembly (which re-assembles to the same word) and the source line. Symbol lines and data follow.

## Tests

```bash
python3 tests/run_tests.py            # builds, then ~280 checks
python3 tests/fuzz.py -n 200 --vm     # random programs vs. a Python RV32IM model, every CPU / VM configuration
python3 tests/fuzz.py -n 100 --multi  # random programs running concurrently as processes
python3 tests/test_vmm.py             # replacement policies and TLB vs. independent Python models
python3 tools/vm_benchmark.py         # page-replacement comparison on generated workloads
node tests/test_wasm.mjs build/rvsim  # the WebAssembly module vs. the native simulator (after npm run wasm)
```

`run_tests.py` covers:

- **The assembler:** it is checked word for word against an independent reference encoder, against rejected bad input, against CRLF line endings, and against re-assembly of its own disassembly.
- **The `# EXPECT` programs in `tests/programs`:** each runs in every CPU and VM configuration.
- **Exact pipeline timing:** stalls, the absence of false stalls, and misprediction cost.
- **Kernel behaviour:** exit, illegal instructions, breakpoints and the cycle limit.
- **The virtual memory scenarios in `tests/vm_programs`.**

## Layout

```
src/
  isa.*          RV32IM: decode, encode, execute, disassemble (one table for everything)
  assembler.*    two-pass assembler
  program.*      program image, .mc reader/writer
  machine.*      CPU models, kernel, branch predictor
  vmm.*          virtual memory manager (page tables, frames, TLB, replacement, system calls)
  report.*       state and per-cycle JSON
  cli/           rvasm, rvsim
  tools/         vmsim
  wasm/          JavaScript bindings (Emscripten embind)
web/             React + TypeScript frontend (Vite)
examples/        sample programs (.asm, also offered in the web app) and .mc files
tests/           regression tests, fuzzer, test programs
tools/           vm_benchmark.py
```
