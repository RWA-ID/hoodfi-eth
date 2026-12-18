import { type Address, parseAbiItem } from 'viem'

import { robinhoodClient, robinhoodLogsClient } from './chain'
import { type Env, envVar } from './env'
import { type LogSource, type StoredLog } from './logIndex'

/**
 * The registry's log indexes, written by hoodfi-gateway's cron (gateway/src/logSources.ts)
 * into the shared LOG_INDEX namespace. The keys and the shape of `a` must match it.
 */

/** Alchemy's PAYG eth_getLogs cap from 2027-02-01. */
const DEDICATED_WINDOW = 10_000n
/** Robinhood Chain's public RPC refuses more than 10M blocks. */
const PUBLIC_WINDOW = 9_000_000n
/** The L2Registry's deploy block on Robinhood Chain. */
const REGISTRY_DEPLOY_BLOCK = 15164296n

const transferEvent = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)')
const addressChangedEvent = parseAbiItem('event AddressChanged(bytes32 indexed node, uint256 coinType, bytes newAddress)')

type Log = { blockNumber: bigint | null; logIndex: number | null; transactionHash: string | null }
const stored = (log: Log, a: Record<string, string>): StoredLog => ({
  b: String(log.blockNumber ?? 0n),
  i: log.logIndex ?? 0,
  tx: log.transactionHash ?? '',
  a,
})

function registrySource(
  env: Env,
  name: string,
  read: (client: ReturnType<typeof robinhoodClient>, registry: Address, fromBlock: bigint, toBlock: bigint) => Promise<StoredLog[]>
): LogSource {
  const registry = envVar('L2_REGISTRY_ADDRESS', env) as Address
  const keyed = robinhoodClient(env)
  const bulk = robinhoodLogsClient() as unknown as typeof keyed
  return {
    key: `logs:${name}:${registry.toLowerCase()}:v1`,
    fromBlock: REGISTRY_DEPLOY_BLOCK,
    confirmations: 200n,
    latest: () => keyed.getBlockNumber(),
    tail: (from, to) => read(keyed, registry, from, to),
    tailWindow: DEDICATED_WINDOW,
    bulk: (from, to) => read(bulk, registry, from, to),
    bulkWindow: PUBLIC_WINDOW,
  }
}

export const transfersSource = (env: Env) =>
  registrySource(env, 'transfers', async (client, address, fromBlock, toBlock) =>
    (await client.getLogs({ address, event: transferEvent, fromBlock, toBlock })).map((l) =>
      stored(l, { from: l.args.from ?? '', to: l.args.to ?? '', tokenId: String(l.args.tokenId ?? 0n) })
    )
  )

export const addressChangesSource = (env: Env) =>
  registrySource(env, 'address-changes', async (client, address, fromBlock, toBlock) =>
    (await client.getLogs({ address, event: addressChangedEvent, fromBlock, toBlock })).map((l) =>
      stored(l, { node: l.args.node ?? '', coinType: String(l.args.coinType ?? 0n) })
    )
  )
