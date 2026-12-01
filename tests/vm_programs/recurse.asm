# Deep recursion: sum(n) = n + sum(n-1), n = 150. Needs about 2.4 KB of stack.
# EXPECT x10=11325
.text
addi a0, zero, 150
jal ra, sum
addi a7, zero, 10
ecall
sum:
addi sp, sp, -16
sw ra, 12(sp)
sw a0, 8(sp)
beq a0, zero, base
addi a0, a0, -1
jal ra, sum
lw t0, 8(sp)
add a0, a0, t0
base:
lw ra, 12(sp)
addi sp, sp, 16
jalr zero, 0(ra)
