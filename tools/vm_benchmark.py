#!/usr/bin/env python3
"""Page-replacement benchmarks driven by real RISC-V programs.

Generates a memory-access workload as an assembly program (it allocates an array with sbrk and touches it
in a chosen pattern), runs it through the simulator's virtual memory for every policy and frame count, and
prints a comparison. Every run of a workload must produce the same checksum: replacement must never change
what a program computes.

    python3 tools/vm_benchmark.py                                   # all patterns, default sizes
    python3 tools/vm_benchmark.py --pattern hotset --frames 4,8,16 --pages 32
    python3 tools/vm_benchmark.py --no-pipeline --csv > results.csv
    python3 tools/vm_benchmark.py --markdown report.md

Patterns:  seq (sweep the array), stride (one word per page, cyclic), random, hotset (80% of accesses go to
the first fifth of the array).  For the CPU-free version with larger traces use `vmsim --compare`.
"""
import argparse
import os
import re
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tests"))
from run_tests import build  # noqa: E402

POLICIES = ["fifo", "lru", "clock", "opt"]
PATTERNS = ["seq", "stride", "random", "hotset"]


def li(reg, value):
    """Load a 32-bit constant with the instructions the assembler supports."""
    value &= 0xFFFFFFFF
    if value < 0x800 or value >= 0xFFFFF800:
        return ["addi %s, zero, %d" % (reg, value if value < 0x800 else value - (1 << 32))]
    low = value & 0xFFF
    if low >= 0x800:
        low -= 0x1000
    upper = ((value - low) >> 12) & 0xFFFFF
    out = ["lui %s, %d" % (reg, upper)]
    if low:
        out.append("addi %s, %s, %d" % (reg, reg, low))
    return out


def generate(pattern, pages, page_size, accesses, seed=12345):
    size = pages * page_size
    words = size // 4
    asm = [".text"]
    asm += li("a0", size) + ["addi a7, zero, 9", "ecall", "add s0, a0, zero"]          # s0 = array base (sbrk)
    asm += li("s1", words) + li("s2", 1103515245) + li("s3", 12345) + li("s4", seed) + li("s5", accesses)
    asm += ["addi s6, zero, 0", "addi s7, zero, 0", "addi t6, zero, 8", "addi s8, zero, 0"]
    asm += li("s9", page_size) + li("s10", size) + li("s11", max(1, words // 5))
    asm += ["loop:"]
    if pattern == "seq":
        asm += ["add t0, s8, zero", "addi s8, s8, 4", "blt s8, s10, nowrap", "addi s8, zero, 0", "nowrap:"]
    elif pattern == "stride":
        asm += ["mul t0, s6, s9", "rem t0, t0, s10"]
    elif pattern == "random":
        asm += ["mul s4, s4, s2", "add s4, s4, s3", "srl t0, s4, t6", "rem t0, t0, s1", "add t0, t0, t0", "add t0, t0, t0"]
    elif pattern == "hotset":
        asm += ["mul s4, s4, s2", "add s4, s4, s3", "addi t5, zero, 16", "srl t3, s4, t5", "addi t5, zero, 5",
                "rem t3, t3, t5", "srl t0, s4, t6", "bne t3, zero, hot", "rem t0, t0, s1", "jal zero, scaled",
                "hot:", "rem t0, t0, s11", "scaled:", "add t0, t0, t0", "add t0, t0, t0"]
    asm += ["add t1, s0, t0", "lw t2, 0(t1)", "add s7, s7, t2", "addi t2, t2, 1", "sw t2, 0(t1)",
            "addi s6, s6, 1", "blt s6, s5, loop",
            "add a0, s7, s6", "addi a7, zero, 17", "ecall"]                              # exit code = checksum
    return "\n".join(asm) + "\n"


def run(cmd, cwd):
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=600)


def parse(workdir):
    vm = {}
    for line in open(os.path.join(workdir, "vm_stats.out")):
        k, _, v = line.rstrip("\n").partition(": ")
        vm[k] = v
    cpu = {}
    for line in open(os.path.join(workdir, "stats.out")):
        m = re.match(r"([^:]+): (\d+(?:\.\d+)?)\s*$", line)
        if m:
            cpu[m.group(1)] = float(m.group(2))
    state = vm.get("P1 State", "")
    m = re.search(r"code (-?\d+)", state)
    return vm, cpu, int(m.group(1)) if m else None


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pattern", default="all", help="seq, stride, random, hotset or all")
    ap.add_argument("--pages", type=int, default=24, help="array size in pages")
    ap.add_argument("--page-size", type=int, default=256)
    ap.add_argument("--accesses", type=int, default=3000)
    ap.add_argument("--frames", default="4,8,12,16")
    ap.add_argument("--tlb", type=int, default=8)
    ap.add_argument("--policies", default=",".join(POLICIES))
    ap.add_argument("--no-pipeline", action="store_true", help="use the non-pipelined model")
    ap.add_argument("--csv", action="store_true")
    ap.add_argument("--markdown", metavar="FILE", help="also write a Markdown report")
    args = ap.parse_args()

    scratch = tempfile.mkdtemp(prefix="vm-bench-")
    asm_bin, sim = build(scratch)
    patterns = PATTERNS if args.pattern == "all" else args.pattern.split(",")
    frames = [int(f) for f in args.frames.split(",")]
    policies = args.policies.split(",")
    rows, md = [], []
    for pattern in patterns:
        src = os.path.join(scratch, pattern + ".asm")
        mc = os.path.join(scratch, pattern + ".mc")
        open(src, "w").write(generate(pattern, args.pages, args.page_size, args.accesses))
        r = run([asm_bin, src, mc], scratch)
        if r.returncode:
            sys.exit("assembler failed: " + r.stderr)
        checksums = set()
        for nframes in frames:
            for policy in policies:
                work = tempfile.mkdtemp(dir=scratch)
                cmd = [sim, "--vm", "--vm-frames", str(nframes), "--vm-page-size", str(args.page_size), "--vm-policy", policy,
                       "--vm-tlb", str(args.tlb), "--input", mc] + (["--no-pipeline"] if args.no_pipeline else [])
                res = run(cmd, work)
                if res.returncode:
                    sys.exit("simulator failed:\n" + res.stdout[-400:] + res.stderr)
                vm, cpu, code = parse(work)
                checksums.add(code)
                rows.append(dict(pattern=pattern, frames=nframes, policy=policy, refs=int(vm["Total Memory Accesses"]),
                                 faults=int(vm["Page Faults"]), fault_rate=vm["Page Fault Rate"],
                                 evictions=int(vm["Page Evictions"]), writebacks=int(vm["Dirty Page Writebacks"]),
                                 tlb_hit=vm["TLB Hit Rate"], cycles=int(cpu.get("Total Cycles", 0)), cpi=cpu.get("CPI", 0)))
        if len(checksums) != 1:
            sys.exit("BUG: %s produced different results under different policies: %s" % (pattern, checksums))

    cols = ["pattern", "frames", "policy", "faults", "fault_rate", "evictions", "writebacks", "tlb_hit", "cycles", "cpi"]
    if args.csv:
        print(",".join(cols))
        for r in rows:
            print(",".join(str(r[c]) for c in cols))
    else:
        print("%d-page array (%d B pages), %d accesses, %d-entry TLB, %s model; all runs gave identical results\n"
              % (args.pages, args.page_size, args.accesses, args.tlb, "non-pipelined" if args.no_pipeline else "pipelined"))
        print("%-8s %-7s %-7s %-8s %-11s %-10s %-11s %-9s %-10s %s" % ("pattern", "frames", "policy", "faults", "fault rate",
                                                                        "evictions", "writebacks", "TLB hit", "cycles", "CPI"))
        last = None
        for r in rows:
            if last and (r["pattern"], r["frames"]) != last:
                print()
            last = (r["pattern"], r["frames"])
            print("%-8s %-7d %-7s %-8d %-11s %-10d %-11d %-9s %-10d %.2f" % (r["pattern"], r["frames"], r["policy"], r["faults"],
                                                                              r["fault_rate"], r["evictions"], r["writebacks"],
                                                                              r["tlb_hit"], r["cycles"], r["cpi"]))
    if args.markdown:
        with open(args.markdown, "w") as f:
            f.write("# Page replacement benchmark\n\n%d-page array, %d-byte pages, %d accesses, %d-entry TLB, %s model.\n\n"
                    % (args.pages, args.page_size, args.accesses, args.tlb, "non-pipelined" if args.no_pipeline else "pipelined"))
            f.write("| " + " | ".join(cols) + " |\n|" + "---|" * len(cols) + "\n")
            for r in rows:
                f.write("| " + " | ".join(str(r[c]) for c in cols) + " |\n")
        print("\nreport written to " + args.markdown)


if __name__ == "__main__":
    main()
