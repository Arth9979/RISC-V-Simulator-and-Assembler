import { useEffect, useRef } from 'react'
import { ABI, formatWord, hex, type Radix } from '../format'
import { cn } from '../ui/primitives'

function usePrevious<T>(value: T): T | undefined {
  const ref = useRef<T | undefined>(undefined)
  const prev = ref.current
  useEffect(() => {
    ref.current = value
  }, [value])
  return prev
}

export function Registers({ registers, pc, radix, cycle }: { registers: number[]; pc: number; radix: Radix; cycle: number }) {
  const prev = usePrevious(registers)
  return (
    <div className="text-xs">
      <div className="flex h-7 items-center justify-between border-b border-slate-100 px-3">
        <span className="font-medium text-slate-600">pc</span>
        <span className="num font-medium">{hex(pc)}</span>
      </div>
      <div className="grid grid-cols-1">
        {registers.map((v, r) => {
          const changed = !!prev && prev[r] !== v
          return (
            <div key={changed ? `${r}-${cycle}` : r}
                 className={cn('flex h-[22px] items-center border-b border-slate-100 px-3', changed && 'flash-change')}>
              <span className="num w-8 text-slate-500">x{r}</span>
              <span className="w-10 text-slate-400">{ABI[r]}</span>
              <span className={cn('num ml-auto', v === 0 ? 'text-slate-400' : 'font-medium text-slate-900')}>{formatWord(v, radix)}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
