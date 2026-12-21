# Page thrashing: sweeps an 8-page array four times with only 4 frames of 256 bytes.
# The sweep is larger than memory, so LRU and FIFO evict every page
# just before it is needed again. Optimal keeps some pages resident:
# switch the policy in Settings, or add frames, and compare the page faults.
.data
array:  .space 2048             # 8 pages of 256 bytes
.text
        la   s0, array
        li   s1, 4              # passes
pass:
        mv   t0, s0
        li   t1, 32             # one word every 64 bytes: 4 touches per page
touch:
        lw   t2, 0(t0)
        addi t2, t2, 1
        sw   t2, 0(t0)
        addi t0, t0, 64
        addi t1, t1, -1
        bnez t1, touch
        addi s1, s1, -1
        bnez s1, pass
        lw   a0, 0(s0)          # 4: each word was incremented once per pass
        li   a7, 1              # print_int
        ecall
