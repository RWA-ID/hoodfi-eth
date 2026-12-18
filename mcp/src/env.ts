import type { KvLike } from './logIndex'
import type { Hex } from 'viem'

export interface Env {
  /** Optional dedicated RPC. Secret — it carries an API key. */
  ROBINHOOD_RPC_URL?: string
  /** Optional dedicated mainnet RPC, for the ENS primary name. Public ones otherwise. */
  MAINNET_RPC_URL?: string
  /** HoodfiRegistrar on Robinhood Chain. */
  REGISTRAR_ADDRESS?: Hex
  /** L2Registry — the ERC-721 that holds the names and their records. */
  L2_REGISTRY_ADDRESS?: Hex
  /** USDG, the stablecoin the registrar accepts alongside ETH. */
  USDG_ADDRESS?: Hex
  /** Secret. OpenSea's index of a wallet's NFTs, for the picker. */
  OPENSEA_API_KEY?: string
  /** Service binding to hoodfi-gateway: a wallet's names (GET /owner/:address/names). */
  GATEWAY?: { fetch: (request: Request) => Promise<Response> }
  /** hoodfi-gateway's event-log indexes (shared KV, written by its cron). See logIndex.ts. */
  LOG_INDEX?: KvLike
}

/**
 * Reads from Cloudflare's env object, falling back to `process.env` under Node.
 *
 * The `typeof` guard is load-bearing. Workers has no `process` binding without
 * `nodejs_compat`, and optional chaining does NOT make an *undeclared* identifier
 * safe — `process?.env` throws ReferenceError, it does not evaluate to undefined.
 */
function readEnv<T extends keyof Env>(
  key: T,
  env: Env | undefined
): Env[T] | undefined {
  const fromBinding = env?.[key]
  if (fromBinding !== undefined) return fromBinding
  if (typeof process === 'undefined') return undefined
  return process.env?.[key] as Env[T] | undefined
}

export function envVar<T extends keyof Env>(
  key: T,
  env: Env | undefined
): NonNullable<Env[T]> {
  const value = readEnv(key, env)
  if (!value) throw new Error(`Environment variable ${key} is not set`)
  return value as NonNullable<Env[T]>
}

export function envVarOptional<T extends keyof Env>(
  key: T,
  env: Env | undefined
): Env[T] | undefined {
  return readEnv(key, env)
}
