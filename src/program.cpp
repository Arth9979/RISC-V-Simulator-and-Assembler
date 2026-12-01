#include "program.hpp"

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <sstream>

#include "assembler.hpp"
#include "isa.hpp"

namespace rv {

namespace {

std::string trim(const std::string &s) {
    size_t b = s.find_first_not_of(" \t\r\n");
    if (b == std::string::npos) return "";
    size_t e = s.find_last_not_of(" \t\r\n");
    return s.substr(b, e - b + 1);
}

bool endsWith(const std::string &s, const std::string &suffix) {
    return s.size() >= suffix.size() && s.compare(s.size() - suffix.size(), suffix.size(), suffix) == 0;
}

bool parseHex(const std::string &tok, uint32_t &out) {
    if (tok.empty()) return false;
    char *end = nullptr;
    unsigned long v = std::strtoul(tok.c_str(), &end, 16);
    if (end == tok.c_str() || *end != '\0' || v > 0xFFFFFFFFul) return false;
    out = static_cast<uint32_t>(v);
    return true;
}

}  // namespace

void writeMc(const Program &p, std::ostream &os) {
    char buf[64];
    os << ";; rvasm machine code" << (p.name.empty() ? "" : " for " + p.name) << "\n";
    for (size_t i = 0; i < p.text.size(); i++) {
        uint32_t pc = TEXT_BASE + 4 * static_cast<uint32_t>(i);
        std::snprintf(buf, sizeof buf, "0x%x 0x%08x , ", static_cast<unsigned>(pc), static_cast<unsigned>(p.text[i]));
        os << buf << disassemble(decode(p.text[i]), pc);
        if (i < p.source.size() && p.source[i].line > 0)
            os << "  # line " << p.source[i].line << ": " << p.source[i].text;
        os << "\n";
    }
    std::snprintf(buf, sizeof buf, "0x%x 0xffffffff , TERMINATE # end of text segment\n", static_cast<unsigned>(p.textEnd()));
    os << buf;
    for (const auto &s : p.symbols) {
        std::snprintf(buf, sizeof buf, " 0x%08x", static_cast<unsigned>(s.second));
        os << ";; SYMBOL " << s.first << buf << "\n";
    }
    if (!p.data.empty()) {
        os << "\n;; DATA SEGMENT (starting at address 0x10000000)\n";
        for (size_t i = 0; i < p.data.size(); i += 4) {
            std::snprintf(buf, sizeof buf, "Address: %08x | Data:", static_cast<unsigned>(DATA_BASE + i));
            os << buf;
            for (size_t k = i; k < i + 4 && k < p.data.size(); k++) {
                std::snprintf(buf, sizeof buf, " 0x%02x", p.data[k]);
                os << buf;
            }
            os << "\n";
        }
    }
}

bool readMc(std::istream &is, Program &p, std::string &err) {
    p.text.clear();
    p.data.clear();
    p.source.clear();
    p.symbols.clear();
    std::string line;
    bool inData = false, ended = false;
    int lineNo = 0;
    while (std::getline(is, line)) {
        lineNo++;
        line = trim(line);
        if (line.empty()) continue;
        if (line.find(";; DATA SEGMENT") != std::string::npos) { inData = true; continue; }
        if (line.compare(0, 10, ";; SYMBOL ") == 0) {
            std::istringstream ss(line.substr(10));
            std::string name, addr;
            uint32_t v;
            if (ss >> name >> addr && parseHex(addr, v)) p.symbols[name] = v;
            continue;
        }
        if (line[0] == ';' || line[0] == '#') continue;
        if (!inData) {
            std::istringstream ss(line);
            std::string a, w;
            ss >> a >> w;
            if (!w.empty() && w.back() == ',') w.pop_back();
            uint32_t addr, word;
            if (!parseHex(a, addr) || !parseHex(w, word)) {
                err = "line " + std::to_string(lineNo) + ": expected '0xADDRESS 0xWORD', got: " + line;
                return false;
            }
            if (word == 0xFFFFFFFFu) { ended = true; continue; }   // end-of-text marker
            if (ended) {
                err = "line " + std::to_string(lineNo) + ": instruction after the TERMINATE marker";
                return false;
            }
            if (addr % 4 != 0 || addr - TEXT_BASE > (64u << 20)) {
                err = "line " + std::to_string(lineNo) + ": bad instruction address " + a;
                return false;
            }
            size_t idx = (addr - TEXT_BASE) / 4;
            if (p.text.size() <= idx) p.text.resize(idx + 1, 0);
            p.text[idx] = word;
        } else {
            if (line.compare(0, 8, "Address:") != 0) continue;
            size_t dpos = line.find("Data:");
            uint32_t addr;
            if (dpos == std::string::npos || !parseHex(trim(line.substr(8, line.find('|') - 8)), addr) ||
                addr < DATA_BASE || addr - DATA_BASE > (64u << 20)) {
                err = "line " + std::to_string(lineNo) + ": bad data line: " + line;
                return false;
            }
            std::istringstream ss(line.substr(dpos + 5));
            std::string tok;
            size_t at = addr - DATA_BASE;
            while (ss >> tok) {
                uint32_t b;
                if (!parseHex(tok, b) || b > 0xFF) {
                    err = "line " + std::to_string(lineNo) + ": bad data byte '" + tok + "'";
                    return false;
                }
                if (p.data.size() <= at) p.data.resize(at + 1, 0);
                p.data[at++] = static_cast<uint8_t>(b);
            }
        }
    }
    if (p.text.empty()) {
        err = "no instructions";
        return false;
    }
    return true;
}

bool loadProgramFile(const std::string &path, Program &p, std::string &err) {
    std::ifstream f(path, std::ios::binary);
    if (!f) {
        err = "cannot open " + path;
        return false;
    }
    size_t slash = path.find_last_of("/\\");
    std::string name = slash == std::string::npos ? path : path.substr(slash + 1);
    if (endsWith(path, ".asm") || endsWith(path, ".s") || endsWith(path, ".S")) {
        std::stringstream ss;
        ss << f.rdbuf();
        AssembleResult r = assemble(ss.str(), path);
        if (!r.ok()) {
            err = formatDiagnostics(r.errors, path);
            return false;
        }
        p = std::move(r.program);
        p.name = name;
        return true;
    }
    if (!readMc(f, p, err)) {
        err = path + ": " + err;
        return false;
    }
    p.name = name;
    return true;
}

}  // namespace rv
