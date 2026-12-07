/**
 * The CLI's engine, importable on its own: check wallets (with retries for reads that failed),
 * build a one-spot-per-person allowlist, a Merkle tree for it, and CSV/JSON reports.
 */
import { StandardMerkleTree } from '@openzeppelin/merkle-tree'
import { CONTRACTS, type HoodfiClient, type SelfNetwork, type WalletHuman, dedupeByHuman } from '@hoodfi/sdk'
import { type Address, getAddress, isAddress, parseAbi } from 'viem'

export const MINT_URL = 'https://www.hoodfi.name/mint/'

export interface CheckOptions {
  network?: SelfNetwork
  concurrency?: number
  /** Extra passes over wallets whose reads failed ("inconclusive"). Default 2. */
  retries?: number
  onProgress?: (done: number, total: number, pass: number) => void
}

/**
 * Check every wallet, then re-check the inconclusive ones up to `retries` times. A read that
 * failed says nothing about the wallet; leaving it out of an allowlist would silently drop a
 * real person, so it gets more chances before anyone has to decide about it.
 */
export async function checkWallets(client: HoodfiClient, wallets: string[], opts: CheckOptions = {}): Promise<WalletHuman[]> {
  const { retries = 2, onProgress, ...rest } = opts
  let rows = await client.humansFor(wallets, { ...rest, onProgress: (d, t) => onProgress?.(d, t, 0) })
  for (let pass = 1; pass <= retries; pass++) {
    const idx = rows.flatMap((r, i) => (r.status === 'inconclusive' ? [i] : []))
    if (!idx.length) break
    const again = await client.humansFor(
      idx.map((i) => rows[i]!.wallet),
      { ...rest, onProgress: (d, t) => onProgress?.(d, t, pass) },
    )
    const next = [...rows]
    idx.forEach((i, j) => (next[i] = again[j]!))
    rows = next
  }
  // Retries ran in isolation, so the one-per-person pass must run again over the whole list,
  // in input order. Undo the earlier verdicts first so the first wallet still wins.
  return dedupeByHuman(rows.map((r) => (r.status === 'duplicate' ? { ...r, status: 'verified' as const, duplicateOf: null } : r)))
}

export interface Summary {
  total: number
  verified: number
  duplicate: number
  notVerified: number
  inconclusive: number
  invalid: number
}

export function summarize(rows: WalletHuman[]): Summary {
  const n = (s: WalletHuman['status']) => rows.filter((r) => r.status === s).length
  return {
    total: rows.length,
    verified: n('verified'),
    duplicate: n('duplicate'),
    notVerified: n('not-verified'),
    inconclusive: n('inconclusive'),
    invalid: n('invalid'),
  }
}

/** The wallets that get a spot: one per person, in input order. */
export function allowlist(rows: WalletHuman[]): Address[] {
  return rows.filter((r) => r.status === 'verified').map((r) => getAddress(r.wallet))
}

export interface MerkleExport {
  root: `0x${string}`
  /** OpenZeppelin StandardMerkleTree dump: load with StandardMerkleTree.load(). */
  tree: ReturnType<StandardMerkleTree<[string]>['dump']>
  /** Each allowlisted wallet's proof, for a mint page to pass to the contract. */
  proofs: Record<string, `0x${string}`[]>
}

/**
 * A Merkle tree in OpenZeppelin's standard format: leaf = keccak256(bytes.concat(keccak256(
 * abi.encode(address)))). Verify onchain with MerkleProof.verify(proof, root, leaf).
 */
export function merkleExport(wallets: Address[]): MerkleExport {
  if (!wallets.length) throw new Error('No verified wallets: there is nothing to put in a Merkle tree.')
  const tree = StandardMerkleTree.of(wallets.map((w) => [w] as [string]), ['address'])
  const proofs: Record<string, `0x${string}`[]> = {}
  for (const [i, [w]] of tree.entries()) proofs[w] = tree.getProof(i) as `0x${string}`[]
  return { root: tree.root as `0x${string}`, tree: tree.dump(), proofs }
}

export const SOLIDITY_SNIPPET = `// Verify an allowlisted wallet in your mint contract (OpenZeppelin MerkleProof).
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

bytes32 public allowlistRoot; // the root from hoodfi-humans
mapping(address => bool) public minted;

function allowlistMint(bytes32[] calldata proof) external {
    bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(msg.sender))));
    require(MerkleProof.verify(proof, allowlistRoot, leaf), "not on the allowlist");
    require(!minted[msg.sender], "already minted");
    minted[msg.sender] = true;
    // ... mint one to msg.sender
}
`

/** Where a wallet that isn't verified can go: the builder's partner mint link, when given. */
export function getVerifiedLink(partner: Address | undefined): string {
  return partner ? `${MINT_URL}?partner=${partner}` : MINT_URL
}

const routerAbi = parseAbi(['function partnerPrice(address) view returns (uint256)'])

/** The partner's price on the HoodFi router, in USDG (6 decimals). 0 = not registered. */
export async function partnerPrice(client: HoodfiClient, partner: Address): Promise<bigint> {
  return client.publicClient.readContract({
    address: CONTRACTS.partnerRouter as Address,
    abi: routerAbi,
    functionName: 'partnerPrice',
    args: [partner],
  })
}

export function requireAddress(value: string, what: string): Address {
  if (!isAddress(value, { strict: false })) throw new Error(`${what} is not an address: ${value}`)
  return getAddress(value)
}

const CSV_COLUMNS = [
  'wallet', 'status', 'reason', 'name', 'agent_id', 'proof_expires', 'duplicate_of', 'get_verified',
] as const

function csvCell(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
}

/**
 * One row per input wallet, in input order. The nullifier is left out unless asked for: it
 * dedupes people, and a builder never needs to keep it.
 */
export function toCsv(rows: WalletHuman[], opts: { partner?: Address; withNullifier?: boolean } = {}): string {
  const cols: string[] = [...CSV_COLUMNS, ...(opts.withNullifier ? ['nullifier'] : [])]
  const link = getVerifiedLink(opts.partner)
  const lines = [cols.join(',')]
  for (const r of rows) {
    const cells: Record<string, string> = {
      wallet: r.wallet,
      status: r.status,
      reason: r.reason ?? '',
      name: r.name ?? '',
      agent_id: r.agentId ?? '',
      proof_expires: r.proofExpiresAt ? new Date(Number(r.proofExpiresAt) * 1000).toISOString().slice(0, 10) : '',
      duplicate_of: r.duplicateOf ?? '',
      get_verified: r.status === 'not-verified' ? link : '',
      nullifier: r.nullifier ?? '',
    }
    lines.push(cols.map((c) => csvCell(cells[c] ?? '')).join(','))
  }
  return lines.join('\n') + '\n'
}

/** JSON-safe rows (bigint → string), without the per-name details unless asked. */
export function toJson(rows: WalletHuman[], opts: { withNullifier?: boolean; withChecked?: boolean } = {}) {
  return rows.map((r) => ({
    wallet: r.wallet,
    status: r.status,
    reason: r.reason,
    name: r.name,
    agentId: r.agentId,
    proofExpiresAt: r.proofExpiresAt?.toString() ?? null,
    duplicateOf: r.duplicateOf,
    ...(opts.withNullifier ? { nullifier: r.nullifier } : {}),
    ...(r.detail ? { detail: r.detail } : {}),
    ...(opts.withChecked
      ? { checked: r.checked.map((p) => ({ name: p.name, verified: p.verified, reason: p.reason, agentId: p.agentId })) }
      : {}),
  }))
}
