/**
 * hoodfi_build_set_payee_tx's merge rules. Run with `npm test` from `mcp/`.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { getAddress } from 'viem'

import { httpsOrigin, planPayee } from './payee.ts'

const A = getAddress('0x1fefa577840a3460ccf676ef430d31ef2721ecb7')
const B = getAddress('0x2222222222222222222222222222222222222222')

test('empty name: writes origins and the address record, no redundant payto entry', () => {
  const p = planPayee({ origins: '', payto: '', addr: null }, { origins: ['https://agent002.priors.trade'], payTo: A })
  assert.equal(p.origins, 'https://agent002.priors.trade')
  assert.equal(p.addedPayto, false)
  assert.equal(p.setAddr, true)
  assert.deepEqual(p.addedOrigins, ['https://agent002.priors.trade'])
})

test('merges: an existing origin and payto survive a second write', () => {
  const p = planPayee(
    { origins: 'https://x402fi.dev', payto: `eip155:4663:${B}`, addr: A },
    { origins: ['https://agent002.priors.trade', 'https://x402fi.dev'], payTo: A }
  )
  assert.equal(p.origins, 'https://x402fi.dev https://agent002.priors.trade')
  assert.equal(p.payto, `eip155:4663:${B}`) // A is the address record already
  assert.equal(p.addedPayto, false)
  assert.deepEqual(p.addedOrigins, ['https://agent002.priors.trade'])
  assert.equal(p.setAddr, false)
  assert.equal(p.addrMatches, true)
})

test('address record already payTo and origin present: nothing to write', () => {
  const p = planPayee({ origins: 'https://x402fi.dev', payto: '', addr: A }, { origins: ['https://x402fi.dev'], payTo: A })
  assert.equal(p.addedPayto, false)
  assert.equal(p.setAddr, false)
  assert.deepEqual(p.addedOrigins, [])
})

test('payto already listed in another case: not added twice', () => {
  const p = planPayee({ origins: '', payto: `eip155:4663:${A.toLowerCase()}`, addr: B }, { origins: [], payTo: A })
  assert.equal(p.addedPayto, false)
  assert.equal(p.payto, `eip155:4663:${A.toLowerCase()}`)
})

test('address record points elsewhere: left alone, payTo authorized by the list', () => {
  const p = planPayee({ origins: '', payto: '', addr: B }, { origins: ['https://a.example'], payTo: A })
  assert.equal(p.setAddr, false)
  assert.equal(p.addrOther, B)
  assert.equal(p.payto, `eip155:4663:${A}`)
})

test('origins: https only, reduced to scheme + host', () => {
  assert.equal(httpsOrigin('https://agent002.priors.trade/jobs?x=1'), 'https://agent002.priors.trade')
  assert.equal(httpsOrigin('http://agent002.priors.trade'), null)
  assert.equal(httpsOrigin('agent002.priors.trade'), null)
  assert.equal(httpsOrigin('https://Api.Example.com:8443/'), 'https://api.example.com:8443')
})
