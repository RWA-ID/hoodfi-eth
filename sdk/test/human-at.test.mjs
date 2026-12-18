// Offline: proof-of-human as of a past block. A stub Robinhood Chain that only answers from
// logs (as the public RPC does past ~8 minutes of state) and a stub Celo whose agent state
// depends on the block asked for.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BaseError, ContractFunctionRevertedError, getAddress, namehash, pad, toHex } from 'viem'

import { CONTRACTS, SELF_AGENT_REGISTRIES, createHoodfiClient, selfAgentLinkKey } from '../dist/index.js'

const ALICE = getAddress('0x924F200B13B25Eef95022a8903CB428cF6371124')
const BOB = getAddress('0xa7f2b8a0ba50b099ee2ad16a91176bed96e103f7')
const CAROL = getAddress('0x837Fa2d033f1F7275452D780a5E54Eda903C1330')
const ZERO = '0x0000000000000000000000000000000000000000'
const DEPLOY = 15_164_296n
const B = (n) => DEPLOY + BigInt(n) // Robinhood blocks, relative to the registry's deployment

const revert = () => new BaseError('reverted', { cause: new ContractFunctionRevertedError({ abi: [], functionName: 'x' }) })
const dns = (name) => toHex(new Uint8Array([...name.split('.').flatMap((l) => [l.length, ...new TextEncoder().encode(l)]), 0]))

/** Robinhood block timestamps: 4 blocks a second from 1_700_000_000. */
const rhTime = (block) => 1_700_000_000n + (block - DEPLOY) / 4n
/** Celo: irregular block times (1 s, sometimes 3 s), so the search has to be exact, not estimated. */
const celoTimes = (() => {
  const t = [1_699_990_000n]
  for (let i = 1; i < 40_000; i++) t.push(t[i - 1] + (i % 7 === 0 ? 3n : 1n))
  return t
})()

/**
 * world.events: Robinhood logs in chain order:
 *   { t: 'mint'|'transfer', block, from?, to, name } | { t: 'text', block, name, key, value } | { t: 'clear', block, name }
 * world.agents: { [id]: { owner, from (Celo block it exists from), nullifier, freshUntil (Celo block), revokedAt? } }
 */
function client(world) {
  const calls = { logs: 0, unfilteredText: 0, celoBlocks: [], maxTo: 0n }
  const logs = world.events.map((e, i) => {
    const node = namehash(e.name)
    const base = { blockNumber: e.block, logIndex: i, node }
    if (e.t === 'mint' || e.t === 'transfer') return { ...base, ev: 'Transfer', args: { from: e.from ?? ZERO, to: e.to, tokenId: BigInt(node) } }
    if (e.t === 'text') return { ...base, ev: 'TextChanged', args: { node, key: e.key, value: e.value } }
    return { ...base, ev: 'VersionChanged', args: { node, newVersion: 1n } }
  })
  const names = Object.fromEntries(world.events.map((e) => [namehash(e.name), dns(e.name)]))
  const robinhood = {
    async getBlock({ blockNumber }) {
      if (world.failBlock) throw new Error('HTTP 429')
      return { number: blockNumber, timestamp: rhTime(blockNumber) }
    },
    async getBlockNumber() {
      return B(1_000_000_000)
    },
    async getLogs({ address, event, args, fromBlock, toBlock }) {
      assert.equal(address, CONTRACTS.registry)
      assert.ok(toBlock - fromBlock < 10_000_000n, 'window over the RPC limit')
      for (const v of Object.values(args ?? {})) assert.ok(!Array.isArray(v), 'RPCs refuse a list in a topic over long ranges')
      calls.logs++
      if (toBlock > calls.maxTo) calls.maxTo = toBlock
      if (event.name === 'TextChanged' && !args) calls.unfilteredText++
      if (world.failLogs) throw new Error('HTTP 429')
      return logs.filter((l) => {
        if (l.ev !== event.name || l.blockNumber < fromBlock || l.blockNumber > toBlock) return false
        if (!args) return true
        if (args.node && args.node !== l.node) return false
        if (args.tokenId !== undefined && args.tokenId !== l.args.tokenId) return false
        if (args.to && getAddress(args.to) !== getAddress(l.args.to)) return false
        if (args.from && getAddress(args.from) !== getAddress(l.args.from)) return false
        return true
      })
    },
    async readContract({ address, functionName, args, blockNumber }) {
      assert.equal(address, CONTRACTS.registry)
      // The public RPC keeps minutes of state: a read at an old block must never be attempted.
      assert.equal(blockNumber, undefined, `Robinhood ${functionName} read at a past block`)
      if (functionName === 'names') return names[args[0]] ?? '0x'
      throw new Error(`unexpected Robinhood read ${functionName}: the past must come from logs`)
    },
  }
  const celo = {
    async getBlock(opts = {}) {
      const n = opts.blockNumber ?? BigInt(celoTimes.length - 1)
      return { number: n, timestamp: celoTimes[Number(n)] }
    },
    async readContract({ address, functionName, args, blockNumber }) {
      assert.equal(address, SELF_AGENT_REGISTRIES.celo.registry)
      assert.notEqual(blockNumber, undefined, `Celo ${functionName} read at the latest block`)
      calls.celoBlocks.push(blockNumber)
      if (world.failCelo) throw new Error('missing trie node')
      if (functionName === 'getAgentId') return world.keyed?.[args[0].slice(-40).toLowerCase()] ?? 0n
      const a = world.agents?.[String(args[0])]
      const exists = a && blockNumber >= a.from
      if (functionName === 'ownerOf') {
        if (!exists) throw revert()
        return a.owner
      }
      const live = exists && (a.revokedAt === undefined || blockNumber < a.revokedAt)
      if (functionName === 'hasHumanProof') return live
      if (functionName === 'isProofFresh') return live && blockNumber < a.freshUntil
      if (functionName === 'proofExpiresAt') return 1_900_000_000n
      if (functionName === 'getHumanNullifier') return live ? a.nullifier : 0n
      throw new Error(`unexpected Celo read ${functionName}`)
    },
  }
  const fetch = async (url) => {
    throw new Error(`no fetch expected as of a block: ${url}`)
  }
  return { c: createHoodfiClient({ publicClient: robinhood, celoClients: { celo }, fetch }), calls }
}

/** The Celo block a Robinhood block maps to: the last one at or before its timestamp. */
const celoAt = (rhBlock) => BigInt(celoTimes.findLastIndex((t) => t <= rhTime(rhBlock)))

const JOE = 'joe.hoodfi.eth'
const link = (name, block, id, value = '1') => ({ t: 'text', block, name, key: selfAgentLinkKey(id), value })

// Joe: minted to Alice at 100, linked to agent 7 at 2_000, sold to Bob at 20_000.
const joe = () => ({
  events: [
    { t: 'mint', block: B(100), to: ALICE, name: JOE },
    { t: 'text', block: B(500), name: JOE, key: 'avatar', value: 'x' },
    link(JOE, B(2_000), 7),
    { t: 'transfer', block: B(20_000), from: ALICE, to: BOB, name: JOE },
  ],
  agents: { 7: { owner: ALICE, from: 0n, nullifier: 111n, freshUntil: 1_000_000n } },
})

test('as of a block: not minted, minted but unlinked, linked, then sold', async () => {
  const { c } = client(joe())
  const at = (n) => c.checkHuman(JOE, { blockNumber: B(n) })

  assert.equal((await at(99)).reason, 'not-registered')
  const before = await at(1_999)
  assert.deepEqual([before.verified, before.reason, before.owner], [false, 'no-agent', ALICE])

  const r = await at(2_000)
  assert.equal(r.verified, true)
  assert.equal(r.nullifier, '111')
  assert.equal(r.agentId, '7')
  assert.deepEqual(r.asOf, { robinhoodBlock: B(2_000), celoBlock: celoAt(B(2_000)), timestamp: rhTime(B(2_000)) })

  // Sold: the link record stays, but Bob doesn't own Alice's agent.
  const sold = await at(20_000)
  assert.deepEqual([sold.verified, sold.reason, sold.owner, sold.agentOwner], [false, 'owner-mismatch', BOB, ALICE])
  // The day before the sale it still counted.
  assert.equal((await at(19_999)).verified, true)
})

test('not-linked names the owner\'s own-key agent when the name had not linked it yet', async () => {
  const w = joe()
  w.keyed = { [ALICE.slice(2).toLowerCase()]: 7n }
  const { c } = client(w)
  const r = await c.checkHuman(JOE, { blockNumber: B(1_000) })
  assert.deepEqual([r.verified, r.reason, r.agentId], [false, 'not-linked', '7'])
})

test('an unlink (empty value) and a clearRecords both end the link from their block on', async () => {
  const w = joe()
  w.events.push(link(JOE, B(5_000), 7, ''), link(JOE, B(6_000), 7), { t: 'clear', block: B(8_000), name: JOE })
  const { c } = client(w)
  const at = async (n) => (await c.checkHuman(JOE, { blockNumber: B(n) })).verified
  assert.equal(await at(4_999), true)
  assert.equal(await at(5_000), false)
  assert.equal(await at(6_000), true)
  assert.equal(await at(8_000), false)
})

test('the newest link wins when a name linked two agents', async () => {
  const w = joe()
  w.agents[9] = { owner: ALICE, from: 0n, nullifier: 999n, freshUntil: 1_000_000n }
  w.events.push(link(JOE, B(3_000), 9))
  const { c } = client(w)
  assert.equal((await c.checkHuman(JOE, { blockNumber: B(2_500) })).agentId, '7')
  assert.equal((await c.checkHuman(JOE, { blockNumber: B(3_000) })).agentId, '9')
})

test('Celo is read at the block matching the timestamp: an agent not yet minted, a proof expired or revoked', async () => {
  const w = joe()
  const mid = celoAt(B(2_000))
  w.agents[7] = { owner: ALICE, from: mid + 1n, nullifier: 111n, freshUntil: mid + 2_000n, revokedAt: mid + 3_000n }
  const { c, calls } = client(w)
  // Linked on Robinhood before the agent existed on Celo.
  assert.equal((await c.checkHuman(JOE, { blockNumber: B(2_000) })).reason, 'agent-not-found')
  assert.ok(calls.celoBlocks.every((b) => b === mid))
  // ~1 Celo second later (4 Robinhood blocks a second).
  const ok = await c.checkHuman(JOE, { blockNumber: B(2_000 + 4 * 3) })
  assert.equal(ok.verified, true)
  assert.equal(ok.asOf.celoBlock, celoAt(B(2_012)))
  const expiredAt = celoTimes[Number(mid + 2_000n)]
  const rhExpired = DEPLOY + (expiredAt - 1_700_000_000n) * 4n
  assert.equal((await c.checkHuman(JOE, { blockNumber: rhExpired })).reason, 'proof-expired')
  const revokedAt = celoTimes[Number(mid + 3_000n)]
  assert.equal((await c.checkHuman(JOE, { blockNumber: DEPLOY + (revokedAt - 1_700_000_000n) * 4n })).reason, 'no-human-proof')
})

test('celoBlockNumber overrides the timestamp match', async () => {
  const { c, calls } = client(joe())
  const r = await c.checkHuman(JOE, { blockNumber: B(2_000), celoBlockNumber: 1234 })
  assert.equal(r.asOf.celoBlock, 1234n)
  assert.ok(calls.celoBlocks.every((b) => b === 1234n))
})

test('logs are read in windows under the RPC cap and never past the block asked for', async () => {
  const { c, calls } = client(joe())
  await c.checkHuman(JOE, { blockNumber: B(25_000_000) })
  assert.equal(calls.maxTo, B(25_000_000))
  assert.equal(calls.logs, 3 * 3) // Transfer, TextChanged, VersionChanged; 3 windows of 9M each
})

test('failed reads are inconclusive, never false', async () => {
  for (const fail of ['failLogs', 'failCelo', 'failBlock']) {
    const { c } = client({ ...joe(), [fail]: true })
    const r = await c.checkHuman(JOE, { blockNumber: B(2_000) })
    assert.equal(r.verified, 'inconclusive', fail)
    assert.equal(r.reason, 'read-failed', fail)
  }
})

test('a bad blockNumber throws INVALID_NAME; Self\'s API is never asked', async () => {
  const { c } = client(joe())
  await assert.rejects(c.checkHuman(JOE, { blockNumber: -1 }), { code: 'INVALID_NAME' })
  await assert.rejects(c.checkHuman(JOE, { blockNumber: 'x' }), { code: 'INVALID_NAME' })
  await assert.rejects(c.humansFor([ALICE], { blockNumber: 'x' }), { code: 'INVALID_NAME' })
  // useSelfApi defaults to true; the stub fetch throws if called.
  assert.equal((await c.checkHuman(JOE, { blockNumber: B(2_000) })).verified, true)
})

test('humansFor as of a block: names held then, one entry per person, one registry-wide link scan', async () => {
  const w = joe()
  const SUE = 'sue.hoodfi.eth'
  const ZED = 'zed.hoodfi.eth'
  w.events.push(
    // Alice also holds sue, linked to the same person's second agent: a duplicate when held elsewhere.
    { t: 'mint', block: B(300), to: CAROL, name: SUE },
    link(SUE, B(2_100), 8),
    // zed reaches Carol only after the block we ask about.
    { t: 'mint', block: B(30_000), to: CAROL, name: ZED },
  )
  w.agents[8] = { owner: CAROL, from: 0n, nullifier: 111n, freshUntil: 1_000_000n }
  const { c, calls } = client(w)

  const rows = await c.humansFor([ALICE, BOB, CAROL, ALICE, 'nope'], { blockNumber: B(10_000) })
  assert.deepEqual(
    rows.map((r) => [r.status, r.reason, r.name, r.duplicateOf]),
    [
      ['verified', 'human-verified', JOE, null],
      ['not-verified', 'no-name', null, null], // Bob buys joe later
      ['duplicate', 'human-verified', SUE, ALICE], // same nullifier as Alice's
      ['invalid', 'repeated-wallet', null, null],
      ['invalid', 'invalid-address', null, null],
    ],
  )
  assert.equal(rows[0].checked[0].asOf.robinhoodBlock, B(10_000))
  assert.equal(calls.unfilteredText, 1, 'link records are scanned once for all wallets')

  // After the sale Bob holds joe, but it links Alice's agent.
  const later = await c.humansFor([BOB], { blockNumber: B(25_000) })
  assert.deepEqual([later[0].status, later[0].reason, later[0].name], ['not-verified', 'owner-mismatch', null])
})

test('humansFor as of a block: a failed read makes every wallet inconclusive', async () => {
  const { c } = client({ ...joe(), failLogs: true })
  const rows = await c.humansFor([ALICE, BOB], { blockNumber: B(10_000) })
  assert.deepEqual(rows.map((r) => r.status), ['inconclusive', 'inconclusive'])
})

test('helper sanity: pad + namehash agree with the registry token id', () => {
  const node = namehash(JOE)
  assert.equal(pad(toHex(BigInt(node)), { size: 32 }), node)
})
