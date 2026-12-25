import { afterEach, expect, test } from 'bun:test'
import { createPublicClient, http, parseAbiItem } from 'viem'

import type { Env } from './env'
import { postRpc } from './handlers/postRpc'

const REGISTRY = '0xf2bABA012244bdD7445129597350054E1B3aEe5C'
const A = '0x5557d68555B1D851B8088fC49b0420F408a70Ef5'
const B = '0x000000000000000000000000000000000000dEaD'
const ZERO = '0x0000000000000000000000000000000000000000'
const tx = `0x${'ab'.repeat(32)}`
const index = {
  v: 1,
  to: '30000000',
  logs: [
    { b: '16000000', i: 1, tx, a: { from: ZERO, to: A, tokenId: '7' } },
    { b: '17000000', i: 2, tx, a: { from: A, to: B, tokenId: '7' } },
    { b: '26000000', i: 3, tx, a: { from: ZERO, to: A, tokenId: '9' } },
  ],
}
const env = {
  L2_REGISTRY_ADDRESS: REGISTRY,
  LOG_INDEX: { get: async () => index, put: async () => {} },
} as unknown as Env
const event = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)')
const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

/** A viem client whose transport is /rpc itself, as in the browser. Upstream always refuses. */
function setup() {
  const upstream: string[] = []
  globalThis.fetch = (async (input: RequestInfo, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.startsWith('https://gw.example')) return postRpc(new Request(input, init), env)
    upstream.push(url)
    return new Response('<html>', { status: 403 })
  }) as unknown as typeof fetch
  const client = createPublicClient({ transport: http('https://gw.example/rpc', { retryCount: 0 }) })
  return { client, upstream }
}

test('the site reads a wallet names from the index, with no upstream call', async () => {
  const { client, upstream } = setup()
  const read = (args: object, fromBlock = 15164296n, toBlock = 24164295n) =>
    client.getLogs({ address: REGISTRY, event, args, fromBlock, toBlock })
  const got = await read({ to: A })
  expect(got.map((l) => [l.args.from, l.args.to, l.args.tokenId, l.blockNumber])).toEqual([[ZERO, A, 7n, 16000000n]])
  expect((await read({ to: A }, 24164296n, 30000000n)).map((l) => l.args.tokenId)).toEqual([9n])
  expect((await read({ from: ZERO, tokenId: 7n })).length).toBe(1)
  expect((await read({ to: A, tokenId: 9n })).length).toBe(0)
  expect((await read({ to: [A, B] })).length).toBe(2)
  expect(upstream).toEqual([])
})

test('narrow ranges, other events and other contracts still go upstream', async () => {
  const { client, upstream } = setup()
  const other = parseAbiItem('event Approval(address indexed owner, address indexed spender, uint256 indexed id)')
  const wide = { fromBlock: 15164296n, toBlock: 24164295n }
  await expect(client.getLogs({ address: REGISTRY, event, fromBlock: 1n, toBlock: 10_000n })).rejects.toThrow()
  await expect(client.getLogs({ address: REGISTRY, event: other, ...wide })).rejects.toThrow()
  await expect(client.getLogs({ address: B, event, ...wide })).rejects.toThrow()
  await expect(client.getLogs({ address: REGISTRY, event, fromBlock: 1n, toBlock: 20_000_000n })).rejects.toThrow()
  expect(upstream.length).toBeGreaterThanOrEqual(4)
})

test('an index that cannot be brought up to date is an error, not a short list', async () => {
  const { client } = setup()
  await expect(
    client.getLogs({ address: REGISTRY, event, args: { to: A }, fromBlock: 25000000n, toBlock: 33000000n })
  ).rejects.toThrow()
}, 60_000)
