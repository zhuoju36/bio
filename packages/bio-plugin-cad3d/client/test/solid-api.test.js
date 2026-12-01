/**
 * 客户端契约纯函数测试（Node，不加载 three / DOM）。
 *
 * 钉住三类决策点：
 *  - 请求体：尺寸/位置/布尔/网格化的字段口径；
 *  - 响应校验：缺字段、长度不一致、越界索引**只返回原因，不抛异常**；
 *  - 文案：503 原文透出、未就绪不显示 0 体、内存格式化。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BOX_SIZE,
  CYLINDER_SIZE,
  SOLID_ENDPOINTS,
  buildBooleanPayload,
  buildTessellatePayload,
  createBodyPayload,
  describeHttpFailure,
  formatKernelStatusText,
  formatMegabytes,
  kernelStatusTone,
  normalizeEdges,
  kernelCapabilitySummary,
  normalizeStatus,
  normalizeTessellation,
  positionForIndex,
} from '../solid-api.js'

const TRIANGLE = [0, 0, 0, 1, 0, 0, 0, 1, 0]

function tessellation(overrides = {}) {
  return {
    ok: true,
    mesh: {
      positions: TRIANGLE,
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2],
      edges: [0, 0, 0, 1, 0, 0],
      ...overrides,
    },
    faceCount: 1,
    triangleCount: 1,
  }
}

test('端点常量：六个内核端点 + 两个交换端点', () => {
  assert.deepEqual(SOLID_ENDPOINTS, {
    status: '/api/solid/status',
    create: '/api/solid/create',
    boolean: '/api/solid/boolean',
    transform: '/api/solid/transform',
    tessellate: '/api/solid/tessellate',
    dispose: '/api/solid/dispose',
    importStep: '/api/solid/import',
    exportStep: '/api/solid/export',
  })
})

test('创建请求体：立方体 1m / 圆柱 ⌀1m×1m，按已有体数排开', () => {
  assert.deepEqual(createBodyPayload('box'), {
    kind: 'box',
    size: [...BOX_SIZE],
    position: [0, 0, 0],
  })
  assert.deepEqual(createBodyPayload('cylinder', 2), {
    kind: 'cylinder',
    size: [...CYLINDER_SIZE],
    position: [3, 0, 0],
  })
  assert.deepEqual(positionForIndex(-3), [0, 0, 0])
  assert.deepEqual(positionForIndex(NaN), [0, 0, 0])
  assert.throws(() => createBodyPayload('sphere'), /未知实体类型/)
})

test('布尔 / 网格化请求体：可选参数只在有限数字时发送', () => {
  assert.deepEqual(buildBooleanPayload('difference', 1, 2), {
    op: 'difference',
    a: 1,
    b: 2,
  })
  assert.deepEqual(buildTessellatePayload(7), { bodyId: 7 })
  assert.deepEqual(buildTessellatePayload(7, { chord: 0.1, angle: NaN }), {
    bodyId: 7,
    chord: 0.1,
  })
})

test('网格校验：合法响应归一化成 typed array', () => {
  const result = normalizeTessellation(tessellation())
  assert.equal(result.ok, true)
  assert.ok(result.mesh.positions instanceof Float32Array)
  assert.equal(result.mesh.positions.length, 9)
  assert.ok(result.mesh.normals instanceof Float32Array)
  assert.ok(result.mesh.indices instanceof Uint32Array)
  assert.deepEqual([...result.mesh.indices], [0, 1, 2])
  assert.equal(result.mesh.edges.length, 6)
  assert.equal(result.faceCount, 1)
  assert.equal(result.triangleCount, 1)
})

test('网格校验：错字段只报原因、不抛异常', () => {
  const cases = [
    [null, /不是对象/],
    [{ ok: false, error: { code: 'invalid-parameter', message: 'bodyId 不存在' } }, /bodyId 不存在/],
    [{ ok: true }, /缺少 mesh/],
    [{ ok: true, mesh: { positions: [0, 0, 0] } }, /至少 3 个顶点/],
    [{ ok: true, mesh: { positions: [0, 0, 'x'] } }, /有限数字/],
    [{ ok: true, mesh: { positions: TRIANGLE, normals: [0, 0, 1] } }, /normals 长度/],
    [{ ok: true, mesh: { positions: TRIANGLE, indices: [0, 1, 3] } }, /顶点范围内/],
    [{ ok: true, mesh: { positions: TRIANGLE, indices: [0, 1] } }, /三元组/],
  ]
  for (const [payload, pattern] of cases) {
    const result = normalizeTessellation(payload)
    assert.equal(result.ok, false, JSON.stringify(payload))
    assert.match(result.message, pattern)
  }
})

test('网格校验：faceOfTriangle 保留为 Uint32Array（shell 面选择用）', () => {
  const result = normalizeTessellation(tessellation({ faceOfTriangle: [0] }))
  assert.equal(result.ok, true)
  assert.ok(result.mesh.faceOfTriangle instanceof Uint32Array)
  assert.deepEqual([...result.mesh.faceOfTriangle], [0])
  const missing = normalizeTessellation(tessellation())
  assert.equal(missing.mesh.faceOfTriangle, null)
  const bad = normalizeTessellation(tessellation({ faceOfTriangle: [1], faceCount: 1 }))
  assert.equal(bad.ok, false)
  assert.match(bad.message, /faceOfTriangle/)
})

test('网格校验：没有法线/索引时保留 null（显式 null 与缺字段同义）', () => {
  for (const [normals, indices] of [
    [undefined, undefined],
    [null, null],
    [undefined, null],
  ]) {
    const result = normalizeTessellation(tessellation({ normals, indices }))
    assert.equal(result.ok, true)
    assert.equal(result.mesh.normals, null)
    assert.equal(result.mesh.indices, null)
  }
})

test('边线归一化：扁平 / 点数组 / 线段数组，认不出时 null', () => {
  const flat = normalizeEdges([0, 0, 0, 1, 0, 0])
  assert.deepEqual([...flat], [0, 0, 0, 1, 0, 0])
  const points = normalizeEdges([
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ])
  assert.equal(points.length, 12)
  const segments = normalizeEdges([
    [0, 0, 0, 1, 0, 0],
    [0, 0, 0, 0, 1, 0],
  ])
  assert.equal(segments.length, 12)
  assert.equal(normalizeEdges([0, 1, 2]), null)
  assert.equal(normalizeEdges([['bad']]), null)
  assert.equal(normalizeEdges(undefined), null)
})

test('状态归一化：bodies 数组 / 数字 / 缺字段都安全', () => {
  const array = normalizeStatus({
    ok: true,
    version: 'occt-1',
    wasmBytes: 2 * 1024 * 1024,
    memory: { heapBytes: 3 * 1024 * 1024 },
    bodies: [{ bodyId: 7, volume: 1, mass: 1000 }, 'b', null],
  })
  assert.equal(array.ready, true)
  assert.equal(array.version, 'occt-1')
  assert.equal(array.heapBytes, 3 * 1024 * 1024)
  assert.equal(array.bodyCount, 3)
  assert.deepEqual(array.bodyIds, [7, 'b'])
  assert.equal(array.bodies[0].volume, 1)

  const numeric = normalizeStatus({ ok: true, bodies: 4 })
  assert.equal(numeric.ready, true)
  assert.equal(numeric.bodyCount, 4)
  assert.deepEqual(numeric.bodyIds, [])

  const failed = normalizeStatus({ ok: false, error: { code: 'kernel-not-ready', message: '内核未就绪' } })
  assert.equal(failed.ready, false)
  assert.equal(failed.message, '内核未就绪')

  const garbage = normalizeStatus('nope')
  assert.equal(garbage.ready, false)
  assert.match(garbage.message, /不是对象/)
  assert.equal(garbage.bodyCount, 0)
})

test('HTTP 失败原因：服务端 message 原文优先，503 有兜底', () => {
  assert.deepEqual(describeHttpFailure(503, { ok: false, error: { code: 'kernel-not-ready', message: 'OCCT wasm 尚未加载' } }), {
    ok: false,
    status: 503,
    code: 'kernel-not-ready',
    message: 'OCCT wasm 尚未加载',
  })
  const stringError = describeHttpFailure(400, { error: 'size.x 必须为正数' })
  assert.equal(stringError.message, 'size.x 必须为正数')
  const empty503 = describeHttpFailure(503, null)
  assert.equal(empty503.code, 'solid-kernel-not-ready')
  assert.match(empty503.message, /未就绪/)
  const missing = describeHttpFailure(404, null)
  assert.match(missing.message, /P8\.0/)
})

test('状态文案：未就绪不显示 0 体；就绪显示体数与内存', () => {
  assert.equal(formatKernelStatusText({ ready: false, bodyCount: 0 }), '三维内核未就绪')
  assert.equal(
    formatKernelStatusText({
      ready: true,
      bodyCount: 2,
      heapBytes: 12.5 * 1024 * 1024,
    }),
    '三维内核 · 2 体 · 12.5 MB',
  )
  assert.equal(formatKernelStatusText({ ready: true, bodyCount: 0, heapBytes: null }), '三维内核 · 0 体 · — MB')
  assert.equal(formatMegabytes(undefined), '—')
  assert.equal(formatMegabytes(-1), '—')
  assert.equal(kernelStatusTone({ ready: true }), undefined)
  assert.equal(kernelStatusTone({ ready: false }), 'muted')
})

test('能力表：normalizeStatus 保留 backend/features；kernelCapabilitySummary 明示 native-only 与 wasm 限制', () => {
  const normalized = normalizeStatus({
    ok: true,
    backend: 'wasm',
    version: 'opencascade.js@1.1.1',
    features: [
      { feature: 'curve', available: true, nativeOnly: false },
      { feature: 'trimHistory', available: false, nativeOnly: true },
      { feature: 'untrim', available: false, nativeOnly: true },
      { feature: 'bogus', available: true, nativeOnly: false },
      { feature: 'bad' },
      null,
    ],
  })
  assert.equal(normalized.backend, 'wasm')
  assert.deepEqual(normalized.features, [
    { feature: 'curve', available: true, nativeOnly: false },
    { feature: 'trimHistory', available: false, nativeOnly: true },
    { feature: 'untrim', available: false, nativeOnly: true },
    { feature: 'bogus', available: true, nativeOnly: false },
    // 缺 available/nativeOnly 的项按 false 保留，不伪造可用；null 项丢弃。
    { feature: 'bad', available: false, nativeOnly: false },
  ])
  const summary = kernelCapabilitySummary(normalized)
  assert.match(summary, /wasm/)
  assert.match(summary, /共面/)
  assert.match(summary, /trimHistory \/ untrim 为 native-only/)
  assert.match(summary, /文档级修剪\/连接\/恢复不依赖内核 trimHistory\/untrim/)
  // 未就绪/缺字段时不抛：给可读兜底。
  assert.match(kernelCapabilitySummary(normalized.__none__), /native-only 能力清单不可用/)
})
