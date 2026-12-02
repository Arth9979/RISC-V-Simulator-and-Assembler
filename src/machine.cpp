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

}  // namespace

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
BranchPredictor::BranchPredictor(PredictorKind kind, unsigned entries)
    : kind_(kind), table_(entries ? entries : 1) {}

bool BranchPredictor::predictTaken(const Entry &e) const {
    return kind_ == PredictorKind::TwoBit ? e.counter >= 2 : e.counter != 0;
}

uint32_t BranchPredictor::predict(uint32_t pc) const {
    if (kind_ == PredictorKind::Static) return pc + 4;
    const Entry &e = table_[(pc >> 2) % table_.size()];
    return (e.valid && e.pc == pc && predictTaken(e)) ? e.target : pc + 4;
}

void BranchPredictor::update(uint32_t pc, bool taken, uint32_t target) {
    if (kind_ == PredictorKind::Static) return;
    Entry &e = table_[(pc >> 2) % table_.size()];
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
    if (taken) e.target = target;
}

bool BranchPredictor::holds(uint32_t pc) const {
    if (kind_ == PredictorKind::Static) return false;
    const Entry &e = table_[indexOf(pc)];
    return e.valid && e.pc == pc;
}

void BranchPredictor::reset() {
    for (Entry &e : table_) e = Entry();
}

// ---------------------------------------------------------------------------------------- setup
Machine::Machine(const MachineConfig &cfg) : cfg_(cfg), bp_(cfg.predictor, cfg.btbEntries) {}

Machine::~Machine() = default;

bool Machine::load(const std::vector<Program> &programs, std::string &err) {
    if (programs.empty()) { err = "no program to run"; return false; }
    programs_ = programs;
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
    status_ = Status::Running;
    loadContext(vm_->pids().front());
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
    if (cfg_.model == CpuModel::Pipelined) cyclePipelined();
    else stepSingleCycle();
    stats_.cycles += 1 + pendingStall_ + pendingCacheStall_;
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
    Event e;
    e.cycle = stats_.cycles;
    e.pid = pid_;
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
    else {
        s.predicted = bp_.predict(pc);
        s.btbHit = bp_.holds(pc);
    }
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
        f = probe(s.ex.addr, acc, true, s.pc);
        if (f != vmm::FAULT_NONE) { s.fault = f; return isLoad ? Trap::LoadFault : Trap::StoreFault; }
    }
    uint32_t cycles = vm_->commit(pid_, s.pc, vmm::ACC_FETCH);
    if (size) {
        cycles += vm_->commit(pid_, s.ex.addr, acc);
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
    vm_->process(pid_).stats.instructions++;
    slice_++;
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
    squashPipeline();
}

void Machine::switchTo(int next) {
    int prev = pid_;
    if (vm_->process(prev).state != vmm::PROC_TERMINATED) vm_->process(prev).state = vmm::PROC_READY;
    loadContext(next);
    bp_.reset();                      // the predictor is tagged by pc only, and every process starts at 0
    if (cfg_.virtualMemory) pendingStall_ += cfg_.vm.switchCycles;
    vm_->noteContextSwitch(prev, next);
    vm_->contextSwitchTlb();
    stats_.contextSwitches++;
    event(EventKind::ContextSwitch, "context switch from pid " + std::to_string(prev) + " to pid " + std::to_string(next));
}

static int nextReady(const vmm::VMM &vm, int cur) {
    std::vector<int> ids = vm.pids();
    auto alive = [&](int p) { return vm.process(p).state != vmm::PROC_TERMINATED; };
    for (int p : ids) if (p > cur && alive(p)) return p;
    for (int p : ids) if (p != cur && alive(p)) return p;
    return -1;
}

void Machine::afterExit() {
    int next = nextReady(*vm_, pid_);
    if (next < 0) status_ = Status::Finished;
    else switchTo(next);
}

bool Machine::preemptDue() const { return slice_ >= cfg_.vm.quantum && vm_->liveProcesses() > 1; }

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
    Slot s = fetchSlot(pc_);
    last_.stage[static_cast<int>(Stage::IF)] = s;
    if (s.trap != Trap::None) { takeTrap(s, s.trap, 0); return; }
    s.a = x_[s.in.rs1];
    s.b = x_[s.in.rs2];
    s.ex = execute(s.in, s.pc, s.a, s.b);
    s.result = s.ex.value;
    Trap t = memoryAccess(s, s.b);
    if (t != Trap::None) { takeTrap(s, t, 0); return; }
    if (writesRd(s.in.op)) writeReg(s.in.rd, s.result);
    pc_ = s.ex.nextPc;
    retire(s);
    last_.stage[static_cast<int>(Stage::WB)] = s;
    if (preemptDue()) {
        saveContext(pc_);
        int next = nextReady(*vm_, pid_);
        if (next >= 0) { switchTo(next); }
        else slice_ = 0;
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
        if (preemptDue()) {
            // The next instruction in program order is the oldest one still in flight; everything older
            // has resolved, so it is on the correct path. Preempting at an exact retired-instruction count
            // keeps the schedule independent of pipeline timing.
            uint32_t resume = mem.valid ? mem.pc : ex.valid ? ex.pc : id.valid ? id.pc : pc_;
            squashPipeline();
            saveContext(resume);
            int next = nextReady(*vm_, pid_);
            if (next >= 0) { switchTo(next); }
            else { slice_ = 0; pc_ = resume; }
            return;
        }
    }

    // ---- MEM: traps are taken here, in program order
    if (mem.valid) {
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
        ci.stage[static_cast<int>(Stage::MEM)] = m;
        if (t != Trap::None) {
            ci.stage[static_cast<int>(Stage::EX)] = ex;
            ci.trapTaken = true;
            squashPipeline();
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
                if (bp_.kind() != PredictorKind::Static) {
                    PredictorEvent &pe = ci.bp;
                    pe.valid = true;
                    pe.index = bp_.indexOf(ex.pc);
                    pe.pc = ex.pc;
                    pe.hit = ex.btbHit;
                    pe.taken = ex.ex.taken;
                    pe.mispredicted = ex.mispredicted;
                }
                bp_.update(ex.pc, ex.ex.taken, ex.ex.nextPc);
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
