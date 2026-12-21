// Virtual memory manager shared by the pipelined and the non-pipelined simulator.
//
// What it models (all in C++, nothing lives in simulated memory):
//   * per-process virtual address spaces (code / data / heap / stack regions) with flat page tables
//   * one global pool of physical frames, a free list and frame metadata
//   * demand paging from an in-memory backing store, with dirty-page write-back
//   * FIFO / LRU / Clock / Optimal page replacement (global: any process's frame can be the victim)
//   * a small TLB tagged with process ids
//   * page-fault classification and a "kernel" fault handler, system calls, process termination
//   * statistics and dumps for the GUI
//
// The CPU talks to it in three steps for every memory reference:
//     Fault f = vm.check(pid, vaddr, type);                 // pure: would this fault?
//     if (f != FAULT_NONE) { vm.handleFault(...); retry }   // kernel services it (or kills the process)
//     cycles = vm.commit(pid, vaddr, type);                 // TLB, referenced/dirty bits, LRU, statistics
// vm.access() bundles those steps for callers that have no pipeline to restart (tools, tests, kernel).
#pragma once

#include <cstdint>
#include <deque>
#include <map>
#include <ostream>
#include <string>
#include <utility>
#include <vector>

namespace vmm {

enum Policy { POLICY_FIFO, POLICY_LRU, POLICY_CLOCK, POLICY_OPT };
enum TlbPolicy { TLB_FIFO, TLB_LRU };
enum Access { ACC_READ = 0, ACC_WRITE = 1, ACC_FETCH = 2 };
enum Fault { FAULT_NONE = 0, FAULT_NONRESIDENT, FAULT_INVALID, FAULT_PROTECTION };
enum ProcState { PROC_READY, PROC_RUNNING, PROC_TERMINATED, PROC_SLEEPING };
enum SysAction { SYS_CONTINUE, SYS_EXIT };

const char *policyName(Policy p);
bool parsePolicy(const std::string &s, Policy &out);
const char *tlbPolicyName(TlbPolicy p);
const char *faultName(Fault f);
const char *accessName(Access a);

// Standard virtual layout of a process (the same addresses the assembler and the legacy simulator use).
const uint32_t CODE_BASE = 0x00000000;
const uint32_t DATA_BASE = 0x10000000;
const uint32_t STACK_END = 0x80000000;   // exclusive; the initial sp (0x7FFFFFDC) is just below it
const uint32_t INITIAL_SP = 0x7FFFFFDC;

struct Config {
    uint32_t pageSize = 256;        // bytes, power of two, 16 .. 65536
    uint32_t numFrames = 16;        // physical frames shared by all processes
    uint32_t tlbEntries = 4;        // 0 disables the TLB model (translation is free)
    Policy policy = POLICY_LRU;
    TlbPolicy tlbPolicy = TLB_LRU;
    bool tlbFlushOnSwitch = false;  // false: entries are tagged with the pid and survive switches
    uint32_t tlbMissCycles = 10;    // page-table walk
    uint32_t faultCycles = 200;     // service a page fault (read the page from the backing store)
    uint32_t writebackCycles = 100; // extra cost when the victim is dirty
    uint32_t switchCycles = 50;     // context switch
    uint32_t memCycles = 1;         // base cost of a memory access, used only for the latency statistic
    uint32_t quantum = 100;         // instructions per scheduling slice; the target latency of the fair scheduler
    uint32_t stackBytes = 8192;     // size of each process's stack region
    uint32_t heapMaxBytes = 262144; // upper bound for sbrk
    bool trace = false;             // keep an event log
    std::string validate() const;   // "" if fine, otherwise a message
};

struct PTE {
    bool valid = false;     // page belongs to a mapped region (legal address)
    bool present = false;   // page is resident in a frame
    bool read = false, write = false, exec = false;
    bool dirty = false, referenced = false;
    uint32_t frame = 0;
};

struct Frame {
    bool allocated = false;
    int pid = -1;           // owning process
    uint32_t vpn = 0;       // mapped virtual page
    uint64_t loadSeq = 0;   // arrival order (FIFO)
    uint64_t lastUse = 0;   // last access (LRU)
};

struct TlbEntry {
    bool valid = false;
    int pid = -1;
    uint32_t vpn = 0, frame = 0;
    uint64_t stamp = 0;     // last use (LRU)
    uint64_t loadSeq = 0;   // insertion order (FIFO)
};

struct Region {
    std::string name;
    uint32_t start = 0, end = 0;    // [start, end), page aligned
    bool read = false, write = false, exec = false;
};

struct ProcStats {
    uint64_t reads = 0, writes = 0, fetches = 0;
    uint64_t faults = 0, faultsNonresident = 0, faultsInvalid = 0, faultsProtection = 0;
    uint64_t tlbHits = 0, tlbMisses = 0;
    uint64_t evictions = 0;         // this process's pages evicted
    uint64_t writebacks = 0;
    uint64_t instructions = 0;      // retired (maintained by the CPU)
};

struct Process {
    int pid = 0;
    std::string name;
    ProcState state = PROC_READY;
    std::vector<Region> regions;
    std::map<uint32_t, PTE> pt;             // flat page table, vpn -> PTE (only mapped pages exist)
    std::map<uint32_t, PTE> finalPt;        // page table as it was when the process exited (for display only)
    uint32_t heapStart = 0, heapBreak = 0;
    // CPU context, saved while the process is not running
    uint32_t regs[32];
    uint32_t pc = 0;
    int exitCode = 0;
    std::string termReason;                 // "" while alive; "exit", or why it was killed
    std::map<uint32_t, std::vector<uint8_t>> finalPages;   // vpn -> page bytes, kept at termination for inspection
    std::string console;                    // everything it printed through ecall
    ProcStats stats;
    Process() { for (int i = 0; i < 32; i++) regs[i] = 0; }
};

struct Stats {
    uint64_t reads = 0, writes = 0, fetches = 0;
    uint64_t faults = 0, faultsNonresident = 0, faultsInvalid = 0, faultsProtection = 0;
    uint64_t tlbHits = 0, tlbMisses = 0;
    uint64_t evictions = 0, writebacks = 0, pageLoads = 0, zeroFills = 0;
    uint64_t extraCycles = 0;       // TLB walks + fault service + write-backs
    uint64_t contextSwitches = 0;
    uint64_t accesses() const { return reads + writes + fetches; }
};

struct RefEntry { int pid; uint32_t vpn; int type; };

struct FaultResult {
    Fault kind = FAULT_NONE;
    bool fatal = false;         // the process cannot continue (invalid address / protection violation)
    uint32_t cycles = 0;        // time the kernel spent servicing it
    int evictedPid = -1;        // victim, if a page was evicted (-1 otherwise)
    uint32_t evictedVpn = 0;
    bool evictedDirty = false;
    uint32_t frame = 0;         // frame the page was loaded into
};

// One translation of a virtual address, for visualisation: what commit() did with it, or, when the page was
// not resident, what the kernel's fault handler did (the instruction then restarts and translates again).
struct Translation {
    bool valid = false;
    char type = 'R';            // R read, W write, F instruction fetch
    uint32_t vaddr = 0, vpn = 0;
    char tlb = 'N';             // H hit, M miss (page table walked, entry filled), N no TLB
    int tlbSlot = -1;           // the TLB entry hit or filled
    uint32_t frame = 0, paddr = 0;
    uint32_t cycles = 0;        // extra cycles: the walk, or the fault service
    bool fault = false;         // the page was not resident: loaded into frame
    int evictedPid = -1;        // fault: the page evicted to make room, if any
    uint32_t evictedVpn = 0;
    bool evictedDirty = false;
};

class VMM {
public:
    explicit VMM(const Config &cfg);
    const Config &config() const { return cfg_; }

    // ---- processes and address spaces
    int createProcess(const std::string &name);                  // returns pid (1, 2, ...)
    bool addRegion(int pid, const std::string &name, uint32_t start, uint32_t size, bool r, bool w, bool x);
    void loadImage(int pid, uint32_t vaddr, const std::vector<uint8_t> &bytes);   // into the backing store
    // code at CODE_BASE (r-x), data at DATA_BASE (rw-), empty heap after it, stack below STACK_END.
    bool setupStandardLayout(int pid, const std::vector<uint8_t> &code, const std::vector<uint8_t> &data);
    void terminate(int pid, const std::string &reason, int exitCode);
    Process &process(int pid) { return procs_[pid]; }
    const Process &process(int pid) const { return procs_.at(pid); }
    bool hasProcess(int pid) const { return procs_.count(pid) != 0; }
    std::vector<int> pids() const;
    int liveProcesses() const;

    // ---- translation and access
    Fault check(int pid, uint32_t vaddr, Access type) const;                // pure
    uint32_t commit(int pid, uint32_t vaddr, Access type,
                    Translation *out = nullptr);                            // returns extra cycles (TLB walk)
    FaultResult handleFault(int pid, uint32_t vaddr, Access type,
                            int pinPid = -1, uint32_t pinVpn = 0);          // kernel page-fault handler
    // Full access with fault servicing; false if the process would have been killed (see *fatal).
    bool access(int pid, uint32_t vaddr, Access type, uint32_t *cycles = nullptr, Fault *fatal = nullptr);
    // physical data access; the page must be present (call check()/handleFault() first)
    bool peekWord(int pid, uint32_t vaddr, uint32_t &word) const;           // pure instruction fetch
    uint32_t debugLoad32(int pid, uint32_t vaddr) const;                    // no side effects: frame, else backing store, else 0
    uint8_t debugByte(int pid, uint32_t vaddr) const;                       // same, one byte; also works after the process exited
    uint32_t load(int pid, uint32_t vaddr, uint32_t size) const;            // little endian, zero extended
    uint32_t physical(int pid, uint32_t vaddr) const;                       // frame * page size + offset; the page must be present
    void store(int pid, uint32_t vaddr, uint32_t size, uint32_t value);
    // byte-level API that crosses page boundaries and services faults (tools, tests, kernel)
    bool readBytes(int pid, uint32_t vaddr, uint32_t len, std::vector<uint8_t> &out, uint32_t *cycles = nullptr);
    bool writeBytes(int pid, uint32_t vaddr, const std::vector<uint8_t> &data, uint32_t *cycles = nullptr);

    // ---- kernel services
    // ecall dispatch: a7 selects the call. Returns whether the process continues; ret is written to a0.
    SysAction syscall(int pid, uint32_t a7, uint32_t a0, uint32_t &ret, uint32_t &cycles);
    uint32_t sbrk(int pid, int32_t delta);                                   // 0xFFFFFFFF on failure
    void contextSwitchTlb();                                                 // flush if configured
    void noteContextSwitch() { stats_.contextSwitches++; }
    void noteContextSwitch(int from, int to);                                // also recorded in the timeline

    // ---- replacement support
    void setReferenceString(const std::vector<RefEntry> &refs);              // required for POLICY_OPT
    void setRecording(bool on) { recording_ = on; }
    const std::vector<RefEntry> &recorded() const { return recorded_; }
    bool saveReferenceString(const std::string &path) const;
    static bool loadReferenceString(const std::string &path, std::vector<RefEntry> &out);

    // ---- observation
    void setTime(uint64_t t) { now_ = t; }
    void setTraceStream(std::ostream *os) { traceOut_ = os; }
    const std::vector<std::string> &events() const { return events_; }
    void dumpTimeline(std::ostream &os);                                     // structured event stream for the GUI (needs cfg.trace)
    const Stats &stats() const { return stats_; }
    uint32_t freeFrameCount() const { return (uint32_t)freeFrames_.size(); }
    uint32_t clockHand() const { return clockHand_; }                       // next frame the Clock policy inspects
    const std::vector<Frame> &frames() const { return frames_; }
    const std::vector<TlbEntry> &tlb() const { return tlb_; }
    uint32_t pageSize() const { return cfg_.pageSize; }
    uint32_t vpnOf(uint32_t vaddr) const { return vaddr >> pageShift_; }
    void dumpStats(std::ostream &os) const;
    void dumpPageTables(std::ostream &os) const;
    void dumpFrames(std::ostream &os) const;
    void dumpTlb(std::ostream &os) const;

private:
    Config cfg_;
    uint32_t pageShift_;
    uint32_t pageMask_;
    std::map<int, Process> procs_;
    int nextPid_;
    std::vector<uint8_t> phys_;                       // numFrames * pageSize bytes
    std::vector<Frame> frames_;
    std::deque<uint32_t> freeFrames_;
    std::map<std::pair<int, uint32_t>, std::vector<uint8_t>> backing_;
    std::vector<TlbEntry> tlb_;
    Stats stats_;
    uint64_t seq_;            // arrival counter (FIFO)
    uint64_t tlbSeq_;         // TLB insertion counter (FIFO)
    uint64_t useClock_;       // access counter (LRU)
    uint64_t commitCount_;    // committed references so far (position in the reference string for OPT)
    uint32_t clockHand_;
    uint64_t now_;
    bool recording_;
    std::vector<RefEntry> recorded_;
    std::map<std::pair<int, uint32_t>, std::vector<uint64_t>> future_;   // OPT: positions of each page
    bool haveFuture_;
    std::vector<std::string> events_;
    std::ostream *traceOut_;
    // timeline (cfg.trace): one text record per kernel event plus run-length coded page accesses
    std::vector<std::string> timeline_;
    bool tlTruncated_ = false;
    struct PendingAccess { bool on = false; int pid = 0; uint32_t vpn = 0; char type = 'R', tlb = 'N'; uint32_t frame = 0; uint64_t t = 0, count = 0; };
    PendingAccess pend_;
    void tlEmit(const std::string &line);
    void tlFlush();
    void tlAccess(int pid, uint32_t vpn, char type, char tlb, uint32_t frame);

    PTE *pte(int pid, uint32_t vpn);
    const PTE *pte(int pid, uint32_t vpn) const;
    void log(const std::string &s);
    void tlbInvalidate(int pid, uint32_t vpn);
    void tlbInvalidatePid(int pid);
    int tlbLookup(int pid, uint32_t vpn);                   // the entry's slot, -1 on a miss
    int tlbInsert(int pid, uint32_t vpn, uint32_t frame);   // the slot filled
    uint32_t pickVictim(int pinPid, uint32_t pinVpn);
    void evictFrame(uint32_t frame, FaultResult &res);
    void freeFramesOf(int pid);
    uint8_t *frameBytes(uint32_t frame) { return &phys_[(size_t)frame * cfg_.pageSize]; }
    const uint8_t *frameBytes(uint32_t frame) const { return &phys_[(size_t)frame * cfg_.pageSize]; }
};

}  // namespace vmm

