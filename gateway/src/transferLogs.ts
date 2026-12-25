import { type Hex, encodeEventTopics, numberToHex, parseAbi } from 'viem'

import type { Env } from './env'
import { type StoredLog, isStored, readLogs } from './logIndex'
import { transfersSource } from './logSources'

/**
 * Answers a wide `eth_getLogs` for the registry's Transfer event from the KV log index.
 *
 * /manage finds a wallet's names by reading Transfers in 9M-block windows. The dedicated RPC
 * refuses more than 10,000 blocks and the public ones challenge Workers, so on 2026-12-25 no
 * upstream could serve them. The index already holds every one of these logs.
 *
 * Returns null for any other query, which then goes upstream as before. `blockHash` and
 * `transactionIndex` are null because the index does not keep them: that is why narrow
 * ranges, which an RPC can answer in full, are left to the RPC.
 */

const abi = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)'])
const [TRANSFER] = encodeEventTopics({ abi, eventName: 'Transfer' }) as [Hex]
/** The widest range the dedicated RPC answers. */
const RPC_WINDOW = 10_000n

const HEX = /^0x[0-9a-f]+$/i
const pad = (address: string) => `0x${address.slice(2).toLowerCase().padStart(64, '0')}`

function topicsOf(log: StoredLog): string[] {
  return [TRANSFER, pad(log.a.from), pad(log.a.to), numberToHex(BigInt(log.a.tokenId), { size: 32 })]
}

/** One position of a topic filter: null matches anything, an array matches any of its members. */
function matches(filter: unknown, topic: string): boolean {
  if (filter === null || filter === undefined) return true
  const options = Array.isArray(filter) ? filter : [filter]
  return options.length === 0 || options.some((o) => String(o).toLowerCase() === topic)
}

export async function wideTransferLogs(params: unknown, env: Env): Promise<unknown[] | null> {
  const registry = env.L2_REGISTRY_ADDRESS
  const query = (Array.isArray(params) ? params[0] : null) as Record<string, unknown> | null
  if (!registry || !env.LOG_INDEX || !query) return null
  const { address, topics, fromBlock, toBlock } = query
  if (typeof address !== 'string' || address.toLowerCase() !== registry.toLowerCase()) return null
  if (!Array.isArray(topics) || topics.length > 4) return null
  if (typeof topics[0] !== 'string' || topics[0].toLowerCase() !== TRANSFER) return null
  if (typeof fromBlock !== 'string' || !HEX.test(fromBlock)) return null
  if (typeof toBlock !== 'string' || !HEX.test(toBlock)) return null
  const from = BigInt(fromBlock)
  const to = BigInt(toBlock)
  if (to - from < RPC_WINDOW) return null

  // A window that ends inside the index needs no RPC call at all. Only the newest one does.
  const source = transfersSource(env)
  // Two names were minted before the index starts. Never pass off a partial list as complete.
  if (from < source.fromBlock) return null
  const index = await env.LOG_INDEX.get(source.key, 'json')
  const logs =
    isStored(index) && to <= BigInt(index.to) ? index.logs : await readLogs(source, env.LOG_INDEX)

  return logs
    .map((log) => ({ log, block: BigInt(log.b), t: topicsOf(log) }))
    .filter(({ block, t }) => block >= from && block <= to && topics.every((f, i) => matches(f, t[i])))
    .map(({ log, block, t }) => ({
      address: registry.toLowerCase(),
      topics: t,
      data: '0x',
      blockNumber: numberToHex(block),
      blockHash: null,
      transactionHash: log.tx,
      transactionIndex: null,
      logIndex: numberToHex(log.i),
      removed: false,
    }))
}
