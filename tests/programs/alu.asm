# EXPECT x1=12 x2=5 x3=17 x4=7 x5=4 x6=13 x7=9 x8=384 x9=0
# EXPECT x10=-16 x11=-1 x12=0x07ffffff x13=1 x14=0 x15=60 x16=-3 x17=-1
# EXPECT x18=8 x19=15 x20=-1 x21=0x12345000 x22=4180
.text
addi x1, x0, 12
addi x2, x0, 5
add x3, x1, x2
sub x4, x1, x2
and x5, x1, x2
or x6, x1, x2
xor x7, x1, x2
sll x8, x1, x2
srl x9, x1, x2
addi x10, x0, -16
sra x11, x10, x2
srl x12, x10, x2
slt x13, x10, x1
slt x14, x1, x10
mul x15, x1, x2
div x16, x10, x2
rem x17, x10, x2
andi x18, x1, 10
ori x19, x1, 3
addi x20, x0, -1
lui x21, 0x12345
auipc x22, 1
