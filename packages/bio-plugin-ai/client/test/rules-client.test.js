/**
 * 规则包浏览器缓存客户端（P291）：按 profile 缓存、刷新失败保留旧快照、
 * 热更新后 `get()` 立即返回新包。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  RULES_STORAGE_KEY,
  createRulesClient,
  normalizeRulePack,
  rulesStorageKey,
  snapshotOf,
} from '../rules-client.js'

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    values,
    getItem(key) {
      return values.has(key) ? values.get(key) : null
    },
    setItem(key, value) {
      values.set(key, String(value))
    },
    removeItem(key) {
      values.delete(key)
    },
  }
}

/** 服务端响应里的一条规则包。 */
function serverPack(overrides = {}) {
  const id = overrides.id ?? 'common'
  return {
    id,
    profiles: overrides.profiles ?? ['*'],
    priority: overrides.priority ?? 10,
    version: overrides.version ?? '1',
    updated: '2026-11-30',
    body: overrides.body ?? `${id} 正文`,
    chars: 6,
    sha256: overrides.sha256 ?? `sha-${id}-${overrides.version ?? '1'}`,
    source: `${id}.md`,
    mtimeMs: 1,
  }
}

function responseOf(payload) {
  return { ok: true, status: 200, json: async () => payload }
}

test('存储键按 profile 隔离（非法/空 profile 退到 default）', () => {
  assert.equal(rulesStorageKey('struct'), 'bio.ai.rules.struct')
  assert.equal(rulesStorageKey('arch-scheme'), 'bio.ai.rules.arch-scheme')
  assert.equal(rulesStorageKey(''), RULES_STORAGE_KEY)
  assert.equal(rulesStorageKey('bad profile'), RULES_STORAGE_KEY)
  assert.equal(rulesStorageKey(null), RULES_STORAGE_KEY)
})

test('normalizeRulePack / snapshotOf：坏条目跳过，缺 rules 数组判坏', () => {
  assert.equal(normalizeRulePack({ id: 'a' }), null, '缺 body 的包不可用')
  assert.equal(normalizeRulePack({ body: 'x' }), null, '缺 id 的包不可用')
  assert.equal(snapshotOf({ profile: 'struct' }), null)
  const snapshot = snapshotOf({
    profile: 'struct',
    sha: 'abc',
    rules: [serverPack(), { id: 'broken' }, null],
    errors: [{ file: 'bad.md', message: '坏了' }, 'junk'],
  })
  assert.equal(snapshot.packs.length, 1)
  assert.equal(snapshot.sha, 'abc')
  assert.deepEqual(snapshot.errors, [{ file: 'bad.md', message: '坏了' }])
})

test('启动先读缓存：第一次刷新失败（离线）也保留上次规则', async () => {
  const cached = {
    profile: 'struct',
    sha: 'cached-sha',
    fetchedAt: '2026-11-30T00:00:00.000Z',
    packs: [serverPack({ body: '缓存里的 common' })],
    errors: [],
  }
  const storage = memoryStorage({
    [rulesStorageKey('struct')]: JSON.stringify(cached),
  })
  const client = createRulesClient({
    profileId: 'struct',
    storage,
    fetch: async () => {
      throw new Error('离线')
    },
    onError: () => {},
  })
  assert.equal(client.get().packs[0].body, '缓存里的 common')
  const refreshed = await client.refresh()
  assert.equal(refreshed, null)
  assert.equal(client.get().packs[0].body, '缓存里的 common', '刷新失败不回退成空规则')
})

test('刷新成功：写缓存；相同 sha 不重复重建快照', async () => {
  const storage = memoryStorage()
  let calls = 0
  const client = createRulesClient({
    profileId: 'struct',
    storage,
    fetch: async () => {
      calls += 1
      return responseOf({
        profile: 'struct',
        sha: 'same-sha',
        rules: [serverPack({ version: '1', body: '规则 V1' })],
        errors: [],
      })
    },
    now: () => 1_000,
  })
  const first = await client.refresh()
  assert.equal(first.packs[0].body, '规则 V1')
  const saved = JSON.parse(storage.getItem(rulesStorageKey('struct')))
  assert.equal(saved.packs[0].body, '规则 V1')
  const fetchedAt = saved.fetchedAt
  const second = await client.refresh()
  assert.equal(calls, 2)
  assert.equal(second.packs[0].body, '规则 V1')
  // 相同 sha：只更新 fetchedAt，不重写 packs（这里时钟固定，值保持可读）。
  assert.equal(client.get().fetchedAt, fetchedAt)
})

test('热更新：sha 变化后 get() 立即换成新包（下一 turn 生效）', async () => {
  let version = '1'
  const storage = memoryStorage()
  const client = createRulesClient({
    profileId: 'arch-scheme',
    storage,
    fetch: async () =>
      responseOf({
        profile: 'arch-scheme',
        sha: `sha-${version}`,
        rules: [
          serverPack({
            id: version === '1' ? 'arch' : 'arch',
            profiles: ['arch-scheme'],
            version,
            body: `建筑规则 V${version}`,
            sha256: `file-${version}`,
          }),
        ],
        errors: [],
      }),
  })
  await client.refresh()
  assert.equal(client.get().packs[0].body, '建筑规则 V1')
  version = '2'
  await client.refresh()
  assert.equal(client.get().packs[0].body, '建筑规则 V2')
  assert.equal(JSON.parse(storage.getItem(rulesStorageKey('arch-scheme'))).packs[0].version, '2')
})

test('坏响应不覆盖旧快照，并回调 onError', async () => {
  const errors = []
  let payload = { profile: 'modeling', sha: 'ok', rules: [serverPack()], errors: [] }
  const client = createRulesClient({
    profileId: 'modeling',
    storage: memoryStorage(),
    fetch: async () => responseOf(payload),
    onError: (message) => errors.push(message),
  })
  await client.refresh()
  const good = client.get().packs.length
  payload = { profile: 'modeling', sha: 'broken' } // 没有 rules 数组
  const result = await client.refresh()
  assert.equal(result, null)
  assert.equal(client.get().packs.length, good)
  assert.ok(errors.some((message) => /格式不合法/.test(message)))
})

test('没有 fetch 时 refresh 返回 null（旧宿主不抛异常）', async () => {
  const client = createRulesClient({ profileId: 'cad-only', fetch: null })
  assert.equal(await client.refresh(), null)
  assert.equal(client.get(), null)
})
