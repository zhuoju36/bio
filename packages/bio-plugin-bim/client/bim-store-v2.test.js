/**
 * store 的 BIFC2 流式消费单测（M2 大模型策略）。
 *
 * 不依赖服务端：假客户端**按楼层**返回合并几何页，验证
 *  - 每个楼层桶独立请求，参数带 `merge=1&normals=0&storey=<id>`（无楼层用 `none`）；
 *  - 每页到达就推进 state（不是收齐才 set），视口可增量入场景；
 *  - 不可见楼层按 LRU 上限释放页，重新显示时重新按层拉取；
 *  - 三角预算超限在状态里如实标记（真正降级由 scene-provider 做）；
 *  - v1 字段（chunks）在 v2 会话里保持为空，避免两套渲染路径同时收到数据。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBimStore } from './bim-store.js'
import { COLUMN_ID, WALL_ID, createFakeClient, waitFor, linkRecord } from './test-support.js'

function v2Page({ offset, pending, total, elementId, x }) {
  return {
    format: 'BIFC2',
    meta: {
      format: 'BIFC2',
      offset,
      limit: 512,
      total,
      pending,
      hasNormals: false,
      elapsedMs: 4,
      generated: offset === 0,
      chunks: [],
      stats: { elapsedMs: 4, chunkCount: total, triangleCount: total },
      diagnostics: [],
    },
    positions: new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0]),
    normals: null,
    indices: new Uint32Array([0, 1, 2]),
    vertexCount: 3,
    indexCount: 3,
    chunks: [
      { elementId, vertexStart: 0, vertexCount: 3, indexStart: 0, indexCount: 3, color: null },
    ],
  }
}

/** 空页（无 chunk）：用于没有几何的楼层桶，例如无楼层构件。 */
function emptyPage(offset) {
  return {
    format: 'BIFC2',
    meta: {
      format: 'BIFC2',
      offset,
      limit: 512,
      total: 0,
      pending: false,
      hasNormals: false,
      elapsedMs: 4,
      generated: offset === 0,
      chunks: [],
      stats: { elapsedMs: 4, chunkCount: 0, triangleCount: 0 },
      diagnostics: [],
    },
    positions: new Float32Array(0),
    normals: null,
    indices: new Uint32Array(0),
    vertexCount: 0,
    indexCount: 0,
    chunks: [],
  }
}

/**
 * 按楼层分桶的假客户端：`buckets[storeyQuery]` 是该层按 offset 索引的页。
 * 记录每次调用的完整参数（含 storey），便于钉住按层懒加载的请求形状。
 */
function createV2Client(buckets, calls = []) {
  return createFakeClient({
    async geometry(offset = 0, limit = 512, options = {}) {
      calls.push({
        offset,
        limit,
        merge: options?.merge,
        normals: options?.normals,
        storey: options?.storey,
      })
      const key = options?.storey ?? 'all'
      const pages = buckets[key] ?? []
      return pages[offset] ?? emptyPage(offset)
    },
  })
}

function defaultBuckets() {
  return {
    '22': [v2Page({ offset: 0, pending: false, total: 1, elementId: WALL_ID, x: 0 })],
    '23': [v2Page({ offset: 0, pending: false, total: 1, elementId: COLUMN_ID, x: 2 })],
    none: [],
  }
}

async function openV2Store({ buckets = defaultBuckets(), options = {}, client = null } = {}) {
  const calls = []
  const geometryClient = client ?? createV2Client(buckets, calls)
  const pageCounts = []
  const store = createBimStore({
    client: geometryClient,
    geometryRetryDelayMs: 0,
    ...options,
  })
  store.subscribe((state) => {
    pageCounts.push({ pages: state.pages.length, pending: state.geometry.pending })
  })
  const opened = await store.attach(linkRecord())
  assert.ok(opened !== null)
  assert.ok(await waitFor(() => store.getState().geometry.loading === false), '几何应加载完成')
  return { store, geometryCalls: calls, pageCounts }
}

test('v2：按楼层独立请求（storey/limit/merge/normals），每层按 offset 翻页', async () => {
  const { store, geometryCalls } = await openV2Store()
  const state = store.getState()
  assert.equal(state.status, 'open')
  assert.equal(state.geometry.format, 'BIFC2')
  assert.equal(state.geometry.mode, 'lazy')
  assert.equal(state.geometry.loading, false)
  assert.equal(state.geometry.loadedPages, 2)
  assert.equal(state.geometry.loadedChunks, 2)
  assert.equal(state.geometry.pending, false)
  assert.deepEqual(state.geometry.loadedStoreys.sort(), ['22', '23'])
  assert.deepEqual(state.geometry.evictedStoreys, [])
  assert.equal(state.pages.length, 2, '无楼层空页不入 state')
  assert.equal(state.chunks.length, 0, 'v2 会话不应同时填充 v1 chunks')
  assert.equal(state.pages[0].chunks[0].elementId, WALL_ID)
  assert.equal(state.pages[0].meta.storeyId, '22', '页按楼层打标签，供过滤/诊断使用')
  assert.equal(state.pages[1].chunks[0].elementId, COLUMN_ID)
  assert.equal(state.pages[1].meta.storeyId, '23')

  assert.deepEqual(geometryCalls, [
    { offset: 0, limit: 512, merge: true, normals: false, storey: '22' },
    { offset: 0, limit: 512, merge: true, normals: false, storey: '23' },
    { offset: 0, limit: 512, merge: true, normals: false, storey: 'none' },
  ])
  store.dispose()
})

test('v2：pending 页逐页推进 state，从 offset 续拉到 total', async () => {
  const buckets = {
    '22': [
      v2Page({ offset: 0, pending: true, total: 2, elementId: WALL_ID, x: 0 }),
      v2Page({ offset: 1, pending: false, total: 2, elementId: WALL_ID, x: 1 }),
    ],
    '23': [],
    none: [],
  }
  const { store, pageCounts } = await openV2Store({ buckets })
  const state = store.getState()
  assert.equal(state.geometry.loading, false)
  assert.equal(state.pages.length, 2)
  assert.equal(state.geometry.pending, false)
  assert.ok(
    pageCounts.some((entry) => entry.pending === true),
    'pending 页到达时就应通知，不能等全部完成',
  )
  assert.ok(
    pageCounts.some((entry) => entry.pages === 2 && entry.pending === false),
    '最后一页到达后应有一次完整通知',
  )
  store.dispose()
})

test('v2：隐藏楼层按 LRU 上限释放页，重新显示按层重新拉取', async () => {
  const calls = []
  const client = createV2Client(defaultBuckets(), calls)
  const { store } = await openV2Store({ client, options: { maxCachedStoreys: 1 } })
  const countFor = (key) => calls.filter((call) => call.storey === key).length
  assert.equal(countFor('22'), 1)
  assert.equal(countFor('23'), 1)

  // 隐藏 22：不可见缓存只有 1 层，未超过上限（1）→ 保留页。
  store.setStoreyHidden('22', true)
  await waitFor(() => store.getState().geometry.loading === false)
  assert.equal(store.getState().pages.length, 2, '未超上限时保留不可见楼层，避免抖动')

  // 再隐藏 23：不可见 2 层 > 上限 1，最久未用的 22 被释放。
  store.setStoreyHidden('23', true)
  assert.ok(
    await waitFor(() => store.getState().pages.length === 1),
    '超出 LRU 上限后应释放最久的不可见楼层页',
  )
  let state = store.getState()
  assert.deepEqual(state.geometry.evictedStoreys, ['22'])
  assert.equal(state.pages[0].meta.storeyId, '23', '保留的是最近使用的 23')
  assert.deepEqual(state.geometry.loadedStoreys, ['23'])
  assert.equal(countFor('22'), 1, '释放本身不发请求')

  // 重新显示 22：从 offset=0 重新按层拉取；23 仍驻留、不重复请求。
  store.setStoreyHidden('22', false)
  assert.ok(
    await waitFor(() => store.getState().pages.length === 2 && store.getState().geometry.loading === false),
    '重新显示后应重新拉回 22 的几何',
  )
  state = store.getState()
  assert.equal(countFor('22'), 2)
  assert.equal(countFor('23'), 1)
  assert.equal(state.geometry.evictedStoreys.includes('22'), false)
  assert.deepEqual(state.geometry.loadedStoreys.sort(), ['22', '23'])
  store.dispose()
})

test('v2：三角预算超限在状态里如实报告（不静默）', async () => {
  const { store } = await openV2Store({ options: { triangleBudget: 1 } })
  const geometry = store.getState().geometry
  assert.equal(geometry.budget, 1)
  assert.equal(geometry.sourceTriangles, 2, '两层各 1 个三角形')
  assert.equal(geometry.degraded, true, '源三角形 > 预算必须标记降级')
  store.dispose()

  const { store: fitting } = await openV2Store({ options: { triangleBudget: 10 } })
  assert.equal(fitting.getState().geometry.degraded, false)
  assert.equal(fitting.getState().geometry.budget, 10)
  fitting.dispose()
})

test('v2：detach 清空 pages 与格式', async () => {
  const { store } = await openV2Store()
  store.detach()
  const state = store.getState()
  assert.equal(state.pages.length, 0)
  assert.equal(state.chunks.length, 0)
  assert.equal(state.geometry.format, null)
  store.dispose()
})
