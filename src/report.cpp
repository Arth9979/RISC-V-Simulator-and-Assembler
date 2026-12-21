#include "report.hpp"

#include <cstdio>
#include <sstream>

#include "json.hpp"

namespace rv {

namespace {

const char *stageName(Stage s) {
    static const char *names[] = {"IF", "ID", "EX", "MEM", "WB"};
    return names[static_cast<int>(s)];
}

const char *procState(const vmm::Process &p) {
    switch (p.state) {
        case vmm::PROC_READY: return "ready";
        case vmm::PROC_RUNNING: return "running";
        case vmm::PROC_TERMINATED: return "terminated";
        case vmm::PROC_SLEEPING: return "sleeping";
    }
    return "?";
}

void writeEvent(Json &j, const Event &e) {
    j.beginObject().field("cycle", e.cycle).field("pid", e.pid).field("kind", eventKindName(e.kind)).field("text", e.text);
    if (e.hasAddr) j.field("addr", e.addr);
    j.endObject();
}

void writeStats(Json &j, const Stats &s) {
    j.key("stats").beginObject()
        .field("cycles", s.cycles).field("instructions", s.instructions).field("cpi", s.cpi())
        .field("alu", s.alu).field("mulDiv", s.mulDiv).field("loads", s.loads).field("stores", s.stores)
        .field("branches", s.branches).field("branchesTaken", s.branchesTaken).field("jumps", s.jumps)
        .field("system", s.system)
        .field("dataHazards", s.dataHazards).field("dataStallCycles", s.dataStallCycles)
        .field("loadUseStalls", s.loadUseStalls).field("rawStalls", s.rawStalls)
        .field("forwardExMem", s.forwardExMem).field("forwardMemWbEx", s.forwardMemWbEx).field("forwardMemWbMem", s.forwardMemWbMem)
        .field("mispredictions", s.mispredictions).field("controlStallCycles", s.controlStallCycles)
        .field("returns", s.returns).field("returnMispredictions", s.returnMispredictions)
        .field("interrupts", s.interrupts).field("serializeCycles", s.serializeCycles)
        .field("vmStallCycles", s.vmStallCycles).field("cacheStallCycles", s.cacheStallCycles).field("traps", s.traps).field("contextSwitches", s.contextSwitches)
        .field("idleCycles", s.idleCycles)
        .endObject();
}

void writeSlot(Json &j, const Slot &s) {
    j.beginObject().field("valid", s.valid);
    if (s.valid) {
        j.field("pc", s.pc).field("seq", s.seq);
        if (s.trap == Trap::None || s.trap == Trap::Ecall || s.trap == Trap::Ebreak || s.trap == Trap::Illegal)
            j.field("word", s.in.raw).field("text", disassemble(s.in, s.pc));
        if (s.trap != Trap::None) j.field("trap", trapName(s.trap));
        if (s.mispredicted) j.field("mispredicted", true);
    }
    j.endObject();
}

void writeCacheConfig(Json &j, const CacheConfig &c) {
    j.field("size", c.sizeBytes).field("block", c.blockBytes).field("ways", c.ways).field("sets", c.sets())
        .field("replacement", replacementName(c.replacement)).field("write", writePolicyName(c.write));
}

void writeCacheStats(Json &j, const CacheStats &s) {
    j.key("stats").beginObject().field("accesses", s.accesses).field("reads", s.reads).field("writes", s.writes)
        .field("hits", s.hits).field("misses", s.misses).field("evictions", s.evictions).field("writebacks", s.writebacks)
        .field("memoryWrites", s.memoryWrites).field("stallCycles", s.stallCycles).endObject();
}

void writeCacheAccess(Json &j, const char *key, const CacheAccess &a) {
    if (!a.valid) return;
    j.key(key).beginObject().field("addr", a.addr).field("vaddr", a.vaddr).field("write", a.write).field("hit", a.hit).field("set", a.set)
        .field("way", a.way).field("tag", a.tag).field("offset", a.offset).field("cycles", a.cycles);
    if (a.allocated) j.field("allocated", true);
    if (a.evicted) j.field("evicted", true).field("evictedAddr", a.evictedAddr).field("writeback", a.writeback);
    j.endObject();
}

void writeControl(Json &j, const Control &c) {
    j.key("control").beginObject().field("regWrite", c.regWrite).field("memRead", c.memRead).field("memWrite", c.memWrite)
        .field("branch", c.branch).field("jump", c.jump).field("srcA", srcAName(c.srcA)).field("srcB", srcBName(c.srcB))
        .field("result", resultSrcName(c.result)).field("aluOp", c.aluOp).endObject();
}

// 0: the pipeline register's own value, 1: EX/MEM, 2: MEM/WB
int forwardSelect(const CycleInfo &ci, Stage to, uint8_t reg) {
    for (const Forward &f : ci.forwards)
        if (f.to == to && f.reg == reg) return f.from == Stage::MEM ? 1 : 2;
    return 0;
}

// Every signal of the pipelined datapath during this cycle (see Control in isa.hpp for the datapath).
void writeDatapath(Json &j, const CycleInfo &ci) {
    const Slot &f = ci.stage[0], &d = ci.stage[1], &e = ci.stage[2], &m = ci.stage[3], &w = ci.stage[4];
    auto ok = [](const Slot &s) { return s.valid && s.trap == Trap::None; };
    const char *pcSrc = ci.trapTaken ? "trap" : ci.flushed ? "ex" : ci.stalled || !f.valid ? "hold"
                      : f.predicted != f.pc + 4 ? "btb" : "pc+4";
    j.key("datapath").beginObject().field("pcSrc", pcSrc).field("nextPc", ci.pc);
    j.key("hazard").beginObject().field("stall", ci.stalled).field("flush", ci.flushed).field("trap", ci.trapTaken).endObject();
    if (f.valid) {
        j.key("if").beginObject().field("pc", f.pc).field("pcPlus4", f.pc + 4).field("predicted", f.predicted).field("btbHit", f.btbHit);
        if (f.fromRas) j.field("fromRas", true);
        if (f.trap == Trap::None || f.trap == Trap::Ecall || f.trap == Trap::Ebreak || f.trap == Trap::Illegal) j.field("instr", f.in.raw);
        j.endObject();
    }
    if (d.valid && d.trap != Trap::FetchFault && d.trap != Trap::MisalignedFetch && d.trap != Trap::EndOfProgram) {
        j.key("id").beginObject().field("pc", d.pc).field("instr", d.in.raw).field("rd", static_cast<int>(d.in.rd))
            .field("rs1", static_cast<int>(d.in.rs1)).field("rs2", static_cast<int>(d.in.rs2)).field("imm", static_cast<uint32_t>(d.in.imm));
        if (!ci.stalled && d.trap == Trap::None) j.field("rs1Value", d.a).field("rs2Value", d.b);
        writeControl(j, control(d.in.op));
        j.endObject();
    }
    if (ok(e)) {
        const Control c = control(e.in.op);
        const uint32_t srcA = c.srcA == SrcA::Rs1 ? e.a : c.srcA == SrcA::Pc ? e.pc : 0;
        const uint32_t srcB = c.srcB == SrcB::Rs2 ? e.b : static_cast<uint32_t>(e.in.imm);
        j.key("ex").beginObject().field("pc", e.pc).field("pcPlus4", e.pc + 4).field("rd", static_cast<int>(e.in.rd))
            .field("rs1", static_cast<int>(e.in.rs1)).field("rs2", static_cast<int>(e.in.rs2)).field("imm", static_cast<uint32_t>(e.in.imm))
            .field("rs1Read", ci.exReadA).field("rs2Read", ci.exReadB)
            .field("forwardA", readsRs1(e.in.op) ? forwardSelect(ci, Stage::EX, e.in.rs1) : 0)
            .field("forwardB", readsRs2(e.in.op) ? forwardSelect(ci, Stage::EX, e.in.rs2) : 0)
            .field("rs1Value", e.a).field("rs2Value", e.b).field("srcA", srcA).field("srcB", srcB)
            .field("aluResult", aluOutput(e.in, e.pc, e.a, e.b))
            .field("branchTarget", e.pc + static_cast<uint32_t>(e.in.imm))
            .field("nextPc", e.ex.nextPc).field("predicted", e.predicted).field("taken", e.ex.taken).field("mispredicted", e.mispredicted);
        writeControl(j, c);
        j.endObject();
    }
    if (m.valid && (m.trap == Trap::None || ci.trapTaken)) {
        const Control c = control(m.in.op);
        j.key("mem").beginObject().field("pc", m.pc).field("rd", static_cast<int>(m.in.rd)).field("pcPlus4", m.pc + 4)
            .field("aluResult", aluOutput(m.in, m.pc, m.a, m.b)).field("rs2Read", ci.memReadB)
            .field("forwardStore", c.memWrite ? forwardSelect(ci, Stage::MEM, m.in.rs2) != 0 : false)
            .field("writeData", m.b);
        if (ci.mem.valid && !ci.mem.write) j.field("readData", ci.mem.value).field("loaded", m.result);
        if (ci.mem.valid) j.field("addr", ci.mem.addr).field("size", ci.mem.size);
        if (ci.trapTaken) j.field("trap", true);
        writeControl(j, c);
        j.endObject();
    }
    if (ok(w)) {
        const Control c = control(w.in.op);
        j.key("wb").beginObject().field("pc", w.pc).field("rd", static_cast<int>(w.in.rd)).field("result", w.result)
            .field("regWrite", c.regWrite).field("resultSrc", resultSrcName(c.result)).endObject();
    }
    j.endObject();
}

}  // namespace

std::vector<MemoryRange> defaultMemoryRanges() {
    return {{DATA_BASE, 64}, {vmm::STACK_END - 256, 64}};
}

std::string stateJson(const Machine &m, const std::vector<MemoryRange> &ranges, bool includeEvents) {
    const MachineConfig &c = m.config();
    Json j;
    j.beginObject();
    j.field("status", statusName(m.status()));
    j.key("config").beginObject()
        .field("model", c.model == CpuModel::Pipelined ? "pipelined" : "single-cycle")
        .field("forwarding", c.forwarding)
        .field("predictor", predictorName(c.predictor))
        .field("btbEntries", c.btbEntries);
    if (c.predictor == PredictorKind::Gshare) j.field("historyBits", c.historyBits);
    j.field("rasEntries", c.rasEntries)
        .field("virtualMemory", c.virtualMemory)
        .field("bare", c.bare)
        .field("scheduler", schedPolicyName(c.sched)).field("quantum", c.vm.quantum);
    const std::pair<const char *, const CacheConfig *> configs[] = {{"icache", &c.icache}, {"dcache", &c.dcache}};
    for (const auto &cc : configs)
        if (cc.second->enabled) { j.key(cc.first).beginObject(); writeCacheConfig(j, *cc.second); j.endObject(); }
    if (c.icache.enabled || c.dcache.enabled) j.field("memoryCycles", c.memoryCycles);
    if (c.virtualMemory) {
        const vmm::Config &v = m.vm().config();
        j.field("pageSize", v.pageSize).field("frames", v.numFrames).field("tlbEntries", v.tlbEntries)
            .field("policy", vmm::policyName(v.policy)).field("tlbPolicy", vmm::tlbPolicyName(v.tlbPolicy));
    }
    j.endObject();
    writeStats(j, m.stats());
    if (c.bare) {
        const CsrState &r = m.csrs();
        j.key("machine").beginObject().field("priv", r.priv == Priv::Machine ? "M" : "U")
            .field("mstatus", r.mstatus).field("mtvec", r.mtvec).field("mscratch", r.mscratch).field("mepc", r.mepc)
            .field("mcause", r.mcause).field("mtval", r.mtval).field("mie", r.mie).field("mip", m.csrValue(csr::MIP))
            .field("mtime", m.mtime()).field("mtimecmp", r.mtimecmp).field("msip", r.msip).endObject();
    }

    j.key("readyQueue").beginArray();   // ready processes in arrival order (the running one is not in it)
    for (int pid : m.readyQueue()) j.value(pid);
    j.endArray();

    j.key("processes").beginArray();
    for (int pid : m.pids()) {
        const vmm::Process &p = m.vm().process(pid);
        j.beginObject().field("pid", pid).field("name", p.name).field("state", procState(p));
        if (p.state == vmm::PROC_TERMINATED) j.field("reason", p.termReason).field("exitCode", p.exitCode);
        j.field("pc", m.pcOf(pid)).field("instructions", p.stats.instructions).field("console", p.console);
        const SchedInfo &si = m.sched(pid);
        j.key("sched").beginObject().field("nice", si.nice).field("weight", si.weight).field("vruntime", si.virtualRuntime())
            .field("runCycles", si.runCycles).field("waitCycles", m.waitCycles(pid)).field("sleepCycles", si.sleepCycles)
            .field("firstRun", si.firstRun).field("end", si.end);
        if (p.state == vmm::PROC_SLEEPING) j.field("wakeAt", si.wakeAt);
        if (m.config().sched == SchedPolicy::Mlfq) j.field("level", si.level).field("used", si.used);
        if (m.config().sched == SchedPolicy::Eevdf) j.field("deadline", si.virtualDeadline()).field("lag", m.lag(pid));
        j.endObject();
        j.key("registers").beginArray();
        for (unsigned r = 0; r < 32; r++) j.value(m.reg(pid, r));
        j.endArray();
        j.key("memory").beginArray();
        for (const MemoryRange &mr : ranges) {
            j.beginObject().field("base", mr.base).key("words").beginArray();
            for (uint32_t i = 0; i < mr.words; i++) j.value(m.readWord(pid, mr.base + 4 * i));
            j.endArray().endObject();
        }
        j.endArray();
        if (c.virtualMemory) {
            const vmm::ProcStats &s = p.stats;
            j.key("vm").beginObject().field("pageFaults", s.faults).field("tlbHits", s.tlbHits)
                .field("tlbMisses", s.tlbMisses).field("evictions", s.evictions).field("writebacks", s.writebacks).endObject();
        }
        j.endObject();
    }
    j.endArray();

    if (c.virtualMemory) {
        const vmm::Stats &s = m.vm().stats();
        j.key("vm").beginObject()
            .field("accesses", s.accesses()).field("pageFaults", s.faults)
            .field("faultsNonresident", s.faultsNonresident).field("faultsInvalid", s.faultsInvalid)
            .field("faultsProtection", s.faultsProtection).field("tlbHits", s.tlbHits).field("tlbMisses", s.tlbMisses)
            .field("evictions", s.evictions).field("writebacks", s.writebacks).field("pageLoads", s.pageLoads)
            .field("zeroFills", s.zeroFills).field("extraCycles", s.extraCycles).field("contextSwitches", s.contextSwitches)
            .endObject();
    }
    if (m.icache() || m.dcache()) {
        j.key("caches").beginObject();
        if (m.icache()) { j.key("icache").beginObject(); writeCacheStats(j, m.icache()->stats()); j.endObject(); }
        if (m.dcache()) { j.key("dcache").beginObject(); writeCacheStats(j, m.dcache()->stats()); j.endObject(); }
        j.endObject();
    }
    if (includeEvents) {
        j.key("events").beginArray();
        for (const Event &e : m.eventLog()) writeEvent(j, e);
        j.endArray();
    }
    j.endObject();
    return j.str();
}

std::string cycleJson(const Machine &m) { return cycleJson(m.lastCycle()); }

// {type, vaddr, vpn, tlb: hit|miss|none, slot, frame, paddr, cycles[, fault, evicted: {pid, vpn, dirty}]}
static void writeTranslation(Json &j, const char *key, const vmm::Translation &x) {
    if (!x.valid) return;
    j.key(key).beginObject().field("type", x.type == 'F' ? "fetch" : x.type == 'W' ? "write" : "read")
        .field("vaddr", x.vaddr).field("vpn", x.vpn);
    if (x.fault) {
        j.field("fault", true);
        if (x.evictedPid >= 0)
            j.key("evicted").beginObject().field("pid", x.evictedPid).field("vpn", x.evictedVpn).field("dirty", x.evictedDirty).endObject();
    } else {
        j.field("tlb", x.tlb == 'H' ? "hit" : x.tlb == 'M' ? "miss" : "none");
        if (x.tlbSlot >= 0) j.field("slot", x.tlbSlot);
    }
    j.field("frame", x.frame).field("paddr", x.paddr).field("cycles", x.cycles).endObject();
}

std::string cycleJson(const CycleInfo &ci) {
    Json j;
    j.beginObject().field("cycle", ci.cycle).field("pid", ci.pid).field("pc", ci.pc);
    if (ci.breakpoint) j.field("breakpoint", true);
    if (ci.bare) j.field("priv", ci.priv == Priv::Machine ? "M" : "U");
    if (ci.interrupt) j.field("interrupt", true);
    if (ci.serialized) j.field("serialized", true);
    j.key("stages").beginObject();
    for (int s = 0; s < 5; s++) {
        j.key(stageName(static_cast<Stage>(s)));
        writeSlot(j, ci.stage[s]);
    }
    j.endObject();
    j.field("stalled", ci.stalled).field("flushed", ci.flushed);
    j.key("forwards").beginArray();
    for (const Forward &f : ci.forwards)
        j.beginObject().field("to", stageName(f.to)).field("reg", static_cast<int>(f.reg)).field("from", stageName(f.from))
            .field("value", f.value).endObject();
    j.endArray();
    if (ci.mem.valid)
        j.key("mem").beginObject().field("write", ci.mem.write).field("addr", ci.mem.addr)
            .field("size", ci.mem.size).field("value", ci.mem.value).endObject();
    if (ci.bp.valid) {
        j.key("bp").beginObject().field("index", ci.bp.index).field("pc", ci.bp.pc).field("hit", ci.bp.hit)
            .field("taken", ci.bp.taken).field("mispredicted", ci.bp.mispredicted).field("branch", ci.bp.branch);
        if (ci.bp.isReturn) j.field("return", true).field("fromRas", ci.bp.fromRas);
        if (ci.bp.gshare) j.field("pht", ci.bp.pht).field("history", ci.bp.history);
        if (ci.bp.counterAfter >= 0) {
            if (ci.bp.counterBefore >= 0) j.field("counterBefore", ci.bp.counterBefore);
            j.field("counterAfter", ci.bp.counterAfter);
        }
        j.endObject();
    }
    j.key("events").beginArray();
    for (const Event &e : ci.events) writeEvent(j, e);
    j.endArray();
    if (ci.icache.valid || ci.dcache.valid) {
        j.key("cache").beginObject();
        writeCacheAccess(j, "i", ci.icache);
        writeCacheAccess(j, "d", ci.dcache);
        j.endObject();
    }
    if (ci.xlateFetch.valid || ci.xlateData.valid) {
        j.key("xlate").beginObject();
        writeTranslation(j, "fetch", ci.xlateFetch);
        writeTranslation(j, "data", ci.xlateData);
        j.endObject();
    }
    if (ci.pipelined) writeDatapath(j, ci);
    j.endObject();
    return j.str();
}

std::string listingJson(const Program &p) {
    Json j;
    j.beginObject().key("text").beginArray();
    for (size_t i = 0; i < p.text.size(); i++) {
        uint32_t pc = TEXT_BASE + 4 * static_cast<uint32_t>(i);
        j.beginObject().field("pc", pc).field("word", p.text[i]).field("text", disassemble(decode(p.text[i]), pc));
        if (i < p.source.size()) j.field("line", p.source[i].line).field("source", p.source[i].text);
        j.endObject();
    }
    j.endArray();
    j.key("symbols").beginObject();
    for (const auto &s : p.symbols) j.field(s.first.c_str(), s.second);
    j.endObject();
    j.field("dataBytes", static_cast<uint64_t>(p.data.size()));
    j.endObject();
    return j.str();
}

std::string cacheDetailJson(const Machine &m) {
    Json j;
    j.beginObject().field("memoryCycles", m.config().memoryCycles);
    const std::pair<const char *, const Cache *> caches[] = {{"icache", m.icache()}, {"dcache", m.dcache()}};
    for (const auto &kc : caches) {
        j.key(kc.first);
        const Cache *c = kc.second;
        if (!c) { j.raw("null"); continue; }
        j.beginObject();
        writeCacheConfig(j, c->config());
        j.field("offsetBits", c->offsetBits()).field("indexBits", c->indexBits());
        writeCacheStats(j, c->stats());
        // lines, set-major: [valid, dirty, tag, lastUse, loaded]
        j.key("lines").beginArray();
        for (const CacheLine &l : c->lines()) {
            j.beginArray().value(l.valid).value(l.dirty).value(l.tag).value(static_cast<uint64_t>(l.lastUse))
                .value(static_cast<uint64_t>(l.loaded)).endArray();
        }
        j.endArray().endObject();
    }
    j.endObject();
    return j.str();
}

std::string predictorJson(const Machine &m) {
    const BranchPredictor &bp = m.predictor();
    Json j;
    j.beginObject()
        .field("kind", predictorName(bp.kind()))
        .key("entries").beginArray();
    for (const BranchPredictor::Entry &e : bp.entries())
        j.beginObject().field("valid", e.valid).field("pc", e.pc).field("target", e.target)
            .field("counter", static_cast<int>(e.counter)).endObject();
    j.endArray();
    if (bp.kind() == PredictorKind::Gshare) {
        j.field("historyBits", bp.historyBits()).field("history", bp.history()).key("pht").beginArray();
        for (uint8_t c : bp.pht()) j.value(static_cast<int>(c));
        j.endArray();
    }
    j.field("rasEntries", bp.rasEntries()).key("ras").beginArray();   // top first
    for (uint32_t r : bp.ras()) j.value(r);
    j.endArray().endObject();
    return j.str();
}

std::string vmDetailJson(const Machine &m) {
    const vmm::VMM &vm = m.vm();
    Json j;
    j.beginObject().field("pageSize", vm.pageSize()).field("policy", vmm::policyName(vm.config().policy))
        .field("clockHand", vm.clockHand());
    j.key("frames").beginArray();
    for (const vmm::Frame &f : vm.frames()) {
        j.beginObject().field("allocated", f.allocated);
        if (f.allocated) {
            const vmm::Process &p = vm.process(f.pid);
            auto it = p.pt.find(f.vpn);
            j.field("pid", f.pid).field("vpn", f.vpn).field("loadSeq", f.loadSeq).field("lastUse", f.lastUse);
            if (it != p.pt.end()) j.field("dirty", it->second.dirty).field("referenced", it->second.referenced);
        }
        j.endObject();
    }
    j.endArray();
    j.key("tlb").beginArray();
    for (const vmm::TlbEntry &e : vm.tlb()) {
        j.beginObject().field("valid", e.valid);
        if (e.valid) j.field("pid", e.pid).field("vpn", e.vpn).field("frame", e.frame).field("stamp", e.stamp).field("loadSeq", e.loadSeq);
        j.endObject();
    }
    j.endArray();
    j.key("processes").beginArray();
    for (int pid : vm.pids()) {
        const vmm::Process &p = vm.process(pid);
        const std::map<uint32_t, vmm::PTE> &table = p.state == vmm::PROC_TERMINATED ? p.finalPt : p.pt;
        j.beginObject().field("pid", pid).field("name", p.name).field("heapStart", p.heapStart).field("heapBreak", p.heapBreak)
            .key("regions").beginArray();
        for (const vmm::Region &r : p.regions)
            j.beginObject().field("name", r.name).field("start", r.start).field("end", r.end)
                .field("read", r.read).field("write", r.write).field("exec", r.exec).endObject();
        j.endArray().key("pages").beginArray();
        for (const auto &e : table)
            j.beginObject().field("vpn", e.first).field("present", e.second.present).field("frame", e.second.frame)
                .field("read", e.second.read).field("write", e.second.write).field("exec", e.second.exec)
                .field("dirty", e.second.dirty).field("referenced", e.second.referenced).endObject();
        j.endArray().endObject();
    }
    j.endArray().endObject();
    return j.str();
}

std::string summaryText(const Machine &m) {
    std::ostringstream os;
    const Stats &s = m.stats();
    char buf[256];
    os << "status: " << statusName(m.status()) << "\n";
    for (int pid : m.pids()) {
        const vmm::Process &p = m.vm().process(pid);
        os << "pid " << pid << " (" << p.name << "): ";
        if (p.state == vmm::PROC_TERMINATED) os << p.termReason << ", exit code " << p.exitCode;
        else os << procState(p);
        os << ", " << p.stats.instructions << " instructions\n";
        if (m.pids().size() > 1 || s.idleCycles) {
            const SchedInfo &si = m.sched(pid);
            if (m.config().sched == SchedPolicy::Mlfq) os << "  queue " << si.level << ": ran ";
            else os << "  nice " << si.nice << ": ran ";
            os << si.runCycles << " cycles, waited " << m.waitCycles(pid) << ", slept " << si.sleepCycles;
            if (si.firstRun >= 0) os << "; first ran at cycle " << si.firstRun;
            if (si.end >= 0) os << ", finished at " << si.end;
            os << "\n";
        }
        if (!p.console.empty()) os << "  output: " << p.console << (p.console.back() == '\n' ? "" : "\n");
        for (unsigned r = 0; r < 32; r++) {
            uint32_t v = m.reg(pid, r);
            if (!v) continue;
            std::snprintf(buf, sizeof buf, "  %-4s %-5s = 0x%08x (%d)\n", regName(r).c_str(), ("(" + regName(r, true) + ")").c_str(),
                          static_cast<unsigned>(v), static_cast<int>(v));
            os << buf;
        }
    }
    std::snprintf(buf, sizeof buf, "cycles %llu, instructions %llu, CPI %.3f\n", static_cast<unsigned long long>(s.cycles),
                  static_cast<unsigned long long>(s.instructions), s.cpi());
    os << buf;
    std::snprintf(buf, sizeof buf, "data stalls %llu, mispredictions %llu (%llu cycles lost)\n",
                  static_cast<unsigned long long>(s.dataStallCycles), static_cast<unsigned long long>(s.mispredictions),
                  static_cast<unsigned long long>(s.controlStallCycles));
    os << buf;
    const std::pair<const char *, const Cache *> caches[] = {{"I-cache", m.icache()}, {"D-cache", m.dcache()}};
    for (const auto &kc : caches) {
        if (!kc.second) continue;
        const CacheStats &c = kc.second->stats();
        std::snprintf(buf, sizeof buf, "%s: %llu accesses, %llu hits (%.1f%%), %llu misses, %llu write-backs, %llu stall cycles\n", kc.first,
                      static_cast<unsigned long long>(c.accesses), static_cast<unsigned long long>(c.hits),
                      c.accesses ? 100.0 * static_cast<double>(c.hits) / static_cast<double>(c.accesses) : 0.0,
                      static_cast<unsigned long long>(c.misses), static_cast<unsigned long long>(c.writebacks),
                      static_cast<unsigned long long>(c.stallCycles));
        os << buf;
    }
    if (m.config().virtualMemory) {
        const vmm::Stats &v = m.vm().stats();
        std::snprintf(buf, sizeof buf, "page faults %llu, TLB hits %llu / misses %llu, evictions %llu, VM stall cycles %llu\n",
                      static_cast<unsigned long long>(v.faults), static_cast<unsigned long long>(v.tlbHits),
                      static_cast<unsigned long long>(v.tlbMisses), static_cast<unsigned long long>(v.evictions),
                      static_cast<unsigned long long>(s.vmStallCycles));
        os << buf;
    }
    return os.str();
}

}  // namespace rv
