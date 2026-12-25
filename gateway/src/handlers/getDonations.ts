import { type Env, envVar } from '../env'
import { isStored } from '../logIndex'

/**
 * The donation ledger, from the KV copy only.
 *
 * Donations closed on 2026-10-27, so the ledger is final: nothing refreshes it and nothing
 * here reads Ethereum. www.hoodfi.name no longer shows it. The route stays because the
 * IPFS copy of the site (hoodfi.eth) still does. Do not delete the `logs:donations:` key.
 *
 * Every row carries its transaction hash, so each can be checked against Etherscan.
 */
export async function getDonations(env: Env): Promise<Response> {
  try {
    const key = `logs:donations:${envVar('DONATIONS_ADDRESS', env).toLowerCase()}:v1`
    const index = await env.LOG_INDEX?.get(key, 'json')
    if (!isStored(index)) throw new Error('donation ledger missing from KV')

    const donations = index.logs.map((log) => ({
      donor: log.a.donor,
      numYears: log.a.numYears,
      ethPaid: log.a.ethPaid,
      totalYears: log.a.totalYears,
      txHash: log.tx,
      blockNumber: log.b,
    }))
    return Response.json(
      { donations },
      { headers: { 'Cache-Control': 'public, max-age=3600, s-maxage=3600' } }
    )
  } catch (error) {
    // Never an empty array on failure: an unreadable ledger must not look like an empty one.
    console.error('donation ledger read failed:', error)
    return Response.json({ message: 'Could not read the donation ledger' }, { status: 502 })
  }
}
