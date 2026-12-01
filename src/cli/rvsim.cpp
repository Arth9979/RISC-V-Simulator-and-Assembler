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

const char *kUsage = R"(usage: rvsim [options] program.asm|program.mc [more programs...]

CPU
  --single-cycle, --no-pipeline   one instruction per cycle instead of the 5-stage pipeline
  --no-forwarding                 pipeline without forwarding paths
  --predictor static|1bit|2bit    branch predictor (default 2bit)
  --btb N                         branch target buffer entries (default 16)
  --max-cycles N                  stop after N cycles (default 10000000; exit code 3)
  --break ADDR                    pause when the instruction at ADDR is fetched (repeatable)
Memory (same address space in every mode; --vm adds paging)
  --vm                            demand paging with the options below
  --page-size N  --frames N  --tlb N  --policy fifo|lru|clock|opt  --tlb-policy fifo|lru  --tlb-flush
  --fault-cycles N  --wb-cycles N  --walk-cycles N  --switch-cycles N  --quantum N
  --stack-bytes N  --heap-max N
  (the older --vm-<name> spellings are accepted too)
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
    std::vector<uint32_t> breakpoints;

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
            if (p == "static") cfg.predictor = rv::PredictorKind::Static;
            else if (p == "1bit") cfg.predictor = rv::PredictorKind::OneBit;
            else if (p == "2bit") cfg.predictor = rv::PredictorKind::TwoBit;
            else { std::cerr << "rvsim: unknown predictor '" << p << "'\n"; return 2; }
        }
        else if (a == "--btb") { value(n); cfg.btbEntries = static_cast<unsigned>(n); }
        else if (a == "--max-cycles") { value(n); cfg.maxCycles = n; }
        else if (a == "--break") { value(n); breakpoints.push_back(static_cast<uint32_t>(n)); }
        else if (a == "--vm") cfg.virtualMemory = true;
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
