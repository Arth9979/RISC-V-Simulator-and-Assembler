// rvsim: run RV32IM programs (.asm/.s are assembled on the fly, .mc files are loaded).
// Several programs run as separate processes. See --help.
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

#include "../machine.hpp"
#include "../report.hpp"

namespace {

bool parseCache(const std::string &s, rv::CacheConfig &c) {
    uint64_t v[3] = {0, 16, 2};
    size_t start = 0;
    for (int k = 0; k < 3; k++) {
        size_t colon = s.find(':', start);
        std::string part = s.substr(start, colon == std::string::npos ? std::string::npos : colon - start);
        if (part.empty() || part.find_first_not_of("0123456789") != std::string::npos) return false;
        v[k] = std::strtoull(part.c_str(), nullptr, 10);
        if (v[k] > 0xFFFFFFFFull) return false;
        if (colon == std::string::npos) break;
        start = colon + 1;
        if (k == 2) return false;
    }
    c.enabled = true;
    c.sizeBytes = static_cast<uint32_t>(v[0]);
    c.blockBytes = static_cast<uint32_t>(v[1]);
    c.ways = static_cast<uint32_t>(v[2]);
    return true;
}

const char *kUsage = R"(usage: rvsim [options] program.asm|program.mc [more programs...]

CPU
  --single-cycle, --no-pipeline   one instruction per cycle instead of the 5-stage pipeline
  --no-forwarding                 pipeline without forwarding paths
  --predictor P                   branch predictor: static (always not taken), 1bit, 2bit (a counter per
                                  BTB entry; the default) or gshare (2-bit counters indexed by pc XOR the
                                  global branch history)
  --btb N                         branch target buffer entries (default 16)
  --history N                     gshare history bits, 1..16 (default 8: 256 counters)
  --ras N                         return-address stack entries, 0..64 (default 0: off)
  --bare                          machine mode: the program owns the machine and handles its own traps
                                  (mtvec, mret, the CLINT timer, a console at 0x03000000, halt at 0x03000004)
  --max-cycles N                  stop after N cycles (default 10000000; exit code 3)
  --break [PID:]ADDR              pause when the instruction at ADDR is fetched (repeatable); with PID,
                                  only in that process (every process's code starts at 0)
Processes (each program file runs as its own process)
  --sched POLICY                  scheduler: rr (round-robin, the default), fcfs (first-come first-served),
                                  priority (by nice value), cfs (Linux's Completely Fair Scheduler),
                                  mlfq (multi-level feedback queue) or eevdf (Linux 6.6+)
  --quantum N                     time slice in instructions (default 100); for cfs, the target latency;
                                  for mlfq, the top queue's slice (the next ones get 2x and 4x)
  --nice PID:N                    nice value of a process, -20 (favoured) .. 19, for priority, cfs, eevdf
                                  (repeatable; default 0)
  A program can give up the CPU with ecall 32: sleep(a0 cycles), or yield with a0 = 0.
Memory (same address space in every mode; --vm adds paging)
  --vm                            demand paging with the options below
  --page-size N  --frames N  --tlb N  --policy fifo|lru|clock|opt  --tlb-policy fifo|lru  --tlb-flush
  --fault-cycles N  --wb-cycles N  --walk-cycles N  --switch-cycles N
  --stack-bytes N  --heap-max N
  (the older --vm-<name> spellings are accepted too)
Caches (off by default; timing only, they never change results)
  --icache SIZE[:BLOCK[:WAYS]]    instruction cache, e.g. 1024:16:2 (block 16 and 2 ways by default)
  --dcache SIZE[:BLOCK[:WAYS]]    data cache
  --cache SIZE[:BLOCK[:WAYS]]     both
  --cache-policy lru|fifo         replacement (default lru)
  --write-through                 write-through, no-write-allocate (default write-back, write-allocate)
  --mem-cycles N                  memory latency for a miss, a write-back or a write-through store (default 20)
Output
  --json FILE      write the final state as JSON ("-" for stdout)
  --trace FILE     write one JSON line per cycle
  --dump ADDR:N    include N words from ADDR in the JSON memory dump (repeatable; replaces the default)
  -q, --quiet      no summary on stdout

Exit status: 0 finished (or stopped at a breakpoint), 1 load error, 2 bad usage, 3 cycle limit reached.
)";

bool parseU64(const std::string &s, uint64_t &out) {
    if (s.empty()) return false;
    char *end = nullptr;
    unsigned long long v = std::strtoull(s.c_str(), &end, 0);
    if (*end != '\0') return false;
    out = v;
    return true;
}

}  // namespace

int main(int argc, char **argv) {
    rv::MachineConfig cfg;
    std::vector<std::string> inputs;
    std::string jsonPath, tracePath;
    std::vector<rv::MemoryRange> ranges;
    bool quiet = false;
    std::vector<rv::Breakpoint> breakpoints;

    for (int i = 1; i < argc; i++) {
        std::string a = argv[i];
        if (a.compare(0, 5, "--vm-") == 0) a = "--" + a.substr(5);        // --vm-frames -> --frames
        auto value = [&](uint64_t &out) {
            if (i + 1 >= argc || !parseU64(argv[i + 1], out)) {
                std::cerr << "rvsim: " << a << " needs a number\n";
                std::exit(2);
            }
            i++;
        };
        auto text = [&]() -> std::string {
            if (i + 1 >= argc) { std::cerr << "rvsim: " << a << " needs a value\n"; std::exit(2); }
            return argv[++i];
        };
        uint64_t n = 0;
        if (a == "-h" || a == "--help") { std::cout << kUsage; return 0; }
        else if (a == "--single-cycle" || a == "--no-pipeline") cfg.model = rv::CpuModel::SingleCycle;
        else if (a == "--no-forwarding") cfg.forwarding = false;
        else if (a == "--predictor") {
            std::string p = text();
            if (!rv::parsePredictor(p, cfg.predictor)) {
                std::cerr << "rvsim: unknown predictor '" << p << "' (static, 1bit, 2bit or gshare)\n";
                return 2;
            }
        }
        else if (a == "--btb") { value(n); cfg.btbEntries = static_cast<unsigned>(n); }
        else if (a == "--history") {
            value(n);
            if (n < 1 || n > rv::kMaxHistoryBits) { std::cerr << "rvsim: --history must be 1..16\n"; return 2; }
            cfg.historyBits = static_cast<unsigned>(n);
        }
        else if (a == "--ras") {
            value(n);
            if (n > rv::kMaxRasEntries) { std::cerr << "rvsim: --ras must be 0..64\n"; return 2; }
            cfg.rasEntries = static_cast<unsigned>(n);
        }
        else if (a == "--max-cycles") { value(n); cfg.maxCycles = n; }
        else if (a == "--break") {
            std::string b = text();
            size_t colon = b.find(':');
            uint64_t pid = 0, pc = 0;
            if ((colon != std::string::npos && (!parseU64(b.substr(0, colon), pid) || pid > 0x7FFFFFFF)) ||
                !parseU64(colon == std::string::npos ? b : b.substr(colon + 1), pc) || pc > 0xFFFFFFFFull) {
                std::cerr << "rvsim: --break expects [PID:]ADDR\n";
                return 2;
            }
            breakpoints.push_back({static_cast<int>(pid), static_cast<uint32_t>(pc)});
        }
        else if (a == "--icache" || a == "--dcache" || a == "--cache") {
            rv::CacheConfig c;
            if (!parseCache(text(), c)) { std::cerr << "rvsim: " << a << " expects SIZE[:BLOCK[:WAYS]]\n"; return 2; }
            if (a != "--dcache") { c.replacement = cfg.icache.replacement; c.write = cfg.icache.write; cfg.icache = c; }
            if (a != "--icache") { rv::CacheConfig d = c; d.replacement = cfg.dcache.replacement; d.write = cfg.dcache.write; cfg.dcache = d; }
        }
        else if (a == "--cache-policy") {
            std::string p = text();
            if (p != "lru" && p != "fifo") { std::cerr << "rvsim: unknown cache policy '" << p << "'\n"; return 2; }
            cfg.icache.replacement = cfg.dcache.replacement = p == "lru" ? rv::CacheReplacement::Lru : rv::CacheReplacement::Fifo;
        }
        else if (a == "--write-through") cfg.icache.write = cfg.dcache.write = rv::WritePolicy::WriteThrough;
        else if (a == "--mem-cycles") { value(n); cfg.memoryCycles = static_cast<uint32_t>(n); }
        else if (a == "--vm") cfg.virtualMemory = true;
        else if (a == "--bare") cfg.bare = true;
        else if (a == "--page-size") { value(n); cfg.vm.pageSize = static_cast<uint32_t>(n); }
        else if (a == "--frames") { value(n); cfg.vm.numFrames = static_cast<uint32_t>(n); }
        else if (a == "--tlb") { value(n); cfg.vm.tlbEntries = static_cast<uint32_t>(n); }
        else if (a == "--policy") {
            std::string p = text();
            if (!vmm::parsePolicy(p, cfg.vm.policy)) { std::cerr << "rvsim: unknown policy '" << p << "'\n"; return 2; }
        }
        else if (a == "--tlb-policy") cfg.vm.tlbPolicy = text() == "fifo" ? vmm::TLB_FIFO : vmm::TLB_LRU;
        else if (a == "--tlb-flush") cfg.vm.tlbFlushOnSwitch = true;
        else if (a == "--fault-cycles") { value(n); cfg.vm.faultCycles = static_cast<uint32_t>(n); }
        else if (a == "--wb-cycles") { value(n); cfg.vm.writebackCycles = static_cast<uint32_t>(n); }
        else if (a == "--walk-cycles") { value(n); cfg.vm.tlbMissCycles = static_cast<uint32_t>(n); }
        else if (a == "--switch-cycles") { value(n); cfg.vm.switchCycles = static_cast<uint32_t>(n); }
        else if (a == "--sched") {
            std::string p = text();
            if (!rv::parseSchedPolicy(p, cfg.sched)) { std::cerr << "rvsim: unknown scheduler '" << p << "' (rr, fcfs, priority, cfs, mlfq or eevdf)\n"; return 2; }
        }
        else if (a == "--nice") {
            std::string b = text();
            size_t colon = b.find(':');
            uint64_t pid = 0;
            long v = 0;
            char *end = nullptr;
            if (colon != std::string::npos) v = std::strtol(b.c_str() + colon + 1, &end, 10);
            if (colon == std::string::npos || !parseU64(b.substr(0, colon), pid) || pid < 1 || pid > 64 || end == b.c_str() + colon + 1 ||
                *end || v < -20 || v > 19) {
                std::cerr << "rvsim: --nice expects PID:N with N from -20 to 19\n";
                return 2;
            }
            if (cfg.nice.size() < pid) cfg.nice.resize(pid, 0);
            cfg.nice[pid - 1] = static_cast<int>(v);
        }
        else if (a == "--quantum") { value(n); cfg.vm.quantum = static_cast<uint32_t>(n); }
        else if (a == "--stack-bytes") { value(n); cfg.vm.stackBytes = static_cast<uint32_t>(n); }
        else if (a == "--heap-max") { value(n); cfg.vm.heapMaxBytes = static_cast<uint32_t>(n); }
        else if (a == "--json") jsonPath = text();
        else if (a == "--trace") tracePath = text();
        else if (a == "--dump") {
            std::string d = text();
            size_t colon = d.find(':');
            uint64_t base = 0, count = 0;
            if (colon == std::string::npos || !parseU64(d.substr(0, colon), base) || !parseU64(d.substr(colon + 1), count) ||
                base > 0xFFFFFFFFull || count > 65536) {
                std::cerr << "rvsim: --dump expects ADDR:WORDS\n";
                return 2;
            }
            ranges.push_back({static_cast<uint32_t>(base), static_cast<uint32_t>(count)});
        }
        else if (a == "-q" || a == "--quiet") quiet = true;
        else if (a == "--input") inputs.push_back(text());
        else if (!a.empty() && a[0] == '-') { std::cerr << "rvsim: unknown option " << a << "\n" << kUsage; return 2; }
        else inputs.push_back(a);
    }
    if (inputs.empty()) { std::cerr << kUsage; return 2; }
    if (ranges.empty()) ranges = rv::defaultMemoryRanges();

    std::vector<rv::Program> programs;
    for (const std::string &path : inputs) {
        rv::Program p;
        std::string err;
        if (!rv::loadProgramFile(path, p, err)) {
            std::cerr << err << (err.empty() || err.back() == '\n' ? "" : "\n");
            return 1;
        }
        programs.push_back(std::move(p));
    }

    rv::Machine m(cfg);
    std::string err;
    if (!m.load(programs, err)) {
        std::cerr << "rvsim: " << err << "\n";
        return 2;
    }

    m.setBreakpoints(breakpoints);
    std::ofstream trace;
    if (!tracePath.empty()) {
        trace.open(tracePath, std::ios::binary);
        if (!trace) { std::cerr << "rvsim: cannot write " << tracePath << "\n"; return 1; }
    }
    rv::Status st;
    if (trace.is_open()) {
        while ((st = m.step()) == rv::Status::Running || st == rv::Status::Breakpoint) {
            trace << rv::cycleJson(m) << "\n";
            if (st == rv::Status::Breakpoint) break;
        }
        if (st != rv::Status::Breakpoint) trace << rv::cycleJson(m) << "\n";
    } else {
        st = m.run();
    }

    if (!jsonPath.empty()) {
        std::string json = rv::stateJson(m, ranges);
        if (jsonPath == "-") {
            std::cout << json << "\n";
        } else {
            std::ofstream f(jsonPath, std::ios::binary);
            if (!f) { std::cerr << "rvsim: cannot write " << jsonPath << "\n"; return 1; }
            f << json << "\n";
        }
    }
    if (!quiet && jsonPath != "-") std::cout << rv::summaryText(m);
    if (st == rv::Status::CycleLimit) {
        std::cerr << "rvsim: stopped after " << m.stats().cycles << " cycles (cycle limit; does the program terminate?)\n";
        return 3;
    }
    return 0;
}
