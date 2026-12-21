#include "vmm.hpp"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <sstream>

namespace vmm {

const char *policyName(Policy p) {
    switch (p) {
        case POLICY_FIFO: return "FIFO";
        case POLICY_LRU: return "LRU";
        case POLICY_CLOCK: return "Clock";
        case POLICY_OPT: return "Optimal";
    }
    return "?";
}

bool parsePolicy(const std::string &s, Policy &out) {
    std::string t;
    for (size_t i = 0; i < s.size(); i++) t += (char)tolower((unsigned char)s[i]);
    if (t == "fifo") out = POLICY_FIFO;
    else if (t == "lru") out = POLICY_LRU;
    else if (t == "clock" || t == "second-chance" || t == "secondchance") out = POLICY_CLOCK;
    else if (t == "opt" || t == "optimal") out = POLICY_OPT;
    else return false;
    return true;
}

const char *tlbPolicyName(TlbPolicy p) { return p == TLB_FIFO ? "FIFO" : "LRU"; }

const char *faultName(Fault f) {
    switch (f) {
        case FAULT_NONE: return "none";
        case FAULT_NONRESIDENT: return "non-resident page";
        case FAULT_INVALID: return "invalid address";
        case FAULT_PROTECTION: return "protection violation";
    }
    return "?";
}

const char *accessName(Access a) {
    switch (a) {
        case ACC_READ: return "load";
        case ACC_WRITE: return "store";
        case ACC_FETCH: return "fetch";
    }
    return "?";
}

std::string Config::validate() const {
    if (pageSize < 16 || pageSize > 65536 || (pageSize & (pageSize - 1)))
        return "page size must be a power of two between 16 and 65536";
    if (numFrames < 1 || numFrames > (1u << 20)) return "frame count must be between 1 and 1048576";
    if ((uint64_t)numFrames * pageSize > (256ull << 20)) return "physical memory is limited to 256 MB";
    if (tlbEntries > 4096) return "TLB size is limited to 4096 entries";
    if (quantum < 1) return "quantum must be at least 1";
    if (stackBytes < pageSize) return "stack must hold at least one page";
    return "";
}

VMM::VMM(const Config &cfg)
    : cfg_(cfg), nextPid_(1), seq_(0), useClock_(0), commitCount_(0), clockHand_(0), now_(0),
      recording_(false), haveFuture_(false), traceOut_(nullptr) {
    pageShift_ = 0;
    while ((1u << pageShift_) < cfg_.pageSize) pageShift_++;
    pageMask_ = cfg_.pageSize - 1;
    phys_.assign((size_t)cfg_.numFrames * cfg_.pageSize, 0);
    frames_.assign(cfg_.numFrames, Frame());
    for (uint32_t i = 0; i < cfg_.numFrames; i++) freeFrames_.push_back(i);
    tlb_.assign(cfg_.tlbEntries, TlbEntry());
    tlbSeq_ = 0;
}

void VMM::log(const std::string &s) {
    std::ostringstream line;
    line << "[t=" << now_ << "] " << s;
    if (cfg_.trace) events_.push_back(line.str());
    if (traceOut_) *traceOut_ << line.str() << "\n";
}

// ------------------------------------------------------------------------------------ timeline
// Records (one per line, first field the kind, second the time):
//   A t pid vpn R|W|F H|M|N frame count   page accesses (read/write/fetch; TLB hit/miss/none), run-length coded
//   L t pid vpn frame R|W|F victimPid victimVpn victimDirty(0/1) cycles zeroFilled(0/1)   page loaded after a fault
//   R t pid vpn frame                     frame released (process exit, sbrk shrink)
//   S t from to                           context switch
//   T t slot pid vpn frame                TLB entry filled        I t slot   TLB entry invalidated
//   X t pid text                          process terminated      B t pid delta oldBreak newBreak   sbrk
//   E t pid R|W|F vaddr kind              fatal fault
static const size_t TIMELINE_LIMIT = 400000;

void VMM::tlEmit(const std::string &line) {
    if (!cfg_.trace) return;
    tlFlush();
    if (timeline_.size() >= TIMELINE_LIMIT) { tlTruncated_ = true; return; }
    timeline_.push_back(line);
}

void VMM::tlFlush() {
    if (!pend_.on) return;
    pend_.on = false;
    if (timeline_.size() >= TIMELINE_LIMIT) { tlTruncated_ = true; return; }
    std::ostringstream s;
    s << "A " << pend_.t << " " << pend_.pid << " " << pend_.vpn << " " << pend_.type << " " << pend_.tlb << " "
      << pend_.frame << " " << pend_.count;
    timeline_.push_back(s.str());
}

void VMM::tlAccess(int pid, uint32_t vpn, char type, char tlb, uint32_t frame) {
    if (!cfg_.trace) return;
    if (pend_.on && pend_.pid == pid && pend_.vpn == vpn && pend_.type == type && pend_.tlb == tlb && pend_.frame == frame) {
        pend_.count++;
        return;
    }
    tlFlush();
    pend_.on = true; pend_.pid = pid; pend_.vpn = vpn; pend_.type = type; pend_.tlb = tlb; pend_.frame = frame;
    pend_.t = now_; pend_.count = 1;
}

void VMM::noteContextSwitch(int from, int to) {
    stats_.contextSwitches++;
    std::ostringstream s;
    s << "S " << now_ << " " << from << " " << to;
    tlEmit(s.str());
}

void VMM::dumpTimeline(std::ostream &os) {
    tlFlush();
    os << "# config pageSize=" << cfg_.pageSize << " frames=" << cfg_.numFrames << " tlb=" << cfg_.tlbEntries
       << " policy=" << (int)cfg_.policy << "\n";
    os << "# truncated " << (tlTruncated_ ? 1 : 0) << "\n";
    for (size_t i = 0; i < timeline_.size(); i++) os << timeline_[i] << "\n";
}

PTE *VMM::pte(int pid, uint32_t vpn) {
    std::map<int, Process>::iterator p = procs_.find(pid);
    if (p == procs_.end()) return nullptr;
    std::map<uint32_t, PTE>::iterator e = p->second.pt.find(vpn);
    return e == p->second.pt.end() ? nullptr : &e->second;
}

uint32_t VMM::physical(int pid, uint32_t vaddr) const {
    const PTE *e = pte(pid, vaddr >> pageShift_);
    return e && e->present ? e->frame * cfg_.pageSize + (vaddr & pageMask_) : 0xFFFFFFFFu;
}

const PTE *VMM::pte(int pid, uint32_t vpn) const {
    std::map<int, Process>::const_iterator p = procs_.find(pid);
    if (p == procs_.end()) return nullptr;
    std::map<uint32_t, PTE>::const_iterator e = p->second.pt.find(vpn);
    return e == p->second.pt.end() ? nullptr : &e->second;
}

// ------------------------------------------------------------------------------------ processes
int VMM::createProcess(const std::string &name) {
    Process p;
    p.pid = nextPid_++;
    p.name = name;
    p.state = PROC_READY;
    p.regs[2] = INITIAL_SP;
    p.pc = CODE_BASE;
    procs_[p.pid] = p;
    return p.pid;
}

bool VMM::addRegion(int pid, const std::string &name, uint32_t start, uint32_t size, bool r, bool w, bool x) {
    if (!hasProcess(pid) || (start & pageMask_)) return false;
    uint64_t npages = ((uint64_t)size + cfg_.pageSize - 1) / cfg_.pageSize;
    uint64_t end = (uint64_t)start + npages * cfg_.pageSize;
    if (end > 0x100000000ull) return false;
    Process &p = procs_[pid];
    uint32_t first = start >> pageShift_;
    for (uint64_t i = 0; i < npages; i++)
        if (p.pt.count(first + (uint32_t)i)) return false;       // overlaps an existing region
    for (uint64_t i = 0; i < npages; i++) {
        PTE e;
        e.valid = true;
        e.read = r; e.write = w; e.exec = x;
        p.pt[first + (uint32_t)i] = e;
    }
    Region reg;
    reg.name = name;
    reg.start = start;
    reg.end = (uint32_t)(end & 0xFFFFFFFFull);
    if (end == 0x100000000ull) reg.end = 0xFFFFFFFFu;
    reg.read = r; reg.write = w; reg.exec = x;
    p.regions.push_back(reg);
    return true;
}

void VMM::loadImage(int pid, uint32_t vaddr, const std::vector<uint8_t> &bytes) {
    for (size_t i = 0; i < bytes.size(); i++) {
        uint32_t a = vaddr + (uint32_t)i;
        uint32_t vpn = a >> pageShift_;
        if (!pte(pid, vpn)) continue;                            // outside every region: ignored
        std::vector<uint8_t> &page = backing_[std::make_pair(pid, vpn)];
        if (page.empty()) page.assign(cfg_.pageSize, 0);
        page[a & pageMask_] = bytes[i];
    }
}

bool VMM::setupStandardLayout(int pid, const std::vector<uint8_t> &code, const std::vector<uint8_t> &data) {
    if (!hasProcess(pid)) return false;
    Process &p = procs_[pid];
    if (!code.empty()) {
        if (!addRegion(pid, "code", CODE_BASE, (uint32_t)code.size(), true, false, true)) return false;
        loadImage(pid, CODE_BASE, code);
    }
    if (!data.empty()) {
        if (!addRegion(pid, "data", DATA_BASE, (uint32_t)data.size(), true, true, false)) return false;
        loadImage(pid, DATA_BASE, data);
    }
    uint32_t dataPages = (uint32_t)((data.size() + cfg_.pageSize - 1) / cfg_.pageSize);
    p.heapStart = DATA_BASE + dataPages * cfg_.pageSize;
    p.heapBreak = p.heapStart;
    Region heap;
    heap.name = "heap";
    heap.start = heap.end = p.heapStart;
    heap.read = heap.write = true;
    p.regions.push_back(heap);
    uint32_t stackSize = ((cfg_.stackBytes + cfg_.pageSize - 1) / cfg_.pageSize) * cfg_.pageSize;
    if (!addRegion(pid, "stack", STACK_END - stackSize, stackSize, true, true, false)) return false;
    p.regs[2] = INITIAL_SP;
    p.pc = CODE_BASE;
    return true;
}

void VMM::freeFramesOf(int pid) {
    for (uint32_t f = 0; f < frames_.size(); f++) {
        if (frames_[f].allocated && frames_[f].pid == pid) {
            if (cfg_.trace) { std::ostringstream s; s << "R " << now_ << " " << pid << " " << frames_[f].vpn << " " << f; tlEmit(s.str()); }
            frames_[f].allocated = false;
            freeFrames_.push_back(f);
        }
    }
}

void VMM::terminate(int pid, const std::string &reason, int exitCode) {
    if (!hasProcess(pid)) return;
    Process &p = procs_[pid];
    if (p.state == PROC_TERMINATED) return;
    p.finalPages.clear();
    for (std::map<uint32_t, PTE>::const_iterator it = p.pt.begin(); it != p.pt.end(); ++it) {   // keep the memory image
        std::vector<uint8_t> page(cfg_.pageSize, 0);
        uint32_t base = it->first << pageShift_;
        for (uint32_t i = 0; i < cfg_.pageSize; i++) page[i] = debugByte(pid, base + i);
        p.finalPages[it->first] = page;
    }
    p.finalPt = p.pt;
    freeFramesOf(pid);
    tlbInvalidatePid(pid);
    for (std::map<std::pair<int, uint32_t>, std::vector<uint8_t>>::iterator it = backing_.begin(); it != backing_.end();) {
        if (it->first.first == pid) backing_.erase(it++); else ++it;
    }
    p.pt.clear();
    p.state = PROC_TERMINATED;
    p.termReason = reason;
    p.exitCode = exitCode;
    std::ostringstream s;
    s << "pid " << pid << " (" << p.name << ") terminated: " << reason << " (exit code " << exitCode << ")";
    log(s.str());
    { std::ostringstream t; t << "X " << now_ << " " << pid << " " << reason << " (exit code " << exitCode << ")"; tlEmit(t.str()); }
}

std::vector<int> VMM::pids() const {
    std::vector<int> v;
    for (std::map<int, Process>::const_iterator it = procs_.begin(); it != procs_.end(); ++it) v.push_back(it->first);
    return v;
}

int VMM::liveProcesses() const {
    int n = 0;
    for (std::map<int, Process>::const_iterator it = procs_.begin(); it != procs_.end(); ++it)
        if (it->second.state != PROC_TERMINATED) n++;
    return n;
}

// ------------------------------------------------------------------------------------ TLB
void VMM::tlbInvalidate(int pid, uint32_t vpn) {
    for (size_t i = 0; i < tlb_.size(); i++)
        if (tlb_[i].valid && tlb_[i].pid == pid && tlb_[i].vpn == vpn) {
            tlb_[i].valid = false;
            if (cfg_.trace) { std::ostringstream s; s << "I " << now_ << " " << i; tlEmit(s.str()); }
        }
}

void VMM::tlbInvalidatePid(int pid) {
    for (size_t i = 0; i < tlb_.size(); i++)
        if (tlb_[i].valid && tlb_[i].pid == pid) {
            tlb_[i].valid = false;
            if (cfg_.trace) { std::ostringstream s; s << "I " << now_ << " " << i; tlEmit(s.str()); }
        }
}

void VMM::contextSwitchTlb() {
    if (!cfg_.tlbFlushOnSwitch) return;
    for (size_t i = 0; i < tlb_.size(); i++) {
        if (tlb_[i].valid && cfg_.trace) { std::ostringstream s; s << "I " << now_ << " " << i; tlEmit(s.str()); }
        tlb_[i].valid = false;
    }
}

int VMM::tlbLookup(int pid, uint32_t vpn) {
    for (size_t i = 0; i < tlb_.size(); i++) {
        if (tlb_[i].valid && tlb_[i].pid == pid && tlb_[i].vpn == vpn) {
            tlb_[i].stamp = useClock_;
            return static_cast<int>(i);
        }
    }
    return -1;
}

int VMM::tlbInsert(int pid, uint32_t vpn, uint32_t frame) {
    size_t slot = tlb_.size();
    for (size_t i = 0; i < tlb_.size(); i++)
        if (!tlb_[i].valid) { slot = i; break; }
    if (slot == tlb_.size()) {
        slot = 0;
        for (size_t i = 1; i < tlb_.size(); i++) {
            if (cfg_.tlbPolicy == TLB_LRU ? tlb_[i].stamp < tlb_[slot].stamp : tlb_[i].loadSeq < tlb_[slot].loadSeq)
                slot = i;
        }
    }
    TlbEntry &e = tlb_[slot];
    e.valid = true; e.pid = pid; e.vpn = vpn; e.frame = frame;
    e.stamp = useClock_;
    e.loadSeq = ++tlbSeq_;
    if (cfg_.trace) { std::ostringstream s; s << "T " << now_ << " " << slot << " " << pid << " " << vpn << " " << frame; tlEmit(s.str()); }
    return static_cast<int>(slot);
}

// ------------------------------------------------------------------------------------ translation
Fault VMM::check(int pid, uint32_t vaddr, Access type) const {
    const PTE *e = pte(pid, vaddr >> pageShift_);
    if (!e || !e->valid) return FAULT_INVALID;
    bool ok = (type == ACC_READ) ? e->read : (type == ACC_WRITE) ? e->write : e->exec;
    if (!ok) return FAULT_PROTECTION;
    return e->present ? FAULT_NONE : FAULT_NONRESIDENT;
}

uint32_t VMM::commit(int pid, uint32_t vaddr, Access type, Translation *out) {
    uint32_t vpn = vaddr >> pageShift_;
    PTE *e = pte(pid, vpn);
    if (!e || !e->present) return 0;                       // caller broke the check()-first contract
    Process &p = procs_[pid];
    if (type == ACC_READ) { stats_.reads++; p.stats.reads++; }
    else if (type == ACC_WRITE) { stats_.writes++; p.stats.writes++; }
    else { stats_.fetches++; p.stats.fetches++; }
    useClock_++;
    frames_[e->frame].lastUse = useClock_;
    e->referenced = true;
    if (type == ACC_WRITE) e->dirty = true;
    if (recording_) {
        RefEntry r;
        r.pid = pid; r.vpn = vpn; r.type = (int)type;
        recorded_.push_back(r);
    }
    uint32_t cycles = 0;
    char tlbState = 'N';
    int slot = -1;
    if (cfg_.tlbEntries > 0) {
        slot = tlbLookup(pid, vpn);
        if (slot >= 0) {
            stats_.tlbHits++; p.stats.tlbHits++;
            tlbState = 'H';
        } else {
            stats_.tlbMisses++; p.stats.tlbMisses++;
            cycles = cfg_.tlbMissCycles;
            tlbState = 'M';
            slot = tlbInsert(pid, vpn, e->frame);
        }
    }
    const char typeChar = type == ACC_READ ? 'R' : type == ACC_WRITE ? 'W' : 'F';
    if (out) {
        *out = Translation();
        out->valid = true;
        out->type = typeChar;
        out->vaddr = vaddr;
        out->vpn = vpn;
        out->tlb = tlbState;
        out->tlbSlot = slot;
        out->frame = e->frame;
        out->paddr = e->frame * cfg_.pageSize + (vaddr & pageMask_);
        out->cycles = cycles;
    }
    tlAccess(pid, vpn, typeChar, tlbState, e->frame);
    stats_.extraCycles += cycles;
    commitCount_++;
    return cycles;
}

bool VMM::peekWord(int pid, uint32_t vaddr, uint32_t &word) const {
    if (check(pid, vaddr, ACC_FETCH) != FAULT_NONE) return false;
    const PTE *e = pte(pid, vaddr >> pageShift_);
    const uint8_t *b = frameBytes(e->frame) + (vaddr & pageMask_);
    if ((vaddr & pageMask_) + 4 > cfg_.pageSize) return false;      // would cross the page (misaligned pc)
    word = (uint32_t)b[0] | ((uint32_t)b[1] << 8) | ((uint32_t)b[2] << 16) | ((uint32_t)b[3] << 24);
    return true;
}

uint8_t VMM::debugByte(int pid, uint32_t a) const {
    uint32_t vpn = a >> pageShift_;
    std::map<int, Process>::const_iterator pr = procs_.find(pid);
    if (pr == procs_.end()) return 0;
    if (pr->second.state == PROC_TERMINATED) {
        std::map<uint32_t, std::vector<uint8_t>>::const_iterator f = pr->second.finalPages.find(vpn);
        return f == pr->second.finalPages.end() ? 0 : f->second[a & pageMask_];
    }
    const PTE *e = pte(pid, vpn);
    if (e && e->present) return frameBytes(e->frame)[a & pageMask_];
    if (e) {
        std::map<std::pair<int, uint32_t>, std::vector<uint8_t>>::const_iterator b = backing_.find(std::make_pair(pid, vpn));
        if (b != backing_.end() && b->second.size() == cfg_.pageSize) return b->second[a & pageMask_];
    }
    return 0;
}

uint32_t VMM::debugLoad32(int pid, uint32_t vaddr) const {
    uint32_t v = 0;
    for (uint32_t i = 0; i < 4; i++) v |= (uint32_t)debugByte(pid, vaddr + i) << (8 * i);
    return v;
}

uint32_t VMM::load(int pid, uint32_t vaddr, uint32_t size) const {
    uint32_t v = 0;
    for (uint32_t i = 0; i < size; i++) {
        uint32_t a = vaddr + i;
        const PTE *e = pte(pid, a >> pageShift_);
        uint8_t byte = (e && e->present) ? frameBytes(e->frame)[a & pageMask_] : 0;
        v |= (uint32_t)byte << (8 * i);
    }
    return v;
}

void VMM::store(int pid, uint32_t vaddr, uint32_t size, uint32_t value) {
    for (uint32_t i = 0; i < size; i++) {
        uint32_t a = vaddr + i;
        PTE *e = pte(pid, a >> pageShift_);
        if (!e || !e->present) continue;
        frameBytes(e->frame)[a & pageMask_] = (uint8_t)(value >> (8 * i));
        e->dirty = true;
    }
}

// ------------------------------------------------------------------------------------ replacement
void VMM::setReferenceString(const std::vector<RefEntry> &refs) {
    future_.clear();
    for (size_t i = 0; i < refs.size(); i++) future_[std::make_pair(refs[i].pid, refs[i].vpn)].push_back(i);
    haveFuture_ = true;
}

bool VMM::saveReferenceString(const std::string &path) const {
    std::ofstream f(path.c_str());
    if (!f) return false;
    for (size_t i = 0; i < recorded_.size(); i++)
        f << recorded_[i].pid << " " << recorded_[i].vpn << " " << recorded_[i].type << "\n";
    return true;
}

bool VMM::loadReferenceString(const std::string &path, std::vector<RefEntry> &out) {
    std::ifstream f(path.c_str());
    if (!f) return false;
    out.clear();
    RefEntry r;
    while (f >> r.pid >> r.vpn >> r.type) out.push_back(r);
    return true;
}

uint32_t VMM::pickVictim(int pinPid, uint32_t pinVpn) {
    std::vector<uint32_t> cand;
    uint32_t pinned = (uint32_t)frames_.size();
    for (uint32_t f = 0; f < frames_.size(); f++) {
        if (!frames_[f].allocated) continue;
        if (frames_[f].pid == pinPid && frames_[f].vpn == pinVpn) { pinned = f; continue; }
        cand.push_back(f);
    }
    if (cand.empty()) return pinned < frames_.size() ? pinned : 0;     // only one frame: nothing else to evict

    uint32_t best = cand[0];
    switch (cfg_.policy) {
        case POLICY_FIFO:
            for (size_t i = 1; i < cand.size(); i++)
                if (frames_[cand[i]].loadSeq < frames_[best].loadSeq) best = cand[i];
            break;
        case POLICY_LRU:
            for (size_t i = 1; i < cand.size(); i++) {
                const Frame &a = frames_[cand[i]], &b = frames_[best];
                if (a.lastUse < b.lastUse || (a.lastUse == b.lastUse && a.loadSeq < b.loadSeq)) best = cand[i];
            }
            break;
        case POLICY_CLOCK: {
            uint32_t n = (uint32_t)frames_.size();
            for (uint32_t step = 0; step < 2 * n + 2; step++) {
                uint32_t f = clockHand_ % n;
                clockHand_ = (clockHand_ + 1) % n;
                if (!frames_[f].allocated || f == pinned) continue;
                PTE *e = pte(frames_[f].pid, frames_[f].vpn);
                if (e && e->referenced) { e->referenced = false; continue; }    // second chance
                return f;
            }
            break;                                                              // unreachable in practice
        }
        case POLICY_OPT: {
            if (!haveFuture_) {                                                 // no oracle: behave like FIFO
                for (size_t i = 1; i < cand.size(); i++)
                    if (frames_[cand[i]].loadSeq < frames_[best].loadSeq) best = cand[i];
                break;
            }
            const uint64_t NEVER = ~0ull;
            uint64_t bestNext = 0;
            bool first = true;
            for (size_t i = 0; i < cand.size(); i++) {
                const Frame &fr = frames_[cand[i]];
                uint64_t next = NEVER;
                std::map<std::pair<int, uint32_t>, std::vector<uint64_t>>::const_iterator it =
                    future_.find(std::make_pair(fr.pid, fr.vpn));
                if (it != future_.end()) {
                    std::vector<uint64_t>::const_iterator pos =
                        std::lower_bound(it->second.begin(), it->second.end(), commitCount_);
                    if (pos != it->second.end()) next = *pos;
                }
                if (first || next > bestNext || (next == bestNext && fr.loadSeq < frames_[best].loadSeq)) {
                    best = cand[i]; bestNext = next; first = false;
                }
            }
            break;
        }
    }
    return best;
}

void VMM::evictFrame(uint32_t frame, FaultResult &res) {
    Frame &f = frames_[frame];
    PTE *e = pte(f.pid, f.vpn);
    res.evictedPid = f.pid;
    res.evictedVpn = f.vpn;
    res.evictedDirty = e && e->dirty;
    Process &owner = procs_[f.pid];
    if (e) {
        if (e->dirty) {
            backing_[std::make_pair(f.pid, f.vpn)].assign(frameBytes(frame), frameBytes(frame) + cfg_.pageSize);
            stats_.writebacks++;
            owner.stats.writebacks++;
        }
        e->present = false;
        e->dirty = false;
        e->referenced = false;
    }
    tlbInvalidate(f.pid, f.vpn);
    stats_.evictions++;
    owner.stats.evictions++;
    f.allocated = false;
}

FaultResult VMM::handleFault(int pid, uint32_t vaddr, Access type, int pinPid, uint32_t pinVpn) {
    FaultResult r;
    r.kind = check(pid, vaddr, type);
    if (r.kind == FAULT_NONE) return r;
    uint32_t vpn = vaddr >> pageShift_;
    bool known = hasProcess(pid);
    stats_.faults++;
    if (known) procs_[pid].stats.faults++;
    std::ostringstream msg;
    msg << "pid " << pid << " " << accessName(type) << " fault at 0x" << std::hex << vaddr << " (vpn 0x" << vpn << std::dec
        << "): " << faultName(r.kind);
    if (r.kind == FAULT_INVALID) {
        stats_.faultsInvalid++; if (known) procs_[pid].stats.faultsInvalid++;
        r.fatal = true;
        log(msg.str() + " -> fatal");
        { std::ostringstream t; t << "E " << now_ << " " << pid << " " << (type == ACC_READ ? 'R' : type == ACC_WRITE ? 'W' : 'F') << " 0x" << std::hex << vaddr << std::dec << " " << faultName(r.kind); tlEmit(t.str()); }
        return r;
    }
    if (r.kind == FAULT_PROTECTION) {
        stats_.faultsProtection++; if (known) procs_[pid].stats.faultsProtection++;
        r.fatal = true;
        log(msg.str() + " -> fatal");
        { std::ostringstream t; t << "E " << now_ << " " << pid << " " << (type == ACC_READ ? 'R' : type == ACC_WRITE ? 'W' : 'F') << " 0x" << std::hex << vaddr << std::dec << " " << faultName(r.kind); tlEmit(t.str()); }
        return r;
    }
    stats_.faultsNonresident++;
    procs_[pid].stats.faultsNonresident++;

    uint32_t frame;
    if (!freeFrames_.empty()) {
        frame = freeFrames_.front();
        freeFrames_.pop_front();
    } else {
        frame = pickVictim(pinPid, pinVpn);
        evictFrame(frame, r);
        r.cycles += r.evictedDirty ? cfg_.writebackCycles : 0;
    }
    // bring the page in: from the backing store if it has ever been stored/initialised, else zero-filled
    std::map<std::pair<int, uint32_t>, std::vector<uint8_t>>::iterator b = backing_.find(std::make_pair(pid, vpn));
    if (b != backing_.end() && b->second.size() == cfg_.pageSize) {
        std::memcpy(frameBytes(frame), &b->second[0], cfg_.pageSize);
    } else {
        std::memset(frameBytes(frame), 0, cfg_.pageSize);
        stats_.zeroFills++;
    }
    stats_.pageLoads++;
    Frame &f = frames_[frame];
    f.allocated = true; f.pid = pid; f.vpn = vpn;
    f.loadSeq = ++seq_;
    f.lastUse = useClock_;
    PTE *e = pte(pid, vpn);
    e->present = true; e->frame = frame; e->dirty = false; e->referenced = false;
    r.frame = frame;
    r.cycles += cfg_.faultCycles;
    stats_.extraCycles += r.cycles;

    msg << " -> frame " << frame;
    if (r.evictedPid >= 0)
        msg << ", evicted pid " << r.evictedPid << " vpn 0x" << std::hex << r.evictedVpn << std::dec
            << (r.evictedDirty ? " (dirty, written back)" : " (clean)");
    msg << ", " << r.cycles << " cycles";
    log(msg.str());
    if (cfg_.trace) {
        std::ostringstream s;
        s << "L " << now_ << " " << pid << " " << vpn << " " << frame << " " << (type == ACC_READ ? 'R' : type == ACC_WRITE ? 'W' : 'F')
          << " " << r.evictedPid << " " << r.evictedVpn << " " << (r.evictedDirty ? 1 : 0) << " " << r.cycles << " "
          << (b != backing_.end() && b->second.size() == cfg_.pageSize ? 0 : 1);
        tlEmit(s.str());
    }
    return r;
}

bool VMM::access(int pid, uint32_t vaddr, Access type, uint32_t *cycles, Fault *fatal) {
    uint32_t total = 0;
    for (int attempt = 0; attempt < 4; attempt++) {
        Fault f = check(pid, vaddr, type);
        if (f == FAULT_NONE) {
            total += commit(pid, vaddr, type);
            if (cycles) *cycles = total;
            return true;
        }
        FaultResult r = handleFault(pid, vaddr, type);
        total += r.cycles;
        if (r.fatal) {
            if (fatal) *fatal = r.kind;
            if (cycles) *cycles = total;
            return false;
        }
    }
    if (cycles) *cycles = total;
    return false;
}

bool VMM::readBytes(int pid, uint32_t vaddr, uint32_t len, std::vector<uint8_t> &out, uint32_t *cycles) {
    out.clear();
    uint32_t total = 0;
    while (len > 0) {
        uint32_t off = vaddr & pageMask_;
        uint32_t n = std::min(len, cfg_.pageSize - off);
        uint32_t c = 0;
        if (!access(pid, vaddr, ACC_READ, &c)) { if (cycles) *cycles = total + c; return false; }
        total += c;
        const PTE *e = pte(pid, vaddr >> pageShift_);
        const uint8_t *src = frameBytes(e->frame) + off;
        out.insert(out.end(), src, src + n);
        vaddr += n;
        len -= n;
    }
    if (cycles) *cycles = total;
    return true;
}

bool VMM::writeBytes(int pid, uint32_t vaddr, const std::vector<uint8_t> &data, uint32_t *cycles) {
    uint32_t total = 0;
    size_t pos = 0;
    while (pos < data.size()) {
        uint32_t off = vaddr & pageMask_;
        uint32_t n = (uint32_t)std::min<size_t>(data.size() - pos, cfg_.pageSize - off);
        uint32_t c = 0;
        if (!access(pid, vaddr, ACC_WRITE, &c)) { if (cycles) *cycles = total + c; return false; }
        total += c;
        PTE *e = pte(pid, vaddr >> pageShift_);
        std::memcpy(frameBytes(e->frame) + off, &data[pos], n);
        vaddr += n;
        pos += n;
    }
    if (cycles) *cycles = total;
    return true;
}

// ------------------------------------------------------------------------------------ kernel services
uint32_t VMM::sbrk(int pid, int32_t delta) {
    if (!hasProcess(pid)) return 0xFFFFFFFFu;
    Process &p = procs_[pid];
    uint32_t old = p.heapBreak;
    int64_t nb = (int64_t)p.heapBreak + delta;
    if (nb < (int64_t)p.heapStart || nb - (int64_t)p.heapStart > (int64_t)cfg_.heapMaxBytes) return 0xFFFFFFFFu;
    uint32_t ps = cfg_.pageSize;
    uint32_t oldPages = (p.heapBreak - p.heapStart + ps - 1) / ps;
    uint32_t newPages = (uint32_t)((nb - p.heapStart + ps - 1) / ps);
    uint32_t firstVpn = p.heapStart >> pageShift_;
    for (uint32_t i = oldPages; i < newPages; i++) {                    // grow: new legal, non-resident pages
        PTE e;
        e.valid = true; e.read = true; e.write = true;
        p.pt[firstVpn + i] = e;
    }
    for (uint32_t i = newPages; i < oldPages; i++) {                    // shrink: unmap and release
        std::map<uint32_t, PTE>::iterator it = p.pt.find(firstVpn + i);
        if (it == p.pt.end()) continue;
        if (it->second.present) {
            if (cfg_.trace) { std::ostringstream t; t << "R " << now_ << " " << pid << " " << (firstVpn + i) << " " << it->second.frame; tlEmit(t.str()); }
            frames_[it->second.frame].allocated = false;
            freeFrames_.push_back(it->second.frame);
        }
        tlbInvalidate(pid, firstVpn + i);
        backing_.erase(std::make_pair(pid, firstVpn + i));
        p.pt.erase(it);
    }
    p.heapBreak = (uint32_t)nb;
    for (size_t i = 0; i < p.regions.size(); i++)
        if (p.regions[i].name == "heap") p.regions[i].end = p.heapStart + newPages * ps;
    std::ostringstream s;
    s << "pid " << pid << " sbrk(" << delta << "): break 0x" << std::hex << old << " -> 0x" << p.heapBreak;
    log(s.str());
    { std::ostringstream t; t << "B " << now_ << " " << pid << " " << delta << " " << old << " " << p.heapBreak; tlEmit(t.str()); }
    return old;
}

SysAction VMM::syscall(int pid, uint32_t a7, uint32_t a0, uint32_t &ret, uint32_t &cycles) {
    Process &p = procs_[pid];
    cycles = 0;
    switch (a7) {
        case 1: {                                   // print_int
            std::ostringstream s;
            s << (int32_t)a0;
            p.console += s.str();
            return SYS_CONTINUE;
        }
        case 4: {                                   // print_string (NUL terminated)
            uint32_t addr = a0;
            for (int guard = 0; guard < 4096; guard++) {
                uint32_t off = addr & pageMask_;
                uint32_t n = cfg_.pageSize - off;
                std::vector<uint8_t> chunk;
                uint32_t c = 0;
                if (!readBytes(pid, addr, n, chunk, &c)) {
                    cycles += c;
                    terminate(pid, "bad pointer passed to print_string", -1);
                    return SYS_EXIT;
                }
                cycles += c;
                for (size_t i = 0; i < chunk.size(); i++) {
                    if (chunk[i] == 0) return SYS_CONTINUE;
                    p.console += (char)chunk[i];
                }
                addr += n;
            }
            return SYS_CONTINUE;
        }
        case 9:                                     // sbrk
            ret = sbrk(pid, (int32_t)a0);
            return SYS_CONTINUE;
        case 11:                                    // print_char
            p.console += (char)(a0 & 0xFF);
            return SYS_CONTINUE;
        case 10:                                    // exit
            terminate(pid, "exit", 0);
            return SYS_EXIT;
        case 17:                                    // exit2(code)
        case 93:                                    // Linux exit(code)
            terminate(pid, "exit", (int)(int32_t)a0);
            return SYS_EXIT;
        default: {
            std::ostringstream s;
            s << "unknown ecall " << a7;
            terminate(pid, s.str(), -1);
            return SYS_EXIT;
        }
    }
}

// ------------------------------------------------------------------------------------ reports
static std::string pct(uint64_t num, uint64_t den) {
    std::ostringstream s;
    s << std::fixed << std::setprecision(2) << (den ? 100.0 * (double)num / (double)den : 0.0) << "%";
    return s.str();
}

void VMM::dumpStats(std::ostream &os) const {
    uint64_t refs = stats_.accesses();
    uint32_t used = cfg_.numFrames - (uint32_t)freeFrames_.size();
    os << "Replacement Policy: " << policyName(cfg_.policy) << "\n";
    os << "Page Size: " << cfg_.pageSize << " bytes\n";
    os << "Physical Frames: " << cfg_.numFrames << "\n";
    os << "TLB Entries: " << cfg_.tlbEntries << " (" << tlbPolicyName(cfg_.tlbPolicy) << ")\n";
    os << "Total Memory Accesses: " << refs << "\n";
    os << "Data Reads: " << stats_.reads << "\n";
    os << "Data Writes: " << stats_.writes << "\n";
    os << "Instruction Fetches: " << stats_.fetches << "\n";
    os << "Page Faults: " << stats_.faults << "\n";
    os << "Page Fault Rate: " << pct(stats_.faults, refs) << "\n";
    os << "Faults (non-resident): " << stats_.faultsNonresident << "\n";
    os << "Faults (invalid address): " << stats_.faultsInvalid << "\n";
    os << "Faults (protection): " << stats_.faultsProtection << "\n";
    os << "TLB Hits: " << stats_.tlbHits << "\n";
    os << "TLB Misses: " << stats_.tlbMisses << "\n";
    os << "TLB Hit Rate: " << pct(stats_.tlbHits, stats_.tlbHits + stats_.tlbMisses) << "\n";
    os << "Page Evictions: " << stats_.evictions << "\n";
    os << "Dirty Page Writebacks: " << stats_.writebacks << "\n";
    os << "Pages Loaded: " << stats_.pageLoads << "\n";
    os << "Zero-Filled Pages: " << stats_.zeroFills << "\n";
    os << "Free Frames: " << freeFrames_.size() << "\n";
    os << "Frames In Use: " << used << "\n";
    os << "Memory Utilization: " << pct(used, cfg_.numFrames) << "\n";
    std::ostringstream lat;
    lat << std::fixed << std::setprecision(2)
        << (refs ? (double)((uint64_t)cfg_.memCycles * refs + stats_.extraCycles) / (double)refs : 0.0);
    os << "Avg Access Latency (cycles): " << lat.str() << "\n";
    os << "VM Overhead Cycles: " << stats_.extraCycles << "\n";
    os << "Context Switches: " << stats_.contextSwitches << "\n";
    for (std::map<int, Process>::const_iterator it = procs_.begin(); it != procs_.end(); ++it) {
        const Process &p = it->second;
        uint32_t resident = 0;
        for (uint32_t f = 0; f < frames_.size(); f++)
            if (frames_[f].allocated && frames_[f].pid == p.pid) resident++;
        os << "P" << p.pid << " Name: " << p.name << "\n";
        os << "P" << p.pid << " State: "
           << (p.state == PROC_TERMINATED ? "terminated (" + p.termReason + ", code " + std::to_string(p.exitCode) + ")"
                                          : (p.state == PROC_RUNNING ? "running" : p.state == PROC_SLEEPING ? "sleeping" : "ready")) << "\n";
        os << "P" << p.pid << " Resident Pages: " << resident << "\n";
        os << "P" << p.pid << " Accesses: " << (p.stats.reads + p.stats.writes + p.stats.fetches) << "\n";
        os << "P" << p.pid << " Page Faults: " << p.stats.faults << "\n";
        os << "P" << p.pid << " TLB Hit Rate: " << pct(p.stats.tlbHits, p.stats.tlbHits + p.stats.tlbMisses) << "\n";
        os << "P" << p.pid << " Pages Evicted: " << p.stats.evictions << "\n";
        os << "P" << p.pid << " Instructions: " << p.stats.instructions << "\n";
    }
}

void VMM::dumpPageTables(std::ostream &os) const {
    os << "# PID VPN VADDR REGION VALID PRESENT FRAME R W X DIRTY REF\n";
    for (std::map<int, Process>::const_iterator it = procs_.begin(); it != procs_.end(); ++it) {
        const Process &p = it->second;
        const bool exited = p.state == PROC_TERMINATED;       // show an exited process's table as it was at exit, marked with *
        const std::map<uint32_t, PTE> &table = exited ? p.finalPt : p.pt;
        for (std::map<uint32_t, PTE>::const_iterator e = table.begin(); e != table.end(); ++e) {
            uint32_t va = e->first << pageShift_;
            std::string region = "?";
            for (size_t i = 0; i < p.regions.size(); i++)
                if (va >= p.regions[i].start && va < std::max(p.regions[i].end, p.regions[i].start + 1)) region = p.regions[i].name;
            if (exited) region += "*";
            const PTE &x = e->second;
            os << p.pid << " 0x" << std::hex << e->first << " 0x" << va << std::dec << " " << region << " "
               << x.valid << " " << x.present << " " << (x.present ? (long)x.frame : -1L) << " "
               << x.read << x.write << x.exec << " " << x.dirty << " " << x.referenced << "\n";
        }
    }
}

void VMM::dumpFrames(std::ostream &os) const {
    os << "# FRAME ALLOCATED PID VPN LOADSEQ LASTUSE\n";
    for (uint32_t f = 0; f < frames_.size(); f++) {
        const Frame &fr = frames_[f];
        os << f << " " << fr.allocated << " ";
        if (fr.allocated) os << fr.pid << " 0x" << std::hex << fr.vpn << std::dec << " " << fr.loadSeq << " " << fr.lastUse << "\n";
        else os << "- - - -\n";
    }
}

void VMM::dumpTlb(std::ostream &os) const {
    os << "# IDX VALID PID VPN FRAME\n";
    for (size_t i = 0; i < tlb_.size(); i++) {
        const TlbEntry &t = tlb_[i];
        os << i << " " << t.valid << " ";
        if (t.valid) os << t.pid << " 0x" << std::hex << t.vpn << std::dec << " " << t.frame << "\n";
        else os << "- - -\n";
    }
}

}  // namespace vmm
