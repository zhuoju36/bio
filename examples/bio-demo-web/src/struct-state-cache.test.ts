import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  collectStructStateCacheKey,
  createStructStateResponseCache,
  isStructStateCacheable,
  sameStructStateCacheKey,
} from './struct-state-cache.ts'
import type {
  StructStateCacheSession,
  StructStateCacheSource,
} from './struct-state-cache.ts'

const RESULT = { inputHash: 'run-1' }
const OTHER_RESULT = { inputHash: 'run-2' }
const STAGED = { inputHash: 'staged-1' }
const CHECKS = {
  checkSpecs: [{ id: 'check-1', label: '验算一', requiresMetrics: [] }],
  checks: [{ checkId: 'check-1', verdict: 'pass', inputs: {} }],
  checksError: null,
} as const
const OTHER_CHECKS = {
  ...CHECKS,
  checks: [{ checkId: 'check-1', verdict: 'fail', inputs: {} }],
} as const

function service(overrides: Partial<StructStateCacheSource> = {}): StructStateCacheSource {
  return {
    revision: () => 7,
    analysisBlocked: () => false,
    result: () => RESULT,
    stagedResult: () => undefined,
    ...overrides,
  }
}

function session(overrides: Partial<StructStateCacheSession> = {}): StructStateCacheSession {
  return {
    active: { workspaceId: 'ws-1' },
    historyState: () => ({ canUndo: false }),
    locked: false,
    documentIdentity: () => ({ kind: 'workspace', workspaceId: 'ws-1' }),
    ...overrides,
  }
}

test('collect：收集所有会影响响应的便宜状态，验算输入也进键后才能缓存', () => {
  const source = service()
  const scope = session()
  const key = collectStructStateCacheKey(source, scope, CHECKS)

  assert.equal(key.workspaceId, 'ws-1')
  assert.equal(key.revision, 7)
  assert.equal(key.analysisBlocked, false)
  assert.equal(key.result, RESULT)
  assert.equal(key.stagedResult, undefined)
  assert.equal(key.history, JSON.stringify({ canUndo: false }))
  assert.equal(key.locked, false)
  assert.equal(key.documentIdentity, JSON.stringify({ kind: 'workspace', workspaceId: 'ws-1' }))
  assert.equal(typeof key.checkSpecsToken, 'string')
  assert.equal(typeof key.checksToken, 'string')
  assert.equal(isStructStateCacheable(key), true)
  assert.equal(isStructStateCacheable({ ...key, revision: undefined }), false)
  assert.equal(
    isStructStateCacheable(
      collectStructStateCacheKey(source, scope, { ...CHECKS, checkSpecs: undefined }),
    ),
    true,
    '规格表读不到本身是已观察到的状态；键会随它恢复为数组而变化',
  )
})

test('collect：没有现读验算输入时按"不可缓存"处理', () => {
  const key = collectStructStateCacheKey(service(), session())
  assert.equal(key.checkSpecsToken, undefined)
  assert.equal(key.checksToken, undefined)
  assert.equal(isStructStateCacheable(key), false)
})

test('collect：验算规格或判据变化都会改变键', () => {
  const base = collectStructStateCacheKey(service(), session(), CHECKS)
  const changedChecks = collectStructStateCacheKey(service(), session(), OTHER_CHECKS)
  const changedSpecs = collectStructStateCacheKey(service(), session(), {
    ...CHECKS,
    checkSpecs: [{ id: 'check-2', label: '验算二', requiresMetrics: [] }],
  })
  assert.notEqual(base.checksToken, changedChecks.checksToken)
  assert.notEqual(base.checkSpecsToken, changedSpecs.checkSpecsToken)
  assert.equal(sameStructStateCacheKey(base, changedChecks), false)
  assert.equal(sameStructStateCacheKey(base, changedSpecs), false)
})

test('响应缓存：同一状态复用同一响应对象', () => {
  const cache = createStructStateResponseCache<object>()
  const source = service()
  const key = collectStructStateCacheKey(source, session(), CHECKS)
  const payload = { ok: true }
  assert.equal(cache.get(key), undefined, '首次未命中')
  cache.set(key, payload)
  assert.equal(cache.get(collectStructStateCacheKey(source, session(), CHECKS)), payload)
})

test('响应缓存：任一状态变化都不命中，并清掉旧条目', () => {
  const cache = createStructStateResponseCache<object>()
  const baseKey = collectStructStateCacheKey(service(), session(), CHECKS)
  const payload = { ok: true }
  const cases: readonly { readonly name: string; readonly key: typeof baseKey }[] = [
    { name: 'revision 变化', key: { ...baseKey, revision: 8 } },
    { name: 'analysisBlocked 变化', key: { ...baseKey, analysisBlocked: true } },
    { name: '一次性结果对象更换', key: { ...baseKey, result: OTHER_RESULT } },
    { name: '阶段结果对象更换', key: { ...baseKey, stagedResult: STAGED } },
    { name: '历史状态变化', key: { ...baseKey, history: '{"canUndo":true}' } },
    { name: '锁状态变化', key: { ...baseKey, locked: true } },
    {
      name: '文档身份变化',
      key: { ...baseKey, documentIdentity: '{"kind":"file","path":"/tmp/project.json"}' },
    },
    { name: '当前工作区变化', key: { ...baseKey, workspaceId: 'ws-2' } },
    { name: '验算规格变化', key: { ...baseKey, checkSpecsToken: '["changed-specs"]' } },
    { name: '验算判据变化', key: { ...baseKey, checksToken: '["changed-checks"]' } },
  ]

  for (const item of cases) {
    cache.set(baseKey, payload)
    assert.equal(cache.get(item.key), undefined, item.name)
    assert.equal(cache.get(baseKey), undefined, `${item.name} 后旧条目不残留`)
  }
})

test('响应缓存：不可缓存的状态不能存入，且会清掉旧条目', () => {
  const cache = createStructStateResponseCache<object>()
  const cacheable = collectStructStateCacheKey(service(), session(), CHECKS)
  const uncacheable = collectStructStateCacheKey(
    service({ revision: () => undefined }),
    session(),
    CHECKS,
  )
  const payload = { ok: true }

  cache.set(cacheable, payload)
  assert.equal(cache.get(uncacheable), undefined)
  assert.equal(cache.get(cacheable), undefined)

  cache.set(uncacheable, payload)
  assert.equal(cache.get(cacheable), undefined)
})

test('sameStructStateCacheKey：逐字段比较，结果/阶段结果按对象身份', () => {
  const source = service()
  const left = collectStructStateCacheKey(source, session(), CHECKS)
  const right = collectStructStateCacheKey(source, session(), CHECKS)
  assert.equal(sameStructStateCacheKey(left, right), true, '值相同的不同对象键相等')
  assert.equal(
    sameStructStateCacheKey(left, { ...left, result: { inputHash: 'run-1' } }),
    false,
    '结果按对象身份比较，不用内容比较',
  )
  // Cordis 的 service 访问每次可能得到新的代理对象；键不把代理身份算作状态。
  assert.equal(
    sameStructStateCacheKey(
      collectStructStateCacheKey(service(), session(), CHECKS),
      collectStructStateCacheKey(service(), session(), CHECKS),
    ),
    true,
    '服务代理对象变化不等于响应状态变化（revision / 结果身份未变）',
  )
})

test('matchesBaseKey：冷缓存或便宜状态键变化时返回 false，避免冷未命中前多跑一次 runChecks', () => {
  const cache = createStructStateResponseCache<object>()
  const baseOnly = collectStructStateCacheKey(service(), session())
  const full = collectStructStateCacheKey(service(), session(), CHECKS)
  assert.equal(cache.matchesBaseKey(baseOnly), false, '空缓存返回 false')

  cache.set(full, { ok: true })
  assert.equal(cache.matchesBaseKey(baseOnly), true, '便宜键匹配时返回 true')
  assert.equal(
    cache.matchesBaseKey(collectStructStateCacheKey(service({ revision: () => 2 }), session())),
    false,
    'revision 变化时返回 false',
  )
  assert.equal(
    cache.matchesBaseKey(collectStructStateCacheKey(service({ stale: true }), session())),
    false,
    'stale 变化时返回 false',
  )
})
