/**
 * The stock tokens the homepage draws: the hero's flying coins and the resolution
 * marquee. Illustration only. Nothing here is sent, priced or traded; the MCP's
 * `hoodfi_prepare_send` carries the full 205-token list with contract addresses.
 *
 * ISINs come from Robinhood's own list (api.robinhood.com/rhj/assets). Logos come from
 * the Brandfetch Logo API keyed by ISIN, the same way x402fi.dev draws them:
 *  - Robinhood's own `logoUrl` is one feather placeholder for every token.
 *  - Brandfetch's ticker lookup returns a blank 200 for tickers it hasn't mapped, so
 *    `onError` never fires. The ISIN lookup knew every company we checked.
 *  - It serves real browsers only (curl gets `automated_traffic`), so it can't be
 *    proxied or cached. Hotlink it; never conclude "broken" from a script.
 * SPY and GLD are left out on purpose: both resolve to the State Street wordmark,
 * which reads as noise at coin size.
 */
export type StockToken = { s: string; name: string; isin: string; price: number };

const BRANDFETCH_CLIENT_ID = "1idCGSZnaFL2hkG7DtD";

export function stockLogo(t: StockToken, size = 128): string {
  return `https://cdn.brandfetch.io/isin/${t.isin}/w/${size}/h/${size}?c=${BRANDFETCH_CLIENT_ID}`;
}

/** Prices are round illustration figures for the hero's running total, not quotes. */
export const STOCKS: StockToken[] = [
  { s: "TSLA", name: "Tesla", isin: "US88160R1014", price: 340 },
  { s: "NVDA", name: "NVIDIA", isin: "US67066G1040", price: 180 },
  { s: "AAPL", name: "Apple", isin: "US0378331005", price: 230 },
  { s: "AMZN", name: "Amazon", isin: "US0231351067", price: 220 },
  { s: "META", name: "Meta", isin: "US30303M1027", price: 700 },
  { s: "GOOGL", name: "Alphabet", isin: "US02079K3059", price: 250 },
  { s: "MSFT", name: "Microsoft", isin: "US5949181045", price: 500 },
  { s: "PLTR", name: "Palantir", isin: "US69608A1088", price: 170 },
  { s: "NFLX", name: "Netflix", isin: "US64110L1061", price: 1100 },
  { s: "COIN", name: "Coinbase", isin: "US19260Q1076", price: 300 },
  { s: "AMD", name: "AMD", isin: "US0079031078", price: 160 },
  { s: "AVGO", name: "Broadcom", isin: "US11135F1012", price: 340 },
  { s: "JPM", name: "JPMorgan", isin: "US46625H1005", price: 300 },
  { s: "V", name: "Visa", isin: "US92826C8394", price: 340 },
  { s: "DIS", name: "Disney", isin: "US2546871060", price: 115 },
  { s: "UBER", name: "Uber", isin: "US90353T1007", price: 90 },
  { s: "SHOP", name: "Shopify", isin: "CA82509L1076", price: 150 },
  { s: "CRM", name: "Salesforce", isin: "US79466L3024", price: 250 },
  { s: "ORCL", name: "Oracle", isin: "US68389X1054", price: 220 },
  { s: "INTC", name: "Intel", isin: "US4581401001", price: 35 },
  { s: "MSTR", name: "Strategy", isin: "US5949724083", price: 300 },
  { s: "QQQ", name: "Invesco QQQ", isin: "US46090E1038", price: 600 },
  { s: "MCD", name: "McDonald's", isin: "US5801351017", price: 300 },
  { s: "COST", name: "Costco", isin: "US22160K1051", price: 900 },
];

/** The ten the hero flies in, beside ETH, BTC and SOL from /public/marks. */
export const HERO_STOCKS = STOCKS.slice(0, 10);
