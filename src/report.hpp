// Machine state as JSON, for the command-line tool, tests and a future frontend.
#pragma once

#include <cstdint>
#include <string>
#include <utility>
#include <vector>

#include "machine.hpp"

namespace rv {

struct MemoryRange {
    uint32_t base;
    uint32_t words;
};

// Default ranges: the first 64 words of the data segment and the top 64 words of the stack.
std::vector<MemoryRange> defaultMemoryRanges();

// Final (or current) state: status, configuration, statistics, every process with its registers,
// console output and the requested memory ranges, virtual memory statistics, and the event log.
std::string stateJson(const Machine &m, const std::vector<MemoryRange> &ranges, bool includeEvents = true);

// One line describing the last cycle: what each stage held, stalls, flushes, forwarding, events.
std::string cycleJson(const Machine &m);
std::string cycleJson(const CycleInfo &ci);

// Human-readable summary.
std::string summaryText(const Machine &m);

// The program as the editor shows it: one entry per instruction word (pc, word, disassembly, source
// line), the symbols and the size of the data segment.
std::string listingJson(const Program &p);

// Branch target buffer entries (valid, pc, target, counter).
std::string predictorJson(const Machine &m);

// Virtual memory internals: frames (owner, page, dirty/referenced), TLB entries, and per process the
// regions and every mapped page (present, frame, permissions, dirty, referenced).
std::string vmDetailJson(const Machine &m);
// Both caches: configuration, statistics and every line (null fields for a cache that is off).
std::string cacheDetailJson(const Machine &m);

}  // namespace rv
