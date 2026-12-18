import { Hono } from 'hono'
import { cors } from 'hono/cors'

import { type Env } from './env'
import { getCcipRead, getHealth } from './handlers/getCcipRead'
import { getDonations } from './handlers/getDonations'
import { getNameCard } from './handlers/getNameCard'
import { getOwnerNames } from './handlers/getOwnerNames'
import { getPartnerSales } from './handlers/getPartnerSales'
import { getSharePage } from './handlers/getSharePage'
import { getSiteCard } from './handlers/getSiteCard'
import { getTokenArt } from './handlers/getTokenArt'
import { getTokenMetadata } from './handlers/getTokenMetadata'
import { getVoucher } from './handlers/getVoucher'
import { postAvatar } from './handlers/postAvatar'
import { postEvent } from './handlers/postEvent'
import { postPartner } from './handlers/postPartner'
import { postRpc } from './handlers/postRpc'
import { postSite, postSiteConfirm, sweepUnpaidSites } from './handlers/postSite'
import { refreshLogIndexes } from './logSources'

const app = new Hono<{ Bindings: Env }>()

app.use('*', cors())
app.get('/', async (c) => c.json({ status: 'ok' }))
app.get('/health', async (c) => getHealth(c.env))

// Primary: EIP-3668 templated GET form — url/{sender}/{data}.json
app.get('/v1/:sender/:data', async (c) =>
  getCcipRead(c.req.param('sender'), c.req.param('data'), c.env)
)

// Fallback: EIP-3668 POST form (clients POST {sender,data} when the url template
// has no placeholders — ours does, but robust gateways serve both)
app.post('/v1', async (c) => {
  const body = await c.req.json<{ sender?: string; data?: string }>().catch(() => null)
  if (!body?.sender || !body?.data) {
    return c.json({ message: 'Expected JSON body with sender and data' }, 400)
  }
  return getCcipRead(body.sender, body.data, c.env)
})

// ERC-721 metadata — the registry's baseURI points here, so marketplaces fetch
// `/nft/{tokenId}`. Some indexers append `.json`; accept both spellings.
app.get('/nft/:tokenId', async (c) =>
  getTokenMetadata(c.req.param('tokenId').replace(/\.json$/, ''), c.req.url, c.env)
)

// The image that metadata points at, rendered per name — the name itself on lime.
app.get('/art/:label', async (c) => getTokenArt(c.req.param('label'), c.env))

// Short-name credit voucher. Attests mainnet donation credits so HoodfiRegistrar on
// Robinhood Chain can let a donor mint a 1-3 char name without a bridge.
app.get('/voucher/:address', async (c) => getVoucher(c.req.param('address'), c.env))

// Per-name share link. A static export serves identical HTML for every name, so this
// is the only place a crawler can be told what `gm.hoodfi.eth` actually is. Rewritten
// onto the site's own domain, so shared URLs never expose workers.dev.
app.get('/n/:label', async (c) => getSharePage(c.req.param('label'), c.req.raw, c.env))

// The 1200x630 image those tags point at, rendered per name.
app.get('/card/:label', async (c) => getNameCard(c.req.param('label'), c.env))
// A published Links page's own share card, drawn from the page the name points at.
app.get('/site-card/:path', async (c) => getSiteCard(c.req.param('path'), c.req.raw, c.env))

// Avatar image hosting. ENS records store a URL, so without somewhere to put a file
// only people who already host images can set one. Authorised by a signature from the
// name's owner, never by trusting the caller.
app.post('/avatar/:label', async (c) => postAvatar(c.req.param('label'), c.req.raw, c.env))

// Donation ledger. Proxied because a wide eth_getLogs needs an archive endpoint, and
// the browser can only be given one by publishing the key in the bundle.
app.get('/donations', async (c) => getDonations(c.env))

// A partner's own sales, for the dashboard. Proxied for the same archive reason, plus
// one specific to this chain: Robinhood Chain's public RPC answers POST with a
// duplicated CORS header that browsers reject, so the page cannot read these itself.
// GET rather than POST so the CDN can cache it — the rows are public either way.
app.get('/partner/:address/sales', async (c) =>
  getPartnerSales(c.req.param('address'), c.env)
)

// Reverse lookup: address -> the hoodfi names it holds. A holder can set an ENS primary
// name (mainnet ReverseRegistrar, from /manage), but few will, so ENS reverse resolution is
// null for most — apps that start from an address need this to find the name.
app.get('/owner/:address/names', async (c) =>
  getOwnerNames(c.req.param('address'), c.req.raw, c.env)
)

// Cookieless analytics sink. Always 204s — the site must never break on a bad beacon.
app.post('/e', async (c) => postEvent(c.req.raw, c.env))

// Partner enquiry intake. A static export has nowhere to post a form, so this is the
// only path from /partner/ to an inbox. Delivers to one fixed address, never a
// caller-supplied one — see the handler for why that constraint is the whole design.
app.post('/partner', async (c) => postPartner(c.req.raw, c.env))

// Robinhood Chain JSON-RPC, proxied. The chain's own RPC answers POST with a duplicated
// `access-control-allow-origin: *,*`, which every browser rejects, so nothing on the site
// could read or write L2 state directly. Server-to-server has no CORS; see postRpc.
app.post('/rpc', async (c) => postRpc(c.req.raw, c.env))

// Publishing, in two phases. The site is pinned first — a CID cannot be paid for
// before it exists — then confirmed against the chain once HoodfiSites says that exact
// CID was paid for on that name. See the handler for why the receipt is the CID.
//
// The parameter is the whole path below hoodfi.eth — `agent`, or `crypto.gm` for a
// subname — not a single label. Dots inside one path segment, which Hono passes through
// untouched.
app.post('/site/:path', async (c) => postSite(c.req.param('path'), c.req.raw, c.env))
app.post('/site/:path/confirm', async (c) =>
  postSiteConfirm(c.req.param('path'), c.req.raw, c.env)
)

/**
 * Hono's app is the fetch handler; the object below adds the scheduled one.
 *
 * `export default app` alone gives Workers no `scheduled` export, and a cron trigger
 * configured against a worker that has none fails silently — the schedule fires, finds
 * nothing to call, and unpaid pins accumulate forever with nothing to show it.
 */
/** Must match the 5-minute entry in wrangler.toml [triggers]. */
const LOG_INDEX_CRON = '*/5 * * * *'

export default {
  fetch: app.fetch,
  // Typed structurally rather than with ScheduledController/ExecutionContext, because
  // @cloudflare/workers-types is not a dependency here and adding one for three names
  // this file uses once would be the tail wagging the dog.
  async scheduled(event: { cron?: string }, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) {
    // Every 5 minutes: top up the log indexes, so requests read a few thousand new blocks
    // at most (see logIndex.ts). The daily trigger sweeps unpaid pins.
    if (event.cron === LOG_INDEX_CRON) {
      ctx.waitUntil(refreshLogIndexes(env).then((r) => console.log('log indexes:', JSON.stringify(r))))
      return
    }
    ctx.waitUntil(
      sweepUnpaidSites(env).then(({ checked, removed }) => {
        console.log(`sweep: checked ${checked} unpaid pins, removed ${removed}`)
      })
    )
  },
}
