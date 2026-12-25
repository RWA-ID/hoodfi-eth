import { describe, expect, test } from 'bun:test'

import { type KvLike, type LogSource, type StoredLog, readLogs } from './logIndex'

/** A chain with one log every 1,000 blocks from block 1,000. */
function chain(opts: { latest: bigint; fail?: 'tail' | 'bulk' }) {
  const calls = { tail: [] as [bigint, bigint][], bulk: [] as [bigint, bigint][] }
  const logsIn = (a: bigint, b: bigint): StoredLog[] => {
    const out: StoredLog[] = []
    for (let n = ((a + 999n) / 1000n) * 1000n; n <= b; n += 1000n) if (n > 0n) out.push({ b: String(n), i: 0, tx: `0x${n}`, a: { n: String(n) } })
    return out
  }
  const state = { latest: opts.latest }
  const source: LogSource = {
    key: 'k',
    fromBlock: 1n,
    confirmations: 100n,
    latest: async () => state.latest,
    tail: async (a, b) => {
      calls.tail.push([a, b])
      if (opts.fail === 'tail') throw new Error('429')
      return logsIn(a, b)
    },
    tailWindow: 10_000n,
    bulk: async (a, b) => {
      calls.bulk.push([a, b])
      if (opts.fail === 'bulk') throw new Error('429')
      return logsIn(a, b)
    },
    bulkWindow: 9_000_000n,
  }
  return { source, calls, state }
}

function memoryKv() {
  const data = new Map<string, string>()
  const kv: KvLike & { puts: number } = {
    puts: 0,
    async get(key) {
      const v = data.get(key)
      return v === undefined ? null : JSON.parse(v)
    },
    async put(key, value) {
      kv.puts++
      data.set(key, value)
    },
  }
  return { kv, data }
}

const blocks = (logs: StoredLog[]) => logs.map((l) => Number(l.b))

describe('readLogs', () => {
  test('a first read goes to bulk and is stored up to latest - confirmations', async () => {
    const { source, calls } = chain({ latest: 20_000_050n })
    const { kv, data } = memoryKv()
    const logs = await readLogs(source, kv)
    expect(logs.length).toBe(20_000)
    expect(calls.tail.length).toBe(0)
    expect(calls.bulk).toEqual([
      [1n, 9_000_000n],
      [9_000_001n, 18_000_000n],
      [18_000_001n, 20_000_050n],
    ])
    const stored = JSON.parse(data.get('k')!)
    expect(stored.to).toBe('19999950')
    expect(stored.logs.length).toBe(19_999) // block 20,000,000 is inside the confirmation margin
  })

  test('after that, only the blocks since go to the dedicated RPC, in windows of at most 10,000', async () => {
    const { source, calls, state } = chain({ latest: 20_000_050n })
    const { kv } = memoryKv()
    await readLogs(source, kv)
    calls.bulk.length = 0
    state.latest = 20_025_000n
    const logs = await readLogs(source, kv)
    expect(calls.bulk.length).toBe(0)
    expect(calls.tail).toEqual([
      [19_999_951n, 20_009_950n],
      [20_009_951n, 20_019_950n],
      [20_019_951n, 20_025_000n],
    ])
    for (const [a, b] of calls.tail) expect(b - a + 1n <= 10_000n).toBe(true)
    expect(blocks(logs).slice(-3)).toEqual([20_023_000, 20_024_000, 20_025_000])
    expect(new Set(blocks(logs)).size).toBe(logs.length)
  })

  test('a request does not write the index after a narrow read; the cron does', async () => {
    const { source, state } = chain({ latest: 20_000_050n })
    const { kv, data } = memoryKv()
    await readLogs(source, kv)
    const puts = kv.puts
    state.latest = 20_002_000n
    await readLogs(source, kv)
    expect(kv.puts).toBe(puts)
    await readLogs(source, kv, { persist: true })
    expect(kv.puts).toBe(puts + 1)
    expect(JSON.parse(data.get('k')!).to).toBe('20001900')
  })

  test('an index left far behind catches up on bulk and is written back', async () => {
    const { source, calls, state } = chain({ latest: 20_000_050n })
    const { kv, data } = memoryKv()
    await readLogs(source, kv)
    calls.bulk.length = 0
    state.latest = 21_000_000n
    await readLogs(source, kv)
    expect(calls.bulk).toEqual([[19_999_951n, 21_000_000n]])
    expect(JSON.parse(data.get('k')!).to).toBe('20999900')
  })

  test('an index a few hours behind recovers on the dedicated RPC while bulk is blocked', async () => {
    const { source, calls, state } = chain({ latest: 20_000_050n })
    const { kv, data } = memoryKv()
    await readLogs(source, kv)
    calls.bulk.length = 0
    source.bulk = async () => {
      throw new Error('403')
    }
    state.latest = 20_070_000n
    const logs = await readLogs(source, kv)
    expect(calls.tail.length).toBe(8)
    expect(new Set(blocks(logs)).size).toBe(20_070)
    expect(JSON.parse(data.get('k')!).to).toBe('20069900')
  })

  test('a failed window throws and leaves the stored index as it was', async () => {
    const { source, state } = chain({ latest: 20_000_050n })
    const { kv, data } = memoryKv()
    await readLogs(source, kv)
    const before = data.get('k')
    state.latest = 20_005_000n
    source.tail = async () => {
      throw new Error('429')
    }
    await expect(readLogs(source, kv, { persist: true })).rejects.toThrow('429')
    expect(data.get('k')).toBe(before)
  })

  test('without KV it reads the whole history every time, as before', async () => {
    const { source, calls } = chain({ latest: 50_000n })
    expect((await readLogs(source, undefined)).length).toBe(50)
    expect(calls.bulk).toEqual([[1n, 50_000n]])
  })

  test('a corrupt stored value is ignored, not trusted', async () => {
    const { source, calls } = chain({ latest: 50_000n })
    const { kv, data } = memoryKv()
    data.set('k', JSON.stringify({ v: 1, to: 'oops', logs: [] }))
    expect((await readLogs(source, kv)).length).toBe(50)
    expect(calls.bulk.length).toBe(1)
  })
})
