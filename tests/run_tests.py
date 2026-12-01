#!/usr/bin/env python3
"""Regression tests for the assembler and the pipelined / non-pipelined simulator.

    python3 tests/run_tests.py            # build, then run everything
    python3 tests/run_tests.py -k fwd     # only tests whose name contains "fwd"
    python3 tests/run_tests.py --keep     # keep the scratch directory for inspection

What is checked:
  * assembler: tests/programs/encodings.asm is assembled and every word is compared with an
    independent reference encoder below; bad input (undefined label) must fail.
  * simulator: every tests/programs/*.asm (and the sample .mc programs) is run in three modes
    (pipelined + forwarding, pipelined without forwarding, non-pipelined) and the final
    registers / memory are compared with the "# EXPECT" lines of the program.
  * pipelined with forwarding must never take more cycles than without.
  * the same programs run under virtual memory (tiny frames, several policies, both CPU models) and give the same
    results; tests/vm_programs cover kills, sbrk, console output, fetch faults and multi-process isolation.
  * step mode (one cycle per process launch, state carried in sim_state.dat) must end in exactly
    the same cycles / registers / memory as a continuous run.

EXPECT syntax (comment lines in a .asm file):
    # EXPECT x3=14 x4=-1 x5=0x10        register values (compared modulo 2**32)
    # EXPECT mem[0x10000008]=7          data-memory word
"""
import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROGRAMS = os.path.join(ROOT, "tests", "programs")
PHASE1 = os.path.join(ROOT, "CS204_Phase1")
PHASE3 = os.path.join(ROOT, "CS204_Phase3")
DATA_BASE = 0x10000000
M32 = 0xFFFFFFFF

MODES = {
    "fwd": [],
    "nofwd": ["--no-forwarding"],
    "nopipe": ["--no-pipeline"],
}

# Prebuilt sample programs (no .asm source): name -> expectations.
# The same programs run under virtual memory with deliberately tiny memories: results must not change.
VM_MODES = {
    "vm-lru": ["--vm", "--vm-frames", "3", "--vm-page-size", "64", "--vm-policy", "lru", "--vm-tlb", "2"],
    "vm-clock": ["--vm", "--vm-frames", "2", "--vm-page-size", "64", "--vm-policy", "clock", "--vm-tlb", "0"],
    "vm-opt": ["--vm", "--vm-frames", "3", "--vm-page-size", "128", "--vm-policy", "opt", "--vm-tlb", "4"],
    "vm-fifo-nofwd": ["--vm", "--vm-frames", "4", "--vm-page-size", "256", "--vm-policy", "fifo", "--no-forwarding"],
    "vm-np-lru": ["--vm", "--no-pipeline", "--vm-frames", "3", "--vm-page-size", "64", "--vm-policy", "lru", "--vm-tlb", "2"],
    "vm-np-opt": ["--vm", "--no-pipeline", "--vm-frames", "2", "--vm-page-size", "64", "--vm-policy", "opt", "--vm-tlb", "0"],
}
ALL_MODES = dict(MODES)
ALL_MODES.update(VM_MODES)
VM_PROGRAMS = os.path.join(ROOT, "tests", "vm_programs")

SAMPLES = {
    "sample_bubblesort": ({}, {DATA_BASE + 4 * i: i + 1 for i in range(10)}),
    "sample_fib": ({10: 55}, {}),
    "sample_factorial": ({10: 720}, {}),
}


# --------------------------------------------------------------------------- reference encoder
R_OPS = {  # name: (funct7, funct3)
    "add": (0x00, 0), "sub": (0x20, 0), "sll": (0x00, 1), "slt": (0x00, 2), "xor": (0x00, 4),
    "srl": (0x00, 5), "sra": (0x20, 5), "or": (0x00, 6), "and": (0x00, 7),
    "mul": (0x01, 0), "div": (0x01, 4), "rem": (0x01, 6),
}
I_OPS = {"addi": 0, "andi": 7, "ori": 6}
LOAD_OPS = {"lb": 0, "lh": 1, "lw": 2, "ld": 3}
STORE_OPS = {"sb": 0, "sh": 1, "sw": 2, "sd": 3}
BRANCH_OPS = {"beq": 0, "bne": 1, "blt": 4, "bge": 5}


def num(tok):
    return int(tok, 16) if tok.lower().lstrip("-").startswith("0x") else int(tok)


def reg(tok):
    assert re.fullmatch(r"x\d+", tok) and int(tok[1:]) < 32, tok
    return int(tok[1:])


def reference_encode(path):
    """Assemble `path` with straightforward integer arithmetic. Returns a list of 32-bit words."""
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
        insts.append(re.split(r"[\s,()]+", line.strip()))

    words = []
    for index, tok in enumerate(insts):
        pc, op = 4 * index, tok[0]
        if op in R_OPS:
            f7, f3 = R_OPS[op]
            w = f7 << 25 | reg(tok[3]) << 20 | reg(tok[2]) << 15 | f3 << 12 | reg(tok[1]) << 7 | 0x33
        elif op in I_OPS:
            w = (num(tok[3]) & 0xFFF) << 20 | reg(tok[2]) << 15 | I_OPS[op] << 12 | reg(tok[1]) << 7 | 0x13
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
        else:
            raise ValueError("reference encoder: unsupported instruction " + " ".join(tok))
        words.append(w)
    return words


# --------------------------------------------------------------------------- helpers
def run(cmd, cwd, timeout=120):
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout)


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


def parse_expectations(asm_path):
    regs, mem = {}, {}
    for line in open(asm_path):
        m = re.match(r"#\s*EXPECT\s+(.*)", line)
        if not m:
            continue
        for item in m.group(1).split():
            key, value = item.split("=")
            if key.startswith("mem["):
                mem[num(key[4:-1])] = num(value) & M32
            else:
                regs[int(key[1:])] = num(value) & M32
    return regs, mem


def read_state(workdir):
    regs, mem = {}, {}
    for line in open(os.path.join(workdir, "register.mem")):
        m = re.match(r"x(\d+) - (0x[0-9a-fA-F]+|\d+)", line)
        if m:
            regs[int(m.group(1))] = num(m.group(2)) & M32
    for line in open(os.path.join(workdir, "D_Memory.mem")):
        m = re.match(r"Addr 0x([0-9a-f]+): 0x([0-9a-f]+)", line)
        if m:
            mem[int(m.group(1), 16)] = int(m.group(2), 16) & M32
    return regs, mem


def read_stats(workdir):
    stats = {}
    path = os.path.join(workdir, "stats.out")
    if os.path.exists(path):
        for line in open(path):
            m = re.match(r"([^:]+): (\d+)\s*$", line)
            if m:
                stats[m.group(1).strip()] = int(m.group(2))
    return stats


def read_cycles(workdir):
    path = os.path.join(workdir, "stats.out")
    if os.path.exists(path):
        m = re.search(r"Total Cycles: (\d+)", open(path).read())
        if m:
            return int(m.group(1))
    return None


class Report:
    def __init__(self):
        self.passed = 0
        self.failed = []

    def ok(self, name):
        self.passed += 1
        print("  PASS  " + name)

    def fail(self, name, why):
        self.failed.append(name)
        print("  FAIL  %s\n        %s" % (name, why.replace("\n", "\n        ")))


# --------------------------------------------------------------------------- test groups
def build(builddir):
    asm, sim = os.path.join(builddir, "assembler"), os.path.join(builddir, "simulator")
    steps = [
        (["g++", "-std=c++17", "-O1", "-o", asm, os.path.join(PHASE1, "main.cpp")], "assembler"),
        (["g++", "-std=c++11", "-O1", "-o", sim, os.path.join(PHASE3, "trueOrignal.cpp"),
          os.path.join(PHASE3, "nonPipelined.cpp"), os.path.join(PHASE3, "vmm.cpp"), os.path.join(PHASE3, "vmhost.cpp")], "simulator"),
    ]
    for cmd, what in steps:
        r = run(cmd, builddir)
        if r.returncode != 0:
            sys.exit("build of %s failed:\n%s" % (what, r.stderr))
    return asm, sim


def assemble(asm, src, workdir):
    mc = os.path.join(workdir, os.path.basename(src)[:-4] + ".mc")
    r = run([asm, src, mc], workdir)
    return r, mc


def test_assembler(asm, scratch, report, selected):
    name = "assembler/encodings"
    if selected(name):
        src = os.path.join(PROGRAMS, "encodings.asm")
        r, mc = assemble(asm, src, scratch)
        if r.returncode != 0:
            report.fail(name, "assembler failed:\n" + r.stderr)
        else:
            got, want = read_mc_words(mc), reference_encode(src)
            diffs = ["inst %d (pc 0x%x): got %08x, want %08x" % (i, 4 * i, g, w)
                     for i, (g, w) in enumerate(zip(got, want)) if g != w]
            if len(got) != len(want):
                diffs.append("instruction count: got %d, want %d" % (len(got), len(want)))
            report.fail(name, "\n".join(diffs)) if diffs else report.ok(name)

    name = "assembler/rejects-undefined-label"
    if selected(name):
        bad = os.path.join(scratch, "bad.asm")
        open(bad, "w").write(".text\nbeq x1, x2, nowhere\n")
        r, _ = assemble(asm, bad, scratch)
        report.ok(name) if r.returncode != 0 else report.fail(name, "assembler accepted an undefined label")


def run_mode(sim, mc, mode, scratch):
    workdir = tempfile.mkdtemp(dir=scratch)
    r = run([sim, "--input", mc] + ALL_MODES[mode], workdir)
    return workdir, r


def check_program(sim, mc, test, mode_names, regs_want, mem_want, scratch, report, selected):
    cycles, stats = {}, {}
    for mode in mode_names:
        name = "%s [%s]" % (test, mode)
        if not selected(name):
            continue
        try:
            workdir, r = run_mode(sim, mc, mode, scratch)
        except subprocess.TimeoutExpired:
            report.fail(name, "timed out")
            continue
        if "exceeded maximum cycle limit" in r.stdout + r.stderr:
            report.fail(name, "hit the cycle limit (probably never terminates)")
            continue
        try:
            regs, mem = read_state(workdir)
        except FileNotFoundError as e:
            report.fail(name, "simulator did not write %s" % e.filename)
            continue
        errors = []
        for n, want in sorted(regs_want.items()):
            if regs.get(n) != want:
                errors.append("x%d: got %s, want 0x%x" % (n, "None" if n not in regs else "0x%x" % regs[n], want))
        for addr, want in sorted(mem_want.items()):
            if mem.get(addr) != want:
                errors.append("mem[0x%x]: got %s, want 0x%x" % (addr, "None" if addr not in mem else "0x%x" % mem[addr], want))
        report.fail(name, "\n".join(errors)) if errors else report.ok(name)
        cycles[mode] = read_cycles(workdir)
        stats[mode] = read_stats(workdir)
    # Statistics invariants
    name = test + " [stats]"
    if selected(name) and stats:
        problems = []
        for mode in ("fwd", "nofwd"):
            st = stats.get(mode, {})
            if st:
                parts = st.get("ALU Instructions", 0) + st.get("Load/Store Instructions", 0) + st.get("Control Instructions", 0)
                if parts != st.get("Instructions Executed"):
                    problems.append("%s: ALU+Load/Store+Control = %d but Instructions Executed = %d"
                                    % (mode, parts, st.get("Instructions Executed", -1)))
        counts = {m: st.get("Instructions Executed") for m, st in stats.items() if st}
        if len(set(counts.values())) > 1:
            problems.append("modes disagree on the dynamic instruction count: %s" % counts)
        if "nopipe" in stats and not stats["nopipe"]:
            problems.append("non-pipelined mode wrote no stats.out")
        report.fail(name, "\n".join(problems)) if problems else report.ok(name)
    if cycles.get("fwd") and cycles.get("nofwd") and cycles["fwd"] > cycles["nofwd"]:
        report.fail(test + " [fwd-not-slower]", "forwarding took more cycles (%d) than none (%d)" % (cycles["fwd"], cycles["nofwd"]))


ASM_BIN = [None]


def test_programs(asm, sim, scratch, report, selected):
    ASM_BIN[0] = asm
    for fname in sorted(os.listdir(PROGRAMS)):
        if not fname.endswith(".asm") or fname == "encodings.asm":
            continue
        test = fname[:-4]
        if not any(selected("%s [%s]" % (test, m)) for m in ALL_MODES):
            continue
        src = os.path.join(PROGRAMS, fname)
        r, mc = assemble(asm, src, scratch)
        if r.returncode != 0:
            report.fail(test + " [assemble]", r.stderr)
            continue
        regs_want, mem_want = parse_expectations(src)
        check_program(sim, mc, test, ALL_MODES, regs_want, mem_want, scratch, report, selected)

    for test, (regs_want, mem_want) in SAMPLES.items():
        mc = os.path.join(PHASE3, test.replace("sample_", "") + ".mc")
        check_program(sim, mc, test, ALL_MODES, regs_want, mem_want, scratch, report, selected)



POLICIES = ["fifo", "lru", "clock", "opt"]


def parse_directives(asm_path):
    """# EXPECT ... (registers / memory), # CONSOLE text, # KILLED text at the top of a program."""
    regs, mem = parse_expectations(asm_path)
    console, killed = None, None
    for line in open(asm_path):
        m = re.match(r"#\s*CONSOLE\s+(.*)", line)
        if m:
            console = m.group(1).strip()
        m = re.match(r"#\s*KILLED\s+(.*)", line)
        if m:
            killed = m.group(1).strip()
    return regs, mem, console, killed


def read_vm_stats(workdir):
    out = {}
    for line in open(os.path.join(workdir, "vm_stats.out")):
        k, _, v = line.rstrip("\n").partition(": ")
        out[k] = v
    return out


VM_CASES = [
    # name, programs, extra flags, exit codes by pid, minimum page faults, minimum context switches
    dict(name="hello", progs=["hello"], flags=["--vm-frames", "4", "--vm-page-size", "64"]),
    dict(name="heap-sbrk", progs=["heap"], flags=["--vm-frames", "3", "--vm-page-size", "256"], faults=10),
    dict(name="deep-recursion", progs=["recurse"], flags=["--vm-frames", "3", "--vm-page-size", "64"], faults=10),
    dict(name="invalid-address", progs=["segv"], flags=["--vm-frames", "4", "--vm-page-size", "64"]),
    dict(name="protection-violation", progs=["protection"], flags=["--vm-frames", "4", "--vm-page-size", "64"]),
    dict(name="fetch-from-data", progs=["fetch_data"], flags=["--vm-frames", "4", "--vm-page-size", "64"]),
    dict(name="fetch-from-hole", progs=["fetch_hole"], flags=["--vm-frames", "4", "--vm-page-size", "64"]),
    dict(name="misaligned-load", progs=["misaligned"], flags=["--vm-frames", "4", "--vm-page-size", "64"]),
    dict(name="two-process-isolation", progs=["iso_a", "iso_b"], codes={1: 1300, 2: 5300}, switches=10,
         flags=["--vm-frames", "4", "--vm-page-size", "64", "--vm-quantum", "7"]),
    dict(name="killed-process-does-not-hurt-others", progs=["segv", "iso_b"], codes={2: 5300},
         flags=["--vm-frames", "4", "--vm-page-size", "64", "--vm-quantum", "5"]),
    dict(name="three-processes", progs=["hello", "heap", "iso_a"], codes={3: 1300}, switches=5,
         flags=["--vm-frames", "5", "--vm-page-size", "64", "--vm-quantum", "50"]),
]


def run_vm_case(sim, scratch, case, policy, extra=()):
    workdir = tempfile.mkdtemp(dir=scratch)
    mcs, specs = [], []
    for prog in case["progs"]:
        src = os.path.join(VM_PROGRAMS, prog + ".asm")
        mc = os.path.join(workdir, prog + ".mc")
        r = run([ASM_BIN[0], src, mc], workdir)
        if r.returncode != 0:
            return None, "assembler failed on %s: %s" % (prog, r.stderr)
        mcs += ["--input", mc]
        specs.append(parse_directives(src))
    cmd = [sim, "--vm", "--vm-policy", policy] + list(extra) + case["flags"] + mcs
    r = run(cmd, workdir, timeout=180)
    if r.returncode != 0:
        return None, "simulator exited with %d: %s" % (r.returncode, (r.stdout + r.stderr)[-300:])
    if "cycle limit" in r.stdout + r.stderr:
        return None, "hit the cycle limit"
    errors = []
    stats = read_vm_stats(workdir)
    console = open(os.path.join(workdir, "vm_console.log")).read() if os.path.exists(os.path.join(workdir, "vm_console.log")) else ""
    for i, (regs_want, mem_want, console_want, killed) in enumerate(specs):
        pid = i + 1
        state = stats.get("P%d State" % pid, "?")
        if killed:
            if not (state.startswith("terminated") and killed in state and "exit," not in state):
                errors.append("pid %d: expected it to be killed (%s), state is %r" % (pid, killed, state))
        else:
            want = case.get("codes", {}).get(pid, 0)
            if state != "terminated (exit, code %d)" % want:
                errors.append("pid %d: expected exit code %d, state is %r" % (pid, want, state))
        regs, mem = {}, {}
        try:
            for line in open(os.path.join(workdir, "register_p%d.mem" % pid)):
                m = re.match(r"x(\d+) - (\d+)", line)
                if m:
                    regs[int(m.group(1))] = int(m.group(2)) & M32
            for line in open(os.path.join(workdir, "D_Memory_p%d.mem" % pid)):
                m = re.match(r"Addr 0x([0-9a-f]+): 0x([0-9a-f]+)", line)
                if m:
                    mem[int(m.group(1), 16)] = int(m.group(2), 16)
        except IOError as e:
            errors.append("missing %s" % e.filename)
        for n, want in regs_want.items():
            if regs.get(n) != want:
                errors.append("pid %d x%d: got %s, want 0x%x" % (pid, n, regs.get(n), want))
        for a, want in mem_want.items():
            if mem.get(a) != want:
                errors.append("pid %d mem[0x%x]: got %s, want 0x%x" % (pid, a, mem.get(a), want))
        if console_want is not None and ("] " + console_want) not in console:
            errors.append("pid %d console: %r does not contain %r" % (pid, console, console_want))
    faults = int(stats["Page Faults"])
    if faults < case.get("faults", 0):
        errors.append("expected at least %d page faults, got %d" % (case["faults"], faults))
    if int(stats["Context Switches"]) < case.get("switches", 0):
        errors.append("expected at least %d context switches, got %s" % (case["switches"], stats["Context Switches"]))
    return dict(faults=faults, stats=stats, cycles=read_cycles(workdir)), "\n".join(errors)


def test_vm(sim, scratch, report, selected):
    for prefix, extra in (("vm", []), ("vm-np", ["--no-pipeline"])):
        for case in VM_CASES:
            faults = {}
            for policy in POLICIES:
                name = "%s/%s [%s]" % (prefix, case["name"], policy)
                if not selected(name):
                    continue
                res, err = run_vm_case(sim, scratch, case, policy, extra)
                if res is None or err:
                    report.fail(name, err)
                else:
                    report.ok(name)
                    faults[policy] = res["faults"]
            if len(faults) == len(POLICIES):
                name = "%s/%s [optimal is best]" % (prefix, case["name"])
                if faults["opt"] <= min(faults.values()):
                    report.ok(name)
                else:
                    report.fail(name, "page faults by policy: %s" % faults)

    name = "vm/demand-paged code [2000 instructions]"
    if selected(name):
        work = tempfile.mkdtemp(dir=scratch)
        src = os.path.join(work, "big.asm")
        open(src, "w").write(".text\n" + "addi x5, x5, 1\n" * 2000 + "addi a7, zero, 10\necall\n")
        mc = os.path.join(work, "big.mc")
        run([ASM_BIN[0], src, mc], work)
        r = run([sim, "--vm", "--vm-frames", "3", "--vm-page-size", "256", "--vm-policy", "lru", "--input", mc], work)
        regs, _ = read_state(work)
        stats = read_vm_stats(work)
        if r.returncode == 0 and regs.get(5) == 2000 and int(stats["Page Faults"]) >= 31:
            report.ok(name)
        else:
            report.fail(name, "x5=%s faults=%s rc=%s" % (regs.get(5), stats.get("Page Faults"), r.returncode))

    name = "vm/rejects a single frame"
    if selected(name):
        work = tempfile.mkdtemp(dir=scratch)
        r = run([sim, "--vm", "--vm-frames", "1", "--input", os.path.join(PHASE3, "fib.mc")], work)
        report.ok(name) if r.returncode != 0 else report.fail(name, "accepted 1 frame")


def test_step_mode(sim, scratch, report, selected):
    """One cycle (or instruction) per process launch must end exactly like a continuous run."""
    for label, mode, extra in (("pipelined", "fwd", []), ("non-pipelined", "nopipe", ["--no-pipeline"]),
                               ("virtual-memory", "vm-lru", VM_MODES["vm-lru"]),
                               ("virtual-memory non-pipelined", "vm-np-lru", VM_MODES["vm-np-lru"])):
        name = "step-mode/%s factorial matches continuous run" % label
        if not selected(name):
            continue
        mc = os.path.join(PHASE3, "factorial.mc")
        ref_dir, _ = run_mode(sim, mc, mode, scratch)
        workdir = tempfile.mkdtemp(dir=scratch)
        step = 0
        for step in range(1, 2000):
            r = run([sim, "--input", mc, "--step", "--save-snapshots"] + extra, workdir)
            if r.returncode != 0:
                report.fail(name, "simulator died (rc=%d) on step %d" % (r.returncode, step))
                break
            if any(t in r.stdout for t in ("Program finished", "Terminating simulation", "Termination instruction")):
                break
        else:
            report.fail(name, "never finished")
            continue
        if r.returncode != 0:
            continue
        if mode in ("fwd", "vm-lru"):
            # every step must have appended its cycle to the snapshot log (the GUI navigates this list)
            log = open(os.path.join(workdir, "cycle_snapshots.log")).read()
            cycles_logged = len(re.findall(r"^Cycle \d+ Pipeline State", log, re.M))
            if cycles_logged != step:
                report.fail(name, "snapshot log has %d cycles after %d steps" % (cycles_logged, step))
                continue
        same = (read_state(workdir) == read_state(ref_dir) and read_cycles(workdir) == read_cycles(ref_dir))
        report.ok(name) if same else report.fail(
            name, "after %d steps: cycles %s vs %s (continuous), state %s" % (
                step, read_cycles(workdir), read_cycles(ref_dir),
                "equal" if read_state(workdir) == read_state(ref_dir) else "differs"))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-k", metavar="SUBSTR", help="only run tests whose name contains SUBSTR")
    ap.add_argument("--keep", action="store_true", help="keep the scratch directory")
    args = ap.parse_args()
    selected = lambda name: args.k is None or args.k in name

    scratch = tempfile.mkdtemp(prefix="riscv-tests-")
    try:
        asm, sim = build(scratch)
        report = Report()
        print("assembler")
        test_assembler(asm, scratch, report, selected)
        print("simulator")
        test_programs(asm, sim, scratch, report, selected)
        test_vm(sim, scratch, report, selected)
        test_step_mode(sim, scratch, report, selected)
    finally:
        if args.keep:
            print("scratch directory kept: " + scratch)
        else:
            shutil.rmtree(scratch, ignore_errors=True)

    print("\n%d passed, %d failed" % (report.passed, len(report.failed)))
    return 1 if report.failed else 0


if __name__ == "__main__":
    sys.exit(main())
