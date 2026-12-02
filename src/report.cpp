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
        .field("vmStallCycles", s.vmStallCycles).field("traps", s.traps).field("contextSwitches", s.contextSwitches)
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
        .field("predictor", c.predictor == PredictorKind::Static ? "static" : c.predictor == PredictorKind::OneBit ? "1bit" : "2bit")
        .field("btbEntries", c.btbEntries)
        .field("virtualMemory", c.virtualMemory);
    if (c.virtualMemory) {
        const vmm::Config &v = m.vm().config();
        j.field("pageSize", v.pageSize).field("frames", v.numFrames).field("tlbEntries", v.tlbEntries)
            .field("policy", vmm::policyName(v.policy)).field("tlbPolicy", vmm::tlbPolicyName(v.tlbPolicy))
            .field("quantum", v.quantum);
    }
    j.endObject();
    writeStats(j, m.stats());

    j.key("processes").beginArray();
    for (int pid : m.pids()) {
        const vmm::Process &p = m.vm().process(pid);
        j.beginObject().field("pid", pid).field("name", p.name).field("state", procState(p));
        if (p.state == vmm::PROC_TERMINATED) j.field("reason", p.termReason).field("exitCode", p.exitCode);
        j.field("pc", m.pcOf(pid)).field("instructions", p.stats.instructions).field("console", p.console);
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
    if (includeEvents) {
        j.key("events").beginArray();
        for (const Event &e : m.eventLog()) writeEvent(j, e);
        j.endArray();
    }
    j.endObject();
    return j.str();
}

std::string cycleJson(const Machine &m) { return cycleJson(m.lastCycle()); }

std::string cycleJson(const CycleInfo &ci) {
    Json j;
    j.beginObject().field("cycle", ci.cycle).field("pid", ci.pid).field("pc", ci.pc);
    if (ci.breakpoint) j.field("breakpoint", true);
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
    if (ci.bp.valid)
        j.key("bp").beginObject().field("index", ci.bp.index).field("pc", ci.bp.pc).field("hit", ci.bp.hit)
            .field("taken", ci.bp.taken).field("mispredicted", ci.bp.mispredicted).endObject();
    j.key("events").beginArray();
    for (const Event &e : ci.events) writeEvent(j, e);
    j.endArray();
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

std::string predictorJson(const Machine &m) {
    const BranchPredictor &bp = m.predictor();
    Json j;
    j.beginObject()
        .field("kind", bp.kind() == PredictorKind::Static ? "static" : bp.kind() == PredictorKind::OneBit ? "1bit" : "2bit")
        .key("entries").beginArray();
    for (const BranchPredictor::Entry &e : bp.entries())
        j.beginObject().field("valid", e.valid).field("pc", e.pc).field("target", e.target)
            .field("counter", static_cast<int>(e.counter)).endObject();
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
    char buf[160];
    os << "status: " << statusName(m.status()) << "\n";
    for (int pid : m.pids()) {
        const vmm::Process &p = m.vm().process(pid);
        os << "pid " << pid << " (" << p.name << "): ";
        if (p.state == vmm::PROC_TERMINATED) os << p.termReason << ", exit code " << p.exitCode;
        else os << procState(p);
        os << ", " << p.stats.instructions << " instructions\n";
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
