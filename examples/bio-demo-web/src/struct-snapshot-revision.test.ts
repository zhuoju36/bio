/**
 * `buildStructSnapshot` 的 revision 模式：按 `(工作区, revision)` 复用派生。
 *
 * 快照是 `/api/struct/state` 的唯一数据来源，里面要 `memberToElements` 与
 * 派生 warning——两者都来自一次完整派生（10 万构件 1.84 s）。传了 workspaceId 后
 * 缓存键从"整份文档 JSON"换成工作台修订号：
 *  - 同一版文档只派生一次，与 `/api/state` 共用；
 *  - revision 变了（编辑 / 撤销 / 换文档）重新派生；
 *  - 不传 workspaceId 的调用不缓存、直接现算（旧的文档 JSON 键已退役）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { defaultDerivationResultCache } from './derivation-cache.ts'
import { buildWorkspace } from './model.ts'
import { buildStructSnapshot } from './struct-snapshot.ts'
import { fakeAnalysisService } from './struct-wiring-test-helpers.ts'

/** 替身服务：固定文档 + 可控 revision，`derivation()` 真派生并计数。 */
function fakeSnapshotService(
  document: () => ProjectDocumentV8,
  revision: () => number,
): { readonly service: ReturnType<typeof fakeAnalysisService>; readonly derives: () => number } {
  let derives = 0
  const service = fakeAnalysisService({
    document,
    revision,
    derivation: () => {
      derives += 1
      return StructModelStore.from(document()).derive()
    },
  })
  return { service, derives: () => derives }
}

test('快照 revision 模式：同一 revision 只派生一次，摘要逐字段一致', () => {
  const document = buildWorkspace('portal-frame').document
  const revision = 9101
  const fake = fakeSnapshotService(() => document, () => revision)

  const first = buildStructSnapshot(fake.service, undefined, {
    workspaceId: 'portal-frame',
    revision,
  })
  const second = buildStructSnapshot(fake.service, undefined, {
    workspaceId: 'portal-frame',
    revision,
  })

  assert.equal(fake.derives(), 1, '第二次必须命中派生缓存')
  assert.deepEqual(second.memberToElements, first.memberToElements)
  assert.equal(second.derivationFingerprint, first.derivationFingerprint)
  assert.deepEqual(second.warnings, first.warnings)
  assert.equal(second.derivationError, null)
  assert.deepEqual(second.document, first.document, '快照里的文档仍是当前文档（逐字段一致）')

  // 与 `/api/state` 共用同一份 IR：条目就在进程级缓存里。
  const entry = defaultDerivationResultCache.get({ workspaceId: 'portal-frame', revision })
  assert.ok(entry !== undefined, '快照的派生结果写进了共享缓存')
  assert.deepEqual(
    [...(second.memberToElements?.['1'] ?? [])],
    [...(entry.derived.memberToElements.get(1) ?? [])],
    '快照映射与缓存 IR 同源',
  )
})

test('快照 revision 模式：revision 变化后重新派生，返回新文档的映射', () => {
  const firstDocument = buildWorkspace('portal-frame').document
  const replacement = buildWorkspace('cantilever').document
  let document = firstDocument
  let revision = 9201
  const fake = fakeSnapshotService(() => document, () => revision)
  const options = () => ({ workspaceId: 'flex', revision })

  const before = buildStructSnapshot(fake.service, undefined, options())
  document = replacement
  revision = 9202
  const after = buildStructSnapshot(fake.service, undefined, options())

  assert.equal(fake.derives(), 2, 'revision 变了必须重新派生')
  assert.equal(after.document?.guid, replacement.guid)
  assert.notEqual(after.document?.guid, before.document?.guid)
  assert.notDeepEqual(after.memberToElements, before.memberToElements, '几何换了一份，映射不能沿用')
})

test('快照无 workspaceId：不建第二套缓存，直接现算（结果一致、不调用服务派生出口）', () => {
  const document = buildWorkspace('portal-frame').document
  const fake = fakeSnapshotService(() => document, () => 9301)
  const first = buildStructSnapshot(fake.service)
  const second = buildStructSnapshot(fake.service)
  assert.equal(first.derivationError, null)
  // 没有可靠 revision 就不缓存：`JSON.stringify(document)` 当键的旧模式已退役。
  // 派生由快照自己用 `StructModelStore.from(document).derive()` 现算，不走服务出口。
  assert.equal(fake.derives(), 0, '无 revision 的调用不占用工作台派生出口')
  assert.deepEqual(second.memberToElements, first.memberToElements)
  assert.equal(second.derivationFingerprint, first.derivationFingerprint)
})

test('快照 revision 模式：派生失败给出原因，且同一 revision 不反复重试', () => {
  const document = buildWorkspace('portal-frame').document
  let attempts = 0
  const service = fakeAnalysisService({
    document: () => document,
    revision: () => 9401,
    derivation: () => {
      attempts += 1
      throw new Error('测试用派生失败')
    },
  })

  const options = {
    workspaceId: 'broken',
    revision: 9401,
    derive: () => {
      attempts += 1
      throw new Error('测试用派生失败')
    },
  }
  const first = buildStructSnapshot(service, undefined, options)
  assert.equal(typeof first.derivationError, 'string')
  assert.match(first.derivationError ?? '', /测试用派生失败/)
  assert.equal(first.memberToElements, undefined, '派生失败时不编造映射')

  const second = buildStructSnapshot(service, undefined, options)
  assert.equal(attempts, 1, '同一坏文档不重复派生（失败原因按 revision 缓存）')
  assert.match(second.derivationError ?? '', /测试用派生失败/)
})
