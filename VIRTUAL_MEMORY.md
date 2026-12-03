# Virtual memory

The simulator can run programs in a **virtual address space** with demand paging, a TLB, page replacement,
page-fault traps, system calls and several processes. It is **off by default**. Without `--vm` every
process has the same address space and protection, but memory is ideal: pages are always present and translation is free.

```bash
build/rvsim examples/fib.mc --vm --frames 4 --page-size 64 --policy lru
build/rvsim a.asm b.asm --vm --quantum 50 --frames 6          # two processes
build/rvsim examples/fib.mc --vm --single-cycle               # single-cycle CPU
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
| Processes | Several `--input` programs run as processes under a scheduler (`--sched rr`, `fcfs`, `priority`, `cfs`, `mlfq` or `eevdf`, round-robin by default) with a time slice counted in retired instructions. Each has its own address space; a process that faults fatally is killed and the others carry on. |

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

The older `--vm-<name>` spellings (`--vm-frames`, ...) are accepted too.

| Option | Default | Meaning |
|---|---|---|
| `--vm` | off | Enable demand paging. Several programs = several processes (also without `--vm`). |
| `--page-size N` | 256 | Bytes, power of two, 16 to 65536. |
| `--frames N` | 16 | Physical frames shared by all processes (at least 2). |
| `--tlb N` | 4 | TLB entries; 0 turns the TLB off. |
| `--policy P` | lru | `fifo`, `lru`, `clock`, `opt`. |
| `--tlb-policy P` | lru | `fifo` or `lru`. |
| `--fault-cycles N` | 200 | Time to service a page fault. |
| `--wb-cycles N` | 100 | Extra time when the victim page is dirty. |
| `--walk-cycles N` | 10 | Page-table walk on a TLB miss. |
| `--switch-cycles N` | 50 | Context switch. |
| `--quantum N` | 100 | Instructions per time slice. |
| `--tlb-flush` | off | Flush the TLB on a context switch (otherwise entries are tagged by pid). |
| `--stack-bytes N`, `--heap-max N` | 8192, 262144 | Region sizes. |
| `--max-cycles N` | 10000000 | Stop a runaway program (exit status 3). |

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

## Output

With `--json FILE`, the state includes a `vm` object (accesses, page faults by kind, TLB hits and misses, evictions,
write-backs, page loads, zero fills, extra cycles, context switches) and per-process `vm` statistics; the `events`
list holds every kernel event (faults serviced, evictions, kills, context switches, `sbrk`, exits) with its cycle.

## Tools

* **`vmsim`** (`build/vmsim`): drives the memory manager without a CPU. `vmsim --workload locality --pages 64 --frames 4,8,16 --compare`
  compares all policies; `--trace FILE` replays a reference trace; `--selftest` runs the built-in checks.
* **`python3 tools/vm_benchmark.py`**: generates real RISC-V workloads (sequential, page-strided, random, hot-set),
  runs them through the simulator under every policy and prints or exports (`--csv`, `--markdown`) a comparison.

## Testing

```bash
python3 tests/run_tests.py       # unit + integration tests (every program also runs under virtual memory)
python3 tests/test_vmm.py        # FIFO/LRU/Clock/Optimal and the TLB checked against independent Python models
python3 tests/fuzz.py -n 200 --vm            # random programs under heavy paging, vs. a Python RV32IM oracle
python3 tests/fuzz.py -n 100 --multi         # random programs running concurrently as processes
```
The central property: **virtual memory must be invisible to a correct program**. Every program is run with only
2 to 5 tiny frames, with every policy, on both CPU models, and its registers and memory must match the oracle exactly.
The same programs also run without `--vm`, so the two memory modes are checked against each other.

## Limits and simplifications

* Single-level page tables, no copy-on-write, shared memory or memory-mapped files; one hardware thread.
* Page tables live in the simulator, so a TLB miss is a fixed delay rather than real memory accesses.
* Referenced/dirty bits are set on every access (there is no hardware shortcut through the TLB).
* A fault service blocks the CPU; there is no overlap of disk I/O with another process.
* The heap starts at the first page boundary after the data, so where `sbrk` places it depends on the page size.
