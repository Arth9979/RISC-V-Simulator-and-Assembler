# The data segment is not a multiple of 4 bytes: the trailing bytes must still be loaded.
# EXPECT x5=1 x6=5 x7=6 x8=0x0403 x9=0xffffff80
.data
b: .byte 1, 2, 3, 4, 5, 6
h: .byte 0x80
.text
lui x1, 0x10000
lb x5, 0(x1)
lb x6, 4(x1)
lb x7, 5(x1)
lh x8, 2(x1)
lb x9, 6(x1)
