import { DEFAULT_ROBINHOOD_RPC, FALLBACK_ROBINHOOD_RPC } from '../chains'
import { type Env, type RateLimiter, envVarOptional } from '../env'
import { wideTransferLogs } from '../transferLogs'

/**
 * Browser-side JSON-RPC proxy for Robinhood Chain.
 *
 * Exists because the chain's own RPC cannot be called from a browser at all. On POST it
 * answers with
 *
 *   access-control-allow-origin: *,*
 *
 * Two layers each append `*`, and a list is not a legal value, so every browser rejects
 * the response. The preflight is clean — OPTIONS returns a single `*` — so it passes CORS
 * and then fails on the real call, which is why it reads as an unrelated wallet fault:
 * measured 12/12 on 2026-09-04, the same from desktop and mobile, while `curl` (which
 * does not enforce CORS) succeeded every time and `eth_chainId` returned 0x1237.
 *
 * It took down far more than it looked like. Every browser read through l2Client, every
 * chain switch, every mint. The visible symptom was our own message telling people to
 * "add Robinhood Chain manually (chain id 4663)" — advice that could not work, aimed at
 * a wallet that was never the problem.
 *
 * Server-to-server has no CORS, so forwarding the call from here and answering with one
 * clean header is the whole fix. Remove this once the upstream header is corrected;
 * nothing else about it is worth keeping.
 */

/** The upstream response's own CORS headers are the bug. Only these are carried over. */
const SAFE_RESPONSE_HEADERS = ['content-type']

/** A JSON-RPC envelope is small. Anything larger is not a call we serve. */
const MAX_BODY_BYTES = 128 * 1024

/** Entries in one JSON-RPC batch. Each is billed as its own call, so each is counted. */
const MAX_BATCH = 100

/**
 * The methods a dapp or a wallet needs to read this chain and send a transaction.
 *
 * Everything else is refused here, because the first endpoint tried is a paid key that
 * answers far more than this: traces, debug, and Alchemy's own `alchemy_*` data APIs.
 * Wallets that added the chain from our site hold this URL as their RPC, so the list is
 * what a wallet calls, not only what our pages call.
 */
const ALLOWED_METHODS = new Set([
  'eth_accounts',
  'eth_blockNumber',
  'eth_call',
  'eth_chainId',
  'eth_createAccessList',
  'eth_estimateGas',
  'eth_feeHistory',
  'eth_gasPrice',
  'eth_getBalance',
  'eth_getBlockByHash',
  'eth_getBlockByNumber',
  'eth_getBlockReceipts',
  'eth_getCode',
  'eth_getLogs',
  'eth_getProof',
  'eth_getStorageAt',
  'eth_getTransactionByHash',
  'eth_getTransactionCount',
  'eth_getTransactionReceipt',
  'eth_maxPriorityFeePerGas',
  'eth_sendRawTransaction',
  'eth_syncing',
  'net_version',
  'web3_clientVersion',
])

/**
 * Origins allowed to spend this worker's RPC budget.
 *
 * Not a security boundary — `Origin` is trivially forged outside a browser, and the
 * upstream is public anyway. It is a spend control: the first endpoint tried is the
 * dedicated keyed one, and without this every visitor to any site could bill their
 * traffic to that key. Browsers always send Origin on a cross-origin POST, so honest
 * callers are unaffected. A script that sends no Origin still gets through, because
 * wallets do the same; the method list and the rate limits below are what bound it.
 */
const ALLOWED_ORIGINS = [
  'https://hoodfi.name',
  'https://www.hoodfi.name',
  'https://build.hoodfi.name',
  'https://hoodfi.eth.limo',
  'https://hoodfi.eth.link',

  /*
   * The embedded wallet's iframe, and it is NOT the site's origin.
   *
   * An email or social login runs inside a cross-origin iframe, and that iframe
   * makes its own RPC calls — it signs against the chain itself rather than
   * borrowing the page's transport. So its requests arrive here stamped
   * `secure.walletconnect.org` and were rejected by a list written before social
   * login existed, when the only caller was the site.
   *
   * What that looked like from the outside: a mint prompted for a signature and
   * then failed with `Magic RPC Error: [-32603] Failed to fetch`, which reads as
   * a wallet defect and is really this 403. Confirmed 2026-09-05 by replaying
   * the POST with each Origin — hoodfi.name 200, secure.walletconnect.org 403 —
   * and by reading the live iframe's origin off the page.
   *
   * Note the failure shape, because it is the same one the upstream RPC bug had
   * and it is why neither is obviously CORS: the OPTIONS preflight returns 204
   * with `access-control-allow-origin: *` and passes, and only the real POST is
   * refused. The browser then reports a bare "Failed to fetch".
   *
   * secure.reown.com is the same product's newer hostname, allowed now so the
   * mint does not break the day AppKit moves to it.
   */
  'https://secure.walletconnect.org',
  'https://secure.reown.com',
]

function originAllowed(origin: string | null): boolean {
  if (!origin) return true // same-origin and server-side callers send none
  if (ALLOWED_ORIGINS.includes(origin)) return true
  // Local development, any port.
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
}

type RpcCall = { id?: unknown; method?: unknown; params?: unknown }

function rpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }
}

/**
 * One caller. IPv6 is cut to its /64, which is what a single connection is handed:
 * counting full addresses would give one machine an endless supply of fresh limits.
 */
export function callerKey(ip: string | null): string {
  if (!ip) return 'unknown'
  if (!ip.includes(':')) return ip
  const [head = '', tail] = ip.toLowerCase().split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length)
  return [...left, ...Array<string>(zeros).fill('0'), ...right]
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':')
}

/** True when under the limit. A missing or failing limiter never takes the site down. */
async function underLimit(limiter: RateLimiter | undefined, key: string, calls: number) {
  if (!limiter) return true
  try {
    return (await limiter.limit({ key, delta: calls })).success
  } catch (error) {
    console.error('rate limiter failed, allowing:', error)
    return true
  }
}

export async function postRpc(request: Request, env: Env): Promise<Response> {
  if (!originAllowed(request.headers.get('origin'))) {
    return Response.json({ error: 'Origin not allowed' }, { status: 403 })
  }

  const body = await request.text()
  if (body.length > MAX_BODY_BYTES) {
    return Response.json({ error: 'Request too large' }, { status: 413 })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return Response.json({ error: 'Expected a JSON-RPC body' }, { status: 400 })
  }

  const calls = (Array.isArray(parsed) ? parsed : [parsed]) as (RpcCall | null)[]
  if (calls.length === 0 || calls.some((call) => typeof call?.method !== 'string')) {
    return Response.json({ error: 'Expected a JSON-RPC body' }, { status: 400 })
  }
  if (calls.length > MAX_BATCH) {
    return Response.json({ error: `At most ${MAX_BATCH} calls per batch` }, { status: 413 })
  }

  // -32601 with a 200, which is how a node says it. viem and wallets probe for optional
  // methods and fall back on exactly this answer; an HTTP error would read as an outage.
  // One refused call refuses its batch, so no caller gets a partly answered one.
  const refused = calls.find((call) => !ALLOWED_METHODS.has(call!.method as string))
  if (refused) {
    const answers = calls.map((call) =>
      rpcError(call!.id, -32601, `Method not supported by this endpoint: ${String(refused.method).slice(0, 64)}`)
    )
    return Response.json(Array.isArray(parsed) ? answers : answers[0])
  }

  const caller = callerKey(request.headers.get('cf-connecting-ip'))
  if (!(await underLimit(env.RPC_CALLER_LIMIT, caller, calls.length))) {
    return Response.json(rpcError(null, -32005, 'Too many requests, try again in a minute'), {
      status: 429,
      headers: { 'retry-after': '60' },
    })
  }

  // The site's own wide log reads, which no upstream reliably answers. See transferLogs.ts.
  if (!Array.isArray(parsed) && calls[0]!.method === 'eth_getLogs') {
    try {
      const logs = await wideTransferLogs(calls[0]!.params, env)
      if (logs) return Response.json({ jsonrpc: '2.0', id: calls[0]!.id ?? null, result: logs })
    } catch {
      // Not logged raw: a viem error carries the keyed URL. Upstream gets its chance below.
      console.error('transfer index read failed, trying upstream')
    }
  }

  // The paid key has a ceiling of its own, across all callers, because a caller with many
  // addresses is many callers. Past it the site keeps working on the public endpoints.
  const keyed = envVarOptional('ROBINHOOD_RPC_URL', env)
  const dedicated =
    keyed && (await underLimit(env.RPC_KEY_LIMIT, 'dedicated', calls.length)) ? keyed : undefined

  // Log reads go to the public RPC first: it takes the 9M-block ranges /manage asks for,
  // and the dedicated one refuses more than 10,000 blocks from 2027-02-01.
  const readsLogs = calls.some((call) => call!.method === 'eth_getLogs')
  const urls = (
    readsLogs
      ? [DEFAULT_ROBINHOOD_RPC, dedicated, FALLBACK_ROBINHOOD_RPC]
      : [dedicated, DEFAULT_ROBINHOOD_RPC, FALLBACK_ROBINHOOD_RPC]
  ).filter((url): url is string => Boolean(url))

  let lastStatus = 502
  for (const url of urls) {
    let upstream: Response
    try {
      upstream = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: AbortSignal.timeout(10_000),
      })
    } catch {
      continue // network error or timeout — try the next endpoint
    }

    // 429 and 5xx are the shared-egress rate limit this worker is known to collect.
    // Anything else, including a JSON-RPC error, is a real answer and belongs to the
    // caller: a revert is not a reason to retry against another endpoint.
    if (upstream.status === 429 || upstream.status >= 500) {
      lastStatus = upstream.status
      continue
    }
    // 401 and 403 are about us, not the call: a dead key, a spent quota (Blockhash), or the
    // bot challenge the public RPC serves to Workers. Passed on, they broke every site read.
    if (upstream.status === 401 || upstream.status === 403) {
      lastStatus = 502
      continue
    }
    // The dedicated RPC answers 400 to a log range over 10,000 blocks. Another may take it.
    if (readsLogs && url === dedicated && upstream.status === 400) {
      lastStatus = 502
      continue
    }

    const headers = new Headers()
    for (const name of SAFE_RESPONSE_HEADERS) {
      const value = upstream.headers.get(name)
      if (value) headers.set(name, value)
    }
    // Deliberately a new Response rather than a passthrough. Returning `upstream`
    // directly would carry its `access-control-allow-origin: *,*` straight to the
    // browser and reproduce the exact bug this exists to route around.
    return new Response(upstream.body, { status: upstream.status, headers })
  }

  // Never echo the upstream URL: one of them carries an API key, and a raw error
  // is how a keyed endpoint ends up in someone's console.
  return Response.json({ error: 'Upstream RPC unavailable' }, { status: lastStatus })
}
