/**
 * Proof of human for hoodfi names, through Self Agent ID (https://docs.self.xyz/docs/agent-id/overview/).
 *
 * A person scans their passport once in the Self app. Self mints a soulbound ERC-8004 agent NFT
 * on Celo that carries the proof. The name opts in with an ENSIP-25 text record that points at
 * that agent. A name counts as human-backed only while all of these hold, read live:
 *   1. the name is minted (Robinhood Chain);
 *   2. it holds the ENSIP-25 link record for the agent: the owner's opt-in, and which agent;
 *   3. the agent's owner on Celo is the name's owner on Robinhood Chain. Nobody can point a
 *      name at someone else's proof, and a sold name loses the badge (the agent can't move);
 *   4. Self's registry says the agent has a human proof and it is fresh.
 *
 * One person can hold up to 10 Self agents on mainnet (`maxAgentsPerHuman`), so "verified
 * names" is NOT "verified people". Every verified result carries the person's `nullifier`
 * (`getHumanNullifier`, the same for all of one person's agents): count and allowlist by that.
 * One nullifier is one identity document, so someone with two passports has two.
 *
 * Self's REST API is only ever a hint for finding an agent. Every verdict is read onchain.
 * A failed read is "inconclusive", never "not human".
 */
import {
  type Address,
  type Hex,
  type PublicClient,
  BaseError,
  ContractFunctionRevertedError,
  encodeFunctionData,
  getAddress,
  hexToBytes,
  isAddress,
  namehash,
  pad,
  parseAbi,
  parseAbiItem,
  zeroAddress,
} from 'viem'

import { CONTRACTS, ROBINHOOD_CHAIN_ID } from './constants.js'

export type SelfNetwork = 'celo' | 'celo-sepolia'

/** Self Agent ID registries. Sepolia accepts mock passports: label its results as tests. */
export const SELF_AGENT_REGISTRIES: Record<SelfNetwork, { chainId: number; registry: Address; rpcUrl: string }> = {
  celo: { chainId: 42220, registry: '0xaC3DF9ABf80d0F5c020C06B04Cced27763355944', rpcUrl: 'https://forno.celo.org' },
  'celo-sepolia': {
    chainId: 11142220,
    registry: '0x043DaCac8b0771DD5b444bCC88f2f8BBDBEdd379',
    rpcUrl: 'https://forno.celo-sepolia.celo-testnet.org',
  },
}

/** Self's REST API. Used only to suggest which agents an address owns. */
export const SELF_AGENT_API = 'https://agent-api.self.xyz'

/** First block of the hoodfi registry on Robinhood Chain: link-record history starts here. */
export const REGISTRY_DEPLOY_BLOCK = 15_164_296n
/** Robinhood Chain's RPC refuses eth_getLogs over more than 10M blocks. */
const LOG_WINDOW = 9_000_000n

/** ENSIP-25 recommends "1". Any non-empty value counts; an empty one is a removed link. */
export const AGENT_LINK_VALUE = '1'

const selfRegistryAbi = parseAbi([
  'function getAgentId(bytes32 agentKey) view returns (uint256)',
  'function ownerOf(uint256 agentId) view returns (address)',
  'function hasHumanProof(uint256 agentId) view returns (bool)',
  'function isProofFresh(uint256 agentId) view returns (bool)',
  'function proofExpiresAt(uint256 agentId) view returns (uint256)',
  'function getHumanNullifier(uint256 agentId) view returns (uint256)',
])

const registryAbi = parseAbi([
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function addr(bytes32 node, uint256 coinType) view returns (bytes)',
  'function text(bytes32 node, string key) view returns (string)',
  'function setText(bytes32 node, string key, string value)',
  'function names(bytes32 node) view returns (bytes)',
])

const textChanged = parseAbiItem(
  'event TextChanged(bytes32 indexed node, string indexed indexedKey, string key, string value)',
)
/** `clearRecords` bumps the record version: every text set before it is gone. */
const versionChanged = parseAbiItem('event VersionChanged(bytes32 indexed node, uint64 newVersion)')
const transferEvent = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)')

/**
 * ERC-7930 interoperable address of an EVM contract, lowercase hex:
 *   0x0001 (version) | 0x0000 (eip155) | chain ref length | chain id (big-endian, minimal) | 0x14 | address
 */
export function erc7930Address(chainId: number | bigint, address: Address): Hex {
  const id = BigInt(chainId)
  if (id <= 0n) throw new Error(`Invalid chain id ${chainId}`)
  if (!isAddress(address, { strict: false })) throw new Error(`Invalid address ${address}`)
  let ref = id.toString(16)
  if (ref.length % 2) ref = '0' + ref
  const refLen = ref.length / 2
  return `0x00010000${refLen.toString(16).padStart(2, '0')}${ref}14${address.slice(2).toLowerCase()}` as Hex
}

/** The ENSIP-25 text record key that links a name to a Self agent. */
export function selfAgentLinkKey(agentId: bigint | number | string, network: SelfNetwork = 'celo'): string {
  const id = String(agentId).trim()
  if (!/^[0-9]+$/.test(id)) throw new Error(`agentId must be a decimal number, got "${agentId}"`)
  const r = SELF_AGENT_REGISTRIES[network]
  if (!r) throw new Error(`Unknown Self network "${network}"`)
  return `agent-registration[${erc7930Address(r.chainId, r.registry)}][${id}]`
}

/** The key with an empty agent id: every Self link key for `network` starts with this. */
function linkKeyPrefix(network: SelfNetwork): string {
  return selfAgentLinkKey(0, network).slice(0, -'0]'.length)
}

export type HumanProofReason =
  | 'human-verified'
  | 'not-registered'
  | 'no-agent'
  | 'not-linked'
  | 'agent-not-found'
  | 'owner-mismatch'
  | 'no-human-proof'
  | 'proof-expired'
  | 'read-failed'

export interface HumanProof {
  name: string
  /** true: human-backed now. false: not (see `reason`). "inconclusive": a read failed; ask again. */
  verified: true | false | 'inconclusive'
  reason: HumanProofReason
  network: SelfNetwork
  /** The Self agent the name links to (or would, for not-linked), when one was found. */
  agentId: string | null
  /** The name's owner on Robinhood Chain. */
  owner: Address | null
  /** The agent's owner on Celo. */
  agentOwner: Address | null
  /** When the proof expires, unix seconds. */
  proofExpiresAt: bigint | null
  /**
   * The person behind the proof (Self's nullifier, decimal). The same for every agent one
   * identity document backs. Set when verified. Dedupe allowlists by this, never by name.
   */
  nullifier: string | null
  /** The ENSIP-25 key that links (or would link) the name to the agent. */
  linkKey: string | null
  /** Set when the check was made with `blockNumber`: the blocks and time it answers for. */
  asOf?: HumanAsOf
  detail?: string
}

export interface HumanAsOf {
  /** The Robinhood Chain block the answer is for. */
  robinhoodBlock: bigint
  /** The Celo block read: the last one at or before the Robinhood Chain block's timestamp. */
  celoBlock: bigint
  /** The Robinhood Chain block's timestamp, unix seconds. */
  timestamp: bigint
}

export interface HumanCheckOptions {
  /** Default "celo" (mainnet). "celo-sepolia" for testnet and mock passports. */
  network?: SelfNetwork
  /** Check this agent only, instead of discovering one. */
  agentId?: bigint | number | string
  /**
   * Check only these agents, skipping discovery: e.g. the owner's agents, already looked up
   * once for a wallet that holds many names. An empty list means "no-agent".
   */
  agentIds?: (bigint | number | string)[]
  /** Ask Self's REST API which agents the owner holds (a hint, verified onchain). Default true. */
  useSelfApi?: boolean
  /**
   * Answer as of this Robinhood Chain block instead of now, e.g. the block of a payment.
   *
   * The Robinhood Chain side is rebuilt from the registry's logs (`Transfer` for the owner,
   * `TextChanged` and `VersionChanged` for the link), because public Robinhood Chain RPCs keep only
   * minutes of state. Celo is read at the last Celo block at or before this block's timestamp,
   * which needs a Celo RPC that serves historical state (the default, Forno, does). Self's API is
   * never asked: it only knows the present. Proof freshness is judged at the Celo block's time.
   */
  blockNumber?: bigint | number
  /** With `blockNumber`: read Celo at this block instead of the one matched by timestamp. */
  celoBlockNumber?: bigint | number
}

export interface HumanDeps {
  /** Robinhood Chain (4663). */
  robinhood: PublicClient
  /** Celo for the chosen network. */
  celo: (network: SelfNetwork) => PublicClient
  fetch: typeof fetch
}

function isRevert(e: unknown): boolean {
  return e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError) !== null
}

function message(e: unknown): string {
  return (e as { shortMessage?: string }).shortMessage ?? (e as Error)?.message ?? String(e)
}

/**
 * Agent ids Self's API says `owner` owns. Never throws: it's only a hint. `complete` is true
 * only when the API answered and says its list is whole; only then may an empty list skip the
 * history scan.
 */
async function selfApiAgents(
  deps: HumanDeps,
  owner: Address,
  network: SelfNetwork,
): Promise<{ ids: bigint[]; complete: boolean }> {
  const none = { ids: [], complete: false }
  try {
    const res = await deps.fetch(`${SELF_AGENT_API}/api/agent/agents/${SELF_AGENT_REGISTRIES[network].chainId}/${owner}`, {
      headers: { accept: 'application/json' },
    })
    if (!res.ok) return none
    const body = (await res.json()) as { agents?: { agentId?: unknown; isOwner?: unknown }[]; complete?: unknown }
    if (!Array.isArray(body.agents)) return none
    const ids = body.agents
      .filter((a) => a.isOwner === true && /^[0-9]+$/.test(String(a.agentId)))
      .map((a) => BigInt(String(a.agentId)))
    return { ids, complete: body.complete === true }
  } catch {
    return none
  }
}

/** Every Self link key ever written to `node`, newest first. Throws on a failed read. */
async function linkKeysFromHistory(robinhood: PublicClient, node: Hex, network: SelfNetwork): Promise<bigint[]> {
  const prefix = linkKeyPrefix(network)
  const latest = await robinhood.getBlockNumber()
  const ids: bigint[] = []
  for (let from = REGISTRY_DEPLOY_BLOCK; from <= latest; from += LOG_WINDOW) {
    const to = from + LOG_WINDOW - 1n < latest ? from + LOG_WINDOW - 1n : latest
    const logs = await robinhood.getLogs({
      address: CONTRACTS.registry,
      event: textChanged,
      args: { node },
      fromBlock: from,
      toBlock: to,
    })
    for (const log of logs) {
      const key = log.args.key
      if (!key?.startsWith(prefix) || !key.endsWith(']')) continue
      const id = key.slice(prefix.length, -1)
      if (/^[0-9]+$/.test(id)) ids.push(BigInt(id))
    }
  }
  return ids.reverse()
}

/**
 * The Self agents `owner` holds, looked up once: its own-key agent plus Self's API list.
 * `complete` only when the API vouched for the whole list. Null when the onchain read failed.
 * A name verifies only through an agent its owner holds, so for a wallet with many names this
 * replaces per-name discovery.
 */
export async function walletAgents(
  deps: HumanDeps,
  owner: Address,
  network: SelfNetwork,
  useSelfApi = true,
): Promise<{ ids: bigint[]; complete: boolean } | null> {
  const self = SELF_AGENT_REGISTRIES[network]
  try {
    const keyed = await deps.celo(network).readContract({
      address: self.registry,
      abi: selfRegistryAbi,
      functionName: 'getAgentId',
      args: [pad(owner, { size: 32 })],
    })
    const hint = useSelfApi ? await selfApiAgents(deps, owner, network) : { ids: [], complete: false }
    const ids = [...new Set([keyed, ...hint.ids])].filter((id) => id !== 0n)
    return { ids, complete: hint.complete }
  } catch {
    return null
  }
}

/**
 * Is `name` (already validated, full form e.g. "joe.hoodfi.eth") backed by a verified human?
 * Never throws for a read failure: that comes back as verified "inconclusive".
 */
export async function checkHumanProof(deps: HumanDeps, name: string, opts: HumanCheckOptions = {}): Promise<HumanProof> {
  const network = opts.network ?? 'celo'
  const self = SELF_AGENT_REGISTRIES[network]
  if (!self) throw new Error(`Unknown Self network "${network}"`)
  const celo = deps.celo(network)
  const node = namehash(name)

  const out: HumanProof = {
    name,
    verified: false,
    reason: 'read-failed',
    network,
    agentId: null,
    owner: null,
    agentOwner: null,
    proofExpiresAt: null,
    nullifier: null,
    linkKey: null,
  }
  const done = (verified: HumanProof['verified'], reason: HumanProofReason, detail?: string): HumanProof => ({
    ...out,
    verified,
    reason,
    ...(detail ? { detail } : {}),
  })

  if (opts.blockNumber !== undefined) {
    const block = toBlock(opts.blockNumber, 'blockNumber')
    const celoBlock = opts.celoBlockNumber === undefined ? undefined : toBlock(opts.celoBlockNumber, 'celoBlockNumber')
    return checkHumanProofAt(deps, node, block, celoBlock, opts, out, done)
  }

  try {
    // 1. The name and its owner. An unminted name's ownerOf reverts (or returns zero).
    let owner: Address
    try {
      owner = await deps.robinhood.readContract({
        address: CONTRACTS.registry,
        abi: registryAbi,
        functionName: 'ownerOf',
        args: [BigInt(node)],
      })
    } catch (e) {
      if (isRevert(e)) return done(false, 'not-registered')
      throw e
    }
    if (owner === zeroAddress) return done(false, 'not-registered')
    out.owner = getAddress(owner)

    const readText = (key: string) =>
      deps.robinhood.readContract({ address: CONTRACTS.registry, abi: registryAbi, functionName: 'text', args: [node, key] })
    const isLinked = async (id: bigint) => (await readText(selfAgentLinkKey(id, network))) !== ''

    // 2. Which agent, and has the name opted in to it.
    let candidates: bigint[]
    if (opts.agentId !== undefined) {
      candidates = [BigInt(String(opts.agentId))]
    } else if (opts.agentIds !== undefined) {
      candidates = [...new Set(opts.agentIds.map((id) => BigInt(String(id))))].filter((id) => id !== 0n)
    } else {
      // a. Agents whose key is the owner (Self's "verified wallet" mode).
      const keyed = await celo.readContract({
        address: self.registry,
        abi: selfRegistryAbi,
        functionName: 'getAgentId',
        args: [pad(out.owner, { size: 32 })],
      })
      // b. Agents Self's API lists for the owner (linked mode, where the agent has its own key).
      const hint = opts.useSelfApi === false ? { ids: [], complete: false } : await selfApiAgents(deps, out.owner, network)
      candidates = [...new Set([keyed, ...hint.ids])].filter((id) => id !== 0n)
      // c. Neither is linked: look for link records in the name's history (~13 RPC calls).
      // Skipped when Self's API listed the owner's agents completely: an agent the owner
      // doesn't own can't verify the name anyway (step 3), so history can add nothing.
      let anyLinked = false
      for (const id of candidates) if (await isLinked(id)) anyLinked = true
      if (!anyLinked && !hint.complete) {
        const fromLogs = await linkKeysFromHistory(deps.robinhood, node, network)
        candidates = [...new Set([...fromLogs, ...candidates])]
      }
    }
    if (!candidates.length) return done(false, 'no-agent')

    const linked: bigint[] = []
    for (const id of candidates) if (await isLinked(id)) linked.push(id)
    if (!linked.length) {
      out.agentId = String(candidates[0])
      out.linkKey = selfAgentLinkKey(candidates[0]!, network)
      return done(false, 'not-linked')
    }

    // 3 + 4. The first linked agent that passes wins; otherwise report the first one's failure.
    let first: HumanProof | null = null
    for (const id of linked) {
      const r = await checkAgent(celo, self.registry, id, out, network)
      if (r.verified === true) return r
      if (r.verified === 'inconclusive') return r
      first ??= r
    }
    return first!
  } catch (e) {
    // An outage or a rate limit must never read as "not human".
    return done('inconclusive', 'read-failed', message(e))
  }
}

async function checkAgent(
  celo: PublicClient,
  registry: Address,
  agentId: bigint,
  base: HumanProof,
  network: SelfNetwork,
  /** Read Celo at this block instead of the latest. */
  blockNumber?: bigint,
): Promise<HumanProof> {
  const out: HumanProof = { ...base, agentId: String(agentId), linkKey: selfAgentLinkKey(agentId, network) }
  const at = blockNumber === undefined ? {} : { blockNumber }
  try {
    let agentOwner: Address
    try {
      agentOwner = await celo.readContract({ address: registry, abi: selfRegistryAbi, functionName: 'ownerOf', args: [agentId], ...at })
    } catch (e) {
      if (isRevert(e)) return { ...out, verified: false, reason: 'agent-not-found' }
      throw e
    }
    out.agentOwner = getAddress(agentOwner)
    if (out.agentOwner !== out.owner) return { ...out, verified: false, reason: 'owner-mismatch' }

    const args = [agentId] as const
    const [has, fresh, expiresAt, nullifier] = await Promise.all([
      celo.readContract({ address: registry, abi: selfRegistryAbi, functionName: 'hasHumanProof', args, ...at }),
      celo.readContract({ address: registry, abi: selfRegistryAbi, functionName: 'isProofFresh', args, ...at }),
      celo.readContract({ address: registry, abi: selfRegistryAbi, functionName: 'proofExpiresAt', args, ...at }),
      celo.readContract({ address: registry, abi: selfRegistryAbi, functionName: 'getHumanNullifier', args, ...at }),
    ])
    out.proofExpiresAt = expiresAt
    if (!has) return { ...out, verified: false, reason: 'no-human-proof' }
    if (!fresh) return { ...out, verified: false, reason: 'proof-expired' }
    if (nullifier === 0n) return { ...out, verified: false, reason: 'no-human-proof', detail: 'Proof has no nullifier.' }
    return { ...out, verified: true, reason: 'human-verified', nullifier: nullifier.toString() }
  } catch (e) {
    return { ...out, verified: 'inconclusive', reason: 'read-failed', detail: message(e) }
  }
}

// ---------------------------------------------------------------------------------------------
// As of a past block: the join at the time of a payment.

function toBlock(value: bigint | number, label: string): bigint {
  let b: bigint
  try {
    b = BigInt(value)
  } catch {
    throw new Error(`${label} must be a block number, got "${value}"`)
  }
  if (b < 0n) throw new Error(`${label} must not be negative, got ${b}`)
  return b
}

type Positioned = { blockNumber: bigint | null; logIndex: number | null }

function byPosition(a: Positioned, b: Positioned): number {
  const x = a.blockNumber ?? 0n
  const y = b.blockNumber ?? 0n
  if (x !== y) return x < y ? -1 : 1
  return (a.logIndex ?? 0) - (b.logIndex ?? 0)
}

/** Every log `get` returns from the registry's deployment up to `toBlock`, in chain order. */
async function logsUpTo<L extends Positioned>(toBlock: bigint, get: (from: bigint, to: bigint) => Promise<L[]>): Promise<L[]> {
  const out: L[] = []
  for (let from = REGISTRY_DEPLOY_BLOCK; from <= toBlock; from += LOG_WINDOW) {
    const to = from + LOG_WINDOW - 1n < toBlock ? from + LOG_WINDOW - 1n : toBlock
    out.push(...(await get(from, to)))
  }
  return out.sort(byPosition)
}

/** Who held the name at `block`, from its Transfer logs. Null when it wasn't minted yet (or was burned). */
export async function nameOwnerAt(robinhood: PublicClient, node: Hex, block: bigint): Promise<Address | null> {
  const logs = await logsUpTo(block, (fromBlock, toBlock) =>
    robinhood.getLogs({ address: CONTRACTS.registry, event: transferEvent, args: { tokenId: BigInt(node) }, fromBlock, toBlock }),
  )
  const to = logs.at(-1)?.args.to
  return !to || to === zeroAddress ? null : getAddress(to)
}

/**
 * The Self agents each of `nodes` linked to at `block`, newest link first, replayed from
 * TextChanged and VersionChanged logs: a key counts while its last value is non-empty and no
 * clearRecords came after it.
 *
 * With `nodes` omitted, scans every name's records at once (the registry has few text writes),
 * and the map holds every name that ever had a Self link. RPCs refuse a filter with a list of
 * names over long ranges, so it is one name or all of them.
 */
export async function linkedAgentsAtMany(
  robinhood: PublicClient,
  nodes: [Hex] | undefined,
  network: SelfNetwork,
  block: bigint,
): Promise<Map<Hex, bigint[]>> {
  const prefix = linkKeyPrefix(network)
  const args = nodes ? { node: nodes[0] } : undefined
  const texts = await logsUpTo(block, (fromBlock, toBlock) =>
    robinhood.getLogs({ address: CONTRACTS.registry, event: textChanged, args, fromBlock, toBlock }),
  )
  const versions = await logsUpTo(block, (fromBlock, toBlock) =>
    robinhood.getLogs({ address: CONTRACTS.registry, event: versionChanged, args, fromBlock, toBlock }),
  )
  type Step = Positioned & { node: Hex; clear: boolean; key?: string; value?: string }
  const steps: Step[] = []
  for (const l of texts)
    if (l.args.node) steps.push({ blockNumber: l.blockNumber, logIndex: l.logIndex, node: l.args.node, clear: false, key: l.args.key, value: l.args.value })
  for (const l of versions) if (l.args.node) steps.push({ blockNumber: l.blockNumber, logIndex: l.logIndex, node: l.args.node, clear: true })
  steps.sort(byPosition)

  // A Map keeps insertion order: delete + set moves a key to the end, so the end is the newest.
  const records = new Map<Hex, Map<string, string>>()
  for (const step of steps) {
    const node = step.node.toLowerCase() as Hex
    let rec = records.get(node)
    if (step.clear) {
      rec?.clear()
      continue
    }
    if (!step.key?.startsWith(prefix) || !step.key.endsWith(']')) continue
    if (!rec) records.set(node, (rec = new Map()))
    rec.delete(step.key)
    rec.set(step.key, step.value ?? '')
  }
  const out = new Map<Hex, bigint[]>()
  for (const [node, rec] of records) {
    const ids: bigint[] = []
    for (const [key, value] of [...rec].reverse()) {
      const id = key.slice(prefix.length, -1)
      if (value !== '' && /^[0-9]+$/.test(id)) ids.push(BigInt(id))
    }
    if (ids.length) out.set(node, ids)
  }
  return out
}

/** The Self agents `node` linked to at `block`, newest link first. */
export async function linkedAgentsAt(robinhood: PublicClient, node: Hex, network: SelfNetwork, block: bigint): Promise<bigint[]> {
  return (await linkedAgentsAtMany(robinhood, [node], network, block)).get(node.toLowerCase() as Hex) ?? []
}

/**
 * The last Celo block at or before `timestamp`. Celo makes a block a second, so the first guess
 * is close; the bracket and binary search make it exact whatever the block time.
 */
export async function celoBlockAt(celo: PublicClient, timestamp: bigint): Promise<bigint> {
  const latest = await celo.getBlock()
  if (latest.timestamp <= timestamp) return latest.number
  const times = new Map<bigint, bigint>([[latest.number, latest.timestamp]])
  const timeOf = async (n: bigint) => {
    let t = times.get(n)
    if (t === undefined) {
      t = (await celo.getBlock({ blockNumber: n })).timestamp
      times.set(n, t)
    }
    return t
  }
  let guess = latest.number - (latest.timestamp - timestamp)
  if (guess < 0n) guess = 0n
  // Bracket: lo is at or before the time, hi after it.
  let lo: bigint
  let hi: bigint
  if ((await timeOf(guess)) <= timestamp) {
    lo = guess
    let step = 64n
    hi = lo + step < latest.number ? lo + step : latest.number
    while ((await timeOf(hi)) <= timestamp) {
      lo = hi
      step *= 2n
      hi = lo + step < latest.number ? lo + step : latest.number
    }
  } else {
    hi = guess
    let step = 64n
    lo = hi > step ? hi - step : 0n
    while ((await timeOf(lo)) > timestamp) {
      if (lo === 0n) throw new Error(`No Celo block at or before ${timestamp}`)
      hi = lo
      step *= 2n
      lo = hi > step ? hi - step : 0n
    }
  }
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n
    if ((await timeOf(mid)) <= timestamp) lo = mid
    else hi = mid
  }
  return lo
}

/** Decode a DNS wire-format name (the registry's `names(node)`), e.g. 03joe06hoodfi03eth00. */
function decodeDnsName(hex: Hex): string {
  const bytes = hexToBytes(hex)
  const utf8 = new TextDecoder()
  const labels: string[] = []
  let i = 0
  while (i < bytes.length && bytes[i] !== 0) {
    const len = bytes[i]!
    labels.push(utf8.decode(bytes.subarray(i + 1, i + 1 + len)))
    i += 1 + len
  }
  return labels.join('.')
}

/** The name nodes `wallet` held at `block`, from Transfer logs to and from it. */
export async function walletNodesAt(robinhood: PublicClient, wallet: Address, block: bigint): Promise<Hex[]> {
  const get = (args: { from: Address } | { to: Address }) => (fromBlock: bigint, toBlock: bigint) =>
    robinhood.getLogs({ address: CONTRACTS.registry, event: transferEvent, args, fromBlock, toBlock })
  const incoming = await logsUpTo(block, get({ to: wallet }))
  const outgoing = await logsUpTo(block, get({ from: wallet }))
  const held = new Map<bigint, boolean>()
  for (const log of [...incoming, ...outgoing].sort(byPosition)) {
    const { to, tokenId } = log.args
    if (tokenId === undefined || !to) continue
    held.set(tokenId, getAddress(to) === wallet)
  }
  return [...held].filter(([, isHeld]) => isHeld).map(([id]) => pad(`0x${id.toString(16)}`, { size: 32 }))
}

/** A name from its node, via the registry's `names` (set at mint, never changed). */
async function nameOf(robinhood: PublicClient, node: Hex): Promise<string> {
  const dns = await robinhood.readContract({ address: CONTRACTS.registry, abi: registryAbi, functionName: 'names', args: [node] })
  return decodeDnsName(dns)
}

/**
 * One wallet as of `block`: the names it held then, which were linked to a Self agent then, and
 * whether that agent's proof held at `celoBlock`. Two log scans per wallet whatever it holds;
 * Celo is read only for linked names. Never throws: a failed read is "inconclusive".
 */
export async function walletHumanAt(
  deps: HumanDeps,
  wallet: Address,
  block: bigint,
  celoBlock: bigint,
  timestamp: bigint,
  network: SelfNetwork,
  /** Every name's Self links at `block`: `linkedAgentsAtMany` with no nodes, shared by all wallets. */
  links: Map<Hex, bigint[]>,
): Promise<WalletHuman> {
  const self = SELF_AGENT_REGISTRIES[network]
  const celo = deps.celo(network)
  const asOf: HumanAsOf = { robinhoodBlock: block, celoBlock, timestamp }
  const base: WalletHuman = {
    wallet,
    status: 'not-verified',
    name: null,
    reason: null,
    nullifier: null,
    agentId: null,
    proofExpiresAt: null,
    duplicateOf: null,
    checked: [],
  }
  try {
    const nodes = await walletNodesAt(deps.robinhood, wallet, block)
    if (!nodes.length) return { ...base, reason: 'no-name' }
    const proofBase = (name: string): HumanProof => ({
      name, verified: false, reason: 'not-linked', network, agentId: null, owner: wallet, agentOwner: null,
      proofExpiresAt: null, nullifier: null, linkKey: null, asOf,
    })

    let inconclusive = false
    for (const node of nodes) {
      const ids = links.get(node.toLowerCase() as Hex) ?? []
      if (!ids.length) continue
      const p = proofBase(await nameOf(deps.robinhood, node))
      let first: HumanProof | null = null
      for (const id of ids) {
        const r = await checkAgent(celo, self.registry, id, p, network, celoBlock)
        if (r.verified === true) {
          base.checked.push(r)
          return {
            ...base, status: 'verified', name: r.name, reason: 'human-verified',
            nullifier: r.nullifier, agentId: r.agentId, proofExpiresAt: r.proofExpiresAt,
          }
        }
        if (r.verified === 'inconclusive') inconclusive = true
        first ??= r
      }
      base.checked.push(first!)
    }
    if (inconclusive) {
      const r = base.checked.find((p) => p.verified === 'inconclusive')
      return { ...base, status: 'inconclusive', reason: 'read-failed', ...(r?.detail ? { detail: r.detail } : {}) }
    }
    if (base.checked.length) {
      const best = [...base.checked].sort((a, b) => REASON_RANK[a.reason] - REASON_RANK[b.reason])[0]!
      return { ...base, reason: best.reason, agentId: best.agentId }
    }
    // No name it held was linked. Say whether it had an agent to link.
    const keyed = await celo.readContract({
      address: self.registry, abi: selfRegistryAbi, functionName: 'getAgentId',
      args: [pad(wallet, { size: 32 })], blockNumber: celoBlock,
    })
    return { ...base, reason: keyed === 0n ? 'no-agent' : 'not-linked', agentId: keyed === 0n ? null : String(keyed) }
  } catch (e) {
    return { ...base, status: 'inconclusive', reason: 'read-failed', detail: message(e) }
  }
}

async function checkHumanProofAt(
  deps: HumanDeps,
  node: Hex,
  block: bigint,
  celoBlockGiven: bigint | undefined,
  opts: HumanCheckOptions,
  out: HumanProof,
  done: (verified: HumanProof['verified'], reason: HumanProofReason, detail?: string) => HumanProof,
): Promise<HumanProof> {
  const network = out.network
  const self = SELF_AGENT_REGISTRIES[network]
  const celo = deps.celo(network)
  try {
    const { timestamp } = await deps.robinhood.getBlock({ blockNumber: block })
    const celoBlock = celoBlockGiven ?? (await celoBlockAt(celo, timestamp))
    out.asOf = { robinhoodBlock: block, celoBlock, timestamp }

    const owner = await nameOwnerAt(deps.robinhood, node, block)
    if (!owner) return done(false, 'not-registered')
    out.owner = owner

    const only =
      opts.agentId !== undefined
        ? [BigInt(String(opts.agentId))]
        : opts.agentIds !== undefined
          ? [...new Set(opts.agentIds.map((id) => BigInt(String(id))))].filter((id) => id !== 0n)
          : undefined
    if (only && !only.length) return done(false, 'no-agent')

    let linked = await linkedAgentsAt(deps.robinhood, node, network, block)
    if (only) linked = linked.filter((id) => only.includes(id))
    if (!linked.length) {
      // Not linked then. Name the agent it would have linked, when there is one.
      let candidate = only?.[0]
      if (candidate === undefined) {
        const keyed = await celo.readContract({
          address: self.registry,
          abi: selfRegistryAbi,
          functionName: 'getAgentId',
          args: [pad(owner, { size: 32 })],
          blockNumber: celoBlock,
        })
        if (keyed === 0n) return done(false, 'no-agent')
        candidate = keyed
      }
      out.agentId = String(candidate)
      out.linkKey = selfAgentLinkKey(candidate, network)
      return done(false, 'not-linked')
    }

    let first: HumanProof | null = null
    for (const id of linked) {
      const r = await checkAgent(celo, self.registry, id, out, network, celoBlock)
      if (r.verified === true || r.verified === 'inconclusive') return r
      first ??= r
    }
    return first!
  } catch (e) {
    return done('inconclusive', 'read-failed', message(e))
  }
}

/** The transaction that links `name` to a Self agent, or with `remove`, unlinks it. Sign as the name's owner. */
export function humanLinkStep(name: string, agentId: bigint | number | string, network: SelfNetwork = 'celo', remove = false) {
  const key = selfAgentLinkKey(agentId, network)
  return {
    description: `${remove ? 'Unlink' : 'Link'} ${name} ${remove ? 'from' : 'to'} Self agent ${agentId}${network === 'celo' ? '' : ' (testnet)'}`,
    to: CONTRACTS.registry as Address,
    data: encodeFunctionData({
      abi: registryAbi,
      functionName: 'setText',
      args: [namehash(name), key, remove ? '' : AGENT_LINK_VALUE],
    }),
    value: 0n,
    chainId: ROBINHOOD_CHAIN_ID as typeof ROBINHOOD_CHAIN_ID,
  }
}

// ---------------------------------------------------------------------------------------------
// Many wallets at once: one entry per person.

export type WalletHumanStatus = 'verified' | 'duplicate' | 'not-verified' | 'inconclusive' | 'invalid'

export interface WalletHuman {
  /** As given (checksummed when valid). */
  wallet: string
  status: WalletHumanStatus
  /** The verified name that qualified this wallet. */
  name: string | null
  /** Why this wallet isn't verified, from the most promising name it holds. */
  reason: HumanProofReason | 'no-name' | 'invalid-address' | 'repeated-wallet' | null
  nullifier: string | null
  agentId: string | null
  proofExpiresAt: bigint | null
  /** For "duplicate": the earlier wallet in the input that the same person already qualified. */
  duplicateOf: string | null
  /** Every name checked for this wallet. */
  checked: HumanProof[]
  detail?: string
}

const REASON_RANK: Record<HumanProofReason, number> = {
  'human-verified': 0,
  'read-failed': 1,
  'proof-expired': 2,
  'no-human-proof': 3,
  'owner-mismatch': 4,
  'agent-not-found': 5,
  'not-linked': 6,
  'no-agent': 7,
  'not-registered': 8,
}

/**
 * Collapse wallet results to one qualifying wallet per person. The FIRST wallet in input order
 * keeps the spot (so the builder's own ordering, e.g. sign-up order, decides); later wallets
 * of the same person become "duplicate". Pure: safe to call on stored results.
 */
export function dedupeByHuman(results: WalletHuman[]): WalletHuman[] {
  const seen = new Map<string, string>()
  return results.map((r) => {
    if (r.status !== 'verified' || !r.nullifier) return r
    const first = seen.get(r.nullifier)
    if (first !== undefined) return { ...r, status: 'duplicate' as const, duplicateOf: first }
    seen.set(r.nullifier, r.wallet)
    return r
  })
}

/** For one wallet: check the names it holds until one is verified. */
export async function walletHuman(
  wallet: Address,
  namesOf: (wallet: Address) => Promise<string[]>,
  check: (name: string) => Promise<HumanProof>,
  /** Answered before any name is read: the wallet holds no Self agent at all (complete list). */
  holdsNoAgent?: () => Promise<boolean>,
): Promise<WalletHuman> {
  const base: WalletHuman = {
    wallet,
    status: 'not-verified',
    name: null,
    reason: null,
    nullifier: null,
    agentId: null,
    proofExpiresAt: null,
    duplicateOf: null,
    checked: [],
  }
  let names: string[]
  try {
    names = await namesOf(wallet)
  } catch (e) {
    return { ...base, status: 'inconclusive', reason: 'read-failed', detail: message(e) }
  }
  if (!names.length) return { ...base, reason: 'no-name' }
  if (holdsNoAgent && (await holdsNoAgent())) return { ...base, reason: 'no-agent' }

  for (const name of names) {
    const proof = await check(name)
    // The names list can lag a transfer: a name another wallet now owns says nothing here.
    if (proof.owner !== null && proof.owner !== wallet) continue
    base.checked.push(proof)
    if (proof.verified === true)
      return {
        ...base,
        status: 'verified',
        name,
        reason: 'human-verified',
        nullifier: proof.nullifier,
        agentId: proof.agentId,
        proofExpiresAt: proof.proofExpiresAt,
      }
  }
  if (!base.checked.length) return { ...base, reason: 'no-name' }
  const best = [...base.checked].sort((a, b) => REASON_RANK[a.reason] - REASON_RANK[b.reason])[0]!
  const inconclusive = base.checked.some((p) => p.verified === 'inconclusive')
  return {
    ...base,
    status: inconclusive ? 'inconclusive' : 'not-verified',
    reason: inconclusive ? 'read-failed' : best.reason,
    agentId: best.agentId,
    ...(best.detail ? { detail: best.detail } : {}),
  }
}

/** Run `fn` over `items` with at most `limit` in flight, keeping input order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i]!, i)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker))
  return out
}
