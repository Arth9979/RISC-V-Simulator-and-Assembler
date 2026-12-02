// Set-associative cache, as a timing model: it tracks which blocks are present (tags, valid and dirty bits,
// replacement order) and how long each access takes, while the data itself always comes from memory. So a
// cache can never change what a program computes, only how many cycles it takes.
//
// Caches are indexed and tagged with physical addresses (frame * page size + offset), so they behave the
// same with and without virtual memory and are shared correctly between processes.
#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace rv {

enum class CacheReplacement { Lru, Fifo };
enum class WritePolicy {
    WriteBack,      // write-allocate: a store miss loads the block; dirty blocks are written when evicted
    WriteThrough,   // no-write-allocate: every store goes to memory (no write buffer); a store miss does not load
};

struct CacheConfig {
    bool enabled = false;
    uint32_t sizeBytes = 1024;
    uint32_t blockBytes = 16;
    uint32_t ways = 2;
    CacheReplacement replacement = CacheReplacement::Lru;
    WritePolicy write = WritePolicy::WriteBack;
    uint32_t sets() const { return blockBytes && ways ? sizeBytes / (blockBytes * ways) : 0; }
    std::string validate(const char *name) const;   // "" if fine
};

const char *replacementName(CacheReplacement r);
const char *writePolicyName(WritePolicy w);

struct CacheLine {
    bool valid = false;
    bool dirty = false;
    uint32_t tag = 0;
    uint64_t lastUse = 0;      // LRU
    uint64_t loaded = 0;       // FIFO
};

// One access, for visualisation and tests.
struct CacheAccess {
    bool valid = false;
    bool write = false;
    bool hit = false;
    uint32_t addr = 0;         // physical address
    uint32_t vaddr = 0;        // the program's (virtual) address; set by the machine
    uint32_t set = 0, way = 0, tag = 0, offset = 0;
    bool allocated = false;    // a block was loaded into (set, way)
    bool evicted = false;      // ... replacing a valid block
    bool writeback = false;    // ... that was dirty
    uint32_t evictedAddr = 0;  // block address of the replaced block
    uint32_t cycles = 0;       // extra cycles this access cost
};

struct CacheStats {
    uint64_t accesses = 0, reads = 0, writes = 0, hits = 0, misses = 0;
    uint64_t evictions = 0, writebacks = 0;    // writebacks: dirty blocks written to memory (write-back)
    uint64_t memoryWrites = 0;                 // stores sent straight to memory (write-through)
    uint64_t stallCycles = 0;
};

class Cache {
public:
    Cache(const CacheConfig &cfg, uint32_t memoryCycles);
    CacheAccess access(uint32_t paddr, bool write);
    // A physical page now holds another page: drop its blocks. Returns the cycles spent writing dirty ones back.
    uint32_t invalidate(uint32_t base, uint32_t bytes);

    const CacheConfig &config() const { return cfg_; }
    const std::vector<CacheLine> &lines() const { return lines_; }   // set-major: lines_[set * ways + way]
    const CacheStats &stats() const { return stats_; }
    uint32_t offsetBits() const { return offsetBits_; }
    uint32_t indexBits() const { return indexBits_; }
    uint32_t blockAddress(uint32_t set, uint32_t tag) const { return (tag << (offsetBits_ + indexBits_)) | (set << offsetBits_); }

private:
    CacheConfig cfg_;
    uint32_t memoryCycles_;
    uint32_t offsetBits_ = 0, indexBits_ = 0;
    std::vector<CacheLine> lines_;
    CacheStats stats_;
    uint64_t clock_ = 0;
};

}  // namespace rv
