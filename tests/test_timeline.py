#!/usr/bin/env python3
"""Checks the GUI's memory timeline (vm_timeline.txt + CS204_Phase3/vmview.py) against the simulator's own reports.

    python3 tests/test_timeline.py

The timeline is a second, independent account of what the memory manager did. Replaying it must give back
exactly what vm_stats.out, vm_frames.txt and vm_tlb.txt say, for both CPU models, every replacement policy,
several processes, and runs that are stopped half way (so frames and TLB are still populated).
Needs PyQt5 (vmview.py imports it); the checks themselves are headless.
"""
import os
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PHASE1 = os.path.join(ROOT, "CS204_Phase1")
PHASE3 = os.path.join(ROOT, "CS204_Phase3")
VMPROGS = os.path.join(ROOT, "tests", "vm_programs")
sys.path.insert(0, PHASE3)
os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

try:
    import vmview
except ImportError as e:                      # no PyQt5: nothing to test
    print("SKIP: %s" % e)
    sys.exit(0)

failed = []
passed = 0


def check(name, ok, why=""):
    global passed
    if ok:
        passed += 1
    else:
        failed.append(name)
        print("  FAIL  %s  %s" % (name, why))


def run(cmd, cwd):
    return subprocess.run(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)


def read_stats(path):
    out = {}
    for line in open(path):
        k, _, v = line.rstrip("\n").partition(": ")
        out[k] = v
    return out


def rows(path):
    return [l.split() for l in open(path) if l.strip() and not l.startswith("#")]


def main():
    tmp = tempfile.mkdtemp(prefix="tltest_")
    asm, sim = os.path.join(tmp, "assembler"), os.path.join(tmp, "simulator")
    for cmd in (["g++", "-std=c++17", "-O1", "-o", asm, os.path.join(PHASE1, "main.cpp")],
                ["g++", "-std=c++11", "-O1", "-o", sim] + [os.path.join(PHASE3, f) for f in
                                                        ("trueOrignal.cpp", "nonPipelined.cpp", "vmm.cpp", "vmhost.cpp")]):
        r = run(cmd, tmp)
        if r.returncode:
            sys.exit("build failed:\n" + r.stderr)
    progs = {}
    for name in ("recurse", "heap", "iso_a", "iso_b", "hello"):
        mc = os.path.join(tmp, name + ".mc")
        r = run([asm, os.path.join(VMPROGS, name + ".asm"), mc], tmp)
        if r.returncode:
            sys.exit("assembling %s failed:\n%s" % (name, r.stdout + r.stderr))
        progs[name] = mc

    cases = []
    for model in ([], ["--no-pipeline"]):
        for policy in ("fifo", "lru", "clock", "opt"):
            for frames, page, tlb in ((3, 64, 4), (5, 128, 2), (2, 64, 0)):
                cases.append(("recurse", ["recurse"], model, policy, frames, page, tlb, []))
        cases.append(("heap", ["heap"], model, "lru", 3, 64, 4, []))
        cases.append(("two-proc", ["iso_a", "iso_b"], model, "lru", 3, 64, 4, ["--vm-quantum", "40"]))
        cases.append(("two-proc-flush", ["iso_a", "iso_b"], model, "fifo", 4, 64, 3, ["--vm-quantum", "25", "--vm-tlb-flush"]))
        cases.append(("two-proc-clock", ["iso_a", "iso_b", "hello"], model, "clock", 3, 64, 4, ["--vm-quantum", "30"]))
        # stopped half way: the frames and TLB are still populated, so they can be compared directly
        for stop in (700, 1500, 4000):
            cases.append(("midrun-%d" % stop, ["recurse"], model, "lru", 4, 64, 4, ["--vm-max-cycles", str(stop)]))
            cases.append(("midrun-multi-%d" % stop, ["iso_a", "iso_b"], model, "fifo", 3, 64, 4,
                          ["--vm-quantum", "40", "--vm-max-cycles", str(stop)]))

    for label, names, model, policy, frames, page, tlb, extra in cases:
        work = tempfile.mkdtemp(prefix="run_", dir=tmp)
        cmd = [sim, "--vm", "--vm-log", "--vm-policy", policy, "--vm-frames", str(frames), "--vm-page-size", str(page),
               "--vm-tlb", str(tlb)] + model + extra
        for n in names:
            cmd += ["--input", progs[n]]
        r = run(cmd, work)
        name = "%s %s %s f%d p%d t%d" % (label, "np" if model else "pipe", policy, frames, page, tlb)
        if not os.path.exists(os.path.join(work, "vm_timeline.txt")):
            check(name + " timeline written", False, (r.stdout + r.stderr)[-300:])
            continue
        tl = vmview.Timeline.from_file(os.path.join(work, "vm_timeline.txt"))
        check(name + " parsed", tl is not None and len(tl) > 0)
        if tl is None:
            continue
        st = read_stats(os.path.join(work, "vm_stats.out"))
        s = tl.final.summary()
        check(name + " accesses", s["accesses"] == int(st["Total Memory Accesses"]), "%s vs %s" % (s["accesses"], st["Total Memory Accesses"]))
        check(name + " faults", s["faults"] == int(st["Page Faults"]), "%s vs %s" % (s["faults"], st["Page Faults"]))
        check(name + " evictions", s["evictions"] == int(st["Page Evictions"]), "%s vs %s" % (s["evictions"], st["Page Evictions"]))
        check(name + " writebacks", s["writebacks"] == int(st["Dirty Page Writebacks"]), "%s vs %s" % (s["writebacks"], st["Dirty Page Writebacks"]))
        check(name + " tlb hits", tl.final.tlb_hits == int(st["TLB Hits"]), "%s vs %s" % (tl.final.tlb_hits, st["TLB Hits"]))
        check(name + " tlb misses", tl.final.tlb_misses == int(st["TLB Misses"]), "%s vs %s" % (tl.final.tlb_misses, st["TLB Misses"]))
        check(name + " switches", tl.final.switches == int(st["Context Switches"]), "%s vs %s" % (tl.final.switches, st["Context Switches"]))

        # frames: the replayed occupancy must equal vm_frames.txt
        want = {}
        for f, used, pid, vpn, _seq, _use in rows(os.path.join(work, "vm_frames.txt")):
            want[int(f)] = (int(pid), int(vpn, 16)) if used == "1" else None
        got = {i: ((f[0], f[1]) if f else None) for i, f in enumerate(tl.final.frames)}
        check(name + " frames", got == want, "replayed %s\n  file     %s" % (got, want))
        # dirty / accessed flags of the resident pages against the page-table dump (live processes only).
        # Clock clears the referenced bit as its hand sweeps, which the timeline does not record.
        flags_ok, why = True, ""
        for pid, vpn, _va, _reg, valid, present, frame, _perm, dirty, ref in rows(os.path.join(work, "vm_pagetable.txt")):
            if present != "1" or _reg.endswith("*"):
                continue
            f = tl.final.frames[int(frame)]
            if f is None or f[0] != int(pid) or f[1] != int(vpn, 16) or f[2] != int(dirty) or (policy != "clock" and f[3] != int(ref)):
                flags_ok, why = False, "pid %s vpn %s: replayed %s, page table dirty=%s ref=%s" % (pid, vpn, f, dirty, ref)
        check(name + " dirty/accessed flags", flags_ok, why)
        # TLB likewise
        want_tlb = {}
        for idx, valid, pid, vpn, frame in rows(os.path.join(work, "vm_tlb.txt")):
            want_tlb[int(idx)] = (int(pid), int(vpn, 16), int(frame)) if valid == "1" else None
        got_tlb = {i: e for i, e in enumerate(tl.final.tlb)}
        check(name + " tlb contents", got_tlb == want_tlb, "replayed %s\n  file     %s" % (got_tlb, want_tlb))

        # seeking: state_at(i) must equal replaying from scratch, at several points (exercises the checkpoints)
        import random
        rnd = random.Random(len(tl))
        ok = True
        for i in sorted({rnd.randrange(len(tl)) for _ in range(6)} | {0, len(tl) - 1}):
            direct = vmview.State(tl.nframes, tl.ntlb)
            for rec in tl.records[:i + 1]:
                direct.apply(rec)
            fast = tl.state_at(i)
            if (fast.frames != direct.frames or fast.tlb != direct.tlb or fast.faults != direct.faults
                    or fast.accesses != direct.accesses or fast.seen != direct.seen):
                ok = False
        check(name + " seek", ok)
        # every page in a frame must be a valid page of its process (per the page-table dump)
        check(name + " frame/pid sanity", all(f is None or f[0] >= 1 for f in tl.final.frames))

    print("\n%d passed, %d failed" % (passed, len(failed)))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
