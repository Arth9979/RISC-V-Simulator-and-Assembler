// JavaScript interface to the simulator core (Emscripten / embind).
//
//   const sim = new Module.Simulator();
//   sim.assemble(source)                    -> {ok, errors: [{line, message}], listing}
//   sim.load([sources], [names], options)   -> {ok, errors: [{file, line, message}]}
//   sim.step(n)                             -> {status, cycle, cycles: [cycle, ...], truncated}
//                                              the last <= 256 cycles; truncated: older ones were dropped
//   sim.run(maxSteps)                       -> the same; once the program has ended, no cycles
//   sim.state(includeEvents)                -> the same JSON as `rvsim --json`
//   sim.memory(pid, addr, words)            -> [word, ...]
//   sim.events(start, max)                  -> {total, events: [...]}
//   sim.setBreakpoints(UIntList of pcs)     pause when one of them is fetched, in any process; kept across load()
//   sim.setProcessBreakpoints(pids, pcs)    the same, each address only in its process (pid 0: any)
//   sim.setNice(IntList)                    nice value of each process (index pid - 1), used by the next load()
//   sim.predictor(), sim.vm(), sim.listing(pid)
//
// Every method returns a JSON string; the caller parses it. Options are a plain object whose fields
// mirror the rvsim command-line options (see Options below).
#include <emscripten/bind.h>

#include <deque>
#include <memory>
#include <string>
#include <vector>

#include "../assembler.hpp"
#include "../json.hpp"
#include "../machine.hpp"
#include "../report.hpp"

using namespace rv;

namespace {

struct Options {
    std::string model = "pipelined";      // "pipelined" | "single-cycle"
    bool forwarding = true;
    std::string predictor = "2bit";       // "static" | "1bit" | "2bit" | "gshare"
    unsigned btbEntries = 16;
    unsigned historyBits = 8;             // gshare
    unsigned rasEntries = 0;              // 0 = no return-address stack
    bool virtualMemory = false;
    bool bare = false;                    // machine mode: the program handles its own traps
    unsigned pageSize = 256;
    unsigned frames = 16;
    unsigned tlbEntries = 4;
    std::string policy = "lru";           // "fifo" | "lru" | "clock" | "opt"
    std::string tlbPolicy = "lru";
    bool tlbFlush = false;
    unsigned faultCycles = 200, writebackCycles = 100, walkCycles = 10, switchCycles = 50;
    unsigned quantum = 100;
    std::string scheduler = "rr";         // "rr" | "fcfs" | "priority" | "cfs" | "mlfq" | "eevdf"
    unsigned stackBytes = 8192;
    unsigned heapMaxBytes = 262144;
    double maxCycles = 10000000;
    bool icache = false, dcache = false;
    unsigned icacheSize = 1024, icacheBlock = 16, icacheWays = 2;
    unsigned dcacheSize = 1024, dcacheBlock = 16, dcacheWays = 2;
    std::string cachePolicy = "lru";       // "lru" | "fifo"
    std::string writePolicy = "write-back"; // "write-back" | "write-through"
    unsigned memoryCycles = 20;
};

const unsigned kCycleHistory = 256;   // cycle records returned by one step()/run() call

std::string errorJson(const std::string &message) {
    Json j;
    j.beginObject().field("ok", false).key("errors").beginArray()
        .beginObject().field("file", "").field("line", 0).field("message", message).endObject()
        .endArray().endObject();
    return j.str();
}

class Simulator {
public:
    std::string assemble(const std::string &source) const {
        AssembleResult r = rv::assemble(source, "program.asm");
        Json j;
        j.beginObject().field("ok", r.ok()).key("errors").beginArray();
        for (const Diagnostic &d : r.errors) j.beginObject().field("line", d.line).field("message", d.message).endObject();
        j.endArray();
        if (r.ok()) j.key("listing").raw(listingJson(r.program));
        j.endObject();
        return j.str();
    }

    std::string load(const std::vector<std::string> &sources, const std::vector<std::string> &names, const Options &o) {
        machine_.reset();
        std::vector<Program> programs;
        Json j;
        bool ok = true;
        j.beginObject().key("errors").beginArray();
        for (size_t i = 0; i < sources.size(); i++) {
            std::string name = i < names.size() ? names[i] : "program" + std::to_string(i + 1);
            AssembleResult r = rv::assemble(sources[i], name);
            for (const Diagnostic &d : r.errors) j.beginObject().field("file", name).field("line", d.line).field("message", d.message).endObject();
            if (!r.ok()) { ok = false; continue; }
            r.program.name = name;
            programs.push_back(std::move(r.program));
        }
        MachineConfig cfg;
        std::string err;
        cfg.nice = nice_;
        if (ok && !configure(o, cfg, err)) { ok = false; j.beginObject().field("file", "").field("line", 0).field("message", err).endObject(); }
        if (ok) {
            std::unique_ptr<Machine> m(new Machine(cfg));
            if (!m->load(programs, err)) {
                ok = false;
                j.beginObject().field("file", "").field("line", 0).field("message", err).endObject();
            } else {
                machine_ = std::move(m);
                machine_->setBreakpoints(breakpoints_);
            }
        }
        j.endArray().field("ok", ok).endObject();
        return j.str();
    }

    std::string step(unsigned n) { return advance(n); }

    std::string run(double maxSteps) { return advance(maxSteps < 1 ? 1 : static_cast<uint64_t>(maxSteps)); }

    std::string state(bool includeEvents) const {
        if (!machine_) return errorJson("no program loaded");
        return stateJson(*machine_, defaultMemoryRanges(), includeEvents);
    }

    std::string memory(int pid, unsigned addr, unsigned words) const {
        if (!machine_) return "[]";
        Json j;
        j.beginArray();
        for (unsigned i = 0; i < words && i < 65536; i++) j.value(machine_->readWord(pid, addr + 4 * i));
        j.endArray();
        return j.str();
    }

    // Kernel event log entries [start, start + max), and the total count.
    std::string events(unsigned start, unsigned max) const {
        Json j;
        j.beginObject();
        if (!machine_) { j.field("total", 0).key("events").beginArray().endArray().endObject(); return j.str(); }
        const std::vector<Event> &log = machine_->eventLog();
        j.field("total", static_cast<uint64_t>(log.size())).key("events").beginArray();
        for (size_t i = start; i < log.size() && i < static_cast<size_t>(start) + max; i++) {
            const Event &e = log[i];
            j.beginObject().field("cycle", e.cycle).field("pid", e.pid).field("kind", eventKindName(e.kind)).field("text", e.text);
            if (e.hasAddr) j.field("addr", e.addr);
            j.endObject();
        }
        j.endArray().endObject();
        return j.str();
    }

    void setBreakpoints(const std::vector<unsigned> &pcs) {
        setProcessBreakpoints(std::vector<unsigned>(pcs.size(), 0), pcs);
    }

    void setProcessBreakpoints(const std::vector<unsigned> &pids, const std::vector<unsigned> &pcs) {
        breakpoints_.clear();
        for (size_t i = 0; i < pcs.size() && i < pids.size(); i++) breakpoints_.push_back({static_cast<int>(pids[i]), pcs[i]});
        if (machine_) machine_->setBreakpoints(breakpoints_);
    }

    void setNice(const std::vector<int> &nice) { nice_ = nice; }

    std::string predictor() const { return machine_ ? predictorJson(*machine_) : "null"; }
    std::string vm() const { return machine_ ? vmDetailJson(*machine_) : "null"; }
    std::string cache() const { return machine_ ? cacheDetailJson(*machine_) : "null"; }
    std::string listing(int pid) const { return machine_ ? listingJson(machine_->program(pid)) : "null"; }

private:
    std::unique_ptr<Machine> machine_;
    std::vector<Breakpoint> breakpoints_;
    std::vector<int> nice_;

    std::string advance(uint64_t n) {
        if (!machine_) return errorJson("no program loaded");
        // Keep the most recent cycles (all of them for short steps) for the pipeline diagram.
        std::deque<CycleInfo> recent;
        bool truncated = false;
        Status st = machine_->status();
        for (uint64_t done = 0; done < n; done++) {
            // finished or at the cycle limit: step() does nothing, and lastCycle() is the previous cycle again
            if (st != Status::Running && st != Status::Breakpoint) break;
            st = machine_->step();
            recent.push_back(machine_->lastCycle());
            if (recent.size() > kCycleHistory) {
                recent.pop_front();
                truncated = true;
            }
            if (st != Status::Running) break;
        }
        std::vector<std::string> cycles;
        for (const CycleInfo &ci : recent) cycles.push_back(cycleJson(ci));
        Json j;
        j.beginObject().field("status", statusName(st)).field("cycle", machine_->stats().cycles).key("cycles").beginArray();
        for (const std::string &c : cycles) j.raw(c);
        j.endArray().field("truncated", truncated).endObject();
        return j.str();
    }

    static bool configure(const Options &o, MachineConfig &c, std::string &err) {
        if (o.model == "pipelined") c.model = CpuModel::Pipelined;
        else if (o.model == "single-cycle") c.model = CpuModel::SingleCycle;
        else { err = "unknown CPU model '" + o.model + "'"; return false; }
        c.forwarding = o.forwarding;
        if (!parsePredictor(o.predictor, c.predictor)) { err = "unknown predictor '" + o.predictor + "'"; return false; }
        c.btbEntries = o.btbEntries;
        if (o.historyBits < 1 || o.historyBits > kMaxHistoryBits) { err = "history bits must be 1..16"; return false; }
        if (o.rasEntries > kMaxRasEntries) { err = "return-address stack must be 0..64 entries"; return false; }
        c.historyBits = o.historyBits;
        c.rasEntries = o.rasEntries;
        c.virtualMemory = o.virtualMemory;
        c.bare = o.bare;
        c.vm.pageSize = o.pageSize;
        c.vm.numFrames = o.frames;
        c.vm.tlbEntries = o.tlbEntries;
        if (!vmm::parsePolicy(o.policy, c.vm.policy)) { err = "unknown replacement policy '" + o.policy + "'"; return false; }
        c.vm.tlbPolicy = o.tlbPolicy == "fifo" ? vmm::TLB_FIFO : vmm::TLB_LRU;
        c.vm.tlbFlushOnSwitch = o.tlbFlush;
        c.vm.faultCycles = o.faultCycles;
        c.vm.writebackCycles = o.writebackCycles;
        c.vm.tlbMissCycles = o.walkCycles;
        c.vm.switchCycles = o.switchCycles;
        c.vm.quantum = o.quantum;
        if (!parseSchedPolicy(o.scheduler, c.sched)) { err = "unknown scheduler '" + o.scheduler + "'"; return false; }
        c.vm.stackBytes = o.stackBytes;
        c.vm.heapMaxBytes = o.heapMaxBytes;
        c.maxCycles = o.maxCycles < 1 ? 1 : static_cast<uint64_t>(o.maxCycles);
        if (o.cachePolicy != "lru" && o.cachePolicy != "fifo") { err = "unknown cache policy '" + o.cachePolicy + "'"; return false; }
        if (o.writePolicy != "write-back" && o.writePolicy != "write-through") { err = "unknown write policy '" + o.writePolicy + "'"; return false; }
        auto cache = [&](bool on, unsigned size, unsigned block, unsigned ways) {
            CacheConfig k;
            k.enabled = on;
            k.sizeBytes = size;
            k.blockBytes = block;
            k.ways = ways;
            k.replacement = o.cachePolicy == "lru" ? CacheReplacement::Lru : CacheReplacement::Fifo;
            k.write = o.writePolicy == "write-back" ? WritePolicy::WriteBack : WritePolicy::WriteThrough;
            return k;
        };
        c.icache = cache(o.icache, o.icacheSize, o.icacheBlock, o.icacheWays);
        c.dcache = cache(o.dcache, o.dcacheSize, o.dcacheBlock, o.dcacheWays);
        c.memoryCycles = o.memoryCycles;
        return true;
    }
};

}  // namespace

EMSCRIPTEN_BINDINGS(rvsim) {
    using namespace emscripten;
    register_vector<std::string>("StringList");
    register_vector<unsigned>("UIntList");
    register_vector<int>("IntList");
    value_object<Options>("Options")
        .field("model", &Options::model)
        .field("forwarding", &Options::forwarding)
        .field("predictor", &Options::predictor)
        .field("btbEntries", &Options::btbEntries)
        .field("historyBits", &Options::historyBits)
        .field("rasEntries", &Options::rasEntries)
        .field("virtualMemory", &Options::virtualMemory)
        .field("bare", &Options::bare)
        .field("pageSize", &Options::pageSize)
        .field("frames", &Options::frames)
        .field("tlbEntries", &Options::tlbEntries)
        .field("policy", &Options::policy)
        .field("tlbPolicy", &Options::tlbPolicy)
        .field("tlbFlush", &Options::tlbFlush)
        .field("faultCycles", &Options::faultCycles)
        .field("writebackCycles", &Options::writebackCycles)
        .field("walkCycles", &Options::walkCycles)
        .field("switchCycles", &Options::switchCycles)
        .field("quantum", &Options::quantum)
        .field("scheduler", &Options::scheduler)
        .field("stackBytes", &Options::stackBytes)
        .field("heapMaxBytes", &Options::heapMaxBytes)
        .field("maxCycles", &Options::maxCycles)
        .field("icache", &Options::icache)
        .field("dcache", &Options::dcache)
        .field("icacheSize", &Options::icacheSize)
        .field("icacheBlock", &Options::icacheBlock)
        .field("icacheWays", &Options::icacheWays)
        .field("dcacheSize", &Options::dcacheSize)
        .field("dcacheBlock", &Options::dcacheBlock)
        .field("dcacheWays", &Options::dcacheWays)
        .field("cachePolicy", &Options::cachePolicy)
        .field("writePolicy", &Options::writePolicy)
        .field("memoryCycles", &Options::memoryCycles);
    class_<Simulator>("Simulator")
        .constructor<>()
        .function("assemble", &Simulator::assemble)
        .function("load", &Simulator::load)
        .function("step", &Simulator::step)
        .function("run", &Simulator::run)
        .function("state", &Simulator::state)
        .function("memory", &Simulator::memory)
        .function("events", &Simulator::events)
        .function("setBreakpoints", &Simulator::setBreakpoints)
        .function("setProcessBreakpoints", &Simulator::setProcessBreakpoints)
        .function("setNice", &Simulator::setNice)
        .function("predictor", &Simulator::predictor)
        .function("vm", &Simulator::vm)
        .function("cache", &Simulator::cache)
        .function("listing", &Simulator::listing);
}
