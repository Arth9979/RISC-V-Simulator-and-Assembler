import { useEffect, useRef, useState } from 'react'
import { ABI, formatWord, hex, parseAddress, type Radix } from '../format'

// Values that changed since the previous render are highlighted.
function usePrevious<T>(value: T): T | undefined {
  const ref = useRef<T | undefined>(undefined)
  const prev = ref.current
  useEffect(() => {
    ref.current = value
  }, [value])
  return prev
}

export function RadixToggle({ radix, onChange }: { radix: Radix; onChange: (r: Radix) => void }) {
  return (
    <div className="segmented" role="group" aria-label="Number format">
      {(['hex', 'dec', 'udec'] as Radix[]).map((r) => (
        <button key={r} className={radix === r ? 'on' : ''} onClick={() => onChange(r)}>
          {r === 'udec' ? 'unsigned' : r}
        </button>
      ))}
    </div>
  )
}

export function RegistersPanel({ registers, pc, radix }: { registers: number[]; pc: number; radix: Radix }) {
  const prev = usePrevious(registers)
  return (
    <div>
      <div className="pc-line">pc <code>{hex(pc)}</code></div>
      <table className="regs">
        <tbody>
          {Array.from({ length: 16 }, (_, row) => (
            <tr key={row}>
              {[row, row + 16].map((r) => (
                <RegCell key={r} r={r} value={registers[r]} changed={!!prev && prev[r] !== registers[r]} radix={radix} />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function RegCell({ r, value, changed, radix }: { r: number; value: number; changed: boolean; radix: Radix }) {
  return (
    <>
      <th scope="row" title={`x${r}`}>
        x{r} <span className="muted">{ABI[r]}</span>
      </th>
      <td className={`num${changed ? ' changed' : ''}${value === 0 ? ' zero' : ''}`}>{formatWord(value, radix)}</td>
    </>
  )
}

interface MemoryProps {
  fetch: (addr: number, words: number) => Promise<number[]>
  symbols: Record<string, number>
  radix: Radix
  version: number // changes after every step, to refetch
}

const ROWS = 16

export function MemoryPanel({ fetch, symbols, radix, version }: MemoryProps) {
  const [base, setBase] = useState(0x10000000)
  const [input, setInput] = useState('0x10000000')
  const [words, setWords] = useState<number[]>([])
  const [bad, setBad] = useState(false)
  const prev = usePrevious(words)
  const prevBase = usePrevious(base)

  useEffect(() => {
    let live = true
    fetch(base, ROWS * 4).then((w) => live && setWords(w))
    return () => {
      live = false
    }
  }, [fetch, base, version])

  const go = (text: string) => {
    const a = parseAddress(text, symbols)
    setBad(a === null)
    if (a !== null) setBase(a & ~3)
  }
  const dataSymbols = Object.entries(symbols).filter(([, v]) => v >= 0x10000000 && v < 0x20000000)

  return (
    <div>
      <div className="mem-controls">
        <input
          value={input}
          aria-label="Address or symbol"
          className={bad ? 'bad' : ''}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && go(input)}
        />
        <button onClick={() => go(input)}>Go</button>
        <button onClick={() => { setInput('0x10000000'); go('0x10000000') }}>data</button>
        <button onClick={() => { setInput('0x7fffff00'); go('0x7fffff00') }}>stack</button>
        <button onClick={() => { setInput('0x0'); go('0x0') }}>code</button>
        <button onClick={() => setBase((b) => (b - ROWS * 16) >>> 0)} aria-label="Previous rows">◀</button>
        <button onClick={() => setBase((b) => (b + ROWS * 16) >>> 0)} aria-label="Next rows">▶</button>
      </div>
      {dataSymbols.length > 0 && (
        <div className="symbols">
          {dataSymbols.slice(0, 12).map(([name]) => (
            <button key={name} className="link" onClick={() => { setInput(name); go(name) }}>{name}</button>
          ))}
        </div>
      )}
      <table className="memory">
        <tbody>
          {Array.from({ length: ROWS }, (_, row) => (
            <tr key={row}>
              <th scope="row">{hex(base + row * 16)}</th>
              {[0, 1, 2, 3].map((col) => {
                const i = row * 4 + col
                const v = words[i] ?? 0
                const changed = prev !== undefined && prevBase === base && prev[i] !== undefined && prev[i] !== v
                return <td key={col} className={`num${changed ? ' changed' : ''}${v === 0 ? ' zero' : ''}`}>{formatWord(v, radix)}</td>
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
