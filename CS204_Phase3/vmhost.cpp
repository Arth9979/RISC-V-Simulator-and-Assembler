#include "vmhost.h"

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <sstream>

using namespace vmm;

bool parseVmOption(int argc, char **argv, int &i, VmOptions &o, std::string &err) {
    std::string a = argv[i];
    if (a.compare(0, 4, "--vm") != 0) return false;
    auto need = [&](std::string &v) -> bool {
        if (i + 1 >= argc) { err = a + " needs a value"; return false; }
        v = argv[++i];
        return true;
    };
    std::string v;
    if (a == "--vm") { o.enabled = true; return true; }
    if (a == "--vm-trace") { o.cfg.trace = true; o.traceToStdout = true; return true; }     // record events and echo them
    if (a == "--vm-log") { o.cfg.trace = true; return true; }                               // record events (vm_trace.log)
    if (a == "--vm-tlb-flush") { o.cfg.tlbFlushOnSwitch = true; return true; }
    if (!need(v)) return true;
    long n = atol(v.c_str());
    if (a == "--vm-page-size") o.cfg.pageSize = (uint32_t)n;
    else if (a == "--vm-frames") o.cfg.numFrames = (uint32_t)n;
    else if (a == "--vm-tlb") o.cfg.tlbEntries = (uint32_t)n;
    else if (a == "--vm-policy") { if (!parsePolicy(v, o.cfg.policy)) err = "unknown replacement policy '" + v + "' (fifo, lru, clock, opt)"; }
    else if (a == "--vm-tlb-policy") o.cfg.tlbPolicy = (v == "fifo") ? TLB_FIFO : TLB_LRU;
    else if (a == "--vm-walk-cycles") o.cfg.tlbMissCycles = (uint32_t)n;
    else if (a == "--vm-fault-cycles") o.cfg.faultCycles = (uint32_t)n;
    else if (a == "--vm-wb-cycles") o.cfg.writebackCycles = (uint32_t)n;
    else if (a == "--vm-switch-cycles") o.cfg.switchCycles = (uint32_t)n;
    else if (a == "--vm-quantum") o.cfg.quantum = (uint32_t)n;
    else if (a == "--vm-stack-bytes") o.cfg.stackBytes = (uint32_t)n;
    else if (a == "--vm-heap-max") o.cfg.heapMaxBytes = (uint32_t)n;
    else if (a == "--vm-max-cycles") o.maxCycles = (uint64_t)n;
    else if (a == "--vm-refs-in") o.refsIn = v;
    else if (a == "--vm-refs-out") o.refsOut = v;
    else err = "unknown option " + a;
    return true;
}

static void putBytes(std::vector<uint8_t> &dst, size_t at, const std::vector<uint8_t> &src) {
    if (dst.size() < at + src.size()) dst.resize(at + src.size(), 0);
    for (size_t k = 0; k < src.size(); k++) dst[at + k] = src[k];
}

bool loadProgramImage(const std::string &path, ProgramImage &out, std::string &err) {
    std::ifstream f(path.c_str());
    if (!f) { err = "cannot open " + path; return false; }
    size_t slash = path.find_last_of("/\\");
    out.name = slash == std::string::npos ? path : path.substr(slash + 1);
    out.code.clear();
    out.data.clear();
    std::string line;
    bool inData = false;
    while (std::getline(f, line)) {
        size_t b = line.find_first_not_of(" \t\r\n");
        if (b == std::string::npos) continue;
        line = line.substr(b);
        if (line.find(";; DATA SEGMENT") != std::string::npos) { inData = true; continue; }
        if (line[0] == ';') continue;
        if (!inData) {
            std::istringstream ss(line);
            std::string a, w;
            if (!(ss >> a >> w)) continue;
            if (!w.empty() && w[w.size() - 1] == ',') w.erase(w.size() - 1);
            uint32_t addr = (uint32_t)strtoul(a.c_str(), nullptr, 16), word = (uint32_t)strtoul(w.c_str(), nullptr, 16);
            std::vector<uint8_t> bytes;
            for (int k = 0; k < 4; k++) bytes.push_back((uint8_t)(word >> (8 * k)));
            putBytes(out.code, addr, bytes);
        } else if (line.compare(0, 8, "Address:") == 0) {
            size_t bar = line.find('|');
            size_t dpos = line.find("Data:");
            if (bar == std::string::npos || dpos == std::string::npos) continue;
            uint32_t addr = (uint32_t)strtoul(line.c_str() + 8, nullptr, 16);
            if (addr < DATA_BASE) continue;
            std::istringstream ss(line.substr(dpos + 5));
            std::string tok;
            std::vector<uint8_t> bytes;
            while (ss >> tok) bytes.push_back((uint8_t)strtoul(tok.c_str(), nullptr, 16));
            putBytes(out.data, addr - DATA_BASE, bytes);
        }
    }
    if (out.code.empty()) { err = path + " contains no instructions"; return false; }
    return true;
}

int spawnProcess(VMM &vm, const ProgramImage &img, std::string &err) {
    int pid = vm.createProcess(img.name);
    if (!vm.setupStandardLayout(pid, img.code, img.data)) {
        err = "cannot build the address space of " + img.name;
        return -1;
    }
    return pid;
}

static void dumpRegs(std::ostream &os, const uint32_t *regs) {
    for (int i = 0; i < 32; i++) os << "x" << i << " - " << regs[i] << "\n";
}

static void dumpWords(std::ostream &os, const char *title, const std::vector<uint32_t> &w, uint32_t base, int dir) {
    os << title << "\n";
    char buf[64];
    for (size_t i = 0; i < w.size() && i < 50; i++) {
        snprintf(buf, sizeof(buf), "Addr 0x%08x: 0x%08x\n", (unsigned)(base + dir * 4 * (int)i), (unsigned)w[i]);
        os << buf;
    }
}

void writeVmReports(VMM &vm, const uint32_t *liveRegs, int livePid, int primaryPid) {
    { std::ofstream f("vm_stats.out"); vm.dumpStats(f); }
    { std::ofstream f("vm_pagetable.txt"); vm.dumpPageTables(f); }
    { std::ofstream f("vm_frames.txt"); vm.dumpFrames(f); }
    { std::ofstream f("vm_tlb.txt"); vm.dumpTlb(f); }
    {
        std::ofstream f("vm_trace.log");
        for (size_t i = 0; i < vm.events().size(); i++) f << vm.events()[i] << "\n";
    }
    if (vm.config().trace) { std::ofstream f("vm_timeline.txt"); vm.dumpTimeline(f); }
    {
        std::ofstream f("vm_console.log");
        std::vector<int> ids = vm.pids();
        for (size_t k = 0; k < ids.size(); k++) {
            const Process &p = vm.process(ids[k]);
            if (!p.console.empty()) f << "[pid " << p.pid << " " << p.name << "] " << p.console << (p.console.back() == '\n' ? "" : "\n");
        }
    }
    std::vector<int> ids = vm.pids();
    for (size_t k = 0; k < ids.size(); k++) {
        const Process &p = vm.process(ids[k]);
        std::vector<uint32_t> data, stack;
        if (p.state == PROC_TERMINATED) {
            data = p.finalData;
            stack = p.finalStack;
        } else {
            for (uint32_t i = 0; i < 50; i++) {
                data.push_back(vm.debugLoad32(p.pid, DATA_BASE + 4 * i));
                stack.push_back(vm.debugLoad32(p.pid, INITIAL_SP - 4 * i));
            }
        }
        const uint32_t *regs = (p.pid == livePid && liveRegs) ? liveRegs : p.regs;
        for (int variant = 0; variant < 2; variant++) {
            if (variant == 1 && p.pid != primaryPid) continue;       // the un-suffixed files describe the primary process
            std::string sfx = variant == 0 ? "_p" + std::to_string(p.pid) : "";
            std::ofstream r(("register" + sfx + ".mem").c_str());
            dumpRegs(r, regs);
            std::ofstream d(("D_Memory" + sfx + ".mem").c_str());
            dumpWords(d, "=== DATA MEMORY CONTENTS ===", data, DATA_BASE, 1);
            std::ofstream s(("stack_mem" + sfx + ".mem").c_str());
            dumpWords(s, "=== STACK MEMORY CONTENTS ===", stack, INITIAL_SP, -1);
        }
    }
}
