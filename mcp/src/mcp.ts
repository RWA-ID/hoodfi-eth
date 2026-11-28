import { CARD_CSP, CARD_HTML, CARD_MIME, CARD_URI, CARD_URI_OLD } from './card'
import type { Env } from './env'
import { BUY_CSP, BUY_HTML, BUY_URI } from './nft-buy-view'
import { PICKER_CSP, PICKER_HTML, PICKER_URI } from './nft-picker'
import { TOOLS, callTool } from './tools'

/**
 * A stateless MCP server over Streamable HTTP.
 *
 * Every tool here is a read plus some calldata encoding, so there is nothing to keep
 * between calls: each POST is answered on its own and no session is issued. That is
 * what lets this run on a plain Worker with no Durable Object behind it — the
 * stateful transport would need somewhere to park an SSE stream per client.
 *
 * The protocol is small enough at this size that speaking JSON-RPC directly is less
 * code than adapting a Node-shaped SDK transport onto Workers, and it removes a whole
 * class of runtime-compat surprises.
 */

export const SERVER_INFO = {
  name: 'hoodfi',
  title: 'HoodFi — ENS names on Robinhood Chain',
  version: '1.2.0',
  websiteUrl: 'https://www.hoodfi.name',
  // The connector's icon in Claude and ChatGPT. Absent, clients fall back to the
  // domain's favicon, and hoodfi-mcp.com had none.
  icons: [
    { src: 'https://www.hoodfi.name/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] },
    { src: 'https://www.hoodfi.name/icon-192.png', mimeType: 'image/png', sizes: ['192x192'] },
  ],
}

const CARD_RESOURCE_META = { ui: { csp: CARD_CSP, prefersBorder: false } }
const PICKER_RESOURCE_META = {
  ui: { csp: PICKER_CSP, prefersBorder: false },
  'openai/widgetCSP': {
    connect_domains: PICKER_CSP.connectDomains,
    resource_domains: PICKER_CSP.resourceDomains,
  },
}

const BUY_RESOURCE_META = {
  ui: { csp: BUY_CSP, prefersBorder: false },
  'openai/widgetCSP': { connect_domains: BUY_CSP.connectDomains, resource_domains: BUY_CSP.resourceDomains },
}

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']
const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0] as string

const INSTRUCTIONS = [
  'HoodFi issues ENS names under hoodfi.eth as lifetime ERC-721s on Robinhood Chain (chain id 4663).',
  '',
  'This server holds no private keys and signs nothing. Write tools return steps; each step carries a complete `transaction` (nonce, gas, fees, chainId) for the signing wallet.',
  '',
  'With PayBox, the user\'s agent wallet: pass each step\'s `transaction` unchanged to PayBox request_wallet_sign as {op: "transaction", transaction} — do not look anything up or change it — then pass the signed transaction to hoodfi_send_transaction, which broadcasts it, and wait for status "success" before the next step. Show the user each step before it is signed. If hoodfi_send_transaction reports a stale transaction, call the same build tool again. The address is the PayBox wallet (PayBox list_credentials); names owned elsewhere must be transferred to it first.',
  '',
  'Everything is on Robinhood Chain except the ENS primary name (hoodfi_build_set_primary_name_tx), which is an Ethereum mainnet transaction paid in mainnet ETH.',
  '',
  'To send crypto, USDG or a Robinhood stock token (TSLA, NVDA, SPY…) to a hoodfi name, call hoodfi_prepare_send (stock tokens and USDG: chain "robinhood" plus `token` as the ticker): it reads the address the name holds for that chain and returns the arguments for PayBox request_transfer, which builds and sends the transfer itself (hoodfi_send_transaction is not involved). Show the user the name, the full address and the amount, and send only after they confirm.',
  '',
  'To send an NFT on Robinhood Chain, call hoodfi_list_nfts with the PayBox wallet: it shows a picker, and pressing Send there posts a message into the chat. Then call hoodfi_build_nft_transfer_tx as that message says, tell the user the resolved recipient address, sign with PayBox request_wallet_sign and broadcast with hoodfi_send_transaction. To buy one, call hoodfi_buy_nft: the user pastes its OpenSea link into the panel, checks the NFT and price, and presses Buy; then follow the message it posts in the same way. Robinhood Chain only, and never build a purchase the user has not confirmed in the panel.',
  '',
  'Three rules to hold on to:',
  '- The registrar mints to the transaction sender. Whichever wallet signs owns the name. There is no recipient argument, so a name cannot be registered on behalf of another address.',
  '- Names of every length from 1 character can be registered while available. Names of 1-3 characters are premium inventory at higher prices ($15 for 1 character, $10 for 2, $5 for 3, versus $3 for 4 or more), so always show the user the quoted price before building the registration. A few infrastructure labels are blocked and can never be registered.',
  '- A name can carry Ethereum, Bitcoin, Solana and XRP Ledger addresses. These are payment records: before relaying one as somewhere to send funds, note that only Bitcoin and XRP are checksummed. A classic XRP address (r…) carries no destination tag, which an exchange deposit needs. A Solana address has no checksum at all, so a mistyped one is indistinguishable from a correct one, and an Ethereum address is only verified when it carries EIP-55 capitalisation. hoodfi_build_set_address_tx returns a "verify" field whenever that applies; pass it on rather than reporting the address as validated.',
].join('\n')

type JsonRpcId = string | number | null

interface JsonRpcRequest {
  jsonrpc: '2.0'
  id?: JsonRpcId
  method: string
  params?: Record<string, unknown>
}

const PARSE_ERROR = -32700
const INVALID_REQUEST = -32600
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602

function result(id: JsonRpcId, value: unknown) {
  return { jsonrpc: '2.0' as const, id, result: value }
}

function failure(id: JsonRpcId, code: number, message: string) {
  return { jsonrpc: '2.0' as const, id, error: { code, message } }
}

async function handleOne(
  request: JsonRpcRequest,
  env: Env
): Promise<object | undefined> {
  const { method, params } = request
  // A JSON-RPC notification carries no id and must not be answered.
  const isNotification = request.id === undefined
  const id = request.id ?? null

  if (isNotification) {
    // `notifications/initialized` and friends need no reply; anything else unknown
    // is still a notification, so it is still silently accepted.
    return undefined
  }

  switch (method) {
    case 'initialize': {
      const requested = params?.protocolVersion
      const protocolVersion =
        typeof requested === 'string' &&
        SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : LATEST_PROTOCOL_VERSION

      return result(id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false },
        },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      })
    }

    case 'ping':
      return result(id, {})

    case 'tools/list':
      return result(id, { tools: TOOLS })

    // The in-chat card (MCP Apps). One resource, the same for every write tool.
    case 'resources/list':
      return result(id, {
        resources: [
          {
            uri: CARD_URI,
            name: 'action-card',
            title: 'HoodFi action card',
            mimeType: CARD_MIME,
            _meta: CARD_RESOURCE_META,
          },
          {
            uri: PICKER_URI,
            name: 'nft-picker',
            title: 'HoodFi NFT picker',
            mimeType: CARD_MIME,
            _meta: PICKER_RESOURCE_META,
          },
          {
            uri: BUY_URI,
            name: 'nft-buy',
            title: 'HoodFi NFT buy panel',
            mimeType: CARD_MIME,
            _meta: BUY_RESOURCE_META,
          },
        ],
      })

    case 'resources/templates/list':
      return result(id, { resourceTemplates: [] })

    case 'resources/read': {
      if (params?.uri === BUY_URI)
        return result(id, {
          contents: [{ uri: BUY_URI, mimeType: CARD_MIME, text: BUY_HTML, _meta: BUY_RESOURCE_META }],
        })
      if (params?.uri === PICKER_URI)
        return result(id, {
          contents: [
            { uri: PICKER_URI, mimeType: CARD_MIME, text: PICKER_HTML, _meta: PICKER_RESOURCE_META },
          ],
        })
      if (params?.uri !== CARD_URI && params?.uri !== CARD_URI_OLD)
        return failure(id, INVALID_PARAMS, `Unknown resource: ${String(params?.uri)}`)
      return result(id, {
        contents: [
          { uri: params.uri as string, mimeType: CARD_MIME, text: CARD_HTML, _meta: CARD_RESOURCE_META },
        ],
      })
    }

    case 'tools/call': {
      const name = params?.name
      if (typeof name !== 'string')
        return failure(id, INVALID_PARAMS, '`name` is required')

      const rawArgs = params?.arguments
      const args =
        rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
          ? (rawArgs as Record<string, unknown>)
          : {}

      const { text, isError, structured } = await callTool(name, args, env)
      return result(id, {
        content: [{ type: 'text', text }],
        ...(structured ? { structuredContent: structured } : {}),
        isError,
      })
    }

    default:
      return failure(id, METHOD_NOT_FOUND, `Unknown method: ${method}`)
  }
}

function isValidRequest(value: unknown): value is JsonRpcRequest {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return candidate.jsonrpc === '2.0' && typeof candidate.method === 'string'
}

export async function handleMcpPost(
  body: unknown,
  env: Env
): Promise<Response> {
  // Batches were dropped in protocol 2025-06-18 but older clients still send them,
  // and answering one is no harder than answering a single call.
  if (Array.isArray(body)) {
    if (body.length === 0)
      return json(failure(null, INVALID_REQUEST, 'Empty batch'), 400)

    const responses: object[] = []
    for (const entry of body) {
      if (!isValidRequest(entry)) {
        responses.push(
          failure(null, INVALID_REQUEST, 'Not a JSON-RPC 2.0 request')
        )
        continue
      }
      const response = await handleOne(entry, env)
      if (response) responses.push(response)
    }
    // An all-notification batch gets the same empty acknowledgement a single one does.
    if (responses.length === 0) return new Response(null, { status: 202 })
    return json(responses, 200)
  }

  if (!isValidRequest(body))
    return json(
      failure(null, INVALID_REQUEST, 'Not a JSON-RPC 2.0 request'),
      400
    )

  const response = await handleOne(body, env)
  if (!response) return new Response(null, { status: 202 })
  return json(response, 200)
}

export function parseError(): Response {
  return json(failure(null, PARSE_ERROR, 'Invalid JSON'), 400)
}

function json(value: unknown, status: number): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}
