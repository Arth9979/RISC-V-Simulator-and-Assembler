#include "machine.hpp"

#include <algorithm>
#include <cstdio>

namespace rv {

namespace {

std::string hex(uint32_t v) {
    char buf[16];
    std::snprintf(buf, sizeof buf, "0x%x", static_cast<unsigned>(v));
    return buf;
}

const size_t kLogLimit = 200000;

const uint32_t kNiceWeights[40] = {
    88761, 71755, 56483, 46273, 36291, 29154, 23254, 18705, 14949, 11916,
    9548,  7620,  6100,  4904,  3906,  3121,  2501,  1991,  1586,  1277,
    1024,  820,   655,   526,   423,   335,   272,   215,   172,   137,
    110,   87,    70,    56,    45,    36,    29,    23,    18,    15,
};
const int kVrShift = 22;   // vruntime fixed point: 1 nice-0 instruction = 2^22

}  // namespace

const char *schedPolicyName(SchedPolicy p) {
    switch (p) {
        case SchedPolicy::RoundRobin: return "rr";
        case SchedPolicy::Fcfs: return "fcfs";
        case SchedPolicy::Priority: return "priority";
        case SchedPolicy::Cfs: return "cfs";
        case SchedPolicy::Mlfq: return "mlfq";
        case SchedPolicy::Eevdf: return "eevdf";
    }
    return "?";
}

bool parseSchedPolicy(const std::string &s, SchedPolicy &out) {
    for (SchedPolicy p : {SchedPolicy::RoundRobin, SchedPolicy::Fcfs, SchedPolicy::Priority, SchedPolicy::Cfs,
                          SchedPolicy::Mlfq, SchedPolicy::Eevdf})
        if (s == schedPolicyName(p)) { out = p; return true; }
    if (s == "round-robin") { out = SchedPolicy::RoundRobin; return true; }
    return false;
}

uint32_t niceWeight(int nice) { return kNiceWeights[std::min(19, std::max(-20, nice)) + 20]; }

const char *trapName(Trap t) {
    switch (t) {
        case Trap::None: return "none";
        case Trap::FetchFault: return "instruction page fault";
        case Trap::MisalignedFetch: return "instruction address misaligned";
        case Trap::Illegal: return "illegal instruction";
        case Trap::EndOfProgram: return "end of program";
        case Trap::Ecall: return "environment call";
        case Trap::Ebreak: return "breakpoint";
        case Trap::LoadMisaligned: return "load address misaligned";
        case Trap::StoreMisaligned: return "store address misaligned";
        case Trap::LoadFault: return "load page fault";
        case Trap::StoreFault: return "store page fault";
    }
    return "?";
}

const char *eventKindName(EventKind k) {
    switch (k) {
        case EventKind::PageFault: return "page-fault";
        case EventKind::Eviction: return "eviction";
        case EventKind::Syscall: return "syscall";
        case EventKind::ContextSwitch: return "context-switch";
        case EventKind::Kill: return "kill";
        case EventKind::Exit: return "exit";
        case EventKind::Breakpoint: return "breakpoint";
        case EventKind::Sleep: return "sleep";
        case EventKind::Wake: return "wake";
        case EventKind::Idle: return "idle";
        case EventKind::Level: return "level";
        case EventKind::Trap: return "trap";
    }
    return "?";
}

static std::string syscallName(uint32_t a7) {
    switch (a7) {
        case 1: return "print_int";
        case 4: return "print_string";
        case 9: return "sbrk";
        case 10: return "exit";
        case 11: return "print_char";
        case 17: case 93: return "exit";
        case 32: return "sleep";
    }
    return "ecall " + std::to_string(a7);
}

const char *statusName(Status s) {
    switch (s) {
        case Status::Running: return "running";
        case Status::Finished: return "finished";
        case Status::Breakpoint: return "breakpoint";
        case Status::CycleLimit: return "cycle-limit";
    }
    return "?";
}

// ---------------------------------------------------------------------------------------- predictor
const char *predictorName(PredictorKind k) {
    switch (k) {
        case PredictorKind::Static: return "static";
        case PredictorKind::OneBit: return "1bit";
        case PredictorKind::TwoBit: return "2bit";
        case PredictorKind::Gshare: return "gshare";
    }
    return "?";
}

bool parsePredictor(const std::string &s, PredictorKind &out) {
    for (PredictorKind k : {PredictorKind::Static, PredictorKind::OneBit, PredictorKind::TwoBit, PredictorKind::Gshare})
        if (s == predictorName(k)) { out = k; return true; }
    return false;
}

namespace {
bool isLink(uint8_t r) { return r == 1 || r == 5; }   // ra, t0
}

BranchPredictor::BranchPredictor(PredictorKind kind, unsigned entries, unsigned historyBits, unsigned rasEntries)
    : kind_(kind), table_(entries ? entries : 1),
      historyBits_(historyBits < 1 ? 1 : historyBits > kMaxHistoryBits ? kMaxHistoryBits : historyBits),
      pht_(kind == PredictorKind::Gshare ? (1u << historyBits_) : 0, 1),
      ras_(rasEntries > kMaxRasEntries ? kMaxRasEntries : rasEntries) {}

bool BranchPredictor::isCall(const Inst &in) {
    return (in.op == Op::Jal || in.op == Op::Jalr) && isLink(in.rd);
}

bool BranchPredictor::isReturn(const Inst &in) {
    return in.op == Op::Jalr && isLink(in.rs1) && !(isLink(in.rd) && in.rd == in.rs1);
}

bool BranchPredictor::predictTaken(const Entry &e) const {
    return kind_ == PredictorKind::TwoBit ? e.counter >= 2 : e.counter != 0;
}

void BranchPredictor::checkpoint(Slot &s) const {
    s.history = history_;
    s.rasTop = top_;
    s.rasCount = count_;
    if (!ras_.empty()) s.rasSaved = ras_[(top_ + ras_.size() - 1) % ras_.size()];
}

void BranchPredictor::rewind(const Slot &s) {
    history_ = s.history;
    if (ras_.empty()) return;
    top_ = s.rasTop;
    count_ = s.rasCount;
    ras_[(top_ + ras_.size() - 1) % ras_.size()] = s.rasSaved;
}

void BranchPredictor::stackOps(const Inst &in, uint32_t pc, uint32_t *popped) {
    if (ras_.empty()) return;
    const unsigned n = static_cast<unsigned>(ras_.size());
    if (isReturn(in) && count_ > 0) {
        top_ = (top_ + n - 1) % n;
        count_--;
        if (popped) *popped = ras_[top_];
    }
    if (isCall(in)) {
        ras_[top_] = pc + 4;
        top_ = (top_ + 1) % n;
        if (count_ < n) count_++;   // a full stack overwrites its oldest entry
    }
}

void BranchPredictor::predict(Slot &s) {
    checkpoint(s);
    const uint32_t pc = s.pc;
    s.predicted = pc + 4;
    s.btbHit = holds(pc);
    const Kind k = kindOf(s.in.op);
    if (k != Kind::Branch && k != Kind::Jump) return;
    const bool wantsPop = !ras_.empty() && isReturn(s.in) && count_ > 0;
    uint32_t popped = 0;
    stackOps(s.in, pc, &popped);
    if (wantsPop) {
        s.predicted = popped;
        s.fromRas = true;
        return;
    }
    const Entry &e = table_[indexOf(pc)];
    switch (kind_) {
        case PredictorKind::Static: break;
        case PredictorKind::OneBit: case PredictorKind::TwoBit:
            if (s.btbHit && predictTaken(e)) s.predicted = e.target;
            break;
        case PredictorKind::Gshare:
            if (k == Kind::Branch) {
                s.pht = phtIndex(pc, history_);
                if (s.btbHit && pht_[s.pht] >= 2) s.predicted = e.target;
                history_ = ((history_ << 1) | (s.predicted != pc + 4 ? 1u : 0u)) & ((1u << historyBits_) - 1);
            } else if (s.btbHit) {
                s.predicted = e.target;
            }
            break;
    }
}

void BranchPredictor::resolve(const Slot &s, bool mispredicted) {
    const uint32_t pc = s.pc;
    const bool taken = s.ex.taken, branch = kindOf(s.in.op) == Kind::Branch;
    Entry &e = table_[indexOf(pc)];
    if (kind_ == PredictorKind::OneBit || kind_ == PredictorKind::TwoBit) {
        const bool two = kind_ == PredictorKind::TwoBit;
        if (!e.valid || e.pc != pc) {
            e.valid = true;
            e.pc = pc;
            e.counter = taken ? (two ? 2 : 1) : (two ? 1 : 0);   // two-bit: start weakly in the observed direction
        } else if (two) {
            if (taken && e.counter < 3) e.counter++;
            if (!taken && e.counter > 0) e.counter--;
        } else {
            e.counter = taken ? 1 : 0;
        }
        if (taken) e.target = s.ex.nextPc;
    } else if (kind_ == PredictorKind::Gshare) {
        if (branch) {
            uint8_t &c = pht_[s.pht];
            if (taken && c < 3) c++;
            if (!taken && c > 0) c--;
        }
        if (taken) {   // the BTB only needs to know targets
            e.valid = true;
            e.pc = pc;
            e.target = s.ex.nextPc;
        }
    }
    if (mispredicted) {
        // Everything fetched after this instruction is being squashed: undo its speculative updates and
        // replay this instruction's with the real outcome.
        rewind(s);
        stackOps(s.in, pc, nullptr);
        if (kind_ == PredictorKind::Gshare && branch)
            history_ = ((history_ << 1) | (taken ? 1u : 0u)) & ((1u << historyBits_) - 1);
    }
}

void BranchPredictor::restore(const Slot &s) { rewind(s); }

int BranchPredictor::counterFor(const Slot &s) const {
    if (kind_ == PredictorKind::Gshare)
        return kindOf(s.in.op) == Kind::Branch ? pht_[s.pht] : -1;
    if (kind_ != PredictorKind::OneBit && kind_ != PredictorKind::TwoBit) return -1;
    const Entry &e = table_[indexOf(s.pc)];
    return e.valid && e.pc == s.pc ? e.counter : -1;
}

bool BranchPredictor::holds(uint32_t pc) const {
    if (kind_ == PredictorKind::Static) return false;
    const Entry &e = table_[indexOf(pc)];
    return e.valid && e.pc == pc;
}

std::vector<uint32_t> BranchPredictor::ras() const {
    std::vector<uint32_t> out;
    const unsigned n = static_cast<unsigned>(ras_.size());
    for (unsigned i = 1; i <= count_; i++) out.push_back(ras_[(top_ + n - i) % n]);
    return out;
}

void BranchPredictor::reset() {
    for (Entry &e : table_) e = Entry();
    for (uint8_t &c : pht_) c = 1;   // weakly not taken
    history_ = 0;
    top_ = count_ = 0;
    for (uint32_t &r : ras_) r = 0;
}

// ---------------------------------------------------------------------------------------- machine mode
std::string causeName(uint32_t c) {
    switch (c) {
        case cause::MISALIGNED_FETCH: return "misaligned fetch";
        case cause::FETCH_ACCESS: return "instruction access fault";
        case cause::ILLEGAL: return "illegal instruction";
        case cause::BREAKPOINT: return "breakpoint";
        case cause::MISALIGNED_LOAD: return "misaligned load";
        case cause::LOAD_ACCESS: return "load access fault";
        case cause::MISALIGNED_STORE: return "misaligned store";
        case cause::STORE_ACCESS: return "store access fault";
        case cause::ECALL_U: return "ecall from user mode";
        case cause::ECALL_M: return "ecall from machine mode";
        case cause::SOFTWARE: return "software interrupt";
        case cause::TIMER: return "timer interrupt";
        default: return "cause " + hex(c);
    }
}

namespace {
bool userCounter(unsigned n) {
    return n == csr::CYCLE || n == csr::TIME || n == csr::INSTRET || n == csr::CYCLEH || n == csr::TIMEH || n == csr::INSTRETH;
}
}

bool Machine::csrReadable(unsigned n) const {
    if (!cfg_.bare) return userCounter(n);   // the built-in kernel's user processes see only the counters
    switch (n) {
        case csr::MSTATUS: case csr::MISA: case csr::MIE: case csr::MTVEC: case csr::MSCRATCH: case csr::MEPC:
        case csr::MCAUSE: case csr::MTVAL: case csr::MIP: case csr::MCYCLE: case csr::MINSTRET: case csr::MCYCLEH:
        case csr::MINSTRETH: case csr::MVENDORID: case csr::MARCHID: case csr::MIMPID: case csr::MHARTID:
            return csr_.priv == Priv::Machine;
        default: return userCounter(n);
    }
}

uint32_t Machine::csrValue(unsigned n) const {
    const uint64_t now = clock(), instret = stats_.instructions;
    switch (n) {
        case csr::MSTATUS: return csr_.mstatus;
        case csr::MISA: return (1u << 30) | (1u << 8) | (1u << 12) | (1u << 20);   // RV32, I, M, U
        case csr::MIE: return csr_.mie;
        case csr::MTVEC: return csr_.mtvec;
        case csr::MSCRATCH: return csr_.mscratch;
        case csr::MEPC: return csr_.mepc;
        case csr::MCAUSE: return csr_.mcause;
        case csr::MTVAL: return csr_.mtval;
        case csr::MIP: return (now >= csr_.mtimecmp ? MIP_MTIP : 0) | (csr_.msip ? MIP_MSIP : 0);
        case csr::MCYCLE: case csr::CYCLE: case csr::TIME: return static_cast<uint32_t>(now);
        case csr::MCYCLEH: case csr::CYCLEH: case csr::TIMEH: return static_cast<uint32_t>(now >> 32);
        case csr::MINSTRET: case csr::INSTRET: return static_cast<uint32_t>(instret);
        case csr::MINSTRETH: case csr::INSTRETH: return static_cast<uint32_t>(instret >> 32);
        default: return 0;
    }
}

Trap Machine::systemOp(Slot &s, uint32_t &nextPc) {
    nextPc = s.pc + 4;
    const bool machine = cfg_.bare && csr_.priv == Priv::Machine;
    switch (s.in.op) {
        case Op::Mret: {
            if (!machine) return Trap::Illegal;
            uint32_t st = csr_.mstatus;
            const Priv to = ((st & mstatus::MPP) >> 11) == 3 ? Priv::Machine : Priv::User;
            st = (st & ~mstatus::MIE) | ((st & mstatus::MPIE) ? mstatus::MIE : 0);
            st |= mstatus::MPIE;
            st &= ~mstatus::MPP;                       // the least-privileged mode: user
            if (to != Priv::Machine) st &= ~mstatus::MPRV;
            csr_.mstatus = st;
            csr_.priv = to;
            nextPc = csr_.mepc;
            return Trap::None;
        }
        case Op::Wfi: {
            if (!machine) return Trap::Illegal;
            // Wait for an interrupt that is enabled in mie (mstatus.MIE does not matter here). Only the
            // timer can raise one while the CPU waits, so the clock jumps to mtimecmp; if nothing can ever
            // wake the CPU, it waits until the cycle limit.
            if (csrValue(csr::MIP) & csr_.mie) return Trap::None;
            const uint64_t now = clock();
            uint64_t wake = (csr_.mie & MIP_MTIP) && csr_.mtimecmp != ~0ull ? csr_.mtimecmp : cfg_.maxCycles;
            if (wake > cfg_.maxCycles) wake = cfg_.maxCycles;
            if (wake > now) pendingIdle_ += wake - now;
            return Trap::None;
        }
        default: break;
    }
    // csrrw / csrrs / csrrc and their immediate forms. csrrs / csrrc with x0 (or 0) only read.
    const unsigned n = static_cast<unsigned>(s.in.imm) & 0xFFF;
    const bool imm = info(s.in.op).format == Format::CsrI;
    const bool swap = s.in.op == Op::Csrrw || s.in.op == Op::Csrrwi;
    const bool writes = swap || s.in.rs1 != 0;
    if (!csrReadable(n)) return Trap::Illegal;
    if (writes && ((n >> 10) == 3 || !cfg_.bare)) return Trap::Illegal;   // read-only CSRs
    const uint32_t old = csrValue(n), operand = imm ? s.in.rs1 : s.a;
    s.result = old;
    if (!writes) return Trap::None;
    const uint32_t v = swap ? operand : s.in.op == Op::Csrrs || s.in.op == Op::Csrrsi ? old | operand : old & ~operand;
    switch (n) {
        case csr::MSTATUS: {
            uint32_t st = v & (mstatus::MIE | mstatus::MPIE | mstatus::MPP | mstatus::MPRV);
            const uint32_t mpp = (st & mstatus::MPP) >> 11;
            if (mpp != 0 && mpp != 3) st &= ~mstatus::MPP;   // only machine and user mode exist
            csr_.mstatus = st;
            break;
        }
        case csr::MIE: csr_.mie = v & (MIP_MSIP | MIP_MTIP | MIP_MEIP); break;
        case csr::MTVEC: csr_.mtvec = v & ~2u; break;       // mode 0 (direct) or 1 (vectored)
        case csr::MSCRATCH: csr_.mscratch = v; break;
        case csr::MEPC: csr_.mepc = v & ~3u; break;
        case csr::MCAUSE: csr_.mcause = v; break;
        case csr::MTVAL: csr_.mtval = v; break;
        default: break;   // mip (its bits come from the devices) and the counters ignore writes
    }
    return Trap::None;
}

uint32_t Machine::pendingInterrupt() const {
    if (!cfg_.bare) return 0;
    const uint32_t ready = csrValue(csr::MIP) & csr_.mie;
    if (!ready || (csr_.priv == Priv::Machine && !(csr_.mstatus & mstatus::MIE))) return 0;
    return (ready & MIP_MSIP) ? cause::SOFTWARE : cause::TIMER;   // software before timer, as in the spec
}

void Machine::enterTrap(uint32_t pc, uint32_t mcause, uint32_t mtval) {
    const Priv from = csr_.priv;
    csr_.mepc = pc;
    csr_.mcause = mcause;
    csr_.mtval = mtval;
    uint32_t st = csr_.mstatus;
    st = (st & ~mstatus::MPIE) | ((st & mstatus::MIE) ? mstatus::MPIE : 0);
    st &= ~mstatus::MIE;
    st = (st & ~mstatus::MPP) | (static_cast<uint32_t>(from) << 11);
    csr_.mstatus = st;
    csr_.priv = Priv::Machine;
    const uint32_t base = csr_.mtvec & ~3u;
    pc_ = (csr_.mtvec & 1) && (mcause & cause::INTERRUPT) ? base + 4 * (mcause & ~cause::INTERRUPT) : base;
    fetchBlocked_ = false;
    if (mcause & cause::INTERRUPT) stats_.interrupts++;
    event(EventKind::Trap, causeName(mcause) + " at pc " + hex(pc) + (from == Priv::User ? " (user mode)" : "") + ": to mtvec " + hex(pc_), pc);
}

bool Machine::isMmio(uint32_t a) const {
    return cfg_.bare && csr_.priv == Priv::Machine &&
           ((a >= mmio::MSIP && a < mmio::MTIME + 8) || (a >= mmio::CONSOLE && a < mmio::HALT + 4));
}

bool Machine::mmioAccess(Slot &s, uint32_t data) {
    const uint32_t a = s.ex.addr;
    const unsigned size = accessSize(s.in.op);
    const bool load = kindOf(s.in.op) == Kind::Load;
    uint32_t raw = 0;
    if (a == mmio::CONSOLE) {
        if (!load) vm_->process(pid_).console += static_cast<char>(data & 0xFF);
    } else {
        if (size != 4) return false;   // the timer and halt registers are word-sized
        const uint64_t now = clock();
        switch (a) {
            case mmio::MSIP: if (load) raw = csr_.msip; else csr_.msip = data & 1; break;
            case mmio::MTIMECMP:
                if (load) raw = static_cast<uint32_t>(csr_.mtimecmp);
                else csr_.mtimecmp = (csr_.mtimecmp & 0xFFFFFFFF00000000ull) | data;
                break;
            case mmio::MTIMECMP + 4:
                if (load) raw = static_cast<uint32_t>(csr_.mtimecmp >> 32);
                else csr_.mtimecmp = (csr_.mtimecmp & 0xFFFFFFFFull) | (static_cast<uint64_t>(data) << 32);
                break;
            case mmio::MTIME: raw = static_cast<uint32_t>(now); break;
            case mmio::MTIME + 4: raw = static_cast<uint32_t>(now >> 32); break;
            case mmio::HALT: if (!load) { halted_ = true; haltCode_ = static_cast<int32_t>(data); } break;
            default: return false;
        }
    }
    if (load) s.result = extendLoad(s.in.op, raw);
    MemAccess &m = last_.mem;
    m.valid = true;
    m.write = !load;
    m.addr = a;
    m.size = size;
    m.value = load ? raw : size == 4 ? data : data & ((1u << (8 * size)) - 1);
    return true;
}

void Machine::finishHalt(const Slot &s) {
    halted_ = false;
    retire(s);
    saveContext(s.pc + 4);
    vm_->terminate(pid_, "exit", haltCode_);
    event(EventKind::Exit, "halt device: exit code " + std::to_string(haltCode_));
    afterExit();
}

// ---------------------------------------------------------------------------------------- setup
Machine::Machine(const MachineConfig &cfg) : cfg_(cfg), bp_(cfg.predictor, cfg.btbEntries, cfg.historyBits, cfg.rasEntries) {}

Machine::~Machine() = default;

bool Machine::load(const std::vector<Program> &programs, std::string &err) {
    if (programs.empty()) { err = "no program to run"; return false; }
    if (cfg_.bare && programs.size() != 1) { err = "--bare runs exactly one program: it owns the machine"; return false; }
    programs_ = programs;
    csr_ = CsrState();
    csr_.priv = cfg_.bare ? Priv::Machine : Priv::User;
    halted_ = false;
    vmm::Config c = cfg_.vm;
    if (!cfg_.virtualMemory) {
        // Ideal memory: enough frames for every page any process can have, and no costs. The page size stays
        // the configured one: regions are rounded up to whole pages, so it decides which addresses are legal,
        // and those must not depend on whether paging is simulated.
        c.tlbEntries = 0;
        c.tlbMissCycles = c.faultCycles = c.writebackCycles = c.switchCycles = 0;
        c.policy = vmm::POLICY_LRU;
        c.trace = false;
        uint64_t pages = 0;
        const uint64_t ps = c.pageSize ? c.pageSize : 1;
        auto pagesOf = [ps](uint64_t bytes) { return (bytes + ps - 1) / ps; };
        for (const Program &p : programs)
            pages += pagesOf(4ull * p.text.size()) + pagesOf(p.data.size()) + pagesOf(c.heapMaxBytes) + pagesOf(c.stackBytes) + 1;
        c.numFrames = static_cast<uint32_t>(std::min<uint64_t>(std::max<uint64_t>(pages, 2), 65536));
    }
    err = c.validate();
    if (!err.empty()) return false;
    for (const std::string &e : {cfg_.icache.validate("instruction cache"), cfg_.dcache.validate("data cache")})
        if (!e.empty()) { err = e; return false; }
    icache_.reset(cfg_.icache.enabled ? new Cache(cfg_.icache, cfg_.memoryCycles) : nullptr);
    dcache_.reset(cfg_.dcache.enabled ? new Cache(cfg_.dcache, cfg_.memoryCycles) : nullptr);
    if (c.numFrames < 2) {
        err = "virtual memory needs at least 2 frames (one instruction can touch a code page and a data page)";
        return false;
    }
    vm_.reset(new vmm::VMM(c));
    for (const Program &p : programs) {
        if (p.text.empty()) { err = p.name + ": no instructions"; return false; }
        std::vector<uint8_t> code;
        for (uint32_t w : p.text)
            for (int k = 0; k < 4; k++) code.push_back(static_cast<uint8_t>(w >> (8 * k)));
        int pid = vm_->createProcess(p.name.empty() ? "program" : p.name);
        if (!vm_->setupStandardLayout(pid, code, p.data)) { err = "cannot build the address space of " + p.name; return false; }
    }
    if (cfg_.virtualMemory && c.policy == vmm::POLICY_OPT) {
        if (!cfg_.haveOptReferences) {
            // Optimal replacement needs the future: run the workload once (with any policy - the order of
            // memory references does not depend on it) and record the reference string.
            MachineConfig pre = cfg_;
            pre.vm.policy = vmm::POLICY_LRU;
            pre.vm.trace = false;
            Machine m(pre);
            std::string e;
            if (!m.load(programs, e)) { err = e; return false; }
            m.vm_->setRecording(true);
            m.run();
            cfg_.optReferences = m.vm_->recorded();
            cfg_.haveOptReferences = true;
        }
        vm_->setReferenceString(cfg_.optReferences);
    }
    sched_.assign(programs.size(), SchedInfo());
    for (size_t i = 0; i < programs.size(); i++) {
        int n = i < cfg_.nice.size() ? cfg_.nice[i] : 0;
        if (n < -20 || n > 19) { err = "nice values go from -20 to 19 (pid " + std::to_string(i + 1) + " has " + std::to_string(n) + ")"; return false; }
        sched_[i].nice = n;
        sched_[i].weight = niceWeight(n);
    }
    ready_.clear();
    sleeping_ = 0;
    wokeUp_ = false;
    pendingIdle_ = 0;
    cfsMinVruntime_ = 0;
    sinceBoost_ = 0;
    lastAvgVruntime_ = 0;
    for (SchedInfo &s : sched_) s.deadline = eevdfRequest(s);
    std::vector<int> ids = vm_->pids();
    size_t first = 0;
    for (size_t i = 1; i < ids.size(); i++) {  // priority and EEVDF start with the best process; the rest with pid 1
        if (cfg_.sched == SchedPolicy::Priority && sched_[i].nice < sched_[first].nice) first = i;
        if (cfg_.sched == SchedPolicy::Eevdf && sched_[i].deadline < sched_[first].deadline) first = i;
    }
    for (size_t i = 0; i < ids.size(); i++)
        if (i != first) ready_.push_back(ids[i]);
    status_ = Status::Running;
    loadContext(ids[first]);
    return true;
}

std::vector<int> Machine::pids() const { return vm_ ? vm_->pids() : std::vector<int>(); }

uint32_t Machine::reg(int pid, unsigned r) const {
    r &= 31;
    if (pid == pid_) return x_[r];
    return vm_->process(pid).regs[r];
}

uint32_t Machine::pcOf(int pid) const { return pid == pid_ ? pc_ : vm_->process(pid).pc; }

uint8_t Machine::readByte(int pid, uint32_t addr) const { return vm_->debugByte(pid, addr); }

uint32_t Machine::readWord(int pid, uint32_t addr) const { return vm_->debugLoad32(pid, addr); }

const Program &Machine::program(int pid) const { return programs_.at(static_cast<size_t>(pid - 1)); }

uint64_t Machine::waitCycles(int pid) const {
    const SchedInfo &s = sched(pid);
    uint64_t age = s.end >= 0 ? static_cast<uint64_t>(s.end) : stats_.cycles;
    uint64_t asleep = s.sleepCycles;
    if (vm_->process(pid).state == vmm::PROC_SLEEPING && stats_.cycles > s.sleepStart) asleep += stats_.cycles - s.sleepStart;
    uint64_t busy = s.runCycles + asleep;
    return age > busy ? age - busy : 0;
}

uint32_t Machine::textEnd() const { return program(pid_).textEnd(); }

// ---------------------------------------------------------------------------------------- stepping
Status Machine::step() {
    if (status_ == Status::Breakpoint) status_ = Status::Running;   // resume after a breakpoint
    if (status_ != Status::Running) return status_;
    if (stats_.cycles >= cfg_.maxCycles) return status_ = Status::CycleLimit;
    last_ = CycleInfo();
    last_.pid = pid_;
    last_.pipelined = cfg_.model == CpuModel::Pipelined;
    vm_->setTime(stats_.cycles);
    pendingStall_ = 0;
    pendingCacheStall_ = 0;
    pendingIdle_ = 0;
    ended_.clear();
    const int running = pid_;
    if (sleeping_) wakeSleepers();
    if (cfg_.model == CpuModel::Pipelined) cyclePipelined();
    else stepSingleCycle();
    const uint64_t busy = 1 + pendingStall_ + pendingCacheStall_;
    si(running).runCycles += busy;
    stats_.cycles += busy + pendingIdle_;
    stats_.idleCycles += pendingIdle_;
    for (int p : ended_) si(p).end = static_cast<int64_t>(stats_.cycles);
    stats_.vmStallCycles += pendingStall_;
    stats_.cacheStallCycles += pendingCacheStall_;
    if (status_ == Status::Running && !breakpoints_.empty()) {
        const Slot &f = last_.stage[static_cast<int>(Stage::IF)];
        // pipeline: the instruction fetched this cycle, by the process that was running when it started;
        // single-cycle: the next instruction of the current process
        auto armed = [&](int pid, uint32_t pc) { return breakpoints_.count({0, pc}) || breakpoints_.count({pid, pc}); };
        bool hit = cfg_.model == CpuModel::Pipelined ? f.valid && f.trap == Trap::None && armed(last_.pid, f.pc)
                                                     : armed(pid_, pc_);
        if (hit) {
            status_ = Status::Breakpoint;
            last_.breakpoint = true;
        }
    }
    if (status_ == Status::Running && stats_.cycles >= cfg_.maxCycles) status_ = Status::CycleLimit;
    last_.cycle = stats_.cycles;
    last_.pc = pc_;
    last_.bare = cfg_.bare;
    last_.priv = csr_.priv;
    return status_;
}

Status Machine::run(uint64_t maxSteps) {
    for (uint64_t n = 0; n < maxSteps; n++) {
        Status s = step();
        if (s != Status::Running) return s;
    }
    return status_;
}

void Machine::event(EventKind kind, const std::string &text) {
    eventAs(pid_, kind, text);
}

void Machine::eventAs(int pid, EventKind kind, const std::string &text) {
    Event e;
    e.cycle = clock();
    e.pid = pid;
    e.kind = kind;
    e.text = text;
    last_.events.push_back(e);
    if (log_.size() < kLogLimit) log_.push_back(e);
}

void Machine::event(EventKind kind, const std::string &text, uint32_t addr) {
    event(kind, text);
    last_.events.back().hasAddr = true;
    last_.events.back().addr = addr;
    if (!log_.empty() && log_.size() <= kLogLimit && log_.back().text == text) {
        log_.back().hasAddr = true;
        log_.back().addr = addr;
    }
}

// Is the page usable? In ideal-memory mode a missing page is brought in on the spot, at no cost.
vmm::Fault Machine::probe(uint32_t addr, vmm::Access acc, bool pinCode, uint32_t codePc) {
    vmm::Fault f = vm_->check(pid_, addr, acc);
    if (f == vmm::FAULT_NONRESIDENT && !cfg_.virtualMemory) {
        vmm::FaultResult r = vm_->handleFault(pid_, addr, acc, pinCode ? pid_ : -1, vm_->vpnOf(codePc));
        if (!r.fatal) invalidateFrame(r.frame);
        f = vm_->check(pid_, addr, acc);
    }
    return f;
}

Slot Machine::fetchSlot(uint32_t pc) {
    Slot s;
    s.valid = true;
    s.pc = pc;
    s.seq = seq_++;
    s.predicted = pc + 4;
    bp_.checkpoint(s);
    if (pc == textEnd()) { s.trap = Trap::EndOfProgram; return s; }
    if (pc & 3) { s.trap = Trap::MisalignedFetch; return s; }
    vmm::Fault f = probe(pc, vmm::ACC_FETCH, false, pc);
    if (f != vmm::FAULT_NONE) { s.trap = Trap::FetchFault; s.fault = f; return s; }
    if (icache_) {
        last_.icache = icache_->access(vm_->physical(pid_, pc), false);
        last_.icache.vaddr = pc;
        pendingCacheStall_ += last_.icache.cycles;
    }
    s.in = decode(vm_->load(pid_, pc, 4));
    if (s.in.op == Op::Illegal) s.trap = Trap::Illegal;
    else if (s.in.op == Op::Ecall) s.trap = Trap::Ecall;
    else if (s.in.op == Op::Ebreak) s.trap = Trap::Ebreak;
    else bp_.predict(s);
    return s;
}

Trap Machine::memoryAccess(Slot &s, uint32_t storeData) {
    // Check every reference of the instruction first, then commit them together, so an instruction that
    // traps and restarts is counted exactly once (and the reference string does not depend on timing).
    vmm::Fault f = probe(s.pc, vmm::ACC_FETCH, false, s.pc);   // the code page may have been evicted since IF
    if (f != vmm::FAULT_NONE) { s.fault = f; return Trap::FetchFault; }
    const unsigned size = accessSize(s.in.op);
    const bool isLoad = kindOf(s.in.op) == Kind::Load;
    const vmm::Access acc = isLoad ? vmm::ACC_READ : vmm::ACC_WRITE;
    if (size) {
        if (s.ex.addr % size) return isLoad ? Trap::LoadMisaligned : Trap::StoreMisaligned;
        if (isMmio(s.ex.addr)) {
            pendingStall_ += vm_->commit(pid_, s.pc, vmm::ACC_FETCH, paging() ? &last_.xlateFetch : nullptr);
            if (mmioAccess(s, storeData)) return Trap::None;
            s.fault = vmm::FAULT_INVALID;
            return isLoad ? Trap::LoadFault : Trap::StoreFault;
        }
        f = probe(s.ex.addr, acc, true, s.pc);
        if (f != vmm::FAULT_NONE) { s.fault = f; return isLoad ? Trap::LoadFault : Trap::StoreFault; }
    }
    uint32_t cycles = vm_->commit(pid_, s.pc, vmm::ACC_FETCH, paging() ? &last_.xlateFetch : nullptr);
    if (size) {
        cycles += vm_->commit(pid_, s.ex.addr, acc, paging() ? &last_.xlateData : nullptr);
        if (dcache_) {
            last_.dcache = dcache_->access(vm_->physical(pid_, s.ex.addr), !isLoad);
            last_.dcache.vaddr = s.ex.addr;
            pendingCacheStall_ += last_.dcache.cycles;
        }
        uint32_t raw = isLoad ? vm_->load(pid_, s.ex.addr, size) : storeData;
        if (isLoad) s.result = extendLoad(s.in.op, raw);
        else vm_->store(pid_, s.ex.addr, size, storeData);
        MemAccess &m = last_.mem;
        m.valid = true;
        m.write = !isLoad;
        m.addr = s.ex.addr;
        m.size = size;
        m.value = size == 4 ? raw : raw & ((1u << (8 * size)) - 1);
    }
    pendingStall_ += cycles;
    return Trap::None;
}

void Machine::invalidateFrame(uint32_t frame) {
    const uint32_t ps = vm_->pageSize();
    for (Cache *c : {icache_.get(), dcache_.get()})
        if (c) pendingCacheStall_ += c->invalidate(frame * ps, ps);
}

void Machine::retire(const Slot &s) {
    stats_.instructions++;
    switch (kindOf(s.in.op)) {
        case Kind::Alu:
            if (s.in.op >= Op::Mul && s.in.op <= Op::Remu) stats_.mulDiv++;
            else stats_.alu++;
            break;
        case Kind::Load: stats_.loads++; break;
        case Kind::Store: stats_.stores++; break;
        case Kind::Branch: stats_.branches++; if (s.ex.taken) stats_.branchesTaken++; break;
        case Kind::Jump: stats_.jumps++; break;
        case Kind::System: case Kind::Illegal: stats_.system++; break;
    }
    if (s.mispredicted) {
        stats_.mispredictions++;
        stats_.controlStallCycles += 2;   // the two younger instructions fetched meanwhile are squashed
    }
    if (BranchPredictor::isReturn(s.in)) {
        stats_.returns++;
        if (s.mispredicted) stats_.returnMispredictions++;
    }
    vm_->process(pid_).stats.instructions++;
    SchedInfo &me = si(pid_);
    me.vruntime += (1024ull << kVrShift) / me.weight;
    me.used++;
    slice_++;
    if (cfg_.sched == SchedPolicy::Mlfq && ++sinceBoost_ >= static_cast<uint64_t>(kMlfqBoost) * cfg_.vm.quantum) mlfqBoost();
}

// ---------------------------------------------------------------------------------------- kernel
void Machine::saveContext(uint32_t resumePc) {
    vmm::Process &p = vm_->process(pid_);
    std::copy(x_, x_ + 32, p.regs);
    p.pc = resumePc;
}

void Machine::loadContext(int pid) {
    vmm::Process &p = vm_->process(pid);
    std::copy(p.regs, p.regs + 32, x_);
    x_[0] = 0;
    pc_ = p.pc;
    p.state = vmm::PROC_RUNNING;
    pid_ = pid;
    slice_ = 0;
    if (si(pid).firstRun < 0) si(pid).firstRun = static_cast<int64_t>(clock());
    squashPipeline();
}

void Machine::switchTo(int next) {
    int prev = pid_;
    if (vm_->process(prev).state == vmm::PROC_RUNNING) {   // preempted: back to the ready queue
        vm_->process(prev).state = vmm::PROC_READY;
        ready_.push_back(prev);
    }
    loadContext(next);
    bp_.reset();                      // the predictor is tagged by pc only, and every process starts at 0
    if (cfg_.virtualMemory) pendingStall_ += cfg_.vm.switchCycles;
    vm_->noteContextSwitch(prev, next);
    vm_->contextSwitchTlb();
    stats_.contextSwitches++;
    event(EventKind::ContextSwitch, "context switch from pid " + std::to_string(prev) + " to pid " + std::to_string(next));
}

uint64_t Machine::sliceLength() const {
    const uint64_t q = cfg_.vm.quantum;
    if (cfg_.sched == SchedPolicy::Mlfq) return q << sched(pid_).level;
    if (cfg_.sched != SchedPolicy::Cfs) return q;
    // CFS: every runnable process should run once per period (the target latency, stretched so nobody gets
    // less than the minimum granularity), each for a share proportional to its weight.
    const uint64_t minGran = std::max<uint64_t>(1, q / 8);
    uint64_t total = sched(pid_).weight;
    for (int p : ready_) total += sched(p).weight;
    const uint64_t period = std::max<uint64_t>(q, minGran * (ready_.size() + 1));
    return std::max<uint64_t>(minGran, period * sched(pid_).weight / total);
}

uint64_t Machine::eevdfRequest(const SchedInfo &s) const {
    return (static_cast<uint64_t>(cfg_.vm.quantum) * 1024 << kVrShift) / s.weight;
}

Machine::VAverage Machine::averageVruntime() const {
    VAverage a;
    std::vector<int> runnable(ready_.begin(), ready_.end());
    if (vm_->process(pid_).state == vmm::PROC_RUNNING) runnable.push_back(pid_);
    if (runnable.empty()) return a;
    a.base = ~0ull;
    for (int p : runnable) a.base = std::min(a.base, sched(p).vruntime);
    for (int p : runnable) {
        a.weight += sched(p).weight;
        a.sum += (sched(p).vruntime - a.base) * sched(p).weight;
    }
    return a;
}

// v <= V, compared as (v - base) * W <= sum to avoid rounding
bool Machine::eligible(const SchedInfo &s, const VAverage &a) {
    if (!a.weight || s.vruntime <= a.base) return true;
    return (s.vruntime - a.base) * a.weight <= a.sum;
}

double Machine::lag(int pid) const {
    const vmm::Process &p = vm_->process(pid);
    if (p.state == vmm::PROC_TERMINATED) return 0;
    const SchedInfo &s = sched(pid);
    if (p.state == vmm::PROC_SLEEPING) return static_cast<double>(s.lag) / 4194304.0;
    const uint64_t v = averageOf(averageVruntime());
    return (static_cast<double>(v) - static_cast<double>(s.vruntime)) / 4194304.0;
}

size_t Machine::bestReady() const {
    VAverage avg;
    if (cfg_.sched == SchedPolicy::Eevdf) avg = averageVruntime();
    size_t best = 0;
    for (size_t i = 1; i < ready_.size(); i++) {
        const SchedInfo &a = sched(ready_[i]), &b = sched(ready_[best]);
        bool better = false;
        switch (cfg_.sched) {
            case SchedPolicy::RoundRobin: case SchedPolicy::Fcfs: break;
            case SchedPolicy::Priority: better = a.nice < b.nice; break;
            case SchedPolicy::Cfs: better = a.vruntime < b.vruntime; break;
            case SchedPolicy::Mlfq: better = a.level < b.level; break;
            case SchedPolicy::Eevdf: {
                // the eligible process with the earliest deadline; if none is (the running one is the only
                // eligible process), the one closest to being eligible
                const bool ea = eligible(a, avg), eb = eligible(b, avg);
                better = ea != eb ? ea : ea ? a.deadline < b.deadline : a.vruntime < b.vruntime;
                break;
            }
        }
        if (better) best = i;
    }
    return best;
}

void Machine::mlfqBoost() {
    sinceBoost_ = 0;
    bool moved = false;
    for (int p : vm_->pids()) {
        if (vm_->process(p).state == vmm::PROC_TERMINATED) continue;
        SchedInfo &s = si(p);
        moved |= s.level != 0;
        s.level = 0;
        s.used = 0;
    }
    if (moved) event(EventKind::Level, "priority boost: every process back to queue 0");
}

int Machine::preemptTarget() {
    const bool woke = wokeUp_;
    wokeUp_ = false;
    SchedInfo &me = si(pid_);
    bool expired;
    if (cfg_.sched == SchedPolicy::Mlfq) {
        const uint64_t allotment = static_cast<uint64_t>(cfg_.vm.quantum) << me.level;
        expired = me.used >= allotment;
        if (expired) {
            me.used = 0;
            if (me.level + 1 < kMlfqLevels) {
                me.level++;
                event(EventKind::Level, "moved down to queue " + std::to_string(me.level) + " after using its " +
                                            std::to_string(allotment) + "-instruction allotment");
            }
        }
    } else if (cfg_.sched == SchedPolicy::Eevdf) {
        expired = me.vruntime >= me.deadline;   // it got what it asked for: ask again
        if (expired) me.deadline = me.vruntime + eevdfRequest(me);
    } else {
        expired = slice_ >= sliceLength();
    }
    if (ready_.empty() || cfg_.sched == SchedPolicy::Fcfs) {
        if (expired) slice_ = 0;      // nobody to give the CPU to: start a new slice
        return -1;
    }
    const size_t i = bestReady();
    const SchedInfo &cand = sched(ready_[i]), &cur = me;
    bool take = false;
    switch (cfg_.sched) {
        case SchedPolicy::RoundRobin: take = expired; break;
        case SchedPolicy::Fcfs: break;
        case SchedPolicy::Priority: take = cand.nice < cur.nice || (expired && cand.nice == cur.nice); break;
        case SchedPolicy::Cfs: {
            // a process that just woke preempts if it is well behind (by the minimum granularity);
            // otherwise the running one keeps the CPU until its share of the period is used
            const uint64_t gran = std::max<uint64_t>(1, cfg_.vm.quantum / 8) << kVrShift;
            take = (woke && cand.vruntime + gran < cur.vruntime) || (expired && cand.vruntime < cur.vruntime);
            break;
        }
        case SchedPolicy::Mlfq: take = cand.level < cur.level || (expired && cand.level <= cur.level); break;
        case SchedPolicy::Eevdf:
            // the choice is made again when the running process reaches its deadline or another one wakes
            if (expired || woke) {
                const VAverage avg = averageVruntime();
                take = eligible(cand, avg) && (!eligible(cur, avg) || cand.deadline < cur.deadline);
            }
            break;
    }
    if (!take) {
        if (expired) slice_ = 0;
        return -1;
    }
    const int next = ready_[i];
    ready_.erase(ready_.begin() + static_cast<std::ptrdiff_t>(i));
    return next;
}

void Machine::schedule() {
    const int prev = pid_;
    while (ready_.empty()) {
        if (!sleeping_) { status_ = Status::Finished; return; }
        uint64_t wake = ~0ull;
        for (int p : vm_->pids())
            if (vm_->process(p).state == vmm::PROC_SLEEPING) wake = std::min(wake, sched(p).wakeAt);
        if (wake > clock()) {
            event(EventKind::Idle, "CPU idle for " + std::to_string(wake - clock()) + " cycles: every process is asleep");
            pendingIdle_ += wake - clock();
        }
        wakeSleepers();
    }
    wokeUp_ = false;
    const size_t i = bestReady();
    const int next = ready_[i];
    ready_.erase(ready_.begin() + static_cast<std::ptrdiff_t>(i));
    if (next == prev) loadContext(next);   // it slept and nobody else was ready: no switch
    else switchTo(next);
}

void Machine::wakeSleepers() {
    // in order of wake-up time, then pid
    std::vector<std::pair<uint64_t, int>> due;
    for (int p : vm_->pids())
        if (vm_->process(p).state == vmm::PROC_SLEEPING && sched(p).wakeAt <= clock()) due.push_back({sched(p).wakeAt, p});
    std::sort(due.begin(), due.end());
    if (due.empty()) return;
    uint64_t minVr = ~0ull;   // the fair scheduler's clock: the smallest vruntime of the runnable processes
    if (vm_->process(pid_).state == vmm::PROC_RUNNING) minVr = sched(pid_).vruntime;
    for (int p : ready_) minVr = std::min(minVr, sched(p).vruntime);
    if (minVr != ~0ull) cfsMinVruntime_ = std::max(cfsMinVruntime_, minVr);
    for (const auto &d : due) {
        SchedInfo &s = si(d.second);
        s.sleepCycles += s.wakeAt - s.sleepStart;
        if (cfg_.sched == SchedPolicy::Eevdf) {
            // EEVDF puts it back with the lag it had: V - lag. Adding its weight moves the average towards
            // it, so the lag is scaled up by (W + w) / W first, as Linux's place_entity does.
            const VAverage a = averageVruntime();
            const uint64_t v = averageOf(a);
            if (a.weight) lastAvgVruntime_ = v;
            int64_t lag = s.lag;
            if (a.weight) {
                const int64_t w = static_cast<int64_t>(a.weight), sw = static_cast<int64_t>(s.weight);
                lag = lag / w * (w + sw) + lag % w * (w + sw) / w;
            }
            if (lag >= 0) s.vruntime = static_cast<uint64_t>(lag) > v ? 0 : v - static_cast<uint64_t>(lag);
            else s.vruntime = v + static_cast<uint64_t>(-lag);
            s.deadline = s.vruntime + eevdfRequest(s);
        } else {
            // CFS places a sleeper at most half a period behind the others, so a long sleep earns a quick
            // turn, not a monopoly
            const uint64_t credit = (static_cast<uint64_t>(cfg_.vm.quantum) / 2) << kVrShift;
            if (cfsMinVruntime_ > credit) s.vruntime = std::max(s.vruntime, cfsMinVruntime_ - credit);
        }
        vm_->process(d.second).state = vmm::PROC_READY;
        ready_.push_back(d.second);
        sleeping_--;
        wokeUp_ = true;
        eventAs(d.second, EventKind::Wake, "woke up after " + std::to_string(s.wakeAt - s.sleepStart) + " cycles");
    }
}

void Machine::sleep(uint32_t cycles) {
    SchedInfo &s = si(pid_);
    if (cycles == 0) {                 // sleep(0): yield, go to the back of the queue
        // EEVDF: a yield gives up the rest of the request by pushing the deadline one request further
        if (cfg_.sched == SchedPolicy::Eevdf) s.deadline += eevdfRequest(s);
        vm_->process(pid_).state = vmm::PROC_READY;
        ready_.push_back(pid_);
        event(EventKind::Sleep, "yield");
    } else {
        if (cfg_.sched == SchedPolicy::Eevdf) {
            // remember the lag (while still counted as runnable), within two requests either way
            const uint64_t v = averageOf(averageVruntime());
            lastAvgVruntime_ = v;
            const int64_t limit = static_cast<int64_t>(2 * eevdfRequest(s));
            const int64_t lag = static_cast<int64_t>(v) - static_cast<int64_t>(s.vruntime);
            s.lag = std::max(-limit, std::min(limit, lag));
        }
        s.sleepStart = clock();
        s.wakeAt = clock() + cycles;
        vm_->process(pid_).state = vmm::PROC_SLEEPING;
        sleeping_++;
        event(EventKind::Sleep, "sleep(" + std::to_string(cycles) + ")");
    }
    schedule();
}

void Machine::afterExit() {
    ended_.push_back(pid_);
    schedule();
}

void Machine::kill(const std::string &reason, int code, uint32_t atPc, bool hasAddr, uint32_t addr) {
    saveContext(atPc);
    vm_->terminate(pid_, reason + " at pc " + hex(atPc), code);
    std::string text = "killed: " + reason + " at pc " + hex(atPc) + " (exit code " + std::to_string(code) + ")";
    if (hasAddr) event(EventKind::Kill, text, addr);
    else event(EventKind::Kill, text);
    afterExit();
}

void Machine::takeTrap(const Slot &s, Trap t, uint32_t) {
    if (t != Trap::EndOfProgram) stats_.traps++;
    if (cfg_.bare) {
        // The program handles its own traps. Running off the end of the code still finishes, ebreak still
        // pauses the simulator, and a page that is merely not resident is still paged in underneath.
        switch (t) {
            case Trap::Ecall: return enterTrap(s.pc, csr_.priv == Priv::User ? cause::ECALL_U : cause::ECALL_M, 0);
            case Trap::Illegal: return enterTrap(s.pc, cause::ILLEGAL, s.in.raw);
            case Trap::MisalignedFetch: return enterTrap(s.pc, cause::MISALIGNED_FETCH, s.pc);
            case Trap::LoadMisaligned: return enterTrap(s.pc, cause::MISALIGNED_LOAD, s.ex.addr);
            case Trap::StoreMisaligned: return enterTrap(s.pc, cause::MISALIGNED_STORE, s.ex.addr);
            case Trap::FetchFault: case Trap::LoadFault: case Trap::StoreFault:
                if (s.fault == vmm::FAULT_NONRESIDENT) break;
                return enterTrap(s.pc, t == Trap::FetchFault ? cause::FETCH_ACCESS : t == Trap::LoadFault ? cause::LOAD_ACCESS : cause::STORE_ACCESS,
                                 t == Trap::FetchFault ? s.pc : s.ex.addr);
            default: break;
        }
    }
    switch (t) {
        case Trap::None: break;
        case Trap::EndOfProgram:
            saveContext(s.pc);
            vm_->terminate(pid_, "exit", 0);
            event(EventKind::Exit, "finished (end of program), exit code 0");
            afterExit();
            break;
        case Trap::Ecall: {
            retire(s);
            saveContext(s.pc + 4);
            uint32_t a7 = x_[17], a0 = x_[10], ret = a0, cycles = 0;
            if (a7 == 32) {
                pc_ = s.pc + 4;
                sleep(a0);
                break;
            }
            vmm::SysAction act = vm_->syscall(pid_, a7, a0, ret, cycles);
            pendingStall_ += cycles;
            if (act == vmm::SYS_EXIT) {
                const vmm::Process &p = vm_->process(pid_);
                if (p.termReason == "exit")
                    event(EventKind::Exit, syscallName(a7) + ": exit code " + std::to_string(p.exitCode));
                else
                    event(EventKind::Kill, "killed: " + p.termReason + " (exit code " + std::to_string(p.exitCode) + ")");
                afterExit();
            } else {
                writeReg(10, ret);
                pc_ = s.pc + 4;
                if (a7 == 9) event(EventKind::Syscall, "sbrk(" + std::to_string(static_cast<int32_t>(a0)) + ") = " + hex(ret), ret);
                else if (a7 == 1) event(EventKind::Syscall, "print_int(" + std::to_string(static_cast<int32_t>(a0)) + ")");
                else if (a7 == 4) event(EventKind::Syscall, "print_string(" + hex(a0) + ")", a0);
                else event(EventKind::Syscall, syscallName(a7) + "(" + std::to_string(a0) + ")");
            }
            break;
        }
        case Trap::Ebreak:
            retire(s);
            pc_ = s.pc + 4;
            status_ = Status::Breakpoint;
            event(EventKind::Breakpoint, "breakpoint at pc " + hex(s.pc));
            break;
        case Trap::FetchFault:
        case Trap::LoadFault:
        case Trap::StoreFault: {
            const vmm::Access acc = t == Trap::FetchFault ? vmm::ACC_FETCH : t == Trap::LoadFault ? vmm::ACC_READ : vmm::ACC_WRITE;
            const uint32_t addr = t == Trap::FetchFault ? s.pc : s.ex.addr;
            // A data fault must never evict the code page of the instruction being restarted.
            vmm::FaultResult r = vm_->handleFault(pid_, addr, acc, acc == vmm::ACC_FETCH ? -1 : pid_, vm_->vpnOf(s.pc));
            if (r.fatal) {
                kill(std::string("fatal ") + vmm::faultName(r.kind) + " (" + vmm::accessName(acc) + " " + hex(addr) + ")", -11, s.pc,
                     true, addr);
            } else {
                pendingStall_ += r.cycles;
                invalidateFrame(r.frame);
                pc_ = s.pc;
                const uint32_t ps = vm_->pageSize();
                vmm::Translation &x = acc == vmm::ACC_FETCH ? last_.xlateFetch : last_.xlateData;
                x = vmm::Translation();
                x.valid = true;
                x.type = acc == vmm::ACC_READ ? 'R' : acc == vmm::ACC_WRITE ? 'W' : 'F';
                x.vaddr = addr;
                x.vpn = vm_->vpnOf(addr);
                x.fault = true;
                x.frame = r.frame;
                x.paddr = r.frame * ps + (addr & (ps - 1));
                x.cycles = r.cycles;
                x.evictedPid = r.evictedPid;
                x.evictedVpn = r.evictedVpn;
                x.evictedDirty = r.evictedDirty;
                if (r.evictedPid >= 0)
                    event(EventKind::Eviction, "evicted page " + hex(r.evictedVpn * ps) + (vm_->pids().size() > 1 ? " of pid " + std::to_string(r.evictedPid) : "") +
                          " from frame " + std::to_string(r.frame) + (r.evictedDirty ? " (dirty: written back)" : " (clean)"), r.evictedVpn * ps);
                event(EventKind::PageFault, std::string(vmm::accessName(acc)) + " fault at " + hex(addr) + ": page " + hex(addr & ~(ps - 1)) +
                      " loaded into frame " + std::to_string(r.frame) + ", " + std::to_string(r.cycles) + " cycles", addr);
            }
            break;
        }
        case Trap::LoadMisaligned:
        case Trap::StoreMisaligned:
            kill(std::string(trapName(t)) + " (" + hex(s.ex.addr) + ")", -7, s.pc, true, s.ex.addr);
            break;
        case Trap::MisalignedFetch:
            kill(trapName(t), -7, s.pc);
            break;
        case Trap::Illegal: {
            char buf[48];
            std::snprintf(buf, sizeof buf, "illegal instruction 0x%08x", static_cast<unsigned>(s.in.raw));
            kill(buf, -4, s.pc);
            break;
        }
    }
}

// ---------------------------------------------------------------------------------------- single-cycle CPU
void Machine::stepSingleCycle() {
    if (uint32_t c = pendingInterrupt()) {
        last_.interrupt = true;
        enterTrap(pc_, c, 0);
        return;
    }
    Slot s = fetchSlot(pc_);
    last_.stage[static_cast<int>(Stage::IF)] = s;
    if (s.trap != Trap::None) { takeTrap(s, s.trap, 0); return; }
    s.a = x_[s.in.rs1];
    s.b = x_[s.in.rs2];
    s.ex = execute(s.in, s.pc, s.a, s.b);
    s.result = s.ex.value;
    Trap t = memoryAccess(s, s.b);
    uint32_t nextPc = s.ex.nextPc;
    if (t == Trap::None && kindOf(s.in.op) == Kind::System) t = systemOp(s, nextPc);
    if (t != Trap::None) { takeTrap(s, t, 0); return; }
    if (halted_) { finishHalt(s); return; }
    if (writesRd(s.in.op)) writeReg(s.in.rd, s.result);
    pc_ = nextPc;
    retire(s);
    last_.stage[static_cast<int>(Stage::WB)] = s;
    int next = preemptTarget();
    if (next >= 0) {
        saveContext(pc_);
        switchTo(next);
    }
}

// ---------------------------------------------------------------------------------------- pipelined CPU
void Machine::squashPipeline() {
    ifid_ = idex_ = exmem_ = memwb_ = Slot();
    fetchBlocked_ = false;
}

bool Machine::dependsOn(const Slot &c, const Slot &p) const {
    if (!p.valid || p.trap != Trap::None || !writesRd(p.in.op) || p.in.rd == 0) return false;
    if (!c.valid || c.trap != Trap::None) return false;
    return (readsRs1(c.in.op) && c.in.rs1 == p.in.rd) || (readsRs2(c.in.op) && c.in.rs2 == p.in.rd);
}

// One clock cycle. The next pipeline registers are computed from the current ones, oldest stage first:
// WB writes the register file before ID reads it (write in the first half of the cycle, read in the
// second), and forwarding takes values from the instructions one (EX/MEM) and two (MEM/WB) ahead.
void Machine::cyclePipelined() {
    const Slot wb = memwb_, mem = exmem_;
    Slot ex = idex_, id = ifid_;
    Slot nIfid, nIdex, nExmem, nMemwb;
    CycleInfo &ci = last_;
    ci.stage[static_cast<int>(Stage::WB)] = wb;
    ci.stage[static_cast<int>(Stage::ID)] = id;

    // ---- WB
    if (wb.valid) {
        if (writesRd(wb.in.op)) writeReg(wb.in.rd, wb.result);
        retire(wb);
        int next = preemptTarget();
        if (next >= 0) {
            // The next instruction in program order is the oldest one still in flight; everything older
            // has resolved, so it is on the correct path. Preempting at an exact retired-instruction count
            // keeps the schedule independent of pipeline timing.
            uint32_t resume = mem.valid ? mem.pc : ex.valid ? ex.pc : id.valid ? id.pc : pc_;
            squashPipeline();
            saveContext(resume);
            switchTo(next);
            return;
        }
    }

    // ---- MEM: traps are taken here, in program order
    if (mem.valid) {
        if (uint32_t c = pendingInterrupt()) {
            // Precise: the instruction in MEM has not done anything yet; it runs again after the handler.
            ci.stage[static_cast<int>(Stage::MEM)] = mem;
            ci.stage[static_cast<int>(Stage::EX)] = ex;
            ci.interrupt = true;
            squashPipeline();
            bp_.restore(mem);
            enterTrap(mem.pc, c, 0);
            return;
        }
        Slot m = mem;
        Trap t = m.trap;
        ci.memReadB = m.b;
        if (t == Trap::None) {
            uint32_t data = m.b;
            // MEM/WB -> MEM forwarding of store data (e.g. a store right after the load that produced it)
            if (cfg_.forwarding && kindOf(m.in.op) == Kind::Store && wb.valid && writesRd(wb.in.op) && wb.in.rd != 0 &&
                wb.in.rd == m.in.rs2) {
                data = wb.result;
                ci.forwards.push_back({Stage::MEM, m.in.rs2, Stage::WB, data});
                stats_.forwardMemWbMem++;
            }
            m.b = data;
            t = memoryAccess(m, data);
        }
        uint32_t next = 0;
        if (t == Trap::None && kindOf(m.in.op) == Kind::System) {
            t = systemOp(m, next);
            if (t == Trap::None) {
                // CSR instructions, mret and wfi change state that younger instructions may depend on (the
                // privilege level, interrupt enables, a CSR they read): squash them and fetch again.
                ci.stage[static_cast<int>(Stage::MEM)] = m;
                ci.stage[static_cast<int>(Stage::EX)] = ex;
                ci.serialized = true;
                stats_.serializeCycles += 3;
                squashPipeline();
                bp_.restore(m);
                memwb_ = m;
                pc_ = next;
                return;
            }
        }
        if (t == Trap::None && halted_) {
            ci.stage[static_cast<int>(Stage::MEM)] = m;
            ci.stage[static_cast<int>(Stage::EX)] = ex;
            squashPipeline();
            finishHalt(m);
            return;
        }
        ci.stage[static_cast<int>(Stage::MEM)] = m;
        if (t != Trap::None) {
            ci.stage[static_cast<int>(Stage::EX)] = ex;
            ci.trapTaken = true;
            squashPipeline();
            bp_.restore(m);   // undo what this instruction and the squashed younger ones did to the predictor
            takeTrap(m, t, 0);
            return;
        }
        nMemwb = m;
    }

    // ---- EX
    bool redirect = false;
    if (ex.valid) {
        ci.exReadA = ex.a;
        ci.exReadB = ex.b;
        if (ex.trap == Trap::None) {
            if (cfg_.forwarding) {
                auto forward = [&](uint8_t r, uint32_t &v) {
                    if (r == 0) return;
                    if (mem.valid && mem.trap == Trap::None && writesRd(mem.in.op) && mem.in.rd == r) {
                        if (kindOf(mem.in.op) != Kind::Load) {   // a load's value is not ready yet (only store data
                            v = mem.result;                       // can wait for it; see the MEM stage)
                            ci.forwards.push_back({Stage::EX, r, Stage::MEM, v});
                            stats_.forwardExMem++;
                        }
                        return;
                    }
                    if (wb.valid && writesRd(wb.in.op) && wb.in.rd == r) {
                        v = wb.result;
                        ci.forwards.push_back({Stage::EX, r, Stage::WB, v});
                        stats_.forwardMemWbEx++;
                    }
                };
                if (readsRs1(ex.in.op)) forward(ex.in.rs1, ex.a);
                if (readsRs2(ex.in.op)) forward(ex.in.rs2, ex.b);
            }
            ex.ex = execute(ex.in, ex.pc, ex.a, ex.b);
            ex.result = ex.ex.value;
            Kind k = kindOf(ex.in.op);
            if (ex.ex.nextPc != ex.predicted) ex.mispredicted = true;
            if (k == Kind::Branch || k == Kind::Jump) {
                if (bp_.kind() != PredictorKind::Static || bp_.rasEntries()) {
                    PredictorEvent &pe = ci.bp;
                    pe.valid = true;
                    pe.index = bp_.indexOf(ex.pc);
                    pe.pc = ex.pc;
                    pe.hit = ex.btbHit;
                    pe.taken = ex.ex.taken;
                    pe.mispredicted = ex.mispredicted;
                    pe.branch = k == Kind::Branch;
                    pe.fromRas = ex.fromRas;
                    pe.isReturn = BranchPredictor::isReturn(ex.in);
                    pe.gshare = bp_.kind() == PredictorKind::Gshare && pe.branch;
                    pe.pht = ex.pht;
                    pe.history = ex.history;
                    pe.counterBefore = bp_.counterFor(ex);
                }
                bp_.resolve(ex, ex.mispredicted);
                if (ci.bp.valid) ci.bp.counterAfter = bp_.counterFor(ex);
            }
            if (ex.mispredicted) {
                redirect = true;
                pc_ = ex.ex.nextPc;
                fetchBlocked_ = false;
            }
        }
        nExmem = ex;
    }
    ci.stage[static_cast<int>(Stage::EX)] = ex;

    if (redirect) {
        // IF/ID and the instruction being fetched are on the wrong path: squash them.
        ci.flushed = true;
    } else {
        // ---- ID: hazard detection and register read
        bool stall = false;
        if (id.valid) {
            if (cfg_.forwarding) {
                // Load-use: the value exists only after MEM. Store data alone can wait for it (MEM forwarding).
                if (kindOf(ex.in.op) == Kind::Load && dependsOn(id, ex)) {
                    bool storeDataOnly = kindOf(id.in.op) == Kind::Store && id.in.rs1 != ex.in.rd;
                    stall = !storeDataOnly;
                }
            } else {
                stall = dependsOn(id, ex) || dependsOn(id, mem);
            }
            if (stall) {
                stats_.dataHazards++;
                stats_.dataStallCycles++;
                if (cfg_.forwarding) stats_.loadUseStalls++;
                else stats_.rawStalls++;
                ci.stalled = true;
                nIfid = id;
            } else {
                if (id.trap == Trap::None) {
                    id.a = x_[id.in.rs1];
                    id.b = x_[id.in.rs2];
                }
                nIdex = id;
            }
        }
        ci.stage[static_cast<int>(Stage::ID)] = id;

        // ---- IF
        if (!stall && !fetchBlocked_) {
            Slot f = fetchSlot(pc_);
            ci.stage[static_cast<int>(Stage::IF)] = f;
            nIfid = f;
            pc_ = f.predicted;
            if (f.trap != Trap::None) fetchBlocked_ = true;   // nothing useful follows a trapping instruction
        }
    }

    memwb_ = nMemwb;
    exmem_ = nExmem;
    idex_ = nIdex;
    ifid_ = nIfid;
}

}  // namespace rv
