#include "assembler.hpp"

#include <cctype>
#include <cstdint>
#include <map>
#include <sstream>
#include <stdexcept>

#include "isa.hpp"

namespace rv {

namespace {

// Thrown for a problem on the current line; caught per statement and turned into a Diagnostic.
struct AsmError : std::runtime_error {
    using std::runtime_error::runtime_error;
};

enum class Section { Text, Data };

struct Statement {
    int line = 0;
    std::string source;              // the line without its comment, for listings
    std::string name;                // mnemonic or directive, lower case
    std::vector<std::string> args;
    Section section = Section::Text;
    uint32_t addr = 0;
    uint32_t size = 0;               // bytes
};

std::string trim(const std::string &s) {
    size_t b = s.find_first_not_of(" \t\r\n");
    if (b == std::string::npos) return "";
    size_t e = s.find_last_not_of(" \t\r\n");
    return s.substr(b, e - b + 1);
}

std::string lower(std::string s) {
    for (char &c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return s;
}

bool isIdentStart(char c) { return std::isalpha(static_cast<unsigned char>(c)) || c == '_' || c == '.' || c == '$'; }
bool isIdentChar(char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_' || c == '.' || c == '$'; }

// Remove a # comment, respecting string and character literals.
std::string stripComment(const std::string &line) {
    char quote = 0;
    for (size_t i = 0; i < line.size(); i++) {
        char c = line[i];
        if (quote) {
            if (c == '\\') i++;
            else if (c == quote) quote = 0;
        } else if (c == '"' || c == '\'') {
            quote = c;
        } else if (c == '#') {
            return line.substr(0, i);
        }
    }
    return line;
}

// Split operands on top-level commas. Without any comma, whitespace separates operands
// ("add x1 x2 x3" is accepted for compatibility with older sources).
std::vector<std::string> splitOperands(const std::string &s) {
    std::vector<std::string> out;
    std::string cur;
    int depth = 0;
    char quote = 0;
    bool sawComma = false;
    for (size_t i = 0; i < s.size(); i++) {
        char c = s[i];
        if (quote) {
            cur += c;
            if (c == '\\' && i + 1 < s.size()) cur += s[++i];
            else if (c == quote) quote = 0;
            continue;
        }
        if (c == '"' || c == '\'') quote = c;
        if (c == '(') depth++;
        if (c == ')') depth--;
        if (c == ',' && depth == 0) {
            out.push_back(trim(cur));
            cur.clear();
            sawComma = true;
            continue;
        }
        cur += c;
    }
    if (!trim(cur).empty() || sawComma) out.push_back(trim(cur));
    if (!sawComma && out.size() == 1 && out[0].find_first_of(" \t") != std::string::npos && out[0][0] != '"') {
        std::istringstream ss(out[0]);
        std::vector<std::string> parts;
        std::string t;
        while (ss >> t) parts.push_back(t);
        return parts;
    }
    return out;
}

int registerNumber(const std::string &tokIn) {
    std::string tok = lower(trim(tokIn));
    if (tok.size() >= 2 && tok[0] == 'x') {
        bool digits = true;
        for (size_t i = 1; i < tok.size(); i++) digits = digits && std::isdigit(static_cast<unsigned char>(tok[i]));
        if (digits && tok.size() <= 3) {
            int n = std::stoi(tok.substr(1));
            if (n < 32) return n;
        }
    }
    if (tok == "fp") return 8;
    for (unsigned r = 0; r < 32; r++)
        if (tok == regName(r, true)) return static_cast<int>(r);
    return -1;
}

class Assembler {
public:
    explicit Assembler(const std::string &filename) : filename_(filename) {}

    AssembleResult run(const std::string &source) {
        parse(source);
        if (result_.errors.empty()) layout();
        if (result_.errors.empty()) emit();
        return std::move(result_);
    }

private:
    std::string filename_;
    AssembleResult result_;
    std::vector<Statement> stmts_;
    std::map<std::string, int64_t> symbols_;
    std::map<std::string, int> symbolLine_;
    int curLine_ = 0;

    void error(int line, const std::string &msg) {
        if (result_.errors.size() < 100) result_.errors.push_back({line, msg});
    }

    // ------------------------------------------------------------------ parsing
    void parse(const std::string &source) {
        std::istringstream in(source);
        std::string raw;
        int lineNo = 0;
        while (std::getline(in, raw)) {
            lineNo++;
            if (!raw.empty() && raw.back() == '\r') raw.pop_back();
            std::string line = trim(stripComment(raw));
            if (line.empty()) continue;
            Statement st;
            st.line = lineNo;
            st.source = line;
            // leading labels
            for (;;) {
                size_t i = 0;
                if (i < line.size() && isIdentStart(line[i])) {
                    while (i < line.size() && isIdentChar(line[i])) i++;
                    size_t j = i;
                    while (j < line.size() && (line[j] == ' ' || line[j] == '\t')) j++;
                    if (j < line.size() && line[j] == ':') {
                        Statement lab = st;
                        lab.name = ":label";
                        lab.args = {line.substr(0, i)};
                        stmts_.push_back(lab);
                        line = trim(line.substr(j + 1));
                        continue;
                    }
                }
                break;
            }
            if (line.empty()) continue;
            size_t i = 0;
            while (i < line.size() && !std::isspace(static_cast<unsigned char>(line[i]))) i++;
            st.name = lower(line.substr(0, i));
            st.args = splitOperands(trim(line.substr(i)));
            stmts_.push_back(st);
        }
    }

    // ------------------------------------------------------------------ expressions
    // expr := ['+'|'-'] term (('+'|'-') term)* ; term := number | 'c' | symbol | %hi(expr) | %lo(expr) | (expr)
    // Unknown symbols throw unless `allowUndefined`, in which case `undefinedOut` is set.
    int64_t eval(const std::string &text, bool allowUndefined = false, bool *undefinedOut = nullptr) {
        size_t pos = 0;
        bool undefined = false;
        int64_t v = parseSum(text, pos, undefined);
        skipSpace(text, pos);
        if (pos != text.size()) throw AsmError("unexpected '" + text.substr(pos) + "' in expression '" + text + "'");
        if (undefined && !allowUndefined) throw AsmError("undefined symbol in '" + text + "'");
        if (undefinedOut) *undefinedOut = undefined;
        return v;
    }

    static void skipSpace(const std::string &s, size_t &p) {
        while (p < s.size() && std::isspace(static_cast<unsigned char>(s[p]))) p++;
    }

    int64_t parseSum(const std::string &s, size_t &p, bool &undef) {
        skipSpace(s, p);
        int64_t v;
        if (p < s.size() && (s[p] == '-' || s[p] == '+')) {
            bool neg = s[p] == '-';
            p++;
            v = parseTerm(s, p, undef);
            if (neg) v = -v;
        } else {
            v = parseTerm(s, p, undef);
        }
        for (;;) {
            skipSpace(s, p);
            if (p < s.size() && (s[p] == '+' || s[p] == '-')) {
                bool neg = s[p] == '-';
                p++;
                int64_t t = parseTerm(s, p, undef);
                v = neg ? v - t : v + t;
            } else {
                return v;
            }
        }
    }

    int64_t parseTerm(const std::string &s, size_t &p, bool &undef) {
        skipSpace(s, p);
        if (p >= s.size()) throw AsmError("missing value in expression '" + s + "'");
        char c = s[p];
        if (c == '(') {
            p++;
            int64_t v = parseSum(s, p, undef);
            skipSpace(s, p);
            if (p >= s.size() || s[p] != ')') throw AsmError("missing ')' in '" + s + "'");
            p++;
            return v;
        }
        if (c == '%') {
            size_t b = ++p;
            while (p < s.size() && std::isalpha(static_cast<unsigned char>(s[p]))) p++;
            std::string fn = lower(s.substr(b, p - b));
            skipSpace(s, p);
            if (p >= s.size() || s[p] != '(') throw AsmError("expected '(' after %" + fn);
            p++;
            int64_t v = parseSum(s, p, undef);
            skipSpace(s, p);
            if (p >= s.size() || s[p] != ')') throw AsmError("missing ')' after %" + fn + "(");
            p++;
            uint32_t u = static_cast<uint32_t>(v);
            if (fn == "hi") return ((u + 0x800u) >> 12) & 0xFFFFF;
            if (fn == "lo") return static_cast<int32_t>(u << 20) >> 20;
            throw AsmError("unknown operator %" + fn + " (use %hi or %lo)");
        }
        if (c == '\'') {
            std::string body;
            size_t q = p + 1;
            int64_t v = parseCharLiteral(s, q);
            p = q;
            return v;
        }
        if (std::isdigit(static_cast<unsigned char>(c))) {
            size_t b = p;
            while (p < s.size() && std::isalnum(static_cast<unsigned char>(s[p]))) p++;
            return parseNumber(s.substr(b, p - b));
        }
        if (isIdentStart(c)) {
            size_t b = p;
            while (p < s.size() && isIdentChar(s[p])) p++;
            std::string name = s.substr(b, p - b);
            auto it = symbols_.find(name);
            if (it == symbols_.end()) {
                if (registerNumber(name) >= 0) throw AsmError("expected a value, got register '" + name + "'");
                undef = true;
                undefinedName_ = name;
                return 0;
            }
            return it->second;
        }
        throw AsmError("unexpected '" + std::string(1, c) + "' in '" + s + "'");
    }

    std::string undefinedName_;

    static int64_t parseNumber(const std::string &tok) {
        int base = 10;
        std::string digits = tok;
        if (tok.size() > 2 && tok[0] == '0' && (tok[1] == 'x' || tok[1] == 'X')) { base = 16; digits = tok.substr(2); }
        else if (tok.size() > 2 && tok[0] == '0' && (tok[1] == 'b' || tok[1] == 'B')) { base = 2; digits = tok.substr(2); }
        if (digits.empty()) throw AsmError("bad number '" + tok + "'");
        uint64_t v = 0;
        for (char ch : digits) {
            unsigned d;
            if (std::isdigit(static_cast<unsigned char>(ch))) d = static_cast<unsigned>(ch - '0');
            else if (std::isalpha(static_cast<unsigned char>(ch))) d = static_cast<unsigned>(std::tolower(static_cast<unsigned char>(ch)) - 'a' + 10);
            else d = 99;
            if (d >= static_cast<unsigned>(base)) throw AsmError("bad number '" + tok + "'");
            if (v > (UINT64_MAX - d) / static_cast<unsigned>(base)) throw AsmError("number too large: " + tok);
            v = v * static_cast<unsigned>(base) + d;
        }
        return static_cast<int64_t>(v);   // values above INT64_MAX wrap; only .dword can hold them
    }

    // Parses one (possibly escaped) character starting at s[p]; leaves p after it.
    static int parseEscapedChar(const std::string &s, size_t &p) {
        if (p >= s.size()) throw AsmError("unterminated literal");
        char c = s[p++];
        if (c != '\\') return static_cast<unsigned char>(c);
        if (p >= s.size()) throw AsmError("unterminated escape sequence");
        char e = s[p++];
        switch (e) {
            case 'n': return '\n';
            case 't': return '\t';
            case 'r': return '\r';
            case '0': return 0;
            case '\\': return '\\';
            case '"': return '"';
            case '\'': return '\'';
            case 'x': {
                int v = 0, n = 0;
                while (p < s.size() && n < 2 && std::isxdigit(static_cast<unsigned char>(s[p]))) {
                    char h = static_cast<char>(std::tolower(static_cast<unsigned char>(s[p++])));
                    v = v * 16 + (std::isdigit(static_cast<unsigned char>(h)) ? h - '0' : h - 'a' + 10);
                    n++;
                }
                if (n == 0) throw AsmError("\\x needs hex digits");
                return v;
            }
            default: throw AsmError(std::string("unknown escape sequence \\") + e);
        }
    }

    static int64_t parseCharLiteral(const std::string &s, size_t &p) {   // p is just after the opening quote
        int v = parseEscapedChar(s, p);
        if (p >= s.size() || s[p] != '\'') throw AsmError("bad character literal in '" + s + "'");
        p++;
        return v;
    }

    static std::string parseString(const std::string &tok) {
        std::string t = trim(tok);
        if (t.size() < 2 || t.front() != '"' || t.back() != '"') throw AsmError("expected a string in double quotes, got " + tok);
        std::string out;
        size_t p = 1;
        while (p < t.size() - 1) out += static_cast<char>(parseEscapedChar(t, p));
        if (p != t.size() - 1) throw AsmError("bad string literal " + tok);
        return out;
    }

    // ------------------------------------------------------------------ pass 1: addresses and symbols
    // Size of an instruction statement in bytes (pseudo-instructions may expand to two words).
    uint32_t instructionSize(const Statement &st) {
        if (st.name == "la") return 8;
        if (st.name == "li") {
            if (st.args.size() != 2) return 4;   // the arity error is reported in pass 2
            bool undef = false;
            int64_t v = 0;
            try { v = eval(st.args[1], true, &undef); } catch (const AsmError &) { return 4; }
            if (undef) return 8;
            return liWords(v) * 4;
        }
        return 4;
    }

    static int liWords(int64_t v) {
        if (v >= -2048 && v <= 2047) return 1;
        return (static_cast<uint32_t>(v) & 0xFFF) == 0 ? 1 : 2;
    }

    void defineSymbol(const std::string &name, int64_t value, int line) {
        if (registerNumber(name) >= 0 && name.find('.') == std::string::npos) {
            error(line, "'" + name + "' is a register name and cannot be used as a label");
            return;
        }
        if (symbols_.count(name)) {
            error(line, "symbol '" + name + "' is already defined on line " + std::to_string(symbolLine_[name]));
            return;
        }
        symbols_[name] = value;
        symbolLine_[name] = line;
    }

    uint32_t dataSize(Statement &st, uint32_t addr) {
        const std::string &d = st.name;
        auto count = [&]() { return static_cast<uint32_t>(st.args.size()); };
        if (d == ".byte") return count();
        if (d == ".half" || d == ".short" || d == ".2byte") return 2 * count();
        if (d == ".word" || d == ".long" || d == ".4byte") return 4 * count();
        if (d == ".dword" || d == ".quad" || d == ".8byte") return 8 * count();
        if (d == ".ascii" || d == ".asciz" || d == ".asciiz" || d == ".string") {
            uint32_t n = 0;
            for (const std::string &a : st.args) n += static_cast<uint32_t>(parseString(a).size()) + (d == ".ascii" ? 0 : 1);
            return n;
        }
        if (d == ".space" || d == ".zero" || d == ".skip") {
            if (st.args.empty() || st.args.size() > 2) throw AsmError(d + " needs a size");
            int64_t n = eval(st.args[0]);
            if (n < 0 || n > (16 << 20)) throw AsmError(d + " size out of range");
            return static_cast<uint32_t>(n);
        }
        if (d == ".align" || d == ".p2align" || d == ".balign") {
            if (st.args.empty()) throw AsmError(d + " needs an argument");
            int64_t n = eval(st.args[0]);
            uint64_t align;
            if (d == ".balign") {
                if (n < 1 || n > 4096 || (n & (n - 1))) throw AsmError(".balign needs a power of two between 1 and 4096");
                align = static_cast<uint64_t>(n);
            } else {
                if (n < 0 || n > 12) throw AsmError(d + " exponent must be between 0 and 12");
                align = 1ull << n;
            }
            return static_cast<uint32_t>((align - addr % align) % align);
        }
        throw AsmError("unknown directive " + d);
    }

    void layout() {
        Section sec = Section::Text;
        uint32_t textAddr = TEXT_BASE, dataAddr = DATA_BASE;
        for (Statement &st : stmts_) {
            curLine_ = st.line;
            st.section = sec;
            uint32_t &addr = sec == Section::Text ? textAddr : dataAddr;
            st.addr = addr;
            try {
                const std::string &n = st.name;
                if (n == ":label") {
                    defineSymbol(st.args[0], addr, st.line);
                } else if (n == ".text") {
                    sec = Section::Text;
                } else if (n == ".data" || n == ".rodata" || n == ".bss") {
                    sec = Section::Data;
                } else if (n == ".section") {
                    std::string which = st.args.empty() ? "" : lower(st.args[0]);
                    if (which == ".text") sec = Section::Text;
                    else if (which == ".data" || which == ".rodata" || which == ".bss" || which == ".sdata") sec = Section::Data;
                    else throw AsmError("unknown section '" + (st.args.empty() ? std::string() : st.args[0]) + "' (use .text or .data)");
                } else if (n == ".globl" || n == ".global" || n == ".type" || n == ".size" || n == ".file" ||
                           n == ".option" || n == ".local" || n == ".ident") {
                    // accepted and ignored
                } else if (n == ".equ" || n == ".set") {
                    if (st.args.size() != 2) throw AsmError(n + " needs a name and a value");
                    defineSymbol(trim(st.args[0]), eval(st.args[1]), st.line);
                } else if (!n.empty() && n[0] == '.') {
                    if (sec == Section::Text && n != ".word" && n != ".align" && n != ".p2align" && n != ".balign")
                        throw AsmError(n + " is not allowed in .text (only instructions, .word and .align)");
                    st.size = dataSize(st, addr);
                    if (sec == Section::Text && st.size % 4 != 0)
                        throw AsmError("alignment in .text must be a multiple of 4 bytes");
                } else {
                    if (sec != Section::Text) throw AsmError("instruction '" + n + "' in the .data section (missing .text?)");
                    if (addr % 4 != 0) throw AsmError("instruction is not 4-byte aligned");
                    st.size = instructionSize(st);
                }
            } catch (const AsmError &e) {
                error(st.line, e.what());
            }
            addr += st.size;
        }
    }

    // ------------------------------------------------------------------ pass 2: encoding
    Program &prog() { return result_.program; }

    void putWord(const Statement &st, uint32_t w) {
        prog().text.push_back(w);
        prog().source.push_back({st.line, st.source});
    }

    void putData(uint32_t addr, uint64_t value, unsigned bytes) {
        size_t at = addr - DATA_BASE;
        if (prog().data.size() < at + bytes) prog().data.resize(at + bytes, 0);
        for (unsigned i = 0; i < bytes; i++) prog().data[at + i] = static_cast<uint8_t>(value >> (8 * i));
    }

    void emit() {
        for (const Statement &st : stmts_) {
            curLine_ = st.line;
            try {
                const std::string &n = st.name;
                if (n == ":label" || st.size == 0) {
                    if (!n.empty() && n[0] != '.' && n != ":label") encodeInstruction(st);   // never: instructions have size
                    continue;
                }
                if (n[0] == '.') emitDirective(st);
                else encodeInstruction(st);
            } catch (const AsmError &e) {
                error(st.line, e.what());
            }
        }
        for (const auto &s : symbols_) prog().symbols[s.first] = static_cast<uint32_t>(s.second);
    }

    void emitDirective(const Statement &st) {
        const std::string &d = st.name;
        uint32_t addr = st.addr;
        if (d == ".align" || d == ".p2align" || d == ".balign") {
            if (st.section == Section::Text)
                for (uint32_t i = 0; i < st.size; i += 4) putWord(st, encode(Op::Addi, 0, 0, 0, 0));   // nop padding
            else
                putData(addr, 0, st.size);
            return;
        }
        if (d == ".space" || d == ".zero" || d == ".skip") {
            int64_t fill = st.args.size() == 2 ? eval(st.args[1]) : 0;
            for (uint32_t i = 0; i < st.size; i++) putData(addr + i, static_cast<uint64_t>(fill), 1);
            return;
        }
        if (d == ".ascii" || d == ".asciz" || d == ".asciiz" || d == ".string") {
            for (const std::string &a : st.args) {
                std::string s = parseString(a);
                for (char c : s) putData(addr++, static_cast<uint8_t>(c), 1);
                if (d != ".ascii") putData(addr++, 0, 1);
            }
            return;
        }
        unsigned width = (d == ".byte") ? 1 : (d == ".half" || d == ".short" || d == ".2byte") ? 2
                       : (d == ".word" || d == ".long" || d == ".4byte") ? 4 : 8;
        for (const std::string &a : st.args) {
            if (a.empty()) throw AsmError("empty value in " + d);
            int64_t v = eval(a);
            if (width < 8) {
                int64_t lo = -(1ll << (8 * width - 1)), hi = (1ll << (8 * width)) - 1;
                if (v < lo || v > hi) throw AsmError("value " + a + " does not fit in " + d + " (" + std::to_string(width) + " bytes)");
            }
            if (st.section == Section::Text) putWord(st, static_cast<uint32_t>(v));
            else putData(addr, static_cast<uint64_t>(v), width);
            addr += width;
        }
    }

    int reg(const std::string &tok) {
        int r = registerNumber(tok);
        if (r < 0) throw AsmError("expected a register, got '" + tok + "'");
        return r;
    }

    // "imm(reg)", "(reg)" or "imm" -> (imm, reg). A bare value means base register x0.
    std::pair<int64_t, int> memOperand(const std::string &tok) {
        std::string t = trim(tok);
        if (!t.empty() && t.back() == ')') {
            size_t open = t.rfind('(');
            if (open != std::string::npos) {
                int r = registerNumber(t.substr(open + 1, t.size() - open - 2));
                if (r >= 0) {
                    std::string off = trim(t.substr(0, open));
                    return {off.empty() ? 0 : eval(off), r};
                }
            }
        }
        throw AsmError("expected a memory operand like 8(x2), got '" + tok + "'");
    }

    // The address operands of a load or store, after the data register: "offset(rs1)", or the offset and
    // the base register as two operands ("lw x5 8 x2", the format some older course material uses).
    std::pair<int64_t, int> addressOperands(const Statement &st, const char *usage) {
        if (st.args.size() == 3) {
            int r = registerNumber(st.args[2]);
            if (r < 0) throw AsmError("expected a base register as the third operand of '" + st.name + "', got '" + st.args[2] + "'");
            return {eval(st.args[1]), r};
        }
        arity(st, 2, usage);
        return memOperand(st.args[1]);
    }

    void arity(const Statement &st, size_t n, const char *usage) {
        if (st.args.size() != n)
            throw AsmError("'" + st.name + "' takes " + std::to_string(n) + " operand" + (n == 1 ? "" : "s") +
                           " (" + usage + "), got " + std::to_string(st.args.size()));
    }

    void checkImm(Op op, int64_t imm, const std::string &what) {
        if (immFits(op, imm)) return;
        const Format f = info(op).format;
        std::string range = f == Format::Shift ? "0..31"
                          : f == Format::B ? "an even offset within -4096..4094 bytes"
                          : f == Format::J ? "an even offset within +-1 MiB"
                          : "-2048..2047";
        throw AsmError(std::string(mnemonic(op)) + ": " + what + " " + std::to_string(imm) + " is out of range (" + range + ")");
    }

    void put(const Statement &st, Op op, int rd, int rs1, int rs2, int64_t imm) {
        checkImm(op, imm, info(op).format == Format::B || info(op).format == Format::J ? "offset" : "immediate");
        putWord(st, encode(op, rd, rs1, rs2, static_cast<int32_t>(imm)));
    }

    // A CSR operand: a name (mstatus, mepc, cycle, ...) or a number 0..0xFFF.
    int64_t csrOperand(const std::string &tok) {
        int n = csrNumber(tok);
        if (n >= 0) return n;
        int64_t v = 0;
        try { v = eval(tok); } catch (const AsmError &) { throw AsmError("unknown CSR '" + tok + "'"); }
        if (v < 0 || v > 0xFFF) throw AsmError("CSR number " + tok + " is out of range (0..0xFFF)");
        return v;
    }

    int64_t uimm5(const std::string &tok, const std::string &n) {
        int64_t v = eval(tok);
        if (v < 0 || v > 31) throw AsmError(n + ": immediate " + tok + " is out of range (0..31)");
        return v;
    }

    int64_t target(const Statement &st, const std::string &tok, uint32_t pc) {
        (void)st;
        return eval(tok) - static_cast<int64_t>(pc);
    }

    void encodeInstruction(const Statement &st) {
        const std::string &n = st.name;
        const auto &a = st.args;
        const uint32_t pc = st.addr;

        if (n == "ld" || n == "sd" || n == "lwu" || n == "addiw" || n == "addw")
            throw AsmError("'" + n + "' is an RV64 instruction; this is a 32-bit machine (use lw/sw)");

        // ---- pseudo-instructions
        if (n == "nop") { arity(st, 0, "nop"); return put(st, Op::Addi, 0, 0, 0, 0); }
        if (n == "li") {
            arity(st, 2, "li rd, value");
            int rd = reg(a[0]);
            int64_t v = eval(a[1]);
            if (v < -(1ll << 31) || v > 0xFFFFFFFFll) throw AsmError("li: value " + a[1] + " does not fit in 32 bits");
            uint32_t u = static_cast<uint32_t>(v);
            bool small = v >= -2048 && v <= 2047;
            if (st.size == 4 && small) return put(st, Op::Addi, rd, 0, 0, v);
            uint32_t hi = (u + 0x800u) & 0xFFFFF000u;
            int32_t lo = static_cast<int32_t>(u - hi);
            putWord(st, encode(Op::Lui, rd, 0, 0, static_cast<int32_t>(hi)));
            if (st.size == 8) putWord(st, encode(Op::Addi, rd, rd, 0, lo));
            return;
        }
        if (n == "la") {
            arity(st, 2, "la rd, symbol");
            int rd = reg(a[0]);
            uint32_t delta = static_cast<uint32_t>(eval(a[1]) - pc);
            uint32_t hi = (delta + 0x800u) & 0xFFFFF000u;
            int32_t lo = static_cast<int32_t>(delta - hi);
            putWord(st, encode(Op::Auipc, rd, 0, 0, static_cast<int32_t>(hi)));
            putWord(st, encode(Op::Addi, rd, rd, 0, lo));
            return;
        }
        if (n == "mv") { arity(st, 2, "mv rd, rs"); return put(st, Op::Addi, reg(a[0]), reg(a[1]), 0, 0); }
        if (n == "not") { arity(st, 2, "not rd, rs"); return put(st, Op::Xori, reg(a[0]), reg(a[1]), 0, -1); }
        if (n == "neg") { arity(st, 2, "neg rd, rs"); return put(st, Op::Sub, reg(a[0]), 0, reg(a[1]), 0); }
        if (n == "seqz") { arity(st, 2, "seqz rd, rs"); return put(st, Op::Sltiu, reg(a[0]), reg(a[1]), 0, 1); }
        if (n == "snez") { arity(st, 2, "snez rd, rs"); return put(st, Op::Sltu, reg(a[0]), 0, reg(a[1]), 0); }
        if (n == "sltz") { arity(st, 2, "sltz rd, rs"); return put(st, Op::Slt, reg(a[0]), reg(a[1]), 0, 0); }
        if (n == "sgtz") { arity(st, 2, "sgtz rd, rs"); return put(st, Op::Slt, reg(a[0]), 0, reg(a[1]), 0); }
        struct ZeroBranch { const char *name; Op op; bool swap; };
        static const ZeroBranch zb[] = {{"beqz", Op::Beq, false}, {"bnez", Op::Bne, false}, {"blez", Op::Bge, true},
                                        {"bgez", Op::Bge, false}, {"bltz", Op::Blt, false}, {"bgtz", Op::Blt, true}};
        for (const ZeroBranch &z : zb) {
            if (n == z.name) {
                arity(st, 2, "rs, label");
                int r = reg(a[0]);
                return put(st, z.op, 0, z.swap ? 0 : r, z.swap ? r : 0, target(st, a[1], pc));
            }
        }
        struct SwapBranch { const char *name; Op op; };
        static const SwapBranch sw[] = {{"bgt", Op::Blt}, {"ble", Op::Bge}, {"bgtu", Op::Bltu}, {"bleu", Op::Bgeu}};
        for (const SwapBranch &s : sw) {
            if (n == s.name) {
                arity(st, 3, "rs1, rs2, label");
                return put(st, s.op, 0, reg(a[1]), reg(a[0]), target(st, a[2], pc));
            }
        }
        if (n == "j") { arity(st, 1, "j label"); return put(st, Op::Jal, 0, 0, 0, target(st, a[0], pc)); }
        if (n == "tail") { arity(st, 1, "tail label"); return put(st, Op::Jal, 0, 0, 0, target(st, a[0], pc)); }
        if (n == "call") { arity(st, 1, "call label"); return put(st, Op::Jal, 1, 0, 0, target(st, a[0], pc)); }
        if (n == "jr") { arity(st, 1, "jr rs"); return put(st, Op::Jalr, 0, reg(a[0]), 0, 0); }
        if (n == "ret") { arity(st, 0, "ret"); return put(st, Op::Jalr, 0, 1, 0, 0); }
        if (n == "csrr") { arity(st, 2, "csrr rd, csr"); return put(st, Op::Csrrs, reg(a[0]), 0, 0, csrOperand(a[1])); }
        struct CsrPseudo { const char *name; Op op; bool imm; };
        static const CsrPseudo cp[] = {{"csrw", Op::Csrrw, false}, {"csrs", Op::Csrrs, false}, {"csrc", Op::Csrrc, false},
                                       {"csrwi", Op::Csrrwi, true}, {"csrsi", Op::Csrrsi, true}, {"csrci", Op::Csrrci, true}};
        for (const CsrPseudo &c : cp) {
            if (n == c.name) {
                arity(st, 2, c.imm ? "csr, uimm5" : "csr, rs");
                return put(st, c.op, 0, c.imm ? static_cast<int>(uimm5(a[1], n)) : reg(a[1]), 0, csrOperand(a[0]));
            }
        }
        struct Counter { const char *name; unsigned csr; };
        static const Counter ctr[] = {{"rdcycle", csr::CYCLE}, {"rdcycleh", csr::CYCLEH}, {"rdtime", csr::TIME},
                                      {"rdtimeh", csr::TIMEH}, {"rdinstret", csr::INSTRET}, {"rdinstreth", csr::INSTRETH}};
        for (const Counter &c : ctr) {
            if (n == c.name) { arity(st, 1, "rd"); return put(st, Op::Csrrs, reg(a[0]), 0, 0, c.csr); }
        }

        // ---- real instructions
        Op op = opFromName(n);
        if (op == Op::Illegal) throw AsmError("unknown instruction '" + n + "'");
        switch (info(op).format) {
            case Format::R:
                arity(st, 3, "rd, rs1, rs2");
                return put(st, op, reg(a[0]), reg(a[1]), reg(a[2]), 0);
            case Format::I:
            case Format::Shift:
                arity(st, 3, "rd, rs1, imm");
                return put(st, op, reg(a[0]), reg(a[1]), 0, eval(a[2]));
            case Format::Load: {
                auto m = addressOperands(st, "rd, offset(rs1)");
                return put(st, op, reg(a[0]), m.second, 0, m.first);
            }
            case Format::S: {
                auto m = addressOperands(st, "rs2, offset(rs1)");
                return put(st, op, 0, m.second, reg(a[0]), m.first);
            }
            case Format::B:
                arity(st, 3, "rs1, rs2, label");
                return put(st, op, 0, reg(a[0]), reg(a[1]), target(st, a[2], pc));
            case Format::U: {
                arity(st, 2, "rd, imm20");
                int64_t v = eval(a[1]);
                if (v < -(1 << 19) || v > 0xFFFFF) throw AsmError(n + ": immediate " + a[1] + " is out of range (0..0xFFFFF)");
                return put(st, op, reg(a[0]), 0, 0, static_cast<int64_t>(static_cast<int32_t>(static_cast<uint32_t>(v) << 12)));
            }
            case Format::J:
                if (a.size() == 1) return put(st, op, 1, 0, 0, target(st, a[0], pc));
                arity(st, 2, "rd, label");
                return put(st, op, reg(a[0]), 0, 0, target(st, a[1], pc));
            case Format::Jalr:
                if (a.size() == 1) return put(st, op, 1, reg(a[0]), 0, 0);              // jalr rs1
                if (a.size() == 2) {
                    if (registerNumber(a[1]) >= 0) return put(st, op, reg(a[0]), reg(a[1]), 0, 0);   // jalr rd, rs1
                    auto m = memOperand(a[1]);                                          // jalr rd, imm(rs1)
                    return put(st, op, reg(a[0]), m.second, 0, m.first);
                }
                arity(st, 3, "rd, rs1, imm");
                return put(st, op, reg(a[0]), reg(a[1]), 0, eval(a[2]));
            case Format::Csr:
                arity(st, 3, "rd, csr, rs1");
                return put(st, op, reg(a[0]), reg(a[2]), 0, csrOperand(a[1]));
            case Format::CsrI:
                arity(st, 3, "rd, csr, uimm5");
                return put(st, op, reg(a[0]), static_cast<int>(uimm5(a[2], n)), 0, csrOperand(a[1]));
            case Format::None:
                if (op != Op::Fence) arity(st, 0, n.c_str());
                return put(st, op, 0, 0, 0, 0);
        }
    }
};

}  // namespace

AssembleResult assemble(const std::string &source, const std::string &filename) {
    return Assembler(filename).run(source);
}

std::string formatDiagnostics(const std::vector<Diagnostic> &errors, const std::string &filename) {
    std::ostringstream os;
    for (const Diagnostic &d : errors) os << filename << ":" << d.line << ": error: " << d.message << "\n";
    return os.str();
}

}  // namespace rv
