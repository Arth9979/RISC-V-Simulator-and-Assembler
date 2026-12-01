# Process B: counts a private word up from 5000; exit code = final value (5300).
.data
v: .word 5000
.text
lui s0, 0x10000
addi s1, zero, 0
addi s2, zero, 300
loop:
lw t0, 0(s0)
addi t0, t0, 1
sw t0, 0(s0)
addi s1, s1, 1
blt s1, s2, loop
lw a0, 0(s0)
addi a7, zero, 17         # exit2(a0)
ecall
