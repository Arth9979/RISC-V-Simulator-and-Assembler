// The register file, as a panel beside every view (toggled from the toolbar or with Alt+R).
// Before the first step nothing is loaded yet, so it shows the reset state every process starts from.
import { useEffect, useRef, type ReactNode } from 'react'
import { PanelRightClose } from 'lucide-react'
import { ABI, formatWord, hex, type Radix } from '../format'
import type { Region } from '../sim/types'
import { cn, IconButton, Kbd, Segmented, Tip } from '../ui/primitives'

// The state of a new process (src/vmm.hpp: CODE_BASE, INITIAL_SP): pc at the start of the code, sp just
// below the top of the stack, every other register zero.
const RESET_PC = 0x00000000
const RESET_REGISTERS = Array.from({ length: 32 }, (_, r) => (r === 2 ? 0x7fffffdc : 0))

interface Props {
  registers: number[] | null    // null: not loaded yet (the reset state is shown)
  pc: number | null
  radix: Radix
  onRadix: (r: Radix) => void
  cycle: number
  regions: Region[]
  onShowAddress: (addr: number) => void
  onClose: () => void
  picker?: ReactNode            // which process's registers (when there are several)
}

export function RegistersPanel({ registers, pc, radix, onRadix, cycle, regions, onShowAddress, onClose, picker }: Props) {
  const initial = registers === null
  return (
    <section aria-label="Registers" className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-line bg-surface">
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line pr-1 pl-3">
        <h3 className="text-xs font-medium text-fg-2">Registers</h3>
        <div className="ml-auto flex min-w-0 items-center gap-1.5">
          <Segmented label="Register format" value={radix} onChange={onRadix}
                     options={[{ value: 'hex', label: 'Hex' }, { value: 'dec', label: 'Signed' }, { value: 'udec', label: 'Unsigned' }]} />
          <IconButton icon={PanelRightClose} label="Hide registers" tip={<>Hide registers <Kbd>Alt+R</Kbd></>} onClick={onClose} />
        </div>
      </header>
      {picker && <div className="flex shrink-0 items-center border-b border-line-subtle px-3 py-1.5 [&>select]:w-full [&>select]:max-w-none">{picker}</div>}
      {initial && <p className="shrink-0 border-b border-line-subtle px-3 py-1.5 text-2xs text-fg-2">Initial values. The program loads on the first step.</p>}
      <div className="min-h-0 flex-1 overflow-auto">
        <Registers registers={registers ?? RESET_REGISTERS} pc={pc ?? RESET_PC} radix={radix} cycle={cycle}
                   regions={initial ? [] : regions} onShowAddress={onShowAddress} />
      </div>
    </section>
  )
}

function usePrevious<T>(value: T) {
  const ref = useRef<T | undefined>(undefined)
  const prev = ref.current
  useEffect(() => {
    ref.current = value
  }, [value])
  return prev
}

function Registers({ registers, pc, radix, cycle, regions, onShowAddress }:
  { registers: number[]; pc: number; radix: Radix; cycle: number; regions: Region[]; onShowAddress: (a: number) => void }) {
  const prev = usePrevious(registers)
  const isAddress = (v: number) => v !== 0 && regions.some((r) => v >= r.start && v < Math.max(r.end, r.start + 1))
  return (
    <div className="text-xs">
      <div className="flex h-6 items-center border-b border-line px-3">
        <span className="num w-9 text-fg-2">pc</span>
        <span className="num ml-auto text-tblue">{hex(pc)}</span>
      </div>
      {registers.map((v, r) => {
        const changed = !!prev && prev !== registers && prev[r] !== v
        return (
          <div key={changed ? `${r}-${cycle}` : r}
               className={cn('flex h-5 items-center border-b border-line-subtle px-3 last:border-0', changed && 'flash-change')}>
            <span className="num w-9 text-fg-2">x{r}</span>
            <span className="w-10 text-fg-2">{ABI[r]}</span>
            {isAddress(v) ? (
              <Tip content="Show this address in Memory">
                <button type="button" onClick={() => onShowAddress(v)}
                        className="num ml-auto text-fg underline decoration-line-strong underline-offset-2 hover:text-tblue hover:decoration-tblue">
                  {formatWord(v, radix)}
                </button>
              </Tip>
            ) : (
              <span className={cn('num ml-auto', v === 0 ? 'text-fg-3' : 'text-fg')}>{formatWord(v, radix)}</span>
            )}
          </div>
        )
      })}
    </div>
  )
}
