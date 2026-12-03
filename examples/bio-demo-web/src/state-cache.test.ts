/**
 * `/api/state` 的响应缓存：同一 `(工作区, revision)` 只构建一次。
 *
 * 首屏会并发拉两次同一个 `/api/state`（宿主 + 视口），刷新/轮询又会重复请求；
 * 10 万构件的一次响应要派生 1.84 s 并拼 10 万行构件表。缓存的是**构建好的响应
 * 对象**（不是 TTL）：文档 revision 一变就再也命中不到，不会把旧几何发出去。
 *
 * 这里不启 HTTP：`buildCachedStateResponse` 就是端点的响应构造，`server.ts`
 * 只负责把它的结果交给 `json()`。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ProjectDocumentV7 } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { DocumentSession } from './current-document.ts'
import type { WorkbenchDocumentContext } from './current-document.ts'
import { buildCachedStateResponse, buildStateResponse, createStateResponseCache } from './state.ts'
import { buildWorkspace } from './model.ts'

interface FakeWorkbench {
  readonly context: WorkbenchDocumentContext
  readonly derives: () => number
  bump(nextDocument?: ProjectDocumentV7): void
}

/**
 * 替身工作台：`document()` 返回当前文档，`revision()` 是可控版本号，
 * `derivation()` 真的派生并计数（与生产工作台一样按调用方缓存）。
 */
function fakeWorkbench(initial: ProjectDocumentV7, revision: number): FakeWorkbench {
  let document = initial
  let current = revision
  let derives = 0
  return {
    context: {
      structAnalysis: {
        document: () => document,
        revision: () => current,
        derivation: () => {
          derives += 1
          return StructModelStore.from(document).derive()
        },
      },
    },
    derives: () => derives,
    bump(nextDocument?: ProjectDocumentV7): void {
      current += 1
      if (nextDocument !== undefined) document = nextDocument
    },
  }
}

/**
 * 每个用例用互不相同的 revision 段：派生缓存是**进程级单例**，测试文件内共享；
 * 用相同键会让用例互相命中（测试要证明的是"同一 revision 命中"，不能靠碰巧）。
 */
function revisionFor(base: number): number {
  return base
}

test('响应缓存：同一 revision 的重复请求只构建一次，返回同一个响应对象', () => {
  const workbench = fakeWorkbench(buildWorkspace('portal-frame').document, revisionFor(8101))
  const cache = createStateResponseCache()
  const context = { workbench: workbench.context }

  const first = buildCachedStateResponse('portal-frame', cache, {}, context)
  const second = buildCachedStateResponse('portal-frame', cache, {}, context)

  assert.equal(workbench.derives(), 1, '第二次必须命中响应缓存，不得重新派生')
  assert.equal(second, first, '缓存返回的是同一个响应对象（拼表也只做一次）')
  assert.equal(first.origin, 'workbench')
  assert.ok(first.members.length > 0)
  assert.deepEqual(cache.stats, { hits: 1, misses: 1, builds: 1 })
})

test('响应缓存：revision 变化后重建（编辑 / 撤销 / 重做 / 换文档）', () => {
  const original = buildWorkspace('portal-frame').document
  const workbench = fakeWorkbench(original, revisionFor(8201))
  const cache = createStateResponseCache()
  const context = { workbench: workbench.context }

  const before = buildCachedStateResponse('portal-frame', cache, {}, context)
  workbench.bump()
  const after = buildCachedStateResponse('portal-frame', cache, {}, context)

  assert.equal(workbench.derives(), 2, 'revision 变了必须重新派生')
  assert.notEqual(after, before, '不能把旧 revision 的响应对象复用')
  assert.deepEqual(after.members, before.members, '文档没改时几何应逐字段一致')
  assert.deepEqual(cache.stats, { hits: 0, misses: 2, builds: 2 })
})

test('响应缓存：换文档后返回新文档的几何，不返回旧 IR', () => {
  const workbench = fakeWorkbench(buildWorkspace('portal-frame').document, revisionFor(8301))
  const cache = createStateResponseCache()

  const before = buildCachedStateResponse('portal-frame', cache, {}, { workbench: workbench.context })
  const replaced = buildWorkspace('cantilever').document
  workbench.bump(replaced)
  const after = buildCachedStateResponse('portal-frame', cache, {}, { workbench: workbench.context })

  assert.equal(after.projectDocument.guid, replaced.guid, '下发的是替换后的文档正文')
  assert.notEqual(after.projectDocument.guid, before.projectDocument.guid)
  assert.equal(after.origin, 'workbench')
})

test('响应缓存：同一 revision 下归属变化时重建，旧 origin 的条目被替换', () => {
  const document = buildWorkspace('portal-frame').document
  const workbench = fakeWorkbench(document, revisionFor(8601))
  const cache = createStateResponseCache()
  const context = { workbench: workbench.context }

  const first = buildCachedStateResponse('portal-frame', cache, {}, context)
  assert.equal(first.origin, 'workbench')

  const session = new DocumentSession()
  session.rememberFixture('portal-frame', document)
  session.noteOpened(document)
  assert.equal(session.originFor('portal-frame'), 'fixture')

  const second = buildCachedStateResponse('portal-frame', cache, {}, { ...context, session })
  assert.equal(second.origin, 'fixture', '同一 revision 也不能发旧 origin')
  const third = buildCachedStateResponse('portal-frame', cache, {}, { ...context, session })
  assert.equal(third, second, '重建后的响应进入缓存，且不会先命中旧条目')
})

test('响应缓存：夹具路径不缓存（夹具每次装配都会生成新 guid）', () => {
  const cache = createStateResponseCache()
  const first = buildCachedStateResponse('portal-frame', cache)
  const second = buildCachedStateResponse('portal-frame', cache)
  assert.equal(first.origin, 'fixture')
  assert.equal(second.origin, 'fixture')
  assert.notEqual(
    first.projectDocument.guid,
    second.projectDocument.guid,
    '夹具每次都是新文档，响应不能缓存（否则把旧 guid 发出去）',
  )
  assert.equal(cache.stats.builds, 0, '夹具路径不写响应缓存')
})

test('响应缓存：不带缓存的旧入口仍每次现算（行为不变的证据）', () => {
  const workbench = fakeWorkbench(buildWorkspace('portal-frame').document, revisionFor(8401))
  buildStateResponse('portal-frame', {}, { workbench: workbench.context })
  buildStateResponse('portal-frame', {}, { workbench: workbench.context })
  assert.equal(workbench.derives(), 1, '派生缓存仍会命中（与响应缓存无关）')
})

test('响应缓存：LRU 上限淘汰最旧的工作区响应', () => {
  const cache = createStateResponseCache(2)
  const responseA = buildStateResponse('portal-frame')
  const responseB = buildStateResponse('portal-frame')
  const responseC = buildStateResponse('portal-frame')
  cache.set('w-a', 1, responseA)
  cache.set('w-b', 1, responseB)
  cache.set('w-c', 1, responseC)
  assert.equal(cache.stats.builds, 3)
  assert.equal(cache.get('w-a', 1), undefined, '最旧的响应已被淘汰')
  assert.equal(cache.get('w-c', 1), responseC, '最新的响应命中')
  assert.equal(cache.get('w-b', 1), responseB, '容量内仍保留')
})
