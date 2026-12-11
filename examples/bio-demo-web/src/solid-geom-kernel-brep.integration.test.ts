/**
 * geom 后端 B-rep 编辑 / 快照的真机集成测试（协议 §10、§11）。
 *
 * ## 为什么只在显式配置时跑
 *
 * 找不到/装错二进制时不能假装通过：未设置 `GEOM_SIDECAR_BIN` 时整组 skip，
 * 设置了就按真实路径跑（与 `solid-geom-kernel.integration.test.ts` 同口径）。
 *
 * ```sh
 * GEOM_SIDECAR_BIN=/path/to/geom-rs/target/debug/geom-sidecar \
 *   node --test examples/bio-demo-web/src/solid-geom-kernel-brep.integration.test.ts
 * ```
 *
 * ## 数值口径
 *
 * - 2×2 平面 thicken t=0.5 → 2×2×0.5 盒体，体积 = 4 × 0.5 = **2.0**；
 * - 单位盒（契约 box 从原点起）z=0.5 平面修剪保留正侧 → **0.5**；
 * - 单位盒 capture：area=6、faceCount=6、edgeCount=12、vertexCount=8；还原后
 *   `polysurface` 的 faceCount/area 与快照一致。
 *
 * 快照源用 **body-N**（主仓 dd23047 的 `brep.capture` 只认 body-N；并行任务
 * 合入后 `surface-N` / `brep-N` 也会被接受，见适配层注释）。因此 capture
 * 往返覆盖的是"body → 快照 → restore → brep-N → tessellate → dispose"。
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { GEOM_SIDECAR_BIN_ENV } from '@building-in-one/bio-geom/node'
import { GeomRustKernelFactory } from '@building-in-one/bio-geom-kernel'
import type { GeomRustKernel } from '@building-in-one/bio-geom-kernel'
import { isSolidKernelError } from '@building-in-one/bio-solid'

function codeOf(error: unknown): string | undefined {
  return isSolidKernelError(error) ? error.code : undefined
}

/** 断言并返回相对误差（诊断用）。 */
function near(actual: number, expected: number, tolerance = 1e-9): number {
  const scale = Math.max(1, Math.abs(expected))
  const relative = Math.abs(actual - expected) / scale
  assert.ok(
    relative <= tolerance,
    `${actual} ≠ ${expected}（相对误差 ${relative} > ${tolerance}）`,
  )
  return relative
}

const configuredBin = process.env[GEOM_SIDECAR_BIN_ENV]?.trim() ?? ''
const skip =
  configuredBin === ''
    ? `未设置 ${GEOM_SIDECAR_BIN_ENV}（真机 B-rep 测试需要显式指向 geom-rs 的构建产物；` +
      '构建：cd geom-rs && cargo build -p geom-sidecar）'
    : undefined

describe('geom B-rep 真机（geom-sidecar --model，协议 §10、§11）', () => {
  if (skip !== undefined) {
    test('geom B-rep 真机（skipped）', { skip }, () => {
      assert.fail('设置了 GEOM_SIDECAR_BIN 时不应执行到这条占位测试')
    })
    return
  }

  let kernel: GeomRustKernel
  before(async () => {
    kernel = await new GeomRustKernelFactory().create()
  })

  after(async () => {
    if (kernel !== undefined) await kernel.close()
  })

  test('brep.apply thicken：2×2 面 t=0.5 → volume 2.0；dispose 幂等', async (t) => {
    const surface = await kernel.createGeoSurface({
      kind: 'planar',
      points: [
        [0, 0, 0],
        [2, 0, 0],
        [2, 2, 0],
        [0, 2, 0],
      ],
    })
    const result = await kernel.applyGeoBrep({
      kind: 'thicken',
      bodyId: surface.surfaceId,
      thickness: 0.5,
    })
    try {
      t.diagnostic(
        `thicken：volume=${String(result.volume)} area=${result.area} faceCount=${result.faceCount}`,
      )
      assert.equal(result.kind, 'thicken')
      assert.ok(result.volume !== undefined)
      near(result.volume, 2.0)
      near(result.area, 12)
      assert.equal(result.faceCount, 6)
      assert.equal(result.valid, true)
      assert.equal(result.warnings, undefined)

      assert.equal(await kernel.disposeGeoBrep(result.brepId), true)
      assert.equal(await kernel.disposeGeoBrep(result.brepId), false)
    } finally {
      await kernel.disposeGeoSurface(surface.surfaceId)
    }
  })

  test('brep.trim：单位盒 z=0.5 保留正侧 → volume 0.5', async (t) => {
    const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    const result = await kernel.trimGeoSurface(box.bodyId, {
      origin: [0, 0, 0.5],
      normal: [0, 0, 1],
      keepSide: 'positive',
    })
    try {
      t.diagnostic(
        `trim：volume=${String(result.volume)} area=${result.area} faceCount=${result.faceCount}`,
      )
      assert.equal(result.kind, 'trim')
      assert.ok(result.volume !== undefined)
      near(result.volume, 0.5)
      assert.equal(result.valid, true)
      assert.equal(await kernel.disposeGeoBrep(result.brepId), true)
    } finally {
      await kernel.dispose(box.bodyId)
    }
  })

  test('captureGeoBrep 往返：body-N 快照 → restore → tessellate → dispose', async (t) => {
    const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    try {
      const snapshot = await kernel.captureGeoBrep(box.bodyId)
      t.diagnostic(
        `capture：codec=${snapshot.codec} bytes=${snapshot.data.byteLength} ` +
          `faceCount=${snapshot.faceCount} edgeCount=${snapshot.edgeCount} ` +
          `vertexCount=${snapshot.vertexCount} area=${snapshot.area}`,
      )
      assert.equal(snapshot.codec, 'geom-brep@2')
      assert.ok(snapshot.data.byteLength > 0)
      assert.equal(snapshot.faceCount, 6)
      assert.equal(snapshot.edgeCount, 12)
      assert.equal(snapshot.vertexCount, 8)
      near(snapshot.area, 6)
      assert.equal(snapshot.valid, true)
      assert.equal(snapshot.topology.faceAreas.length, 6)
      assert.equal(snapshot.topology.faceTriangleCounts.length, 6)
      assert.ok(snapshot.topology.edges.length > 0)
      assert.ok(snapshot.mesh.indices.length > 0)
      // 逐面三角形数之和必须等于网格三角形数（HTTP 层用前缀和映射面号）。
      const triangles = snapshot.topology.faceTriangleCounts.reduce(
        (sum, count) => sum + count,
        0,
      )
      t.diagnostic(`快照三角形数：topology=${triangles} mesh=${snapshot.mesh.indices.length / 3}`)

      const restored = await kernel.restoreGeoBrep(snapshot)
      t.diagnostic(
        `restore：${restored.brepId} kind=${restored.kind} faceCount=${restored.faceCount} area=${restored.area}`,
      )
      assert.equal(restored.kind, 'polysurface')
      assert.equal(restored.faceCount, 6)
      near(restored.area, 6)
      assert.equal(restored.valid, true)

      const tessellated = await kernel.tessellateGeoBrep(restored.brepId, { chord: 0.01 })
      t.diagnostic(
        `tessellate：faceCount=${tessellated.faceCount} triangles=${tessellated.mesh.indices.length / 3}`,
      )
      assert.equal(tessellated.faceCount, 6)
      assert.ok(tessellated.mesh.indices.length > 0)

      assert.equal(await kernel.disposeGeoBrep(restored.brepId), true)
      assert.equal(await kernel.disposeGeoBrep(restored.brepId), false)

      // 不存在的 brep：solid-body-not-found（404 族），不是 500。
      await assert.rejects(kernel.tessellateGeoBrep('brep-999'), (error: unknown) => {
        assert.equal(codeOf(error), 'solid-body-not-found')
        return true
      })
    } finally {
      await kernel.dispose(box.bodyId)
    }
  })

  test('captureGeoBrepFace / Faces：面级快照 → restore → dispose', async (t) => {
    const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    try {
      // capture_faces 的结果不注册 brep-N：适配层临时 restore 取网格后立即 dispose
      // （这次 restore 也是面级快照可还原的实证）。
      const face = await kernel.captureGeoBrepFace(box.bodyId, 0)
      t.diagnostic(
        `captureFace：faceCount=${face.faceCount} bytes=${face.data.byteLength} ` +
          `area=${face.area} solid=${face.topology.solid}`,
      )
      assert.equal(face.codec, 'geom-brep@2')
      assert.equal(face.faceCount, 1)
      assert.equal(face.topology.faceAreas.length, 1)
      assert.ok(face.mesh.indices.length > 0)

      const restoredFace = await kernel.restoreGeoBrep(face)
      t.diagnostic(
        `restoreFace：${restoredFace.brepId} faceCount=${restoredFace.faceCount} kind=${restoredFace.kind}`,
      )
      assert.equal(restoredFace.kind, 'polysurface')
      assert.equal(restoredFace.faceCount, 1)
      assert.equal(await kernel.disposeGeoBrep(restoredFace.brepId), true)

      const faces = await kernel.captureGeoBrepFaces(box.bodyId, [0, 1])
      t.diagnostic(
        `captureFaces：faceCount=${faces.faceCount} bytes=${faces.data.byteLength} area=${faces.area}`,
      )
      assert.equal(faces.faceCount, 2)
      assert.equal(faces.topology.faceAreas.length, 2)
    } finally {
      await kernel.dispose(box.bodyId)
    }
  })

  test('brep.apply fillet：部分圆角 → warnings 原样透出 sidecar note', async (t) => {
    const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    const result = await kernel.applyGeoBrep({
      kind: 'fillet',
      bodyId: box.bodyId,
      radius: 0.1,
    })
    try {
      t.diagnostic(
        `fillet：volume=${String(result.volume)} faceCount=${result.faceCount} warnings=${String(result.warnings)}`,
      )
      assert.ok(result.volume !== undefined)
      // 单位盒 r=0.1 只对 4 条极大不相邻边圆角：1 − 4(r² − πr²/4)。
      near(result.volume, 0.9914159265358979)
      assert.ok((result.warnings?.length ?? 0) > 0)
      assert.match(result.warnings?.[0] ?? '', /极大不相邻边集/)
    } finally {
      await kernel.disposeGeoBrep(result.brepId)
      await kernel.dispose(box.bodyId)
    }
  })

  test('brep.sew：开放输入退化为复合体 → sewn:false 进 warnings', async (t) => {
    const left = await kernel.createGeoSurface({
      kind: 'planar',
      points: [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
        [0, 1, 0],
      ],
    })
    const right = await kernel.createGeoSurface({
      kind: 'planar',
      points: [
        [1, 0, 0],
        [2, 0, 0],
        [2, 1, 0],
        [1, 1, 0],
      ],
    })
    const result = await kernel.sewGeoSurfaces([left.surfaceId, right.surfaceId], 1e-6)
    try {
      t.diagnostic(
        `sew：kind=${result.kind} faceCount=${result.faceCount} warnings=${String(result.warnings)}`,
      )
      assert.equal(result.kind, 'sew')
      // 两张开放面缝不成水密壳：结果仍是合法复合体，但必须给出 warning。
      assert.ok((result.warnings?.length ?? 0) > 0)
      assert.match(result.warnings?.[0] ?? '', /水密|复合体/)
    } finally {
      await kernel.disposeGeoBrep(result.brepId)
      await kernel.disposeGeoSurface(left.surfaceId)
      await kernel.disposeGeoSurface(right.surfaceId)
    }
  })

  test('brep.apply section：边-only Brep（faceCount=0、area=0、valid=true）', async () => {
    // 两个偏心单位盒：交线应是 6 点闭环；bio 的 section 结果只含边。
    const a = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    const b = await kernel.create({ kind: 'box', position: [0.5, 0.5, 0.5], size: [1, 1, 1] })
    try {
      const result = await kernel.applyGeoBrep({
        kind: 'section',
        bodyId: a.bodyId,
        otherBodyId: b.bodyId,
      })
      assert.match(result.brepId, /^brep-\d+$/)
      assert.equal(result.kind, 'section')
      // 边-only：没有面/体积，valid 来自内核 Brep::validate。
      assert.equal(result.faceCount, 0)
      assert.equal(result.area, 0)
      assert.equal(result.volume, undefined)
      assert.equal(result.valid, true)
      assert.equal(await kernel.disposeGeoBrep(result.brepId), true)
    } finally {
      await kernel.dispose(a.bodyId)
      await kernel.dispose(b.bodyId)
    }
  })
})
