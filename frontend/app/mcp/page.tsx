import type { Metadata } from "next";
import Link from "next/link";
import { ArrowNE } from "@/components/ArrowNE";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { PageView } from "@/components/PageView";
import { PayboxSection } from "@/components/PayboxSection";
import { ogMetadata } from "@/lib/metadata";
import { MCP_URL } from "@/lib/site";

export const metadata: Metadata = ogMetadata({
  title: "MCP server",
  description:
    "Let an AI agent register a *.hoodfi.eth name and set its records. A remote MCP server that checks availability, quotes a price and returns ready-to-sign transactions — it holds no keys and signs nothing.",
  path: "/mcp/",
  image: "/og/mcp.png",
});

/**
 * The agent-facing page.
 *
 * Written for someone wiring a tool into a client, so it leads with the endpoint and
 * the two constraints that surprise people, rather than with the pitch. The route also
 * has to exist for its own sake: `vercel.json` rewrites any bare `/[a-z0-9-]{1,32}` to
 * the gateway's name card, so without a page here `/mcp` would resolve to a lookup for
 * a name called "mcp". Filesystem routes are matched before rewrites, so this claims it.
 */

const TOOLS = [
  {
    name: "hoodfi_check_name",
    body: "Availability and price for a name, in ETH and USDG together. When a name can't be had it says why — taken or reserved.",
  },
  {
    name: "hoodfi_build_registration_tx",
    body: "The unsigned transaction that registers a name. One step paying in ETH, up to two paying in USDG, each with its own calldata and chain id.",
  },
  {
    name: "hoodfi_resolve_name",
    body: "Owner, address records, text records and website for a name that's already minted. The same data the profile card reads.",
  },
  {
    name: "hoodfi_build_set_contenthash_tx",
    body: "The unsigned transaction that points a name at an IPFS or IPNS site, so it answers at name.hoodfi.eth.link with no DNS and no host. Owner-only, and checked against the owner before any calldata comes back.",
  },
  {
    name: "hoodfi_build_set_address_tx",
    body: "The unsigned transaction that sets the name's Ethereum, Bitcoin, Solana and XRP Ledger addresses. Any combination in one call, batched so the owner signs once — and an address that isn't valid for its chain is refused rather than stored.",
  },  {
    name: "hoodfi_list_names",
    body: "Every *.hoodfi.eth name a wallet holds, subnames included, and which one it goes by.",
  },
  {
    name: "hoodfi_build_set_text_tx",
    body: "The transaction that sets a name's profile: avatar, bio, website link, X, GitHub, Discord, Telegram, email. Several at once, one signature, at any depth.",
  },
  {
    name: "hoodfi_build_create_subnames_tx",
    body: "Up to twenty names beneath one you own — kept, or handed to someone else already pointing at them. Free apart from gas, one signature.",
  },
  {
    name: "hoodfi_build_transfer_tx",
    body: "The transaction that moves a name to another wallet, with a warning that it can't be undone and that the name still resolves to the old wallet until its new owner updates it.",
  },
  {
    name: "hoodfi_build_set_primary_name_tx",
    body: "The Ethereum mainnet transaction that makes a hoodfi name your ENS primary name, so apps show it instead of 0x… — checked first that the name resolves back to you.",
  },
  {
    name: "hoodfi_prepare_send",
    body: "Send ETH, SOL, USDG or stock tokens like TSLA and NVDA to any hoodfi name, at the address it holds for that chain. A ticker only ever means the contract on Robinhood's own list. Your PayBox wallet makes the transfer; a name that changed hands or had its address changed in the last two days is flagged first.",
  },
  {
    name: "hoodfi_list_nfts",
    body: "A picker of the NFTs your wallet holds on Robinhood Chain. Select one, enter a 0x address or a hoodfi name, and press Send.",
  },
  {
    name: "hoodfi_build_nft_transfer_tx",
    body: "The transaction that sends that NFT, after checking on chain that you hold it and that the transfer would succeed.",
  },
  {
    name: "hoodfi_buy_nft",
    body: "Paste the OpenSea link of a Robinhood Chain NFT, check the NFT and its price, and press Buy.",
  },
  {
    name: "hoodfi_build_nft_purchase_tx",
    body: "The transaction that buys that listing in ETH, refused if the token or price no longer match what you confirmed. HoodFi adds no fee.",
  },
  {
    name: "hoodfi_send_transaction",
    body: "For wallets that sign without sending, like PayBox: broadcasts a transaction one of the tools above prepared, and only those.",
  },
];

const CLIENT_CONFIG = `{
  "mcpServers": {
    "hoodfi": {
      "type": "http",
      "url": "${MCP_URL}"
    }
  }
}`;

/** The heading counts the list, so adding a tool can't leave it saying "Five". */
function countWord(n: number): string {
  const words = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen"];
  return words[n] ?? String(n);
}

/** Ink-ground code block — the one place on the site type goes monospace at length. */
function Code({ children }: { children: string }) {
  return (
    <pre className="panel panel-ink on-ink data overflow-x-auto p-5 text-[12.5px] leading-[1.75] text-[var(--fg)]">
      <code>{children}</code>
    </pre>
  );
}

export default function McpPage() {
  return (
    <>
      <PageView />
      <Header />
      <main>
        <section className="shell pt-[clamp(40px,5vw,64px)]">
          <div className="duo items-end">
            <div>
              <div className="eyebrow">for agents / mcp</div>
              <h1 className="h-page mt-[18px]">
                Let an agent register its own name.
              </h1>
            </div>
            <p className="lede m-0 mb-2.5 max-w-[46ch]">
              An MCP server that answers what a name costs, hands back the transaction
              that mints it, then points it at a website and at addresses on Ethereum,
              Bitcoin, Solana and the XRP Ledger. It holds no keys and signs nothing — the agent
              signs, the agent owns.
            </p>
          </div>

          <div className="mt-11">
            <div className="label">endpoint</div>
            {/* Capped rather than full-bleed: one short line of mono in a 1300px black
                bar reads as a banner, not as something you copy. */}
            <div className="mt-3 max-w-[640px]">
              <Code>{MCP_URL}</Code>
            </div>
            <p className="data mt-4 max-w-[88ch] text-[11.5px] leading-[1.7] text-[var(--faint)]">
              Streamable HTTP, stateless. No session is issued and no key is held, so
              there is nothing to revoke and nothing to steal.
            </p>
          </div>
        </section>

        <section className="shell section">
          <div className="eyebrow">01 / tools</div>
          <h2 className="h-page mt-[18px]">{countWord(TOOLS.length)} of them.</h2>
          <div className="cells mt-11 border-t border-l border-[var(--line)]">
            {TOOLS.map((tool) => (
              <div
                key={tool.name}
                className="flex-[1_1_280px] border-b border-r border-[var(--line)] p-6"
              >
                <div className="data text-[12.5px] tracking-[0.02em] text-[var(--olive)]">
                  {tool.name}
                </div>
                <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
                  {tool.body}
                </p>
              </div>
            ))}
          </div>
        </section>

        <section className="shell section">
          <div className="eyebrow">02 / three rules</div>
          <h2 className="h-page mt-[18px]">Worth knowing before you wire it up.</h2>
          {/* `.shadow-lime` on each panel rather than `.shadow-card`: these three
              and the PayBox cards below are the agent-facing blocks, and the lime
              offset is what ties them together down the page. The `.duo` gap is
              what makes it safe — the offset needs clear space to land in, so it
              never goes on the shared-hairline grids above. */}
          <div className="duo mt-11">
            <div className="panel shadow-lime p-7">
              <h3 className="h-sub m-0">The signer owns the name.</h3>
              <p className="mt-3.5 text-sm leading-relaxed text-[var(--dim)]">
                The registrar mints to whoever sends the transaction. There is no
                recipient argument, so an agent cannot register a name on someone
                else&apos;s behalf — it registers for itself, with its own wallet, and
                that wallet needs funds on Robinhood Chain.
              </p>
            </div>
            <div className="panel shadow-lime p-7">
              <h3 className="h-sub m-0">Every length.</h3>
              <p className="mt-3.5 text-sm leading-relaxed text-[var(--dim)]">
                An agent can mint any available name. One, two and three character
                names are premium inventory at $15, $10 and $5, and the server quotes
                that price before it builds anything.{" "}
                <Link href="/short-names/" className="link">
                  About short names
                </Link>
                .
              </p>
            </div>
          </div>

          {/* Full width rather than a third cell in the .duo above: three items in
              that grid orphan the last one at medium widths, and this is a different
              kind of warning from the two mechanics ones — it is about funds.

              `mt-14`, not the `mt-3.5` this used to carry: the offset shadow is
              14px, so at the old spacing the lime landed flush on this panel's top
              border and read as a rule joining the two rows. 56px is the `.duo`
              gap, which is the grid the shadow now has to clear. */}
          <div className="panel shadow-lime mt-14 p-7">
            <h3 className="h-sub m-0">
              An address record is a payment instruction.
            </h3>
            <p className="mt-3.5 max-w-[76ch] text-sm leading-relaxed text-[var(--dim)]">
              A name can carry Ethereum, Bitcoin, Solana and XRP Ledger addresses, and the server
              refuses one that isn&apos;t valid for its chain. How much that proves is
              not the same everywhere: Bitcoin and XRP are checksummed, so a typo is caught;
              Ethereum is only verified when the address carries EIP-55 capitalisation;
              and a Solana address has no checksum at all, so a mistyped one is a
              different, equally valid-looking key that nothing can detect. The tool
              returns a{" "}
              <span className="data text-[12.5px] text-[var(--olive)]">verify</span>{" "}
              field saying which case applies — relay it rather than reporting the
              address as checked.
            </p>
          </div>
        </section>

        <section className="shell section">
          <div className="eyebrow">03 / connect</div>
          <h2 className="h-page mt-[18px]">Point a client at it.</h2>
          <div className="duo mt-11 items-start">
            <div>
              <div className="label">any mcp client</div>
              <div className="mt-3">
                <Code>{CLIENT_CONFIG}</Code>
              </div>
            </div>
            <div>
              <div className="label">claude code</div>
              <div className="mt-3">
                <Code>{`claude mcp add --transport http \\\n  hoodfi ${MCP_URL}`}</Code>
              </div>
              <p className="data mt-4 text-[11.5px] leading-[1.7] text-[var(--faint)]">
                No API key, no account, no allowlist. The server holds no key and
                signs nothing: it produces transactions you inspect before your own
                wallet signs them.
              </p>
            </div>
          </div>
        </section>

        <PayboxSection />

        <section className="on-lime mt-28 border-y border-[var(--ink)]">
          <div className="shell py-[clamp(56px,7vw,88px)] text-center">
            <h2 className="h-cta m-0 mx-auto max-w-[22ch]">
              Your agent&apos;s name is probably still free
            </h2>
            <div className="mt-10 flex flex-wrap justify-center gap-2.5">
              <Link href="/mint/" className="btn btn-ink btn-lg">
                Mint one yourself <ArrowNE />
              </Link>
              <a
                href="https://github.com/RWA-ID/hoodfi-eth/tree/main/mcp"
                target="_blank"
                rel="noreferrer"
                className="btn btn-ghost btn-lg"
              >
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
