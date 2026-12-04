#include "isa.hpp"

#include <cstdio>

namespace rv {

namespace {

// Indexed by Op. Keep in the same order as the enum.
const OpInfo kOps[] = {
    {"illegal", Format::None, Kind::Illegal, 0x00, 0, 0},
    {"lui", Format::U, Kind::Alu, 0x37, 0, 0},
    {"auipc", Format::U, Kind::Alu, 0x17, 0, 0},
    {"jal", Format::J, Kind::Jump, 0x6F, 0, 0},
    {"jalr", Format::Jalr, Kind::Jump, 0x67, 0, 0},
    {"beq", Format::B, Kind::Branch, 0x63, 0, 0},
    {"bne", Format::B, Kind::Branch, 0x63, 1, 0},
    {"blt", Format::B, Kind::Branch, 0x63, 4, 0},
    {"bge", Format::B, Kind::Branch, 0x63, 5, 0},
    {"bltu", Format::B, Kind::Branch, 0x63, 6, 0},
    {"bgeu", Format::B, Kind::Branch, 0x63, 7, 0},
    {"lb", Format::Load, Kind::Load, 0x03, 0, 0},
    {"lh", Format::Load, Kind::Load, 0x03, 1, 0},
    {"lw", Format::Load, Kind::Load, 0x03, 2, 0},
    {"lbu", Format::Load, Kind::Load, 0x03, 4, 0},
    {"lhu", Format::Load, Kind::Load, 0x03, 5, 0},
    {"sb", Format::S, Kind::Store, 0x23, 0, 0},
    {"sh", Format::S, Kind::Store, 0x23, 1, 0},
    {"sw", Format::S, Kind::Store, 0x23, 2, 0},
    {"addi", Format::I, Kind::Alu, 0x13, 0, 0},
    {"slti", Format::I, Kind::Alu, 0x13, 2, 0},
    {"sltiu", Format::I, Kind::Alu, 0x13, 3, 0},
    {"xori", Format::I, Kind::Alu, 0x13, 4, 0},
    {"ori", Format::I, Kind::Alu, 0x13, 6, 0},
    {"andi", Format::I, Kind::Alu, 0x13, 7, 0},
    {"slli", Format::Shift, Kind::Alu, 0x13, 1, 0x00},
    {"srli", Format::Shift, Kind::Alu, 0x13, 5, 0x00},
    {"srai", Format::Shift, Kind::Alu, 0x13, 5, 0x20},
    {"add", Format::R, Kind::Alu, 0x33, 0, 0x00},
    {"sub", Format::R, Kind::Alu, 0x33, 0, 0x20},
    {"sll", Format::R, Kind::Alu, 0x33, 1, 0x00},
    {"slt", Format::R, Kind::Alu, 0x33, 2, 0x00},
    {"sltu", Format::R, Kind::Alu, 0x33, 3, 0x00},
    {"xor", Format::R, Kind::Alu, 0x33, 4, 0x00},
    {"srl", Format::R, Kind::Alu, 0x33, 5, 0x00},
    {"sra", Format::R, Kind::Alu, 0x33, 5, 0x20},
    {"or", Format::R, Kind::Alu, 0x33, 6, 0x00},
    {"and", Format::R, Kind::Alu, 0x33, 7, 0x00},
    {"mul", Format::R, Kind::Alu, 0x33, 0, 0x01},
    {"mulh", Format::R, Kind::Alu, 0x33, 1, 0x01},
    {"mulhsu", Format::R, Kind::Alu, 0x33, 2, 0x01},
    {"mulhu", Format::R, Kind::Alu, 0x33, 3, 0x01},
    {"div", Format::R, Kind::Alu, 0x33, 4, 0x01},
    {"divu", Format::R, Kind::Alu, 0x33, 5, 0x01},
    {"rem", Format::R, Kind::Alu, 0x33, 6, 0x01},
    {"remu", Format::R, Kind::Alu, 0x33, 7, 0x01},
    {"fence", Format::None, Kind::Alu, 0x0F, 0, 0},
    {"ecall", Format::None, Kind::System, 0x73, 0, 0},
    {"ebreak", Format::None, Kind::System, 0x73, 0, 0},
    {"csrrw", Format::Csr, Kind::System, 0x73, 1, 0},
    {"csrrs", Format::Csr, Kind::System, 0x73, 2, 0},
    {"csrrc", Format::Csr, Kind::System, 0x73, 3, 0},
    {"csrrwi", Format::CsrI, Kind::System, 0x73, 5, 0},
    {"csrrsi", Format::CsrI, Kind::System, 0x73, 6, 0},
    {"csrrci", Format::CsrI, Kind::System, 0x73, 7, 0},
    {"mret", Format::None, Kind::System, 0x73, 0, 0},
    {"wfi", Format::None, Kind::System, 0x73, 0, 0},
};
static_assert(sizeof(kOps) / sizeof(kOps[0]) == static_cast<size_t>(Op::Count_), "kOps must match Op");

const char *const kAbi[32] = {"zero", "ra", "sp", "gp", "tp", "t0", "t1", "t2", "s0", "s1", "a0",
                              "a1",   "a2", "a3", "a4", "a5", "a6", "a7", "s2", "s3", "s4", "s5",
                              "s6",   "s7", "s8", "s9", "s10", "s11", "t3", "t4", "t5", "t6"};

int32_t signExtend(uint32_t v, unsigned bits) {
    uint32_t m = 1u << (bits - 1);
    v &= (bits == 32) ? 0xFFFFFFFFu : ((1u << bits) - 1);
    return static_cast<int32_t>((v ^ m) - m);
}

Op findOp(uint8_t opcode, uint8_t f3, uint8_t f7, bool useF7) {
    for (size_t i = 1; i < static_cast<size_t>(Op::Count_); i++) {
        const OpInfo &o = kOps[i];
        if (o.opcode == opcode && o.funct3 == f3 && (!useF7 || o.funct7 == f7)) return static_cast<Op>(i);
    }
    return Op::Illegal;
}

}  // namespace

const OpInfo &info(Op op) { return kOps[static_cast<size_t>(op)]; }

Op opFromName(const std::string &name) {
    for (size_t i = 1; i < static_cast<size_t>(Op::Count_); i++)
        if (name == kOps[i].name) return static_cast<Op>(i);
    return Op::Illegal;
}

Inst decode(uint32_t w) {
    Inst in;
    in.raw = w;
    const uint8_t opcode = w & 0x7F, f3 = (w >> 12) & 7, f7 = (w >> 25) & 0x7F;
    const uint8_t rd = (w >> 7) & 31, rs1 = (w >> 15) & 31, rs2 = (w >> 20) & 31;
    Op op = Op::Illegal;
    switch (opcode) {
        case 0x37: op = Op::Lui; break;
        case 0x17: op = Op::Auipc; break;
        case 0x6F: op = Op::Jal; break;
        case 0x67: op = f3 == 0 ? Op::Jalr : Op::Illegal; break;
        case 0x63:
        case 0x03:
        case 0x23: op = findOp(opcode, f3, 0, false); break;
        case 0x13:
            if (f3 == 1 || f3 == 5) {
                op = findOp(opcode, f3, f7, true);   // slli / srli / srai: funct7 must match exactly
            } else {
                op = findOp(opcode, f3, 0, false);
            }
            break;
        case 0x33: op = findOp(opcode, f3, f7, true); break;
        case 0x0F: op = (f3 == 0 || f3 == 1) ? Op::Fence : Op::Illegal; break;   // fence / fence.i: no-ops here
        case 0x73:
            if (w == 0x00000073u) op = Op::Ecall;
            else if (w == 0x00100073u) op = Op::Ebreak;
            else if (w == 0x30200073u) op = Op::Mret;
            else if (w == 0x10500073u) op = Op::Wfi;
            else if (f3 != 0 && f3 != 4) op = findOp(opcode, f3, 0, false);
            break;
        default: break;
    }
    in.op = op;
    if (op == Op::Illegal) return in;

    switch (info(op).format) {
        case Format::R: in.rd = rd; in.rs1 = rs1; in.rs2 = rs2; break;
        case Format::I:
        case Format::Load:
        case Format::Jalr: in.rd = rd; in.rs1 = rs1; in.imm = signExtend(w >> 20, 12); break;
        case Format::Shift: in.rd = rd; in.rs1 = rs1; in.imm = (w >> 20) & 31; break;
        case Format::S:
            in.rs1 = rs1; in.rs2 = rs2;
            in.imm = signExtend(((w >> 25) << 5) | ((w >> 7) & 31), 12);
            break;
        case Format::B:
            in.rs1 = rs1; in.rs2 = rs2;
            in.imm = signExtend(((w >> 31) << 12) | (((w >> 7) & 1) << 11) | (((w >> 25) & 0x3F) << 5) |
                                    (((w >> 8) & 0xF) << 1), 13);
            break;
        case Format::U: in.rd = rd; in.imm = static_cast<int32_t>(w & 0xFFFFF000u); break;
        case Format::J:
            in.rd = rd;
            in.imm = signExtend(((w >> 31) << 20) | (((w >> 12) & 0xFF) << 12) | (((w >> 20) & 1) << 11) |
                                    (((w >> 21) & 0x3FF) << 1), 21);
            break;
        case Format::Csr:
        case Format::CsrI: in.rd = rd; in.rs1 = rs1; in.imm = static_cast<int32_t>(w >> 20); break;
        case Format::None: break;
    }
    return in;
}

bool readsRs1(Op op) {
    switch (info(op).format) {
        case Format::R: case Format::I: case Format::Shift: case Format::Load:
        case Format::S: case Format::B: case Format::Jalr: case Format::Csr: return true;
        default: return false;
    }
}

bool readsRs2(Op op) {
    Format f = info(op).format;
    return f == Format::R || f == Format::S || f == Format::B;
}

bool writesRd(Op op) {
    switch (info(op).format) {
        case Format::R: case Format::I: case Format::Shift: case Format::Load:
        case Format::U: case Format::J: case Format::Jalr: case Format::Csr: case Format::CsrI: return true;
        default: return false;
    }
}

Control control(Op op) {
    Control c;
    const Kind k = kindOf(op);
    c.regWrite = writesRd(op);
    switch (info(op).format) {
        case Format::I: case Format::Shift: case Format::Load: case Format::S: c.srcB = SrcB::Imm; break;
        default: break;
    }
    switch (op) {
        case Op::Add: case Op::Addi: c.aluOp = "ADD"; break;
        case Op::Sub: c.aluOp = "SUB"; break;
        case Op::Sll: case Op::Slli: c.aluOp = "SLL"; break;
        case Op::Slt: case Op::Slti: c.aluOp = "SLT"; break;
        case Op::Sltu: case Op::Sltiu: c.aluOp = "SLTU"; break;
        case Op::Xor: case Op::Xori: c.aluOp = "XOR"; break;
        case Op::Srl: case Op::Srli: c.aluOp = "SRL"; break;
        case Op::Sra: case Op::Srai: c.aluOp = "SRA"; break;
        case Op::Or: case Op::Ori: c.aluOp = "OR"; break;
        case Op::And: case Op::Andi: c.aluOp = "AND"; break;
        case Op::Mul: c.aluOp = "MUL"; break;
        case Op::Mulh: c.aluOp = "MULH"; break;
        case Op::Mulhsu: c.aluOp = "MULHSU"; break;
        case Op::Mulhu: c.aluOp = "MULHU"; break;
        case Op::Div: c.aluOp = "DIV"; break;
        case Op::Divu: c.aluOp = "DIVU"; break;
        case Op::Rem: c.aluOp = "REM"; break;
        case Op::Remu: c.aluOp = "REMU"; break;
        case Op::Beq: case Op::Bne: c.aluOp = "SUB"; break;
        case Op::Blt: case Op::Bge: c.aluOp = "SLT"; break;
        case Op::Bltu: case Op::Bgeu: c.aluOp = "SLTU"; break;
        case Op::Lui: c.aluOp = "ADD"; c.srcA = SrcA::Zero; c.srcB = SrcB::Imm; break;
        case Op::Auipc: c.aluOp = "ADD"; c.srcA = SrcA::Pc; c.srcB = SrcB::Imm; break;
        case Op::Jalr: c.aluOp = "ADD"; c.srcB = SrcB::Imm; break;
        default: break;
    }
    if (k == Kind::Load) { c.aluOp = "ADD"; c.memRead = true; c.result = ResultSrc::Mem; }
    if (k == Kind::Store) { c.aluOp = "ADD"; c.memWrite = true; }
    if (k == Kind::Branch) c.branch = true;
    if (k == Kind::Jump) { c.jump = true; c.result = ResultSrc::PcPlus4; }
    if (info(op).format == Format::Csr || info(op).format == Format::CsrI) c.result = ResultSrc::Csr;
    return c;
}

const char *srcAName(SrcA s) { return s == SrcA::Rs1 ? "rs1" : s == SrcA::Pc ? "pc" : "zero"; }
const char *srcBName(SrcB s) { return s == SrcB::Rs2 ? "rs2" : "imm"; }
const char *resultSrcName(ResultSrc r) {
    return r == ResultSrc::Alu ? "alu" : r == ResultSrc::Mem ? "mem" : r == ResultSrc::Csr ? "csr" : "pc+4";
}

uint32_t aluOutput(const Inst &in, uint32_t pc, uint32_t a, uint32_t b) {
    switch (in.op) {
        case Op::Beq: case Op::Bne: return a - b;
        case Op::Blt: case Op::Bge: return static_cast<int32_t>(a) < static_cast<int32_t>(b);
        case Op::Bltu: case Op::Bgeu: return a < b;
        case Op::Jalr: return a + static_cast<uint32_t>(in.imm);
        case Op::Jal: case Op::Fence: case Op::Ecall: case Op::Ebreak: case Op::Illegal: return 0;
        case Op::Csrrw: case Op::Csrrs: case Op::Csrrc: case Op::Csrrwi: case Op::Csrrsi: case Op::Csrrci:
        case Op::Mret: case Op::Wfi: return 0;
        default: {
            ExecResult r = execute(in, pc, a, b);
            return kindOf(in.op) == Kind::Load || kindOf(in.op) == Kind::Store ? r.addr : r.value;
        }
    }
}

unsigned accessSize(Op op) {
    switch (op) {
        case Op::Lb: case Op::Lbu: case Op::Sb: return 1;
        case Op::Lh: case Op::Lhu: case Op::Sh: return 2;
        case Op::Lw: case Op::Sw: return 4;
        default: return 0;
    }
}

uint32_t extendLoad(Op op, uint32_t raw) {
    switch (op) {
        case Op::Lb: return static_cast<uint32_t>(static_cast<int32_t>(static_cast<int8_t>(raw)));
        case Op::Lh: return static_cast<uint32_t>(static_cast<int32_t>(static_cast<int16_t>(raw)));
        case Op::Lbu: return raw & 0xFF;
        case Op::Lhu: return raw & 0xFFFF;
        default: return raw;
    }
}

ExecResult execute(const Inst &in, uint32_t pc, uint32_t a, uint32_t b) {
    ExecResult r;
    r.nextPc = pc + 4;
    const uint32_t imm = static_cast<uint32_t>(in.imm);
    const int32_t sa = static_cast<int32_t>(a), sb = static_cast<int32_t>(b);
    switch (in.op) {
        case Op::Lui: r.value = imm; break;
        case Op::Auipc: r.value = pc + imm; break;
        case Op::Jal: r.value = pc + 4; r.nextPc = pc + imm; r.taken = true; break;
        case Op::Jalr: r.value = pc + 4; r.nextPc = (a + imm) & ~1u; r.taken = true; break;
        case Op::Beq: r.taken = a == b; break;
        case Op::Bne: r.taken = a != b; break;
        case Op::Blt: r.taken = sa < sb; break;
        case Op::Bge: r.taken = sa >= sb; break;
        case Op::Bltu: r.taken = a < b; break;
        case Op::Bgeu: r.taken = a >= b; break;
        case Op::Lb: case Op::Lh: case Op::Lw: case Op::Lbu: case Op::Lhu:
        case Op::Sb: case Op::Sh: case Op::Sw: r.addr = a + imm; r.value = r.addr; break;
        case Op::Addi: r.value = a + imm; break;
        case Op::Slti: r.value = sa < in.imm; break;
        case Op::Sltiu: r.value = a < imm; break;
        case Op::Xori: r.value = a ^ imm; break;
        case Op::Ori: r.value = a | imm; break;
        case Op::Andi: r.value = a & imm; break;
        case Op::Slli: r.value = a << (imm & 31); break;
        case Op::Srli: r.value = a >> (imm & 31); break;
        case Op::Srai: r.value = static_cast<uint32_t>(sa >> (imm & 31)); break;
        case Op::Add: r.value = a + b; break;
        case Op::Sub: r.value = a - b; break;
        case Op::Sll: r.value = a << (b & 31); break;
        case Op::Slt: r.value = sa < sb; break;
        case Op::Sltu: r.value = a < b; break;
        case Op::Xor: r.value = a ^ b; break;
        case Op::Srl: r.value = a >> (b & 31); break;
        case Op::Sra: r.value = static_cast<uint32_t>(sa >> (b & 31)); break;
        case Op::Or: r.value = a | b; break;
        case Op::And: r.value = a & b; break;
        case Op::Mul: r.value = a * b; break;
        case Op::Mulh: r.value = static_cast<uint32_t>((static_cast<int64_t>(sa) * sb) >> 32); break;
        case Op::Mulhsu: r.value = static_cast<uint32_t>((static_cast<int64_t>(sa) * static_cast<int64_t>(b)) >> 32); break;
        case Op::Mulhu: r.value = static_cast<uint32_t>((static_cast<uint64_t>(a) * b) >> 32); break;
        // Division never traps in RISC-V: x/0 = -1 (all ones), x%0 = x, INT_MIN/-1 = INT_MIN, INT_MIN%-1 = 0.
        case Op::Div:
            r.value = b == 0 ? 0xFFFFFFFFu
                    : (a == 0x80000000u && sb == -1) ? a : static_cast<uint32_t>(sa / sb);
            break;
        case Op::Divu: r.value = b == 0 ? 0xFFFFFFFFu : a / b; break;
        case Op::Rem:
            r.value = b == 0 ? a : (a == 0x80000000u && sb == -1) ? 0 : static_cast<uint32_t>(sa % sb);
            break;
        case Op::Remu: r.value = b == 0 ? a : a % b; break;
        case Op::Fence: case Op::Ecall: case Op::Ebreak: case Op::Illegal: case Op::Count_: break;
        // CSR instructions, mret and wfi read and write machine state, so the machine runs them (in MEM).
        case Op::Csrrw: case Op::Csrrs: case Op::Csrrc: case Op::Csrrwi: case Op::Csrrsi: case Op::Csrrci:
        case Op::Mret: case Op::Wfi: break;
    }
    if (info(in.op).kind == Kind::Branch && r.taken) r.nextPc = pc + imm;
    return r;
}

uint32_t encode(Op op, unsigned rd, unsigned rs1, unsigned rs2, int32_t imm) {
    const OpInfo &o = info(op);
    const uint32_t u = static_cast<uint32_t>(imm);
    rd &= 31; rs1 &= 31; rs2 &= 31;
    const uint32_t base = o.opcode | (static_cast<uint32_t>(o.funct3) << 12);
    switch (o.format) {
        case Format::R: return base | (rd << 7) | (rs1 << 15) | (rs2 << 20) | (static_cast<uint32_t>(o.funct7) << 25);
        case Format::I:
        case Format::Load:
        case Format::Jalr: return base | (rd << 7) | (rs1 << 15) | ((u & 0xFFF) << 20);
        case Format::Shift: return base | (rd << 7) | (rs1 << 15) | ((u & 31) << 20) | (static_cast<uint32_t>(o.funct7) << 25);
        case Format::S: return base | ((u & 31) << 7) | (rs1 << 15) | (rs2 << 20) | (((u >> 5) & 0x7F) << 25);
        case Format::B:
            return base | (((u >> 11) & 1) << 7) | (((u >> 1) & 0xF) << 8) | (rs1 << 15) | (rs2 << 20) |
                   (((u >> 5) & 0x3F) << 25) | (((u >> 12) & 1) << 31);
        case Format::U: return o.opcode | (rd << 7) | (u & 0xFFFFF000u);
        case Format::J:
            return o.opcode | (rd << 7) | (((u >> 12) & 0xFF) << 12) | (((u >> 11) & 1) << 20) |
                   (((u >> 1) & 0x3FF) << 21) | (((u >> 20) & 1) << 31);
        case Format::Csr:
        case Format::CsrI: return base | (rd << 7) | (rs1 << 15) | ((u & 0xFFF) << 20);
        case Format::None:
            if (op == Op::Ecall) return 0x00000073u;
            if (op == Op::Ebreak) return 0x00100073u;
            if (op == Op::Fence) return 0x0FF0000Fu;   // fence iorw, iorw
            if (op == Op::Mret) return 0x30200073u;
            if (op == Op::Wfi) return 0x10500073u;
            return 0;
    }
    return 0;
}

bool immFits(Op op, int64_t imm) {
    switch (info(op).format) {
        case Format::I: case Format::Load: case Format::Jalr: case Format::S: return imm >= -2048 && imm <= 2047;
        case Format::Shift: return imm >= 0 && imm <= 31;
        case Format::B: return imm >= -4096 && imm <= 4094 && (imm & 1) == 0;
        case Format::J: return imm >= -(1 << 20) && imm <= (1 << 20) - 2 && (imm & 1) == 0;
        case Format::U: return (imm & 0xFFF) == 0 && imm >= -(1ll << 31) && imm <= 0xFFFFF000ll;
        case Format::Csr: case Format::CsrI: return imm >= 0 && imm <= 0xFFF;
        default: return true;
    }
}

namespace {
const struct { const char *name; unsigned number; } kCsrs[] = {
    {"satp", csr::SATP},
    {"mstatus", csr::MSTATUS}, {"misa", csr::MISA}, {"mie", csr::MIE}, {"mtvec", csr::MTVEC},
    {"mscratch", csr::MSCRATCH}, {"mepc", csr::MEPC}, {"mcause", csr::MCAUSE}, {"mtval", csr::MTVAL}, {"mip", csr::MIP},
    {"mcycle", csr::MCYCLE}, {"minstret", csr::MINSTRET}, {"mcycleh", csr::MCYCLEH}, {"minstreth", csr::MINSTRETH},
    {"cycle", csr::CYCLE}, {"time", csr::TIME}, {"instret", csr::INSTRET},
    {"cycleh", csr::CYCLEH}, {"timeh", csr::TIMEH}, {"instreth", csr::INSTRETH},
    {"mvendorid", csr::MVENDORID}, {"marchid", csr::MARCHID}, {"mimpid", csr::MIMPID}, {"mhartid", csr::MHARTID},
};
}

std::string csrName(unsigned number) {
    for (const auto &c : kCsrs)
        if (c.number == number) return c.name;
    char buf[16];
    std::snprintf(buf, sizeof buf, "0x%x", number & 0xFFF);
    return buf;
}

int csrNumber(const std::string &name) {
    for (const auto &c : kCsrs)
        if (name == c.name) return static_cast<int>(c.number);
    return -1;
}

std::string regName(unsigned r, bool abi) {
    r &= 31;
    if (abi) return kAbi[r];
    return "x" + std::to_string(r);
}

std::string disassemble(const Inst &in, uint32_t pc, bool abi) {
    const OpInfo &o = info(in.op);
    auto R = [&](unsigned r) { return regName(r, abi); };
    char buf[96];
    switch (o.format) {
        case Format::R: return std::string(o.name) + " " + R(in.rd) + ", " + R(in.rs1) + ", " + R(in.rs2);
        case Format::I:
        case Format::Shift: return std::string(o.name) + " " + R(in.rd) + ", " + R(in.rs1) + ", " + std::to_string(in.imm);
        case Format::Load:
        case Format::Jalr: return std::string(o.name) + " " + R(in.rd) + ", " + std::to_string(in.imm) + "(" + R(in.rs1) + ")";
        case Format::S: return std::string(o.name) + " " + R(in.rs2) + ", " + std::to_string(in.imm) + "(" + R(in.rs1) + ")";
        case Format::B:
            std::snprintf(buf, sizeof buf, "%s %s, %s, 0x%x", o.name, R(in.rs1).c_str(), R(in.rs2).c_str(),
                          static_cast<unsigned>(pc + static_cast<uint32_t>(in.imm)));
            return buf;
        case Format::U:
            std::snprintf(buf, sizeof buf, "%s %s, 0x%x", o.name, R(in.rd).c_str(), static_cast<unsigned>(in.imm) >> 12);
            return buf;
        case Format::J:
            std::snprintf(buf, sizeof buf, "%s %s, 0x%x", o.name, R(in.rd).c_str(),
                          static_cast<unsigned>(pc + static_cast<uint32_t>(in.imm)));
            return buf;
        case Format::Csr:
            return std::string(o.name) + " " + R(in.rd) + ", " + csrName(static_cast<unsigned>(in.imm)) + ", " + R(in.rs1);
        case Format::CsrI:
            return std::string(o.name) + " " + R(in.rd) + ", " + csrName(static_cast<unsigned>(in.imm)) + ", " + std::to_string(in.rs1);
        case Format::None:
            if (in.op == Op::Illegal) {
                std::snprintf(buf, sizeof buf, ".word 0x%08x", static_cast<unsigned>(in.raw));
                return buf;
            }
            return o.name;
    }
    return o.name;
}

}  // namespace rv
