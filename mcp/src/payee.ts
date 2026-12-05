import { type Address, getAddress, isAddress } from 'viem'

/**
 * The x402 payee-name records (spec: x402 `payee-name` extension; same keys as
 * @x402identity/payee and x402Fi's wizard):
 *  - org.x402.origins: space-separated origins allowed to declare the name in a 402.
 *  - org.x402.payto:   space-separated CAIP-10 accounts (`eip155:4663:0x…`) the name
 *                      authorizes as payTo, beside its address record for that chain.
 *
 * Both are MERGED, never replaced: a plain setText overwrites the whole value, so an
 * agent adding a second origin would silently de-authorize the first. The address
 * record is written only when it is empty: if it already points somewhere else,
 * payments to the name keep going there and the payTo is authorized through the
 * list instead.
 */

export const ORIGINS_KEY = 'org.x402.origins'
export const PAYTO_KEY = 'org.x402.payto'
export const ROBINHOOD_CAIP2 = 'eip155:4663'

const split = (s: string | null | undefined) => (s ?? '').split(/\s+/).filter(Boolean)

/** RFC 6454 origin of an https URL, or null. http is refused: the check binds a 402 to its TLS origin. */
export function httpsOrigin(input: string): string | null {
  try {
    const u = new URL(input.trim())
    return u.protocol === 'https:' && u.hostname ? u.origin : null
  } catch {
    return null
  }
}

/** Lowercase-address key for comparing CAIP-10 entries; non-EVM entries compare as written. */
function paytoKey(entry: string) {
  const m = /^(eip155:\d+):(0x[0-9a-fA-F]{40})$/.exec(entry)
  return m ? `${m[1]}:${m[2]!.toLowerCase()}` : entry
}

export interface PayeePlan {
  origins: string
  payto: string
  /** Set the Robinhood Chain address record to payTo (it was empty). */
  setAddr: boolean
  /** What changes, for the reply and the card. */
  addedOrigins: string[]
  addedPayto: boolean
  /** The address record already points at payTo. */
  addrMatches: boolean
  /** The address record points at another wallet, which is left alone. */
  addrOther: Address | null
}

export function planPayee(
  current: { origins: string; payto: string; addr: Address | null },
  want: { origins: string[]; payTo: Address }
): PayeePlan {
  const origins = split(current.origins)
  const addedOrigins: string[] = []
  for (const o of want.origins) {
    if (!origins.includes(o) && !addedOrigins.includes(o)) addedOrigins.push(o)
  }

  const payTo = getAddress(want.payTo)
  const entry = `${ROBINHOOD_CAIP2}:${payTo}`
  const payto = split(current.payto)
  const addr = current.addr && isAddress(current.addr) ? getAddress(current.addr) : null
  // The address record authorizes payTo on its chain by itself (x402Fi's wizard writes only
  // that), so the list entry is needed only when the record points at another wallet.
  const addedPayto = addr !== null && addr !== payTo && !payto.some((p) => paytoKey(p) === paytoKey(entry))

  return {
    origins: [...origins, ...addedOrigins].join(' '),
    payto: addedPayto ? [...payto, entry].join(' ') : payto.join(' '),
    setAddr: addr === null,
    addedOrigins,
    addedPayto,
    addrMatches: addr === payTo,
    addrOther: addr !== null && addr !== payTo ? addr : null,
  }
}
