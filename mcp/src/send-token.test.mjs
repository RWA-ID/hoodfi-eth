/**
 * resolveSendToken: which contract a ticker in hoodfi_prepare_send pays out of.
 *
 * Run with `npm test` from `mcp/`. What is pinned: a ticker maps only to the contract on
 * Robinhood's list, an unknown ticker or contract is refused (never searched for), and
 * USDG keeps its 6 decimals while every stock token has 18.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { resolveSendToken } from './send-token.ts'
import { STOCK_TOKENS } from './stock-tokens.ts'

const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168'
const r = (v) => resolveSendToken(v, USDG, STOCK_TOKENS)

test('tickers map to the listed contract, any case, with or without $', () => {
  for (const v of ['TSLA', 'tsla', '$TSLA', ' Tsla ']) {
    const x = r(v)
    assert.ok(x.ok, v)
    assert.equal(x.token.address, '0x322F0929c4625eD5bAd873c95208D54E1c003b2d')
    assert.equal(x.token.decimals, 18)
  }
})

test('the contract itself resolves to its ticker', () => {
  const x = r('0x322f0929c4625ed5bad873c95208d54e1c003b2d')
  assert.ok(x.ok && x.token.symbol === 'TSLA')
})

test('USDG by name or address, 6 decimals', () => {
  for (const v of ['USDG', 'usdg', USDG.toLowerCase()]) {
    const x = r(v)
    assert.ok(x.ok && x.token.symbol === 'USDG' && x.token.decimals === 6, v)
  }
})

test('an unlisted contract is refused, even one that might call itself TSLA', () => {
  const x = r('0x000000000000000000000000000000000000dEaD')
  assert.ok(!x.ok && /not a Robinhood stock token/.test(x.error))
})

test('an unknown ticker is refused, with company-name suggestions', () => {
  const x = r('TESLA')
  assert.ok(!x.ok && /TSLA \(Tesla\)/.test(x.error), x.error)
  assert.ok(!r('ZZZZZ').ok)
  assert.ok(!r('').ok)
  assert.ok(!r(42).ok)
})

test('the list has no duplicate tickers or contracts', () => {
  assert.equal(new Set(STOCK_TOKENS.map((s) => s[0])).size, STOCK_TOKENS.length)
  assert.equal(new Set(STOCK_TOKENS.map((s) => s[2].toLowerCase())).size, STOCK_TOKENS.length)
})
