# Cache locality: sums a 16x16 matrix of words twice,
# row by row and then column by column.
# Row order uses every word of a 16-byte block before moving on (1 miss per 4 loads);
# column order jumps 64 bytes each time: a 256-byte cache holds only 4 rows,
# so every load misses. Watch the Cache page, then try a 1 KiB data cache
# in Settings: the whole matrix fits and the column loop hits too.
.data
matrix: .space 1024             # 16 rows x 16 words
.text
        la   s0, matrix
        li   s1, 16             # n
# fill: matrix[i][j] = i + j
        li   t0, 0
fill_i: li   t1, 0
fill_j: slli t2, t0, 4
        add  t2, t2, t1
        slli t2, t2, 2
        add  t2, s0, t2
        add  t3, t0, t1
        sw   t3, 0(t2)
        addi t1, t1, 1
        blt  t1, s1, fill_j
        addi t0, t0, 1
        blt  t0, s1, fill_i
# row order
        li   a0, 0
        li   t0, 0
row_i:  li   t1, 0
row_j:  slli t2, t0, 4
        add  t2, t2, t1
        slli t2, t2, 2
        add  t2, s0, t2
        lw   t3, 0(t2)
        add  a0, a0, t3
        addi t1, t1, 1
        blt  t1, s1, row_j
        addi t0, t0, 1
        blt  t0, s1, row_i
# column order
        li   a1, 0
        li   t1, 0
col_j:  li   t0, 0
col_i:  slli t2, t0, 4
        add  t2, t2, t1
        slli t2, t2, 2
        add  t2, s0, t2
        lw   t3, 0(t2)
        add  a1, a1, t3
        addi t0, t0, 1
        blt  t0, s1, col_i
        addi t1, t1, 1
        blt  t1, s1, col_j
        li   a7, 1              # print_int(a0): 3840, the same both ways
        ecall
