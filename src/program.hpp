// A loadable program image and its text formats.
#pragma once

#include <cstdint>
#include <iosfwd>
#include <map>
#include <string>
#include <vector>

namespace rv {

constexpr uint32_t TEXT_BASE = 0x00000000;
constexpr uint32_t DATA_BASE = 0x10000000;

struct SourceRef {
    int line = 0;          // 1-based line in the assembly source (0: unknown)
    std::string text;      // that line without its comment
};

struct Program {
    std::string name;
    std::vector<uint32_t> text;                // instruction words starting at TEXT_BASE
    std::vector<uint8_t> data;                 // bytes starting at DATA_BASE
    std::vector<SourceRef> source;             // one per text word, or empty
    std::map<std::string, uint32_t> symbols;   // labels and .equ constants

    uint32_t textEnd() const { return TEXT_BASE + 4 * static_cast<uint32_t>(text.size()); }
};

// .mc format: one line per instruction ("0xADDR 0xWORD , disassembly  # source"), a TERMINATE line,
// then ";; SYMBOL name 0xADDR" lines and the data segment as "Address: ADDR | Data: 0xNN ...".
void writeMc(const Program &p, std::ostream &os);
bool readMc(std::istream &is, Program &p, std::string &err);

// Load a .mc file, or assemble a .asm / .s file. On failure `err` holds every diagnostic.
bool loadProgramFile(const std::string &path, Program &p, std::string &err);

}  // namespace rv
