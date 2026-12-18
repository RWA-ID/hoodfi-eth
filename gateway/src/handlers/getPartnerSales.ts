import { isAddress } from 'viem'

import { type Env } from '../env'
import { readLogs } from '../logIndex'
import { partnerSalesSource } from '../logSources'

/**
 * A partner's sales, read from the router's own logs.
 *
 * On the worker for the same reason as the donation ledger: a wide `getLogs` needs an
 * archive-capable endpoint and the browser cannot be given one without inlining the key
 * into the bundle. Robinhood Chain adds a second reason — its public RPC answers POST
 * with a duplicated `access-control-allow-origin: *,*` that every browser rejects, so a
 * page cannot read these logs directly however the key is handled.
 *
 * Sales are few, so every sale is indexed once and filtered here. Every row carries its transaction hash: the dashboard's
 * numbers are the partner's to verify on the explorer, not ours to assert.
 */
export async function getPartnerSales(partner: string, env: Env): Promise<Response> {
  if (!isAddress(partner)) {
    return Response.json({ message: 'Not an address' }, { status: 400 })
  }

  const source = partnerSalesSource(env)
  if (!source) {
    return Response.json({ message: 'Partner router not configured' }, { status: 503 })
  }

  try {
    // Every sale, from the KV index plus the blocks since. See ../logIndex.ts.
    const logs = await readLogs(source, env.LOG_INDEX)
    const sales = logs
      .filter((log) => log.a.partner.toLowerCase() === partner.toLowerCase())
      .map((log) => ({
        label: log.a.label,
        buyer: log.a.buyer,
        pricePaid: log.a.pricePaid,
        baseFee: log.a.baseFee,
        partnerShare: log.a.partnerShare,
        txHash: log.tx,
        blockNumber: log.b,
      }))

    // Totals here rather than in the browser so the dashboard cannot disagree with the
    // rows it is showing — one pass over one array, computed once.
    const totals = sales.reduce(
      (acc, s) => ({
        count: acc.count + 1,
        gross: acc.gross + BigInt(s.pricePaid),
        earned: acc.earned + BigInt(s.partnerShare),
      }),
      { count: 0, gross: 0n, earned: 0n }
    )

    return Response.json(
      {
        sales,
        totals: {
          count: totals.count,
          gross: String(totals.gross),
          earned: String(totals.earned),
        },
      },
      { headers: { 'Cache-Control': 'public, max-age=30, s-maxage=30' } }
    )
  } catch (error) {
    // Never an empty list on failure. A partner with no sales and an unreachable RPC look
    // identical to the client, and "no sales yet" is the more believable lie — which is
    // how the donation ledger's outage went unnoticed.
    console.error('partner sales getLogs failed:', error)
    return Response.json(
      { message: 'Could not read sales from Robinhood Chain' },
      { status: 502 }
    )
  }
}
