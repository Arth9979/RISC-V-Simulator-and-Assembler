export const ABI = ['zero', 'ra', 'sp', 'gp', 'tp', 't0', 't1', 't2', 's0', 's1', 'a0', 'a1', 'a2', 'a3', 'a4', 'a5',
  'a6', 'a7', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11', 't3', 't4', 't5', 't6']

export const hex = (v: number, digits = 8) => '0x' + (v >>> 0).toString(16).padStart(digits, '0')
export const shortHex = (v: number) => '0x' + (v >>> 0).toString(16)
export const signed = (v: number) => v | 0
/** "1 hit", "2 hits", "1 miss", "3 misses" */
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`

export type Radix = 'hex' | 'dec' | 'udec'
export function formatWord(v: number, radix: Radix) {
  if (radix === 'hex') return hex(v)
  if (radix === 'dec') return String(signed(v))
  return String(v >>> 0)
}

export function parseAddress(text: string, symbols: Record<string, number>): number | null {
  const t = text.trim()
  if (t in symbols) return symbols[t]
  const n = /^0x[0-9a-f]+$/i.test(t) ? parseInt(t, 16) : /^\d+$/.test(t) ? parseInt(t, 10) : NaN
  return Number.isFinite(n) && n >= 0 && n <= 0xffffffff ? n : null
}
