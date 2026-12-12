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

import { createGeoBrepService } from './geo-brep-api.ts'
import { createGeoCurveService } from './geo-api.ts'
import { createGeoShapeService } from './geo-shape-api.ts'
import { createGeoSurfaceService } from './geo-surface-api.ts'

const FAKE_SIDECAR = fileURLToPath(
  new URL('../../../packages/bio-geom-kernel/test/fake-sidecar.mjs', import.meta.url),
)

describe('geom 子内核接入 /api/geo/* 服务层（协议替身）', () => {
  test('能力位 curve/surface 已翻 true，shape/surface/curve 路由可用（不再 503）', async () => {
    const kernel = new GeomRustKernel({
      binPath: process.execPath,
      args: [FAKE_SIDECAR, 'normal'],
      timeoutMs: 5_000,
      startupTimeoutMs: 5_000,
    })
    try {
      // §3–§8 接线后 15 个曲线 / 3 个曲面方法全部可用，能力位已翻 true。
      assert.equal(kernel.capabilities.backend, 'geom')
      assert.equal(kernel.capabilities.curve, true)
      assert.equal(kernel.capabilities.surface, true)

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

      // removeKnot 已绑定：圆没有自有节点向量 → 400（参数被拒，不是 503）。
      const removeOnCircle = await curveService.removeKnot({
        curveId: curve.curveId,
        index: 1,
      })
      assert.equal(removeOnCircle.status, 400)

      // 样条插入后删除同一节点：200 + 编辑后的控制点/info。
      const splineCreated = await curveService.create({
        kind: 'spline',
        fitPoints: [
          [0, 0, 0],
          [1, 1, 0],
          [2, 0, 0],
        ],
        closed: false,
      })
      assert.equal(splineCreated.status, 200)
      const spline = (splineCreated.body as { curve: { curveId: string } }).curve
      const inserted = await curveService.insertKnot({
        curveId: spline.curveId,
        u: 0.5,
        times: 1,
      })
      assert.equal(inserted.status, 200)
      const insertedBody = (
        inserted.body as { controlPoints: { knots: readonly number[] } }
      ).controlPoints
      const index = insertedBody.knots.indexOf(0.5) + 1
      assert.ok(index >= 2)
      const removed = await curveService.removeKnot({ curveId: spline.curveId, index })
      assert.equal(removed.status, 200)
      assert.equal(
        (removed.body as { curveId: string }).curveId,
        spline.curveId,
      )
    } finally {
      await kernel.close()
    }
  })
})

describe('geom 子内核接入 /api/solid/brep/* 服务层（协议替身）', () => {
  test('apply/tessellate/snapshot/restore/dispose 不再 503；section 明确 503', async () => {
    const kernel = new GeomRustKernel({
      binPath: process.execPath,
      args: [FAKE_SIDECAR, 'normal'],
      timeoutMs: 5_000,
      startupTimeoutMs: 5_000,
    })
    try {
      // 与 server.ts 的 geom 装配一致：HTTP 层按后端 codec 判快照来源。
      const brepService = createGeoBrepService(kernel, {
        backendCodec: ['geom-brep@2', 'geom-brep@1'],
      })
      const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
      const other = await kernel.create({ kind: 'box', size: [1, 1, 1] })

      // 之前 geom 后端下这条路由是替身 503；现在是真实 brep.apply（200）。
      const applied = await brepService.apply({
        kind: 'fillet',
        bodyId: box.bodyId,
        radius: 0.1,
      })
      assert.equal(applied.status, 200)
      const result = (applied.body as {
        result: { brepId: string; kind: string; warnings?: readonly string[] }
      }).result
      assert.match(result.brepId, /^brep-\d+$/)
      assert.equal(result.kind, 'fillet')
      assert.ok((result.warnings ?? []).length > 0)

      const tessellated = await brepService.tessellate({ brepId: result.brepId })
      assert.equal(tessellated.status, 200)

      const snapshot = await brepService.snapshot({ brepId: result.brepId })
      assert.equal(snapshot.status, 200)
      const payload = snapshot.body as {
        brep: { codec: string; dataBase64: string }
        faceCount: number
      }
      assert.equal(payload.brep.codec, 'geom-brep@2')
      assert.ok(payload.brep.dataBase64.length > 0)
      // fillet 夹具在 6 面上再加 4 张圆角面。
      assert.equal(payload.faceCount, 10)

      const restored = await brepService.restore({
        codec: payload.brep.codec,
        dataBase64: payload.brep.dataBase64,
      })
      assert.equal(restored.status, 200)
      const restoredResult = (restored.body as { result: { brepId: string; kind: string } }).result
      assert.equal(restoredResult.kind, 'polysurface')

      const disposed = await brepService.dispose({ brepId: restoredResult.brepId })
      assert.equal(disposed.status, 200)
      assert.deepEqual(disposed.body, { ok: true, disposed: true })
      assert.equal(await kernel.disposeGeoBrep(result.brepId), true)

      // section：走独立入口 brep.section，返回边-only Brep（faceCount=0、
      // area=0、valid=true），不再是 503。
      const section = await brepService.apply({
        kind: 'section',
        bodyId: box.bodyId,
        otherBodyId: other.bodyId,
      })
      assert.equal(section.status, 200)
      const sectionResult = (section.body as { result: { kind: string; faceCount: number; area: number; valid: boolean } }).result
      assert.equal(sectionResult.kind, 'section')
      assert.equal(sectionResult.faceCount, 0)
      assert.equal(sectionResult.area, 0)
      assert.equal(sectionResult.valid, true)

      await kernel.dispose(box.bodyId)
      await kernel.dispose(other.bodyId)
    } finally {
      await kernel.close()
    }
  })
})
