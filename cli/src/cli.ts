#!/usr/bin/env node
/**
 * hoodfi-humans: allowlist only verified humans.
 *
 *   hoodfi-humans check wallets.csv
 *   hoodfi-humans export wallets.csv --out-dir allowlist
 *   hoodfi-humans name joe.hoodfi.eth
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { type Address } from 'viem'
import { type HoodfiClient, type SelfNetwork, createHoodfiClient } from '@hoodfi/sdk'

import { parseWallets } from './input.js'
import {
  SOLIDITY_SNIPPET,
  allowlist,
  checkWallets,
  getVerifiedLink,
  merkleExport,
  partnerPrice,
  requireAddress,
  summarize,
  toCsv,
  toJson,
} from './humans.js'

const VERSION = '0.1.0'

const HELP = `hoodfi-humans ${VERSION}: allowlist only verified humans

A wallet qualifies when it holds a hoodfi name that a real person has verified with
their passport (Self Agent ID). One spot per PERSON: one passport can back several
wallets, and only the first of them in your list keeps the spot.

USAGE
  hoodfi-humans check <wallets>          Check each wallet, print a summary, write a report
  hoodfi-humans export <wallets>         Check, then write the allowlist + Merkle root
  hoodfi-humans name <name.hoodfi.eth>   Check one name

<wallets> is a CSV, TXT (one address per line) or JSON file, or - for stdin. A CSV
header named address or wallet picks the column. ORDER MATTERS: the first wallet of a
person wins, so export in sign-up order for first come, first served.

OPTIONS
  --out <file>           check: write the report to a .csv or .json file
  --out-dir <dir>        export: where the files go (default ./hoodfi-allowlist)
  --partner <0x…>        Your HoodFi partner address: wallets without a verified name
                         get your mint link, and you earn on the names they register
  --testnet              Self's testnet (mock passports). Results are tests only.
  --concurrency <n>      Wallets checked at once (default 4)
  --retries <n>          Extra passes over failed reads (default 2)
  --allow-inconclusive   export even if some reads still failed (those wallets are left out)
  --with-nullifier       Include each person's Self nullifier in reports
  --rpc <url>            Your Robinhood Chain RPC (recommended for large lists)
  --celo-rpc <url>       Your Celo RPC
  --json                 Print the result as JSON instead of a summary
  -q, --quiet            No progress output
  -h, --help / -v, --version

EXIT CODES
  0 done · 1 error · 2 finished, but some wallets are still inconclusive

Docs: https://www.npmjs.com/package/@hoodfi/humans`

function fail(message: string): never {
  process.stderr.write(`hoodfi-humans: ${message}\n`)
  process.exit(1)
}

async function readInput(path: string): Promise<string> {
  if (path === '-') {
    const chunks: Buffer[] = []
    for await (const c of process.stdin) chunks.push(c as Buffer)
    return Buffer.concat(chunks).toString('utf8')
  }
  try {
    return await readFile(path, 'utf8')
  } catch (e) {
    fail(`can't read ${path}: ${(e as Error).message}`)
  }
}

function progress(quiet: boolean) {
  if (quiet || !process.stderr.isTTY) return undefined
  return (done: number, total: number, pass: number) => {
    const label = pass === 0 ? 'checking' : `retrying failed reads (pass ${pass})`
    process.stderr.write(`\r${label}: ${done}/${total}   `)
    if (done === total) process.stderr.write('\n')
  }
}

function printSummary(s: ReturnType<typeof summarize>, network: SelfNetwork) {
  const out = process.stdout
  if (network !== 'celo') out.write('TESTNET (mock passports): these results are tests only.\n')
  out.write(`wallets checked     ${s.total}\n`)
  out.write(`verified humans     ${s.verified}   ← one spot each\n`)
  out.write(`same person again   ${s.duplicate}\n`)
  out.write(`not verified        ${s.notVerified}\n`)
  if (s.inconclusive) out.write(`inconclusive        ${s.inconclusive}   ← reads failed; run again\n`)
  if (s.invalid) out.write(`invalid / repeated  ${s.invalid}\n`)
}

async function checkPartner(client: HoodfiClient, raw: string | undefined, quiet: boolean): Promise<Address | undefined> {
  if (!raw) return undefined
  let partner: Address
  try {
    partner = requireAddress(raw, '--partner')
  } catch (e) {
    fail((e as Error).message)
  }
  try {
    const price = await partnerPrice(client, partner)
    if (price === 0n)
      fail(
        `${partner} is not a registered HoodFi partner, so its mint link would not work. ` +
          'Register (free) at https://www.hoodfi.name/integrate/#widget first.'
      )
    if (!quiet) process.stderr.write(`partner ${partner}: names sell through your link at $${(Number(price) / 1e6).toFixed(2)}\n`)
  } catch (e) {
    fail(`couldn't read the partner router: ${(e as Error).message}`)
  }
  return partner
}

async function main() {
  let parsed
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        out: { type: 'string' },
        'out-dir': { type: 'string' },
        partner: { type: 'string' },
        testnet: { type: 'boolean' },
        concurrency: { type: 'string' },
        retries: { type: 'string' },
        'allow-inconclusive': { type: 'boolean' },
        'with-nullifier': { type: 'boolean' },
        rpc: { type: 'string' },
        'celo-rpc': { type: 'string' },
        json: { type: 'boolean' },
        quiet: { type: 'boolean', short: 'q' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    })
  } catch (e) {
    fail(`${(e as Error).message}\nRun hoodfi-humans --help.`)
  }
  const { values: o, positionals } = parsed
  if (o.version) return void process.stdout.write(`${VERSION}\n`)
  const [command, target] = positionals
  if (o.help || !command) return void process.stdout.write(`${HELP}\n`)

  const network: SelfNetwork = o.testnet ? 'celo-sepolia' : 'celo'
  const int = (v: string | undefined, name: string, def: number, min: number) => {
    if (v === undefined) return def
    const n = Number(v)
    if (!Number.isInteger(n) || n < min) fail(`--${name} must be a whole number ≥ ${min}`)
    return n
  }
  const concurrency = int(o.concurrency, 'concurrency', 4, 1)
  const retries = int(o.retries, 'retries', 2, 0)
  const quiet = Boolean(o.quiet || o.json)
  const client = createHoodfiClient({
    ...(o.rpc ? { rpcUrls: [o.rpc] } : {}),
    ...(o['celo-rpc'] ? { celoRpcUrls: { [network]: o['celo-rpc'] } } : {}),
  })

  if (command === 'name') {
    if (!target) fail('name needs a hoodfi name, e.g. hoodfi-humans name joe.hoodfi.eth')
    let proof
    try {
      proof = await client.checkHuman(target, { network })
    } catch (e) {
      fail((e as Error).message)
    }
    if (o.json) {
      process.stdout.write(
        JSON.stringify({ ...proof, proofExpiresAt: proof.proofExpiresAt?.toString() ?? null, ...(o['with-nullifier'] ? {} : { nullifier: undefined }) }, null, 2) + '\n'
      )
    } else {
      const expires = proof.proofExpiresAt ? new Date(Number(proof.proofExpiresAt) * 1000).toISOString().slice(0, 10) : null
      process.stdout.write(
        `${proof.name}: ${proof.verified === true ? 'VERIFIED HUMAN' : proof.verified === false ? 'not verified' : 'INCONCLUSIVE (a read failed; try again)'}` +
          ` (${proof.reason})${proof.agentId ? ` · Self agent #${proof.agentId}` : ''}${expires ? ` · until ${expires}` : ''}` +
          `${network !== 'celo' ? ' · TESTNET' : ''}\n`
      )
    }
    process.exit(proof.verified === 'inconclusive' ? 2 : 0)
  }

  if (command !== 'check' && command !== 'export') fail(`unknown command "${command}". Run hoodfi-humans --help.`)
  if (!target) fail(`${command} needs a wallet list: a file path, or - for stdin`)

  let rowsIn
  try {
    rowsIn = parseWallets(await readInput(target))
  } catch (e) {
    fail(`can't parse ${target}: ${(e as Error).message}`)
  }
  if (!rowsIn.length) fail(`${target} has no wallets in it`)

  const partner = await checkPartner(client, o.partner, quiet)
  const rows = await checkWallets(
    client,
    rowsIn.map((r) => r.value),
    { network, concurrency, retries, onProgress: progress(quiet) },
  )
  const summary = summarize(rows)
  const report = { withNullifier: Boolean(o['with-nullifier']) }

  if (command === 'check') {
    if (o.out) {
      const body = o.out.endsWith('.json')
        ? JSON.stringify(toJson(rows, report), null, 2) + '\n'
        : toCsv(rows, { ...report, ...(partner ? { partner } : {}) })
      await writeFile(o.out, body)
    }
    if (o.json) process.stdout.write(JSON.stringify({ network, summary, wallets: toJson(rows, report) }, null, 2) + '\n')
    else {
      printSummary(summary, network)
      if (o.out) process.stdout.write(`report              ${o.out}\n`)
      if (summary.notVerified && partner) process.stdout.write(`get-verified link   ${getVerifiedLink(partner)}\n`)
    }
    process.exit(summary.inconclusive ? 2 : 0)
  }

  // export
  if (summary.inconclusive && !o['allow-inconclusive'])
    fail(
      `${summary.inconclusive} wallet(s) are still inconclusive after ${retries} retries (reads failed, which says ` +
        'nothing about them). Run again later, pass --rpc with your own endpoint, or pass --allow-inconclusive ' +
        'to leave them out.'
    )
  const list = allowlist(rows)
  if (!list.length) fail('no wallet in the list holds a verified hoodfi name, so there is no allowlist to export')
  const merkle = merkleExport(list)
  const dir = o['out-dir'] ?? 'hoodfi-allowlist'
  await mkdir(dir, { recursive: true })
  const generatedAt = new Date().toISOString()
  await Promise.all([
    writeFile(join(dir, 'results.csv'), toCsv(rows, { ...report, ...(partner ? { partner } : {}) })),
    writeFile(join(dir, 'allowlist.txt'), list.join('\n') + '\n'),
    writeFile(
      join(dir, 'merkle.json'),
      JSON.stringify({ root: merkle.root, count: list.length, network, generatedAt, format: 'openzeppelin-standard-v1', tree: merkle.tree }, null, 2) + '\n'
    ),
    writeFile(join(dir, 'proofs.json'), JSON.stringify(merkle.proofs, null, 2) + '\n'),
    writeFile(join(dir, 'AllowlistMint.sol.txt'), SOLIDITY_SNIPPET),
  ])
  if (o.json) {
    process.stdout.write(JSON.stringify({ network, summary, root: merkle.root, count: list.length, dir }, null, 2) + '\n')
  } else {
    printSummary(summary, network)
    process.stdout.write(`\nMerkle root         ${merkle.root}\n`)
    process.stdout.write(`allowlisted         ${list.length} wallets, one per person\n`)
    process.stdout.write(`files               ${dir}/ (results.csv, allowlist.txt, merkle.json, proofs.json, AllowlistMint.sol.txt)\n`)
    if (summary.notVerified && partner) process.stdout.write(`get-verified link   ${getVerifiedLink(partner)}\n`)
    if (network !== 'celo') process.stdout.write('\nTESTNET root: never use it for a real mint.\n')
  }
  process.exit(summary.inconclusive ? 2 : 0)
}

main().catch((e) => fail((e as Error).stack ?? String(e)))
