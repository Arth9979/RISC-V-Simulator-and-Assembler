// The WebAssembly module must behave exactly like the native rvsim: same final state and statistics
// for every test program in several CPU / memory configurations, and per-cycle stepping must reach the
// same end as one long run.
//
//   node tests/test_wasm.mjs <path to native rvsim>
//
// Build the module first: emcmake cmake -S . -B build-wasm && cmake --build build-wasm
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const rvsim = process.argv[2];
if (!rvsim) {
  console.error("usage: node tests/test_wasm.mjs <rvsim executable>");
  process.exit(2);
}
const createRvsim = (await import(new URL("../web/src/generated/rvsim.mjs", import.meta.url))).default;
const Module = await createRvsim();

const defaults = {
  model: "pipelined", forwarding: true, predictor: "2bit", btbEntries: 16, historyBits: 8, rasEntries: 0, virtualMemory: false, bare: false,
  pageSize: 256, frames: 16, tlbEntries: 4, policy: "lru", tlbPolicy: "lru", tlbFlush: false,
  faultCycles: 200, writebackCycles: 100, walkCycles: 10, switchCycles: 50, quantum: 100, scheduler: "rr",
  stackBytes: 8192, heapMaxBytes: 262144, maxCycles: 10000000,
  icache: false, dcache: false, icacheSize: 1024, icacheBlock: 16, icacheWays: 2, dcacheSize: 1024, dcacheBlock: 16, dcacheWays: 2,
  cachePolicy: "lru", writePolicy: "write-back", memoryCycles: 20,
};
const configs = {
  fwd: [{}, []],
  nofwd: [{ forwarding: false }, ["--no-forwarding"]],
  single: [{ model: "single-cycle" }, ["--single-cycle"]],
  "vm-lru": [{ virtualMemory: true, frames: 3, pageSize: 64, tlbEntries: 2 }, ["--vm", "--frames", "3", "--page-size", "64", "--tlb", "2"]],
  "vm-opt": [{ virtualMemory: true, frames: 2, pageSize: 64, policy: "opt" }, ["--vm", "--frames", "2", "--page-size", "64", "--policy", "opt"]],
  cache: [{ icache: true, dcache: true, icacheSize: 128, icacheBlock: 16, icacheWays: 2, dcacheSize: 64, dcacheBlock: 8, dcacheWays: 1, cachePolicy: "fifo", memoryCycles: 13 },
    ["--icache", "128:16:2", "--dcache", "64:8:1", "--cache-policy", "fifo", "--mem-cycles", "13"]],
  "gshare-ras": [{ predictor: "gshare", historyBits: 4, rasEntries: 4 }, ["--predictor", "gshare", "--history", "4", "--ras", "4"]],
  "vm-gshare-ras": [{ virtualMemory: true, frames: 2, pageSize: 64, predictor: "gshare", rasEntries: 2 }, ["--vm", "--frames", "2", "--page-size", "64", "--predictor", "gshare", "--ras", "2"]],
  "cache-wt-vm": [{ virtualMemory: true, frames: 3, pageSize: 64, dcache: true, dcacheSize: 128, dcacheBlock: 16, dcacheWays: 2, writePolicy: "write-through" },
    ["--vm", "--frames", "3", "--page-size", "64", "--dcache", "128:16:2", "--write-through"]],
};

function list(values) {
  const l = new Module.StringList();
  for (const v of values) l.push_back(v);
  return l;
}

function wasmRun(sources, options, stepwise, nice = []) {
  const sim = new Module.Simulator();
  try {
    const n = new Module.IntList();
    for (const v of nice) n.push_back(v);
    sim.setNice(n);
    n.delete();
    const loaded = JSON.parse(sim.load(list(sources), list(sources.map((_, i) => "p" + (i + 1))), { ...defaults, ...options }));
    if (!loaded.ok) throw new Error("load failed: " + JSON.stringify(loaded.errors));
    let status = "running";
    while (status === "running") status = JSON.parse(stepwise ? sim.step(7) : sim.run(1e9)).status;
    return JSON.parse(sim.state(false));
  } finally {
    sim.delete();
  }
}

function nativeRun(paths, flags, scratch) {
  const out = join(scratch, "state.json");
  execFileSync(rvsim, ["-q", "--json", out, ...flags, ...paths]);
  return JSON.parse(readFileSync(out, "utf8"));
}

function compare(a, b) {
  const errors = [];
  if (a.status !== b.status) errors.push(`status ${a.status} vs ${b.status}`);
  for (const k of Object.keys(b.stats)) if (k !== "cpi" && a.stats[k] !== b.stats[k]) errors.push(`stats.${k} ${a.stats[k]} vs ${b.stats[k]}`);
  b.processes.forEach((p, i) => {
    const q = a.processes[i];
    if (JSON.stringify(q.registers) !== JSON.stringify(p.registers)) errors.push(`pid ${p.pid} registers differ`);
    if (JSON.stringify(q.memory) !== JSON.stringify(p.memory)) errors.push(`pid ${p.pid} memory differs`);
    if (q.reason !== p.reason || q.exitCode !== p.exitCode || q.console !== p.console) errors.push(`pid ${p.pid} exit/console differ`);
    if (JSON.stringify(q.sched) !== JSON.stringify(p.sched)) errors.push(`pid ${p.pid} scheduling ${JSON.stringify(q.sched)} vs ${JSON.stringify(p.sched)}`);
  });
  return errors;
}

const scratch = mkdtempSync(join(tmpdir(), "rv-wasm-"));
let passed = 0, failed = 0;
function report(name, errors) {
  if (errors.length) { failed++; console.log(`  FAIL  ${name}\n        ${errors.join("\n        ")}`); }
  else { passed++; console.log(`  PASS  ${name}`); }
}

try {
  const cases = readdirSync(join(root, "tests", "programs")).filter((f) => f.endsWith(".asm") && f !== "encodings.asm")
    .map((f) => [f, [join(root, "tests", "programs", f)]]);
  cases.push(["two processes", ["iso_a", "iso_b"].map((p) => join(root, "tests", "vm_programs", p + ".asm"))]);
  for (const [name, paths] of cases) {
    const sources = paths.map((p) => readFileSync(p, "utf8"));
    for (const [mode, [options, flags]] of Object.entries(configs)) {
      const native = nativeRun(paths, flags, scratch);
      report(`${name} [${mode}]`, compare(wasmRun(sources, options, false), native));
    }
    report(`${name} [stepwise]`, compare(wasmRun(sources, {}, true), nativeRun(paths, [], scratch)));
  }

  // Schedulers: an interactive (sleeping) process next to a CPU-bound one, with nice values
  {
    const paths = ["cruncher", "interactive", "counter"].map((p) => join(root, "examples", "processes", p + ".asm"));
    const sources = paths.map((p) => readFileSync(p, "utf8"));
    for (const scheduler of ["rr", "fcfs", "priority", "cfs", "mlfq", "eevdf"]) {
      for (const [options, flags] of [[{}, []], [{ model: "single-cycle", quantum: 30 }, ["--single-cycle", "--quantum", "30"]]]) {
        const native = nativeRun(paths, [...flags, "--sched", scheduler, "--nice", "1:4", "--nice", "3:-2"], scratch);
        const errors = compare(wasmRun(sources, { ...options, scheduler }, false, [4, 0, -2]), native);
        if (native.config.scheduler !== scheduler) errors.push(`config.scheduler ${native.config.scheduler}`);
        report(`scheduler ${scheduler}${flags.length ? " single-cycle" : ""}`, errors);
      }
    }
  }

  const sim = new Module.Simulator();
  {
    const src = readFileSync(join(root, "examples", "bubblesort.asm"), "utf8");
    JSON.parse(sim.load(list([src]), list(["b"]), defaults));
    const r = JSON.parse(sim.run(1e9));
    const final = JSON.parse(sim.state(false)).stats.cycles;
    const cycles = r.cycles.map((c) => c.cycle);
    report("run keeps the last 256 cycles", r.cycles.length === 256 && cycles[255] === final && r.truncated === true &&
      cycles.every((c, i) => i === 0 || c > cycles[i - 1]) ? [] : [`${r.cycles.length} cycles, last ${cycles.at(-1)}, final ${final}, truncated ${r.truncated}`]);
    // once the program has ended, stepping records nothing (the timing diagram used to repeat the last cycle)
    const after = JSON.parse(sim.step(3));
    report("a step after the end records no cycle", after.status === "finished" && after.cycles.length === 0 && after.truncated === false
      ? [] : [`status ${after.status}, ${after.cycles.length} cycles, truncated ${after.truncated}`]);
    JSON.parse(sim.load(list([src]), list(["b"]), defaults));
    const short = JSON.parse(sim.step(10));
    report("a short step is not truncated", short.cycles.length === 10 && short.truncated === false ? [] : [`${short.cycles.length} cycles, truncated ${short.truncated}`]);

    // address translations: a data fault that evicts a dirty page, then the restart misses in the TLB and walks
    const paging = readFileSync(join(root, "examples", "paging.asm"), "utf8");
    const vmOpts = { ...defaults, virtualMemory: true, frames: 4, pageSize: 256, tlbEntries: 4 };
    JSON.parse(sim.load(list([paging]), list(["p"]), vmOpts));
    const steps = JSON.parse(sim.step(2000)).cycles;
    const faultAt = steps.findIndex((c) => c.xlate?.data?.fault && c.xlate.data.evicted?.dirty);
    const fault = steps[faultAt]?.xlate.data;
    const restart = steps.slice(faultAt + 1).find((c) => c.xlate?.data)?.xlate.data;
    const xerr = [];
    if (!fault) xerr.push("no data fault that evicted a dirty page");
    else {
      if (fault.paddr !== fault.frame * 256 + (fault.vaddr & 255) || fault.vpn !== fault.vaddr >>> 8) xerr.push(`fault ${JSON.stringify(fault)}`);
      if (!restart || restart.vaddr !== fault.vaddr || restart.tlb !== "miss" || restart.frame !== fault.frame || restart.cycles !== defaults.walkCycles)
        xerr.push(`restart ${JSON.stringify(restart)}`);
    }
    const hits = steps.filter((c) => c.xlate?.fetch?.tlb === "hit");
    if (!hits.length || hits.some((c) => c.xlate.fetch.cycles !== 0 || c.xlate.fetch.slot === undefined)) xerr.push("fetch hits");
    JSON.parse(sim.load(list([paging]), list(["p"]), defaults));
    if (JSON.parse(sim.step(200)).cycles.some((c) => c.xlate)) xerr.push("translations recorded with virtual memory off");
    report("cycles record address translations (virtual memory only)", xerr);

    // direction counters before and after training follow each predictor's rules
    const branches = readFileSync(join(root, "examples", "branches.asm"), "utf8");
    for (const predictor of ["1bit", "2bit", "gshare"]) {
      JSON.parse(sim.load(list([branches]), list(["b"]), { ...defaults, predictor }));
      const cycles = [];   // in chunks: a step returns only its last 256 cycles
      for (let r = { status: "running" }; r.status === "running";) { r = JSON.parse(sim.step(200)); cycles.push(...r.cycles); }
      const bps = cycles.filter((c) => c.bp?.branch).map((c) => c.bp);
      const cerr = [];
      const seen = new Set();
      for (const b of bps) {
        const max = predictor === "1bit" ? 1 : 3;
        const want = b.counterBefore === undefined
          ? (predictor === "1bit" ? +b.taken : b.taken ? 2 : 1)                       // a new BTB entry
          : predictor === "1bit" ? +b.taken : Math.max(0, Math.min(max, b.counterBefore + (b.taken ? 1 : -1)));
        if (b.counterAfter !== want) cerr.push(`pc ${b.pc}: ${b.counterBefore} -> ${b.counterAfter}, taken ${b.taken}`);
        if (predictor !== "gshare" && (b.counterBefore === undefined) === seen.has(b.pc)) cerr.push(`pc ${b.pc}: new entry ${b.counterBefore === undefined}`);
        if (b.counterBefore !== undefined && b.mispredicted !== ((b.counterBefore > max / 2) !== b.taken)) cerr.push(`pc ${b.pc}: mispredicted ${b.mispredicted}`);
        seen.add(b.pc);
      }
      if (!bps.length || (predictor === "gshare" && bps.some((b) => b.counterBefore === undefined))) cerr.push(`${bps.length} branches`);
      report(`cycles record the ${predictor} counter before and after training`, cerr.slice(0, 3));
    }

    const bps = new Module.UIntList();
    bps.push_back(0x20); // "sw t3, 0(t0)": the first store of a swap
    sim.setBreakpoints(bps);
    bps.delete();
    JSON.parse(sim.load(list([src]), list(["b"]), defaults));
    const first = JSON.parse(sim.run(1e9));
    const again = JSON.parse(sim.run(1e9));
    const last = first.cycles.at(-1);
    report("breakpoints set through the binding pause the run", first.status === "breakpoint" && last.breakpoint &&
      last.stages.IF.pc === 0x20 && again.status === "breakpoint" && again.cycle > first.cycle
      ? [] : [`${first.status} at ${first.cycle}, then ${again.status} at ${again.cycle}`]);
    const none = new Module.UIntList();
    sim.setBreakpoints(none);
    none.delete();

    // Per-process breakpoints: both processes run code from address 0; one set in pid 2 must not stop pid 1.
    const two = ["iso_a", "iso_b"].map((p) => readFileSync(join(root, "tests", "vm_programs", p + ".asm"), "utf8"));
    const uints = (values) => { const l = new Module.UIntList(); for (const v of values) l.push_back(v); return l; };
    const pids = uints([2]), pcs = uints([0x4]);
    sim.setProcessBreakpoints(pids, pcs);
    pids.delete();
    pcs.delete();
    JSON.parse(sim.load(list(two), list(["a", "b"]), { ...defaults, quantum: 5 }));
    const hit = JSON.parse(sim.run(1e9));
    const at = hit.cycles.at(-1);
    report("process breakpoints stop only in their process", hit.status === "breakpoint" && at.pid === 2 && at.stages.IF.pc === 0x4
      ? [] : [`${hit.status}, pid ${at?.pid}, pc ${at?.stages.IF.pc}`]);
    const empty = uints([]);
    sim.setProcessBreakpoints(empty, empty);
    empty.delete();
  }
  // Every cycle, including the datapath signals, matches the native --trace output.
  for (const [name, [options, flags]] of Object.entries({ fwd: configs.fwd, nofwd: configs.nofwd, "vm-lru": configs["vm-lru"], cache: configs.cache, "cache-wt-vm": configs["cache-wt-vm"], "gshare-ras": configs["gshare-ras"], "vm-gshare-ras": configs["vm-gshare-ras"] })) {
    for (const prog of ["hazards", "bubblesort", "syscalls", "predictors"]) {
      const path = join(root, "examples", prog + ".asm");
      const scratch = mkdtempSync(join(tmpdir(), "rvtrace-"));
      try {
        const trace = join(scratch, "trace.jsonl");
        execFileSync(rvsim, ["-q", "--trace", trace, ...flags, path]);
        const want = readFileSync(trace, "utf8").trim().split("\n");
        JSON.parse(sim.load(list([readFileSync(path, "utf8")]), list([prog + ".asm"]), { ...defaults, ...options }));
        const got = [];
        for (let status = "running"; status === "running";) {
          const r = JSON.parse(sim.step(1));
          got.push(...r.cycles.map((c) => JSON.stringify(c)));
          status = r.status;
        }
        const diff = want.findIndex((l, i) => JSON.stringify(JSON.parse(l)) !== got[i]);
        report(`per-cycle trace and datapath match native: ${prog} ${name}`,
          diff < 0 && got.length === want.length ? [] : [`first difference at cycle line ${diff} (${got.length} vs ${want.length} lines)`]);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    }
  }

  // Machine mode: traps, mret, the timer interrupt and wfi, cycle by cycle (pipelined and single-cycle).
  for (const [name, options, flags] of [["bare", { bare: true }, ["--bare"]], ["bare-single", { bare: true, model: "single-cycle" }, ["--bare", "--single-cycle"]]]) {
    const path = join(root, "examples", "machine-mode.asm");
    const trace = join(scratch, "bare.jsonl");
    const out = join(scratch, "bare.json");
    execFileSync(rvsim, ["-q", "--trace", trace, "--json", out, ...flags, path]);
    const want = readFileSync(trace, "utf8").trim().split("\n");
    JSON.parse(sim.load(list([readFileSync(path, "utf8")]), list(["machine-mode.asm"]), { ...defaults, ...options }));
    const got = [];
    for (let status = "running"; status === "running";) {
      const r = JSON.parse(sim.step(1));
      got.push(...r.cycles.map((c) => JSON.stringify(c)));
      status = r.status;
    }
    const diff = want.findIndex((l, i) => JSON.stringify(JSON.parse(l)) !== got[i]);
    const nat = JSON.parse(readFileSync(out, "utf8"));
    const st = JSON.parse(sim.state(false));
    report(`machine mode matches native, cycle by cycle: machine-mode ${name}`,
      diff < 0 && got.length === want.length && JSON.stringify(st.machine) === JSON.stringify(nat.machine)
        && st.processes[0].console === nat.processes[0].console && st.stats.interrupts > 0
        ? [] : [`first difference at line ${diff} (${got.length} vs ${want.length}); machine ${JSON.stringify(st.machine)}`]);
  }

  {
    // The predictor view: gshare's history and counters, and the return-address stack in the middle of a call.
    const src = ".text\nli s1, 3\nloop: call f\naddi s1, s1, -1\nbnez s1, loop\nli a7, 10\necall\nf: jal t0, g\nret\ng: jr t0\n";   // g links through t0, so f keeps ra
    JSON.parse(sim.load(list([src]), list(["calls.asm"]), { ...defaults, predictor: "gshare", historyBits: 3, rasEntries: 4 }));
    let deepest = 0;
    for (let status = "running"; status === "running";) {
      const r = JSON.parse(sim.step(1));
      deepest = Math.max(deepest, JSON.parse(sim.predictor()).ras.length);
      status = r.status;
    }
    const p = JSON.parse(sim.predictor());
    const st = JSON.parse(sim.state(false)).stats;
    report("predictor state shows gshare counters and the return-address stack",
      p.kind === "gshare" && p.historyBits === 3 && p.pht.length === 8 && p.rasEntries === 4 && deepest === 2 && p.ras.length === 0
        && st.returns === 6 && st.returnMispredictions === 0 ? [] : [JSON.stringify({ kind: p.kind, pht: p.pht, deepest, ras: p.ras, st })]);
    const bad = JSON.parse(sim.load(list([src]), list(["calls.asm"]), { ...defaults, predictor: "gshare", historyBits: 17 }));
    const bad2 = JSON.parse(sim.load(list([src]), list(["calls.asm"]), { ...defaults, predictor: "tage" }));
    report("bad predictor options are rejected", !bad.ok && !bad2.ok ? [] : [JSON.stringify([bad, bad2])]);
  }

  const asm = JSON.parse(sim.assemble(".text\naddi x1, x0, 1\nfoo x2\n"));
  report("assemble reports errors with line numbers",
    !asm.ok && asm.errors.length === 1 && asm.errors[0].line === 3 ? [] : [JSON.stringify(asm)]);
  const good = JSON.parse(sim.assemble(".text\nstart: li a0, 5\nj start\n"));
  report("assemble returns a listing", good.ok && good.listing.text.length === 2 && good.listing.symbols.start === 0 ? [] : [JSON.stringify(good)]);
  sim.delete();
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
