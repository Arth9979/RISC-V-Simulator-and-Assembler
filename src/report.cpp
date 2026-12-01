#include "report.hpp"

#include <cstdio>
#include <sstream>

namespace rv {

namespace {

// Minimal JSON writer: the caller emits keys and values in order; commas are handled here.
class Json {
public:
    Json &beginObject() { sep(); os_ << '{'; first_.push_back(true); return *this; }
    Json &endObject() { os_ << '}'; first_.pop_back(); return *this; }
    Json &beginArray() { sep(); os_ << '['; first_.push_back(true); return *this; }
    Json &endArray() { os_ << ']'; first_.pop_back(); return *this; }
    Json &key(const char *k) { sep(); str(k); os_ << ':'; afterKey_ = true; return *this; }
    Json &value(const std::string &s) { sep(); str(s); return *this; }
    Json &value(const char *s) { return value(std::string(s)); }
    Json &value(bool b) { sep(); os_ << (b ? "true" : "false"); return *this; }
    Json &value(uint64_t v) { sep(); os_ << v; return *this; }
    Json &value(uint32_t v) { return value(static_cast<uint64_t>(v)); }
    Json &value(int v) { sep(); os_ << v; return *this; }
    Json &value(double v) { sep(); char b[32]; std::snprintf(b, sizeof b, "%.4f", v); os_ << b; return *this; }
    template <class T> Json &field(const char *k, const T &v) { key(k); return value(v); }
    std::string str() const { return os_.str(); }

private:
    std::ostringstream os_;
    std::vector<bool> first_;
    bool afterKey_ = false;

    void sep() {
        if (afterKey_) { afterKey_ = false; return; }
        if (!first_.empty()) {
            if (!first_.back()) os_ << ',';
            first_.back() = false;
        }
    }
    void str(const std::string &s) {
        os_ << '"';
        for (unsigned char c : s) {
            switch (c) {
                case '"': os_ << "\\\""; break;
                case '\\': os_ << "\\\\"; break;
                case '\n': os_ << "\\n"; break;
                case '\r': os_ << "\\r"; break;
                case '\t': os_ << "\\t"; break;
                default:
                    if (c < 0x20) { char b[8]; std::snprintf(b, sizeof b, "\\u%04x", c); os_ << b; }
                    else os_ << c;
            }
        }
        os_ << '"';
    }
};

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

void writeStats(Json &j, const Stats &s) {
    j.key("stats").beginObject()
        .field("cycles", s.cycles).field("instructions", s.instructions).field("cpi", s.cpi())
        .field("alu", s.alu).field("loads", s.loads).field("stores", s.stores)
        .field("branches", s.branches).field("branchesTaken", s.branchesTaken).field("jumps", s.jumps)
        .field("system", s.system)
        .field("dataHazards", s.dataHazards).field("dataStallCycles", s.dataStallCycles)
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
        for (const std::string &e : m.eventLog()) j.value(e);
        j.endArray();
    }
    j.endObject();
    return j.str();
}

std::string cycleJson(const Machine &m) {
    const CycleInfo &ci = m.lastCycle();
    Json j;
    j.beginObject().field("cycle", m.stats().cycles).field("pid", ci.pid).field("pc", m.pc());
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
    j.key("events").beginArray();
    for (const std::string &e : ci.events) j.value(e);
    j.endArray();
    j.endObject();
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
