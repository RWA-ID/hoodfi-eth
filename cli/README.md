# @hoodfi/humans

Allowlist only verified humans for your NFT or token launch.

A wallet qualifies when it holds a [hoodfi name](https://www.hoodfi.name) that a real person has verified with their passport through [Self](https://self.xyz). The passport check is a zero-knowledge proof on the holder's phone: nobody, including you and HoodFi, sees any personal data.

**One spot per person.** One passport can back several wallets. `hoodfi-humans` recognises the same person behind different wallets, and only the first of them in your list gets the spot.

```sh
npx @hoodfi/humans export signups.csv
```

Example output:

```
wallets checked     1840
verified humans     612   ← one spot each
same person again   37
not verified        1189

Merkle root         0x…
allowlisted         612 wallets, one per person
files               hoodfi-allowlist/ (results.csv, allowlist.txt, merkle.json, proofs.json, AllowlistMint.sol.txt)
```

## Commands

| | |
| --- | --- |
| `hoodfi-humans check <wallets>` | Check each wallet and print a summary. `--out report.csv` (or `.json`) writes a row per wallet. |
| `hoodfi-humans export <wallets>` | Check, then write the allowlist and its Merkle tree. |
| `hoodfi-humans name <name.hoodfi.eth>` | Check one name. |

`<wallets>` is a CSV, a TXT file with one address per line, a JSON array, or `-` for stdin. In a CSV, a header named `address` or `wallet` picks the column.

**Order matters.** When one person shows up with several wallets, the first one in your file keeps the spot. Export your sign-ups in sign-up order for first come, first served.

## Earn on the names your community registers

Pass your [HoodFi partner](https://www.hoodfi.name/integrate/#widget) address:

```sh
npx @hoodfi/humans check signups.csv --out report.csv --partner 0xYourPartnerAddress
```

Every wallet that isn't verified gets your mint link (`https://www.hoodfi.name/mint/?partner=0x…`) in the report's `get_verified` column. Send it to them. When they register a name through it, you keep your margin over the $3 base price. Registering as a partner is free and permissionless; the CLI checks your address is registered before it prints any link.

Holders verify from **Manage → Prove a human holds this name** on hoodfi.name: they scan their passport in the Self app, then sign one transaction to link it to their name.

## What `export` writes

| file | what |
| --- | --- |
| `merkle.json` | The root, plus the full tree in [OpenZeppelin's standard format](https://github.com/OpenZeppelin/merkle-tree) (`StandardMerkleTree.load()`). |
| `proofs.json` | Each allowlisted wallet's proof, for your mint page to pass to the contract. |
| `allowlist.txt` | The allowlisted wallets, one per line. |
| `results.csv` | Every input wallet with its status and reason. |
| `AllowlistMint.sol.txt` | The few lines your mint contract needs. |

The leaf for a wallet is `keccak256(bytes.concat(keccak256(abi.encode(wallet))))`, so OpenZeppelin's `MerkleProof.verify(proof, root, leaf)` checks it onchain:

```solidity
bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(msg.sender))));
require(MerkleProof.verify(proof, allowlistRoot, leaf), "not on the allowlist");
```

**Enforce the list in the contract.** A check that only runs on your website does not stop a bot calling the contract directly.

## Statuses

| status | meaning |
| --- | --- |
| `verified` | Holds a human-verified hoodfi name. Gets the spot. |
| `duplicate` | Same person as an earlier wallet (`duplicate_of`). No spot. |
| `not-verified` | No verified name. `reason` says why: `no-name`, `no-agent`, `not-linked`, `proof-expired`… |
| `inconclusive` | A read failed. This says **nothing** about the wallet. |
| `invalid` | Not an address, or the same wallet twice (`repeated-wallet`). |

`hoodfi-humans` retries inconclusive wallets (`--retries`, default 2). `export` refuses to run while any remain, because leaving them out would silently drop real people. Run it again, use your own RPC (`--rpc`), or pass `--allow-inconclusive` to leave them out on purpose. Exit code `2` means the run finished with inconclusive wallets.

## Options

```
--out <file>           check: report as .csv or .json
--out-dir <dir>        export: output folder (default ./hoodfi-allowlist)
--partner <0x…>        your HoodFi partner address (adds your mint link to the report)
--testnet              Self's testnet with mock passports. Results are tests only.
--concurrency <n>      wallets checked at once (default 4)
--retries <n>          extra passes over failed reads (default 2)
--allow-inconclusive   export anyway, leaving inconclusive wallets out
--with-nullifier       include each person's Self nullifier in reports
--rpc <url>            your Robinhood Chain RPC (recommended above a few hundred wallets)
--celo-rpc <url>       your Celo RPC
--json                 machine-readable output
-q, --quiet            no progress output
```

The public RPCs throttle per IP. For large lists, pass your own `--rpc`.

## What it proves, and what it doesn't

- A verified name means its **current** owner holds a Self proof of human. A sold name loses it.
- Proofs last up to a year; an expired one shows as `proof-expired`.
- "One person" means one identity document. Someone with two passports counts twice.
- Self verifies documents; it is not KYC, and the badge does not identify anyone.

## Use it from code

```ts
import { createHoodfiClient } from '@hoodfi/sdk'
import { checkWallets, allowlist, merkleExport } from '@hoodfi/humans'

const rows = await checkWallets(createHoodfiClient(), wallets)
const { root, proofs } = merkleExport(allowlist(rows))
```

Built on [`@hoodfi/sdk`](https://www.npmjs.com/package/@hoodfi/sdk) (`checkHuman`, `humansFor`). MIT.
