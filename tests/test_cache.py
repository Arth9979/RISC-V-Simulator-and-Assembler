#!/usr/bin/env python3
"""Checks the caches against an independent Python model.

    python3 tests/test_cache.py

For every test program and example, in several cache configurations (size, block, ways, LRU/FIFO,
write-back/write-through) on both CPU models, rvsim writes a per-cycle trace. Every cache access in it
is replayed through the textbook model below, which must agree on each access (hit or miss, set, way,
tag, eviction, write-back, cycles), and on the totals in the final state. The final registers and memory
must also be identical to a run without caches: a cache is a timing model and must never change results.
"""
import json
import os
import random
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from run_tests import build  # noqa: E402  (same build helper as the regression tests)

MEM = 20


class Model:
    """Set-associative cache from its definition: write-back + write-allocate or write-through + no-write-allocate."""

    def __init__(self, size, block, ways, policy, write_through, mem=MEM):
        self.block, self.ways, self.policy, self.wt, self.mem = block, ways, policy, write_through, mem
        self.sets = size // (block * ways)
        self.lines = [[None] * ways for _ in range(self.sets)]   # each: dict(tag, dirty, used, loaded)
        self.clock = 0
        self.stats = dict(accesses=0, reads=0, writes=0, hits=0, misses=0, evictions=0, writebacks=0, memoryWrites=0, stallCycles=0)

    def access(self, addr, write):
        self.clock += 1
        st = self.stats
        st["accesses"] += 1
        st["writes" if write else "reads"] += 1
        block_no = addr // self.block
        s, tag = block_no % self.sets, block_no // self.sets
        ways = self.lines[s]
        out = dict(hit=False, set=s, tag=tag, cycles=0)
        for w, l in enumerate(ways):
            if l and l["tag"] == tag:
                out.update(hit=True, way=w)
                l["used"] = self.clock
                if write and not self.wt:
                    l["dirty"] = True
                break
        if out["hit"]:
            st["hits"] += 1
        else:
            st["misses"] += 1
            if not (write and self.wt):
                empty = [w for w, l in enumerate(ways) if l is None]
                if empty:
                    victim = empty[0]
                else:
                    key = "used" if self.policy == "lru" else "loaded"
                    victim = min(range(self.ways), key=lambda w: ways[w][key])
                    old = ways[victim]
                    st["evictions"] += 1
                    out.update(evicted=True, evictedAddr=(old["tag"] * self.sets + s) * self.block, writeback=old["dirty"])
                    if old["dirty"]:
                        st["writebacks"] += 1
                        out["cycles"] += self.mem
                ways[victim] = dict(tag=tag, dirty=write and not self.wt, used=self.clock, loaded=self.clock)
                out.update(way=victim, allocated=True)
                out["cycles"] += self.mem
        if write and self.wt:
            st["memoryWrites"] += 1
            out["cycles"] += self.mem
        st["stallCycles"] += out["cycles"]
        return out


CONFIGS = [
    # (name, icache, dcache, policy, write-through)
    ("dm-small", (64, 8, 1), (64, 8, 1), "lru", False),
    ("2way-lru", (256, 16, 2), (128, 16, 2), "lru", False),
    ("4way-fifo", (256, 16, 4), (256, 8, 4), "fifo", False),
    ("wt-2way", (128, 16, 2), (64, 4, 2), "lru", True),
    ("fully-assoc", (128, 16, 8), (128, 16, 8), "lru", False),
]
MODELS = [[], ["--single-cycle"], ["--no-forwarding"]]


def random_program(seed, n=300):
    """Loads and stores at random word addresses in a 4 KiB array, with some reuse, so replacement
    order matters (LRU and FIFO differ, dirty blocks get evicted)."""
    r = random.Random(seed)
    lines = [".data", "buf: .space 4096", ".text", "la s0, buf", "addi s1, s0, 2047", "addi s1, s1, 1", "li t0, 1"]
    recent = []
    for _ in range(n):
        off = r.choice(recent) if recent and r.random() < 0.5 else 4 * r.randrange(1024)
        recent = (recent + [off])[-6:]
        base, imm = ("s0", off) if off < 2048 else ("s1", off - 2048)
        if r.random() < 0.35:
            lines.append("sw t0, %d(%s)" % (imm, base))
            lines.append("addi t0, t0, 1")
        else:
            lines.append("lw t1, %d(%s)" % (imm, base))
            lines.append("add t2, t2, t1")
    return "\n".join(lines) + "\n"


DUMP = ["--dump", "0x10000000:256", "--dump", "0x7fffff00:64"]


def main():
    scratch = tempfile.mkdtemp(prefix="riscv-cache-")
    failures, checks = [], 0
    try:
        _, sim, _ = build(os.path.join(scratch, "build"))
        programs = sorted(os.path.join(ROOT, "tests", "programs", f) for f in os.listdir(os.path.join(ROOT, "tests", "programs")) if f.endswith(".asm"))
        programs += sorted(os.path.join(ROOT, "examples", f) for f in os.listdir(os.path.join(ROOT, "examples")) if f.endswith(".asm"))
        for seed in range(6):
            path = os.path.join(scratch, "random%d.asm" % seed)
            open(path, "w").write(random_program(seed))
            programs.append(path)
        for prog in programs:
            name = os.path.basename(prog)
            for flags in MODELS:
                base = os.path.join(scratch, "base.json")
                subprocess.run([sim, "-q", "--json", base] + DUMP + flags + [prog], check=False)
                want = json.load(open(base))
                for cname, ic, dc, policy, wt in CONFIGS:
                    checks += 1
                    label = "%s %s %s" % (name, " ".join(flags) or "pipeline", cname)
                    trace, state = os.path.join(scratch, "t.jsonl"), os.path.join(scratch, "s.json")
                    cf = ["--icache", "%d:%d:%d" % ic, "--dcache", "%d:%d:%d" % dc, "--cache-policy", policy, "--mem-cycles", str(MEM)]
                    if wt:
                        cf.append("--write-through")
                    subprocess.run([sim, "-q", "--json", state, "--trace", trace] + DUMP + flags + cf + [prog], check=False)
                    got = json.load(open(state))
                    problems = []
                    # results unchanged
                    for k in ("registers", "memory", "exitCode", "console"):
                        if want["processes"][0].get(k) != got["processes"][0].get(k):
                            problems.append("%s differs from the run without caches" % k)
                    if want["stats"]["instructions"] != got["stats"]["instructions"]:
                        problems.append("instruction count differs")
                    # every access matches the model
                    models = {"i": Model(*ic, policy, wt), "d": Model(*dc, policy, wt)}
                    stall = 0
                    for line in open(trace):
                        c = json.loads(line)
                        for which, a in c.get("cache", {}).items():
                            m = models[which].access(a["addr"], a["write"])
                            stall += a["cycles"]
                            fields = ["hit", "set", "tag", "cycles"] + (["way"] if "way" in m else []) + \
                                     [k for k in ("evicted", "evictedAddr", "writeback", "allocated") if k in m or k in a]
                            diff = [k for k in fields if m.get(k, False) != a.get(k, False)]
                            if diff and len(problems) < 5:
                                problems.append("cycle %d %s-cache access 0x%x: %s" % (c["cycle"], which, a["addr"],
                                                ", ".join("%s %r vs model %r" % (k, a.get(k), m.get(k)) for k in diff)))
                    for which, key in (("i", "icache"), ("d", "dcache")):
                        if got["caches"][key]["stats"] != models[which].stats:
                            problems.append("%s totals %s vs model %s" % (key, got["caches"][key]["stats"], models[which].stats))
                    if got["stats"]["cacheStallCycles"] != stall:
                        problems.append("cacheStallCycles %d, accesses add up to %d" % (got["stats"]["cacheStallCycles"], stall))
                    if want["stats"]["cycles"] + stall != got["stats"]["cycles"]:
                        problems.append("cycles %d, want %d + %d stall" % (got["stats"]["cycles"], want["stats"]["cycles"], stall))
                    if problems:
                        failures.append((label, problems))
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
    for label, problems in failures:
        print("FAIL  " + label)
        for p in problems:
            print("        " + p)
    print("%d runs checked against the model: %d passed, %d failed" % (checks, checks - len(failures), len(failures)))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
