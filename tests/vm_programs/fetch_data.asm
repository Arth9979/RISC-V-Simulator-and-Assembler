# Jumping into the data segment: it is readable and writable but not executable.
# KILLED protection violation
# EXPECT x8=7
.data
w: .word 0
.text
addi s0, zero, 7
lui t0, 0x10000
jalr zero, 0(t0)
addi s0, zero, 9
