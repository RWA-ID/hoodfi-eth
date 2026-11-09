# Plan: HoodFi names sold over x402 (x402Fi)

Status: **deployed 2026-11-08.** `HoodfiX402Registrar` is live on Robinhood Chain at
[`0x64A6439a05aa4c91c3ACE97842a98148888A2534`](https://robinhoodchain.blockscout.com/address/0x64A6439a05aa4c91c3ACE97842a98148888A2534)
(owner: HoodFi Safe; source exact-match on Sourcify), and sold through x402Fi at
`POST https://x402fi.dev/g/hoodfi-names/register/<name>`. First registration: `dominic.hoodfi.eth`.

## Why

x402 buyers (AI agents) only **sign** a USDG authorization; they never send a
transaction. HoodFi's registrar and partner router both mint to `msg.sender` and pull
USDG from it, so neither can sell to an x402 buyer directly.

A new, dedicated contract closes the gap in **one transaction**: it takes the buyer's
signed USDG authorization, pays the registrar, registers the name, points the name's
records at the buyer and hands them the NFT. If any step fails, everything reverts and
the buyer is not charged. No relayer service ever holds funds or names.

## Live facts this builds on (read on-chain 2026-11-08)

| | |
|---|---|
| Registrar (live) | `0x56be5565acc823f4195c2cf3b9046C083633209a`, owner = HoodFi Safe, approved on the registry |
| L2Registry | `0xf2bABA012244bdD7445129597350054E1B3aEe5C` |
| USDG | `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` (`registrar.usdc()`), EIP-3009, domain `Global Dollar` v`1` |
| Prices `priceUsdc(tier)` | 1 char $15 · 2 char $10 · 3 char $5 · 4+ $3 |
| `shortsOpen` | true |
| coinType | `2147488311` (Robinhood Chain) |
| Owner of the new contract | **existing HoodFi Names Safe `0x837F…1330`** (Hector's choice, an explicit exception to the "fresh Safe per new contract" default) |

## Contract: `HoodfiX402Registrar` (`contracts/src/hoodfi/HoodfiX402Registrar.sol`)

Modelled on `HoodfiPartnerRouter` and reusing its proven record re-pointing.
**Never `addRegistrar()` it**: like the router, it buys through the public
`registerWithUsdc` as an ordinary customer, so the blocklist, tier prices and
`shortsOpen` all keep applying.

```solidity
// views
function quote(string label) external view returns (uint256 price, uint8 status, bool available);

// anyone may submit; the signature decides who pays and who receives
function registerWithAuthorization(
    string calldata label,
    address buyer,                 // = EIP-3009 `from`, receives the name
    uint256 value,                 // must equal quote(label).price exactly
    uint256 validAfter, uint256 validBefore, bytes32 nonce,
    uint8 v, bytes32 r, bytes32 s
) external nonReentrant;

// owner (Safe) only
function refund(address to, uint256 amount) external onlyOwner; // stray / front-run USDG
```

`registerWithAuthorization`, in order:
1. `status(label) == 0`, tier allowed (`shortsOpen` for 1-3 chars), price = `priceUsdc(tierOf(label))`; `value != price` → revert `PriceChanged` (x402Fi re-quotes).
2. `usdg.transferWithAuthorization(buyer, address(this), value, …)`: USDG itself checks the signature, the amount, the expiry and that the nonce is unused. The signed `to` must be this contract.
3. `forceApprove(registrar, price)`; `registrar.registerWithUsdc(label)` mints to this contract.
4. **Re-point `addr(coinType)` and `addr(60)` to `buyer`** (the router's "step that cannot be skipped", copied with its mutation test).
5. `registry.safeTransferFrom(this, buyer, node)`.
6. Assert the contract's USDG balance is unchanged (it never keeps money); emit `X402Registration(buyer, node, label, price, nonce)`.

Properties:
- **The name always goes to the signer.** Nobody can redirect a payment, because `buyer` is bound by the signature.
- **No margin, no fee.** The full price reaches HoodFi through the registrar exactly as a direct sale does. x402Fi takes 0% and pays the gas.
- **Front-running:** someone can submit the buyer's authorization straight to USDG. They gain nothing, but the USDG lands in this contract with no name. Normal balance is always 0, so any balance is identifiable from `Transfer` / `AuthorizationUsed` events, and the Safe returns it with `refund`.
- **Limitation:** USDG's EIP-3009 takes v/r/s (EOA signatures). Smart-contract-wallet buyers can't use this path, same as x402's `exact` scheme generally.

## Tests (Foundry, `contracts/test/hoodfi/`)

Unit (`HoodfiX402Registrar.t.sol`, local L2Registry + HoodfiRegistrar + an EIP-3009 mock USDG):
- happy path for each tier: buyer owns the NFT, `addr(coinType)` and `addr(60)` = buyer, contract balance 0
- **mutation-test the re-pointing:** delete the two `setAddr` lines and a test must fail
- wrong `value`, price change between quote and call, taken / blocked / invalid label: revert with **no USDG moved**
- expired / not-yet-valid / reused nonce / signature by someone else / `to` ≠ contract
- someone other than the buyer submits: the buyer still receives the name
- front-run then call reverts; `refund` by owner only; never `registrar` on the registry

Fork (`HoodfiX402Registrar.fork.t.sol`, live Robinhood Chain, skipped without `ROBINHOOD_RPC_URL`): deploy against the live registrar, register a salted 4+ name with a funded test key, check ownership and records, and **measure gas** (expect ~200-300k).

## Deploy

`contracts/scripts/DeployX402Registrar.s.sol`: constructor takes the registrar and the **owner = HoodFi Safe**, so the deployer never holds any power. The script refuses any chain but 4663 and checks owner, wiring and "not a registrar" after deploying.
Then verify the source (done on Sourcify) and add it to the docs and contract lists.

## x402Fi side (separate repo, after the contract is live)

A new endpoint pricing mode, **`contract`**:
- `POST /g/hoodfi-names/register/<label>`: x402Fi calls `quote(label)` on-chain. Unavailable → 409 with the reason, not charged. Otherwise a 402 with `payTo` = the contract and `amount` = the exact price.
- On the paid retry: verify the signature (to = contract), then settle by calling `registerWithAuthorization` instead of a plain USDG transfer. The response is `{name, node, owner, tx}`, with ledger row and receipt as usual.
- Ceiling $15 (the 1-char price), shown on the listing. Free lookup stays free.
- Generic shape: any seller contract exposing `quote(bytes)` + `…WithAuthorization(…)` can plug in later.

## Rollout

1. Build the contract and the unit and fork tests. Hector reviews the diff (no push: `main` deploys).
2. Hector runs the deploy; I verify it on-chain (owner = Safe, not a registrar, immutables correct).
3. x402Fi `contract` mode; dry-run with a no-funds signature (expect "insufficient funds").
4. Hector buys one cheap 4+ char name ($3) via x402 from his own wallet; I verify NFT owner, records, USDG flow and the receipt.
5. Add the endpoint to the HoodFi listing.
