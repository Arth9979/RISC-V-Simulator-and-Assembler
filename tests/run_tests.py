#!/usr/bin/env python3
"""Regression tests for the assembler (rvasm) and the simulator (rvsim).

    python3 tests/run_tests.py            # build, then run everything
    python3 tests/run_tests.py -k fwd     # only tests whose name contains "fwd"
    python3 tests/run_tests.py --keep     # keep the scratch directory for inspection

What is checked:
  * assembler: tests/programs/encodings.asm is compared word for word with an independent reference
    encoder below; bad input (unknown instruction, undefined label, out-of-range value, RV64
    instruction) must fail with a line number; CRLF line endings must not matter.
  * simulator: every tests/programs/*.asm (and the sample .mc programs) runs on the pipeline with and
    without forwarding, with every branch predictor, on the single-cycle CPU, and under virtual
    memory with tiny memories and every replacement policy; the final registers / memory must match
    the "# EXPECT" lines, all modes must retire the same instructions, and forwarding must never be
    slower than no forwarding.
  * pipeline timing: exact cycle counts for hazards, stalls and mispredictions.
  * tests/vm_programs: kills, sbrk, console output, fetch faults, multi-process isolation.

EXPECT syntax (comment lines in a .asm file):
    # EXPECT x3=14 x4=-1 x5=0x10        register values (compared modulo 2**32)
    # EXPECT mem[0x10000008]=7          data-memory word
    # CONSOLE text                      what the program prints
    # KILLED text                       the process must be killed with a reason containing text
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROGRAMS = os.path.join(ROOT, "tests", "programs")
VM_PROGRAMS = os.path.join(ROOT, "tests", "vm_programs")
SAMPLES_DIR = os.path.join(ROOT, "examples")
DATA_BASE = 0x10000000
M32 = 0xFFFFFFFF
EXE = ".exe" if os.name == "nt" else ""

MODES = {
    "fwd": [],
    "nofwd": ["--no-forwarding"],
    "static-bp": ["--predictor", "static"],
    "1bit-bp": ["--predictor", "1bit"],
    "single": ["--single-cycle"],
}
VM_MODES = {
    "vm-lru": ["--vm", "--frames", "3", "--page-size", "64", "--policy", "lru", "--tlb", "2"],
    "vm-clock": ["--vm", "--frames", "2", "--page-size", "64", "--policy", "clock", "--tlb", "0"],
    "vm-opt": ["--vm", "--frames", "3", "--page-size", "128", "--policy", "opt", "--tlb", "4"],
    "vm-fifo-nofwd": ["--vm", "--frames", "4", "--page-size", "256", "--policy", "fifo", "--no-forwarding"],
    "vm-single-lru": ["--vm", "--single-cycle", "--frames", "3", "--page-size", "64", "--policy", "lru", "--tlb", "2"],
    "vm-single-opt": ["--vm", "--single-cycle", "--frames", "2", "--page-size", "64", "--policy", "opt", "--tlb", "0"],
}
ALL_MODES = dict(MODES)
ALL_MODES.update(VM_MODES)

SAMPLES = {
    "sample_bubblesort": ({}, {DATA_BASE + 4 * i: i + 1 for i in range(10)}),
    "sample_fib": ({10: 55}, {}),
    "sample_factorial": ({10: 720}, {}),
}


# --------------------------------------------------------------------------- reference encoder
R_OPS = {  # name: (funct7, funct3)
    "add": (0x00, 0), "sub": (0x20, 0), "sll": (0x00, 1), "slt": (0x00, 2), "sltu": (0x00, 3), "xor": (0x00, 4),
    "srl": (0x00, 5), "sra": (0x20, 5), "or": (0x00, 6), "and": (0x00, 7),
    "mul": (0x01, 0), "mulh": (0x01, 1), "mulhsu": (0x01, 2), "mulhu": (0x01, 3),
    "div": (0x01, 4), "divu": (0x01, 5), "rem": (0x01, 6), "remu": (0x01, 7),
}
I_OPS = {"addi": 0, "slti": 2, "sltiu": 3, "xori": 4, "ori": 6, "andi": 7}
SHIFT_OPS = {"slli": (0x00, 1), "srli": (0x00, 5), "srai": (0x20, 5)}
LOAD_OPS = {"lb": 0, "lh": 1, "lw": 2, "lbu": 4, "lhu": 5}
STORE_OPS = {"sb": 0, "sh": 1, "sw": 2}
BRANCH_OPS = {"beq": 0, "bne": 1, "blt": 4, "bge": 5, "bltu": 6, "bgeu": 7}


def num(tok):
    return int(tok, 16) if tok.lower().lstrip("-").startswith("0x") else int(tok)


def reg(tok):
    assert re.fullmatch(r"x\d+", tok) and int(tok[1:]) < 32, tok
    return int(tok[1:])


def reference_encode(path):
    """Assemble `path` (real instructions with xN registers only) with plain integer arithmetic."""
    insts, labels = [], {}
    in_text = False
    for raw in open(path):
        line = raw.split("#")[0].strip()
        if not line:
            continue
        if line == ".text":
            in_text = True
            continue
        if line == ".data":
            in_text = False
            continue
        if not in_text:
            continue
        if ":" in line:
            name, line = line.split(":", 1)
            labels[name.strip()] = 4 * len(insts)
            line = line.strip()
            if not line:
                continue
        insts.append([t for t in re.split(r"[\s,()]+", line.strip()) if t])

    words = []
    for index, tok in enumerate(insts):
        pc, op = 4 * index, tok[0]
        if op in R_OPS:
            f7, f3 = R_OPS[op]
            w = f7 << 25 | reg(tok[3]) << 20 | reg(tok[2]) << 15 | f3 << 12 | reg(tok[1]) << 7 | 0x33
        elif op in I_OPS:
            w = (num(tok[3]) & 0xFFF) << 20 | reg(tok[2]) << 15 | I_OPS[op] << 12 | reg(tok[1]) << 7 | 0x13
        elif op in SHIFT_OPS:
            f7, f3 = SHIFT_OPS[op]
            w = f7 << 25 | num(tok[3]) << 20 | reg(tok[2]) << 15 | f3 << 12 | reg(tok[1]) << 7 | 0x13
        elif op in LOAD_OPS:  # lw rd, imm(rs1)
            w = (num(tok[2]) & 0xFFF) << 20 | reg(tok[3]) << 15 | LOAD_OPS[op] << 12 | reg(tok[1]) << 7 | 0x03
        elif op == "jalr":  # jalr rd, rs1, imm   or   jalr rd, imm(rs1)
            rs1, imm = (tok[2], tok[3]) if tok[2].startswith("x") else (tok[3], tok[2])
            w = (num(imm) & 0xFFF) << 20 | reg(rs1) << 15 | reg(tok[1]) << 7 | 0x67
        elif op in STORE_OPS:  # sw rs2, imm(rs1)
            imm = num(tok[2]) & 0xFFF
            w = (imm >> 5) << 25 | reg(tok[1]) << 20 | reg(tok[3]) << 15 | STORE_OPS[op] << 12 | (imm & 0x1F) << 7 | 0x23
        elif op in BRANCH_OPS:
            imm = (labels[tok[3]] - pc) & 0x1FFF
            w = ((imm >> 12) & 1) << 31 | ((imm >> 5) & 0x3F) << 25 | reg(tok[2]) << 20 | reg(tok[1]) << 15 \
                | BRANCH_OPS[op] << 12 | ((imm >> 1) & 0xF) << 8 | ((imm >> 11) & 1) << 7 | 0x63
        elif op in ("lui", "auipc"):
            w = (num(tok[2]) & 0xFFFFF) << 12 | reg(tok[1]) << 7 | (0x37 if op == "lui" else 0x17)
        elif op == "jal":
            imm = (labels[tok[2]] - pc) & 0x1FFFFF
            w = ((imm >> 20) & 1) << 31 | ((imm >> 1) & 0x3FF) << 21 | ((imm >> 11) & 1) << 20 \
                | ((imm >> 12) & 0xFF) << 12 | reg(tok[1]) << 7 | 0x6F
        elif op == "ecall":
            w = 0x73
        elif op == "ebreak":
            w = 0x100073
        else:
            raise ValueError("reference encoder: unsupported instruction " + " ".join(tok))
        words.append(w)
    return words


# --------------------------------------------------------------------------- helpers
def run(cmd, cwd=None, timeout=120):
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout)


def compiler_env():
    """Environment for the build. Put the compiler's own directory first on PATH: on Windows, Git Bash
    lists Git's mingw64\\bin early, and its DLLs make MSYS2's GCC fail silently."""
    env = dict(os.environ)
    cxx = shutil.which("c++") or shutil.which("g++")
    if cxx:
        env["PATH"] = os.path.dirname(cxx) + os.pathsep + env.get("PATH", "")
    return env


def build(builddir):
    """Build rvasm, rvsim and vmsim into `builddir` (CMake if available, else plain g++)."""
    env = compiler_env()
    if shutil.which("cmake"):
        gen = ["-G", "Ninja"] if shutil.which("ninja") else []
        r = subprocess.run(["cmake", "-S", ROOT, "-B", builddir, "-DCMAKE_BUILD_TYPE=Release"] + gen,
                           capture_output=True, text=True, timeout=300, env=env)
        if r.returncode == 0:
            r = subprocess.run(["cmake", "--build", builddir], capture_output=True, text=True, timeout=600, env=env)
        if r.returncode != 0:
            sys.exit("build failed:\n" + r.stdout + r.stderr)
    else:
        src = os.path.join(ROOT, "src")
        core = [os.path.join(src, f) for f in ("isa.cpp", "program.cpp", "assembler.cpp", "vmm.cpp", "machine.cpp", "report.cpp")]
        for exe, main in (("rvasm", "cli/rvasm.cpp"), ("rvsim", "cli/rvsim.cpp"), ("vmsim", "tools/vmsim.cpp")):
            r = subprocess.run(["g++", "-std=c++17", "-O2"] + (["-static"] if os.name == "nt" else []) + ["-o", os.path.join(builddir, exe + EXE), os.path.join(src, main)] + core,
                               capture_output=True, text=True, timeout=600, env=env)
            if r.returncode != 0:
                sys.exit("build of %s failed:\n%s" % (exe, r.stderr))
    tools = tuple(os.path.join(builddir, t + EXE) for t in ("rvasm", "rvsim", "vmsim"))
    for t in tools:
        if not os.path.exists(t):
            sys.exit("build did not produce " + t)
    return tools


def read_mc_words(mc_path):
    """Instruction words from a .mc file, stopping at the TERMINATE marker."""
    words = []
    for line in open(mc_path):
        m = re.match(r"0x([0-9a-f]+) 0x([0-9a-f]{8}) ,", line)
        if m:
            if m.group(2) == "ffffffff":
                break
            words.append(int(m.group(2), 16))
    return words


def parse_directives(asm_path):
    regs, mem, console, killed = {}, {}, None, None
    for line in open(asm_path):
        m = re.match(r"#\s*EXPECT\s+(.*)", line)
        if m:
            for item in m.group(1).split():
                key, value = item.split("=")
                if key.startswith("mem["):
                    mem[num(key[4:-1])] = num(value) & M32
                else:
                    regs[int(key[1:])] = num(value) & M32
        m = re.match(r"#\s*CONSOLE\s+(.*)", line)
        if m:
            console = m.group(1).strip()
        m = re.match(r"#\s*KILLED\s+(.*)", line)
        if m:
            killed = m.group(1).strip()
    return regs, mem, console, killed


def simulate(sim, programs, flags, scratch, timeout=120):
    """Run rvsim; returns (state dict or None, CompletedProcess)."""
    out = tempfile.mktemp(suffix=".json", dir=scratch)
    r = run([sim, "-q", "--json", out] + list(flags) + list(programs), timeout=timeout)
    state = json.load(open(out)) if os.path.exists(out) else None
    return state, r


def memory_of(proc):
    mem = {}
    for rng in proc["memory"]:
        for i, w in enumerate(rng["words"]):
            mem[rng["base"] + 4 * i] = w
    return mem


def compare(proc, regs_want, mem_want):
    errors = []
    regs, mem = proc["registers"], memory_of(proc)
    for n, want in sorted(regs_want.items()):
        if regs[n] != want:
            errors.append("x%d: got 0x%x, want 0x%x" % (n, regs[n], want))
    for addr, want in sorted(mem_want.items()):
        if mem.get(addr) != want:
            got = mem.get(addr)
            errors.append("mem[0x%x]: got %s, want 0x%x" % (addr, "not dumped" if got is None else "0x%x" % got, want))
    return errors


class Report:
    def __init__(self):
        self.passed = 0
        self.failed = []

    def ok(self, name):
        self.passed += 1
        print("  PASS  " + name)

    def fail(self, name, why):
        self.failed.append(name)
        print("  FAIL  %s\n        %s" % (name, str(why).replace("\n", "\n        ")))

    def check(self, name, errors):
        self.fail(name, "\n".join(errors)) if errors else self.ok(name)


# --------------------------------------------------------------------------- assembler
def test_assembler(asm, scratch, report, selected):
    name = "assembler/encodings"
    if selected(name):
        src = os.path.join(PROGRAMS, "encodings.asm")
        mc = os.path.join(scratch, "encodings.mc")
        r = run([asm, src, mc])
        if r.returncode != 0:
            report.fail(name, "assembler failed:\n" + r.stderr)
        else:
            got, want = read_mc_words(mc), reference_encode(src)
            diffs = ["inst %d (pc 0x%x): got %08x, want %08x" % (i, 4 * i, g, w)
                     for i, (g, w) in enumerate(zip(got, want)) if g != w]
            if len(got) != len(want):
                diffs.append("instruction count: got %d, want %d" % (len(got), len(want)))
            report.check(name, diffs)

    name = "assembler/load and store take the offset and base register as separate operands too"
    if selected(name):
        forms = {"paren": ".text\nlw x5, 8(x2)\nsw x5, -4(sp)\nlb x6, 0(x7)\n",
                 "split": ".text\nlw x5 8 x2\nsw x5, -4, sp\nlb x6 0 x7\n"}
        words = {}
        for tag, text in forms.items():
            src, mc = os.path.join(scratch, "mem-%s.asm" % tag), os.path.join(scratch, "mem-%s.mc" % tag)
            open(src, "w").write(text)
            r = run([asm, src, mc])
            words[tag] = read_mc_words(mc) if r.returncode == 0 else r.stderr
        report.check(name, [] if words["paren"] == words["split"] and len(words["paren"]) == 3 else [str(words)])

    bad_inputs = {
        "split-memory-operand": (".text\nlw x5 8 12\n", 2, "expected a base register"),
        "undefined-label": (".text\nbeq x1, x2, nowhere\n", 2, "undefined symbol"),
        "unknown-instruction": (".text\naddi x1, x0, 1\nfoo x1, x2\n", 3, "unknown instruction 'foo'"),
        "immediate-range": (".text\naddi x1, x0, 2048\n", 2, "out of range"),
        "rv64-instruction": (".text\nld x1, 0(x2)\n", 2, "RV64"),
        "data-range": (".data\nb: .byte 256\n", 2, "does not fit"),
        "duplicate-label": (".text\na: nop\na: nop\n", 3, "already defined"),
        "bad-register": (".text\nadd x1, x2, x32\n", 2, "expected a register"),
    }
    for tag, (src, line, text) in bad_inputs.items():
        name = "assembler/rejects-" + tag
        if not selected(name):
            continue
        path = os.path.join(scratch, tag + ".asm")
        open(path, "w", newline="").write(src)
        r = run([asm, path, os.path.join(scratch, tag + ".mc")])
        problems = []
        if r.returncode == 0:
            problems.append("accepted")
        if (":%d: error:" % line) not in r.stderr or text not in r.stderr:
            problems.append("expected an error on line %d mentioning %r, got: %s" % (line, text, r.stderr.strip()))
        report.check(name, problems)

    name = "assembler/crlf-line-endings"
    if selected(name):
        src = open(os.path.join(PROGRAMS, "memory.asm")).read()
        lf, crlf = os.path.join(scratch, "lf.asm"), os.path.join(scratch, "crlf.asm")
        open(lf, "w", newline="\n").write(src)
        open(crlf, "w", newline="\r\n").write(src)
        run([asm, lf, lf + ".mc"])
        run([asm, crlf, crlf + ".mc"])
        a, b = read_mc_words(lf + ".mc"), read_mc_words(crlf + ".mc")
        data = lambda p: [l for l in open(p) if l.startswith("Address:")]
        report.check(name, [] if a == b and a and data(lf + ".mc") == data(crlf + ".mc")
                     else ["CRLF output differs from LF output (%d vs %d instructions)" % (len(b), len(a))])

    name = "assembler/mc-round-trip"
    if selected(name):
        # the disassembly printed in a .mc file must assemble back to the same words
        src = os.path.join(PROGRAMS, "rv32im.asm")
        mc = os.path.join(scratch, "rt.mc")
        run([asm, src, mc])
        lines = [l.split(" , ", 1)[1].split("#")[0].strip() for l in open(mc) if re.match(r"0x[0-9a-f]+ 0x[0-9a-f]{8} , ", l)
                 and "TERMINATE" not in l]
        back = os.path.join(scratch, "rt2.asm")
        open(back, "w").write(".text\n" + "\n".join(lines) + "\n")
        r = run([asm, back, back + ".mc"])
        report.check(name, [r.stderr] if r.returncode else
                     ([] if read_mc_words(back + ".mc") == read_mc_words(mc) else ["words differ after re-assembly"]))


# --------------------------------------------------------------------------- simulator
def check_program(sim, program, test, regs_want, mem_want, scratch, report, selected):
    counts, cycles = {}, {}
    for mode, flags in ALL_MODES.items():
        name = "%s [%s]" % (test, mode)
        if not selected(name):
            continue
        try:
            state, r = simulate(sim, [program], flags, scratch)
        except subprocess.TimeoutExpired:
            report.fail(name, "timed out")
            continue
        if state is None or r.returncode != 0:
            report.fail(name, "rvsim exited with %d: %s" % (r.returncode, (r.stdout + r.stderr)[-400:]))
            continue
        proc = state["processes"][0]
        errors = compare(proc, regs_want, mem_want)
        if state["status"] != "finished":
            errors.append("status %s" % state["status"])
        if proc.get("reason") != "exit":
            errors.append("process ended with %r" % proc.get("reason"))
        st = state["stats"]
        parts = sum(st[k] for k in ("alu", "mulDiv", "loads", "stores", "branches", "jumps", "system"))
        if parts != st["instructions"]:
            errors.append("instruction classes add up to %d, not %d" % (parts, st["instructions"]))
        report.check(name, errors)
        counts[mode] = st["instructions"]
        cycles[mode] = st["cycles"]
    if len(set(counts.values())) > 1 and selected(test + " [same instruction count]"):
        report.fail(test + " [same instruction count]", "modes disagree: %s" % counts)
    if cycles.get("fwd") and cycles.get("nofwd") and selected(test + " [fwd-not-slower]"):
        report.check(test + " [fwd-not-slower]", [] if cycles["fwd"] <= cycles["nofwd"] else
                     ["forwarding took %d cycles, none %d" % (cycles["fwd"], cycles["nofwd"])])


def test_programs(sim, scratch, report, selected):
    for fname in sorted(os.listdir(PROGRAMS)):
        if not fname.endswith(".asm") or fname == "encodings.asm":
            continue
        src = os.path.join(PROGRAMS, fname)
        regs, mem, _, _ = parse_directives(src)
        check_program(sim, src, fname[:-4], regs, mem, scratch, report, selected)
    for test, (regs, mem) in SAMPLES.items():
        check_program(sim, os.path.join(SAMPLES_DIR, test.replace("sample_", "") + ".mc"), test, regs, mem,
                      scratch, report, selected)


# Exact pipeline timing: name -> (source, flags, expected stats subset)
DATA = ".data\nv: .word 1, 2\n.text\n"
TIMING = {
    # 5-stage fill: n instructions take n + 4 cycles (the end-of-program marker leaves in the last one)
    "straight-line": (".text\naddi x1, x0, 1\naddi x2, x0, 2\naddi x3, x0, 3\n", [],
                      {"cycles": 7, "dataStallCycles": 0, "mispredictions": 0}),
    "load-use stalls once": (DATA + "lui x1, 0x10000\nlw x5, 0(x1)\nadd x6, x5, x5\n", [],
                             {"cycles": 8, "dataStallCycles": 1, "loadUseStalls": 1, "rawStalls": 0}),
    # immediate bits that happen to equal a load's rd must not be mistaken for a register operand
    "no false load-use stall": (DATA + "lui x1, 0x10000\nlw x5, 0(x1)\naddi x6, x7, 5\nlui x8, 5\n", [],
                                {"dataStallCycles": 0}),
    "store data from a load needs no stall": (DATA + "lui x1, 0x10000\nlw x5, 0(x1)\nsw x5, 4(x1)\n", [],
                                              {"dataStallCycles": 0}),
    "no forwarding: distance 1 stalls 2": (".text\naddi x1, x0, 1\nadd x2, x1, x1\n", ["--no-forwarding"],
                                           {"cycles": 8, "dataStallCycles": 2, "rawStalls": 2, "loadUseStalls": 0}),
    "no forwarding: distance 2 stalls 1": (".text\naddi x1, x0, 1\nnop\nadd x2, x1, x1\n", ["--no-forwarding"],
                                           {"cycles": 8, "dataStallCycles": 1}),
    "no forwarding: lui does not read rs1": (".text\naddi x1, x0, 1\nlui x2, 0x8\n", ["--no-forwarding"],
                                             {"dataStallCycles": 0}),
    "mispredicted jump costs 2": (".text\nj next\nnop\nnext: addi x1, x0, 1\n", [],
                                  {"cycles": 8, "mispredictions": 1, "controlStallCycles": 2}),
    # EX/MEM -> EX: x1 into add x2 and x4 into lw; MEM/WB -> EX: x1 into add x3 and x4 into sw; MEM/WB -> MEM: x5 into sw
    "forwarding paths are counted": (DATA + "addi x1, x0, 1\nadd x2, x1, x0\nadd x3, x1, x0\nlui x4, 0x10000\nlw x5, 0(x4)\nsw x5, 4(x4)\n",
                                     [], {"forwardExMem": 2, "forwardMemWbEx": 2, "forwardMemWbMem": 1}),
    "RV32M is its own instruction class": (".text\naddi x1, x0, 6\nmul x2, x1, x1\ndiv x3, x2, x1\nremu x4, x2, x1\n", [],
                                           {"mulDiv": 3, "alu": 1}),
    "single-cycle CPI is 1": (".text\naddi x1, x0, 1\naddi x2, x0, 2\n", ["--single-cycle"], {"cycles": 3, "instructions": 2}),
}


def test_timing(sim, scratch, report, selected):
    for name, (src, flags, want) in TIMING.items():
        name = "timing/" + name
        if not selected(name):
            continue
        path = tempfile.mktemp(suffix=".asm", dir=scratch)
        open(path, "w").write(src)
        state, r = simulate(sim, [path], flags, scratch)
        if state is None:
            report.fail(name, r.stderr)
            continue
        st = state["stats"]
        errors = ["%s: got %s, want %s" % (k, st[k], v) for k, v in want.items() if st[k] != v]
        if state["processes"][0].get("reason") != "exit":
            errors.append("program did not exit normally: %s" % state["processes"][0].get("reason"))
        report.check(name, errors)


def test_behaviour(sim, scratch, report, selected):
    def prog(text):
        path = tempfile.mktemp(suffix=".asm", dir=scratch)
        open(path, "w").write(text)
        return path

    name = "behaviour/ecall exit works without virtual memory, in both CPU models"
    if selected(name):
        p = prog(".text\naddi a0, zero, 7\naddi a7, zero, 17\necall\naddi a0, zero, 9\n")
        errors = []
        for flags in ([], ["--single-cycle"]):
            state, r = simulate(sim, [p], flags, scratch, timeout=20)
            if state is None or state["processes"][0].get("exitCode") != 7 or state["processes"][0]["registers"][10] != 7:
                errors.append("%s: %s" % (flags, r.stderr or state and state["processes"][0]))
        report.check(name, errors)

    name = "behaviour/infinite loop stops at the cycle limit with exit code 3"
    if selected(name):
        state, r = simulate(sim, [prog(".text\nloop: j loop\n")], ["--max-cycles", "1000"], scratch, timeout=20)
        report.check(name, [] if r.returncode == 3 and state and state["status"] == "cycle-limit" else
                     ["rc=%d status=%s" % (r.returncode, state and state["status"])])

    name = "behaviour/illegal instruction kills the process"
    if selected(name):
        state, r = simulate(sim, [prog(".text\naddi s0, zero, 1\n.word 0xffffffff\naddi s0, zero, 2\n")], [], scratch)
        p = state["processes"][0] if state else {}
        report.check(name, [] if "illegal instruction" in p.get("reason", "") and p["registers"][8] == 1 else [str(p)])

    name = "behaviour/the legal addresses are the same with and without virtual memory"
    if selected(name):
        # 24 bytes of data occupy one 256-byte page: 0x100000fc is legal, 0x10000100 is not, in every mode
        errors = []
        for addr, legal in ((0xfc, True), (0x100, False)):
            p = prog(".data\n.space 24\n.text\nlui s0, 0x10000\nsw s0, %d(s0)\naddi s1, zero, 1\n" % addr)
            for flags in ([], ["--single-cycle"], ["--vm"], ["--vm", "--single-cycle"]):
                state, r = simulate(sim, [p], flags, scratch)
                proc = state["processes"][0] if state else {}
                ok = proc.get("reason") == "exit" and proc["registers"][9] == 1 if legal else "invalid address" in proc.get("reason", "")
                if not ok:
                    errors.append("store to 0x%x with %s: %s" % (0x10000000 + addr, flags or "ideal memory", proc.get("reason")))
        report.check(name, errors)

    name = "behaviour/trace datapath: forwarding selects, stall, store forwarding, redirect and write-back"
    if selected(name):
        trace = os.path.join(scratch, "datapath.jsonl")
        simulate(sim, [os.path.join(ROOT, "examples", "hazards.asm"), "--trace", trace], [], scratch)
        by_text = {}
        for line in open(trace):
            c = json.loads(line)
            by_text.setdefault(c["stages"]["EX"].get("text"), c)
            if c["stages"]["MEM"].get("text"):
                by_text.setdefault("MEM " + c["stages"]["MEM"]["text"], c)
        cyc = list(map(json.loads, open(trace)))
        errors = []
        def want(label, got, expected):
            if got != expected:
                errors.append("%s: got %r, want %r" % (label, got, expected))
        ex = by_text["add x7, x6, x5"]["datapath"]["ex"]
        want("add x7 forwards", (ex["forwardA"], ex["forwardB"], ex["aluResult"]), (1, 2, 15))
        ex = by_text["add x29, x28, x28"]["datapath"]["ex"]
        want("load-use operand", (ex["forwardA"], ex["rs1Value"], ex["control"]["aluOp"]), (2, 42, "ADD"))
        ex = by_text["auipc x8, 0x10000"]["datapath"]["ex"]
        want("auipc sources", (ex["control"]["srcA"], ex["control"]["srcB"], ex["srcA"]), ("pc", "imm", 0))
        mem = by_text["MEM sw x30, 0(x8)"]["datapath"]["mem"]
        want("store forwarding", (mem["forwardStore"], mem["writeData"], mem["control"]["memWrite"]), (True, 42, True))
        stalls = [c for c in cyc if c["datapath"]["hazard"]["stall"]]
        want("stall cycles", [(c["datapath"]["pcSrc"], c["stages"]["ID"].get("text")) for c in stalls], [("hold", "add x29, x28, x28")])
        flush = [c for c in cyc if c["datapath"]["hazard"]["flush"]]
        want("redirect", [(c["datapath"]["pcSrc"], c["datapath"]["nextPc"], c["datapath"]["ex"]["mispredicted"]) for c in flush], [("ex", 0x2C, True)])
        wb = [c["datapath"]["wb"] for c in cyc if "wb" in c["datapath"] and c["datapath"]["wb"]["rd"] == 28]
        want("load write-back", [(w["resultSrc"], w["result"]) for w in wb], [("mem", 42)])
        single = os.path.join(scratch, "datapath1.jsonl")
        simulate(sim, [os.path.join(ROOT, "examples", "hazards.asm"), "--trace", single], ["--single-cycle"], scratch)
        if any("datapath" in json.loads(l) for l in open(single)):
            errors.append("the single-cycle CPU should not report a pipelined datapath")
        report.check(name, errors)

    name = "behaviour/ebreak stops the run"
    if selected(name):
        state, r = simulate(sim, [prog(".text\naddi s0, zero, 1\nebreak\naddi s0, zero, 2\n")], [], scratch)
        report.check(name, [] if state and state["status"] == "breakpoint" and state["processes"][0]["registers"][8] == 1
                     else [str(state and state["status"])])

    name = "behaviour/breakpoints pause before the instruction runs"
    if selected(name):
        src = prog(".text\naddi x5, x0, 0\nloop: addi x5, x5, 1\naddi x6, x0, 3\nblt x5, x6, loop\naddi x7, x0, 9\naddi x8, x0, 1\n")
        errors = []
        for flags in ([], ["--single-cycle"]):
            state, r = simulate(sim, [src], flags + ["--break", "0x10"], scratch)
            regs = state["processes"][0]["registers"] if state else []
            if not state or state["status"] != "breakpoint" or regs[7] != 0 or r.returncode != 0:
                errors.append("%s: status %s, x7=%s" % (flags, state and state["status"], regs[7] if regs else None))
            elif flags and regs[5] != 3:
                errors.append("single-cycle: x5=%d at the breakpoint, want 3" % regs[5])
        report.check(name, errors)

    name = "behaviour/breakpoints can name a process"
    if selected(name):
        # both processes run the same code from address 0; "2:0x4" must ignore pid 1
        a, b = prog(".text\nli a0, 5\nli a7, 10\necall\n"), prog(".text\nli a0, 6\nli a7, 10\necall\n")
        errors = []
        for flags in ([], ["--single-cycle"]):
            for bp, stopped in (("2:0x4", 2), ("1:0x4", 1), ("0x4", 1)):
                state, r = simulate(sim, [a, b], flags + ["--break", bp], scratch)
                procs = state["processes"] if state else []
                running = [p["pid"] for p in procs if p["state"] != "terminated"]
                if not state or state["status"] != "breakpoint" or running[:1] != [stopped] or \
                        (stopped == 2 and procs[0]["state"] != "terminated"):
                    errors.append("%s --break %s: status %s, live %s" % (flags, bp, state and state["status"], running))
        r = subprocess.run([sim, "--break", "x:4", a], capture_output=True, text=True)
        if r.returncode != 2:
            errors.append("--break x:4 should be a usage error")
        report.check(name, errors)

    name = "behaviour/trace reports memory accesses and predictor updates"
    if selected(name):
        trace = os.path.join(scratch, "trace2.jsonl")
        src = prog(".data\nv: .word 7\n.text\nlui x1, 0x10000\nlw x2, 0(x1)\nsw x2, 4(x1)\nloop: addi x3, x3, 1\nbne x3, x2, loop\n")
        simulate(sim, [src, "--trace", trace], [], scratch)
        lines = [json.loads(l) for l in open(trace)]
        mems = [(l["cycle"], l["mem"]) for l in lines if "mem" in l]
        bps = [l["bp"] for l in lines if "bp" in l]
        errors = []
        if [(m["write"], m["addr"], m["value"]) for _, m in mems] != [(False, 0x10000000, 7), (True, 0x10000004, 7)]:
            errors.append("memory accesses: %s" % mems)
        if len(bps) != 7 or bps[0]["hit"] or not bps[0]["mispredicted"] or bps[-1]["taken"] or not bps[-1]["mispredicted"]:
            errors.append("predictor events: %s" % bps)
        report.check(name, errors)

    name = "behaviour/events are structured"
    if selected(name):
        state, _ = simulate(sim, [os.path.join(VM_PROGRAMS, "heap.asm")], ["--vm", "--frames", "3", "--page-size", "64"], scratch)
        kinds = {e["kind"] for e in state["events"]}
        sbrk = [e for e in state["events"] if e["text"].startswith("sbrk")]
        report.check(name, [] if {"page-fault", "eviction", "syscall", "exit"} <= kinds and sbrk and sbrk[0].get("addr") == 0x10000000
                     and all(isinstance(e["cycle"], int) and e["pid"] == 1 for e in state["events"])
                     else ["kinds %s, sbrk %s" % (kinds, sbrk[:1])])

    name = "behaviour/trace has one line per step and ends at the final cycle"
    if selected(name):
        trace = os.path.join(scratch, "trace.jsonl")
        state, r = simulate(sim, [os.path.join(SAMPLES_DIR, "factorial.mc"), "--trace", trace], [], scratch)
        lines = [json.loads(l) for l in open(trace)] if os.path.exists(trace) else []
        report.check(name, [] if lines and lines[-1]["cycle"] == state["stats"]["cycles"]
                     and all(set(l["stages"]) == {"IF", "ID", "EX", "MEM", "WB"} for l in lines)
                     else ["%d lines, last cycle %s, final %s" % (len(lines), lines and lines[-1]["cycle"], state["stats"]["cycles"])])


# --------------------------------------------------------------------------- virtual memory
POLICIES = ["fifo", "lru", "clock", "opt"]
VM_CASES = [
    # name, programs, flags, exit codes by pid, minimum page faults, minimum context switches
    dict(name="hello", progs=["hello"], flags=["--frames", "4", "--page-size", "64"]),
    dict(name="heap-sbrk", progs=["heap"], flags=["--frames", "3", "--page-size", "256"], faults=10),
    dict(name="deep-recursion", progs=["recurse"], flags=["--frames", "3", "--page-size", "64"], faults=10),
    dict(name="invalid-address", progs=["segv"], flags=["--frames", "4", "--page-size", "64"]),
    dict(name="protection-violation", progs=["protection"], flags=["--frames", "4", "--page-size", "64"]),
    dict(name="fetch-from-data", progs=["fetch_data"], flags=["--frames", "4", "--page-size", "64"]),
    dict(name="fetch-from-hole", progs=["fetch_hole"], flags=["--frames", "4", "--page-size", "64"]),
    dict(name="misaligned-load", progs=["misaligned"], flags=["--frames", "4", "--page-size", "64"]),
    dict(name="two-process-isolation", progs=["iso_a", "iso_b"], codes={1: 1300, 2: 5300}, switches=10,
         flags=["--frames", "4", "--page-size", "64", "--quantum", "7"]),
    dict(name="killed-process-does-not-hurt-others", progs=["segv", "iso_b"], codes={2: 5300},
         flags=["--frames", "4", "--page-size", "64", "--quantum", "5"]),
    dict(name="three-processes", progs=["hello", "heap", "iso_a"], codes={3: 1300}, switches=5,
         flags=["--frames", "5", "--page-size", "64", "--quantum", "50"]),
]


def check_vm_case(sim, scratch, case, flags):
    srcs = [os.path.join(VM_PROGRAMS, p + ".asm") for p in case["progs"]]
    state, r = simulate(sim, srcs, flags + case["flags"], scratch, timeout=180)
    if state is None or r.returncode != 0:
        return None, "rvsim exited with %d: %s" % (r.returncode, (r.stdout + r.stderr)[-300:])
    errors = []
    for i, src in enumerate(srcs):
        regs, mem, console, killed = parse_directives(src)
        p = state["processes"][i]
        if killed:
            if p["state"] != "terminated" or killed not in p.get("reason", "") or p["reason"] == "exit":
                errors.append("pid %d: expected it to be killed (%s), got %r" % (p["pid"], killed, p.get("reason")))
        else:
            want = case.get("codes", {}).get(p["pid"], 0)
            if p.get("reason") != "exit" or p.get("exitCode") != want:
                errors.append("pid %d: expected exit code %d, got %r / %r" % (p["pid"], want, p.get("reason"), p.get("exitCode")))
        errors += ["pid %d %s" % (p["pid"], e) for e in compare(p, regs, mem)]
        if console is not None and console not in p["console"]:
            errors.append("pid %d console: %r does not contain %r" % (p["pid"], p["console"], console))
    if "--vm" in flags:
        if state["vm"]["pageFaults"] < case.get("faults", 0):
            errors.append("expected at least %d page faults, got %d" % (case["faults"], state["vm"]["pageFaults"]))
    if state["stats"]["contextSwitches"] < case.get("switches", 0):
        errors.append("expected at least %d context switches, got %d" % (case["switches"], state["stats"]["contextSwitches"]))
    return state, "\n".join(errors)


def test_vm(sim, scratch, report, selected):
    for prefix, extra in (("vm", ["--vm"]), ("vm-single", ["--vm", "--single-cycle"]), ("no-vm", [])):
        for case in VM_CASES:
            faults = {}
            for policy in (POLICIES if extra else ["-"]):
                name = "%s/%s [%s]" % (prefix, case["name"], policy)
                if not selected(name):
                    continue
                flags = extra + (["--policy", policy] if extra else [])
                state, err = check_vm_case(sim, scratch, case, flags)
                if state is None or err:
                    report.fail(name, err)
                else:
                    report.ok(name)
                    if extra:
                        faults[policy] = state["vm"]["pageFaults"]
            if len(faults) == len(POLICIES):
                report.check("%s/%s [optimal is best]" % (prefix, case["name"]),
                             [] if faults["opt"] <= min(faults.values()) else ["page faults by policy: %s" % faults])

    name = "vm/demand-paged code [2000 instructions]"
    if selected(name):
        src = os.path.join(scratch, "big.asm")
        open(src, "w").write(".text\n" + "addi x5, x5, 1\n" * 2000 + "addi a7, zero, 10\necall\n")
        state, r = simulate(sim, [src], ["--vm", "--frames", "3", "--page-size", "256", "--policy", "lru"], scratch)
        ok = state and state["processes"][0]["registers"][5] == 2000 and state["vm"]["pageFaults"] >= 31
        report.check(name, [] if ok else ["rc=%d %s" % (r.returncode, r.stderr)])

    name = "vm/rejects a single frame"
    if selected(name):
        _, r = simulate(sim, [os.path.join(SAMPLES_DIR, "fib.mc")], ["--vm", "--frames", "1"], scratch)
        report.check(name, [] if r.returncode != 0 else ["accepted 1 frame"])


def test_vmsim(vmsim, report, selected):
    name = "vmsim/selftest"
    if selected(name):
        r = run([vmsim, "--selftest"], timeout=300)
        report.check(name, [] if r.returncode == 0 else [(r.stdout + r.stderr)[-500:]])


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-k", metavar="SUBSTR", help="only run tests whose name contains SUBSTR")
    ap.add_argument("--keep", action="store_true", help="keep the scratch directory")
    args = ap.parse_args()
    selected = lambda name: args.k is None or args.k in name

    scratch = tempfile.mkdtemp(prefix="riscv-tests-")
    try:
        asm, sim, vmsim = build(os.path.join(scratch, "build"))
        report = Report()
        print("assembler")
        test_assembler(asm, scratch, report, selected)
        print("simulator")
        test_programs(sim, scratch, report, selected)
        test_timing(sim, scratch, report, selected)
        test_behaviour(sim, scratch, report, selected)
        test_vm(sim, scratch, report, selected)
        test_vmsim(vmsim, report, selected)
    finally:
        if args.keep:
            print("scratch directory kept: " + scratch)
        else:
            shutil.rmtree(scratch, ignore_errors=True)

    print("\n%d passed, %d failed" % (report.passed, len(report.failed)))
    return 1 if report.failed else 0


if __name__ == "__main__":
    sys.exit(main())
