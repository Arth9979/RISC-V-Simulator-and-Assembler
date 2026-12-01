# KILLED invalid address
# EXPECT x8=7
.text
addi s0, zero, 7
lui t0, 0x400             # 0x00400000: nothing mapped there
jalr zero, 0(t0)
addi s0, zero, 9
