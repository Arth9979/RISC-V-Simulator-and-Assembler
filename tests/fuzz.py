#!/usr/bin/env python3
"""Differential fuzzer: random RV32IM programs run on a Python reference model and on rvsim in every
CPU configuration (and optionally under virtual memory with heavy paging, or as concurrent processes).

    python3 tests/fuzz.py                 # 200 programs, seeds 0..199
    python3 tests/fuzz.py -n 500 --seed 1000
    python3 tests/fuzz.py --vm            # also under virtual memory with 2-4 tiny frames
    python3 tests/fuzz.py --multi         # 2-3 programs at once as processes (preemption + paging)
    python3 tests/fuzz.py --keep          # keep failing programs in ./fuzz-failures

Every program ends in a defined state, so any register / memory difference is a bug in the
assembler, the simulator, or this reference model.
"""
import argparse
import json
import os
import random
import shutil
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tests"))
from run_tests import build, run  # noqa: E402

M32 = 0xFFFFFFFF
DATA_BASE = 0x10000000
STACK_TOP = 0x7FFFFFDC
DATA_WORDS = 40          # words of data memory the programs touch
STACK_WORDS = 20         # words below the stack top the programs touch
WORK_REGS = list(range(3, 16))   # x1 = data base, x2 = sp, x16 = loop counter are reserved
DUMP = ["--dump", "%d:%d" % (DATA_BASE, DATA_WORDS),
        "--dump", "%d:%d" % (STACK_TOP - 4 * (STACK_WORDS - 1), STACK_WORDS)]


def s32(v):
    v &= M32
    return v - (1 << 32) if v & 0x80000000 else v


# ------------------------------------------------------------------ reference model
class Model:
    def __init__(self):
        self.x = [0] * 32
        self.x[2] = STACK_TOP
        self.mem = {}                    # byte address -> byte

    def load(self, addr, size, signed):
        v = 0
        for i in range(size):
            v |= self.mem.get(addr + i, 0) << (8 * i)
        if signed and v & (1 << (8 * size - 1)):
            v -= 1 << (8 * size)
        return v & M32

    def store(self, addr, size, value):
        for i in range(size):
            self.mem[addr + i] = (value >> (8 * i)) & 0xFF

    def write(self, rd, value):
        if rd:
            self.x[rd] = value & M32


def alu(op, a, b):
    sa, sb = s32(a), s32(b)
    if op == "add": return a + b
    if op == "sub": return a - b
    if op == "and": return a & b
    if op == "or": return a | b
    if op == "xor": return a ^ b
    if op == "sll": return a << (b & 31)
    if op == "srl": return a >> (b & 31)
    if op == "sra": return sa >> (b & 31)
    if op == "slt": return 1 if sa < sb else 0
    if op == "sltu": return 1 if a < b else 0
    if op == "mul": return sa * sb
    if op == "mulh": return (sa * sb) >> 32
    if op == "mulhsu": return (sa * b) >> 32
    if op == "mulhu": return (a * b) >> 32
    if op == "div":
        if sb == 0: return M32
        if sa == -(1 << 31) and sb == -1: return sa
        q = abs(sa) // abs(sb)
        return -q if (sa < 0) != (sb < 0) else q
    if op == "divu": return M32 if b == 0 else a // b
    if op == "rem":
        if sb == 0: return a
        if sa == -(1 << 31) and sb == -1: return 0
        r = abs(sa) % abs(sb)
        return -r if sa < 0 else r
    if op == "remu": return a if b == 0 else a % b
    raise ValueError(op)


R_OPS = ["add", "sub", "and", "or", "xor", "sll", "srl", "sra", "slt", "sltu",
         "mul", "mulh", "mulhsu", "mulhu", "div", "divu", "rem", "remu"]
I_OPS = {"addi": "add", "andi": "and", "ori": "or", "xori": "xor", "slti": "slt", "sltiu": "sltu"}
SHIFT_OPS = {"slli": "sll", "srli": "srl", "srai": "sra"}
LOADS = {"lw": (4, True), "lh": (2, True), "lb": (1, True), "lhu": (2, False), "lbu": (1, False)}
STORES = {"sw": 4, "sh": 2, "sb": 1}
BRANCHES = {"beq": lambda a, b: a == b, "bne": lambda a, b: a != b,
            "blt": lambda a, b: s32(a) < s32(b), "bge": lambda a, b: s32(a) >= s32(b),
            "bltu": lambda a, b: a < b, "bgeu": lambda a, b: a >= b}


def execute(program, max_steps=100000):
    """program: list of tuples; labels resolved to instruction indices. Returns the final Model."""
    m = Model()
    pc, steps = 0, 0
    while pc < len(program):
        steps += 1
        if steps > max_steps:
            raise RuntimeError("reference model: runaway program")
        ins = program[pc]
        op = ins[0]
        nxt = pc + 1
        if op in R_OPS:
            m.write(ins[1], alu(op, m.x[ins[2]], m.x[ins[3]]))
        elif op in I_OPS:
            m.write(ins[1], alu(I_OPS[op], m.x[ins[2]], ins[3] & M32))
        elif op in SHIFT_OPS:
            m.write(ins[1], alu(SHIFT_OPS[op], m.x[ins[2]], ins[3]))
        elif op == "lui":
            m.write(ins[1], ins[2] << 12)
        elif op in LOADS:
            size, signed = LOADS[op]
            m.write(ins[1], m.load((m.x[ins[3]] + ins[2]) & M32, size, signed))
        elif op in STORES:
            m.store((m.x[ins[3]] + ins[2]) & M32, STORES[op], m.x[ins[1]])
        elif op in BRANCHES:
            if BRANCHES[op](m.x[ins[1]], m.x[ins[2]]):
                nxt = ins[3]
        elif op == "jal":
            m.write(ins[1], 4 * (pc + 1))
            nxt = ins[2]
        else:
            raise ValueError(op)
        pc = nxt
    return m


# ------------------------------------------------------------------ program generator
def gen_program(rng, stack_bytes):
    """Returns (asm_text, program_tuples)."""
    asm, prog, labels = [".data"] + [".word 0"] * DATA_WORDS + [".text"], [], {}
    pending = []                                    # (index in prog, label name) fixed up at the end

    def emit(text, tup):
        asm.append(text)
        prog.append(tup)

    def label(name):
        asm.append(name + ":")
        labels[name] = len(prog)

    def reg():
        return rng.choice(WORK_REGS)

    def src():
        return rng.choice(WORK_REGS + [0, 0])

    def simple():
        kind = rng.random()
        if kind < 0.38:
            op = rng.choice(R_OPS)
            rd, a, b = reg(), src(), src()
            emit(f"{op} x{rd}, x{a}, x{b}", (op, rd, a, b))
        elif kind < 0.55:
            op = rng.choice(list(I_OPS))
            rd, a, imm = reg(), src(), rng.choice([rng.randint(-2048, 2047), rng.randint(-8, 8), 0, -1, 2047, -2048])
            emit(f"{op} x{rd}, x{a}, {imm}", (op, rd, a, imm))
        elif kind < 0.61:
            op = rng.choice(list(SHIFT_OPS))
            rd, a, sh = reg(), src(), rng.randint(0, 31)
            emit(f"{op} x{rd}, x{a}, {sh}", (op, rd, a, sh))
        elif kind < 0.67:
            rd, imm = reg(), rng.randint(0, 0xFFFFF)
            emit(f"lui x{rd}, {imm}", ("lui", rd, imm))
        else:
            memory_op()

    def memory_op():
        on_stack = rng.random() < 0.3
        ops = list(LOADS) + list(STORES) if (stack_bytes or not on_stack) else ["lw", "sw"]
        op = rng.choice(ops)
        width = LOADS[op][0] if op in LOADS else STORES[op]
        if on_stack:
            base, off = 2, -rng.randrange(0, STACK_WORDS * 4 // width) * width
        else:
            base, off = 1, rng.randrange(0, DATA_WORDS * 4 // width) * width
        r = reg()
        emit(f"{op} x{r}, {off}(x{base})", (op, r, off, base))

    emit("lui x1, 0x10000", ("lui", 1, 0x10000))   # data base pointer
    for r in WORK_REGS[:6]:                         # give the work registers interesting values
        imm = rng.choice([rng.randint(-2048, 2047), 1, -1, 7, 100])
        emit(f"addi x{r}, x0, {imm}", ("addi", r, 0, imm))

    n_labels = 0
    for _ in range(rng.randint(6, 14)):
        pick = rng.random()
        if pick < 0.55:
            for _ in range(rng.randint(1, 4)):
                simple()
        elif pick < 0.80:                           # forward branch over a few instructions
            op = rng.choice(list(BRANCHES))
            a, b = src(), src()
            name = f"L{n_labels}"; n_labels += 1
            emit(f"{op} x{a}, x{b}, {name}", (op, a, b, None))
            pending.append((len(prog) - 1, name))
            for _ in range(rng.randint(1, 3)):
                simple()
            label(name)
        elif pick < 0.92:                           # bounded backward loop on x16
            name = f"L{n_labels}"; n_labels += 1
            count = rng.randint(2, 6)
            emit(f"addi x16, x0, {count}", ("addi", 16, 0, count))
            label(name)
            for _ in range(rng.randint(1, 4)):
                simple()
            emit("addi x16, x16, -1", ("addi", 16, 16, -1))
            emit(f"bne x16, x0, {name}", ("bne", 16, 0, labels[name]))
        else:                                       # jal over a block
            name = f"L{n_labels}"; n_labels += 1
            rd = reg()
            emit(f"jal x{rd}, {name}", ("jal", rd, None))
            pending.append((len(prog) - 1, name))
            simple()
            label(name)
        simple()

    for index, name in pending:
        tup = list(prog[index])
        tup[-1] = labels[name]
        prog[index] = tuple(tup)
    return "\n".join(asm) + "\n", prog


# ------------------------------------------------------------------ comparing
def expected_state(model):
    regs = {i: model.x[i] for i in range(32)}
    mem = {DATA_BASE + 4 * i: model.load(DATA_BASE + 4 * i, 4, False) for i in range(DATA_WORDS)}
    mem.update({STACK_TOP - 4 * i: model.load(STACK_TOP - 4 * i, 4, False) for i in range(STACK_WORDS)})
    return regs, mem


def actual_state(proc):
    mem = {}
    for rng in proc["memory"]:
        for i, w in enumerate(rng["words"]):
            mem[rng["base"] + 4 * i] = w
    return {i: v for i, v in enumerate(proc["registers"])}, mem


def diff(expected, got):
    out = []
    for e, g, kind in zip(expected, got, ("x", "mem")):
        for k in sorted(e):
            if g.get(k) != e[k]:
                label = "x%d" % k if kind == "x" else "[0x%x]" % k
                out.append("%s: got %s, want 0x%x" % (label, "missing" if k not in g else "0x%x" % g[k], e[k]))
    return out


MODES = {
    "fwd": [],
    "nofwd": ["--no-forwarding"],
    "static-bp": ["--predictor", "static"],
    "gshare-ras": ["--predictor", "gshare", "--history", "3", "--ras", "2"],
    "bare": ["--bare"],                                                          # machine mode changes nothing
    "bare-single": ["--bare", "--single-cycle"],                                 # for a program that never traps
    "single": ["--single-cycle"],
    "cache-wb": ["--cache", "64:8:2"],                                         # tiny caches: results must not change
    "cache-wt-fifo-1way": ["--cache", "32:4:1", "--write-through", "--cache-policy", "fifo", "--single-cycle"],
}
VM_MODES = {
    "vm-lru-2": ["--vm", "--frames", "2", "--page-size", "64", "--policy", "lru", "--tlb", "2"],
    "vm-fifo-3": ["--vm", "--frames", "3", "--page-size", "64", "--policy", "fifo", "--tlb", "3", "--tlb-policy", "fifo"],
    "vm-clock-3": ["--vm", "--frames", "3", "--page-size", "128", "--policy", "clock", "--tlb", "0"],
    "vm-clock-2": ["--vm", "--frames", "2", "--page-size", "64", "--policy", "clock", "--tlb", "1"],
    "vm-lru-2-gshare-ras": ["--vm", "--frames", "2", "--page-size", "64", "--policy", "lru", "--predictor", "gshare", "--ras", "1"],
    "vm-opt-2": ["--vm", "--frames", "2", "--page-size", "64", "--policy", "opt", "--tlb", "4"],
    "vm-lru-4-nofwd": ["--vm", "--frames", "4", "--page-size", "256", "--policy", "lru", "--no-forwarding"],
    "vm-single-lru-2": ["--vm", "--single-cycle", "--frames", "2", "--page-size", "64", "--policy", "lru", "--tlb", "2"],
    "vm-single-opt-2": ["--vm", "--single-cycle", "--frames", "2", "--page-size", "64", "--policy", "opt"],
    "vm-cache-2": ["--vm", "--frames", "2", "--page-size", "64", "--policy", "lru", "--cache", "128:16:2"],
}
MULTI_MODES = {
    "mp-lru-q3": ["--vm", "--frames", "4", "--page-size", "64", "--policy", "lru", "--quantum", "3", "--tlb", "2"],
    "mp-clock-q11": ["--vm", "--frames", "3", "--page-size", "64", "--policy", "clock", "--quantum", "11", "--tlb", "2", "--tlb-flush"],
    "mp-opt-q5": ["--vm", "--frames", "5", "--page-size", "128", "--policy", "opt", "--quantum", "5", "--tlb", "3"],
    "mp-fifo-q50-nofwd": ["--vm", "--frames", "3", "--page-size", "64", "--policy", "fifo", "--quantum", "50", "--no-forwarding"],
    "mp-single-lru-q4": ["--vm", "--single-cycle", "--frames", "4", "--page-size", "64", "--policy", "lru", "--quantum", "4"],
    "mp-ideal-q7": ["--quantum", "7"],
    "mp-cache-q9": ["--vm", "--frames", "4", "--page-size", "64", "--quantum", "9", "--cache", "64:8:2"],
    "mp-fcfs": ["--vm", "--frames", "4", "--page-size", "64", "--sched", "fcfs"],
    "mp-priority-q6": ["--vm", "--frames", "3", "--page-size", "64", "--sched", "priority", "--quantum", "6", "--nice", "2:-3"],
    "mp-cfs-q20": ["--vm", "--frames", "4", "--page-size", "64", "--sched", "cfs", "--quantum", "20", "--nice", "1:5", "--nice", "3:-7"],
    "mp-single-cfs-q8": ["--single-cycle", "--sched", "cfs", "--quantum", "8", "--nice", "2:2"],
    "mp-mlfq-q4": ["--vm", "--frames", "4", "--page-size", "64", "--sched", "mlfq", "--quantum", "4"],
    "mp-eevdf-q10": ["--vm", "--frames", "3", "--page-size", "64", "--sched", "eevdf", "--quantum", "10", "--nice", "1:-4", "--nice", "2:6"],
    "mp-single-eevdf-q3": ["--single-cycle", "--sched", "eevdf", "--quantum", "3"],
}


def run_sim(sim, sources, flags, scratch):
    out = tempfile.mktemp(suffix=".json", dir=scratch)
    r = run([sim, "-q", "--json", out, "--max-cycles", "3000000"] + DUMP + flags + sources, timeout=120)
    if r.returncode != 0 or not os.path.exists(out):
        return None, "rvsim exit code %d: %s" % (r.returncode, (r.stdout + r.stderr)[-200:])
    state = json.load(open(out))
    bad = [p for p in state["processes"] if p.get("reason") != "exit"]
    if bad:
        return None, "pid %d ended with %r" % (bad[0]["pid"], bad[0].get("reason"))
    return state, None


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-n", type=int, default=200, help="number of programs")
    ap.add_argument("--seed", type=int, default=0, help="first seed")
    ap.add_argument("--stack-bytes", action="store_true", help="mix byte/halfword and word accesses on the stack")
    ap.add_argument("--keep", action="store_true", help="save failing programs to ./fuzz-failures")
    ap.add_argument("--vm", action="store_true", help="also run every program under virtual memory with heavy paging")
    ap.add_argument("--multi", action="store_true", help="run 2-3 random programs concurrently as processes")
    args = ap.parse_args()

    scratch = tempfile.mkdtemp(prefix="riscv-fuzz-")
    failures = {}
    modes = MULTI_MODES if args.multi else dict(MODES, **(VM_MODES if args.vm else {}))
    try:
        _, sim, _ = build(os.path.join(scratch, "build"))
        for seed in range(args.seed, args.seed + args.n):
            nproc = (2 + seed % 2) if args.multi else 1
            sources, expected = [], []
            for k in range(nproc):
                text, prog = gen_program(random.Random(seed * 31 + k * 7919 if args.multi else seed), args.stack_bytes)
                src = os.path.join(scratch, "p%d_%d.asm" % (seed, k))
                open(src, "w").write(text)
                sources.append(src)
                expected.append(expected_state(execute(prog)))
            for mode, flags in modes.items():
                state, err = run_sim(sim, sources, flags, scratch)
                problems = [err] if err else []
                if state:
                    for k in range(nproc):
                        problems += ["pid %d %s" % (k + 1, d) for d in diff(expected[k], actual_state(state["processes"][k]))]
                if problems:
                    failures.setdefault(seed, {})[mode] = problems
            if args.keep and seed in failures:
                os.makedirs("fuzz-failures", exist_ok=True)
                for src in sources:
                    shutil.copy(src, os.path.join("fuzz-failures", "seed%d_%s" % (seed, os.path.basename(src))))
    finally:
        shutil.rmtree(scratch, ignore_errors=True)

    by_mode = {}
    for seed, ms in failures.items():
        for mode in ms:
            by_mode.setdefault(mode, []).append(seed)
    print("%d %s, %d with at least one mismatch" % (args.n, "multi-process runs" if args.multi else "programs", len(failures)))
    for mode in modes:
        if mode in by_mode:
            print("  %-18s fails on %d, e.g. seeds %s" % (mode, len(by_mode[mode]), by_mode[mode][:6]))
    for seed in sorted(failures)[:4]:
        for mode, problems in failures[seed].items():
            print("  seed %d [%s]: %s" % (seed, mode, "; ".join(problems[:4])))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
