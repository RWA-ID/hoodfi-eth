import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import type { Env } from '../env'
import { callerKey, postRpc } from './postRpc'

const KEYED = 'https://keyed.example/v2/secret-key'
const realFetch = globalThis.fetch
let hits: { url: string; body: string }[] = []
let answer: (url: string) => Response

beforeEach(() => {
  hits = []
  answer = () => Response.json({ jsonrpc: '2.0', id: 1, result: '0x1237' })
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    hits.push({ url: String(url), body: String(init.body) })
    return answer(String(url))
  }) as unknown as typeof fetch
})
afterEach(() => {
  globalThis.fetch = realFetch
})

const limiter = (success: boolean, seen: unknown[] = []) => ({
  limit: async (options: { key: string; delta?: number }) => {
    seen.push(options)
    return { success }
  },
})
const env = (extra: Partial<Env> = {}) => ({ ROBINHOOD_RPC_URL: KEYED, ...extra }) as Env
const call = (method: string, id = 1) => ({ jsonrpc: '2.0', id, method, params: [] })
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('https://gw.example/rpc', {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

describe('/rpc', () => {
  test('forwards an allowed call to the keyed RPC, body untouched', async () => {
    const body = JSON.stringify(call('eth_call'))
    const res = await postRpc(post(body), env())
    expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 1, result: '0x1237' })
    expect(hits).toEqual([{ url: KEYED, body }])
  })

  test('refuses other methods as a node would, without an upstream call', async () => {
    for (const method of ['alchemy_getTokenBalances', 'debug_traceCall', 'trace_block', 'getTokenAccountsByOwner']) {
      const res = await postRpc(post(call(method, 7)), env())
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ id: 7, error: { code: -32601 } })
    }
    expect(hits).toEqual([])
  })

  test('a refused method cannot hide in a batch', async () => {
    const res = await postRpc(post([call('eth_call', 1), call('alchemy_getTokenBalances', 2)]), env())
    const answers = (await res.json()) as { id: number }[]
    expect(answers.map((a) => a.id)).toEqual([1, 2])
    expect(hits).toEqual([])
  })

  test('rejects junk and oversized batches', async () => {
    for (const body of ['nope', 'null', '[]', '[null]', '{}', '{"method":1}']) {
      expect((await postRpc(post(body), env())).status).toBe(400)
    }
    expect((await postRpc(post(Array.from({ length: 101 }, () => call('eth_call'))), env())).status).toBe(413)
    expect(hits).toEqual([])
  })

  test('a caller over the limit gets 429, and a batch counts every call', async () => {
    const seen: unknown[] = []
    const res = await postRpc(
      post([call('eth_call'), call('eth_chainId')], { 'cf-connecting-ip': '203.0.113.9' }),
      env({ RPC_CALLER_LIMIT: limiter(false, seen) })
    )
    expect(res.status).toBe(429)
    expect(seen).toEqual([{ key: '203.0.113.9', delta: 2 }])
    expect(hits).toEqual([])
  })

  test('past the key ceiling it serves from the public RPC, not the paid one', async () => {
    const res = await postRpc(post(call('eth_call')), env({ RPC_KEY_LIMIT: limiter(false) }))
    expect(res.status).toBe(200)
    expect(hits.map((h) => h.url)).toEqual(['https://rpc.mainnet.chain.robinhood.com'])
  })

  test('a broken limiter does not take the site down', async () => {
    const broken = { limit: async () => { throw new Error('down') } }
    const res = await postRpc(post(call('eth_call')), env({ RPC_CALLER_LIMIT: broken, RPC_KEY_LIMIT: broken }))
    expect(res.status).toBe(200)
  })

  test('log reads try the public RPC first, then the keyed one', async () => {
    answer = (url) => (url === KEYED ? Response.json({ result: [] }) : new Response('', { status: 429 }))
    expect((await postRpc(post(call('eth_getLogs')), env())).status).toBe(200)
    expect(hits.map((h) => h.url)).toEqual(['https://rpc.mainnet.chain.robinhood.com', KEYED])
  })

  test('a refused key or a bot challenge moves on to the next RPC', async () => {
    for (const status of [401, 403]) {
      hits.length = 0
      answer = (url) => (url === KEYED ? new Response('<html>', { status }) : Response.json({ result: '0x1' }))
      expect((await postRpc(post(call('eth_call')), env())).status).toBe(200)
      expect(hits.map((h) => h.url)).toEqual([KEYED, 'https://rpc.mainnet.chain.robinhood.com'])
    }
    answer = () => new Response('<html>', { status: 403 })
    expect((await postRpc(post(call('eth_call')), env())).status).toBe(502)
  })

  test('a log range the keyed RPC refuses goes on to the last one', async () => {
    answer = (url) =>
      url === KEYED
        ? new Response('{}', { status: 400 })
        : url.includes('blockscout')
          ? Response.json({ result: [] })
          : new Response('<html>', { status: 403 })
    expect((await postRpc(post(call('eth_getLogs')), env())).status).toBe(200)
    expect(hits.length).toBe(3)
  })

  test('refuses foreign origins and never returns the key', async () => {
    expect((await postRpc(post(call('eth_call'), { origin: 'https://evil.example' }), env())).status).toBe(403)
    answer = () => new Response('', { status: 500 })
    const res = await postRpc(post(call('eth_call'), { origin: 'https://www.hoodfi.name' }), env())
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain('secret-key')
  })
})

test('callerKey groups an IPv6 /64 and keeps IPv4 whole', () => {
  expect(callerKey('203.0.113.9')).toBe('203.0.113.9')
  expect(callerKey('2402:8780:1068:35ee:6871:7218:ca46:6b13')).toBe('2402:8780:1068:35ee')
  expect(callerKey('2402:8780:1068:35ee::1')).toBe('2402:8780:1068:35ee')
  expect(callerKey('2001:db8::1')).toBe('2001:db8:0:0')
  expect(callerKey(null)).toBe('unknown')
})
