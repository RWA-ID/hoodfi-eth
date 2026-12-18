import { type Address, parseAbiItem } from 'viem'

import { type Env, envVar, envVarOptional } from './env'
import { type LogSource, type StoredLog, readLogs } from './logIndex'
import { mainnetClient, robinhoodBulkClient, robinhoodClient } from './rpc'

/** Alchemy's PAYG eth_getLogs cap from 2027-02-01. */
const DEDICATED_WINDOW = 10_000n
/** Robinhood Chain's public RPC refuses more than 10M blocks; this leaves room. */
const ROBINHOOD_PUBLIC_WINDOW = 9_000_000n

/** The L2Registry's deploy block on Robinhood Chain: no Transfer can predate it. */
const REGISTRY_DEPLOY_BLOCK = 15164296n
/** HoodfiPartnerRouter deploy block: nothing before it can hold a sale. */
const PARTNER_ROUTER_DEPLOY_BLOCK = 68081151n
/** HoodfiDonations v2 deploy block: nothing before it can hold a donation. */
const DONATIONS_DEPLOY_BLOCK = 25698544n

const transferEvent = parseAbiItem(
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)'
)
const addressChangedEvent = parseAbiItem(
  'event AddressChanged(bytes32 indexed node, uint256 coinType, bytes newAddress)'
)
const registrationEvent = parseAbiItem(
  'event PartnerRegistration(address indexed partner, address indexed buyer, bytes32 indexed node, string label, uint256 pricePaid, uint256 baseFee, uint256 partnerShare, uint256 platformCut)'
)
const donatedEvent = parseAbiItem(
  'event Donated(address indexed donor, uint256 numYears, uint256 ethPaid, uint256 newExpiry, uint256 creditsTotal, uint256 totalYears)'
)

type Log = { blockNumber: bigint | null; logIndex: number | null; transactionHash: string | null }

function stored(log: Log, a: Record<string, string>): StoredLog {
  return { b: String(log.blockNumber ?? 0n), i: log.logIndex ?? 0, tx: log.transactionHash ?? '', a }
}

/**
 * Every Transfer on the hoodfi registry: who received which name. Also read by the MCP
 * worker; keep the key and the shape of `a` in step with hoodfi-eth/mcp/src/logSources.ts.
 */
export function transfersSource(env: Env): LogSource {
  const registry = envVar('L2_REGISTRY_ADDRESS', env) as Address
  const keyed = robinhoodClient(env)
  const bulk = robinhoodBulkClient()
  const read = (client: typeof keyed) => async (fromBlock: bigint, toBlock: bigint) =>
    (await client.getLogs({ address: registry, event: transferEvent, fromBlock, toBlock })).map((l) =>
      stored(l, { from: l.args.from ?? '', to: l.args.to ?? '', tokenId: String(l.args.tokenId ?? 0n) })
    )
  return {
    key: `logs:transfers:${registry.toLowerCase()}:v1`,
    fromBlock: REGISTRY_DEPLOY_BLOCK,
    confirmations: 200n,
    latest: () => keyed.getBlockNumber(),
    tail: read(keyed),
    tailWindow: DEDICATED_WINDOW,
    bulk: read(bulk as unknown as typeof keyed),
    bulkWindow: ROBINHOOD_PUBLIC_WINDOW,
  }
}

/**
 * Every address-record change on the registry. Read by the MCP worker (same KV
 * namespace) to warn when a name's address changed recently; keep the key and the
 * shape of `a` in step with hoodfi-eth/mcp/src/logSources.ts.
 */
export function addressChangesSource(env: Env): LogSource {
  const registry = envVar('L2_REGISTRY_ADDRESS', env) as Address
  const keyed = robinhoodClient(env)
  const bulk = robinhoodBulkClient()
  const read = (client: typeof keyed) => async (fromBlock: bigint, toBlock: bigint) =>
    (await client.getLogs({ address: registry, event: addressChangedEvent, fromBlock, toBlock })).map((l) =>
      stored(l, { node: l.args.node ?? '', coinType: String(l.args.coinType ?? 0n) })
    )
  return {
    key: `logs:address-changes:${registry.toLowerCase()}:v1`,
    fromBlock: REGISTRY_DEPLOY_BLOCK,
    confirmations: 200n,
    latest: () => keyed.getBlockNumber(),
    tail: read(keyed),
    tailWindow: DEDICATED_WINDOW,
    bulk: read(bulk as unknown as typeof keyed),
    bulkWindow: ROBINHOOD_PUBLIC_WINDOW,
  }
}

/** Every sale through the partner router. Null when the router isn't configured. */
export function partnerSalesSource(env: Env): LogSource | null {
  const router = envVarOptional('PARTNER_ROUTER_ADDRESS', env) as Address | undefined
  if (!router) return null
  const configured = envVarOptional('PARTNER_ROUTER_DEPLOY_BLOCK', env)
  const keyed = robinhoodClient(env)
  const bulk = robinhoodBulkClient()
  const read = (client: typeof keyed) => async (fromBlock: bigint, toBlock: bigint) =>
    (await client.getLogs({ address: router, event: registrationEvent, fromBlock, toBlock })).map((l) =>
      stored(l, {
        partner: l.args.partner ?? '',
        label: l.args.label ?? '',
        buyer: l.args.buyer ?? '',
        pricePaid: String(l.args.pricePaid ?? 0n),
        baseFee: String(l.args.baseFee ?? 0n),
        partnerShare: String(l.args.partnerShare ?? 0n),
      })
    )
  return {
    key: `logs:partner-sales:${router.toLowerCase()}:v1`,
    fromBlock: configured ? BigInt(configured) : PARTNER_ROUTER_DEPLOY_BLOCK,
    confirmations: 200n,
    latest: () => keyed.getBlockNumber(),
    tail: read(keyed),
    tailWindow: DEDICATED_WINDOW,
    bulk: read(bulk as unknown as typeof keyed),
    bulkWindow: ROBINHOOD_PUBLIC_WINDOW,
  }
}

/** Every donation on mainnet. Public mainnet RPCs refuse old logs, so bulk is the dedicated RPC too. */
export function donationsSource(env: Env): LogSource {
  const address = envVar('DONATIONS_ADDRESS', env) as Address
  const configured = envVarOptional('DONATIONS_DEPLOY_BLOCK', env)
  const client = mainnetClient(env)
  const read = async (fromBlock: bigint, toBlock: bigint) =>
    (await client.getLogs({ address, event: donatedEvent, fromBlock, toBlock })).map((l) =>
      stored(l, {
        donor: l.args.donor ?? '',
        numYears: String(l.args.numYears ?? 0n),
        ethPaid: String(l.args.ethPaid ?? 0n),
        totalYears: String(l.args.totalYears ?? 0n),
      })
    )
  return {
    key: `logs:donations:${address.toLowerCase()}:v1`,
    fromBlock: configured ? BigInt(configured) : DONATIONS_DEPLOY_BLOCK,
    confirmations: 64n,
    latest: () => client.getBlockNumber(),
    tail: read,
    tailWindow: DEDICATED_WINDOW,
    bulk: read,
    bulkWindow: DEDICATED_WINDOW,
  }
}

/** Cron: top up every index. One failing doesn't stop the others; each is logged. */
export async function refreshLogIndexes(env: Env): Promise<Record<string, string>> {
  const sources: [string, () => LogSource | null][] = [
    ['transfers', () => transfersSource(env)],
    ['address-changes', () => addressChangesSource(env)],
    ['partner-sales', () => partnerSalesSource(env)],
    ['donations', () => donationsSource(env)],
  ]
  const out: Record<string, string> = {}
  for (const [name, make] of sources) {
    try {
      const source = make()
      if (!source) continue
      out[name] = `${(await readLogs(source, env.LOG_INDEX, { persist: true })).length} logs`
    } catch (error) {
      out[name] = 'failed'
      console.error(`log index ${name} refresh failed:`, error)
    }
  }
  return out
}
