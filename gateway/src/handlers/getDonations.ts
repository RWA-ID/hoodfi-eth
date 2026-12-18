import { type Env } from '../env'
import { readLogs } from '../logIndex'
import { donationsSource } from '../logSources'

/**
 * The donation ledger, read from mainnet logs.
 *
 * This lives on the worker rather than in the browser because a wide `eth_getLogs`
 * needs an archive-capable endpoint, and the only way to give the browser one is to
 * publish the key in the bundle — `NEXT_PUBLIC_*` is inlined at build time. The worker
 * already holds MAINNET_RPC_URL as a secret, so proxying keeps the key private and
 * leaves nothing worth stealing in the client.
 *
 * Every row still carries its transaction hash, so the feed remains checkable against
 * Etherscan by anyone who doesn't want to take our word for it.
 */
export async function getDonations(env: Env): Promise<Response> {
  try {
    // From the KV index plus the blocks since. See ../logIndex.ts.
    const logs = await readLogs(donationsSource(env), env.LOG_INDEX)

    const donations = logs.map((log) => ({
      donor: log.a.donor,
      numYears: log.a.numYears,
      ethPaid: log.a.ethPaid,
      totalYears: log.a.totalYears,
      txHash: log.tx,
      blockNumber: log.b,
    }))

    return Response.json(
      { donations },
      {
        headers: {
          // Short enough that a fresh donation shows up quickly, long enough that the
          // feed's 60s client poll doesn't bill an archive query every time.
          'Cache-Control': 'public, max-age=30, s-maxage=30',
        },
      }
    )
  } catch (error) {
    // Never an empty array on failure. An empty ledger and an unreachable one look
    // identical to the client, and "no donations yet" is the more believable lie —
    // which is exactly how this went unnoticed in the first place.
    console.error('donations getLogs failed:', error)
    return Response.json(
      { message: 'Could not read donation logs from mainnet' },
      { status: 502 }
    )
  }
}
