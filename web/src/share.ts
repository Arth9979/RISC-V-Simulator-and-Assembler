// Share links: the programs, the settings that differ from the defaults, breakpoints and the open page,
// packed into the URL fragment (#s=...). The fragment never reaches a server, so nothing is uploaded:
// the link is the program.
//
// Format: "z" + base64url(deflate-raw(JSON)), or "j" + base64url(JSON) where CompressionStream is missing.
// JSON: {v: 1, f: [[name, source], ...], o?: {option: value}, b?: [[line, ...], ...], n?: [nice, ...], p?: page, a?: active}
//
// Self-contained (no runtime imports), so tests/test_share.mjs can load it in Node.

export interface SharedProgram {
  name: string
  source: string
  breakpoints: number[]
  nice?: number            // -20 .. 19; missing means 0
}

export interface SharePayload {
  programs: SharedProgram[]
  options: Record<string, unknown>   // only the options that differ from the defaults
  page?: string
  active?: number
}

export const MAX_PROGRAMS = 8
const MAX_SOURCE = 256 * 1024        // per program
const MAX_JSON = 1024 * 1024         // whole payload, after decompression
const MAX_NAME = 64
export const FRAGMENT = '#s='

// ---------------------------------------------------------------- bytes <-> base64url
function toBase64Url(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('not base64url')
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream, limit: number): Promise<Uint8Array> {
  const writer = stream.writable.getWriter()
  writer.write(bytes as Uint8Array<ArrayBuffer>).catch(() => {})
  writer.close().catch(() => {})
  const reader = stream.readable.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > limit) {
      reader.cancel().catch(() => {})
      throw new Error('too large')
    }
    chunks.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.length
  }
  return out
}

const canCompress = () => typeof CompressionStream === 'function' && typeof DecompressionStream === 'function'

// ---------------------------------------------------------------- encode / decode
export async function encodeShare(p: SharePayload): Promise<string> {
  const json: Record<string, unknown> = { v: 1, f: p.programs.map((x) => [x.name, x.source]) }
  if (Object.keys(p.options).length) json.o = p.options
  if (p.programs.some((x) => x.breakpoints.length)) json.b = p.programs.map((x) => x.breakpoints)
  if (p.programs.some((x) => x.nice)) json.n = p.programs.map((x) => x.nice ?? 0)
  if (p.page) json.p = p.page
  if (p.active) json.a = p.active
  const bytes = new TextEncoder().encode(JSON.stringify(json))
  if (!canCompress()) return 'j' + toBase64Url(bytes)
  return 'z' + toBase64Url(await pipe(bytes, new CompressionStream('deflate-raw'), Infinity))
}

/**
 * The payload in a share fragment (with or without the leading "#s="), checked field by field against
 * the option defaults: unknown options and values of the wrong type are dropped. Throws if the text is
 * not a share link at all or is damaged.
 */
export async function decodeShare(text: string, defaults: Record<string, unknown>): Promise<SharePayload> {
  const body = text.startsWith(FRAGMENT) ? text.slice(FRAGMENT.length) : text
  const kind = body[0]
  let bytes = fromBase64Url(body.slice(1))
  if (kind === 'z') {
    if (!canCompress()) throw new Error('this browser cannot read compressed links')
    bytes = await pipe(bytes, new DecompressionStream('deflate-raw'), MAX_JSON)
  } else if (kind !== 'j' || bytes.length > MAX_JSON) {
    throw new Error('not a share link')
  }
  const raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as Record<string, unknown>
  if (!raw || typeof raw !== 'object' || raw.v !== 1 || !Array.isArray(raw.f)) throw new Error('not a share link')

  const bps = Array.isArray(raw.b) ? raw.b : []
  const nices = Array.isArray(raw.n) ? raw.n : []
  const names = new Set<string>()
  const programs: SharedProgram[] = []
  raw.f.slice(0, MAX_PROGRAMS).forEach((entry: unknown, i: number) => {
    if (!Array.isArray(entry) || typeof entry[1] !== 'string') return
    const source = entry[1].slice(0, MAX_SOURCE)
    const name = uniqueName(typeof entry[0] === 'string' && entry[0].trim() ? entry[0].trim().slice(0, MAX_NAME) : `program${i + 1}.asm`, names)
    const lines = Array.isArray(bps[i]) ? (bps[i] as unknown[]).filter((n): n is number => Number.isInteger(n) && (n as number) > 0) : []
    const program: SharedProgram = { name, source, breakpoints: [...new Set(lines)].slice(0, 1000) }
    const nice = nices[i]
    if (Number.isInteger(nice) && nice !== 0 && nice >= -20 && nice <= 19) program.nice = nice
    programs.push(program)
  })
  if (!programs.length) throw new Error('the link has no program')

  const options: Record<string, unknown> = {}
  if (raw.o && typeof raw.o === 'object') {
    for (const [k, v] of Object.entries(raw.o as Record<string, unknown>)) {
      if (!Object.prototype.hasOwnProperty.call(defaults, k) || typeof v !== typeof defaults[k]) continue
      if (typeof v === 'number' && !Number.isFinite(v)) continue
      options[k] = v
    }
  }
  const out: SharePayload = { programs, options }
  if (typeof raw.p === 'string' && /^[a-z]{1,20}$/.test(raw.p)) out.page = raw.p
  if (Number.isInteger(raw.a) && (raw.a as number) > 0 && (raw.a as number) < programs.length) out.active = raw.a as number
  return out
}

/** The options that differ from the defaults (what a link needs to carry). */
export function changedOptions<T extends object>(options: T, defaults: T): Partial<T> {
  const out: Partial<T> = {}
  for (const k of Object.keys(defaults) as (keyof T)[]) if (options[k] !== defaults[k]) out[k] = options[k]
  return out
}

/** name, or name-2.asm, name-3.asm ... if it is taken. */
export function uniqueName(name: string, taken: Set<string>): string {
  let n = name
  for (let k = 2; taken.has(n); k++) n = name.replace(/(\.[^.]*)?$/, (ext) => `-${k}${ext}`)
  taken.add(n)
  return n
}
