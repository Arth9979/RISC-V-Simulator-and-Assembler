# Pseudo-instructions, data labels, .equ and %hi/%lo.
# EXPECT x10=5 x11=0xfffff7ff x12=0x12345678 x13=5 x14=-6 x15=-5 x16=1 x17=1 x18=1 x19=0
# EXPECT x5=0x10000000 x6=-20 x7=5 x20=0 x21=0 x22=0 x23=7 x24=8 x25=9 x26=104 x27=105
# EXPECT mem[0x10000004]=-20
.data
v:   .word 10, -20
msg: .string "hi"
.equ COUNT, 5
.text
li a0, COUNT
li a1, -2049            # needs lui + addi
li a2, 0x12345678
mv a3, a0
not a4, a0
neg a5, a0
seqz a6, zero
snez a7, a0
sltz s2, a5
sgtz s3, a5
la t0, v
lw t1, 4(t0)
li t2, 0
loop: addi t2, t2, 1
blt t2, a0, loop
beqz zero, skip
li s4, 1                # skipped
skip:
bnez a0, skip2
li s5, 1                # skipped
skip2:
bgt a0, a5, gt
li s6, 1                # skipped
gt:
ble a0, a5, nope
li s7, 7
nope:
call f
li s8, 8
j out
f: li s9, 9
ret
out:
lbu s10, %lo(msg)(t0)
lui s11, %hi(msg)
lbu s11, %lo(msg)+1(s11)
