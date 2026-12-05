/**
 * M2-B 客户端显示三角化调度：并发/优先级/缓存/失败回退/预算/文档同步。
 *
 * 用可控的 fetch 桩（不启动服务、不 spawn sidecar），断言的是"什么时候发、
 * 发谁、成功后缓存什么、失败后保留什么"这些视口/状态栏直接依赖的决策。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BREP_TESSELLATE_DEFAULTS,
  brepFingerprint,
  brepTessellationKey,
  createBrepTessellationScheduler,
  normalizeMeshPayload,
} from '../geo-brep-tessellation.js'

const MESH = {
  positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
  normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
  indices: [0, 1, 2],
  triangleCount: 1,
}

function brep(tag = 'a') {
  return { faces: [{ surface: 0, tag }], tolerance: 1e-6 }
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body
    },
  }
}

function meshBody(id) {
  return { ok: true, meshes: [{ id, mesh: { ...MESH } }] }
}

function waitFor(predicate, timeoutMs = 1000) {
  return new Promise((resolvePromise, reject) => {
    const started = Date.now()
    const tick = () => {
      let value
      try {
        value = predicate()
      } catch (error) {
        reject(error)
        return
      }
      if (value) {
        resolvePromise(value)
        return
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error('waitFor 超时'))
        return
      }
      setTimeout(tick, 2)
    }
    tick()
  })
}

/** 可手动完成的 fetch 桩：按到达顺序记录请求。 */
function manualFetch() {
  const pending = []
  const fetchImpl = (url, init) =>
    new Promise((resolve) => {
      pending.push({ url, init, resolve })
    })
  return { pending, fetchImpl }
}

test('缓存键：同一 Brep/参数稳定，不同参数换键；指纹是 JSON 哈希', () => {
  const value = brep('x')
  assert.equal(brepFingerprint(value), brepFingerprint(value))
  assert.notEqual(brepFingerprint(value), brepFingerprint(brep('y')))
  assert.equal(
    brepTessellationKey(value, { maxTriangles: 1000 }),
    brepTessellationKey(value, { maxTriangles: 1000 }),
  )
  assert.notEqual(
    brepTessellationKey(value, { maxTriangles: 1000 }),
    brepTessellationKey(value, { maxTriangles: 2000 }),
  )
  assert.ok(BREP_TESSELLATE_DEFAULTS.concurrency >= 1)
})

test('normalizeMeshPayload 拒绝越界索引/长度不匹配', () => {
  assert.equal(normalizeMeshPayload(MESH)?.triangleCount, 1)
  assert.equal(normalizeMeshPayload({ ...MESH, indices: [0, 1, 3] }), null)
  assert.equal(normalizeMeshPayload({ ...MESH, normals: [] }), null)
  assert.equal(normalizeMeshPayload({ positions: [0, 0, 0] }), null)
})

test('并发上限：同时只发 N 个，完成一个补一个', async () => {
  const { pending, fetchImpl } = manualFetch()
  const scheduler = createBrepTessellationScheduler({ fetchImpl, concurrency: 2 })
  scheduler.enqueue({ id: 'a', brep: brep('a'), priority: 1 })
  scheduler.enqueue({ id: 'b', brep: brep('b'), priority: 2 })
  scheduler.enqueue({ id: 'c', brep: brep('c'), priority: 3 })
  await waitFor(() => pending.length === 2)
  assert.equal(scheduler.state().running, 2)
  assert.equal(scheduler.state().queued, 1)
  assert.deepEqual(
    pending.map((request) => JSON.parse(request.init.body).breps[0].id),
    ['a', 'b'],
  )
  pending[0].resolve(response(200, meshBody('a')))
  await waitFor(() => pending.length === 3)
  assert.deepEqual(JSON.parse(pending[2].init.body).breps[0].id, 'c')
  pending[1].resolve(response(200, meshBody('b')))
  pending[2].resolve(response(200, meshBody('c')))
  await waitFor(() => scheduler.state().done === 3 && scheduler.state().running === 0)
  assert.equal(scheduler.state().cached, 3)
})

test('优先级：队列按 priority 升序取（选中优先由视口算成更小的数）', async () => {
  const { pending, fetchImpl } = manualFetch()
  const scheduler = createBrepTessellationScheduler({ fetchImpl, concurrency: 1 })
  scheduler.enqueue({ id: 'far', brep: brep('far'), priority: 100 })
  scheduler.enqueue({ id: 'selected', brep: brep('selected'), priority: -1e9 })
  scheduler.enqueue({ id: 'near', brep: brep('near'), priority: 5 })
  await waitFor(() => pending.length === 1)
  assert.deepEqual(JSON.parse(pending[0].init.body).breps[0].id, 'selected')
  pending[0].resolve(response(200, meshBody('selected')))
  await waitFor(() => pending.length === 2)
  assert.deepEqual(JSON.parse(pending[1].init.body).breps[0].id, 'near')
  pending[1].resolve(response(200, meshBody('near')))
  await waitFor(() => pending.length === 3)
  assert.deepEqual(JSON.parse(pending[2].init.body).breps[0].id, 'far')
  pending[2].resolve(response(200, meshBody('far')))
  await waitFor(() => scheduler.state().done === 3)
  scheduler.dispose()
})

test('成功缓存：重复入队返回 false，meshOf 命中；几何换版后失效', async () => {
  const { pending, fetchImpl } = manualFetch()
  const scheduler = createBrepTessellationScheduler({ fetchImpl, concurrency: 1 })
  const value = brep('a')
  assert.equal(scheduler.enqueue({ id: 'a', brep: value }), true)
  await waitFor(() => pending.length === 1)
  pending[0].resolve(response(200, meshBody('a')))
  await waitFor(() => scheduler.state().done === 1)
  assert.equal(scheduler.meshOf('a', value)?.triangleCount, 1)
  assert.equal(scheduler.enqueue({ id: 'a', brep: value }), false)
  // 文档里同一个 id 换了几何（指纹不同）：缓存失效，允许重新入队。
  assert.equal(scheduler.meshOf('a', brep('changed')), null)
  assert.equal(scheduler.enqueue({ id: 'a', brep: brep('changed') }), true)
  await waitFor(() => pending.length === 2)
  pending[1].resolve(response(200, meshBody('a')))
  await waitFor(() => scheduler.state().done === 2)
  scheduler.dispose()
})

test('失败回退：不伪造网格、状态可读、手动重试成功', async () => {
  let fail = true
  const fetchImpl = async (_url, init) => {
    const id = JSON.parse(init.body).breps[0].id
    if (fail) return response(200, { ok: true, meshes: [{ id, error: { code: 'geo-geom-tessellate-failed', message: '几何校验失败' } }] })
    return response(200, meshBody(id))
  }
  const scheduler = createBrepTessellationScheduler({ fetchImpl, concurrency: 1 })
  const value = brep('a')
  scheduler.enqueue({ id: 'a', brep: value })
  await waitFor(() => scheduler.state().failed === 1)
  assert.equal(scheduler.meshOf('a', value), null)
  assert.equal(scheduler.info('a').status, 'error')
  assert.match(scheduler.info('a').error.message, /几何校验失败/)
  assert.match(scheduler.statusText(), /失败/)
  assert.equal(scheduler.enqueue({ id: 'a', brep: value }), false)
  fail = false
  assert.equal(scheduler.retry('a', { brep: value }), true)
  await waitFor(() => scheduler.state().done === 1)
  assert.equal(scheduler.meshOf('a', value)?.triangleCount, 1)
})

test('超时：abort 在飞请求并记失败', async () => {
  const fetchImpl = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        reject(error)
      })
    })
  const scheduler = createBrepTessellationScheduler({
    fetchImpl,
    concurrency: 1,
    requestTimeoutMs: 20,
  })
  scheduler.enqueue({ id: 'slow', brep: brep('slow') })
  await waitFor(() => scheduler.state().failed === 1)
  assert.equal(scheduler.info('slow').error.code, 'geo-tessellate-timeout')
})

test('预算：超过 budget 不再排队并明确标记', async () => {
  const { pending, fetchImpl } = manualFetch()
  const scheduler = createBrepTessellationScheduler({ fetchImpl, concurrency: 1, budget: 1 })
  assert.equal(scheduler.enqueue({ id: 'a', brep: brep('a') }), true)
  assert.equal(scheduler.enqueue({ id: 'b', brep: brep('b') }), false)
  assert.equal(scheduler.state().budgetExhausted, true)
  await waitFor(() => pending.length === 1)
  pending[0].resolve(response(200, meshBody('a')))
  await waitFor(() => scheduler.state().done === 1)
  assert.match(scheduler.statusText(), /三角/)
})

test('syncDocument：删除对象/几何变化时清缓存；队列里的删除被取消', async () => {
  const { pending, fetchImpl } = manualFetch()
  const scheduler = createBrepTessellationScheduler({ fetchImpl, concurrency: 1 })
  const value = brep('a')
  scheduler.enqueue({ id: 'a', brep: value, priority: 1 })
  await waitFor(() => pending.length === 1)
  assert.equal(scheduler.state().running, 1)
  // 文档里删掉 a：在飞请求取消，缓存/状态清掉。
  scheduler.syncDocument({ objects: [] })
  assert.equal(scheduler.state().running, 0)
  assert.equal(scheduler.info('a').status, 'idle')

  // 成功后几何换版：syncDocument 让缓存失效。
  scheduler.enqueue({ id: 'b', brep: brep('b1') })
  await waitFor(() => pending.length === 2)
  pending[1].resolve(response(200, meshBody('b')))
  await waitFor(() => scheduler.state().done === 1)
  assert.equal(scheduler.meshOf('b', brep('b1'))?.triangleCount, 1)
  scheduler.syncDocument({ objects: [{ id: 'b', kind: 'brep', brep: brep('b2') }] })
  assert.equal(scheduler.meshOf('b', brep('b2')), null)
  assert.equal(scheduler.state().cached, 0)
  scheduler.dispose()
})

test('取消/清空：abort 在飞、清空缓存与状态', async () => {
  const fetchImpl = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        reject(error)
      })
    })
  const scheduler = createBrepTessellationScheduler({ fetchImpl, concurrency: 2 })
  scheduler.enqueue({ id: 'a', brep: brep('a') })
  scheduler.enqueue({ id: 'b', brep: brep('b') })
  await waitFor(() => scheduler.state().running === 2)
  assert.equal(scheduler.cancel('a'), true)
  await waitFor(() => scheduler.state().running === 1)
  assert.equal(scheduler.info('a').status, 'idle')
  scheduler.clear()
  assert.equal(scheduler.state().running, 0)
  assert.equal(scheduler.state().queued, 0)
  assert.equal(scheduler.state().cached, 0)
})
