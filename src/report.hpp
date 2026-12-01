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

// Human-readable summary.
std::string summaryText(const Machine &m);

}  // namespace rv
