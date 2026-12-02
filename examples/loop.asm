# A load-use loop: the program running on the website's front page.
.data
n:      .word 3
.text
        la   s0, n
loop:   lw   t0, 0(s0)          # load the counter
        add  t1, t0, t0         # load-use: one stall, then MEM/WB -> EX
        addi t0, t0, -1         # t0 forwarded from MEM/WB
        sw   t0, 0(s0)          # store data forwarded from EX/MEM
        bnez t0, loop           # taken twice, then falls through
