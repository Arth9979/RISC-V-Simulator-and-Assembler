#!/usr/bin/env python3
"""Checks the virtual memory module against independent Python implementations.

    python3 tests/test_vmm.py

* vmsim --selftest (classification, TLB, write-back, isolation, sbrk, syscalls, data integrity)
* FIFO / LRU / Clock / Optimal replacement and the TLB re-implemented here from their textbook
  definitions; fault, eviction, write-back and TLB hit/miss counts must match the C++ exactly on
  random traces of several shapes (sequential, random, loop, locality, multi-process).
"""
import csv
import io
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
DATA_BASE = 0x10000000


# ------------------------------------------------------------------ reference models
def simulate(trace, frames, policy, page_size, tlb_entries=0, tlb_policy="lru"):
    """trace: list of (pid, type, addr). Returns dict of counters."""
    refs = [(pid, (addr // page_size)) for pid, _t, addr in trace]
    future = {}
    for i, key in enumerate(refs):
        future.setdefault(key, []).append(i)

    slots = [None] * frames           # slot -> page key
    free = list(range(frames))        # allocation order is lowest slot first
    where = {}                        # page key -> slot
    load_seq, last_use, ref_bit, dirty = {}, {}, {}, {}
    hand = 0
    seq = 0
    faults = evictions = writebacks = hits = misses = 0
    tlb = []                          # entries: [key, stamp, loadseq]
    tlb_seq = 0

    for i, (pid, typ, addr) in enumerate(trace):
        key = refs[i]
        if key not in where:
            faults += 1
            if free:
                slot = free.pop(0)
            else:
                resident = [k for k in slots if k is not None]
                if policy == "fifo":
                    victim = min(resident, key=lambda k: load_seq[k])
                elif policy == "lru":
                    victim = min(resident, key=lambda k: (last_use[k], load_seq[k]))
                elif policy == "opt":
                    def next_use(k):
                        ps = future.get(k, [])
                        j = next((p for p in ps if p >= i), None)
                        return (1, 0) if j is None else (0, -j)     # never used again sorts last (= best victim)
                    far = max(resident, key=lambda k: (next_use(k)[0], -next_use(k)[1] if next_use(k)[0] == 0 else 0,
                                                       -load_seq[k]))
                    victim = far
                else:  # clock
                    while True:
                        s = hand
                        hand = (hand + 1) % frames
                        k = slots[s]
                        if ref_bit[k]:
                            ref_bit[k] = False
                            continue
                        victim = k
                        break
                slot = where.pop(victim)
                evictions += 1
                if dirty.get(victim):
                    writebacks += 1
                tlb = [e for e in tlb if e[0] != victim]
                slots[slot] = None
            slots[slot] = key
            where[key] = slot
            seq += 1
            load_seq[key] = seq
            ref_bit[key] = False
            dirty[key] = False
        # commit
        last_use[key] = i + 1
        ref_bit[key] = True
        if typ == "W":
            dirty[key] = True
        if tlb_entries:
            hit = next((e for e in tlb if e[0] == key), None)
            if hit:
                hits += 1
                hit[1] = i + 1
            else:
                misses += 1
                tlb_seq += 1
                if len(tlb) < tlb_entries:
                    tlb.append([key, i + 1, tlb_seq])
                else:
                    idx = min(range(len(tlb)), key=lambda j: tlb[j][1] if tlb_policy == "lru" else tlb[j][2])
                    tlb[idx] = [key, i + 1, tlb_seq]
    return dict(faults=faults, evictions=evictions, writebacks=writebacks, tlb_hits=hits, tlb_misses=misses)


# ------------------------------------------------------------------ driver
def compiler_env():
    """Put the compiler's own directory first on PATH (Git Bash's mingw64 DLLs break MSYS2's GCC)."""
    env = dict(os.environ)
    cxx = shutil.which("g++")
    if cxx:
        env["PATH"] = os.path.dirname(cxx) + os.pathsep + env.get("PATH", "")
    return env


def build(scratch):
    exe = os.path.join(scratch, "vmsim")
    r = subprocess.run(["g++", "-std=c++17", "-O1"] + (["-static"] if os.name == "nt" else []) + ["-o", exe, os.path.join(SRC, "tools", "vmsim.cpp"),
                        os.path.join(SRC, "vmm.cpp")], capture_output=True, text=True, env=compiler_env())
    if r.returncode:
        sys.exit("build failed:\n" + r.stderr)
    return exe


def read_trace(path):
    out = []
    for line in open(path):
        pid, typ, addr = line.split()
        out.append((int(pid), typ, int(addr, 16)))
    return out


def main():
    scratch = tempfile.mkdtemp(prefix="vmm-tests-")
    exe = build(scratch)
    failures, passed = [], 0

    r = subprocess.run([exe, "--selftest"], capture_output=True, text=True)
    if r.returncode == 0 and r.stdout.strip().endswith("OK"):
        passed += 1
        print("  PASS  vmsim --selftest (%s)" % r.stdout.strip().splitlines()[0])
    else:
        failures.append("selftest")
        print("  FAIL  vmsim --selftest\n" + r.stdout)

    shapes = [("seq", 1), ("random", 1), ("loop", 1), ("locality", 1), ("multi", 3), ("locality", 2)]
    cases = 0
    for seed in range(1, 6):
        for workload, procs in shapes:
            for page_size, tlb, tlbp in ((64, 0, "lru"), (256, 4, "lru"), (128, 3, "fifo")):
                trace_file = os.path.join(scratch, "t.txt")
                args = [exe, "--workload", workload, "--pages", str(12 + 5 * seed), "--refs", "600", "--procs", str(procs),
                        "--seed", str(seed), "--page-size", str(page_size), "--tlb", str(tlb), "--tlb-policy", tlbp,
                        "--frames", "2,3,5,8,13", "--compare", "--csv", "--dump-trace", trace_file]
                out = subprocess.run(args, capture_output=True, text=True)
                if out.returncode:
                    failures.append("run " + " ".join(args))
                    print("  FAIL  vmsim failed: " + out.stderr)
                    continue
                trace = read_trace(trace_file)
                for row in csv.DictReader(io.StringIO(out.stdout)):
                    pol = row["policy"].lower()
                    pol = {"clock": "clock", "optimal": "opt"}.get(pol, pol)
                    ref = simulate(trace, int(row["frames"]), pol, page_size, tlb, tlbp)
                    got = dict(faults=int(row["faults"]), evictions=int(row["evictions"]), writebacks=int(row["writebacks"]),
                               tlb_hits=int(row["tlb_hits"]), tlb_misses=int(row["tlb_misses"]))
                    cases += 1
                    if got == ref:
                        passed += 1
                    else:
                        name = "%s procs=%d seed=%d page=%d tlb=%d/%s frames=%s policy=%s" % (
                            workload, procs, seed, page_size, tlb, tlbp, row["frames"], pol)
                        failures.append(name)
                        if len(failures) <= 6:
                            print("  FAIL  %s\n        C++ %s\n        ref %s" % (name, got, ref))

    # properties that must hold on every trace
    for seed in range(1, 8):
        trace_file = os.path.join(scratch, "p.txt")
        out = subprocess.run([exe, "--workload", "random", "--pages", "24", "--refs", "800", "--seed", str(seed), "--tlb", "0",
                              "--frames", "3,6,10", "--compare", "--csv", "--dump-trace", trace_file],
                             capture_output=True, text=True)
        rows = list(csv.DictReader(io.StringIO(out.stdout)))
        for frames in ("3", "6", "10"):
            f = {r["policy"]: int(r["faults"]) for r in rows if r["frames"] == frames}
            if f["Optimal"] <= min(f.values()):
                passed += 1
            else:
                failures.append("optimal is not the best, seed %d frames %s: %s" % (seed, frames, f))
        for pol in ("LRU", "Optimal"):          # stack algorithms: more frames never means more faults
            seq = [int(r["faults"]) for r in rows if r["policy"] == pol]
            if seq == sorted(seq, reverse=True):
                passed += 1
            else:
                failures.append("%s is not monotone in frames, seed %d: %s" % (pol, seed, seq))

    print("\n%d reference comparisons + property checks: %d passed, %d failed" % (cases, passed, len(failures)))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
