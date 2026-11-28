import { type Address, getAddress, isAddress } from 'viem'

/**
 * Which token a send names. Pure, so it is unit-tested without the Worker.
 *
 * A ticker maps only to the contract on Robinhood's own list (stock-tokens.ts, generated
 * from api.robinhood.com). Same-symbol impostor tokens exist on Robinhood Chain, so there
 * is no fallback: an unknown ticker or contract is refused, never searched for.
 */
export type SendToken = { symbol: string; label: string; address: Address; decimals: number }
type Stock = readonly [string, string, `0x${string}`]

export const STOCK_TOKEN_DECIMALS = 18

export function resolveSendToken(
  value: unknown,
  usdg: Address,
  stocks: readonly Stock[]
): { ok: true; token: SendToken } | { ok: false; error: string } {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return { ok: false, error: '`token` must be a stock token ticker such as "TSLA", or "USDG".' }
  const v = raw.replace(/^\$/, '').toUpperCase()
  const asAddress = isAddress(raw, { strict: false }) ? raw.toLowerCase() : null
  if (v === 'USDG' || asAddress === usdg.toLowerCase())
    return { ok: true, token: { symbol: 'USDG', label: 'USDG (Global Dollar)', address: getAddress(usdg), decimals: 6 } }
  const hit = stocks.find(([t, , a]) => (asAddress ? a.toLowerCase() === asAddress : t === v))
  if (hit)
    return { ok: true, token: { symbol: hit[0], label: `${hit[0]} (${hit[1]} stock token)`, address: getAddress(hit[2]), decimals: STOCK_TOKEN_DECIMALS } }
  if (asAddress)
    return {
      ok: false,
      error: `${raw} is not a Robinhood stock token or USDG. Only tokens on Robinhood's own list can be sent here, because same-symbol copies exist on Robinhood Chain.`,
    }
  const close = v.length >= 3 ? stocks.filter(([, company]) => company.toUpperCase().includes(v)).slice(0, 5) : []
  return {
    ok: false,
    error: `"${raw}" is not a Robinhood stock token ticker${close.length ? `. Did you mean ${close.map(([t, c]) => `${t} (${c})`).join(', ')}?` : '.'} Pass the ticker as Robinhood lists it, e.g. "TSLA", or "USDG".`,
  }
}
