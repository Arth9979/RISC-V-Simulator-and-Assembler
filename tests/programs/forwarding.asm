# Every producer->consumer distance and path through the forwarding unit.
# EXPECT x3=14 x4=21 x5=35 x6=42 x7=49 x8=7 x9=42 x11=6 x15=0 x16=1
# EXPECT x21=1 x22=9 x24=77 x25=7
# EXPECT mem[0x10000008]=7 mem[0x1000000c]=42 mem[0x10000010]=6 mem[0x10000014]=7
.data
v: .word 42
w: .word 7
.text
lui x1, 0x10000
addi x2, x0, 7
add x3, x2, x2        # producer one ahead
add x4, x2, x3        # one ahead (x3) and three ahead (x2)
add x5, x3, x4        # two ahead (x3) and one ahead (x4)
lw x6, 0(x1)
add x7, x6, x2        # load-use
lw x8, 4(x1)
sw x8, 8(x1)          # store data straight from a load
lw x9, 0(x1)
addi x10, x0, 3
sw x9, 12(x1)         # store data from a load two ahead
add x11, x10, x10
sw x11, 16(x1)        # store data one ahead
addi x12, x1, 20
sw x2, 0(x12)         # store base one ahead
addi x13, x0, 5
addi x14, x0, 5
beq x13, x14, ok      # branch operands one and two ahead
addi x15, x0, 99      # wrong path
ok:
addi x16, x0, 1
addi x0, x0, 5        # writes to x0 must never forward
add x25, x0, x2
jal x20, fn
addi x21, x0, 1       # runs after the return
jal x0, end
fn:
addi x22, x0, 9
addi x23, x20, 0
jalr x0, x23, 0       # jump base one ahead
end:
addi x24, x0, 77
