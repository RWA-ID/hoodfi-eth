# @hoodfi/sdk

Resolve, reverse-look-up and register `*.hoodfi.eth` names on Robinhood Chain (chain id 4663).

HoodFi names are lifetime ENS subnames, minted as ERC-721s on Robinhood Chain. There are no renewals and there is no token. They also resolve on Ethereum through ENS (CCIP-Read), so any ENS-aware wallet already reads them. This SDK is for apps that want the details: one multicall per lookup, typed results, and errors that tell an outage apart from a "no".

Keyless: it reads public RPCs and builds unsigned transactions. You sign with your own wallet.

```sh
npm install @hoodfi/sdk viem
```

## Quick start

```ts
import { createHoodfiClient } from '@hoodfi/sdk'

const hoodfi = createHoodfiClient()

// Forward: everything a name holds
const profile = await hoodfi.resolve('gm') // or 'gm.hoodfi.eth'
profile?.owner
profile?.addresses.robinhood // also: ethereum, bitcoin, solana, xrp
profile?.records.avatar

// Paying a name: the record for THAT chain, or an error
const { address, warnings, caveat } = await hoodfi.getSendAddress('gm', 'robinhood')

// Reverse: which name to show for a wallet
const { primary, names } = await hoodfi.lookupAddress('0x…')

// Is it free, and what does it cost?
const check = await hoodfi.checkName('alice')
check.available, check.price.usdg // 3_000_000n = $3 (USDG, 6 decimals)
```

## Registering

```ts
import { createWalletClient, custom } from 'viem'
import { createHoodfiClient, robinhoodChain } from '@hoodfi/sdk'

const hoodfi = createHoodfiClient()
const wallet = createWalletClient({ chain: robinhoodChain, transport: custom(window.ethereum) })
const [account] = await wallet.getAddresses()

const { steps } = await hoodfi.buildRegistration({ name: 'alice', account, payWith: 'eth' })
for (const step of steps) {
  const hash = await wallet.sendTransaction({ account, to: step.to, data: step.data, value: step.value })
  const receipt = await hoodfi.publicClient.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') throw new Error(`${step.description} reverted`)
}
```

- **The name goes to whoever sends the transaction.** The registrar mints to `msg.sender` and takes no recipient, so to give a name to someone else, mint it and then transfer it.
- `payWith: 'usdg'` adds an `approve` step first when the allowance is short.
- ETH payments send the quoted price plus a buffer (`overpayBps`, default 100 = 1%) so the transaction still goes through if the registrar owner reprices between quote and send. The registrar refunds the excess to the sender in the same transaction.
- Prices: $3 for 4+ characters, $5 / $10 / $15 for 3 / 2 / 1 characters in USDG. The ETH price is a fixed amount per tier that the registrar owner sets, not an oracle price, so in dollars it drifts with ETH. `checkName` returns both as currently set.

## Proof of human (Self Agent ID)

A name owner can prove a real person stands behind their name. They scan a passport once in the [Self](https://self.xyz) app, which mints a soulbound agent on Celo, then link their name to that agent with one text record. Nothing personal is stored or disclosed.

```ts
const proof = await hoodfi.checkHuman('joe.hoodfi.eth')
// { verified: true, reason: 'human-verified', agentId: '114', nullifier: '3001…', proofExpiresAt: 1828000000n, … }
```

A name counts only while **all** of these hold, read live on Robinhood Chain and Celo:

1. the name is minted;
2. it holds the link record for the agent (the owner's opt-in);
3. the agent's owner on Celo is the name's owner, so nobody can borrow someone else's proof, and a **sold name loses the badge**;
4. Self's registry says the proof exists and is fresh (proofs last up to a year).

`verified` is `true`, `false` (see `reason`) or `"inconclusive"` when a read failed. **Never treat inconclusive as "not human"**; check again.

### Allowlists: one spot per person

One passport can back up to **10** Self agents on mainnet, so counting verified *names* lets one person in ten times. Every verified result carries a `nullifier`, the same for all of one person's agents. `humansFor` dedupes by it:

```ts
const rows = await hoodfi.humansFor(wallets, { onProgress: (done, total) => … })
const allowlist = rows.filter((r) => r.status === 'verified').map((r) => r.wallet)
```

Each wallet comes back `verified`, `duplicate` (same person as an earlier wallet: **the first wallet in your input order keeps the spot**), `not-verified`, `inconclusive` or `invalid`, in input order. A nullifier is one identity document, so a person with two passports counts twice.

Enforce the list in your mint contract (a Merkle root, for example). A check that only runs in your UI doesn't stop a bot calling the contract directly.

### As of a past block

Pass `blockNumber` (a Robinhood Chain block, such as a payment's) to `checkHuman` or `humansFor` to get the answer as it stood at that block:

```ts
const then = await hoodfi.checkHuman('joe.hoodfi.eth', { blockNumber: 132_393_999n })
then.asOf // { robinhoodBlock, celoBlock, timestamp }

const rows = await hoodfi.humansFor([payer, payee], { blockNumber: receipt.blockNumber })
const samePerson = rows[0].nullifier !== null && rows[0].nullifier === rows[1].nullifier
```

- **Robinhood Chain is rebuilt from the registry's logs**: `Transfer` for who held the name, `TextChanged` and `VersionChanged` for the link. Public Robinhood Chain RPCs keep only about 8 minutes of state, so the SDK never makes an `eth_call` at an old block there. The default RPC allows 9M-block log ranges. An RPC with a smaller `eth_getLogs` cap will refuse these scans.
- **Celo is read at the last block at or before that block's timestamp**, with `eth_call` at that block. This needs a Celo RPC that serves historical state. The default, Forno, does. Proof freshness is judged at that Celo block's time. Pass `celoBlockNumber` to choose the Celo block yourself.
- **`humansFor` uses the names each wallet held at that block**, not today's, and reads every name's link records in one scan for all wallets.
- **Self's API is never asked**, because it only knows the present. Without it, an agent with its own key that a name had not linked yet reports `no-agent`, not `not-linked`. Either way the name isn't verified.
- The same rule applies here: a failed read is `inconclusive`, never `false`.

### Linking a name

```ts
const step = hoodfi.buildHumanLink({ name: 'joe.hoodfi.eth', agentId: 114 }) // sign as the name's owner
const unlink = hoodfi.buildHumanLink({ name: 'joe.hoodfi.eth', agentId: 114, remove: true })
```

Pass `network: 'celo-sepolia'` to `checkHuman`, `humansFor` or `buildHumanLink` for Self's testnet, which accepts mock passports. Label those results as tests.

## Errors

Every failure is a `HoodfiError` with a `code`:

| code | meaning |
| --- | --- |
| `INVALID_NAME` | Not a valid hoodfi name (or address). Nothing was read. |
| `NOT_REGISTERED` | `getSendAddress` on a name nobody holds. (`resolve` returns `null` instead.) |
| `NO_RECORD` | The name has no address for that chain. **Don't fall back to another chain's record.** |
| `UNAVAILABLE` | `buildRegistration` on a taken, reserved or paused name. |
| `UNREADABLE` | The RPC or API didn't answer. **This tells you nothing about the name.** Retry it, and never show it as "not registered" or "no names". |

## Things that bite

- **`gm.eth` is not `gm.hoodfi.eth`.** `resolve` and `getSendAddress` reject any `.eth` name outside `hoodfi.eth` rather than quietly reading the hoodfi name with the same label, which could belong to someone else entirely.
- **Robinhood Chain and Ethereum are separate records.** They normally hold the same address. `getSendAddress('x', 'robinhood')` never borrows the Ethereum record (or vice versa). A Safe or other contract wallet exists only on the chains it was deployed to, and funds sent to its address on another chain can be stuck.
- **Records don't follow the token.** After a name is sold, its address records still point at the seller until the new owner updates them. `lookupAddress` only names a wallet `primary` when the name resolves back to that wallet.
- **Solana addresses have no checksum**, and a classic XRP address carries no destination tag. `getSendAddress` returns a `caveat` for these; show it to the user.
- The Robinhood Chain coinType is `2147488311n`. In JavaScript, `0x80000000 | 4663` evaluates to a negative number, which silently reads nothing.

## Options

```ts
createHoodfiClient({
  rpcUrls: ['https://your-robinhood-rpc'], // tried before the public RPCs; recommended on servers
  publicClient,                            // or bring your own viem client (chain 4663)
  apiUrl: 'https://ccip.hoodfi-mcp.com',   // reverse-lookup API
  fetch,                                   // custom fetch
  celoRpcUrls: { celo: 'https://your-celo-rpc' }, // proof-of-human reads; default forno.celo.org
})
```

The public RPC rate-limits by IP. Servers doing volume should pass their own endpoint.

## Also exported

`selfAgentLinkKey`, `dedupeByHuman`, `SELF_AGENT_REGISTRIES`, `checkLabel`, `checkHoodfiName`, `normalizeLabel`, `tierOf`, `fullName`, `decodeContenthash`, `CHAINS`, `CONTRACTS`, `robinhoodChain`, the coin-type constants, and the minimal `registrarAbi` / `registryAbi`.

## Related

- Integration guide: [docs/INTEGRATING.md](https://github.com/RWA-ID/hoodfi-eth/blob/main/docs/INTEGRATING.md)
- Drop-in mint widget: [`@hoodfi/widget`](https://www.npmjs.com/package/@hoodfi/widget)
- MCP server for AI agents: `https://hoodfi-mcp.com/mcp`
- Contracts and owners: [contracts/README.md](https://github.com/RWA-ID/hoodfi-eth/blob/main/contracts/README.md)

MIT
