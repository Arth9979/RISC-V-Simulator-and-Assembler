// RV32IM instruction set: the single definition of every instruction's encoding and semantics.
// The assembler encodes with it, both CPU models decode and execute with it, and the disassembler
// prints with it, so they cannot disagree about what an instruction means.
#pragma once

#include <cstdint>
#include <string>

namespace rv {

enum class Op : uint8_t {
    Illegal,
    Lui, Auipc, Jal, Jalr,
    Beq, Bne, Blt, Bge, Bltu, Bgeu,
    Lb, Lh, Lw, Lbu, Lhu,
    Sb, Sh, Sw,
    Addi, Slti, Sltiu, Xori, Ori, Andi, Slli, Srli, Srai,
    Add, Sub, Sll, Slt, Sltu, Xor, Srl, Sra, Or, And,
    Mul, Mulh, Mulhsu, Mulhu, Div, Divu, Rem, Remu,
    Fence, Ecall, Ebreak,
    Count_
};

// Operand layout, as written in assembly and as encoded.
enum class Format : uint8_t {
    R,       // op rd, rs1, rs2
    I,       // op rd, rs1, imm12
    Shift,   // op rd, rs1, shamt
    Load,    // op rd, imm(rs1)
    S,       // op rs2, imm(rs1)
    B,       // op rs1, rs2, target
    U,       // op rd, imm20
    J,       // op rd, target
    Jalr,    // jalr rd, imm(rs1)
    None,    // ecall, ebreak, fence
};

// What an instruction does, for statistics and for the pipeline's control logic.
enum class Kind : uint8_t { Alu, Load, Store, Branch, Jump, System, Illegal };

struct OpInfo {
    const char *name;
    Format format;
    Kind kind;
    uint8_t opcode;
    uint8_t funct3;
    uint8_t funct7;
};

const OpInfo &info(Op op);
inline const char *mnemonic(Op op) { return info(op).name; }
Op opFromName(const std::string &name);  // Op::Illegal if unknown

struct Inst {
    Op op = Op::Illegal;
    uint8_t rd = 0, rs1 = 0, rs2 = 0;
    int32_t imm = 0;     // sign-extended; for U-type already shifted left by 12
    uint32_t raw = 0;
};

Inst decode(uint32_t word);

bool readsRs1(Op op);
bool readsRs2(Op op);
bool writesRd(Op op);
inline Kind kindOf(Op op) { return info(op).kind; }

// Width in bytes of a load or store (0 for anything else) and whether a load sign-extends.
unsigned accessSize(Op op);
uint32_t extendLoad(Op op, uint32_t raw);

// Result of the execute stage. For loads and stores `addr` is the effective address; `value` is the
// ALU result, the link address of a jump, or the upper immediate.
struct ExecResult {
    uint32_t value = 0;
    uint32_t addr = 0;
    uint32_t nextPc = 0;    // address of the next instruction in program order
    bool taken = false;     // conditional branch outcome (always true for jumps)
};

// rs1v / rs2v are the operand register values.
ExecResult execute(const Inst &in, uint32_t pc, uint32_t rs1v, uint32_t rs2v);

// Encode an instruction; operands that the format does not use are ignored. The caller checks ranges
// (see immFits) - out-of-range immediates are silently truncated here.
uint32_t encode(Op op, unsigned rd, unsigned rs1, unsigned rs2, int32_t imm);
bool immFits(Op op, int64_t imm);   // the immediate is representable (and aligned, for branches / jumps)

// Disassembly in assembler syntax. Branch and jump targets are printed as absolute addresses when
// `pc` is given, which this assembler accepts back.
std::string disassemble(const Inst &in, uint32_t pc, bool abiNames = false);
std::string regName(unsigned r, bool abiNames = false);

}  // namespace rv
