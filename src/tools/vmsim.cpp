// vmsim: drives the virtual memory manager without a CPU.
//   workloads / benchmarks :  vmsim --workload locality --pages 64 --frames 16 --compare
//   replay a trace         :  vmsim --trace refs.txt --frames 8 --policy clock
//   correctness checks     :  vmsim --selftest
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <map>
#include <sstream>

#include "../vmm.hpp"

using namespace vmm;

struct TraceRef { int pid; int type; uint32_t addr; };   // type: 0 read, 1 write, 2 fetch

// ---------------------------------------------------------------------------- deterministic random numbers
struct Rng {
    uint32_t s;
    explicit Rng(uint32_t seed) : s(seed ? seed : 0x9E3779B9u) {}
    uint32_t next() { s ^= s << 13; s ^= s >> 17; s ^= s << 5; return s; }
    uint32_t below(uint32_t n) { return n ? next() % n : 0; }
};

struct Options {
    Config cfg;
    std::string workload = "locality";
    std::string traceFile, dumpTrace, logFile;
    uint32_t pages = 32, refs = 2000, procs = 1, loopPages = 6, writePercent = 30, seed = 1;
    std::vector<uint32_t> frameList;
    bool compare = false, csv = false, selftest = false;
};

static std::vector<TraceRef> genWorkload(const Options &o) {
    std::vector<TraceRef> out;
    uint32_t ps = o.cfg.pageSize;
    std::vector<Rng> rng;
    for (uint32_t p = 0; p < o.procs; p++) rng.push_back(Rng(o.seed * 7919u + p * 104729u + 1));
    std::vector<uint32_t> idx(o.procs, 0);
    uint32_t hot = std::max<uint32_t>(1, o.pages / 5);
    uint32_t chunk = o.procs > 1 ? 20 : 1;
    uint32_t perProc = o.refs / o.procs;
    for (uint32_t done = 0; done < perProc; done += chunk) {
        for (uint32_t p = 0; p < o.procs; p++) {
            for (uint32_t c = 0; c < chunk && idx[p] < perProc; c++, idx[p]++) {
                uint32_t i = idx[p], page = 0;
                Rng &r = rng[p];
                if (o.workload == "seq") page = (i / 4) % o.pages;
                else if (o.workload == "random") page = r.below(o.pages);
                else if (o.workload == "loop") page = i % std::min(o.loopPages, o.pages);
                else {   // locality / multi: 80% of references go to a hot set that drifts every 200 references
                    uint32_t base = ((i / 200) * hot) % o.pages;
                    page = r.below(100) < 80 ? (base + r.below(hot)) % o.pages : r.below(o.pages);
                }
                TraceRef t;
                t.pid = (int)p + 1;
                t.type = r.below(100) < o.writePercent ? 1 : 0;
                t.addr = DATA_BASE + page * ps + (r.below(ps / 4) * 4);
                out.push_back(t);
            }
        }
    }
    return out;
}

static bool loadTrace(const std::string &path, std::vector<TraceRef> &out) {
    std::ifstream f(path.c_str());
    if (!f) return false;
    std::string line;
    while (std::getline(f, line)) {
        std::istringstream ss(line);
        int pid;
        std::string type, addr;
        if (!(ss >> pid >> type >> addr)) continue;
        TraceRef t;
        t.pid = pid;
        t.type = type == "W" || type == "w" ? 1 : (type == "F" || type == "f" ? 2 : 0);
        t.addr = (uint32_t)std::strtoul(addr.c_str(), nullptr, 0);
        out.push_back(t);
    }
    return true;
}

struct RunResult { uint64_t refs, faults, evictions, writebacks, tlbHits, tlbMisses, cycles; Stats stats; };

static bool runTrace(const Options &o, const std::vector<TraceRef> &trace, Policy policy, uint32_t frames,
                     RunResult &res, VMM **keep = nullptr, std::ostream *traceOut = nullptr) {
    Config cfg = o.cfg;
    cfg.policy = policy;
    cfg.numFrames = frames;
    std::string err = cfg.validate();
    if (!err.empty()) { std::cerr << "error: " << err << "\n"; return false; }
    VMM *vm = new VMM(cfg);
    vm->setTraceStream(traceOut);
    uint32_t maxPid = 1;
    for (size_t i = 0; i < trace.size(); i++) maxPid = std::max<uint32_t>(maxPid, (uint32_t)trace[i].pid);
    for (uint32_t p = 1; p <= maxPid; p++) {
        int pid = vm->createProcess("trace" + std::to_string(p));
        vm->addRegion(pid, "data", DATA_BASE, o.pages * cfg.pageSize, true, true, true);
    }
    if (policy == POLICY_OPT) {
        std::vector<RefEntry> refs;
        for (size_t i = 0; i < trace.size(); i++) {
            RefEntry r;
            r.pid = trace[i].pid; r.type = trace[i].type;
            r.vpn = trace[i].addr / cfg.pageSize;
            refs.push_back(r);
        }
        vm->setReferenceString(refs);
    }
    uint64_t cycles = 0;
    for (size_t i = 0; i < trace.size(); i++) {
        vm->setTime(i);
        uint32_t c = 0;
        Fault fatal = FAULT_NONE;
        if (!vm->access(trace[i].pid, trace[i].addr, (Access)trace[i].type, &c, &fatal)) {
            std::cerr << "error: reference " << i << " (pid " << trace[i].pid << ", 0x" << std::hex << trace[i].addr << std::dec
                      << ") is a fatal " << faultName(fatal) << "\n";
            delete vm;
            return false;
        }
        cycles += c + cfg.memCycles;
    }
    const Stats &s = vm->stats();
    res.refs = s.accesses(); res.faults = s.faults; res.evictions = s.evictions; res.writebacks = s.writebacks;
    res.tlbHits = s.tlbHits; res.tlbMisses = s.tlbMisses; res.cycles = cycles; res.stats = s;
    if (keep) *keep = vm; else delete vm;
    return true;
}

static void parseArgs(int argc, char **argv, Options &o) {
    for (int i = 1; i < argc; i++) {
        std::string a = argv[i];
        auto val = [&](void) -> std::string { return i + 1 < argc ? std::string(argv[++i]) : std::string(); };
        if (a == "--selftest") o.selftest = true;
        else if (a == "--workload") o.workload = val();
        else if (a == "--trace") o.traceFile = val();
        else if (a == "--dump-trace") o.dumpTrace = val();
        else if (a == "--log") o.logFile = val();
        else if (a == "--pages") o.pages = (uint32_t)atoi(val().c_str());
        else if (a == "--refs") o.refs = (uint32_t)atoi(val().c_str());
        else if (a == "--procs") o.procs = (uint32_t)atoi(val().c_str());
        else if (a == "--loop-pages") o.loopPages = (uint32_t)atoi(val().c_str());
        else if (a == "--write-ratio") o.writePercent = (uint32_t)atoi(val().c_str());
        else if (a == "--seed") o.seed = (uint32_t)atoi(val().c_str());
        else if (a == "--page-size") o.cfg.pageSize = (uint32_t)atoi(val().c_str());
        else if (a == "--frames") {
            std::stringstream ss(val());
            std::string tok;
            while (std::getline(ss, tok, ',')) o.frameList.push_back((uint32_t)atoi(tok.c_str()));
        }
        else if (a == "--tlb") o.cfg.tlbEntries = (uint32_t)atoi(val().c_str());
        else if (a == "--tlb-policy") o.cfg.tlbPolicy = val() == "fifo" ? TLB_FIFO : TLB_LRU;
        else if (a == "--policy") {
            if (!parsePolicy(val(), o.cfg.policy)) { std::cerr << "unknown policy\n"; exit(2); }
        }
        else if (a == "--walk-cycles") o.cfg.tlbMissCycles = (uint32_t)atoi(val().c_str());
        else if (a == "--fault-cycles") o.cfg.faultCycles = (uint32_t)atoi(val().c_str());
        else if (a == "--wb-cycles") o.cfg.writebackCycles = (uint32_t)atoi(val().c_str());
        else if (a == "--compare") o.compare = true;
        else if (a == "--csv") o.csv = true;
        else { std::cerr << "unknown option " << a << "\n"; exit(2); }
    }
    if (o.frameList.empty()) o.frameList.push_back(o.cfg.numFrames);
}

// ---------------------------------------------------------------------------- self test
static int g_fail = 0, g_pass = 0;
#define CHECK(cond, name) do { if (cond) { g_pass++; } else { g_fail++; std::cout << "FAIL  " << name << "  (" #cond ")\n"; } } while (0)

static std::vector<uint8_t> bytesOf(uint32_t v, int n = 4) {
    std::vector<uint8_t> b;
    for (int i = 0; i < n; i++) b.push_back((uint8_t)(v >> (8 * i)));
    return b;
}

static void testClassification() {
    Config cfg; cfg.pageSize = 64; cfg.numFrames = 4; cfg.tlbEntries = 2;
    VMM vm(cfg);
    int pid = vm.createProcess("t");
    std::vector<uint8_t> code(100, 0x13), data(70, 7);
    CHECK(vm.setupStandardLayout(pid, code, data), "layout");
    CHECK(vm.check(pid, 0x0, ACC_FETCH) == FAULT_NONRESIDENT, "code page starts non-resident");
    CHECK(vm.check(pid, 0x0, ACC_WRITE) == FAULT_PROTECTION, "store to code is a protection fault");
    CHECK(vm.check(pid, DATA_BASE, ACC_FETCH) == FAULT_PROTECTION, "fetch from data is a protection fault");
    CHECK(vm.check(pid, DATA_BASE, ACC_READ) == FAULT_NONRESIDENT, "data page starts non-resident");
    CHECK(vm.check(pid, 0x00500000, ACC_READ) == FAULT_INVALID, "hole in the address space is invalid");
    CHECK(vm.check(pid, DATA_BASE + 4 * 64, ACC_READ) == FAULT_INVALID, "just past the data region is invalid");
    CHECK(vm.check(pid, INITIAL_SP, ACC_WRITE) == FAULT_NONRESIDENT, "stack is mapped");
    CHECK(vm.check(99, 0, ACC_READ) == FAULT_INVALID, "unknown process has no mappings");
    FaultResult r = vm.handleFault(pid, 0x0, ACC_FETCH);
    CHECK(r.kind == FAULT_NONRESIDENT && !r.fatal && r.cycles == cfg.faultCycles, "non-resident fault is serviced");
    uint32_t w = 0;
    CHECK(vm.peekWord(pid, 0x0, w) && w == 0x13131313u, "code page loaded from the backing store");
    CHECK(vm.handleFault(pid, 0x00500000, ACC_READ).fatal, "invalid fault is fatal");
    CHECK(vm.handleFault(pid, 0x0, ACC_WRITE).fatal, "protection fault is fatal");
    CHECK(vm.stats().faultsInvalid == 1 && vm.stats().faultsProtection == 1 && vm.stats().faultsNonresident == 1,
          "fault classification counters");
}

static void testPinning() {
    // The kernel must not evict the page holding the instruction it is about to restart.
    Config cfg; cfg.pageSize = 64; cfg.numFrames = 2; cfg.policy = POLICY_FIFO; cfg.tlbEntries = 0;
    for (int pinned = 0; pinned < 2; pinned++) {
        VMM vm(cfg);
        int pid = vm.createProcess("t");
        vm.addRegion(pid, "d", DATA_BASE, 4 * 64, true, true, true);
        vm.access(pid, DATA_BASE, ACC_FETCH);              // page 0: oldest (the "code" page)
        vm.access(pid, DATA_BASE + 64, ACC_READ);          // page 1
        FaultResult r = vm.handleFault(pid, DATA_BASE + 128, ACC_READ, pinned ? pid : -1, pinned ? (DATA_BASE >> 6) : 0);
        if (pinned) CHECK(r.evictedVpn == (DATA_BASE >> 6) + 1, "pinned page survives the eviction");
        else CHECK(r.evictedVpn == (DATA_BASE >> 6), "without a pin FIFO evicts the oldest page");
    }
}

static void testTlb() {
    Config cfg; cfg.pageSize = 64; cfg.numFrames = 8; cfg.tlbEntries = 2; cfg.tlbPolicy = TLB_LRU;
    VMM vm(cfg);
    int pid = vm.createProcess("t");
    vm.addRegion(pid, "d", DATA_BASE, 8 * 64, true, true, false);
    const char *seq = "ABACAB";   // pages 0,1,0,2,0,1
    for (const char *c = seq; *c; c++) vm.access(pid, DATA_BASE + (uint32_t)(*c - 'A') * 64, ACC_READ);
    CHECK(vm.stats().tlbHits == 2 && vm.stats().tlbMisses == 4, "2-entry LRU TLB: hits/misses for A B A C A B");

    Config c2 = cfg; c2.numFrames = 1; c2.tlbEntries = 4;
    VMM v2(c2);
    int p2 = v2.createProcess("t");
    v2.addRegion(p2, "d", DATA_BASE, 4 * 64, true, true, false);
    v2.access(p2, DATA_BASE, ACC_READ);                    // A resident, in TLB
    v2.access(p2, DATA_BASE + 64, ACC_READ);               // B evicts A, A must leave the TLB
    uint64_t missesBefore = v2.stats().tlbMisses;
    v2.access(p2, DATA_BASE, ACC_READ);                    // A again: must be a TLB miss (and a page fault)
    CHECK(v2.stats().tlbMisses == missesBefore + 1, "eviction invalidates the TLB entry");

    Config c3 = cfg; c3.tlbEntries = 0;
    VMM v3(c3);
    int p3 = v3.createProcess("t");
    v3.addRegion(p3, "d", DATA_BASE, 64, true, true, false);
    v3.access(p3, DATA_BASE, ACC_READ);
    CHECK(v3.stats().tlbHits == 0 && v3.stats().tlbMisses == 0 && v3.stats().extraCycles == c3.faultCycles,
          "TLB size 0 disables the TLB model");
}

static void testWriteback() {
    Config cfg; cfg.pageSize = 64; cfg.numFrames = 1; cfg.policy = POLICY_FIFO; cfg.tlbEntries = 0;
    VMM vm(cfg);
    int pid = vm.createProcess("t");
    vm.addRegion(pid, "d", DATA_BASE, 4 * 64, true, true, false);
    uint32_t cyc = 0;
    vm.writeBytes(pid, DATA_BASE, bytesOf(0xCAFEBABE));            // page 0 dirty
    std::vector<uint8_t> scratch;
    vm.readBytes(pid, DATA_BASE + 64, 4, scratch, &cyc);          // page 1: evicts dirty page 0
    CHECK(vm.stats().writebacks == 1, "dirty page is written back on eviction");
    CHECK(cyc == cfg.faultCycles + cfg.writebackCycles, "write-back adds its latency");
    std::vector<uint8_t> back;
    vm.readBytes(pid, DATA_BASE, 4, back);                         // page 0 again: clean page 1 evicted
    CHECK(vm.stats().writebacks == 1, "clean page is not written back");
    CHECK(back.size() == 4 && back[0] == 0xBE && back[3] == 0xCA, "content survives eviction and reload");
}

static void testIsolationAndTermination() {
    Config cfg; cfg.pageSize = 64; cfg.numFrames = 3; cfg.tlbEntries = 4;
    VMM vm(cfg);
    int a = vm.createProcess("a"), b = vm.createProcess("b");
    vm.setupStandardLayout(a, std::vector<uint8_t>(), std::vector<uint8_t>(64, 0xAA));
    vm.setupStandardLayout(b, std::vector<uint8_t>(), std::vector<uint8_t>(64, 0xBB));
    std::vector<uint8_t> ra, rb;
    vm.readBytes(a, DATA_BASE, 4, ra);
    vm.readBytes(b, DATA_BASE, 4, rb);
    CHECK(ra[0] == 0xAA && rb[0] == 0xBB, "same virtual address, different data per process");
    vm.writeBytes(a, DATA_BASE, bytesOf(0x11111111));
    vm.readBytes(b, DATA_BASE, 4, rb);
    CHECK(rb[0] == 0xBB, "a write by one process is invisible to the other");
    uint32_t freeBefore = vm.freeFrameCount();
    vm.terminate(a, "exit", 0);
    CHECK(vm.freeFrameCount() > freeBefore, "terminating a process frees its frames");
    CHECK(vm.check(a, DATA_BASE, ACC_READ) == FAULT_INVALID, "a terminated process has no mappings");
    vm.readBytes(b, DATA_BASE, 4, rb);
    CHECK(rb[0] == 0xBB, "the other process is unaffected");
}

static void testSbrkAndSyscalls() {
    Config cfg; cfg.pageSize = 64; cfg.numFrames = 2; cfg.tlbEntries = 2; cfg.heapMaxBytes = 1024;
    VMM vm(cfg);
    int pid = vm.createProcess("t");
    vm.setupStandardLayout(pid, std::vector<uint8_t>(), std::vector<uint8_t>());
    uint32_t heap = vm.sbrk(pid, 0);
    CHECK(heap == DATA_BASE, "empty data segment: heap starts at the data base");
    CHECK(vm.check(pid, heap, ACC_READ) == FAULT_INVALID, "nothing is mapped before sbrk");
    CHECK(vm.sbrk(pid, 200) == heap, "sbrk returns the old break");
    CHECK(vm.check(pid, heap + 199, ACC_WRITE) == FAULT_NONRESIDENT, "grown heap is mapped (demand zero)");
    CHECK(vm.check(pid, heap + 4 * 64, ACC_WRITE) == FAULT_INVALID, "beyond the last heap page is invalid");
    for (int i = 0; i < 4; i++) vm.writeBytes(pid, heap + i * 64, bytesOf(0x1000 + i));   // 4 pages through 2 frames
    std::vector<uint8_t> r;
    bool ok = true;
    for (int i = 3; i >= 0; i--) { vm.readBytes(pid, heap + i * 64, 4, r); ok = ok && r[0] == (uint8_t)(0x1000 + i) % 256 && r[1] == 0x10; }
    CHECK(ok, "heap pages survive being paged out through 2 frames");
    CHECK(vm.sbrk(pid, 100000) == 0xFFFFFFFFu, "sbrk beyond the heap limit fails");
    CHECK(vm.sbrk(pid, -200) == heap + 200, "shrinking returns the old break");
    CHECK(vm.check(pid, heap, ACC_READ) == FAULT_INVALID, "shrunk heap is unmapped");
    CHECK(vm.freeFrameCount() == 2, "shrinking releases the frames");
    // syscalls
    uint32_t ret = 0, cyc = 0;
    vm.syscall(pid, 1, (uint32_t)-42, ret, cyc);
    vm.syscall(pid, 11, '!', ret, cyc);
    CHECK(vm.process(pid).console == "-42!", "print_int / print_char");
    vm.sbrk(pid, 64);
    vm.writeBytes(pid, heap, std::vector<uint8_t>({'h', 'i', 0}));
    vm.syscall(pid, 4, heap, ret, cyc);
    CHECK(vm.process(pid).console == "-42!hi", "print_string reads the string through the page tables");
    CHECK(vm.syscall(pid, 93, 7, ret, cyc) == SYS_EXIT && vm.process(pid).state == PROC_TERMINATED &&
          vm.process(pid).exitCode == 7, "exit(7)");
}

// Random byte-level reads/writes (crossing pages) checked against a flat shadow memory.
static bool contentRun(Policy policy, uint32_t frames, bool recordOnly, std::vector<RefEntry> *refs, uint32_t seed) {
    Config cfg; cfg.pageSize = 64; cfg.numFrames = frames; cfg.tlbEntries = 3; cfg.policy = policy;
    VMM vm(cfg);
    vm.setRecording(recordOnly);
    if (!recordOnly && policy == POLICY_OPT) vm.setReferenceString(*refs);
    int p1 = vm.createProcess("a"), p2 = vm.createProcess("b");
    const uint32_t pages = 12;
    vm.addRegion(p1, "d", DATA_BASE, pages * 64, true, true, false);
    vm.addRegion(p2, "d", DATA_BASE, pages * 64, true, true, false);
    std::map<std::pair<int, uint32_t>, uint8_t> shadow;
    Rng r(seed);
    for (int i = 0; i < 1500; i++) {
        int pid = r.below(2) ? p1 : p2;
        uint32_t addr = DATA_BASE + r.below(pages * 64 - 40);
        uint32_t len = 1 + r.below(40);
        if (r.below(2)) {
            std::vector<uint8_t> d(len);
            for (uint32_t k = 0; k < len; k++) { d[k] = (uint8_t)r.next(); shadow[std::make_pair(pid, addr + k)] = d[k]; }
            if (!vm.writeBytes(pid, addr, d)) return false;
        } else {
            std::vector<uint8_t> got;
            if (!vm.readBytes(pid, addr, len, got)) return false;
            for (uint32_t k = 0; k < len; k++) {
                std::map<std::pair<int, uint32_t>, uint8_t>::iterator s = shadow.find(std::make_pair(pid, addr + k));
                uint8_t want = s == shadow.end() ? 0 : s->second;
                if (got[k] != want) return false;
            }
        }
    }
    if (recordOnly && refs) *refs = vm.recorded();
    return true;
}

static void testContent() {
    std::vector<RefEntry> refs;
    CHECK(contentRun(POLICY_LRU, 40, true, &refs, 5), "recording pass");
    Policy ps[] = {POLICY_FIFO, POLICY_LRU, POLICY_CLOCK, POLICY_OPT};
    for (size_t i = 0; i < 4; i++) {
        for (uint32_t frames = 2; frames <= 7; frames += 5)
            CHECK(contentRun(ps[i], frames, false, &refs, 5),
                  std::string("data integrity under paging: ") + policyName(ps[i]) + ", " + std::to_string(frames) + " frames");
    }
}

static void testPolicyShapes() {
    // Belady's anomaly: FIFO faults more with 4 frames than with 3 on this classic string.
    std::vector<TraceRef> t;
    int seq[] = {1, 2, 3, 4, 1, 2, 5, 1, 2, 3, 4, 5};
    for (size_t i = 0; i < sizeof(seq) / sizeof(seq[0]); i++) { TraceRef r; r.pid = 1; r.type = 0; r.addr = DATA_BASE + seq[i] * 64; t.push_back(r); }
    Options o; o.cfg.pageSize = 64; o.cfg.tlbEntries = 0; o.pages = 8;
    RunResult f3, f4, l3, o3, c3;
    runTrace(o, t, POLICY_FIFO, 3, f3);
    runTrace(o, t, POLICY_FIFO, 4, f4);
    runTrace(o, t, POLICY_LRU, 3, l3);
    runTrace(o, t, POLICY_OPT, 3, o3);
    runTrace(o, t, POLICY_CLOCK, 3, c3);
    CHECK(f3.faults == 9 && f4.faults == 10, "Belady's anomaly under FIFO (9 faults with 3 frames, 10 with 4)");
    CHECK(l3.faults == 10, "LRU on the same string, 3 frames");
    CHECK(o3.faults == 7, "Optimal on the same string, 3 frames");
    CHECK(o3.faults <= f3.faults && o3.faults <= l3.faults && o3.faults <= c3.faults, "Optimal is never worse");
}

static int selftest() {
    testClassification();
    testPinning();
    testTlb();
    testWriteback();
    testIsolationAndTermination();
    testSbrkAndSyscalls();
    testContent();
    testPolicyShapes();
    std::cout << g_pass << " checks passed, " << g_fail << " failed\n";
    if (g_fail == 0) std::cout << "OK\n";
    return g_fail ? 1 : 0;
}

// ---------------------------------------------------------------------------- main
int main(int argc, char **argv) {
    Options o;
    parseArgs(argc, argv, o);
    if (o.selftest) return selftest();

    std::vector<TraceRef> trace;
    if (!o.traceFile.empty()) {
        if (!loadTrace(o.traceFile, trace)) { std::cerr << "cannot read " << o.traceFile << "\n"; return 2; }
        uint32_t maxPage = 0;
        for (size_t i = 0; i < trace.size(); i++) maxPage = std::max(maxPage, (trace[i].addr - DATA_BASE) / o.cfg.pageSize + 1);
        o.pages = std::max(o.pages, maxPage);
    } else {
        trace = genWorkload(o);
    }
    if (!o.dumpTrace.empty()) {
        std::ofstream f(o.dumpTrace.c_str());
        for (size_t i = 0; i < trace.size(); i++)
            f << trace[i].pid << " " << (trace[i].type == 1 ? "W" : trace[i].type == 2 ? "F" : "R") << " 0x"
              << std::hex << trace[i].addr << std::dec << "\n";
    }

    std::vector<Policy> policies;
    if (o.compare) { policies.push_back(POLICY_FIFO); policies.push_back(POLICY_LRU); policies.push_back(POLICY_CLOCK); policies.push_back(POLICY_OPT); }
    else policies.push_back(o.cfg.policy);

    std::ofstream logf;
    if (!o.logFile.empty()) logf.open(o.logFile.c_str());
    if (o.csv) std::cout << "policy,frames,refs,faults,fault_rate,evictions,writebacks,tlb_hit_rate,cycles,tlb_hits,tlb_misses\n";
    else {
        std::cout << "workload=" << (o.traceFile.empty() ? o.workload : "trace") << " pages/proc=" << o.pages << " procs=" << o.procs
                  << " page=" << o.cfg.pageSize << "B tlb=" << o.cfg.tlbEntries << " refs=" << trace.size() << "\n";
        std::cout << std::left << std::setw(9) << "policy" << std::setw(8) << "frames" << std::setw(8) << "faults" << std::setw(11)
                  << "fault rate" << std::setw(11) << "evictions" << std::setw(11) << "writebacks" << std::setw(13) << "TLB hit rate"
                  << std::setw(12) << "cycles" << "\n";
    }
    for (size_t f = 0; f < o.frameList.size(); f++) {
        for (size_t p = 0; p < policies.size(); p++) {
            RunResult r;
            if (!runTrace(o, trace, policies[p], o.frameList[f], r, nullptr, logf.is_open() ? &logf : nullptr)) return 1;
            double fr = r.refs ? 100.0 * r.faults / r.refs : 0, th = (r.tlbHits + r.tlbMisses) ? 100.0 * r.tlbHits / (r.tlbHits + r.tlbMisses) : 0;
            if (o.csv) {
                std::cout << policyName(policies[p]) << "," << o.frameList[f] << "," << r.refs << "," << r.faults << "," << std::fixed
                          << std::setprecision(4) << fr << "," << r.evictions << "," << r.writebacks << "," << th << "," << r.cycles << "," << r.tlbHits << "," << r.tlbMisses << "\n";
            } else {
                std::cout << std::left << std::setw(9) << policyName(policies[p]) << std::setw(8) << o.frameList[f] << std::setw(8) << r.faults
                          << std::setw(11) << (std::to_string((int)(fr * 100) / 100.0).substr(0, 5) + "%") << std::setw(11) << r.evictions
                          << std::setw(11) << r.writebacks << std::setw(13) << (std::to_string((int)(th * 10) / 10.0).substr(0, 4) + "%")
                          << std::setw(12) << r.cycles << "\n";
            }
        }
    }
    return 0;
}
