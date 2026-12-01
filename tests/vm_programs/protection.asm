# KILLED protection violation
# EXPECT x8=5
.text
addi s0, zero, 5
sw zero, 0(zero)          # the code segment is read-only
addi s0, zero, 6
