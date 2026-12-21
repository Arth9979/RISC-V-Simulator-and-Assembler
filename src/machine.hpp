// The simulated computer: a CPU (5-stage pipeline or single-cycle), its memory system and a small
// kernel (traps, system calls, scheduling of several processes).
//
// Memory model. Every process has the same address space in every mode: code at 0x0 (read/execute),
// data at 0x10000000 (read/write), a heap after the data (grown with sbrk), and a stack below
// 0x80000000. A load from an unmapped address, a store to the code, a misaligned access, an illegal
// instruction, ... kill the process in every mode, so a program behaves identically whatever the
// configuration; only timing and paging statistics change.
//   * virtualMemory = false: ideal memory. Pages are always available and translation is free.
//   * virtualMemory = true: demand paging with a limited number of frames, a TLB and replacement;
//     a missing page traps to the kernel, which loads it, and the instruction restarts.
//
// Traps are precise in both CPU models. In the pipeline, every trap is taken when the instruction
// reaches MEM: everything older has written back, nothing younger has had an effect.
//
// The class does no file or console I/O: callers read its state through the accessors.
#pragma once

#include <cstdint>
#include <deque>
#include <memory>
#include <set>
#include <string>
#include <vector>

#include "cache.hpp"
#include "isa.hpp"
#include "program.hpp"
#include "vmm.hpp"

namespace rv {

enum class CpuModel { Pipelined, SingleCycle };
// Direction predictors. Static always predicts not taken. OneBit / TwoBit keep a counter in each BTB entry, so
// a branch's prediction depends on its own past only. Gshare keeps the BTB for targets and takes directions from
// a pattern history table of 2-bit counters indexed by pc XOR the global history of recent branch outcomes, so a
// branch can learn patterns that depend on what other branches (or its own last few runs) did.
enum class PredictorKind { Static, OneBit, TwoBit, Gshare };
const char *predictorName(PredictorKind k);                  // "static", "1bit", "2bit", "gshare"
bool parsePredictor(const std::string &s, PredictorKind &out);
const unsigned kMaxHistoryBits = 16;
const unsigned kMaxRasEntries = 64;

// How the kernel picks the next process. Time slices are counted in retired instructions (vm.quantum),
// so a schedule does not depend on pipeline timing unless a process sleeps.
//   RoundRobin: a FIFO ready queue; the running process goes to the back after `quantum` instructions.
//   Fcfs:       the same queue, no preemption: a process keeps the CPU until it exits or sleeps.
//   Priority:   the ready process with the lowest nice value runs; it preempts a worse one at once,
//               equal ones share the CPU round-robin, and worse ones wait (they can starve).
//   Cfs:        Linux's Completely Fair Scheduler (2.6.23 - 6.5): the process with the smallest virtual
//               runtime (instructions run, scaled by 1024 / weight; nice 0 = weight 1024, each nice step
//               about 1.25x) runs. `quantum` is the target latency, shared out by weight.
//   Mlfq:       a multi-level feedback queue (the OSTEP rules): three round-robin queues with slices of
//               quantum, 2x and 4x; a process starts in the top queue and moves down once it has used its
//               queue's allotment (counted across sleeps, so sleeping just before it runs out does not
//               help); a higher queue preempts a lower one; every kMlfqBoost slices' worth of instructions,
//               every process goes back to the top so long-running ones do not starve. Nice is ignored.
//   Eevdf:      Linux's Earliest Eligible Virtual Deadline First (6.6+): vruntime as in CFS; a process is
//               eligible while it has received no more than its fair share (lag = average vruntime - its
//               vruntime >= 0), and each asks for `quantum` instructions, giving a virtual deadline of
//               vruntime + quantum * 1024 / weight. The eligible process with the earliest deadline runs.
//               A sleeper keeps its lag, so it neither loses nor gains by sleeping.
enum class SchedPolicy { RoundRobin, Fcfs, Priority, Cfs, Mlfq, Eevdf };
const int kMlfqLevels = 3;
const int kMlfqBoost = 20;                                    // boost period, in multiples of the quantum
const char *schedPolicyName(SchedPolicy p);                  // "rr", "fcfs", "priority", "cfs", "mlfq", "eevdf"
bool parseSchedPolicy(const std::string &s, SchedPolicy &out);
uint32_t niceWeight(int nice);                                // Linux's sched_prio_to_weight, nice -20 .. 19

// Machine mode. By default the simulator's built-in (C++) kernel runs every program as a user process:
// ecall is a system call it serves, and of the CSRs only the user counters (cycle, time, instret) can be
// read. With `bare`, the program owns the whole machine instead: it starts in machine mode at address 0,
// and every trap - ecall, illegal instruction, access fault, misaligned access, timer interrupt - goes to
// the handler at mtvec, as on real hardware. It can drop to user mode with mret. Demand paging stays
// invisible underneath (the program's address space is its physical memory). ebreak still pauses the
// simulator, and running off the end of the code still finishes.
//
// Memory-mapped devices (machine mode only, and only with `bare`):
//   0x02000000  msip         bit 0 raises a machine software interrupt     (CLINT layout)
//   0x02004000  mtimecmp     64 bits: the timer interrupt is pending while mtime >= mtimecmp
//   0x0200BFF8  mtime        64 bits, read-only here: the cycle count
//   0x03000000  console      a byte stored here is printed
//   0x03000004  halt         a word stored here stops the machine with that exit code
enum class Priv : uint8_t { User = 0, Machine = 3 };
namespace mmio {
const uint32_t MSIP = 0x02000000, MTIMECMP = 0x02004000, MTIME = 0x0200BFF8;
const uint32_t CONSOLE = 0x03000000, HALT = 0x03000004;
}
namespace mstatus {
const uint32_t MIE = 1u << 3, MPIE = 1u << 7, MPP = 3u << 11, MPRV = 1u << 17;
}
const uint32_t MIP_MSIP = 1u << 3, MIP_MTIP = 1u << 7, MIP_MEIP = 1u << 11;

// Machine-mode state.
struct CsrState {
    Priv priv = Priv::Machine;
    uint32_t mstatus = 0, mtvec = 0, mscratch = 0, mepc = 0, mcause = 0, mtval = 0, mie = 0, satp = 0;
    bool msip = false;                 // software interrupt pending (the CLINT's msip register)
    uint64_t mtimecmp = ~0ull;
};
// mcause values
namespace cause {
const uint32_t MISALIGNED_FETCH = 0, FETCH_ACCESS = 1, ILLEGAL = 2, BREAKPOINT = 3, MISALIGNED_LOAD = 4,
               LOAD_ACCESS = 5, MISALIGNED_STORE = 6, STORE_ACCESS = 7, ECALL_U = 8, ECALL_M = 11;
const uint32_t INTERRUPT = 0x80000000u, SOFTWARE = INTERRUPT | 3, TIMER = INTERRUPT | 7;
}
std::string causeName(uint32_t mcause);

struct MachineConfig {
    CacheConfig icache, dcache;        // off unless enabled
    uint32_t memoryCycles = 20;        // main-memory latency: a cache miss, a dirty write-back, a write-through store
    CpuModel model = CpuModel::Pipelined;
    bool forwarding = true;
    PredictorKind predictor = PredictorKind::TwoBit;
    unsigned btbEntries = 16;
    unsigned historyBits = 8;          // gshare: global history length; the PHT has 2^historyBits counters
    unsigned rasEntries = 0;           // return-address stack depth; 0 = off (returns use the BTB)
    bool virtualMemory = false;
    bool bare = false;                 // the program runs in machine mode and handles its own traps (see above)
    vmm::Config vm;                    // paging parameters (virtualMemory), stack / heap sizes (always)
    uint64_t maxCycles = 10000000;
    SchedPolicy sched = SchedPolicy::RoundRobin;
    std::vector<int> nice;             // per process (index pid - 1), -20 .. 19; missing ones are 0
    std::vector<vmm::RefEntry> optReferences;   // future reference string for the Optimal policy;
    bool haveOptReferences = false;             // recorded by a pre-run when not given
};

struct Stats {
    uint64_t cycles = 0;
    uint64_t instructions = 0;          // retired, i.e. on the correct path and completed
    uint64_t alu = 0, mulDiv = 0, loads = 0, stores = 0, branches = 0, jumps = 0, system = 0;   // alu excludes RV32M
    uint64_t dataHazards = 0;           // times the pipeline stalled for a data dependency
    uint64_t dataStallCycles = 0;       // = loadUseStalls + rawStalls
    uint64_t loadUseStalls = 0;         // with forwarding: waiting for a load's value
    uint64_t rawStalls = 0;             // without forwarding: waiting for a producer to write back
    uint64_t forwardExMem = 0;          // EX/MEM -> EX
    uint64_t forwardMemWbEx = 0;        // MEM/WB -> EX
    uint64_t forwardMemWbMem = 0;       // MEM/WB -> MEM (store data)
    uint64_t mispredictions = 0;        // branches / jumps whose next pc was predicted wrongly
    uint64_t controlStallCycles = 0;    // cycles lost to those (2 per misprediction)
    uint64_t returns = 0;               // jumps that return through a link register (jalr x0, 0(ra))
    uint64_t returnMispredictions = 0;
    uint64_t branchesTaken = 0;
    uint64_t vmStallCycles = 0;         // pipeline frozen by page walks, fault service, context switches
    uint64_t cacheStallCycles = 0;      // pipeline frozen by cache misses, write-backs and write-through stores
    uint64_t traps = 0;
    uint64_t contextSwitches = 0;
    uint64_t idleCycles = 0;            // no process ready (every live one asleep), or waiting in wfi
    uint64_t interrupts = 0;            // timer and software interrupts taken
    uint64_t serializeCycles = 0;       // younger instructions squashed behind CSR instructions, mret and wfi
    double cpi() const { return instructions ? double(cycles) / double(instructions) : 0.0; }
};

enum class Trap : uint8_t {
    None, FetchFault, MisalignedFetch, Illegal, EndOfProgram, Ecall, Ebreak,
    LoadMisaligned, StoreMisaligned, LoadFault, StoreFault,
};
const char *trapName(Trap t);

// An instruction in flight (one pipeline register), or the instruction just executed.
struct Slot {
    bool valid = false;
    uint32_t pc = 0;
    Inst in;
    uint64_t seq = 0;                  // fetch order
    uint32_t predicted = 0;            // next pc predicted at fetch
    Trap trap = Trap::None;
    vmm::Fault fault = vmm::FAULT_NONE;
    uint32_t a = 0, b = 0;             // operand values
    ExecResult ex;
    uint32_t result = 0;               // value written to rd
    bool mispredicted = false;
    bool btbHit = false;               // the predictor held an entry for this pc at fetch
    bool fromRas = false;              // the predicted target came from the return-address stack
    unsigned pht = 0;                  // gshare: the PHT counter used for the prediction
    uint32_t history = 0;              // gshare: the global history at fetch, before this instruction
    unsigned rasTop = 0, rasCount = 0; // return-address stack pointer at fetch, before this instruction
    uint32_t rasSaved = 0;             // and its top entry (see BranchPredictor)
};

enum class Stage { IF, ID, EX, MEM, WB };

struct Forward {
    Stage to;          // stage that received the value
    uint8_t reg;
    Stage from;        // stage that supplied it (EX/MEM -> EX shows as MEM, MEM/WB -> EX as WB)
    uint32_t value;
};

enum class EventKind : uint8_t { PageFault, Eviction, Syscall, ContextSwitch, Kill, Exit, Breakpoint, Sleep, Wake, Idle, Level, Trap };
const char *eventKindName(EventKind k);

// A kernel event, for the event log.
struct Event {
    uint64_t cycle = 0;
    int pid = 0;
    EventKind kind = EventKind::Syscall;
    std::string text;
    bool hasAddr = false;
    uint32_t addr = 0;                 // faulting / evicted / allocated address, when there is one
};

// The data memory access completed in a cycle (at most one: the instruction in MEM).
struct MemAccess {
    bool valid = false;
    bool write = false;
    uint32_t addr = 0;
    unsigned size = 0;
    uint32_t value = 0;                // loaded (before extension) or stored value
};

// The branch predictor update made by the branch or jump in EX.
struct PredictorEvent {
    bool valid = false;
    unsigned index = 0;                // BTB entry
    uint32_t pc = 0;
    bool hit = false;                  // the BTB held an entry for this pc when it was fetched
    bool taken = false;
    bool mispredicted = false;
    bool branch = false;               // a conditional branch (else a jump)
    bool fromRas = false;              // a return predicted from the return-address stack
    bool isReturn = false;
    bool gshare = false;
    unsigned pht = 0;                  // gshare: PHT counter updated
    uint32_t history = 0;              // gshare: history used to index it
    int counterBefore = -1;            // the direction counter trained (1bit / 2bit: the BTB entry's, gshare: the PHT's),
    int counterAfter = -1;             // before and after; -1: none (a new entry, a jump, or static prediction)
};

// What happened in the last step, for visualisation.
struct CycleInfo {
    Slot stage[5];                     // contents of IF, ID, EX, MEM, WB during the cycle
    bool stalled = false;              // ID held back by a data hazard
    bool flushed = false;              // a misprediction squashed IF and ID
    std::vector<Forward> forwards;
    MemAccess mem;
    PredictorEvent bp;
    std::vector<Event> events;         // kernel events (traps, exits, switches)
    int pid = 0;
    uint64_t cycle = 0;                // cycle count after this step
    uint32_t pc = 0;                   // next fetch address after this step
    bool breakpoint = false;           // this step stopped at a breakpoint
    // For the datapath view (pipeline only):
    bool pipelined = false;
    bool trapTaken = false;            // the instruction in MEM trapped: the pipeline was squashed
    bool interrupt = false;            // an interrupt was taken before the instruction in MEM
    bool serialized = false;           // a CSR instruction, mret or wfi in MEM squashed the younger ones
    bool bare = false;                 // machine mode is on (MachineConfig::bare)
    Priv priv = Priv::User;            // privilege level after this step
    uint32_t exReadA = 0, exReadB = 0; // rs1 / rs2 values held in ID/EX, before forwarding
    uint32_t memReadB = 0;             // store data held in EX/MEM, before MEM/WB -> MEM forwarding
    CacheAccess icache, dcache;        // cache accesses this cycle (when the caches are on)
    // Virtual memory only: how the instruction in MEM translated its fetch address and its data address
    // (or the page fault one of them took). The references are counted in MEM, where they cannot be undone.
    vmm::Translation xlateFetch, xlateData;
};

// Branch prediction at fetch. The instruction is decoded in IF here, so the predictor knows whether it is a
// branch, a call or a return (real hardware keeps predecode bits for this).
//   BTB:  direct-mapped, tagged by pc; holds the last target (and, for 1bit / 2bit, the direction counter).
//   PHT:  gshare's 2-bit counters, indexed by (pc / 4) XOR history.
//   RAS:  a circular stack of return addresses: a call (jal / jalr writing ra or t0) pushes pc + 4, a return
//         (jalr reading ra or t0, writing neither) pops, as in the RISC-V spec's hint table.
// The history and the stack are updated speculatively at fetch, with the predicted outcome. Each fetched slot
// remembers the state before it; when a branch in EX turns out mispredicted, that state is restored and the
// branch's real outcome applied, and when an instruction traps, its state is restored before it runs again.
// Like real hardware, the stack restores its pointer and only the top entry, which is exact for the two
// wrong-path instructions a misprediction squashes. The counters and the BTB are trained in EX.
class BranchPredictor {
public:
    struct Entry { bool valid = false; uint32_t pc = 0, target = 0; uint8_t counter = 0; };
    BranchPredictor(PredictorKind kind, unsigned entries, unsigned historyBits, unsigned rasEntries);
    void predict(Slot &s);                                     // sets s.predicted, btbHit, fromRas and the checkpoint
    void resolve(const Slot &s, bool mispredicted);            // s in EX: train, and repair on a misprediction
    void restore(const Slot &s);                               // s trapped: back to its checkpoint
    void checkpoint(Slot &s) const;                            // record the state before s (every fetched slot)
    unsigned indexOf(uint32_t pc) const { return (pc >> 2) % static_cast<unsigned>(table_.size()); }
    unsigned phtIndex(uint32_t pc, uint32_t history) const { return ((pc >> 2) ^ history) & (static_cast<unsigned>(pht_.size()) - 1); }
    bool holds(uint32_t pc) const;                             // an entry for exactly this pc exists
    int counterFor(const Slot &s) const;                       // the direction counter s trains, -1 if none
    void reset();
    const std::vector<Entry> &entries() const { return table_; }
    const std::vector<uint8_t> &pht() const { return pht_; }
    uint32_t history() const { return history_; }
    unsigned historyBits() const { return historyBits_; }
    std::vector<uint32_t> ras() const;                         // top first
    unsigned rasEntries() const { return static_cast<unsigned>(ras_.size()); }
    PredictorKind kind() const { return kind_; }
    static bool isCall(const Inst &in);
    static bool isReturn(const Inst &in);
private:
    PredictorKind kind_;
    std::vector<Entry> table_;
    unsigned historyBits_;
    std::vector<uint8_t> pht_;
    uint32_t history_ = 0;
    std::vector<uint32_t> ras_;
    unsigned top_ = 0, count_ = 0;                             // next free slot, entries held
    bool predictTaken(const Entry &e) const;
    void stackOps(const Inst &in, uint32_t pc, uint32_t *popped);
    void rewind(const Slot &s);
};

enum class Status { Running, Finished, Breakpoint, CycleLimit };

struct Breakpoint {
    int pid = 0;           // 0: any process
    uint32_t pc = 0;
    bool operator<(const Breakpoint &o) const { return pid != o.pid ? pid < o.pid : pc < o.pc; }
};
const char *statusName(Status s);

// Scheduling state and timing of one process. Times are cycles since the start.
struct SchedInfo {
    int nice = 0;
    uint32_t weight = 1024;
    uint64_t vruntime = 0;             // CFS virtual runtime, in units of 2^-22 nice-0 instructions
    uint64_t wakeAt = 0;               // while sleeping
    uint64_t sleepStart = 0;
    uint64_t runCycles = 0;            // cycles it had the CPU (including switch costs and stalls)
    uint64_t sleepCycles = 0;          // cycles asleep
    int64_t firstRun = -1;             // when it first got the CPU (response time)
    int64_t end = -1;                  // when it exited (turnaround time)
    int level = 0;                     // MLFQ queue, 0 = top
    uint64_t used = 0;                 // MLFQ: instructions run in this queue (its allotment is the queue's slice)
    uint64_t deadline = 0;             // EEVDF virtual deadline, in vruntime units
    int64_t lag = 0;                   // EEVDF: lag when it went to sleep, in vruntime units
    double virtualRuntime() const { return static_cast<double>(vruntime) / 4194304.0; }
    double virtualDeadline() const { return static_cast<double>(deadline) / 4194304.0; }
};

class Machine {
public:
    explicit Machine(const MachineConfig &cfg);
    ~Machine();

    // Create one process per program and start the first. False (with `err`) on a bad configuration.
    bool load(const std::vector<Program> &programs, std::string &err);

    Status step();                                  // one cycle (pipelined) or one instruction (single-cycle)
    Status run(uint64_t maxSteps = ~0ull);          // until finished, a breakpoint, or the cycle limit

    // Pause when an instruction at one of these addresses is fetched (pipeline) or is about to execute
    // (single-cycle). The next step() resumes. Every process's code starts at address 0, so a breakpoint
    // names its process; pid 0 means any process.
    void setBreakpoints(const std::vector<Breakpoint> &bps) { breakpoints_ = std::set<Breakpoint>(bps.begin(), bps.end()); }
    void setBreakpoints(const std::vector<uint32_t> &pcs) {
        breakpoints_.clear();
        for (uint32_t pc : pcs) breakpoints_.insert({0, pc});
    }
    const std::set<Breakpoint> &breakpoints() const { return breakpoints_; }
    Status status() const { return status_; }

    // ---- inspection
    const MachineConfig &config() const { return cfg_; }
    const Stats &stats() const { return stats_; }
    const CycleInfo &lastCycle() const { return last_; }
    const std::vector<Event> &eventLog() const { return log_; }
    int currentPid() const { return pid_; }
    uint32_t pc() const { return pc_; }
    std::vector<int> pids() const;
    uint32_t reg(int pid, unsigned r) const;        // registers of any process (live ones from the CPU)
    uint32_t pcOf(int pid) const;
    uint8_t readByte(int pid, uint32_t addr) const; // no side effects; works after the process exited
    uint32_t readWord(int pid, uint32_t addr) const;
    const Program &program(int pid) const;
    const SchedInfo &sched(int pid) const { return sched_.at(static_cast<size_t>(pid - 1)); }
    // Cycles a process has spent ready but not running: its age minus running and sleeping time.
    uint64_t waitCycles(int pid) const;
    const std::deque<int> &readyQueue() const { return ready_; }
    // EEVDF lag in nice-0 instructions: positive when a process is owed CPU time (it is then eligible).
    // A sleeping process reports the lag it keeps; a finished one 0.
    double lag(int pid) const;
    const vmm::VMM &vm() const { return *vm_; }
    const BranchPredictor &predictor() const { return bp_; }
    const Cache *icache() const { return icache_.get(); }
    const Cache *dcache() const { return dcache_.get(); }
    const CsrState &csrs() const { return csr_; }
    uint64_t mtime() const { return clock(); }
    uint32_t csrValue(unsigned number) const;      // what a csrr would read in machine mode (0 if unknown)

private:
    CsrState csr_;
    bool halted_ = false;              // the halt device was written during this step
    int haltCode_ = 0;
    bool csrReadable(unsigned number) const;
    // CSR instructions, mret and wfi, in MEM. Sets s.result (the old CSR value) and the next pc; returns
    // Trap::Illegal when not allowed.
    Trap systemOp(Slot &s, uint32_t &nextPc);
    uint32_t pendingInterrupt() const;  // mcause of the interrupt to take now, or 0
    void enterTrap(uint32_t pc, uint32_t mcause, uint32_t mtval);
    bool isMmio(uint32_t addr) const;
    bool paging() const { return cfg_.virtualMemory; }   // record translations (CycleInfo::xlate*)
    bool mmioAccess(Slot &s, uint32_t storeData);   // false: access fault
    void finishHalt(const Slot &s);
    std::unique_ptr<Cache> icache_, dcache_;
    uint64_t pendingCacheStall_ = 0;
    void invalidateFrame(uint32_t frame);   // a frame now holds another page
    MachineConfig cfg_;
    std::unique_ptr<vmm::VMM> vm_;
    std::vector<Program> programs_;     // index pid - 1
    BranchPredictor bp_;
    Stats stats_;
    CycleInfo last_;
    std::vector<Event> log_;
    Status status_ = Status::Running;
    std::set<Breakpoint> breakpoints_;

    // CPU state of the running process
    int pid_ = 0;
    uint32_t x_[32] = {};
    uint32_t pc_ = 0;
    uint64_t seq_ = 0;
    uint64_t slice_ = 0;               // instructions retired in the current time slice
    uint64_t pendingStall_ = 0;        // frozen cycles to add at the end of this step
    bool fetchBlocked_ = false;        // a trapping instruction was fetched: wait for it (or a redirect)
    Slot ifid_, idex_, exmem_, memwb_; // pipeline registers

    // ---- shared pieces
    uint32_t textEnd() const;
    vmm::Fault probe(uint32_t addr, vmm::Access acc, bool pinCode, uint32_t codePc);
    Slot fetchSlot(uint32_t pc);
    // Memory part of an instruction. Returns Trap::None after doing the access (and committing the
    // references), or the trap to take; nothing is changed when it traps.
    Trap memoryAccess(Slot &s, uint32_t storeData);
    void retire(const Slot &s);
    void writeReg(unsigned rd, uint32_t v) { if (rd) x_[rd] = v; }

    // ---- scheduler
    std::vector<SchedInfo> sched_;     // index pid - 1
    std::deque<int> ready_;            // ready processes in arrival order (the running one is not in it)
    int sleeping_ = 0;
    bool wokeUp_ = false;              // a process woke since the last preemption check
    uint64_t pendingIdle_ = 0;         // cycles the CPU idled during this step
    uint64_t cfsMinVruntime_ = 0;
    uint64_t sinceBoost_ = 0;          // MLFQ: instructions retired since the last priority boost
    uint64_t lastAvgVruntime_ = 0;     // EEVDF: the average vruntime when last computed (for an idle CPU)
    std::vector<int> ended_;           // processes that exited during this step
    uint64_t clock() const { return stats_.cycles + pendingIdle_; }
    SchedInfo &si(int pid) { return sched_[static_cast<size_t>(pid - 1)]; }
    // EEVDF: the weighted average vruntime of the runnable processes, kept as base + sum / weight with
    // base the smallest vruntime so the products stay small
    struct VAverage { uint64_t base = 0, weight = 0, sum = 0; };
    VAverage averageVruntime() const;
    uint64_t averageOf(const VAverage &a) const { return a.weight ? a.base + a.sum / a.weight : lastAvgVruntime_; }
    static bool eligible(const SchedInfo &s, const VAverage &a);
    uint64_t eevdfRequest(const SchedInfo &s) const;   // the slice as a vruntime distance
    void mlfqBoost();
    uint64_t sliceLength() const;      // instructions the running process may run before a preemption check
    size_t bestReady() const;          // index in ready_ of the process the policy would run next
    int preemptTarget();               // at an instruction boundary: the process to switch to, or -1
    void schedule();                   // the running process cannot continue: run another (or idle, or finish)
    void wakeSleepers();
    void sleep(uint32_t cycles);

    // ---- kernel
    void takeTrap(const Slot &s, Trap t, uint32_t addr);   // the CPU has already squashed younger work
    void kill(const std::string &reason, int code, uint32_t atPc, bool hasAddr = false, uint32_t addr = 0);
    void afterExit();
    void switchTo(int pid);
    void saveContext(uint32_t resumePc);
    void loadContext(int pid);
    void event(EventKind kind, const std::string &text);
    void event(EventKind kind, const std::string &text, uint32_t addr);
    void eventAs(int pid, EventKind kind, const std::string &text);

    // ---- CPU models
    void cyclePipelined();
    void stepSingleCycle();
    void squashPipeline();
    bool dependsOn(const Slot &consumer, const Slot &producer) const;
};

}  // namespace rv
