# Corner cases defined by the RISC-V spec: division by zero and signed overflow must not trap.
# EXPECT x1=0x80000000 x2=-1 x3=0x80000000 x4=0 x5=-1 x6=7 x7=0 x8=-7 x9=-3 x10=-1 x11=1
.text
lui x1, 0x80000
addi x2, x0, -1
div x3, x1, x2
rem x4, x1, x2
div x5, x1, x0
rem x6, x6, x0
addi x6, x0, 7
rem x6, x6, x0
div x7, x0, x2
addi x8, x0, -7
addi x12, x0, 2
div x9, x8, x12
rem x10, x8, x12
slt x11, x1, x2
