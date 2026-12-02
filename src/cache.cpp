#include "cache.hpp"

namespace rv {

namespace {
bool pow2(uint32_t v) { return v && !(v & (v - 1)); }
uint32_t log2u(uint32_t v) { uint32_t n = 0; while (v > 1) { v >>= 1; n++; } return n; }
}

std::string CacheConfig::validate(const char *name) const {
    const std::string n = name;
    if (!enabled) return "";
    if (!pow2(blockBytes) || blockBytes < 4 || blockBytes > 4096) return n + ": block size must be a power of two from 4 to 4096 bytes";
    if (ways < 1 || ways > 64) return n + ": associativity must be 1 to 64 ways";
    if (!pow2(sizeBytes) || sizeBytes > (1u << 24)) return n + ": size must be a power of two up to 16 MiB";
    if (sizeBytes < blockBytes * ways) return n + ": size must hold at least one set (block size x ways)";
    if (!pow2(sets())) return n + ": size / (block size x ways) must be a power of two";
    return "";
}

const char *replacementName(CacheReplacement r) { return r == CacheReplacement::Lru ? "lru" : "fifo"; }
const char *writePolicyName(WritePolicy w) { return w == WritePolicy::WriteBack ? "write-back" : "write-through"; }

Cache::Cache(const CacheConfig &cfg, uint32_t memoryCycles)
    : cfg_(cfg), memoryCycles_(memoryCycles), offsetBits_(log2u(cfg.blockBytes)), indexBits_(log2u(cfg.sets())),
      lines_(static_cast<size_t>(cfg.sets()) * cfg.ways) {}

CacheAccess Cache::access(uint32_t paddr, bool write) {
    CacheAccess a;
    a.valid = true;
    a.write = write;
    a.addr = paddr;
    a.offset = paddr & (cfg_.blockBytes - 1);
    a.set = (paddr >> offsetBits_) & ((1u << indexBits_) - 1);
    a.tag = indexBits_ + offsetBits_ >= 32 ? 0 : paddr >> (offsetBits_ + indexBits_);
    clock_++;
    stats_.accesses++;
    (write ? stats_.writes : stats_.reads)++;
    CacheLine *set = &lines_[static_cast<size_t>(a.set) * cfg_.ways];
    const bool through = cfg_.write == WritePolicy::WriteThrough;

    for (uint32_t w = 0; w < cfg_.ways; w++) {
        if (set[w].valid && set[w].tag == a.tag) {
            a.hit = true;
            a.way = w;
            set[w].lastUse = clock_;
            if (write && !through) set[w].dirty = true;
            break;
        }
    }
    if (a.hit) {
        stats_.hits++;
    } else {
        stats_.misses++;
        if (!(write && through)) {     // allocate (no-write-allocate skips store misses)
            uint32_t victim = 0;
            bool found = false;
            for (uint32_t w = 0; w < cfg_.ways && !found; w++)
                if (!set[w].valid) { victim = w; found = true; }
            if (!found) {
                for (uint32_t w = 1; w < cfg_.ways; w++) {
                    const bool older = cfg_.replacement == CacheReplacement::Lru ? set[w].lastUse < set[victim].lastUse
                                                                                 : set[w].loaded < set[victim].loaded;
                    if (older) victim = w;
                }
                a.evicted = true;
                a.evictedAddr = blockAddress(a.set, set[victim].tag);
                stats_.evictions++;
                if (set[victim].dirty) {
                    a.writeback = true;
                    stats_.writebacks++;
                    a.cycles += memoryCycles_;
                }
            }
            a.allocated = true;
            a.way = victim;
            a.cycles += memoryCycles_;
            set[victim] = CacheLine{true, write && !through, a.tag, clock_, clock_};
        }
    }
    if (write && through) {             // every store reaches memory
        stats_.memoryWrites++;
        a.cycles += memoryCycles_;
    }
    stats_.stallCycles += a.cycles;
    return a;
}

uint32_t Cache::invalidate(uint32_t base, uint32_t bytes) {
    uint32_t cycles = 0;
    for (uint32_t s = 0; s < cfg_.sets(); s++) {
        for (uint32_t w = 0; w < cfg_.ways; w++) {
            CacheLine &l = lines_[static_cast<size_t>(s) * cfg_.ways + w];
            if (!l.valid) continue;
            const uint32_t addr = blockAddress(s, l.tag);
            if (addr + cfg_.blockBytes <= base || addr >= base + bytes) continue;
            if (l.dirty) {
                stats_.writebacks++;
                cycles += memoryCycles_;
            }
            l = CacheLine{};
        }
    }
    stats_.stallCycles += cycles;
    return cycles;
}

}  // namespace rv
