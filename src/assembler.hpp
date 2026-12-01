// Two-pass RV32IM assembler.
//
// Accepted syntax (GNU-as compatible where it matters):
//   labels         name:            (several per line allowed, may precede a statement)
//   comments       # ...
//   sections       .text  .data  .section .text|.data
//   data           .byte .half/.short .word/.long .dword .ascii .asciz/.asciiz/.string .space/.zero
//                  .align N (2^N bytes)  .p2align N  .balign N
//   constants      .equ/.set NAME, EXPR       ignored: .globl .global .type .size .file .option
//   operands       registers x0-x31, ABI names, fp; immediates in decimal, 0x, 0b, 'c'; symbols;
//                  sums/differences (sym+4); %hi(expr), %lo(expr); memory as imm(reg) or (reg)
//   pseudo-ops     nop li la mv not neg seqz snez sltz sgtz beqz bnez blez bgez bltz bgtz
//                  bgt ble bgtu bleu j jr ret call tail; jal/jalr with omitted operands
#pragma once

#include <string>
#include <vector>

#include "program.hpp"

namespace rv {

struct Diagnostic {
    int line = 0;
    std::string message;
};

struct AssembleResult {
    Program program;
    std::vector<Diagnostic> errors;
    bool ok() const { return errors.empty(); }
};

AssembleResult assemble(const std::string &source, const std::string &filename = "<input>");

// "file:line: error: message" lines.
std::string formatDiagnostics(const std::vector<Diagnostic> &errors, const std::string &filename);

}  // namespace rv
