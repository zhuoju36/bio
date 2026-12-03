/**
 * 进程级派生缓存的契约：`(工作区, revision) → { derived, document, builtAt }`。
 *
 * 要钉住的决策点：
 *  - 同一 revision 只派生一次（命中直接返回，不重算）；
 *  - revision 变了必须重新派生（编辑 / 撤销 / 重做 / 换文档都换号）；
 *  - 命中的**文档与 IR 是同一对**（不能把 A 文档的 IR 配 B 文档）；
 *  - 失败不入缓存（坏文档修好后必须能重新派生）；
 *  - LRU 有上限，旧工作区不会无限占内存。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StructModelStore } from '@building-in-one/bio-struct-model'

import {
  DEFAULT_DERIVATION_CACHE_ENTRIES,
  DERIVATION_CACHE_ENTRIES_ENV,
  createDerivationResultCache,
  resolveDerivationCacheEntries,
} from './derivation-cache.ts'
import type { DerivationCacheKey } from './derivation-cache.ts'
import { buildWorkspace } from './model.ts'

/** 门式刚架夹具文档（能真实派生，不用手搓 IR）。 */
function documentA() {
  return buildWorkspace('portal-frame').document
}

/** 另一个工作区的文档（几何不同，用来验证"文档—IR 同源"）。 */
function documentB() {
  return buildWorkspace('cantilever').document
}

/** 计数 + 真派生：断言"缓存命中时没有调用派生函数"。 */
function countingDerive(document: ReturnType<typeof documentA>): {
  readonly derive: () => ReturnType<typeof StructModelStore.prototype.derive>
  readonly calls: () => number
} {
  let calls = 0
  return {
    derive: () => {
      calls += 1
      return StructModelStore.from(document).derive()
    },
    calls: () => calls,
  }
}

function keyOf(workspaceId: string, revision: number): DerivationCacheKey {
  return { workspaceId, revision }
}

test('缓存：同一 revision 只派生一次，命中返回同一条目', () => {
  const cache = createDerivationResultCache(3)
  const document = documentA()
  const source = countingDerive(document)
  const key = keyOf('portal-frame', 101)

  const first = cache.getOrDerive(key, document, source.derive)
  const second = cache.getOrDerive(key, document, source.derive)

  assert.equal(source.calls(), 1, '第二次命中缓存，不得重新派生')
  assert.equal(second, first, '命中返回同一个条目对象')
  assert.equal(second.derived, first.derived, 'IR 是同一份（不是每次新算的副本）')
  assert.deepEqual(cache.stats, { hits: 1, misses: 1, derivations: 1, entries: 1 })
})

test('缓存：revision 变化必须重新派生（编辑 / 撤销 / 换文档）', () => {
  const cache = createDerivationResultCache(3)
  const document = documentA()
  const source = countingDerive(document)

  const before = cache.getOrDerive(keyOf('portal-frame', 201), document, source.derive)
  const after = cache.getOrDerive(keyOf('portal-frame', 202), document, source.derive)
  assert.equal(source.calls(), 2, 'revision 不同 = 不同文档状态，不能复用旧 IR')
  assert.notEqual(after, before)
  assert.equal(cache.stats.misses, 2)
  assert.equal(cache.stats.hits, 0)
})

test('缓存：条目里的文档与 IR 同源（A 文档的 IR 不会配给 B 文档）', () => {
  const cache = createDerivationResultCache(3)
  const a = documentA()
  const b = documentB()
  const sourceA = countingDerive(a)
  const sourceB = countingDerive(b)

  const entryA = cache.getOrDerive(keyOf('portal-frame', 301), a, sourceA.derive)
  const entryB = cache.getOrDerive(keyOf('cantilever', 302), b, sourceB.derive)

  assert.equal(entryA.document, a, '条目保存的就是派生用的那份文档')
  assert.equal(entryB.document, b)
  assert.notEqual(entryA.document.guid, entryB.document.guid)
  assert.deepEqual(
    [...entryA.derived.model.nodes].map((node) => node.id),
    [...StructModelStore.from(a).derive().model.nodes].map((node) => node.id),
    'A 的 IR 必须来自 A',
  )
  assert.deepEqual(
    entryB.derived.model.nodes.length,
    StructModelStore.from(b).derive().model.nodes.length,
    'B 的 IR 必须来自 B',
  )
})

test('缓存：LRU 上限内保留最近的条目，最旧的被淘汰', () => {
  const cache = createDerivationResultCache(2)
  const document = documentA()
  const source = countingDerive(document)
  cache.getOrDerive(keyOf('w', 401), document, source.derive)
  cache.getOrDerive(keyOf('w', 402), document, source.derive)
  cache.getOrDerive(keyOf('w', 403), document, source.derive)
  assert.equal(cache.stats.entries, 2)
  assert.equal(cache.get(keyOf('w', 401)), undefined, '最旧的条目已被淘汰')
  assert.notEqual(cache.get(keyOf('w', 403)), undefined)
  // 命中把条目移到"最近使用"端：402 再命中一次后，403 才是下一个被淘汰的。
  assert.notEqual(cache.get(keyOf('w', 402)), undefined)
  cache.getOrDerive(keyOf('w', 404), document, source.derive)
  assert.notEqual(cache.get(keyOf('w', 402)), undefined, '刚命中的条目仍是最近使用')
})

test('缓存：派生失败不入缓存（修好文档后能重新派生）', () => {
  const cache = createDerivationResultCache(2)
  const document = documentA()
  let attempts = 0
  const flaky = () => {
    attempts += 1
    if (attempts === 1) throw new Error('第一次派生失败')
    return StructModelStore.from(document).derive()
  }

  assert.throws(() => cache.getOrDerive(keyOf('w', 501), document, flaky), /第一次派生失败/)
  assert.equal(cache.stats.derivations, 1, '失败的尝试也计一次派生')
  assert.equal(cache.stats.entries, 0, '失败不入缓存')

  const retried = cache.getOrDerive(keyOf('w', 501), document, flaky)
  assert.equal(attempts, 2, '同一 key 的第二次请求必须真的重试')
  assert.ok(retried.derived.model.nodes.length > 0)
  assert.equal(cache.stats.entries, 1)
})

test('缓存：clear 清空条目但保留统计（诊断不断档）', () => {
  const cache = createDerivationResultCache(2)
  const document = documentA()
  const source = countingDerive(document)
  cache.getOrDerive(keyOf('w', 601), document, source.derive)
  cache.clear()
  assert.equal(cache.stats.entries, 0)
  assert.equal(cache.stats.derivations, 1)
  assert.equal(cache.get(keyOf('w', 601)), undefined)
})

/* ─────────────── 上限的环境变量配置（P6 Phase 0b） ─────────────── */

/** 在"临时改 env"期间执行，结束后恢复原值（含原本不存在的情况）。 */
function withEnv<T>(value: string | undefined, run: () => T): T {
  const saved = process.env[DERIVATION_CACHE_ENTRIES_ENV]
  try {
    if (value === undefined) delete process.env[DERIVATION_CACHE_ENTRIES_ENV]
    else process.env[DERIVATION_CACHE_ENTRIES_ENV] = value
    return run()
  } finally {
    if (saved === undefined) delete process.env[DERIVATION_CACHE_ENTRIES_ENV]
    else process.env[DERIVATION_CACHE_ENTRIES_ENV] = saved
  }
}

test('环境变量：合法正整数覆盖默认上限，且真的作用到缓存条目数', () => {
  withEnv('5', () => {
    assert.equal(resolveDerivationCacheEntries(), 5)
    const cache = createDerivationResultCache(resolveDerivationCacheEntries())
    const document = documentA()
    const source = countingDerive(document)
    for (let revision = 701; revision < 706; revision += 1) {
      cache.getOrDerive(keyOf('w', revision), document, source.derive)
    }
    assert.equal(cache.stats.entries, 5, '上限 5 时 5 个不同 revision 都保留')
    assert.equal(cache.stats.derivations, 5)
    cache.getOrDerive(keyOf('w', 706), document, source.derive)
    assert.equal(cache.stats.entries, 5, '超过上限淘汰最旧的一条')
    assert.equal(cache.get(keyOf('w', 701)), undefined)
  })
})

test('环境变量：前后空白被接受（配置系统可能带换行）', () => {
  withEnv(' 4\n', () => assert.equal(resolveDerivationCacheEntries(), 4))
})

test('环境变量：非法值一律回落默认 2，不抛异常', () => {
  const invalid = ['', '   ', '0', '-1', '2.5', '3x', 'abc', 'Infinity', 'NaN', '9007199254740992']
  for (const value of invalid) {
    withEnv(value, () => {
      assert.equal(
        resolveDerivationCacheEntries(),
        DEFAULT_DERIVATION_CACHE_ENTRIES,
        `BIO_DERIVATION_CACHE_ENTRIES=${JSON.stringify(value)} 必须回落默认值`,
      )
    })
  }
})

test('环境变量：缺省时用默认 2（不设置变量）', () => {
  withEnv(undefined, () => {
    assert.equal(resolveDerivationCacheEntries(), DEFAULT_DERIVATION_CACHE_ENTRIES)
    const cache = createDerivationResultCache(resolveDerivationCacheEntries())
    const document = documentA()
    const source = countingDerive(document)
    cache.getOrDerive(keyOf('w', 801), document, source.derive)
    cache.getOrDerive(keyOf('w', 802), document, source.derive)
    cache.getOrDerive(keyOf('w', 803), document, source.derive)
    assert.equal(cache.stats.entries, 2, '默认上限 2')
  })
})
