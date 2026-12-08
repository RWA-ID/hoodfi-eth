# Integrating HoodFi Names

A one-page guide for wallets, launchpads, explorers and agents. Every endpoint below is
free and needs no API key. Source for all of it is in this repository (MIT).

`*.hoodfi.eth` names are ENS subnames. Each one is an ERC-721 on Robinhood Chain (4663), and
resolves from Ethereum mainnet through `HoodfiL1Resolver` over CCIP-Read (ENSIP-10 +
EIP-3668). Addresses are in [`contracts/README.md`](../contracts/README.md).

## Quick start: `@hoodfi/sdk`

Sections 1, 2 and 5 below, plus checking and registering names, are wrapped in one typed,
keyless package ([`sdk/`](../sdk/README.md)). It's viem-based and builds unsigned
transactions; you sign.

```sh
npm install @hoodfi/sdk viem
```

```ts
import { createHoodfiClient } from '@hoodfi/sdk'

const hoodfi = createHoodfiClient()

await hoodfi.resolve('gm')                          // owner, addresses, records, website (or null)
await hoodfi.getSendAddress('gm', 'robinhood')      // that chain's record only, never a fallback
await hoodfi.lookupAddress('0x…')                   // { primary, names } for a wallet
await hoodfi.checkName('alice')                     // availability + current price
await hoodfi.buildRegistration({ name: 'alice', account }) // steps to sign and send
```

Failures throw a `HoodfiError` with a `code`. `UNREADABLE` means the RPC or API didn't
answer: retry, and never show it as "not registered". The rest of this page explains what
the SDK does under the hood, for anyone calling the contracts and endpoints directly.

## 1. Name → address

Use your ENS library as you would for any `.eth` name. viem, ethers and wagmi follow the
`OffchainLookup` on their own:

```ts
const address = await mainnetClient.getEnsAddress({ name: 'gm.hoodfi.eth' })
```

### Sending funds: read the record for the chain you're sending on

This is the one rule HoodFi integrators most often get wrong.

| Sending on | Read | Notes |
|---|---|---|
| Robinhood Chain | `addr(node, 2147488311)` (ENSIP-11, `0x80000000 \| 4663`) | Never the one-argument `addr(node)`, which returns coinType 60 |
| Ethereum mainnet | `addr(node, 60)` | |
| Bitcoin / Solana / XRP Ledger | ENSIP-9 coinTypes 0 / 501 / 144 | Stored in each chain's binary encoding |

**Don't fall back to another chain's record when the one you need is empty.** A
key-held account has the same address on every EVM chain, but a contract wallet such as a
Safe exists only where it was deployed. Funds sent to its address on another chain can be
stuck. The registrar writes both EVM records at mint and hoodfi.name/manage writes them
together, so an empty record means someone wrote to the registry directly. In that case, ask
the recipient. The reference implementation is [`mcp/src/send-record.ts`](../mcp/src/send-record.ts),
with tests in `send-record.test.mjs`.

Checksums: only Bitcoin and XRP addresses carry one. A Solana address has no checksum, and an
Ethereum address is only verified when it has EIP-55 capitalisation. A classic XRP `r…`
address has no destination tag, which an exchange deposit needs.

## 2. Address → name

`getEnsName` returns a hoodfi name only for holders who set it as their ENS primary on
mainnet. Most holders never send a mainnet transaction, so use the reverse lookup
endpoint, which covers both cases:

```
GET https://ccip.hoodfi-mcp.com/owner/{address}/names
→ { address, primary, primarySource, names: [{ name, node, addr, resolves, avatar }] }
```

- `primary` is only ever a name whose ETH record resolves back to that address. An address
  can't claim someone else's name.
- `primarySource` is `"ens"` when the holder chose it, and `"inferred"` otherwise.
- A failed chain read returns a **502, never an empty list**. Keep showing the address and
  retry, and don't cache "no name". Responses are cached for 60 seconds, CORS is open.

Display order: in-app choice → ENS primary → `primary` → short address. The full response
format and the "respect the holder's primary" rule are in the root README under
[Reverse lookup](../README.md#reverse-lookup--showing-a-name-instead-of-0x).

## 3. Selling names: `@hoodfi/widget`

```html
<script src="https://unpkg.com/@hoodfi/widget/dist/widget.js"
        data-partner="0xYourManagingWallet" data-price="$5"></script>
```

No approval from us is needed. Call `HoodfiPartnerRouter.setPartner(price, name, payout)` once.
You set your own price in USDG, and the margin over the base fee accrues to `payout` as a pull
payment. Partner sales are 4+ character names only. Setup, options and theming are in
[`widget/README.md`](../widget/README.md). Add `data-verify="true"` to send buyers on to
prove they're human once the name is theirs (section 5).

If you call `registerViaPartner` yourself instead of linking buyers to hoodfi.name, approve
the router for **exactly** the quoted `partnerPrice`, never an unlimited amount. The router
charges the price that's current when the purchase executes. With an exact approval, a price
change between quote and purchase makes the transaction fail instead of charging the buyer
more. Read the price with `quote(label, partner)` right before building the approval.

To mint directly instead, `HoodfiRegistrar` exposes `status(label)` and `priceOf(label)`
for reads, and `register(label)` (ETH) and `registerWithUsdc(label)` (USDG) for minting. The
name is minted to the transaction sender, and there is no recipient argument.

## 4. Agents: MCP server

`https://hoodfi-mcp.com/mcp` (streamable HTTP) has 16 tools. They check and register names,
set records, subnames and the mainnet primary name, resolve a name to send to it, and send or
buy NFTs on Robinhood Chain. Write tools return unsigned, fully filled transactions, and the
server holds no keys. See [hoodfi.name/mcp](https://www.hoodfi.name/mcp/).

## 5. Allowlist verified humans: `@hoodfi/humans`

For NFT launches and whitelists that want people, not bots. A holder can prove a real person
holds their name: they scan their passport in the [Self](https://self.xyz) app (a
zero-knowledge proof, so no personal data leaves the phone), which mints a soulbound
[Self Agent ID](https://github.com/selfxyz/self-agent-id) on Celo, then they link it to the
name from **hoodfi.name/manage → Prove a human holds this name**. That is one text record:
ENSIP-25 `agent-registration[<ERC-7930 registry address>][<agentId>]` = `1`.

Turn a sign-up list into an allowlist with **one spot per person**:

```sh
npx @hoodfi/humans export signups.csv --partner 0xYourPartnerAddress
```

It writes the allowlist and an [OpenZeppelin standard](https://github.com/OpenZeppelin/merkle-tree)
Merkle tree (root, proofs, and the few Solidity lines your mint contract needs). Wallets that
aren't verified get your partner mint link in the report, so you earn on the names they
register. Details in [`cli/README.md`](../cli/README.md).

From code, the same checks are in the SDK:

```ts
await hoodfi.checkHuman('gm')       // { verified: true | false | 'inconclusive', reason, agentId, proofExpiresAt, … }
await hoodfi.humansFor(wallets)     // per wallet: verified | duplicate | not-verified | inconclusive | invalid
```

A name counts as human-verified only while all of these hold, read live:

1. It holds the link record for the agent (the owner's opt-in).
2. `ownerOf(agentId)` on Celo equals the name's current owner on Robinhood Chain.
3. `hasHumanProof(agentId)` and `isProofFresh(agentId)` are true (proofs last up to a year).

One passport can back up to 10 Self agents, so `humansFor` dedupes by the proof's nullifier:
the first wallet in your list keeps the spot, later ones come back `duplicate`. Keep your list
in sign-up order.

**`inconclusive` says nothing about the wallet.** It means a read failed. Retry it; never
treat it as "not human". Enforce the allowlist in the mint contract with the Merkle root: a
check that only runs on your website doesn't stop a bot calling the contract directly.

### Agents backed by a verified human

The same check answers a second question: which accountable person stands behind an agent.
Use it before an agent trades with you, pays you, posts, or claims a free tier.

1. A person verifies with their own wallet and keeps the agent's name there, e.g.
   `trader.hoodfi.eth`.
2. They point the name's address records at the wallet the agent operates. The agent never
   holds the name, so a compromised agent can't sell it, unlink it or move the proof.
3. A counterparty resolves the name to find the agent's wallet and calls `checkHuman` to
   confirm a verified person holds it.

```ts
const proof = await hoodfi.checkHuman('trader')
if (proof.verified === 'inconclusive') retryLater()      // a failed read, not a no
else if (proof.verified) {
  const { address } = await hoodfi.getSendAddress('trader', 'robinhood') // the agent's wallet
  // proof.owner     = the human's wallet that holds the name
  // proof.nullifier = the person, the same across every agent they back
}
```

Starting from a paying wallet instead of a name (x402, a paid API), look it up with
`lookupAddress(wallet)`, then check the returned name. Key rate limits, quotas and faucets on
`proof.nullifier`, not the wallet: one passport can back up to 10 agents, and they share one
allowance. The proof says a unique human holds the name. It doesn't say who, and it doesn't
vouch for what the agent does. The holder revokes it in one transaction by removing the link
record or moving the name.

## Traps

- **Records don't follow the token.** The L2Registry has no transfer hook. After a
  secondary sale, `addr` still points at the **seller** until the buyer resets it. If you
  show secondary listings, prompt buyers to re-point their records. The partner router does
  this for its own sales.
- **A human proof follows the owner, not the token.** The agent is soulbound to the wallet
  that verified, so a sold name stops counting as verified until the new owner verifies.
  Check at snapshot time, not when the name was first seen.
- **Trust Wallet's non-ETH send screen** doesn't follow wildcard / CCIP resolution for
  offchain subnames. ETH addresses resolve everywhere.
- **Blocked labels.** A few infrastructure labels (`www`, `mcp`, `rpc`, `ens`, `eth`, …) are
  blocklisted on chain and can never be minted. `status()` returns `4` for them.
