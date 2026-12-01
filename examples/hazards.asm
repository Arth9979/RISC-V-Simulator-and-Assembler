# Pipeline hazards, one at a time. Step through it with and without forwarding.
.data
value:  .word 42
.text
        la   s0, value
        # 1. RAW hazards resolved by forwarding (EX/MEM -> EX, then MEM/WB -> EX)
        addi t0, zero, 5
        add  t1, t0, t0         # needs t0 from the instruction just before
        add  t2, t1, t0         # needs t1 (one ahead) and t0 (two ahead)
        # 2. load-use: one stall even with forwarding
        lw   t3, 0(s0)
        add  t4, t3, t3
        # 3. store of a loaded value: no stall (MEM/WB -> MEM forwarding)
        lw   t5, 0(s0)
        sw   t5, 0(s0)
        # 4. a taken branch: mispredicted the first time (2 cycles lost)
        beq  zero, zero, skip
        addi t6, zero, 1        # wrong path: squashed
skip:
        addi t6, zero, 2
