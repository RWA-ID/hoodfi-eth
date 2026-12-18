import { type Address, type Hex, erc20Abi, getAddress, namehash, parseUnits } from 'viem'

import { type Card } from './card'
import { ETH_COIN_TYPE, ROBINHOOD_COIN_TYPE, robinhoodClient } from './chain'
import { BTC_COIN_TYPE, COINS, SOL_COIN_TYPE, XRP_COIN_TYPE } from './coins'
import { registryAbi } from './contracts'
import { type Env, envVar } from './env'
import { ToolError } from './errors'
import { nameLink, requireHoodfiName } from './agent-tools'
import { readLogs } from './logIndex'
import { addressChangesSource, transfersSource } from './logSources'
import { recentChange } from './recent-changes'
import { pickRecord } from './send-record'
import { resolveSendToken } from './send-token'
import { STOCK_TOKENS } from './stock-tokens'

/**
 * Sending crypto to a hoodfi name.
 *
 * This server moves nothing and builds no transaction here: it reads the address the
 * name holds for the chosen chain straight from the L2 registry on Robinhood Chain —
 * the source of truth, no gateway and no CCIP hop in between — and hands back the
 * arguments for PayBox's own `request_transfer`, which builds and sends the transfer.
 * `hoodfi_send_transaction` is not involved, so its allowlist stays as it is.
 *
 * Bitcoin and XRP are looked up because reading a record is free, but PayBox can't send
 * either yet.
 *
 * Tokens on Robinhood Chain — Robinhood's stock tokens and USDG — go to the same
 * Robinhood Chain address record as ETH there. A ticker maps only to the contract in
 * Robinhood's own list (stock-tokens.ts): same-symbol impostors exist on this chain, so
 * a ticker is never looked up anywhere else, and the contract's own symbol() and
 * decimals() must agree with the list before anything is prepared.
 */

const UNREADABLE =
  'Could not read Robinhood Chain right now: the read failed rather than coming back empty, so this says nothing either way. Try again shortly.'

const ZERO = '0x0000000000000000000000000000000000000000'

export const SEND_CHAINS = {
  ethereum: { symbol: 'ETH', label: 'Ethereum mainnet', decimals: 18, caip2: 'eip155:1', coinType: ETH_COIN_TYPE, coin: COINS.ethereum, paybox: true },
  robinhood: { symbol: 'ETH', label: 'Robinhood Chain', decimals: 18, caip2: 'eip155:4663', coinType: ROBINHOOD_COIN_TYPE, coin: COINS.ethereum, paybox: true },
  solana: { symbol: 'SOL', label: 'Solana', decimals: 9, caip2: 'solana:mainnet', coinType: SOL_COIN_TYPE, coin: COINS.solana, paybox: true },
  bitcoin: { symbol: 'BTC', label: 'Bitcoin', decimals: 8, caip2: 'bip122:000000000019d6689c085ae165831e93', coinType: BTC_COIN_TYPE, coin: COINS.bitcoin, paybox: false },
  xrp: { symbol: 'XRP', label: 'XRP Ledger', decimals: 6, caip2: 'xrpl:0', coinType: XRP_COIN_TYPE, coin: COINS.xrp, paybox: false },
} as const
export type SendChain = keyof typeof SEND_CHAINS

/**
 * About two days of Robinhood Chain blocks (0.1 s each, measured 2026-10-23). A
 * topic-filtered getLogs over this range answers in well under a second.
 */
const RECENT_BLOCKS = 1_800_000n

export const SEND_TOOL = {
  name: 'hoodfi_prepare_send',
  title: 'Send crypto or stock tokens to a hoodfi name',
  description:
    'Prepare sending ETH, SOL, Robinhood stock tokens (TSLA, NVDA, AAPL, SPY and every other token Robinhood lists) or USDG to a hoodfi.eth name (any depth, e.g. "gm" or "jack.gm.hoodfi.eth"). Reads the address the name holds for the chosen chain directly from the HoodFi registry on Robinhood Chain and returns the exact arguments for PayBox request_transfer, which builds and sends the transfer; this server moves nothing. Stock tokens and USDG: pass `token` (a ticker such as "TSLA", or "USDG") with chain "robinhood"; a ticker maps only to the contract on Robinhood\'s own list, never to a same-symbol copy. Chains: "ethereum" (ETH on Ethereum mainnet), "robinhood" (ETH on Robinhood Chain), "solana" (SOL), "bitcoin" and "xrp" (look-up only: PayBox cannot send BTC or XRP yet). Refuses any name outside hoodfi.eth (e.g. vitalik.eth or jesse.base.eth) rather than rewriting it: vitalik.hoodfi.eth is a different name with its own owner. Refuses a name that has not been minted, and a name with no address for the chosen chain; it never substitutes another chain\'s address. Show the user the name, the full address and the amount, and send only after they confirm.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'The name to pay: a bare name ("gm") or the full name ending in .hoodfi.eth ("jack.gm.hoodfi.eth"). Any other .eth name is refused.' },
      chain: { type: 'string', enum: Object.keys(SEND_CHAINS), description: 'Where to send: ethereum, robinhood, solana, or bitcoin / xrp (look-up only).' },
      token: { type: 'string', description: 'Optional, Robinhood Chain only: a Robinhood stock token ticker ("TSLA", "NVDA", "SPY") or "USDG". Omit to send the chain\'s own coin (ETH or SOL).' },
      amount: { type: 'string', description: 'How much, in the coin or token itself (number of TSLA tokens, not dollars), as a decimal string, e.g. "0.01".' },
      from: { type: 'string', description: 'Optional: the PayBox wallet sending it (0x… for ETH, the Solana address for SOL); used to catch a send to yourself.' },
    },
    required: ['name', 'chain', 'amount'],
    additionalProperties: false,
  },
} as const

function requireChain(value: unknown): SendChain {
  if (typeof value !== 'string' || !(value in SEND_CHAINS))
    throw new ToolError(`\`chain\` must be one of: ${Object.keys(SEND_CHAINS).join(', ')}.`)
  return value as SendChain
}

/** "0.01" → the coin's smallest unit (wei, lamports, sats). A float would round. */
function requireAmount(value: unknown, symbol: string, decimals: number): { value: string; units: bigint } {
  const v = typeof value === 'string' ? value.trim() : ''
  if (!new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`).test(v))
    throw new ToolError(`\`amount\` must be an amount of ${symbol} as a decimal string with at most ${decimals} decimals, like "0.01".`)
  const units = parseUnits(v, decimals)
  if (units <= 0n) throw new ToolError('`amount` must be more than zero.')
  return { value: v, units }
}

export async function prepareSend(args: Record<string, unknown>, env: Env) {
  // Strict: requireName would pay vitalik.hoodfi.eth for "vitalik.eth".
  const { name } = requireHoodfiName(args.name)
  const chain = requireChain(args.chain)
  const c = SEND_CHAINS[chain]
  const hasToken = args.token !== undefined && args.token !== null && args.token !== ''
  if (hasToken && chain !== 'robinhood')
    throw new ToolError('Stock tokens and USDG live on Robinhood Chain: use chain "robinhood" with `token`.')
  let token = null
  if (hasToken) {
    const r = resolveSendToken(args.token, getAddress(envVar('USDG_ADDRESS', env)), STOCK_TOKENS)
    if (!r.ok) throw new ToolError(r.error)
    token = r.token
  }
  const symbol = token?.symbol ?? c.symbol
  const amount = requireAmount(args.amount, symbol, token?.decimals ?? c.decimals)
  const client = robinhoodClient(env)
  const registry = envVar('L2_REGISTRY_ADDRESS', env)
  const node = namehash(name)

  // The other EVM record rides along so a name whose two ETH records disagree is caught.
  const sibling = chain === 'ethereum' ? ROBINHOOD_COIN_TYPE : chain === 'robinhood' ? ETH_COIN_TYPE : null
  let owner: Address, stored: Hex, siblingStored: Hex
  let onchain: [string, number] | null = null
  try {
    const [[o, a, s], t] = await Promise.all([
      client.multicall({
        contracts: [
          { address: registry, abi: registryAbi, functionName: 'owner', args: [node] },
          { address: registry, abi: registryAbi, functionName: 'addr', args: [node, c.coinType] },
          { address: registry, abi: registryAbi, functionName: 'addr', args: [node, sibling ?? c.coinType] },
        ],
        allowFailure: false,
      }),
      token
        ? client.multicall({
            contracts: [
              { address: token.address, abi: erc20Abi, functionName: 'symbol' },
              { address: token.address, abi: erc20Abi, functionName: 'decimals' },
            ],
            allowFailure: false,
          })
        : null,
    ])
    ;[owner, stored, siblingStored] = [o as Address, a as Hex, s as Hex]
    if (t) onchain = [t[0], t[1]]
  } catch {
    // allowFailure: false, so a dead connection and a revert both land here — neither is "no record".
    throw new ToolError(UNREADABLE)
  }
  // The list is a snapshot; the chain is the truth. Disagreement means don't guess.
  if (token && onchain && (onchain[0].toUpperCase() !== token.symbol || onchain[1] !== token.decimals))
    throw new ToolError(`The ${token.symbol} contract ${token.address} reports symbol ${onchain[0]} with ${onchain[1]} decimals, which does not match Robinhood's list. Not preparing this send.`)
  if (owner === ZERO)
    throw new ToolError(`${name} has not been minted, so it has no addresses. Don't send to it.`)

  // Chain-specific record only, no fallback to another chain's: see send-record.ts.
  const pick = pickRecord({
    name,
    chainLabel: c.label,
    symbol,
    recordLabel: c.coin.label,
    stored,
    decode: c.coin.decode,
    sibling: sibling
      ? { chainLabel: chain === 'ethereum' ? 'Robinhood Chain' : 'Ethereum mainnet', stored: siblingStored, decode: COINS.ethereum.decode }
      : undefined,
  })
  if (!pick.ok) throw new ToolError(pick.error)
  const { address, warnings } = pick
  try {
    // From the log indexes hoodfi-gateway keeps in KV, plus the blocks since: 1.8M blocks
    // is far over the dedicated endpoint's 10,000-block getLogs cap. See logIndex.ts.
    const [transfers, addressChanges] = await Promise.all([
      readLogs(transfersSource(env), env.LOG_INDEX),
      readLogs(addressChangesSource(env), env.LOG_INDEX),
    ])
    const latest = await client.getBlockNumber()
    const fromBlock = latest > RECENT_BLOCKS ? latest - RECENT_BLOCKS : 0n
    const recentLog = (l: { b: string }) => BigInt(l.b) >= fromBlock
    const tokenId = String(BigInt(node))
    const moved = transfers
      .filter((l) => l.a.tokenId === tokenId && recentLog(l))
      .map((l) => ({ transactionHash: l.tx, args: { from: l.a.from ?? '' } }))
    const changed = addressChanges
      .filter((l) => (l.a.node ?? '').toLowerCase() === node.toLowerCase() && recentLog(l))
      .map((l) => ({ transactionHash: l.tx, args: { coinType: BigInt(l.a.coinType ?? '0') } }))
    // Judged per transaction: the mint's own transaction (its address records, a
    // partner sale's handover) is neither, anything after it is. See recent-changes.ts.
    const recent = recentChange(moved, changed, c.coinType)
    if (recent === 'changed-hands')
      warnings.push(`${name} changed hands in the last two days. Confirm the address with the recipient before sending.`)
    else if (recent === 'address-changed')
      warnings.push(`${name}'s ${c.label} address was changed in the last two days. Confirm it with the recipient before sending.`)
  } catch {
    warnings.push(`Couldn't check whether ${name}'s address changed recently.`)
  }
  // The record is right, but an r-address names an account, not a deposit: see verificationCaveat.
  if (chain === 'xrp' && address.startsWith('r'))
    warnings.push(`${name}'s XRP address is a classic address with no destination tag. That is right for a personal wallet; if it is an exchange account, ask the recipient for the tag before sending.`)
  const self = typeof args.from === 'string' ? args.from.trim() : ''
  if (self && (c.coin === COINS.ethereum ? self.toLowerCase() === address.toLowerCase() : self === address))
    warnings.unshift(`${name} points at the sending wallet itself, so this would send ${symbol} to yourself.`)

  const display = `${amount.value} ${symbol}`
  const request = c.paybox ? { chain: c.caip2, to: address, amount: amount.units.toString(), token: token?.address ?? null } : null
  const card: Card = {
    action: 'send',
    name,
    wallet: self,
    rows: [
      ['You send', display],
      ['To', address],
      ['On', c.label],
      ...(token ? ([['Token', `${token.label} · ${token.address}`]] as [string, string][]) : []),
    ],
    steps: [
      c.paybox
        ? `PayBox sends ${display} to ${name} (${address}) on ${c.label}. Your wallet pays the network fee.`
        : `PayBox can't send ${c.symbol} yet. Pay ${address} from a ${c.label} wallet.`,
    ],
    warnings,
    url: nameLink(name),
    prompt: c.paybox ? `Send ${display} to ${name} (${address}) on ${c.label} with my PayBox wallet, exactly as prepared.` : undefined,
  }
  return {
    action: 'send',
    name,
    chain,
    symbol,
    token: token ? { symbol: token.symbol, name: token.label, contract: token.address, decimals: token.decimals } : null,
    address: c.coin === COINS.ethereum ? getAddress(address) : address,
    owner: getAddress(owner),
    amount: { value: amount.value, smallest_units: amount.units.toString() },
    sendable_with_paybox: c.paybox,
    paybox_request_transfer: request,
    next: c.paybox
      ? `Show the user ${name} → ${address} and ${display} on ${c.label}, and wait for them to confirm. Then call PayBox request_transfer with credential_id (their ${chain === 'solana' ? 'Solana' : 'EVM'} wallet from list_credentials) and chain, to, amount and token exactly as given here${token ? ` (token is the ${token.symbol} contract ${token.address}; amount is in its smallest units)` : ''}. Poll get_request with its request_id until it finishes; never call request_transfer again for the same send. If PayBox refuses the chain, tell the user; don't switch to another chain.`
      : `PayBox can't send ${c.symbol} yet. Show the user the full address so they can pay it from another wallet, and have them check it character by character.`,
    warnings,
    card,
  }
}
