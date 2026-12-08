import type { Metadata } from "next";
import Link from "next/link";
import { ArrowNE } from "@/components/ArrowNE";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { PageView } from "@/components/PageView";
import { PARTNER_ROUTER_ADDRESS } from "@/lib/contracts";
import { ROBINHOOD_EXPLORER } from "@/lib/chains";
import { ogMetadata } from "@/lib/metadata";
import { REPO_URL, WIDGET_DOCS_URL } from "@/lib/site";

export const metadata: Metadata = ogMetadata({
  title: "Integrate",
  description:
    "Every way to build on HoodFi Names: verify that a real person holds a name or backs an agent, sell names on your own site, show the name a wallet chose, resolve names to send funds, and connect agents over MCP. Keyless, free, open source.",
  path: "/integrate/",
  image: "/og/integrate.png",
});

/**
 * The integration hub: every tool a platform can build with, on one page.
 *
 * Replaced the integration half of /partner/, which was only reachable from the footer
 * and read as a partnership pitch when most visitors wanted docs. /partner/ is now the
 * contact form; this is the reference.
 *
 * The route also has to be claimed: `vercel.json` rewrites any bare `/[a-z0-9-]{1,32}` to
 * the gateway's name card, so without a page here `/integrate` would look up a name.
 *
 * Snippets mirror docs/INTEGRATING.md and the package READMEs, kept to the calls that
 * define each tool. Option lists live in the READMEs and are linked, not copied: a list
 * duplicated here is a list that goes stale. Prices are not named for the same reason,
 * except the $3 base the CLI README also states.
 */

const PKG = (dir: string) => `${REPO_URL}/tree/main/${dir}`;
const INTEGRATING_URL = `${REPO_URL}/blob/main/docs/INTEGRATING.md`;
const SELF_URL = "https://self.xyz";
const SELF_AGENT_ID_URL = "https://docs.self.xyz/docs/agent-id/overview/";

const TOOLS = [
  {
    href: "#human",
    tag: "new",
    title: "Proof of human",
    body: "Check that a real person holds a name, or stands behind an agent. Allowlists with one spot per person.",
    pkg: "@hoodfi/humans · @hoodfi/sdk",
  },
  {
    href: "#widget",
    title: "Sell names",
    body: "A script tag that sells names on your site at your price. You keep the margin.",
    pkg: "@hoodfi/widget",
  },
  {
    href: "#names",
    title: "Address → name",
    body: "Show the name a wallet chose instead of 0x. One keyless call.",
    pkg: "REST · @hoodfi/sdk",
  },
  {
    href: "#resolve",
    title: "Name → address",
    body: "Resolve a name to send funds, reading the record for the chain you send on.",
    pkg: "any ENS library · @hoodfi/sdk",
  },
  {
    href: "#sdk",
    title: "The SDK",
    body: "Everything above in one typed, keyless package. Builds unsigned transactions; you sign.",
    pkg: "@hoodfi/sdk",
  },
  {
    href: "#mcp",
    title: "Agents over MCP",
    body: "Agents check, register and manage names, and send to them. No keys held on our side.",
    pkg: "hoodfi-mcp.com/mcp",
  },
];

/* ─── Proof of human ───────────────────────────────────────────────────────────────── */

const HOLDER_STEPS = [
  {
    n: "01",
    title: "Scan a passport in Self",
    body: "The holder scans their passport or ID in the Self app. It's a zero-knowledge proof made on the phone: no name, number or photo leaves it, and nobody — you, us or Self — sees personal data.",
  },
  {
    n: "02",
    title: "Self mints an agent ID",
    body: "Self mints a soulbound Self Agent ID on Celo to the holder's wallet, carrying the proof of human. Self pays the gas. The proof lasts up to a year and is refreshed in the app.",
  },
  {
    n: "03",
    title: "Link it to the name",
    body: "On hoodfi.name/manage → Prove a human holds this name, the holder signs one transaction on Robinhood Chain that writes one text record linking the name to that agent.",
  },
];

const CONDITIONS = [
  {
    title: "The name opted in",
    body: (
      <>
        It holds the ENSIP-25 link record{" "}
        <span className="data break-all">agent-registration[&lt;registry&gt;][&lt;agentId&gt;] = 1</span>.
        Only the owner can write it.
      </>
    ),
  },
  {
    title: "Same owner on both chains",
    body: (
      <>
        <span className="data">ownerOf(agentId)</span>{" "}on Celo equals the name&apos;s current owner
        on Robinhood Chain. Sell the name and it stops counting until the new owner verifies.
      </>
    ),
  },
  {
    title: "A fresh proof",
    body: (
      <>
        <span className="data">hasHumanProof</span>{" "}and <span className="data">isProofFresh</span>{" "}
        are both true on the Self registry. An expired proof reads as not verified.
      </>
    ),
  },
];

const ALLOWLIST_SNIPPET = `npx @hoodfi/humans export signups.csv --partner 0xYourPartnerAddress

wallets checked     1840
verified humans     612   ← one spot each
same person again   37
not verified        1189

Merkle root         0x…
files               hoodfi-allowlist/ (results.csv, allowlist.txt,
                    merkle.json, proofs.json, AllowlistMint.sol.txt)`;

const SOLIDITY_SNIPPET = `bytes32 public immutable allowlistRoot; // merkle.json → root

function mint(bytes32[] calldata proof) external {
  bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(msg.sender))));
  require(MerkleProof.verify(proof, allowlistRoot, leaf), "not on the allowlist");
  // one per wallet, then mint …
}`;

const AGENT_SNIPPET = `import { createHoodfiClient } from '@hoodfi/sdk'
const hoodfi = createHoodfiClient()

// An agent introduces itself as trader.hoodfi.eth. Before you trust it:
const proof = await hoodfi.checkHuman('trader')

if (proof.verified === 'inconclusive') retryLater() // a failed read, not a no
else if (proof.verified) {
  // A real person holds this name and has a fresh passport proof.
  const { address } = await hoodfi.getSendAddress('trader', 'robinhood')
  // address  = the wallet the agent operates (the name's record)
  // proof.owner     = the human's wallet that holds the name
  // proof.nullifier = that person, the same across every agent they back
}`;

const SDK_HUMAN_SNIPPET = `await hoodfi.checkHuman('gm')
// { verified: true | false | 'inconclusive', reason, agentId,
//   owner, agentOwner, proofExpiresAt, nullifier, linkKey }

await hoodfi.humansFor(wallets)
// per wallet: verified | duplicate | not-verified | inconclusive | invalid
// dedupes by nullifier: the first wallet in your list keeps the spot`;

const REASONS: [string, string][] = [
  ["human-verified", "All three conditions hold right now."],
  ["not-registered", "No such name."],
  ["no-agent", "The owner holds no Self agent."],
  ["not-linked", "The owner has an agent, but the name doesn't link to it."],
  ["owner-mismatch", "The linked agent belongs to another wallet — usually a sold name."],
  ["agent-not-found", "The linked agent no longer exists."],
  ["no-human-proof", "The agent carries no proof of human."],
  ["proof-expired", "The proof needs refreshing in the Self app."],
  ["read-failed", "A chain read failed. verified is 'inconclusive': retry."],
];

/* ─── Selling names ────────────────────────────────────────────────────────────────── */

const WIDGET_STEPS = [
  {
    n: "01",
    title: "Set your price",
    body: "One call to HoodfiPartnerRouter.setPartner(price, name, payout). The payout address is separate from the wallet that calls it, so a hot key can configure and a Safe can be paid.",
  },
  {
    n: "02",
    title: "Embed the widget",
    body: "A script tag. It renders the registration panel in your accent colour, light or dark, inside a shadow root so neither your CSS nor ours can reach the other. No build step.",
  },
  {
    n: "03",
    title: "Withdraw",
    body: "Every sale credits your price minus the base fee. It accrues on-chain and you withdraw in USDG whenever you like — a pull payment, so your treasury can never hold up a buyer.",
  },
];

/**
 * `0xYourPayoutWallet` is deliberately not valid hex: a realistic address would be pasted
 * as-is and credit whoever owns it. The widget validates and throws instead.
 */
const EMBED_SNIPPET = `<script
  src="https://unpkg.com/@hoodfi/widget/dist/widget.js"
  data-partner="0xYourPayoutWallet"
  data-accent="#c6f702"
  data-verify="true"
></script>`;

/* ─── Address → name, name → address ───────────────────────────────────────────────── */

const NAMES_SNIPPET = `const res = await fetch(
  \`https://ccip.hoodfi-mcp.com/owner/\${address}/names\`
)
if (res.ok) {
  const { primary } = await res.json()
  label = primary ?? shortAddress(address)
} // on a 502, keep the address and try again later`;

const NAMES_RESPONSE = `GET https://ccip.hoodfi-mcp.com/owner/{address}/names
→ { address, primary, primarySource: "ens" | "inferred",
    names: [{ name, node, addr, resolves, avatar }] }`;

const RESOLVE_SNIPPET = `// Any ENS library follows the CCIP-Read lookup on its own.
const address = await mainnetClient.getEnsAddress({ name: 'gm.hoodfi.eth' })

// Sending on Robinhood Chain? Read that chain's record, nothing else:
const send = await hoodfi.getSendAddress('gm', 'robinhood')
// { address, warnings, caveat } — show warnings to the sender`;

const RECORDS: [string, string, string][] = [
  ["Robinhood Chain", "addr(node, 2147488311)", "ENSIP-11, 0x80000000 | 4663. Never the one-argument addr(node)."],
  ["Ethereum mainnet", "addr(node, 60)", ""],
  ["Bitcoin · Solana · XRP", "coinTypes 0 · 501 · 144", "ENSIP-9, each chain's binary encoding."],
];

/* ─── SDK, MCP ─────────────────────────────────────────────────────────────────────── */

const SDK_SNIPPET = `npm install @hoodfi/sdk viem

import { createHoodfiClient } from '@hoodfi/sdk'
const hoodfi = createHoodfiClient()

await hoodfi.resolve('gm')                      // owner, addresses, records, website
await hoodfi.getSendAddress('gm', 'robinhood')  // one chain's record, never a fallback
await hoodfi.lookupAddress('0x…')               // { primary, names } for a wallet
await hoodfi.checkName('alice')                 // availability + current price
await hoodfi.buildRegistration({ name: 'alice', account }) // steps to sign
await hoodfi.checkHuman('gm')                   // proof of human, read live
await hoodfi.humansFor(wallets)                 // allowlist check, one per person`;

const TRAPS = [
  {
    title: "Records don't follow the token",
    body: "The registry has no transfer hook. After a secondary sale, addr still points at the seller until the buyer resets it. Prompt buyers to re-point; the partner router does this for its own sales.",
  },
  {
    title: "A human proof follows the owner",
    body: "The Self agent is soulbound to the wallet that verified, so a sold name stops counting until the new owner verifies. Check at snapshot time, not when you first saw the name.",
  },
  {
    title: "A failed read is not a no",
    body: "A 502 from the reverse lookup, UNREADABLE from the SDK, or 'inconclusive' from checkHuman all mean a read failed. Retry. Never show them as \"no name\" or \"not human\", and never cache them.",
  },
  {
    title: "Never fall back across chains",
    body: "A Safe exists only on the chain it was deployed on. An empty record means ask the recipient, not send to the address from another chain's record.",
  },
  {
    title: "Enforce on-chain",
    body: "An allowlist checked only by your website doesn't stop a bot calling your contract. Put the Merkle root in the mint contract.",
  },
  {
    title: "Blocked labels",
    body: "A few infrastructure labels (www, mcp, rpc, ens, eth, …) can never be minted. status() returns 4 for them.",
  },
];

/* ─── Pieces ───────────────────────────────────────────────────────────────────────── */

/**
 * Ink-ground code block, matching /mcp/, with the lime offset the agent-facing blocks
 * carry there. Anything stacked under one needs ≥ 14px + breathing room to clear it.
 */
function Code({ children }: { children: string }) {
  return (
    <pre className="panel panel-ink on-ink shadow-lime data mr-[14px] overflow-x-auto p-5 text-[12.5px] leading-[1.75] text-[var(--fg)]">
      <code>{children}</code>
    </pre>
  );
}

function Cells({ items }: { items: { n?: string; title: string; body: React.ReactNode }[] }) {
  return (
    // `.shadow-lime` on the container, never the cells: they share hairlines, so a
    // per-cell offset would paint lime bars across neighbours. The paper fill is what
    // the offset reads against; mb clears it for whatever follows.
    <div className="cells shadow-lime mb-10 mr-[14px] mt-11 border-l border-t border-[var(--line-card)] bg-[var(--paper)]">
      {items.map((item) => (
        <div key={item.title} className="flex-[1_1_300px] border-b border-r border-[var(--line-card)] p-7">
          {item.n && <Chip>{item.n}</Chip>}
          <h3 className={`h-sub ${item.n ? "mt-4" : ""}`}>{item.title}</h3>
          <p className="mt-3.5 text-sm leading-relaxed text-[var(--dim)]">{item.body}</p>
        </div>
      ))}
    </div>
  );
}

/** The lime accent chip: step numbers, use-case tags, "new". */
function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="data inline-block border border-[var(--ink)] bg-[var(--lime)] px-2 py-0.5 text-[11px] uppercase tracking-[0.16em] text-[var(--ink)]">
      {children}
    </span>
  );
}

function P({ children }: { children: React.ReactNode }) {
  return <p className="mt-4 max-w-[70ch] text-sm leading-relaxed text-[var(--dim)]">{children}</p>;
}

function Ext({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="link">
      {children}
    </a>
  );
}

function DocButton({ href, children, ink = false }: { href: string; children: React.ReactNode; ink?: boolean }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={`btn ${ink ? "btn-ink" : "btn-ghost"} btn-sm`}>
      {children}
      <ArrowNE />
    </a>
  );
}

/* ─── Page ─────────────────────────────────────────────────────────────────────────── */

export default function IntegratePage() {
  return (
    <>
      <PageView />
      <Header />
      <main>
        <section className="shell pt-[clamp(40px,5vw,64px)]">
          <div className="duo items-end">
            <div>
              <div className="eyebrow">integrate / hoodfi names</div>
              <h1 className="h-page mt-[18px]">Build on names people can read.</h1>
            </div>
            <p className="lede m-0 mb-2.5 max-w-[46ch]">
              Every tool for putting hoodfi names in your product, on one page. All of it is
              free, needs no API key and no approval from us, and the source is public.
            </p>
          </div>

          <nav
            aria-label="Integration tools"
            className="cells shadow-lime mr-[14px] mt-12 border-l border-t border-[var(--line-card)] bg-[var(--paper)]"
          >
            {TOOLS.map((tool) => (
              <a
                key={tool.href}
                href={tool.href}
                className="group flex flex-[1_1_280px] flex-col border-b border-r border-[var(--line-card)] p-6 transition-colors hover:bg-[var(--lime)]"
              >
                <div className="flex items-center justify-between gap-3">
                  <h2 className="h-sub m-0">{tool.title}</h2>
                  {tool.tag ? (
                    <Chip>{tool.tag}</Chip>
                  ) : (
                    <span className="data text-[var(--faint)] transition-transform group-hover:translate-y-0.5" aria-hidden>
                      ↓
                    </span>
                  )}
                </div>
                <p className="mt-3 text-sm leading-relaxed text-[var(--dim)] group-hover:text-[var(--ink)]">{tool.body}</p>
                <div className="data mt-auto pt-4 text-[11.5px] tracking-[0.06em] text-[var(--olive)] group-hover:text-[var(--ink)]">
                  {tool.pkg}
                </div>
              </a>
            ))}
          </nav>
        </section>

        {/* ─── 01 Proof of human ─── */}
        <section id="human" className="shell section scroll-mt-24">
          <div className="eyebrow">01 / proof of human</div>
          <h2 className="h-page mt-[18px]">Know a person is behind the name.</h2>
          <p className="lede mt-5 max-w-[60ch]">
            A holder can prove that a real, unique person holds their hoodfi name — with a
            passport and a zero-knowledge proof, through{" "}
            <Ext href={SELF_URL}>Self</Ext>. Anyone can check it, live and on-chain, with no
            key and without learning who the person is.
          </p>

          <div className="mt-14">
            <div className="label">how a holder verifies</div>
            <Cells items={HOLDER_STEPS} />
            <P>
              Built on <Ext href={SELF_AGENT_ID_URL}>Self Agent ID</Ext>. The link is a standard
              ENSIP-25 text record, so any ENS tooling can read it. Holders reach the flow from{" "}
              <Link href="/manage/" className="link">
                the manage page
              </Link>
              , and partners can send buyers straight into it after a sale (
              <a href="#widget" className="link">
                <span className="data">data-verify</span>
              </a>
              ).
            </P>
          </div>

          <div className="mt-14">
            <div className="label">what counts as verified — all three, read live</div>
            <Cells items={CONDITIONS} />
            <P>
              Nothing here trusts an API answer, ours or Self&apos;s. Every check reads Robinhood
              Chain and Celo at the moment you ask, so a sold name, an unlinked agent or an
              expired proof stops counting immediately.
            </P>
          </div>

          {/* Use case A */}
          <div className="mt-16 border-t border-[var(--line)] pt-10">
            <Chip>use case a</Chip>
            <h3 className="h-sub mt-3 text-[clamp(22px,2.4vw,30px)]">
              Allowlists for people, not bots.
            </h3>
            <div className="duo mt-6 items-start">
              <div>
                <p className="m-0 max-w-[52ch] text-[15px] leading-relaxed text-[var(--dim)]">
                  NFT mints, token launches, airdrops, waitlists and votes all want one entry per
                  person. Collect wallets the way you already do, then turn the list into an
                  allowlist that gives each verified human exactly one spot.
                </p>
                <ul className="mt-5 flex max-w-[52ch] flex-col gap-3 text-sm leading-relaxed text-[var(--dim)]">
                  <li>
                    <span className="font-semibold text-[var(--fg)]">One spot per person.</span>{" "}
                    One passport can back up to ten Self agents, so wallets are deduped by the
                    proof&apos;s nullifier. The first wallet in your list keeps the spot; later
                    ones come back <span className="data">duplicate</span>. Keep your file in
                    sign-up order for first come, first served.
                  </li>
                  <li>
                    <span className="font-semibold text-[var(--fg)]">Ready for your contract.</span>{" "}
                    The export writes an{" "}
                    <Ext href="https://github.com/OpenZeppelin/merkle-tree">
                      OpenZeppelin standard
                    </Ext>{" "}
                    Merkle tree: the root, every wallet&apos;s proof, and the Solidity lines your
                    mint function needs.
                  </li>
                  <li>
                    <span className="font-semibold text-[var(--fg)]">Earn on the rest.</span>{" "}
                    Pass your partner address and every wallet that isn&apos;t verified gets your
                    mint link in the report. When they register through it, you keep your margin
                    over the $3 base price.
                  </li>
                  <li>
                    <span className="font-semibold text-[var(--fg)]">Reads any list.</span>{" "}CSV
                    (an <span className="data">address</span>{" "}or <span className="data">wallet</span>{" "}
                    column), one address per line, a JSON array, or stdin.
                  </li>
                </ul>
              </div>
              <div className="min-w-0">
                <div className="label">the whole job</div>
                <div className="mt-2.5">
                  <Code>{ALLOWLIST_SNIPPET}</Code>
                </div>
                <div className="label mt-10">in your mint contract</div>
                <div className="mt-2.5">
                  <Code>{SOLIDITY_SNIPPET}</Code>
                </div>
              </div>
            </div>
            <div className="mt-8 flex flex-wrap gap-2.5">
              <DocButton href={PKG("cli")} ink>
                @hoodfi/humans docs
              </DocButton>
              <DocButton href="https://www.npmjs.com/package/@hoodfi/humans">npm</DocButton>
            </div>
          </div>

          {/* Use case B */}
          <div className="mt-16 border-t border-[var(--line)] pt-10">
            <Chip>use case b</Chip>
            <h3 className="h-sub mt-3 text-[clamp(22px,2.4vw,30px)]">
              Agents backed by a verified human.
            </h3>
            <div className="duo mt-6 items-start">
              <div>
                <p className="m-0 max-w-[52ch] text-[15px] leading-relaxed text-[var(--dim)]">
                  Anyone can spin up a thousand agents. Before an agent trades with you, pays
                  you, posts to your feed or claims your free tier, you can ask a sharper
                  question than &ldquo;is this a bot?&rdquo; — <em>which accountable person stands
                  behind this one?</em>
                </p>
                <div className="label mt-7">the pattern</div>
                <ol className="mt-3 flex max-w-[52ch] flex-col gap-3 text-sm leading-relaxed text-[var(--dim)]">
                  <li>
                    <span className="data mr-2.5 inline-grid h-5 w-5 place-items-center border border-[var(--ink)] bg-[var(--lime)] text-[11px] text-[var(--ink)]">1</span>
                    A person verifies with their own wallet and keeps the agent&apos;s name there —{" "}
                    <span className="data">trader.hoodfi.eth</span>, say.
                  </li>
                  <li>
                    <span className="data mr-2.5 inline-grid h-5 w-5 place-items-center border border-[var(--ink)] bg-[var(--lime)] text-[11px] text-[var(--ink)]">2</span>
                    They point the name&apos;s address record at the wallet the agent operates. The
                    agent never holds the name, so a compromised agent can&apos;t sell it, unlink it,
                    or move the proof.
                  </li>
                  <li>
                    <span className="data mr-2.5 inline-grid h-5 w-5 place-items-center border border-[var(--ink)] bg-[var(--lime)] text-[11px] text-[var(--ink)]">3</span>
                    Counterparties resolve the name to find the agent&apos;s wallet, and call{" "}
                    <span className="data">checkHuman</span>{" "}to see that a verified person holds it.
                  </li>
                </ol>
              </div>
              <div className="min-w-0">
                <div className="label">checking an agent</div>
                <div className="mt-2.5">
                  <Code>{AGENT_SNIPPET}</Code>
                </div>
              </div>
            </div>

            <div className="label mt-14">where it fits</div>
            <Cells
              items={[
                {
                  title: "Rate limits per human",
                  body: "Key free tiers, quotas and faucets on proof.nullifier, not the wallet. Ten agents from one person share one allowance.",
                },
                {
                  title: "Agent marketplaces",
                  body: "Show a human-backed badge on listings, or admit only human-backed sellers, so a banned operator can't relist under a fresh key.",
                },
                {
                  title: "Paid APIs and x402",
                  body: "Extend credit or skip prepayment for agents a verified person answers for. Look the paying wallet up with lookupAddress, then check the name.",
                },
                {
                  title: "Social and governance",
                  body: "Let agents post or vote, but count one voice per person behind them, and pull the plug on a person, not one key at a time.",
                },
              ]}
            />
            <P>
              A person can back up to ten agents with one passport, each under its own name,
              and every one of them reports the same <span className="data">nullifier</span>. The
              proof says a unique human holds the name — it doesn&apos;t reveal who, and it
              doesn&apos;t vouch for what the agent does. Revoking is one transaction: the holder
              removes the link record, or moves the name.
            </P>
          </div>

          <div className="mt-16 border-t border-[var(--line)] pt-10">
            <div className="label">from code</div>
            <div className="duo mt-4 items-start">
              <div className="min-w-0">
                <Code>{SDK_HUMAN_SNIPPET}</Code>
                <p className="mt-9 max-w-[70ch] text-sm leading-relaxed text-[var(--dim)]">
                  Pass <span className="data">{"{ network: 'celo-sepolia' }"}</span>{" "}to test against
                  Self&apos;s testnet with mock passports.
                </p>
              </div>
              <div className="min-w-0">
                <div className="label">every reason checkHuman can return</div>
                <dl className="mt-3 border-t border-[var(--line)]">
                  {REASONS.map(([code, meaning]) => (
                    <div
                      key={code}
                      className="flex flex-wrap gap-x-4 gap-y-1 border-b border-[var(--line-soft)] py-2.5 text-sm"
                    >
                      <dt className="data w-[150px] flex-none text-[12.5px]">{code}</dt>
                      <dd className="m-0 min-w-[200px] flex-1 leading-relaxed text-[var(--dim)]">{meaning}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </div>
            <div className="mt-8 flex flex-wrap gap-2.5">
              <DocButton href={`${INTEGRATING_URL}#5-allowlist-verified-humans-hoodfihumans`} ink>
                Proof-of-human reference
              </DocButton>
              <DocButton href={PKG("sdk")}>@hoodfi/sdk</DocButton>
              <DocButton href={SELF_AGENT_ID_URL}>Self Agent ID</DocButton>
            </div>
          </div>
        </section>

        {/* ─── 02 Widget ─── */}
        <section id="widget" className="shell section scroll-mt-24">
          <div className="eyebrow">02 / sell names</div>
          <h2 className="h-page mt-[18px]">Sell names on your own site.</h2>
          <p className="lede mt-5 max-w-[56ch]">
            Set your own price, embed a script tag, keep the margin. No agreement to sign and
            no approval from us — the router is public and you onboard yourself.
          </p>

          <Cells items={WIDGET_STEPS} />

          <div className="duo mt-9 items-start">
            <div className="min-w-0">
              <div className="label">step 02, in full</div>
              <div className="mt-2.5">
                <Code>{EMBED_SNIPPET}</Code>
              </div>
            </div>
            <div>
              <P>
                <span className="data">data-partner</span>{" "}is the only required attribute.
                Theme, price display, the plain-button and iframe modes are optional and listed
                in the widget docs.
              </P>
              <P>
                <span className="data">data-verify=&quot;true&quot;</span>{" "}adds a second step:
                once the name is theirs, buyers are sent on to prove a human holds it — useful
                when the names you sell feed an allowlist (
                <a href="#human" className="link">
                  proof of human
                </a>
                ).
              </P>
              <P>
                Calling <span className="data">registerViaPartner</span>{" "}yourself? Approve the
                router for <em>exactly</em> the quoted price from{" "}
                <span className="data">quote(label, partner)</span>, never an unlimited amount —
                then a price change between quote and purchase fails the transaction instead of
                charging more.
              </P>
            </div>
          </div>

          <P>
            Four characters and up only. One to three character names are premium inventory
            sold directly on hoodfi.name, and the router refuses them (
            <Link href="/short-names/" className="link">
              short names
            </Link>
            ). Sales settle through{" "}
            <span className="font-bold text-[var(--fg)]">HoodfiPartnerRouter</span>{" "}on Robinhood
            Chain:{" "}
            <a
              href={`${ROBINHOOD_EXPLORER}/address/${PARTNER_ROUTER_ADDRESS}?tab=contract`}
              target="_blank"
              rel="noreferrer"
              className="link data break-all"
            >
              {PARTNER_ROUTER_ADDRESS}
            </a>
            , source verified on Blockscout and Sourcify, owned by the HoodFi Safe.
          </P>

          <div className="mt-8 flex flex-wrap gap-2.5">
            <DocButton href={WIDGET_DOCS_URL} ink>
              Widget docs
            </DocButton>
            <Link href="/partner/dashboard/" className="btn btn-ghost btn-sm">
              Partner dashboard
            </Link>
          </div>
        </section>

        {/* ─── 03 Address → name ─── */}
        <section id="names" className="shell section scroll-mt-24">
          <div className="eyebrow">03 / address → name</div>
          <h2 className="h-page mt-[18px]">Show the name they chose.</h2>
          <p className="lede mt-5 max-w-[56ch]">
            Wherever your product shows a wallet — a player, a trader, a sender — show its
            name instead. Many wallets hold several, so show the one the holder picked.
          </p>

          <div className="duo mt-9 items-start">
            <div className="min-w-0">
              <div className="label">one call, address to name</div>
              <div className="mt-2.5">
                <Code>{NAMES_SNIPPET}</Code>
              </div>
              <div className="label mt-10">the response</div>
              <div className="mt-2.5">
                <Code>{NAMES_RESPONSE}</Code>
              </div>
            </div>
            <div>
              <P>
                <span className="data">primary</span>{" "}is the holder&apos;s ENS primary when
                they set one (<span className="data">primarySource: &quot;ens&quot;</span>), and our
                best pick otherwise (<span className="data">&quot;inferred&quot;</span>). It is
                only ever a name that resolves back to the address, so no one can claim someone
                else&apos;s.
              </P>
              <P>
                Why not just <span className="data">getEnsName</span>? It only returns a hoodfi
                name for holders who set it as their primary on mainnet, and most never send a
                mainnet transaction. This endpoint covers both.
              </P>
              <P>
                Display order: your in-app choice → ENS primary →{" "}
                <span className="data">primary</span> → short address. Free, no key, CORS open,
                cached 60 seconds. A failed chain read is a{" "}
                <span className="font-semibold text-[var(--fg)]">502, never an empty list</span>:
                keep the address and retry.
              </P>
            </div>
          </div>

          <div className="mt-8 flex flex-wrap gap-2.5">
            <DocButton href={`${REPO_URL}#reverse-lookup--showing-a-name-instead-of-0x`} ink>
              Reverse lookup reference
            </DocButton>
          </div>
        </section>

        {/* ─── 04 Name → address ─── */}
        <section id="resolve" className="shell section scroll-mt-24">
          <div className="eyebrow">04 / name → address</div>
          <h2 className="h-page mt-[18px]">Send to a name, safely.</h2>
          <p className="lede mt-5 max-w-[56ch]">
            Hoodfi names are ENS subnames, minted on Robinhood Chain and resolved from Ethereum
            mainnet over CCIP-Read. viem, ethers and wagmi handle that on their own.
          </p>

          <div className="duo mt-9 items-start">
            <div className="min-w-0">
              <Code>{RESOLVE_SNIPPET}</Code>
            </div>
            <div>
              <div className="label">read the record for the chain you send on</div>
              <dl className="mt-3 border-t border-[var(--line)]">
                {RECORDS.map(([chain, read, note]) => (
                  <div key={chain} className="border-b border-[var(--line-soft)] py-3 text-sm">
                    <dt className="font-semibold">{chain}</dt>
                    <dd className="m-0 mt-1">
                      <span className="data text-[12.5px]">{read}</span>
                      {note && <span className="block leading-relaxed text-[var(--dim)]">{note}</span>}
                    </dd>
                  </div>
                ))}
              </dl>
              <P>
                The one rule integrators most often get wrong:{" "}
                <span className="font-semibold text-[var(--fg)]">
                  never fall back to another chain&apos;s record
                </span>
                . A contract wallet like a Safe exists only where it was deployed. Only Bitcoin
                and XRP addresses carry a checksum; a classic XRP address has no destination tag.
              </P>
            </div>
          </div>

          <div className="mt-8 flex flex-wrap gap-2.5">
            <DocButton href={`${INTEGRATING_URL}#1-name--address`} ink>
              Resolution reference
            </DocButton>
          </div>
        </section>

        {/* ─── 05 SDK ─── */}
        <section id="sdk" className="shell section scroll-mt-24">
          <div className="eyebrow">05 / the sdk</div>
          <h2 className="h-page mt-[18px]">All of it, typed.</h2>
          <p className="lede mt-5 max-w-[56ch]">
            <span className="data">@hoodfi/sdk</span>{" "}wraps every read on this page, plus
            checking and registering names. viem-based and keyless: write calls return
            unsigned transactions, and you sign.
          </p>
          {/* Full width, not a .duo column: the trailing comments are the documentation
              and a half-width block clips them behind a scrollbar. */}
          <div className="mt-9 max-w-[900px]">
            <Code>{SDK_SNIPPET}</Code>
          </div>
          <p className="mt-10 max-w-[70ch] text-sm leading-relaxed text-[var(--dim)]">
            Failures throw a <span className="data">HoodfiError</span>{" "}with a{" "}
            <span className="data">code</span>.{" "}
            <span className="data">UNREADABLE</span>{" "}means the RPC or API didn&apos;t answer —
            retry it, and never show it as &ldquo;not registered&rdquo;.
          </p>
          <div className="mt-8 flex flex-wrap gap-2.5">
            <DocButton href={PKG("sdk")} ink>
              SDK docs
            </DocButton>
            <DocButton href="https://www.npmjs.com/package/@hoodfi/sdk">npm</DocButton>
          </div>
        </section>

        {/* ─── 06 MCP ─── */}
        <section id="mcp" className="shell section scroll-mt-24">
          <div className="eyebrow">06 / agents over mcp</div>
          <h2 className="h-page mt-[18px]">Let an agent do it.</h2>
          <p className="lede mt-5 max-w-[60ch]">
            A remote MCP server at <span className="data">hoodfi-mcp.com/mcp</span>{" "}lets an
            agent check, price and register names, set records, subnames and the mainnet
            primary, resolve a name to send to it, and send or buy NFTs on Robinhood Chain.
            Write tools return unsigned transactions; the server holds no keys.
          </p>
          <div className="mt-8 flex flex-wrap gap-2.5">
            <Link href="/mcp/" className="btn btn-ink btn-sm">
              Tools and setup
            </Link>
            <DocButton href={PKG("mcp")}>Source</DocButton>
          </div>
        </section>

        {/* ─── Traps ─── */}
        <section id="traps" className="shell section scroll-mt-24">
          <div className="eyebrow">07 / before you ship</div>
          <h2 className="h-page mt-[18px]">Six things that bite.</h2>
          <Cells items={TRAPS} />
          <div className="mt-8 flex flex-wrap gap-2.5">
            <DocButton href={INTEGRATING_URL} ink>
              Full integration guide
            </DocButton>
            <DocButton href={`${REPO_URL}/blob/main/contracts/README.md`}>Contract addresses</DocButton>
          </div>
        </section>

        <section className="on-lime mt-28 border-y border-[var(--ink)]">
          <div className="shell py-[clamp(56px,7vw,88px)] text-center">
            <h2 className="h-cta m-0 mx-auto max-w-[22ch]">Building something bigger?</h2>
            <p className="lede mx-auto mt-5 max-w-[48ch]">
              Your own namespace, distribution, or something that isn&apos;t on this page — a
              person reads every message.
            </p>
            <div className="mt-10 flex flex-wrap justify-center gap-2.5">
              <Link href="/partner/#contact" className="btn btn-ink btn-lg">
                Talk to us
              </Link>
              <a href={REPO_URL} target="_blank" rel="noreferrer" className="btn btn-ghost btn-lg">
                Read the source <ArrowNE />
              </a>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
