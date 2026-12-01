# EXPECT x1=55 x2=11 x4=30 x5=0 x6=0 x7=2 x8=4 x9=1 x10=-1 x11=0 x12=0 x13=1 x14=1
.text
addi x1, x0, 0
addi x2, x0, 1
addi x3, x0, 11
loop:
add x1, x1, x2
addi x2, x2, 1
blt x2, x3, loop      # backward branch
addi x4, x0, 0
addi x5, x0, 3
l2: beq x5, x0, done2 # label and instruction on one line
addi x4, x4, 10
addi x5, x5, -1
jal x0, l2
done2:
addi x9, x0, 1        # a colon in a comment must not make a label: a:b
bge x1, x4, big
addi x6, x0, 1
big:
bne x1, x1, bad
addi x7, x0, 2
jal x0, fin
bad:
addi x7, x0, 3
fin:
addi x8, x0, 4
addi x10, x0, -1      # signed comparisons: -1 < 0
blt x10, x0, neg1
addi x11, x0, 1       # wrong path
neg1:
bge x0, x10, neg2
addi x12, x0, 1       # wrong path
neg2:
addi x13, x0, 1
addi x14, x0, 1
