# Virtual memory

The simulator can run programs in a **virtual address space** with demand paging, a TLB, page replacement,
page-fault traps, system calls and several processes. It is **off by default**: without `--vm` (or the GUI
checkbox) the simulator behaves exactly as it always did.

```bash
cd CS204_Phase3
g++ -std=c++11 -o simulator trueOrignal.cpp nonPipelined.cpp vmm.cpp vmhost.cpp     # or: make -f Makefile.unknown

./simulator --input fib.mc --vm --vm-frames 4 --vm-page-size 64 --vm-policy lru
./simulator --vm --input a.mc --input b.mc --vm-quantum 50 --vm-frames 6          # two processes
./simulator --input fib.mc --vm --no-pipeline                                      # non-pipelined model
```

## What is modelled

| Area | Behaviour |
|---|---|
| Address space | Per process: code at `0x0` (r-x), data at `0x10000000` (rw-), heap right after the data (grown with `sbrk`), stack below `0x80000000` (rw-, `sp` starts at `0x7FFFFFDC`). These are the addresses the assembler already used. |
| Page table | Flat, per process, in C++ (not in simulated memory). Entries have *valid* (legal page), *present* (in a frame), frame number, read/write/execute, dirty and referenced bits. |
| Physical memory | One pool of frames shared by all processes, a free list and per-frame metadata (owner, virtual page, arrival order, last use). |
| Demand paging | Pages are loaded on first touch. Code and initial data come from an in-memory backing store; heap and stack pages are zero-filled. Dirty pages are written back to the backing store when evicted and read back when needed again. |
| Page faults | Classified as **non-resident** (the kernel loads the page and the instruction restarts), **invalid address** or **protection violation** (the process is killed). |
| Replacement | FIFO, LRU, Clock (second chance) and Optimal, applied globally across processes. Optimal needs the future, so the simulator first runs the workload once to record its reference string. |
| TLB | Fully associative, entries tagged with the process id, FIFO or LRU eviction, invalidated when a page is evicted or unmapped. A miss costs a configurable page-walk time. |
| Traps | Page faults (instruction fetch, load, store), misaligned accesses, illegal instructions and `ecall`. The kernel is C++ code (`vmm.cpp`), not RISC-V code. |
| Time | Page walks, fault service, write-backs and context switches freeze the whole pipeline for a configurable number of cycles, so they show up in the CPI. |
| Processes | Several `--input` programs run round-robin with a time slice counted in retired instructions. Each has its own address space; a process that faults fatally is killed and the others carry on. |

### How a page fault is handled in the pipeline
Instruction fetch reads the page tables without side effects. If the page is missing, the fetched "instruction"
becomes a *poisoned* pseudo-instruction that travels down the pipeline; if a branch flushes it first (a wrong-path
fetch) nothing happens. When it reaches the MEM stage on the correct path the trap is taken:
everything older has already written back, nothing younger has had any effect, so the younger stages are squashed,
the kernel services the fault, and fetching resumes at the faulting instruction. Loads and stores are checked in
MEM the same way. All references of an instruction (its fetch and its data access) are checked first and
committed together, so a restarted instruction is counted exactly once.

A data fault never evicts the code page of the instruction being restarted (it is "pinned"), and VM mode needs at
least 2 frames for that reason. Preemption happens at an exact retired-instruction count, which keeps the
schedule independent of pipeline timing; that is what makes the Optimal policy's pre-run valid.

## Command-line options

| Option | Default | Meaning |
|---|---|---|
| `--vm` | off | Enable virtual memory. Several `--input` files = several processes. |
| `--vm-page-size N` | 256 | Bytes, power of two, 16 to 65536. |
| `--vm-frames N` | 16 | Physical frames shared by all processes (at least 2). |
| `--vm-tlb N` | 4 | TLB entries; 0 turns the TLB off. |
| `--vm-policy P` | lru | `fifo`, `lru`, `clock`, `opt`. |
| `--vm-tlb-policy P` | lru | `fifo` or `lru`. |
| `--vm-fault-cycles N` | 200 | Time to service a page fault. |
| `--vm-wb-cycles N` | 100 | Extra time when the victim page is dirty. |
| `--vm-walk-cycles N` | 10 | Page-table walk on a TLB miss. |
| `--vm-switch-cycles N` | 50 | Context switch. |
| `--vm-quantum N` | 100 | Instructions per time slice. |
| `--vm-tlb-flush` | off | Flush the TLB on a context switch (otherwise entries are tagged by pid). |
| `--vm-stack-bytes N`, `--vm-heap-max N` | 8192, 262144 | Region sizes. |
| `--vm-refs-in/out FILE` | | Load / save the reference string used by Optimal. |
| `--vm-log` / `--vm-trace` | off | Record kernel events in `vm_trace.log` / also echo them. |
| `--vm-max-cycles N` | 20000000 | Stop a runaway program. |

`--step` works too: each launch executes one cycle (one instruction in the non-pipelined model). VM state is large,
so instead of saving it the run is replayed deterministically from the start (`vm_step.dat` holds the step count).

## System calls (`ecall`, number in `a7`)

| a7 | Call |
|---|---|
| 1 | `print_int(a0)` |
| 4 | `print_string(a0)` (NUL-terminated, read through the page tables) |
| 9 | `sbrk(a0)`: grow (or shrink) the heap; returns the old break in `a0`, or -1 |
| 10 | `exit` |
| 11 | `print_char(a0)` |
| 17, 93 | `exit2(a0)`: exit with a code |

The assembler understands `ecall` and the ABI register names (`a0`, `sp`, `t0`, `s1`, ...). Example:
`tests/vm_programs/heap.asm` allocates 2000 bytes with `sbrk` and fills them through the demand-paged heap.

## Output files

`vm_stats.out` (statistics, also per process), `vm_pagetable.txt`, `vm_frames.txt`, `vm_tlb.txt`, `vm_trace.log`
(kernel events), `vm_timeline.txt` (structured record for the GUI, with `--vm-log`), `vm_console.log` (what the programs printed), and `register_p<pid>.mem`, `D_Memory_p<pid>.mem`,
`stack_mem_p<pid>.mem` for every process (the un-suffixed `register.mem` etc. describe the process that was running).
In the GUI everything is on the **Virtual Memory** tab, and the pipeline view marks the cycle of each trap.

## The GUI view

Tick **Enable virtual memory** in the options panel, Run, and open the **Virtual Memory** tab (the tab makes room by
shrinking the pipeline and log panels; drag the splitter handles to change that). Press **ⓘ Guide** (or F1) for
an in-app explanation of every view, the policies and the options.

| Page | Shows |
|---|---|
| **Memory Map** | Physical memory as a grid of frames (owner process, page, region, dirty / accessed badges, the page just loaded), the TLB, the virtual address space of a chosen process (resident / evicted / never touched pages per region), and a plain-English list of the latest kernel events. |
| **Charts** | The page access pattern (reference string with fault markers), cumulative faults / evictions / write-backs, and the frames each process holds over time. Click a chart to jump there. |
| **Tables** | Page tables, frames, TLB, processes and all statistics at the end of the run. |
| **Logs** | The kernel event log (double-click a line to jump to that moment) and the programs' output. |

Under the pages sits a **timeline** of the whole run with ticks for faults, context switches, `sbrk` and exits: click or
drag to move, or use Play / Step / previous-next fault. Everything on the Memory Map, the charts' cursor and the six
summary cards reflect the machine *at that moment*, not only at the end.

This works from `vm_timeline.txt`, written whenever `--vm-log` or `--vm-trace` is given (the GUI always passes it).
Each line is one record: `A` page accesses (run-length coded, with TLB hit/miss), `L` page loaded after a fault (with
the victim, if any), `R` frame released, `S` context switch, `T`/`I` TLB fill / invalidate, `X` exit, `B` sbrk, `E` fatal
fault. The file is capped at 400,000 records. The replay logic is in `CS204_Phase3/vmview.py`.

## Tools

* **`vmsim`** (`make -f Makefile.unknown vmsim`): drives the memory manager without a CPU. `vmsim --workload locality --pages 64 --frames 4,8,16 --compare`
  compares all policies; `--trace FILE` replays a reference trace; `--selftest` runs the built-in checks.
* **`python3 tools/vm_benchmark.py`**: generates real RISC-V workloads (sequential, page-strided, random, hot-set),
  runs them through the simulator under every policy and prints or exports (`--csv`, `--markdown`) a comparison.

## Testing

```bash
python3 tests/run_tests.py       # unit + integration tests (every program also runs under virtual memory)
python3 tests/test_vmm.py        # FIFO/LRU/Clock/Optimal and the TLB checked against independent Python models
python3 tests/test_timeline.py   # the GUI's timeline replay vs the simulator's own stats, frames, TLB and page tables
python3 tests/fuzz.py -n 200 --vm            # random programs under heavy paging, vs. a Python RV32IM oracle
python3 tests/fuzz.py -n 100 --multi         # random programs running concurrently as processes
```
The central property: **virtual memory must be invisible to a correct program**. Every program is run with only
2 to 5 tiny frames, with every policy, on both CPU models, and its registers and memory must match the oracle exactly.

## Limits and simplifications

* Single-level page tables, no copy-on-write, shared memory or memory-mapped files; one hardware thread.
* Page tables live in the simulator, so a TLB miss is a fixed delay rather than real memory accesses.
* Referenced/dirty bits are set on every access (there is no hardware shortcut through the TLB).
* A fault service blocks the CPU; there is no overlap of disk I/O with another process.
* `ld`/`sd` move 32 bits (the registers are 32-bit), `ecall` is the only system instruction, and per-instruction
  tracing options (`--trace`) are not available in VM mode.
