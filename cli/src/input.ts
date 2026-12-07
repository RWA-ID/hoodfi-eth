/**
 * Reading a wallet list: CSV, TXT (one per line) or JSON (an array of addresses, or of objects
 * with an address/wallet field). Order is kept, because the FIRST wallet of a person keeps their
 * allowlist spot: a sign-up export in sign-up order gives first come, first served.
 */

export interface InputRow {
  /** 1-based line (CSV/TXT) or index (JSON) in the source, for messages. */
  line: number
  /** What was found: an address, or the raw text when no address could be read. */
  value: string
}

const ADDRESS = /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/

/** CSV header names we take as the address column, in order of preference. */
const ADDRESS_HEADERS = ['address', 'wallet', 'wallet_address', 'walletaddress', 'owner', 'account']

function splitCsvLine(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"'
        i++
      } else if (ch === '"') quoted = false
      else cur += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',' || ch === ';' || ch === '\t') {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  out.push(cur)
  return out.map((c) => c.trim())
}

function fromJson(text: string): InputRow[] {
  const data: unknown = JSON.parse(text)
  if (!Array.isArray(data)) throw new Error('JSON input must be an array of addresses (or of objects with an "address" field).')
  return data.map((item, i) => {
    let v: unknown = item
    if (item && typeof item === 'object') {
      const o = item as Record<string, unknown>
      const key = Object.keys(o).find((k) => ADDRESS_HEADERS.includes(k.toLowerCase()))
      v = key ? o[key] : JSON.stringify(item)
    }
    return { line: i + 1, value: String(v ?? '').trim() }
  })
}

function fromLines(text: string): InputRow[] {
  const lines = text.split(/\r?\n/)
  const rows: InputRow[] = []
  // A header row names the address column; then that column is read on every line.
  let column: number | null = null
  let start = 0
  const firstReal = lines.findIndex((l) => l.trim() !== '')
  if (firstReal >= 0 && !ADDRESS.test(lines[firstReal]!)) {
    const cells = splitCsvLine(lines[firstReal]!).map((c) => c.toLowerCase().replace(/[\s-]/g, '_'))
    const idx = ADDRESS_HEADERS.map((h) => cells.indexOf(h)).find((i) => i >= 0)
    if (idx !== undefined) column = idx
    start = firstReal + 1 // a non-address first line is a header either way
  }
  for (let i = start; i < lines.length; i++) {
    const raw = lines[i]!.trim()
    if (raw === '' || raw.startsWith('#')) continue
    let value: string
    if (column !== null) value = splitCsvLine(raw)[column] ?? ''
    else value = raw.match(ADDRESS)?.[0] ?? raw
    rows.push({ line: i + 1, value: value.trim() })
  }
  return rows
}

/** Parse a wallet list. Lines without a readable address are kept, so they show up as invalid. */
export function parseWallets(text: string, format?: 'json' | 'lines'): InputRow[] {
  const t = text.replace(/^﻿/, '')
  const fmt = format ?? (/^\s*\[/.test(t) ? 'json' : 'lines')
  return fmt === 'json' ? fromJson(t) : fromLines(t)
}
