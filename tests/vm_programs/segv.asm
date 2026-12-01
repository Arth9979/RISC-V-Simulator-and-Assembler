# KILLED invalid address
# EXPECT x8=77
.text
addi s0, zero, 77
lui t0, 0x500             # 0x00500000 is not mapped
lw t1, 0(t0)
addi s0, zero, 99         # never runs
addi a7, zero, 10
ecall
