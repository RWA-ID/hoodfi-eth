// Offline: input parsing, retries + one-per-person, Merkle format, reports. The SDK's own
// checks are tested in @hoodfi/sdk; here a stub client stands in for it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { StandardMerkleTree } from '@openzeppelin/merkle-tree'
import { concat, encodeAbiParameters, getAddress, keccak256 } from 'viem'

import { allowlist, checkWallets, merkleExport, parseWallets, summarize, toCsv, toJson } from '../dist/index.js'

const A = getAddress('0x924F200B13B25Eef95022a8903CB428cF6371124')
const B = getAddress('0xa7f2b8a0ba50b099ee2ad16a91176bed96e103f7')
const C = getAddress('0x837Fa2d033f1F7275452D780a5E54Eda903C1330')
const D = getAddress('0x5557d68555B1D851B8088fC49b0420F408a70Ef5')

const row = (wallet, status, extra = {}) => ({
  wallet, status, name: null, reason: null, nullifier: null, agentId: null, proofExpiresAt: null, duplicateOf: null, checked: [], ...extra,
})
const human = (wallet, nullifier, name = 'x.hoodfi.eth') =>
  row(wallet, 'verified', { reason: 'human-verified', nullifier, name, agentId: '1', proofExpiresAt: 1_900_000_000n })

test('parse: CSV with a header picks the address column; order and bad rows are kept', () => {
  const csv = '﻿email,Wallet Address,joined\n"a@x.com",' + A + ',1\nb@x.com,not-an-address,2\n\n# note\nc@x.com,' + B + ',3\n'
  assert.deepEqual(parseWallets(csv).map((r) => r.value), [A, 'not-an-address', B])
  assert.equal(parseWallets(csv)[1].line, 3)
})

test('parse: plain lines (any address in the line), headerless CSV, JSON', () => {
  assert.deepEqual(parseWallets(`${A}\n  ${B.toLowerCase()}  \nhello\n`).map((r) => r.value), [A, B.toLowerCase(), 'hello'])
  assert.deepEqual(parseWallets(`joe,${A},x\n`).map((r) => r.value), [A])
  assert.deepEqual(parseWallets(JSON.stringify([A, { wallet: B }, { foo: 1 }])).map((r) => r.value), [A, B, '{"foo":1}'])
  assert.throws(() => parseWallets('{"a":1}', 'json'))
})

test('checkWallets: retries inconclusive rows, then dedupes the WHOLE list in input order', async () => {
  let pass = 0
  const client = {
    async humansFor(wallets) {
      pass++
      if (pass === 1) {
        // A's read fails on the first pass, so C (same person) wins the spot provisionally.
        return [row(A, 'inconclusive', { reason: 'read-failed' }), row(B, 'not-verified', { reason: 'no-agent' }), human(C, '7')]
      }
      assert.deepEqual(wallets, [A])
      return [human(A, '7')]
    },
  }
  const rows = await checkWallets(client, [A, B, C], { retries: 2 })
  assert.equal(pass, 2)
  assert.deepEqual(rows.map((r) => r.status), ['verified', 'not-verified', 'duplicate'])
  assert.equal(rows[2].duplicateOf, A)
  assert.deepEqual(allowlist(rows), [A])
})

test('checkWallets: a retried wallet earlier in the list takes the spot, and duplicates point at it', async () => {
  // Pass 1: A unreadable; B wins for person 7; C is B's duplicate. Pass 2: A is person 7 too.
  let pass = 0
  const client = {
    async humansFor(wallets) {
      pass++
      if (pass === 1) return [row(A, 'inconclusive', { reason: 'read-failed' }), human(B, '7'), row(C, 'duplicate', { ...human(C, '7'), status: 'duplicate', duplicateOf: B })]
      return [human(A, '7')]
    },
  }
  const rows = await checkWallets(client, [A, B, C])
  assert.deepEqual(rows.map((r) => r.status), ['verified', 'duplicate', 'duplicate'])
  assert.equal(rows[1].duplicateOf, A)
  assert.equal(rows[2].duplicateOf, A, 'not the stale B')
})

test('checkWallets: stops retrying once nothing is inconclusive; reports what still is', async () => {
  let calls = 0
  const stuck = { async humansFor(w) { calls++; return w.map((x) => row(x, 'inconclusive', { reason: 'read-failed' })) } }
  const rows = await checkWallets(stuck, [A, B], { retries: 3 })
  assert.equal(calls, 4)
  assert.equal(summarize(rows).inconclusive, 2)
  let ok = 0
  await checkWallets({ async humansFor(w) { ok++; return w.map((x) => human(x, x)) } }, [A], { retries: 3 })
  assert.equal(ok, 1)
})

test('merkle: OpenZeppelin standard leaves, verifiable by StandardMerkleTree and by hand', () => {
  const list = [A, B, C, D]
  const m = merkleExport(list)
  assert.match(m.root, /^0x[0-9a-f]{64}$/)
  assert.deepEqual(Object.keys(m.proofs).sort(), [...list].sort())
  const loaded = StandardMerkleTree.load(JSON.parse(JSON.stringify(m.tree)))
  assert.equal(loaded.root, m.root)
  for (const w of list) {
    assert.ok(StandardMerkleTree.verify(m.root, ['address'], [w], m.proofs[w]))
    // The leaf a Solidity contract computes: keccak256(bytes.concat(keccak256(abi.encode(addr)))).
    const leaf = keccak256(keccak256(encodeAbiParameters([{ type: 'address' }], [w])))
    let h = leaf
    for (const p of m.proofs[w]) h = keccak256(h < p ? concat([h, p]) : concat([p, h]))
    assert.equal(h, m.root, `hand-verified proof for ${w}`)
  }
  assert.ok(!StandardMerkleTree.verify(m.root, ['address'], [getAddress('0x' + '1'.repeat(40))], m.proofs[A]))
  assert.throws(() => merkleExport([]))
})

test('reports: partner link only for not-verified rows; nullifier only on request; CSV escaping', () => {
  const rows = [
    human(A, '99', 'a,b.hoodfi.eth'),
    row(B, 'not-verified', { reason: 'no-agent' }),
    row(C, 'duplicate', { nullifier: '99', duplicateOf: A }),
    row('junk', 'invalid', { reason: 'invalid-address' }),
  ]
  const csv = toCsv(rows, { partner: D })
  const lines = csv.trim().split('\n')
  assert.equal(lines[0], 'wallet,status,reason,name,agent_id,proof_expires,duplicate_of,get_verified')
  assert.ok(lines[1].includes('"a,b.hoodfi.eth"'))
  assert.ok(lines[1].includes('2030-03-17'))
  assert.ok(lines[2].endsWith(`https://www.hoodfi.name/mint/?partner=${D}`))
  assert.ok(!lines[3].includes('partner='))
  assert.ok(!csv.includes('99,'), 'no nullifier column by default')
  assert.ok(toCsv(rows, { withNullifier: true }).split('\n')[0].endsWith(',nullifier'))
  assert.ok(toCsv(rows).split('\n')[2].endsWith('https://www.hoodfi.name/mint/'))
  const json = toJson(rows)
  assert.equal(json[0].proofExpiresAt, '1900000000')
  assert.equal('nullifier' in json[0], false)
  assert.equal(toJson(rows, { withNullifier: true })[0].nullifier, '99')
})
