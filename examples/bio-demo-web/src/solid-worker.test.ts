/**
 * worker 协议 / 几何 shape 请求边界的**纯单测**（不加载 wasm）。
 *
 * 真机数字在 `solid-geo-kernel.integration.test.ts`；这里只锁两件容易漂移的
 * 契约：
 *
 *  1. worker 操作表必须同时包含 body / shape / surface 的操作（协议与 dispatch
 *     一一对应）；
 *  2. shape spec 的畸形输入在进 OCCT 前就被拒成 `solid-invalid-parameter`，
 *     且 HTTP 映射是 400（服务端后续接线直接用 `httpStatusOf`）。
 *
 * 另外用 `BIO_SOLID_DISABLE=1` 的客户端验证 `GeoShapeKernel` 五个方法与
 * `GeoSurfaceKernel` 三个方法确实接在同一个懒启动/错误通道上
 * （不 spawn worker，跑得很快）。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { httpStatusOf, isSolidKernelError, parseGeoShapeSpec } from '@zhuoju36/bio-solid'
import type { GeoShapeSpec, GeoSurfaceSpec } from '@zhuoju36/bio-solid'

import { SolidKernelClient } from './solid-kernel.ts'
import { SOLID_WORKER_OPS } from './solid-worker-protocol.ts'

describe('worker 协议：body + 几何 shape + 几何曲面 + 精确曲线', () => {
  test('操作表包含 body / 5 个 shape / 3 个 surface / 8 个 curve 操作，且无重复', () => {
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
      'geo-curve-dispose',
      'geo-curve-intersect',
      'geo-curve-split',
      'geo-curve-trim',
      'geo-curve-offset',
    ]) {
      assert.equal(
        (SOLID_WORKER_OPS as readonly string[]).includes(op),
        true,
        `缺 curve op ${op}`,
      )
    }
    assert.equal(new Set(SOLID_WORKER_OPS).size, SOLID_WORKER_OPS.length)
    assert.equal(SOLID_WORKER_OPS.length, 25)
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
