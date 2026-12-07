// Offline: proof-of-human checks against a stub Robinhood Chain, a stub Celo registry and a
// stub fetch (Self's API + the HoodFi gateway). Same cases as @asi-names/sdk's human tests,
// plus the HoodFi-only parts: the nullifier, the API hint, and one entry per person.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BaseError, ContractFunctionRevertedError, decodeFunctionData, getAddress, namehash, parseAbi } from 'viem'

import { CONTRACTS, SELF_AGENT_REGISTRIES, createHoodfiClient, dedupeByHuman, selfAgentLinkKey } from '../dist/index.js'

const OWNER = getAddress('0x924F200B13B25Eef95022a8903CB428cF6371124')
const OTHER = getAddress('0xa7f2b8a0ba50b099ee2ad16a91176bed96e103f7')
const THIRD = getAddress('0x837Fa2d033f1F7275452D780a5E54Eda903C1330')
const NULL_A = 111n
const NULL_B = 222n

const revert = () => new BaseError('reverted', { cause: new ContractFunctionRevertedError({ abi: [], functionName: 'x' }) })
const linked = (id, network = 'celo') => ({ [selfAgentLinkKey(id, network)]: '1' })

/**
 * world.names: { 'joe.hoodfi.eth': { owner, texts, logKeys } }
 * world.agents: { '7': { owner, has, fresh, nullifier } }; world.agentKeys: { lowercase addr: id }
 * world.api: { [owner]: [ids] } (Self API hint); world.walletNames: { [wallet]: [names] } (gateway)
 */
function client(world, opts = {}) {
  const byNode = Object.fromEntries(Object.entries(world.names ?? {}).map(([n, v]) => [namehash(n), v]))
  const calls = { logs: 0, api: 0 }
  const robinhood = {
    async readContract({ address, functionName, args }) {
      assert.equal(address, CONTRACTS.registry)
      if (world.failRobinhood) throw new Error('HTTP 429')
      if (functionName === 'ownerOf') {
        const n = byNode[`0x${args[0].toString(16).padStart(64, '0')}`]
        if (!n) throw revert()
        return n.owner
      }
      if (functionName === 'text') return byNode[args[0]]?.texts?.[args[1]] ?? ''
      throw new Error(`unexpected ${functionName}`)
    },
    async getBlockNumber() {
      return 30_000_000n
    },
    async getLogs({ args, fromBlock, toBlock }) {
      calls.logs++
      assert.ok(toBlock - fromBlock < 10_000_000n, 'window over the RPC limit')
      if (world.failLogs) throw new Error('query spans too many blocks')
      if (fromBlock !== 15_164_296n) return []
      return (byNode[args.node]?.logKeys ?? []).map((key) => ({ args: { node: args.node, key, value: '1' } }))
    },
  }
  const celo = {
    async readContract({ address, functionName, args }) {
      assert.equal(address, SELF_AGENT_REGISTRIES.celo.registry)
      if (world.failCelo) throw new Error('429 Too Many Requests')
      if (functionName === 'getAgentId') return world.agentKeys?.[args[0].slice(-40).toLowerCase()] ?? 0n
      const a = world.agents?.[String(args[0])]
      if (functionName === 'ownerOf') {
        if (!a) throw revert()
        return a.owner
      }
      if (functionName === 'hasHumanProof') return a?.has ?? false
      if (functionName === 'isProofFresh') return a?.fresh ?? false
      if (functionName === 'proofExpiresAt') return 1_900_000_000n
      if (functionName === 'getHumanNullifier') return a?.nullifier ?? 0n
      throw new Error(`unexpected ${functionName}`)
    },
  }
  const fetch = async (url) => {
    const u = String(url)
    if (u.startsWith('https://agent-api.self.xyz/')) {
      calls.api++
      if (world.failApi) throw new Error('fetch failed')
      const owner = getAddress(u.split('/').pop())
      const ids = world.api?.[owner] ?? []
      return Response.json({ agents: ids.map((agentId) => ({ agentId, isOwner: true, isVerified: true })), complete: !world.apiIncomplete })
    }
    const m = u.match(/\/owner\/(0x[0-9a-fA-F]{40})\/names$/)
    if (m) {
      if (world.failGateway) return new Response('bad gateway', { status: 502 })
      const names = world.walletNames?.[getAddress(m[1])] ?? []
      return Response.json({ address: m[1], primary: null, primarySource: null, names: names.map((name) => ({ name })) })
    }
    throw new Error(`unexpected fetch ${u}`)
  }
  const c = createHoodfiClient({ publicClient: robinhood, celoClients: { celo }, fetch, ...opts })
  return { c, calls }
}

const good = { owner: OWNER, has: true, fresh: true, nullifier: NULL_A }

test('link key encodes Celo mainnet (0xa4ec) and Sepolia (0xaa044c) as ERC-7930', () => {
  const reg = (n) => SELF_AGENT_REGISTRIES[n].registry.slice(2).toLowerCase()
  assert.equal(selfAgentLinkKey(7), `agent-registration[0x0001000002a4ec14${reg('celo')}][7]`)
  assert.equal(selfAgentLinkKey(5, 'celo-sepolia'), `agent-registration[0x0001000003aa044c14${reg('celo-sepolia')}][5]`)
  assert.throws(() => selfAgentLinkKey('7]'))
})

test('verified: agent keyed by the owner, linked, fresh: carries the nullifier', async () => {
  const { c } = client({
    names: { 'joe.hoodfi.eth': { owner: OWNER, texts: linked(7) } },
    agentKeys: { [OWNER.slice(2).toLowerCase()]: 7n },
    agents: { 7: good },
  })
  const v = await c.checkHuman('JOE.hoodfi.eth')
  assert.equal(v.name, 'joe.hoodfi.eth')
  assert.equal(v.verified, true)
  assert.equal(v.reason, 'human-verified')
  assert.equal(v.agentId, '7')
  assert.equal(v.nullifier, NULL_A.toString())
  assert.equal(v.agentOwner, OWNER)
})

test('linked mode: found through the Self API hint without scanning logs', async () => {
  const { c, calls } = client({
    names: { 'joe.hoodfi.eth': { owner: OWNER, texts: linked(114) } },
    api: { [OWNER]: [114] },
    agents: { 114: good },
  })
  assert.equal((await c.checkHuman('joe.hoodfi.eth')).verified, true)
  assert.equal(calls.logs, 0)
})

test('linked mode: found from link-record history when the API is down', async () => {
  const w = {
    names: { 'joe.hoodfi.eth': { owner: OWNER, texts: linked(12), logKeys: ['avatar', selfAgentLinkKey(12), selfAgentLinkKey(3, 'celo-sepolia')] } },
    agents: { 12: good },
    failApi: true,
  }
  const { c, calls } = client(w)
  const v = await c.checkHuman('joe.hoodfi.eth')
  assert.equal(v.verified, true)
  assert.equal(v.agentId, '12')
  assert.ok(calls.logs >= 2, 'scans in windows')
  // a link later removed (record now empty) doesn't count
  w.names['joe.hoodfi.eth'].texts = {}
  assert.equal((await client(w).c.checkHuman('joe.hoodfi.eth')).reason, 'not-linked')
})

test('a complete API answer with no agents skips the history scan; an incomplete one does not', async () => {
  const w = { names: { 'joe.hoodfi.eth': { owner: OWNER, logKeys: [selfAgentLinkKey(12)], texts: linked(12) } }, agents: { 12: good } }
  const full = client(w)
  // The owner owns agent 12 onchain but the (complete) API lists nothing: the scan is skipped.
  // That can only cost a verdict when the API is wrong, never grant one.
  assert.equal((await full.c.checkHuman('joe.hoodfi.eth')).reason, 'no-agent')
  assert.equal(full.calls.logs, 0)
  const partial = client({ ...w, apiIncomplete: true })
  assert.equal((await partial.c.checkHuman('joe.hoodfi.eth')).verified, true)
  assert.ok(partial.calls.logs > 0)
})

test('useSelfApi: false never calls Self', async () => {
  const { c, calls } = client({ names: { 'joe.hoodfi.eth': { owner: OWNER } }, api: { [OWNER]: [114] } })
  assert.equal((await c.checkHuman('joe.hoodfi.eth', { useSelfApi: false })).reason, 'no-agent')
  assert.equal(calls.api, 0)
})

test('not-registered, no-agent, not-linked (opt-in), and the other network does not count', async () => {
  const { c } = client({
    names: { 'joe.hoodfi.eth': { owner: OWNER, texts: linked(7, 'celo-sepolia') }, 'amy.hoodfi.eth': { owner: OTHER } },
    api: { [OWNER]: [7] },
    agents: { 7: good },
  })
  assert.equal((await c.checkHuman('nobody.hoodfi.eth')).reason, 'not-registered')
  assert.equal((await c.checkHuman('amy.hoodfi.eth')).reason, 'no-agent')
  const v = await c.checkHuman('joe.hoodfi.eth')
  assert.equal(v.reason, 'not-linked')
  assert.equal(v.linkKey, selfAgentLinkKey(7))
})

test('owner-mismatch: a name pointing at someone else\'s proof; a sold name loses the badge', async () => {
  const { c } = client({ names: { 'joe.hoodfi.eth': { owner: OTHER, texts: linked(7) } }, agents: { 7: good } })
  const v = await c.checkHuman('joe.hoodfi.eth', { agentId: 7 })
  assert.equal(v.verified, false)
  assert.equal(v.reason, 'owner-mismatch')
  assert.equal(v.nullifier, null)
})

test('agent-not-found, no-human-proof, proof-expired', async () => {
  const names = { 'joe.hoodfi.eth': { owner: OWNER, texts: { ...linked(8), ...linked(7) } } }
  assert.equal((await client({ names }).c.checkHuman('joe.hoodfi.eth', { agentId: 8 })).reason, 'agent-not-found')
  const at = (a) => client({ names, agents: { 7: { ...good, ...a } } }).c.checkHuman('joe.hoodfi.eth', { agentId: 7 })
  assert.equal((await at({ has: false })).reason, 'no-human-proof')
  assert.equal((await at({ fresh: false })).reason, 'proof-expired')
})

test('failed reads are inconclusive, never false', async () => {
  const names = { 'joe.hoodfi.eth': { owner: OWNER, texts: linked(7) } }
  const celo = await client({ names, failCelo: true }).c.checkHuman('joe.hoodfi.eth')
  assert.equal(celo.verified, 'inconclusive')
  assert.match(celo.detail, /429/)
  assert.equal((await client({ names, failRobinhood: true }).c.checkHuman('joe.hoodfi.eth')).verified, 'inconclusive')
  const logs = await client({ names: { 'joe.hoodfi.eth': { owner: OWNER } }, failLogs: true, failApi: true }).c.checkHuman('joe.hoodfi.eth')
  assert.equal(logs.verified, 'inconclusive')
})

test('malformed names throw INVALID_NAME before any read', async () => {
  const { c } = client({})
  await assert.rejects(c.checkHuman('joe.eth'), { code: 'INVALID_NAME' })
})

test('humansFor: one entry per person, first wallet in input order keeps the spot', async () => {
  const { c } = client({
    names: {
      'joe.hoodfi.eth': { owner: OWNER, texts: linked(7) },
      'joe2.hoodfi.eth': { owner: OTHER, texts: linked(8) }, // same passport, second agent
      'amy.hoodfi.eth': { owner: THIRD, texts: linked(9) },
    },
    api: { [OWNER]: [7], [OTHER]: [8], [THIRD]: [9] },
    agents: {
      7: good,
      8: { ...good, owner: OTHER },
      9: { ...good, owner: THIRD, nullifier: NULL_B },
    },
    walletNames: { [OWNER]: ['joe.hoodfi.eth'], [OTHER]: ['joe2.hoodfi.eth'], [THIRD]: ['amy.hoodfi.eth'] },
  })
  let progress = 0
  const r = await c.humansFor([OTHER, OWNER.toLowerCase(), THIRD, 'nope', OTHER], { onProgress: () => progress++ })
  assert.deepEqual(r.map((x) => x.status), ['verified', 'duplicate', 'verified', 'invalid', 'invalid'])
  assert.equal(r[1].duplicateOf, OTHER)
  assert.equal(r[1].wallet, OWNER)
  assert.equal(r[2].nullifier, NULL_B.toString())
  assert.equal(r[4].reason, 'repeated-wallet')
  assert.equal(progress, 5)
})

test('humansFor: no names, stale names list, and a gateway failure', async () => {
  const { c } = client({
    names: { 'joe.hoodfi.eth': { owner: OTHER, texts: linked(7) } }, // moved to OTHER
    agents: { 7: { ...good, owner: OTHER } },
    walletNames: { [OWNER]: ['joe.hoodfi.eth'] }, // gateway still lists it under OWNER
  })
  const [stale, none] = await c.humansFor([OWNER, THIRD])
  assert.equal(stale.status, 'not-verified')
  // OWNER holds no Self agent (complete answer), which settles it before the stale name is read.
  assert.equal(stale.reason, 'no-agent')
  assert.equal(none.reason, 'no-name')
  const [down] = await client({ failGateway: true }).c.humansFor([OWNER])
  assert.equal(down.status, 'inconclusive')
})

test('humansFor: reports the most useful reason across a wallet\'s names', async () => {
  const { c } = client({
    names: { 'a.hoodfi.eth': { owner: OWNER }, 'b.hoodfi.eth': { owner: OWNER, texts: linked(7), logKeys: [selfAgentLinkKey(7)] } },
    agents: { 7: { ...good, fresh: false } },
    walletNames: { [OWNER]: ['a.hoodfi.eth', 'b.hoodfi.eth'] },
  })
  const [r] = await c.humansFor([OWNER], { useSelfApi: false })
  assert.equal(r.status, 'not-verified')
  assert.equal(r.reason, 'proof-expired')
  assert.equal(r.checked.length, 2)
})

test('dedupeByHuman is pure and leaves non-verified rows alone', () => {
  const row = (wallet, status, nullifier) => ({ wallet, status, nullifier, duplicateOf: null })
  const input = [row('a', 'verified', '1'), row('b', 'not-verified', null), row('c', 'verified', '1')]
  const out = dedupeByHuman(input)
  assert.equal(out[2].status, 'duplicate')
  assert.equal(out[2].duplicateOf, 'a')
  assert.equal(input[2].status, 'verified')
})

test('buildHumanLink: setText on the registry, empty value to unlink', () => {
  const { c } = client({})
  const abi = parseAbi(['function setText(bytes32 node, string key, string value)'])
  const step = c.buildHumanLink({ name: 'joe.hoodfi.eth', agentId: 114, network: 'celo-sepolia' })
  assert.equal(step.to, CONTRACTS.registry)
  assert.equal(step.chainId, 4663)
  assert.deepEqual(decodeFunctionData({ abi, data: step.data }).args, [namehash('joe.hoodfi.eth'), selfAgentLinkKey(114, 'celo-sepolia'), '1'])
  const off = c.buildHumanLink({ name: 'joe.hoodfi.eth', agentId: 114, remove: true })
  assert.equal(decodeFunctionData({ abi, data: off.data }).args[2], '')
  assert.throws(() => c.buildHumanLink({ name: 'joe.hoodfi.eth', agentId: 'x' }), { code: 'INVALID_NAME' })
})

test('humansFor: looks up a wallet\'s agents once, not once per name', async () => {
  const names = {}
  for (let i = 0; i < 12; i++) names[`n${i}.hoodfi.eth`] = { owner: OWNER }
  names['n11.hoodfi.eth'].texts = linked(7)
  const w = { names, api: { [OWNER]: [7] }, agents: { 7: good }, walletNames: { [OWNER]: Object.keys(names) } }
  const { c, calls } = client(w)
  const [r] = await c.humansFor([OWNER])
  assert.equal(r.status, 'verified')
  assert.equal(r.name, 'n11.hoodfi.eth')
  assert.equal(calls.api, 1)
  assert.equal(calls.logs, 0)

  // A wallet with no agent at all: one API call, no name is read.
  const bare = client({ names, walletNames: { [OWNER]: Object.keys(names) } })
  const [none] = await bare.c.humansFor([OWNER])
  assert.equal(none.reason, 'no-agent')
  assert.equal(none.checked.length, 0)
  assert.equal(bare.calls.api, 1)

  // An incomplete API answer falls back to per-name discovery and still finds the link.
  const partial = client({ ...w, api: {}, apiIncomplete: true, names: { ...names, 'n11.hoodfi.eth': { owner: OWNER, texts: linked(7), logKeys: [selfAgentLinkKey(7)] } } })
  const [found] = await partial.c.humansFor([OWNER])
  assert.equal(found.status, 'verified')
})
