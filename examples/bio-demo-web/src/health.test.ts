/**
 * `GET /api/health` 响应契约：既有字段不丢，新增缓存统计可被进程内直接验证。
 *
 * 不启动 HTTP 服务：响应构造在 `src/health.ts`，`server.ts` 只负责把实时取到的
 * 两份统计传进去。派生统计用**真实**的进程级缓存产生（不是手写常量）；
 * 校验统计由工作台自己的测试覆盖行为，这里只钉住传输形状与缺省处理。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ValidationCacheStats } from '@building-in-one/bio-plugin-struct-workbench'

import { createDerivationResultCache } from './derivation-cache.ts'
import { EMPTY_VALIDATION_CACHE_STATS, buildHealthResponse } from './health.ts'
import { buildWorkspace } from './model.ts'

/** 一份典型的校验统计（形状与 `StructWorkbench.validationCacheStats()` 相同）。 */
function validationStats(): ValidationCacheStats {
  const document = { hits: 2, misses: 1, validations: 1, entries: 1 }
  const analysis = { hits: 1, misses: 1, validations: 1, entries: 1 }
  return {
    hits: document.hits + analysis.hits,
    misses: document.misses + analysis.misses,
    validations: document.validations + analysis.validations,
    entries: document.entries + analysis.entries,
    document,
    analysis,
  }
}

test('health：既有字段保持原样，新增 caches 带派生 / 校验真实计数', () => {
  const fixture = buildWorkspace('portal-frame')
  const derivationCache = createDerivationResultCache(2)
  const key = { workspaceId: 'portal-frame', revision: 9001 }
  // 真实走一次缓存：未命中派生一次、第二次命中。
  derivationCache.getOrDerive(key, fixture.document, () => fixture.derived)
  derivationCache.getOrDerive(key, fixture.document, () => fixture.derived)

  const response = buildHealthResponse({
    version: '9.9.9-test',
    profile: 'struct',
    derivation: derivationCache.stats,
    validation: validationStats(),
  })

  // 字段只增不改：老消费者读的三个字段原样保留。
  assert.equal(response.ok, true)
  assert.equal(response.version, '9.9.9-test')
  assert.equal(response.profile, 'struct')

  // 派生统计来自真实缓存：一次派生 + 一次命中。
  assert.equal(response.caches.derivation.derivations, 1)
  assert.equal(response.caches.derivation.misses, 1)
  assert.equal(response.caches.derivation.hits, 1)
  assert.equal(response.caches.derivation.entries, 1)

  // 校验统计原样透出（工作台行为由 workbench.test.ts 覆盖）。
  assert.deepEqual(response.caches.validation, validationStats())
  assert.equal(response.caches.validation.validations, 2, '两级校验都计入合计')

  // 响应必须可 JSON 序列化（HTTP 只发 JSON）。
  const wire = JSON.parse(JSON.stringify(response)) as typeof response
  assert.deepEqual(wire.caches, response.caches)
})

test('health：未装配结构工作台时校验统计为零形状（不是 null / 缺字段）', () => {
  const response = buildHealthResponse({
    version: '1.2.3',
    profile: null,
    derivation: { hits: 4, misses: 2, derivations: 2, entries: 1 },
  })

  assert.equal(response.profile, null)
  assert.deepEqual(response.caches.derivation, {
    hits: 4,
    misses: 2,
    derivations: 2,
    entries: 1,
  })
  assert.deepEqual(response.caches.validation, EMPTY_VALIDATION_CACHE_STATS)
  assert.equal(response.caches.validation.document.validations, 0)
  assert.equal(response.caches.validation.analysis.validations, 0)
})
