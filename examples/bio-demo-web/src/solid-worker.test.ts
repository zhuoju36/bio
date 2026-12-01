/**
 * worker 协议 / 几何 shape 请求边界的**纯单测**（不加载 wasm）。
 *
 * 真机数字在 `solid-geo-kernel.integration.test.ts`；这里只锁两件容易漂移的
 * 契约：
 *
 *  1. worker 操作表必须同时包含 body / shape / surface / curve / brep 的操作
 *     （协议与 dispatch 一一对应）；
 *  2. shape / brep spec 的畸形输入在进 OCCT 前就被拒成
 *     `solid-invalid-parameter`，且 HTTP 映射是 400（服务端后续接线直接用
 *     `httpStatusOf`）。
 *
 * 另外用 `BIO_SOLID_DISABLE=1` 的客户端验证 `GeoShapeKernel` / `GeoSurfaceKernel` /
 * `GeoBrepKernel` 的方法确实接在同一个懒启动/错误通道上
 * （不 spawn worker，跑得很快）。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  GEO_BREP_KINDS,
  httpStatusOf,
  isSolidKernelError,
  parseGeoBrepOp,
  parseGeoBrepSew,
  parseGeoBrepTrim,
  parseGeoShapeSpec,
} from '@building-in-one/bio-solid'
import type { GeoShapeSpec, GeoSurfaceSpec } from '@building-in-one/bio-solid'

import { SolidKernelClient } from './solid-kernel.ts'
import { SOLID_WORKER_OPS } from './solid-worker-protocol.ts'

describe('worker 协议：body + 几何 shape + 几何曲面 + 精确曲线 + B-rep 编辑', () => {
  test('操作表包含 body / 5 个 shape / 3 个 surface / 15 个 curve / 9 个 brep 操作，且无重复', () => {
    for (const op of [
      'status',
      'create',
      'boolean',
      'transform',
      'tessellate',
      'query',
      'import',
      'export',
      'dispose',
    ]) {
      assert.equal((SOLID_WORKER_OPS as readonly string[]).includes(op), true, `缺 body op ${op}`)
    }
    for (const op of [
      'geo-create',
      'geo-update',
      'geo-tessellate',
      'geo-raycast',
      'geo-dispose',
    ]) {
      assert.equal((SOLID_WORKER_OPS as readonly string[]).includes(op), true, `缺 shape op ${op}`)
    }
    for (const op of ['surface-create', 'surface-tessellate', 'surface-dispose']) {
      assert.equal(
        (SOLID_WORKER_OPS as readonly string[]).includes(op),
        true,
        `缺 surface op ${op}`,
      )
    }
    for (const op of [
      'geo-curve-create',
      'geo-curve-tessellate',
      'geo-curve-project',
      'geo-curve-divide',
      'geo-curve-dispose',
      'geo-curve-intersect',
      'geo-curve-split',
      'geo-curve-trim',
      'geo-curve-offset',
      'geo-curve-nurbs-create',
      'geo-curve-control-points',
      'geo-curve-set-poles',
      'geo-curve-set-weights',
      'geo-curve-insert-knot',
      'geo-curve-remove-knot',
    ]) {
      assert.equal(
        (SOLID_WORKER_OPS as readonly string[]).includes(op),
        true,
        `缺 curve op ${op}`,
      )
    }
    for (const op of [
      'brep-apply',
      'brep-sew',
      'brep-trim',
      'brep-trim-curves',
      'brep-chain',
      'brep-tessellate',
      'brep-dispose',
      // P259/P261/P266 的捕获类 brep 操作（快照/单面/多面）。
      'brep-capture',
      'brep-capture-face',
      'brep-capture-faces',
      'surface-capture',
      'brep-restore',
    ]) {
      assert.equal((SOLID_WORKER_OPS as readonly string[]).includes(op), true, `缺 brep op ${op}`)
    }
    assert.equal(new Set(SOLID_WORKER_OPS).size, SOLID_WORKER_OPS.length)
    assert.equal(SOLID_WORKER_OPS.length, 44)
  })

  test('B-rep 操作种类与解析器一致，畸形参数矩阵在 worker 前被判 400', () => {
    const malformed: readonly { readonly value: unknown; readonly field: string }[] = [
      { value: { kind: 'fuse', bodyId: 'body-1' }, field: 'spec.kind' },
      { value: { kind: 'fillet', radius: 0.1 }, field: 'bodyId' },
      { value: { kind: 'fillet', bodyId: '', radius: 0.1 }, field: 'bodyId' },
      { value: { kind: 'fillet', bodyId: 'body-1', radius: 0 }, field: 'radius' },
      { value: { kind: 'fillet', bodyId: 'body-1', radius: Number.NaN }, field: 'radius' },
      { value: { kind: 'chamfer', bodyId: 'body-1', distance: -1 }, field: 'distance' },
      { value: { kind: 'shell', bodyId: 'body-1', thickness: 0 }, field: 'thickness' },
      {
        value: { kind: 'shell', bodyId: 'body-1', thickness: 0.05, faceIds: [1.5] },
        field: 'faceIds[0]',
      },
      {
        value: { kind: 'shell', bodyId: 'body-1', thickness: 0.05, faceIds: [-1] },
        field: 'faceIds[0]',
      },
      {
        value: { kind: 'shell', bodyId: 'body-1', thickness: 0.05, faceIds: [0, 0] },
        field: 'faceIds[1]',
      },
      { value: { kind: 'offset', bodyId: 'body-1', distance: 0 }, field: 'distance' },
      { value: { kind: 'thicken', bodyId: 'body-1', thickness: Infinity }, field: 'thickness' },
      { value: { kind: 'section', bodyId: 'body-1' }, field: 'otherBodyId' },
      { value: { kind: 'section', bodyId: 'body-1', otherBodyId: 'body-1' }, field: 'otherBodyId' },
    ]
    for (const { value, field } of malformed) {
      const parsed = parseGeoBrepOp(value)
      assert.equal(parsed.ok, false, `应拒绝 ${JSON.stringify(value)}`)
      if (!parsed.ok) {
        assert.equal(parsed.error.code, 'solid-invalid-parameter')
        assert.equal(parsed.error.field, field)
        assert.equal(httpStatusOf(parsed.error.code), 400)
      }
    }
    const valid = parseGeoBrepOp({
      kind: 'shell',
      bodyId: 'body-1',
      thickness: 0.05,
      faceIds: [0, 2],
    })
    assert.equal(valid.ok, true)
    if (valid.ok) {
      assert.deepEqual(valid.spec, {
        kind: 'shell',
        bodyId: 'body-1',
        thickness: 0.05,
        faceIds: [0, 2],
      })
    }
    assert.deepEqual([...GEO_BREP_KINDS], [
      'fillet',
      'chamfer',
      'shell',
      'offset',
      'thicken',
      'section',
    ])
  })

  test('缝合 / 修剪的畸形参数同样在 worker 前被判 400（含零法向）', () => {
    const malformedSew: readonly { readonly value: unknown; readonly field: string }[] = [
      { value: null, field: 'spec' },
      { value: { surfaceIds: [] }, field: 'surfaceIds' },
      { value: { surfaceIds: ['surface-1'] }, field: 'surfaceIds' },
      { value: { surfaceIds: ['surface-1', 'surface-1'] }, field: 'surfaceIds[1]' },
      { value: { surfaceIds: ['surface-1', 2] }, field: 'surfaceIds[1]' },
      {
        value: { surfaceIds: ['surface-1', 'surface-2'], tolerance: 0 },
        field: 'tolerance',
      },
    ]
    for (const { value, field } of malformedSew) {
      const parsed = parseGeoBrepSew(value)
      assert.equal(parsed.ok, false, `应拒绝 ${JSON.stringify(value)}`)
      if (!parsed.ok) {
        assert.equal(parsed.error.code, 'solid-invalid-parameter')
        assert.equal(parsed.error.field, field)
        assert.equal(httpStatusOf(parsed.error.code), 400)
      }
    }
    const malformedTrim: readonly { readonly value: unknown; readonly field: string }[] = [
      { value: {}, field: 'surfaceId' },
      { value: { surfaceId: 'surface-1' }, field: 'plane' },
      {
        value: {
          surfaceId: 'surface-1',
          plane: { origin: [0, 0, 0], normal: [0, 0, 0], keepSide: 'positive' },
        },
        field: 'plane.normal',
      },
      {
        value: {
          surfaceId: 'surface-1',
          plane: { origin: [0, 0, 0], normal: [1, 0, 0], keepSide: 'both' },
        },
        field: 'plane.keepSide',
      },
    ]
    for (const { value, field } of malformedTrim) {
      const parsed = parseGeoBrepTrim(value)
      assert.equal(parsed.ok, false, `应拒绝 ${JSON.stringify(value)}`)
      if (!parsed.ok) {
        assert.equal(parsed.error.code, 'solid-invalid-parameter')
        assert.equal(parsed.error.field, field)
        assert.equal(httpStatusOf(parsed.error.code), 400)
      }
    }
  })

  test('畸形 shape spec 在 worker 前被拒，HTTP 映射 400', () => {
    const malformed: unknown[] = [
      { kind: 'vertex', point: [1, Number.NaN, 3] },
      {
        kind: 'face',
        points: [
          [0, 0, 0],
          [1, 0, 0],
        ],
      },
      { kind: 'edge', start: [0, 0, 0], end: [0, 0, 0] },
      { kind: 'polyline', points: [[0, 0, 0]], closed: false },
    ]
    for (const value of malformed) {
      const parsed = parseGeoShapeSpec(value)
      assert.equal(parsed.ok, false)
      if (!parsed.ok) {
        assert.equal(parsed.error.code, 'solid-invalid-parameter')
        assert.equal(httpStatusOf(parsed.error.code), 400)
      }
    }
  })

  test('不存在的 shape 在 HTTP 层是 404（复用 solid-body-not-found）', () => {
    const parsed = parseGeoShapeSpec({ kind: 'vertex', point: [1, 2, 3] })
    assert.equal(parsed.ok, true)
    assert.equal(httpStatusOf('solid-body-not-found'), 404)
    assert.equal(httpStatusOf('solid-operation-failed'), 422)
  })
})

describe('GeoShapeKernel 客户端通道（禁用 wasm，不 spawn worker）', () => {
  test('五个方法都在懒启动失败时给 kernel-unavailable，而不是 TypeError', async () => {
    const client = new SolidKernelClient({ disabled: true })
    const spec: GeoShapeSpec = { kind: 'vertex', point: [1, 2, 3] }
    const calls = [
      () => client.createGeoShape(spec),
      () => client.updateGeoShape('shape-1', spec),
      () => client.tessellateGeoShape('shape-1'),
      () => client.raycastGeoShape('shape-1', { origin: [0, 0, 0], direction: [0, 0, 1] }),
      () => client.disposeGeoShape('shape-1'),
    ]
    for (const call of calls) {
      await assert.rejects(
        call,
        (error: unknown) =>
          isSolidKernelError(error) && error.code === 'solid-kernel-unavailable',
      )
    }
    await client.close()
  })
})

describe('GeoCurveKernel 控制点通道（禁用 wasm，不 spawn worker）', () => {
  test('六个控制点/节点方法都在懒启动失败时给 kernel-unavailable，而不是 TypeError', async () => {
    const client = new SolidKernelClient({ disabled: true })
    const calls = [
      () =>
        client.createGeoNurbsCurve({
          degree: 2,
          poles: [
            [0, 0, 0],
            [1, 1, 0],
            [2, 0, 0],
          ],
          knots: [0, 1],
          multiplicities: [3, 3],
          periodic: false,
        }),
      () => client.readGeoCurveControlPoints('curve-1'),
      () => client.setGeoCurvePoles('curve-1', [{ index: 0, point: [0, 1, 0] }]),
      () => client.setGeoCurveWeights('curve-1', [{ index: 0, weight: 0.5 }]),
      // P218：两个节点编辑方法也走同一条懒启动/错误通道。
      () => client.insertGeoCurveKnot('curve-1', 0.5),
      () => client.removeGeoCurveKnot('curve-1', 2, 1),
    ]
    for (const call of calls) {
      await assert.rejects(
        call,
        (error: unknown) =>
          isSolidKernelError(error) && error.code === 'solid-kernel-unavailable',
      )
    }
    await client.close()
  })
})

describe('GeoBrepKernel 客户端通道（禁用 wasm，不 spawn worker）', () => {
  test('五个方法都在懒启动失败时给 kernel-unavailable，而不是 TypeError', async () => {
    const client = new SolidKernelClient({ disabled: true })
    const calls = [
      () => client.applyGeoBrep({ kind: 'fillet', bodyId: 'body-1', radius: 0.1 }),
      () => client.sewGeoSurfaces(['surface-1', 'surface-2']),
      () =>
        client.trimGeoSurface('surface-1', {
          origin: [2, 0, 0],
          normal: [1, 0, 0],
          keepSide: 'positive',
        }),
      () => client.tessellateGeoBrep('brep-1'),
      () => client.disposeGeoBrep('brep-1'),
    ]
    for (const call of calls) {
      await assert.rejects(
        call,
        (error: unknown) =>
          isSolidKernelError(error) && error.code === 'solid-kernel-unavailable',
      )
    }
    await client.close()
  })
})

describe('GeoSurfaceKernel 客户端通道（禁用 wasm，不 spawn worker）', () => {
  test('三个方法都在懒启动失败时给 kernel-unavailable，而不是 TypeError', async () => {
    const client = new SolidKernelClient({ disabled: true })
    const spec: GeoSurfaceSpec = {
      kind: 'planar',
      points: [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
      ],
    }
    const calls = [
      () => client.createGeoSurface(spec),
      () => client.tessellateGeoSurface('surface-1'),
      () => client.disposeGeoSurface('surface-1'),
    ]
    for (const call of calls) {
      await assert.rejects(
        call,
        (error: unknown) =>
          isSolidKernelError(error) && error.code === 'solid-kernel-unavailable',
      )
    }
    await client.close()
  })
})
