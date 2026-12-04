/**
 * store 的 BIFC2 流式消费单测。
 *
 * 不依赖服务端：假客户端返回两页合并几何（第一页 `pending=true`），验证
 *  - 请求参数带 `merge=1&normals=0`、limit=512；
 *  - 每页到达就推进 state（不是收齐才 set），视口可增量入场景；
 *  - 循环条件 `offset >= total && pending === false`；
 *  - v1 字段（chunks）在 v2 会话里保持为空，避免两套渲染路径同时收到数据。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBimStore } from './bim-store.js'
import { COLUMN_ID, WALL_ID, createFakeClient, waitFor } from './test-support.js'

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

async function openV2Store() {
  const geometryCalls = []
  const client = createFakeClient({
    async geometry(offset, limit, options) {
      geometryCalls.push({ offset, limit, merge: options?.merge, normals: options?.normals })
      if (offset === 0) {
        return v2Page({ offset: 0, pending: true, total: 2, elementId: WALL_ID, x: 0 })
      }
      if (offset === 1) {
        return v2Page({ offset: 1, pending: false, total: 2, elementId: COLUMN_ID, x: 2 })
      }
      return v2Page({ offset, pending: false, total: offset, elementId: WALL_ID, x: 0 })
    },
  })
  const pageCounts = []
  const store = createBimStore({ client })
  store.subscribe((state) => {
    pageCounts.push({ pages: state.pages.length, pending: state.geometry.pending })
  })
  const opened = await store.openPath('/tmp/minimal-IFC4.ifc')
  assert.ok(opened !== null)
  assert.ok(await waitFor(() => store.getState().geometry.loading === false), '几何应加载完成')
  return { store, geometryCalls, pageCounts }
}

test('v2：按 limit=512 + merge/normals 参数分页，每页推进 state，直到 offset>=total 且 pending=false', async () => {
  const { store, geometryCalls, pageCounts } = await openV2Store()
  const state = store.getState()
  assert.equal(state.status, 'open')
  assert.equal(state.geometry.format, 'BIFC2')
  assert.equal(state.geometry.loading, false)
  assert.equal(state.geometry.loadedPages, 2)
  assert.equal(state.geometry.loadedChunks, 2)
  assert.equal(state.geometry.pending, false)
  assert.equal(state.pages.length, 2, '两页都进入 state')
  assert.equal(state.chunks.length, 0, 'v2 会话不应同时填充 v1 chunks')
  assert.equal(state.pages[0].chunks[0].elementId, WALL_ID)
  assert.equal(state.pages[1].chunks[0].elementId, COLUMN_ID)

  assert.deepEqual(geometryCalls, [
    { offset: 0, limit: 512, merge: true, normals: false },
    { offset: 1, limit: 512, merge: true, normals: false },
  ])
  // 第一页到达后（pending=true）就应该有一次 pages=1 的通知；不是收齐才 set。
  assert.ok(pageCounts.some((entry) => entry.pages === 1 && entry.pending === true))
  assert.ok(pageCounts.some((entry) => entry.pages === 2 && entry.pending === false))
  store.dispose()
})

test('v2：关闭会话清空 pages 与格式', async () => {
  const { store } = await openV2Store()
  await store.close()
  const state = store.getState()
  assert.equal(state.pages.length, 0)
  assert.equal(state.chunks.length, 0)
  assert.equal(state.geometry.format, null)
  store.dispose()
})
