/**
 * geom 子内核接入 demo 服务层的**装配观察**测试（协议替身）。
 *
 * 目的：确认 `server.ts` 的装配语义——geom 后端把 `GeomRustKernel` 直接交给
 * `/api/geo/shape|surface|curve` 三个服务，因此这些路由**不再**被
 * `unavailableSubKernel` 拦成 503；同时能力表 `curve/surface` 仍是 false。
 * 射线（`shape.raycast`，协议 §9）也走同一服务：线状 shape 回 `hit:null`，
 * face 回命中对象——不再是 503。
 *
 * 为什么放在 examples 而不在 `bio-geom-kernel`：这里锁的是"服务层 + 内核"的
 * 装配结果（`createGeoShapeService` 等纯函数），不是 sidecar 协议本身；真实
 * sidecar 的数值由 `solid-geom-kernel.integration.test.ts` 在二进制存在时覆盖。
 *
 * 替身路径跨包引用的原因：协议替身只有一份（`packages/bio-geom-kernel/test/
 * fake-sidecar.mjs`），复制第二份会让"字段映射"两个测试各说各话。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { GeomRustKernel } from '@building-in-one/bio-geom-kernel'

import { createGeoCurveService } from './geo-api.ts'
import { createGeoShapeService } from './geo-shape-api.ts'
import { createGeoSurfaceService } from './geo-surface-api.ts'

const FAKE_SIDECAR = fileURLToPath(
  new URL('../../../packages/bio-geom-kernel/test/fake-sidecar.mjs', import.meta.url),
)

describe('geom 子内核接入 /api/geo/* 服务层（协议替身）', () => {
  test('能力位 curve/surface 仍 false，但 shape/surface/curve 路由已可用（不再 503）', async () => {
    const kernel = new GeomRustKernel({
      binPath: process.execPath,
      args: [FAKE_SIDECAR, 'normal'],
      timeoutMs: 5_000,
      startupTimeoutMs: 5_000,
    })
    try {
      // 用户决定本轮不翻能力位：这是实际观察到的能力表，不是断言它应该可用。
      assert.equal(kernel.capabilities.backend, 'geom')
      assert.equal(kernel.capabilities.curve, false)
      assert.equal(kernel.capabilities.surface, false)

      const shapeService = createGeoShapeService(kernel)
      const shapeCreated = await shapeService.create({
        kind: 'edge',
        start: [0, 0, 0],
        end: [1, 0, 0],
      })
      assert.equal(shapeCreated.status, 200)
      const shape = (shapeCreated.body as { shape: { shapeId: string } }).shape
      assert.match(shape.shapeId, /^shape-\d+$/)
      const shapeTessellated = await shapeService.tessellate({ shapeId: shape.shapeId })
      assert.equal(shapeTessellated.status, 200)

      const surfaceService = createGeoSurfaceService(kernel)
      const surfaceCreated = await surfaceService.create({
        kind: 'planar',
        points: [
          [0, 0, 0],
          [1, 0, 0],
          [1, 1, 0],
        ],
      })
      assert.equal(surfaceCreated.status, 200)
      const surface = (surfaceCreated.body as { surface: { surfaceId: string } }).surface
      assert.match(surface.surfaceId, /^surface-\d+$/)
      const surfaceTessellated = await surfaceService.tessellate({
        surfaceId: surface.surfaceId,
      })
      assert.equal(surfaceTessellated.status, 200)

      const curveService = createGeoCurveService(kernel)
      const curveCreated = await curveService.create({
        kind: 'circle',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        radius: 1,
      })
      assert.equal(curveCreated.status, 200)
      const curve = (curveCreated.body as { curve: { curveId: string } }).curve
      assert.match(curve.curveId, /^curve-\d+$/)
      const divided = await curveService.divide({
        curveId: curve.curveId,
        request: { segments: 8 },
      })
      assert.equal(divided.status, 200)

      // 射线已接线：线状 shape → 200 + hit:null（不再是 503）。
      const lineRay = await shapeService.ray({
        shapeId: shape.shapeId,
        ray: { origin: [0, 0, 0], direction: [0, 0, 1] },
      })
      assert.equal(lineRay.status, 200)
      assert.deepEqual(lineRay.body, { ok: true, hit: null })

      // face 类 shape → 200 + hit（faceId/point/distance/normal 原样透出）。
      const faceCreated = await shapeService.create({
        kind: 'face',
        points: [
          [0, 0, 0],
          [2, 0, 0],
          [2, 2, 0],
          [0, 2, 0],
        ],
      })
      assert.equal(faceCreated.status, 200)
      const face = (faceCreated.body as { shape: { shapeId: string } }).shape
      const faceRay = await shapeService.ray({
        shapeId: face.shapeId,
        ray: { origin: [1, 1, 3], direction: [0, 0, -1] },
      })
      assert.equal(faceRay.status, 200)
      assert.deepEqual(faceRay.body, {
        ok: true,
        hit: { faceId: 0, point: [1, 1, 0], distance: 3, normal: [0, 0, 1] },
      })

      // 仍未绑定的 removeKnot 是明确的 503，而不是 200 假成功。
      const removeKnot = await curveService.removeKnot({ curveId: curve.curveId, index: 1 })
      assert.equal(removeKnot.status, 503)
    } finally {
      await kernel.close()
    }
  })
})
