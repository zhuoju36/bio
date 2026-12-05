/**
 * M2-B 客户端显示三角化调度：并发/优先级/缓存/失败回退/预算/文档同步。
 *
 * 用可控的 fetch 桩（不启动服务、不 spawn sidecar），断言的是"什么时候发、
 * 发谁、成功后缓存什么、失败后保留什么"这些视口/状态栏直接依赖的决策。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BREP_FINE_MIN_PIXELS,
  BREP_TESSELLATE_DEFAULTS,
  BREP_TESSELLATE_TIER_DEFAULTS,
  brepFingerprint,
  brepTessellationKey,
  createBrepTessellationScheduler,
  normalizeMeshPayload,
  resolveTierParams,
  selectBrepTessellationTier,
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
  const scheduler = createBrepTessellationScheduler({ fetchImpl, concurrency: 1, budget: 1, requestTimeoutMs: 50 })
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


/* ────────────────────────── M3：LOD 两档 ────────────────────────── */

const fineMesh = (id) => ({ ok: true, meshes: [{ id, mesh: { ...MESH, triangleCount: 1 } }] })

test('LOD 档位选择：选中/大屏幕细档，远处粗档；档位参数与服务端同口径', () => {
  assert.equal(selectBrepTessellationTier({ selected: true, pixels: 1 }), 'fine')
  assert.equal(selectBrepTessellationTier({ pixels: BREP_FINE_MIN_PIXELS }), 'fine')
  assert.equal(selectBrepTessellationTier({ pixels: BREP_FINE_MIN_PIXELS - 1 }), 'coarse')
  assert.equal(selectBrepTessellationTier({ pixels: 1000, fineMinPixels: 2000 }), 'coarse')
  assert.equal(selectBrepTessellationTier({}), 'coarse')
  assert.deepEqual(resolveTierParams('coarse'), {
    deflection: 0.2,
    angle: 0.6,
    maxTriangles: 20_000,
  })
  assert.deepEqual(resolveTierParams('fine'), {
    deflection: 0.01,
    angle: 0.35,
    maxTriangles: 120_000,
  })
  // 显式覆盖只作用于给出的字段。
  assert.equal(resolveTierParams('coarse', { maxTriangles: 1234 }).maxTriangles, 1234)
  assert.equal(resolveTierParams('coarse', { maxTriangles: 1234 }).deflection, 0.2)
  assert.equal(BREP_TESSELLATE_TIER_DEFAULTS.coarse.deflection, 0.2)
})

test('LOD：coarse 出形后 requestFine 补细档，请求体带 tier/参数，网格原地替换', async () => {
  const { pending, fetchImpl } = manualFetch()
  const scheduler = createBrepTessellationScheduler({ fetchImpl, concurrency: 1, requestTimeoutMs: 50 })
  const value = brep('lod')
  assert.equal(scheduler.enqueue({ id: 'lod', brep: value, tier: 'coarse', priority: 1 }), true)
  await waitFor(() => pending.length === 1)
  const coarseBody = JSON.parse(pending[0].init.body)
  assert.equal(coarseBody.tier, 'coarse')
  assert.equal(coarseBody.deflection, 0.2)
  assert.equal(coarseBody.maxTriangles, 20_000)
  pending[0].resolve(response(200, meshBody('lod')))
  await waitFor(() => scheduler.state().done === 1)
  assert.equal(scheduler.info('lod').tier, 'coarse')

  assert.equal(scheduler.requestFine('lod', value), true)
  await waitFor(() => pending.length === 2)
  const fineBody = JSON.parse(pending[1].init.body)
  assert.equal(fineBody.tier, 'fine')
  assert.equal(fineBody.deflection, 0.01)
  assert.equal(fineBody.maxTriangles, 120_000)
  pending[1].resolve(response(200, { ok: true, meshes: [{ id: 'lod', mesh: { ...MESH, triangleCount: 4 } }] }))
  await waitFor(() => scheduler.state().fineDone === 1)
  assert.equal(scheduler.info('lod').tier, 'fine')
  assert.equal(scheduler.state().coarseDone, 0, '细档替换粗档后按细档计数')
  assert.equal(scheduler.info('lod').triangleCount, 1)
  assert.equal(scheduler.state().triangles, 1)
  assert.equal(scheduler.enqueue({ id: 'lod', brep: value, tier: 'fine' }), false)
  scheduler.dispose()
})

test('LOD：直接请求 fine 只发一次；在飞粗档完成后自动补细档（不降级）', async () => {
  const { pending, fetchImpl } = manualFetch()
  const scheduler = createBrepTessellationScheduler({ fetchImpl, concurrency: 1, requestTimeoutMs: 50 })
  const value = brep('direct')
  scheduler.enqueue({ id: 'direct', brep: value, tier: 'fine' })
  await waitFor(() => pending.length === 1)
  assert.equal(JSON.parse(pending[0].init.body).tier, 'fine')
  pending[0].resolve(response(200, meshBody('direct')))
  await waitFor(() => scheduler.state().fineDone === 1)
  assert.equal(scheduler.state().done, 1)

  // 在飞粗档：requestFine 不打断它，粗档成功后自动排细档。
  const value2 = brep('upgrade')
  scheduler.enqueue({ id: 'upgrade', brep: value2, tier: 'coarse' })
  await waitFor(() => pending.length === 2)
  assert.equal(JSON.parse(pending[1].init.body).tier, 'coarse')
  assert.equal(scheduler.requestFine('upgrade', value2), false, '在飞粗档不重复排队')
  pending[1].resolve(response(200, meshBody('upgrade')))
  await waitFor(() => pending.length === 3)
  assert.equal(JSON.parse(pending[2].init.body).tier, 'fine', '粗档完成后自动补细档')
  assert.equal(scheduler.state().coarseDone, 1, '细档没到之前先显示粗档')
  pending[2].resolve(response(200, meshBody('upgrade')))
  await waitFor(() => scheduler.state().fineDone === 2)
  assert.equal(scheduler.state().coarseDone, 0)
  scheduler.dispose()
})

test('LOD 版本号：几何换版后迟到的旧网格不得覆盖新结果', async () => {
  const { pending, fetchImpl } = manualFetch()
  const scheduler = createBrepTessellationScheduler({ fetchImpl, concurrency: 1, requestTimeoutMs: 50 })
  const oldBrep = brep('old')
  const newBrep = brep('new')
  scheduler.enqueue({ id: 'v', brep: oldBrep, tier: 'fine' })
  await waitFor(() => pending.length === 1)
  // 文档里同一 id 换了几何：旧请求被取消，新请求入队。
  assert.equal(scheduler.enqueue({ id: 'v', brep: newBrep, tier: 'fine' }), true)
  await waitFor(() => pending.length === 2)
  assert.equal(JSON.parse(pending[1].init.body).breps[0].brep.faces[0].tag, 'new')
  // 旧响应迟到：必须被丢弃，不能覆盖新请求/新缓存。
  pending[0].resolve(response(200, meshBody('v')))
  await waitFor(() => scheduler.state().running === 1)
  assert.equal(scheduler.state().cached, 0, '旧响应不得写进缓存')
  pending[1].resolve(response(200, meshBody('v')))
  await waitFor(() => scheduler.state().done === 1)
  assert.equal(scheduler.meshOf('v', newBrep)?.triangleCount, 1)
  assert.equal(scheduler.meshOf('v', oldBrep), null)
  scheduler.dispose()
})

test('LOD：细档失败保留粗档（可读回退），不计入失败数；粗档失败仍回退 bbox', async () => {
  const { pending, fetchImpl } = manualFetch()
  const scheduler = createBrepTessellationScheduler({ fetchImpl, concurrency: 1, requestTimeoutMs: 50 })
  const value = brep('fallback')
  scheduler.enqueue({ id: 'fallback', brep: value, tier: 'coarse' })
  await waitFor(() => pending.length === 1)
  pending[0].resolve(response(200, meshBody('fallback')))
  await waitFor(() => scheduler.state().done === 1)
  scheduler.requestFine('fallback', value)
  await waitFor(() => pending.length === 2)
  pending[1].resolve(response(200, { ok: true, meshes: [{ id: 'fallback', error: { code: 'geo-geom-tessellate-failed', message: '细档失败' } }] }))
  await waitFor(() => scheduler.info('fallback').error !== null)
  assert.equal(scheduler.info('fallback').status, 'done')
  assert.equal(scheduler.info('fallback').tier, 'coarse')
  assert.equal(scheduler.meshOf('fallback', value)?.triangleCount, 1, '粗档网格必须还在')
  assert.equal(scheduler.state().failed, 0, '细档失败不是对象失败')
  assert.match(scheduler.info('fallback').error.message, /细档失败/)

  // 没有粗档时失败 → bbox 占位 + 失败计数。
  const other = brep('bbox')
  scheduler.enqueue({ id: 'bbox', brep: other, tier: 'coarse' })
  await waitFor(() => pending.length === 3)
  pending[2].resolve(response(200, { ok: true, meshes: [{ id: 'bbox', error: { code: 'geo-geom-tessellate-failed', message: '几何校验失败' } }] }))
  await waitFor(() => scheduler.state().failed === 1)
  assert.equal(scheduler.meshOf('bbox', other), null)
  assert.equal(scheduler.info('bbox').status, 'error')
  scheduler.dispose()
})

test('LOD：相机移动 retain 取消不再可见的排队/在飞请求', async () => {
  const { pending, fetchImpl } = manualFetch()
  const scheduler = createBrepTessellationScheduler({ fetchImpl, concurrency: 2, requestTimeoutMs: 50 })
  scheduler.enqueue({ id: 'a', brep: brep('a') })
  scheduler.enqueue({ id: 'b', brep: brep('b') })
  scheduler.enqueue({ id: 'c', brep: brep('c') })
  await waitFor(() => scheduler.state().running === 2 && scheduler.state().queued === 1)
  assert.deepEqual(scheduler.queued().map((entry) => entry.id), ['c'])
  const cancelled = scheduler.retain(['a'])
  assert.equal(cancelled, 2, 'b 在飞 + c 在队都被取消')
  assert.equal(scheduler.state().running, 1)
  assert.equal(scheduler.state().queued, 0)
  assert.equal(scheduler.info('b').status, 'idle')
  // a 的结果仍然有效。
  pending[0].resolve(response(200, meshBody('a')))
  await waitFor(() => scheduler.state().done === 1)
  assert.equal(scheduler.meshOf('a', brep('a'))?.triangleCount, 1)
  scheduler.dispose()
})

test('LOD：细档升级不重复占预算；队列里的粗档原地升成细档只发一次', async () => {
  const { pending, fetchImpl } = manualFetch()
  const scheduler = createBrepTessellationScheduler({ fetchImpl, concurrency: 1, budget: 1, requestTimeoutMs: 50 })
  const a = brep('a')
  scheduler.enqueue({ id: 'a', brep: a, tier: 'coarse' })
  await waitFor(() => pending.length === 1)
  pending[0].resolve(response(200, meshBody('a')))
  await waitFor(() => scheduler.state().done === 1)
  // 预算只有 1：细档升级仍允许（同一个对象），新对象不允许。
  assert.equal(scheduler.requestFine('a', a), true)
  await waitFor(() => pending.length === 2)
  assert.equal(scheduler.enqueue({ id: 'b', brep: brep('b') }), false)
  assert.equal(scheduler.state().budgetExhausted, true)
  pending[1].resolve(response(200, fineMesh('a')))
  await waitFor(() => scheduler.state().fineDone === 1)

  // 队首在飞、队里粗档被 requestFine 原地升级：出队时直接发细档。
  const scheduler2 = createBrepTessellationScheduler({ fetchImpl, concurrency: 1, requestTimeoutMs: 50 })
  const x = brep('x')
  const y = brep('y')
  scheduler2.enqueue({ id: 'x', brep: x, tier: 'coarse' })
  scheduler2.enqueue({ id: 'y', brep: y, tier: 'coarse' })
  await waitFor(() => scheduler2.state().running === 1 && scheduler2.queued() .length === 1)
  assert.equal(scheduler2.requestFine('y', y), false)
  // requestFine 的缺省优先级是 -1：排队项被升级时优先级一起提前。
  assert.deepEqual(scheduler2.queued(), [{ id: 'y', tier: 'fine', priority: -1 }])
  pending[2].resolve(response(200, meshBody('x')))
  await waitFor(() => pending.length === 4)
  assert.equal(JSON.parse(pending[3].init.body).tier, 'fine', '被升级的排队项直接发细档')
  pending[3].resolve(response(200, fineMesh('y')))
  await waitFor(() => scheduler2.state().fineDone === 1)
  scheduler.dispose()
  scheduler2.dispose()
})


/* ────────────────────── M3：批量 HTTP 请求 ────────────────────── */

function abortableFetch() {
  const pending = []
  const fetchImpl = (url, init) =>
    new Promise((resolve, reject) => {
      const entry = { url, init, resolve, aborted: false }
      init.signal?.addEventListener('abort', () => {
        entry.aborted = true
        const error = new Error('aborted')
        error.name = 'AbortError'
        reject(error)
      })
      pending.push(entry)
    })
  return { pending, fetchImpl }
}

function batchBody(ids) {
  return {
    ok: true,
    meshes: ids.map((id) => ({ id, mesh: { ...MESH } })),
  }
}

test('M3 批量请求：一次 HTTP 合并同档 Brep，逐条回填', async () => {
  const { pending, fetchImpl } = abortableFetch()
  const scheduler = createBrepTessellationScheduler({
    fetchImpl,
    concurrency: 1,
    batchSize: 4,
    requestTimeoutMs: 50,
  })
  for (let index = 0; index < 4; index += 1) {
    scheduler.enqueue({ id: `b${index}`, brep: brep(`b${index}`), tier: 'coarse' })
  }
  await waitFor(() => pending.length === 1)
  const body = JSON.parse(pending[0].init.body)
  assert.equal(body.breps.length, 4, '同档 4 个 Brep 合并成一次请求')
  assert.equal(body.tier, 'coarse')
  assert.equal(body.deflection, 0.2)
  pending[0].resolve(response(200, batchBody(['b0', 'b1', 'b2', 'b3'])))
  await waitFor(() => scheduler.state().done === 4)
  assert.equal(scheduler.state().cached, 4)
  assert.equal(scheduler.state().requestCount, 1)
  scheduler.dispose()
})

test('M3 批量请求：逐条失败不拖累同批其它 Brep', async () => {
  const { pending, fetchImpl } = abortableFetch()
  const scheduler = createBrepTessellationScheduler({
    fetchImpl,
    concurrency: 1,
    batchSize: 3,
    requestTimeoutMs: 50,
  })
  for (const id of ['ok1', 'bad', 'ok2']) {
    scheduler.enqueue({ id, brep: brep(id), tier: 'coarse' })
  }
  await waitFor(() => pending.length === 1)
  pending[0].resolve(
    response(200, {
      ok: true,
      meshes: [
        { id: 'ok1', mesh: { ...MESH } },
        { id: 'bad', error: { code: 'geo-geom-tessellate-failed', message: '坏面' } },
        { id: 'ok2', mesh: { ...MESH } },
      ],
    }),
  )
  await waitFor(() => scheduler.state().done === 2 && scheduler.state().failed === 1)
  assert.equal(scheduler.meshOf('ok1', brep('ok1'))?.triangleCount, 1)
  assert.equal(scheduler.meshOf('ok2', brep('ok2'))?.triangleCount, 1)
  assert.equal(scheduler.info('bad').status, 'error')
  scheduler.dispose()
})

test('M3 批量请求：取消其中一条，同批其它条目重新排队（不误报失败）', async () => {
  const { pending, fetchImpl } = abortableFetch()
  const scheduler = createBrepTessellationScheduler({
    fetchImpl,
    concurrency: 3,
    batchSize: 3,
    requestTimeoutMs: 200,
  })
  for (const id of ['a', 'b', 'c']) {
    scheduler.enqueue({ id, brep: brep(id), tier: 'coarse' })
  }
  await waitFor(() => pending.length === 1 && scheduler.state().running === 3)
  assert.equal(JSON.parse(pending[0].init.body).breps.length, 3)
  assert.equal(scheduler.cancel('a'), true)
  // 同批的 b/c 被 abort 后重新入队，发成第二个请求。
  await waitFor(() => pending.length === 2)
  const retryIds = JSON.parse(pending[1].init.body).breps.map((entry) => entry.id).sort()
  assert.deepEqual(retryIds, ['b', 'c'])
  assert.equal(scheduler.state().failed, 0, '取消不是失败')
  pending[1].resolve(response(200, batchBody(['b', 'c'])))
  await waitFor(() => scheduler.state().done === 2)
  assert.equal(scheduler.info('a').status, 'idle')
  assert.equal(scheduler.state().failed, 0)
  scheduler.dispose()
})
