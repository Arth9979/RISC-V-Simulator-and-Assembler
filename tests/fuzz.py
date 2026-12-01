#!/usr/bin/env python3
"""Differential fuzzer: random programs run on a Python RV32IM reference model and on the simulator
in all three modes (pipelined + forwarding, pipelined without forwarding, non-pipelined).

    python3 tests/fuzz.py                 # 200 programs, seeds 0..199
    python3 tests/fuzz.py -n 500 --seed 1000
    python3 tests/fuzz.py --stack-bytes   # also mix byte and word accesses on the stack
    python3 tests/fuzz.py --keep          # keep failing programs in ./fuzz-failures

Every program ends in a defined state, so any register / memory difference is a bug in the
assembler, the simulator, or this reference model.
"""
import argparse
import os
import random
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tests"))
from run_tests import build, MODES, run  # noqa: E402

M32 = 0xFFFFFFFF
DATA_BASE = 0x10000000
STACK_TOP = 0x7FFFFFDC
DATA_WORDS = 40          # words of data memory the programs touch (the simulator dumps the first 50)
STACK_WORDS = 20         # words below the stack top the programs touch (the simulator dumps 50)
WORK_REGS = list(range(3, 16))   # x1 = data base, x2 = sp, x16 = loop counter, x17 = scratch are reserved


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
    if op == "mul": return sa * sb
    if op == "div":
        if sb == 0: return M32
        if sa == -(1 << 31) and sb == -1: return sa
        q = abs(sa) // abs(sb)
        return -q if (sa < 0) != (sb < 0) else q
    if op == "rem":
        if sb == 0: return a
        if sa == -(1 << 31) and sb == -1: return 0
        r = abs(sa) % abs(sb)
        return -r if sa < 0 else r
    raise ValueError(op)


R_OPS = ["add", "sub", "and", "or", "xor", "sll", "srl", "sra", "slt", "mul", "div", "rem"]
I_OPS = {"addi": "add", "andi": "and", "ori": "or"}
BRANCHES = {"beq": lambda a, b: a == b, "bne": lambda a, b: a != b,
            "blt": lambda a, b: s32(a) < s32(b), "bge": lambda a, b: s32(a) >= s32(b)}


def execute(program, max_steps=100000, trace=None):
    """program: list of tuples; labels resolved to instruction indices. Returns the final Model."""
    m = Model()
    pc, steps = 0, 0
    while pc < len(program):
        steps += 1
        if steps > max_steps:
            raise RuntimeError("reference model: runaway program")
        ins = program[pc]
        op = ins[0]
        if trace is not None:
            trace.append(4 * pc)
        nxt = pc + 1
        if op in R_OPS:
            m.write(ins[1], alu(op, m.x[ins[2]], m.x[ins[3]]))
        elif op in I_OPS:
            m.write(ins[1], alu(I_OPS[op], m.x[ins[2]], ins[3] & M32))
        elif op == "lui":
            m.write(ins[1], ins[2] << 12)
        elif op in ("lw", "lh", "lb", "ld"):
            size = {"lw": 4, "lh": 2, "lb": 1, "ld": 4}[op]
            m.write(ins[1], m.load((m.x[ins[3]] + ins[2]) & M32, size, True))
        elif op in ("sw", "sh", "sb", "sd"):
            size = {"sw": 4, "sh": 2, "sb": 1, "sd": 4}[op]
            m.store((m.x[ins[3]] + ins[2]) & M32, size, m.x[ins[1]])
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
        if kind < 0.40:
            op = rng.choice(R_OPS)
            rd, a, b = reg(), src(), src()
            emit(f"{op} x{rd}, x{a}, x{b}", (op, rd, a, b))
        elif kind < 0.60:
            op = rng.choice(list(I_OPS))
            rd, a, imm = reg(), src(), rng.choice([rng.randint(-2048, 2047), rng.randint(-8, 8), 0, -1, 2047, -2048])
            emit(f"{op} x{rd}, x{a}, {imm}", (op, rd, a, imm))
        elif kind < 0.67:
            rd, imm = reg(), rng.randint(0, 0xFFFFF)
            emit(f"lui x{rd}, {imm}", ("lui", rd, imm))
        else:
            memory_op()

    def memory_op():
        on_stack = rng.random() < 0.3
        if on_stack:
            base = 2
            if stack_bytes:
                op = rng.choice(["lw", "sw", "lh", "sh", "lb", "sb", "ld", "sd"])
            else:
                op = rng.choice(["lw", "sw", "ld", "sd"])
            width = {"lw": 4, "sw": 4, "lh": 2, "sh": 2, "lb": 1, "sb": 1, "ld": 4, "sd": 4}[op]
            off = -rng.randrange(0, STACK_WORDS * 4 // width) * width
        else:
            base = 1
            op = rng.choice(["lw", "sw", "lh", "sh", "lb", "sb", "ld", "sd"])
            width = {"lw": 4, "sw": 4, "lh": 2, "sh": 2, "lb": 1, "sb": 1, "ld": 4, "sd": 4}[op]
            off = rng.randrange(0, DATA_WORDS * 4 // width) * width
        r = reg()
        emit(f"{op} x{r}, {off}(x{base})", (op, r, off, base))

    # fixed prologue: data base pointer
    emit("lui x1, 0x10000", ("lui", 1, 0x10000))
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
            emit(f"addi x16, x0, {rng.randint(2, 6)}", ("addi", 16, 0, 0))
            prog[-1] = ("addi", 16, 0, int(asm[-1].split(",")[-1]))
            label(name)
            for _ in range(rng.randint(1, 4)):
                simple()
            emit("addi x16, x16, -1", ("addi", 16, 16, -1))
            emit(f"bne x16, x0, {name}", ("bne", 16, 0, labels[name]))
        else:                                       # jal over a block
            name = f"L{n_labels}"; n_labels += 1
            emit(f"jal x{reg()}, {name}", ("jal", 0, None))
            prog[-1] = ("jal", int(asm[-1].split()[1].strip(",x")), None)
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
def read_regs(path):
    regs = {}
    for line in open(path):
        m = re.match(r"x(\d+) - (\d+)", line)
        if m:
            regs[int(m.group(1))] = int(m.group(2)) & M32
    return regs


def read_words(path):
    words = {}
    for line in open(path):
        m = re.match(r"Addr 0x([0-9a-f]+): 0x([0-9a-f]+)", line)
        if m:
            words[int(m.group(1), 16)] = int(m.group(2), 16) & M32
    return words


def expected_state(model):
    regs = {i: model.x[i] for i in range(32)}
    data = {DATA_BASE + 4 * i: model.load(DATA_BASE + 4 * i, 4, False) for i in range(DATA_WORDS)}
    stack = {STACK_TOP - 4 * i: model.load(STACK_TOP - 4 * i, 4, False) for i in range(STACK_WORDS)}
    return regs, data, stack


VM_MODES = {
    "vm-lru-2": ["--vm", "--vm-frames", "2", "--vm-page-size", "64", "--vm-policy", "lru", "--vm-tlb", "2"],
    "vm-fifo-3": ["--vm", "--vm-frames", "3", "--vm-page-size", "64", "--vm-policy", "fifo", "--vm-tlb", "3", "--vm-tlb-policy", "fifo"],
    "vm-clock-3": ["--vm", "--vm-frames", "3", "--vm-page-size", "128", "--vm-policy", "clock", "--vm-tlb", "0"],
    "vm-clock-2": ["--vm", "--vm-frames", "2", "--vm-page-size", "64", "--vm-policy", "clock", "--vm-tlb", "1"],
    "vm-opt-2": ["--vm", "--vm-frames", "2", "--vm-page-size", "64", "--vm-policy", "opt", "--vm-tlb", "4"],
    "vm-lru-4-nofwd": ["--vm", "--vm-frames", "4", "--vm-page-size", "256", "--vm-policy", "lru", "--no-forwarding"],
    "vm-np-lru-2": ["--vm", "--no-pipeline", "--vm-frames", "2", "--vm-page-size", "64", "--vm-policy", "lru", "--vm-tlb", "2"],
    "vm-np-clock-3": ["--vm", "--no-pipeline", "--vm-frames", "3", "--vm-page-size", "128", "--vm-policy", "clock"],
    "vm-np-opt-2": ["--vm", "--no-pipeline", "--vm-frames", "2", "--vm-page-size", "64", "--vm-policy", "opt"],
}
for _flags in VM_MODES.values():
    _flags += ["--vm-max-cycles", "3000000"]      # a livelock must fail fast
ALL_MODES = dict(MODES)
ALL_MODES.update(VM_MODES)


def run_sim(sim, mc, mode, scratch):
    workdir = tempfile.mkdtemp(dir=scratch)
    r = run([sim, "--input", mc] + ALL_MODES[mode], workdir, timeout=60)
    if r.returncode != 0:
        return None, "exit code %d (%s)" % (r.returncode, "crash" if r.returncode < 0 else "error")
    text = r.stdout + r.stderr
    if "cycle limit" in text:
        return None, "hit the cycle limit"
    return (read_regs(os.path.join(workdir, "register.mem")),
            read_words(os.path.join(workdir, "D_Memory.mem")),
            read_words(os.path.join(workdir, "stack_mem.mem"))), None


def diff(expected, got):
    out = []
    for name, e, g in zip(("reg", "data", "stack"), expected, got):
        for k in sorted(e):
            if g.get(k) != e[k]:
                label = "x%d" % k if name == "reg" else "[0x%x]" % k
                out.append("%s %s: got %s, want 0x%x" % (name, label, "missing" if k not in g else "0x%x" % g[k], e[k]))
    return out


MULTI_MODES = {
    "mp-lru-q3": ["--vm-frames", "4", "--vm-page-size", "64", "--vm-policy", "lru", "--vm-quantum", "3", "--vm-tlb", "2"],
    "mp-clock-q11": ["--vm-frames", "3", "--vm-page-size", "64", "--vm-policy", "clock", "--vm-quantum", "11", "--vm-tlb", "2", "--vm-tlb-flush"],
    "mp-opt-q5": ["--vm-frames", "5", "--vm-page-size", "128", "--vm-policy", "opt", "--vm-quantum", "5", "--vm-tlb", "3"],
    "mp-fifo-q50-nofwd": ["--vm-frames", "3", "--vm-page-size", "64", "--vm-policy", "fifo", "--vm-quantum", "50", "--no-forwarding"],
    "mp-np-lru-q4": ["--no-pipeline", "--vm-frames", "4", "--vm-page-size", "64", "--vm-policy", "lru", "--vm-quantum", "4", "--vm-tlb", "2"],
    "mp-np-opt-q9": ["--no-pipeline", "--vm-frames", "3", "--vm-page-size", "64", "--vm-policy", "opt", "--vm-quantum", "9"],
}


def run_multi(asm_bin, sim, scratch, seed, nproc, mode, stack_bytes):
    """nproc independent random programs run concurrently as processes; each must match its own oracle."""
    mcs, expected = [], []
    for k in range(nproc):
        text, prog = gen_program(random.Random(seed * 31 + k * 7919), stack_bytes)
        src = os.path.join(scratch, "m%d_%d.asm" % (seed, k))
        mc = src[:-4] + ".mc"
        open(src, "w").write(text)
        r = run([asm_bin, src, mc], scratch)
        if r.returncode != 0:
            return ["assembler: " + r.stderr.strip()]
        mcs += ["--input", mc]
        expected.append(expected_state(execute(prog)))
    workdir = tempfile.mkdtemp(dir=scratch)
    r = run([sim, "--vm", "--vm-max-cycles", "5000000"] + MULTI_MODES[mode] + mcs, workdir, timeout=120)
    if r.returncode != 0 or "cycle limit" in r.stdout + r.stderr:
        return ["simulator failed (rc=%d) %s" % (r.returncode, (r.stdout + r.stderr)[-200:])]
    problems = []
    for k in range(nproc):
        got = (read_regs(os.path.join(workdir, "register_p%d.mem" % (k + 1))),
               read_words(os.path.join(workdir, "D_Memory_p%d.mem" % (k + 1))),
               read_words(os.path.join(workdir, "stack_mem_p%d.mem" % (k + 1))))
        problems += ["pid %d %s" % (k + 1, d) for d in diff(expected[k], got)]
    return problems


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-n", type=int, default=200, help="number of programs")
    ap.add_argument("--seed", type=int, default=0, help="first seed")
    ap.add_argument("--stack-bytes", action="store_true", help="mix byte/halfword and word accesses on the stack")
    ap.add_argument("--keep", action="store_true", help="save failing programs to ./fuzz-failures")
    ap.add_argument("--vm", action="store_true", help="also run every program under virtual memory with heavy paging")
    ap.add_argument("--vm-only", action="store_true", help="only the virtual memory configurations")
    ap.add_argument("--multi", action="store_true", help="run 2-3 random programs concurrently as processes (preemption + paging)")
    args = ap.parse_args()

    scratch = tempfile.mkdtemp(prefix="riscv-fuzz-")
    failures = {}
    try:
        asm_bin, sim = build(scratch)
        if args.multi:
            for seed in range(args.seed, args.seed + args.n):
                for mode in MULTI_MODES:
                    problems = run_multi(asm_bin, sim, scratch, seed, 2 + seed % 2, mode, args.stack_bytes)
                    if problems:
                        failures.setdefault(seed, {})[mode] = problems
            by_mode = {}
            for seed, modes in failures.items():
                for mode in modes:
                    by_mode.setdefault(mode, []).append(seed)
            print("%d multi-process runs per configuration, %d seeds with a mismatch" % (args.n, len(failures)))
            for mode in MULTI_MODES:
                if mode in by_mode:
                    print("  %-18s fails on seeds %s" % (mode, by_mode[mode][:8]))
            for seed in sorted(failures)[:3]:
                for mode, problems in failures[seed].items():
                    print("  seed %d [%s]: %s" % (seed, mode, "; ".join(problems[:3])))
            return 1 if failures else 0
        for seed in range(args.seed, args.seed + args.n):
            rng = random.Random(seed)
            text, prog = gen_program(rng, args.stack_bytes)
            src = os.path.join(scratch, "p%d.asm" % seed)
            mc = os.path.join(scratch, "p%d.mc" % seed)
            open(src, "w").write(text)
            r = run([asm_bin, src, mc], scratch)
            if r.returncode != 0:
                failures[seed] = {"assembler": [r.stderr.strip() or r.stdout.strip()]}
                continue
            expected = expected_state(execute(prog))
            modes = (list(VM_MODES) if args.vm_only else list(MODES) + (list(VM_MODES) if args.vm else []))
            for mode in modes:
                got, err = run_sim(sim, mc, mode, scratch)
                problems = [err] if err else diff(expected, got)
                if problems:
                    failures.setdefault(seed, {})[mode] = problems
            if args.keep and seed in failures:
                os.makedirs("fuzz-failures", exist_ok=True)
                shutil.copy(src, "fuzz-failures/seed%d.asm" % seed)
    finally:
        shutil.rmtree(scratch, ignore_errors=True)

    by_mode = {}
    for seed, modes in failures.items():
        for mode in modes:
            by_mode.setdefault(mode, []).append(seed)
    print("%d programs, %d with at least one mismatch" % (args.n, len(failures)))
    for mode in list(ALL_MODES) + ["assembler"]:
        if mode in by_mode:
            print("  %-9s fails on %d programs, e.g. seeds %s" % (mode, len(by_mode[mode]), by_mode[mode][:6]))
    for seed in sorted(failures)[:4]:
        for mode, problems in failures[seed].items():
            print("  seed %d [%s]: %s" % (seed, mode, "; ".join(problems[:4])))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
