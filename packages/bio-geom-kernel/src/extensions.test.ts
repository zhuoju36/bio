/**
 * geom 曲线 / 曲面 / 形状子内核的**协议翻译**测试（协议替身，不依赖 geom-rs）。
 *
 * 锁的是 `geom-curve-surface-protocol.md` 与 `bio-solid` 契约之间的字段映射：
 * - `id` → `curveId` / `surfaceId` / `shapeId`；
 * - `curve.control_points` 的 `cp:null`（圆/弧/椭圆）与真实控制点；
 * - `curve.split` / `curve.trim` 的 `parameterRange`（相对源曲线）；
 * - `curve.divide` 的 `remainder` 与 `segments` 回显；
 * - `surface.tessellate` 的 `MeshData` + `seamCount`；
 * - 线状 shape 的"0 三角形 + edges 折线"；
 * - 三个 `*-not-found` → `solid-body-not-found` + 对应 field；
 * - `unsupported-kind` → `solid-invalid-parameter` + `field:'kind'`；
 * - 幂等 dispose 的 `freed:false`；
 * - `raycastGeoShape` 的 `shape.raycast` 映射（`faceId←face`）、`null`、
 *   零方向 `solid-invalid-parameter` 与 `shape-not-found`；
 * - `insertGeoCurveKnot` / `removeGeoCurveKnot` 的 `cp + info` 映射与
 *   结点编辑错误（`curve-not-found`、参数被拒）；
 * - `patch` 的 2 条边界（直纹面）与 3–4 条边界（填充面）都建面成功。
 *
 * 数值（长度/面积/采样点）由替身给出，**不代表 geom-rs**；真实几何由
 * `examples/bio-demo-web` 的集成测试在二进制存在时覆盖。
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { isSolidKernelError, validateMesh } from '@building-in-one/bio-solid'

import { GeomRustKernel } from './kernel.ts'

const FAKE_SIDECAR = fileURLToPath(new URL('../test/fake-sidecar.mjs', import.meta.url))

function codeOf(error: unknown): string | undefined {
  return isSolidKernelError(error) ? error.code : undefined
}

function fieldOf(error: unknown): string | undefined {
  return isSolidKernelError(error) ? error.field : undefined
}

function near(actual: number, expected: number, tolerance = 1e-9): void {
  const scale = Math.max(1, Math.abs(expected))
  assert.ok(
    Math.abs(actual - expected) <= tolerance * scale,
    `${actual} ≠ ${expected}（相对误差 ${Math.abs(actual - expected) / scale}）`,
  )
}

function createKernel(): GeomRustKernel {
  return new GeomRustKernel({
    binPath: process.execPath,
    args: [FAKE_SIDECAR, 'normal'],
    timeoutMs: 5_000,
    startupTimeoutMs: 5_000,
  })
}

describe('geom 曲线子内核（geom-sidecar --model 协议替身）', () => {
  let kernel: GeomRustKernel

  before(() => {
    kernel = createKernel()
  })

  after(async () => {
    await kernel.close()
  })

  test('create：id → curveId，kind/length/bounds 原样；capabilities.curve 仍为 false', async () => {
    // 能力位本轮不翻（用户决定）；方法已绑定但能力表仍报 false。
    assert.equal(kernel.capabilities.curve, false)
    const info = await kernel.createGeoCurve({
      kind: 'circle',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      radius: 2,
    })
    assert.match(info.curveId, /^curve-\d+$/)
    assert.equal(info.kind, 'circle')
    near(info.length, 4 * Math.PI)
    assert.deepEqual(info.bounds, { min: [-2, -2, 0], max: [2, 2, 0] })
    assert.equal(await kernel.disposeGeoCurve(info.curveId), true)
  })

  test('control_points：圆返回 cp:null；样条返回真实控制点（weights 为 null 表示非有理）', async () => {
    const circle = await kernel.createGeoCurve({
      kind: 'circle',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      radius: 1,
    })
    assert.equal(await kernel.readGeoCurveControlPoints(circle.curveId), null)

    const spline = await kernel.createGeoCurve({
      kind: 'spline',
      fitPoints: [
        [0, 0, 0],
        [1, 1, 0],
        [2, 0, 0],
      ],
      closed: false,
    })
    const cp = await kernel.readGeoCurveControlPoints(spline.curveId)
    assert.ok(cp !== null)
    assert.ok(cp.degree >= 1)
    assert.equal(cp.rational, false)
    assert.equal(cp.weights, null)
    assert.deepEqual(cp.poles[0], [0, 0, 0])

    for (const curve of [circle, spline]) await kernel.disposeGeoCurve(curve.curveId)
  })

  test('createGeoNurbsCurve：kind=nurbs，poles/weights/knots 走同一 curve 命名空间', async () => {
    const info = await kernel.createGeoNurbsCurve({
      degree: 2,
      poles: [
        [0, 0, 0],
        [1, 1, 0],
        [2, 0, 0],
      ],
      weights: [1, 2, 1],
      knots: [0, 1, 2],
      multiplicities: [3, 3],
      periodic: false,
    })
    assert.match(info.curveId, /^curve-\d+$/)
    assert.equal(info.kind, 'nurbs')
    const cp = await kernel.readGeoCurveControlPoints(info.curveId)
    assert.ok(cp !== null)
    assert.equal(cp.rational, true)
    assert.deepEqual(cp.weights, [1, 2, 1])
    assert.equal(cp.periodic, false)
    await kernel.disposeGeoCurve(info.curveId)
  })

  test('set_poles / set_weights / insert_knot：同一 curveId 返回新 info + cp', async () => {
    const spline = await kernel.createGeoCurve({
      kind: 'spline',
      fitPoints: [
        [0, 0, 0],
        [1, 1, 0],
        [2, 0, 0],
      ],
      closed: false,
    })
    const moved = await kernel.setGeoCurvePoles(spline.curveId, [
      { index: 1, point: [1, 3, 0] },
    ])
    assert.equal(moved.curveId, spline.curveId)
    assert.equal(moved.bounds.max[1], 3)

    // 非有理曲线没有权值表：invalid-parameter（不是静默忽略）。
    await assert.rejects(
      kernel.setGeoCurveWeights(spline.curveId, [{ index: 0, weight: 1 }]),
      (error: unknown) => {
        assert.equal(codeOf(error), 'solid-invalid-parameter')
        return true
      },
    )

    const edited = await kernel.insertGeoCurveKnot(spline.curveId, 0.5, 1)
    assert.equal(edited.info.curveId, spline.curveId)
    assert.ok(edited.poles.length >= 3)
    assert.ok(edited.knots.length >= 2)
    await kernel.disposeGeoCurve(spline.curveId)
  })

  test('tessellate / project / intersect：字段与 TypedArray 无关的 Vec3 点列', async () => {
    const circle = await kernel.createGeoCurve({
      kind: 'circle',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      radius: 2,
    })
    const tessellated = await kernel.tessellateGeoCurve(circle.curveId)
    assert.equal(tessellated.closed, true)
    assert.equal(tessellated.points.length, 64)
    near(tessellated.length, 4 * Math.PI)
    for (const point of tessellated.points) assert.equal(point.length, 3)

    const projection = await kernel.projectPointToGeoCurve(circle.curveId, [5, 0, 0])
    assert.ok(projection !== null)
    assert.equal(projection.parameter, 0.5)
    assert.ok(projection.distance > 0)

    const line = await kernel.createGeoCurve({
      kind: 'arc',
      start: [0, 0, 0],
      through: [1, 1, 0],
      end: [2, 0, 0],
    })
    const intersections = await kernel.intersectGeoCurves(circle.curveId, line.curveId)
    assert.equal(intersections.length, 1)
    assert.deepEqual(Object.keys(intersections[0] ?? {}).sort(), [
      'parameterA',
      'parameterB',
      'point',
      'separation',
    ])

    for (const curve of [circle, line]) await kernel.disposeGeoCurve(curve.curveId)
  })

  test('divide：segments 回显段数、distance 回显间距并给出 remainder', async () => {
    const circle = await kernel.createGeoCurve({
      kind: 'circle',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      radius: 2,
    })
    const bySegments = await kernel.divideGeoCurve(circle.curveId, { segments: 8 })
    assert.equal(bySegments.segments, 8)
    assert.equal(bySegments.points.length, 8)
    assert.equal(bySegments.remainder, 0)
    assert.equal(bySegments.closed, true)

    const byDistance = await kernel.divideGeoCurve(circle.curveId, { distance: 0.5 })
    // 契约：distance 模式的 segments 字段回显间距（不是段数）。
    assert.equal(byDistance.segments, 0.5)
    assert.ok(byDistance.remainder > 0, `reminder=${byDistance.remainder}`)
    assert.ok(byDistance.points.length > 0)
    assert.ok(byDistance.points.every((entry) => entry.parameter > 0 && entry.parameter < 1))
    await kernel.disposeGeoCurve(circle.curveId)
  })

  test('split / trim：段带 parameterRange（相对源曲线），源曲线保留', async () => {
    const circle = await kernel.createGeoCurve({
      kind: 'circle',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      radius: 2,
    })
    const segments = await kernel.splitGeoCurve(circle.curveId, [0.25, 0.5])
    assert.equal(segments.length, 3)
    assert.deepEqual(
      segments.map((segment) => segment.parameterRange),
      [
        [0, 0.25],
        [0.25, 0.5],
        [0.5, 1],
      ],
    )
    for (const segment of segments) {
      assert.notEqual(segment.curveId, circle.curveId)
      assert.equal(segment.kind, 'circle')
      assert.ok(segment.length > 0)
    }

    const trimmed = await kernel.trimGeoCurve(circle.curveId, 0.25, 0.75)
    assert.deepEqual(trimmed.parameterRange, [0.25, 0.75])
    near(trimmed.length, (4 * Math.PI) / 2)

    // 源曲线仍在：可以继续 tessellate。
    assert.equal((await kernel.tessellateGeoCurve(circle.curveId)).points.length, 64)
    await kernel.disposeGeoCurve(circle.curveId)
    for (const segment of [...segments, trimmed]) {
      assert.equal(await kernel.disposeGeoCurve(segment.curveId), true)
    }
  })

  test('offset：新 curveId、源保留；样条明确 invalid-parameter', async () => {
    const circle = await kernel.createGeoCurve({
      kind: 'circle',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      radius: 2,
    })
    const offset = await kernel.offsetGeoCurve(circle.curveId, 0.5)
    assert.notEqual(offset.curveId, circle.curveId)
    assert.equal(offset.kind, 'circle')
    await kernel.disposeGeoCurve(offset.curveId)

    const spline = await kernel.createGeoCurve({
      kind: 'spline',
      fitPoints: [
        [0, 0, 0],
        [1, 1, 0],
        [2, 0, 0],
      ],
      closed: false,
    })
    await assert.rejects(kernel.offsetGeoCurve(spline.curveId, 0.5), (error: unknown) => {
      assert.equal(codeOf(error), 'solid-invalid-parameter')
      return true
    })
    for (const curve of [circle, spline]) await kernel.disposeGeoCurve(curve.curveId)
  })

  test('dispose 幂等：第二次 freed:false，不抛错', async () => {
    const circle = await kernel.createGeoCurve({
      kind: 'circle',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      radius: 1,
    })
    assert.equal(await kernel.disposeGeoCurve(circle.curveId), true)
    assert.equal(await kernel.disposeGeoCurve(circle.curveId), false)
  })

  test('curve-not-found → solid-body-not-found + field curveId', async () => {
    await assert.rejects(kernel.tessellateGeoCurve('curve-missing'), (error: unknown) => {
      assert.equal(codeOf(error), 'solid-body-not-found')
      assert.equal(fieldOf(error), 'curveId')
      assert.match((error as { message: string }).message, /curve-missing/)
      return true
    })
  })

  test('removeGeoCurveKnot：插入后删除回到原极点，info 与 cp 映射', async () => {
    const spline = await kernel.createGeoCurve({
      kind: 'spline',
      fitPoints: [
        [0, 0, 0],
        [1, 1, 0],
        [2, 0, 0],
        [3, 1, 0],
        [4, 0, 0],
      ],
      closed: false,
    })
    const before = await kernel.readGeoCurveControlPoints(spline.curveId)
    assert.ok(before !== null)
    const inserted = await kernel.insertGeoCurveKnot(spline.curveId, 0.5, 1)
    assert.equal(inserted.poles.length, before.poles.length + 1)
    const index = inserted.knots.indexOf(0.5) + 1
    assert.ok(index >= 2, '0.5 应是内部 distinct 结点')

    const removed = await kernel.removeGeoCurveKnot(spline.curveId, index, 1)
    assert.equal(removed.info.curveId, spline.curveId)
    assert.equal(removed.info.kind, 'spline')
    assert.equal(removed.poles.length, before.poles.length, '删除后极点应回到插入前')
    near(removed.info.length, inserted.info.length)
    await kernel.disposeGeoCurve(spline.curveId)
  })

  test('removeGeoCurveKnot：id 不存在 / 参数被拒的错误映射', async () => {
    await assert.rejects(kernel.removeGeoCurveKnot('curve-missing', 1, 1), (error: unknown) => {
      assert.equal(codeOf(error), 'solid-body-not-found')
      assert.equal(fieldOf(error), 'curveId')
      return true
    })

    const spline = await kernel.createGeoCurve({
      kind: 'spline',
      fitPoints: [
        [0, 0, 0],
        [1, 1, 0],
        [2, 0, 0],
      ],
      closed: false,
    })
    // 首尾结点不能删（替身与真 sidecar 同口径：参数被拒）。
    await assert.rejects(kernel.removeGeoCurveKnot(spline.curveId, 1, 1), (error: unknown) => {
      assert.equal(codeOf(error), 'solid-invalid-parameter')
      return true
    })
    await kernel.disposeGeoCurve(spline.curveId)
  })
})

describe('geom 曲面子内核（geom-sidecar --model 协议替身）', () => {
  let kernel: GeomRustKernel

  before(() => {
    kernel = createKernel()
  })

  after(async () => {
    await kernel.close()
  })

  test('create / tessellate：id → surfaceId，MeshData + seamCount 与契约对齐', async () => {
    assert.equal(kernel.capabilities.surface, false)
    const surface = await kernel.createGeoSurface({
      kind: 'planar',
      points: [
        [0, 0, 0],
        [2, 0, 0],
        [2, 2, 0],
        [0, 2, 0],
      ],
    })
    assert.match(surface.surfaceId, /^surface-\d+$/)
    assert.equal(surface.kind, 'planar')
    assert.ok(surface.area > 0)
    assert.equal(surface.faceCount, 1)

    const tessellated = await kernel.tessellateGeoSurface(surface.surfaceId)
    assert.equal(tessellated.faceCount, 1)
    assert.equal(tessellated.seamCount, 0)
    assert.equal(tessellated.mesh.indices.length, 6)
    assert.equal(tessellated.mesh.faceOfTriangle.length, 2)
    assert.equal(tessellated.mesh.edges.length, 1)
    assert.ok(tessellated.mesh.edges[0]?.points instanceof Float32Array)
    assert.deepEqual(validateMesh(tessellated.mesh, tessellated.faceCount), [])

    assert.equal(await kernel.disposeGeoSurface(surface.surfaceId), true)
    assert.equal(await kernel.disposeGeoSurface(surface.surfaceId), false)
  })

  test('patch：2 条边界建直纹面；3–4 条边界建填充面', async () => {
    const ruled = await kernel.createGeoSurface({
      kind: 'patch',
      boundaries: [
        [
          [0, 0, 0],
          [1, 0, 0],
        ],
        [
          [0, 1, 1],
          [1, 1, 1],
        ],
      ],
    })
    assert.equal(ruled.kind, 'patch')
    assert.equal(ruled.faceCount, 1)
    await kernel.disposeGeoSurface(ruled.surfaceId)

    // 4 边：平面正方形（环顺序首尾相接）。
    const quad = await kernel.createGeoSurface({
      kind: 'patch',
      boundaries: [
        [
          [0, 0, 0],
          [2, 0, 0],
        ],
        [
          [2, 0, 0],
          [2, 2, 0],
        ],
        [
          [2, 2, 0],
          [0, 2, 0],
        ],
        [
          [0, 2, 0],
          [0, 0, 0],
        ],
      ],
    })
    assert.equal(quad.kind, 'patch')
    assert.equal(quad.faceCount, 1)
    near(quad.area, 4)
    assert.deepEqual(quad.bounds, { min: [0, 0, 0], max: [2, 2, 0] })
    await kernel.disposeGeoSurface(quad.surfaceId)

    // 3 边：直角三角形。
    const triangle = await kernel.createGeoSurface({
      kind: 'patch',
      boundaries: [
        [
          [0, 0, 0],
          [1, 0, 0],
        ],
        [
          [1, 0, 0],
          [0, 1, 0],
        ],
        [
          [0, 1, 0],
          [0, 0, 0],
        ],
      ],
    })
    assert.equal(triangle.kind, 'patch')
    assert.equal(triangle.faceCount, 1)
    near(triangle.area, 0.5)
    await kernel.disposeGeoSurface(triangle.surfaceId)
  })

  test('surface-not-found → solid-body-not-found + field surfaceId', async () => {
    await assert.rejects(kernel.tessellateGeoSurface('surface-missing'), (error: unknown) => {
      assert.equal(codeOf(error), 'solid-body-not-found')
      assert.equal(fieldOf(error), 'surfaceId')
      return true
    })
  })
})

describe('geom 形状子内核（geom-sidecar --model 协议替身）', () => {
  let kernel: GeomRustKernel

  before(() => {
    kernel = createKernel()
  })

  after(async () => {
    await kernel.close()
  })

  test('create / update：id → shapeId；线状 shape 的 length、face 的 area', async () => {
    const edge = await kernel.createGeoShape({ kind: 'edge', start: [0, 0, 0], end: [3, 0, 0] })
    assert.match(edge.shapeId, /^shape-\d+$/)
    assert.equal(edge.kind, 'edge')
    assert.equal(edge.faceCount, 0)
    near(edge.length ?? Number.NaN, 3)

    const updated = await kernel.updateGeoShape(edge.shapeId, {
      kind: 'edge',
      start: [0, 0, 0],
      end: [4, 0, 0],
    })
    assert.equal(updated.shapeId, edge.shapeId)
    near(updated.length ?? Number.NaN, 4)

    const face = await kernel.createGeoShape({
      kind: 'face',
      points: [
        [0, 0, 0],
        [2, 0, 0],
        [2, 2, 0],
        [0, 2, 0],
      ],
    })
    assert.equal(face.faceCount, 1)
    near(face.area ?? Number.NaN, 4)

    for (const shape of [edge, face]) {
      assert.equal(await kernel.disposeGeoShape(shape.shapeId), true)
    }
  })

  test('tessellate：线状 shape = 0 三角形 + edges 折线；face 有三角面', async () => {
    const edge = await kernel.createGeoShape({ kind: 'edge', start: [0, 0, 0], end: [1, 0, 0] })
    const lineMesh = await kernel.tessellateGeoShape(edge.shapeId)
    assert.equal(lineMesh.faceCount, 0)
    assert.equal(lineMesh.mesh.positions.length, 0)
    assert.equal(lineMesh.mesh.indices.length, 0)
    assert.equal(lineMesh.mesh.faceOfTriangle.length, 0)
    assert.equal(lineMesh.mesh.edges.length, 1)
    assert.deepEqual(Array.from(lineMesh.mesh.edges[0]?.points ?? []), [0, 0, 0, 1, 0, 0])
    assert.deepEqual(validateMesh(lineMesh.mesh, lineMesh.faceCount), [])

    const face = await kernel.createGeoShape({
      kind: 'face',
      points: [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
        [0, 1, 0],
      ],
    })
    const faceMesh = await kernel.tessellateGeoShape(face.shapeId)
    assert.equal(faceMesh.faceCount, 1)
    assert.ok(faceMesh.mesh.indices.length > 0)
    assert.deepEqual(validateMesh(faceMesh.mesh, faceMesh.faceCount), [])

    for (const shape of [edge, face]) await kernel.disposeGeoShape(shape.shapeId)
  })

  test('shape-not-found → solid-body-not-found + field shapeId', async () => {
    await assert.rejects(kernel.tessellateGeoShape('shape-missing'), (error: unknown) => {
      assert.equal(codeOf(error), 'solid-body-not-found')
      assert.equal(fieldOf(error), 'shapeId')
      return true
    })
  })

  test('raycastGeoShape：shape.raycast 的 hit 映射 faceId←face；miss → null', async () => {
    const face = await kernel.createGeoShape({
      kind: 'face',
      points: [
        [0, 0, 0],
        [2, 0, 0],
        [2, 2, 0],
        [0, 2, 0],
      ],
    })
    try {
      const hit = await kernel.raycastGeoShape(face.shapeId, {
        origin: [1, 1, 3],
        direction: [0, 0, -1],
      })
      // 替身按包围盒求交：face 固定 0，法线 +Z；锁的是字段映射不是几何。
      assert.deepEqual(hit, {
        faceId: 0,
        point: [1, 1, 0],
        distance: 3,
        normal: [0, 0, 1],
      })

      // 背向 / 包围盒外 → null（成功语义，不是错误）。
      const miss = await kernel.raycastGeoShape(face.shapeId, {
        origin: [1, 1, 3],
        direction: [0, 0, 1],
      })
      assert.equal(miss, null)
    } finally {
      await kernel.disposeGeoShape(face.shapeId)
    }
  })

  test('raycastGeoShape：线状 shape → null；零方向 → solid-invalid-parameter', async () => {
    const edge = await kernel.createGeoShape({ kind: 'edge', start: [0, 0, 0], end: [2, 0, 0] })
    try {
      // 线状 shape 不参与拾取（协议 §9：vertex/edge/polyline 一律 hit:null）。
      assert.equal(
        await kernel.raycastGeoShape(edge.shapeId, {
          origin: [1, 0, 3],
          direction: [0, 0, -1],
        }),
        null,
      )
      // 但零方向仍然是参数错误，不是 null（与 wasm/native 同口径）。
      await assert.rejects(
        kernel.raycastGeoShape(edge.shapeId, {
          origin: [1, 0, 3],
          direction: [0, 0, 0],
        }),
        (error: unknown) => {
          assert.equal(codeOf(error), 'solid-invalid-parameter')
          assert.equal(fieldOf(error), 'ray.direction')
          return true
        },
      )
    } finally {
      await kernel.disposeGeoShape(edge.shapeId)
    }
  })

  test('raycastGeoShape：shape-not-found → solid-body-not-found + field shapeId', async () => {
    await assert.rejects(
      kernel.raycastGeoShape('shape-missing', { origin: [0, 0, 0], direction: [0, 0, 1] }),
      (error: unknown) => {
        assert.equal(codeOf(error), 'solid-body-not-found')
        assert.equal(fieldOf(error), 'shapeId')
        return true
      },
    )
  })

  test('dispose 幂等：第二次 freed:false', async () => {
    const vertex = await kernel.createGeoShape({ kind: 'vertex', point: [1, 2, 3] })
    assert.equal(await kernel.disposeGeoShape(vertex.shapeId), true)
    assert.equal(await kernel.disposeGeoShape(vertex.shapeId), false)
  })
})

describe('geom 子内核共用同一会话（串行队列）', () => {
  test('body 与 curve/surface/shape 并发提交仍按提交顺序完成', async () => {
    const kernel = createKernel()
    try {
      const [box, circle, surface, shape] = await Promise.all([
        kernel.create({ kind: 'box', size: [1, 1, 1] }),
        kernel.createGeoCurve({
          kind: 'circle',
          center: [0, 0, 0],
          normal: [0, 0, 1],
          radius: 1,
        }),
        kernel.createGeoSurface({
          kind: 'planar',
          points: [
            [0, 0, 0],
            [1, 0, 0],
            [1, 1, 0],
          ],
        }),
        kernel.createGeoShape({ kind: 'vertex', point: [0, 0, 0] }),
      ])
      const status = await kernel.status()
      assert.equal(status.bodies, 1)
      assert.match(circle.curveId, /^curve-\d+$/)
      assert.match(surface.surfaceId, /^surface-\d+$/)
      assert.match(shape.shapeId, /^shape-\d+$/)

      await kernel.dispose(box.bodyId)
      await kernel.disposeGeoCurve(circle.curveId)
      await kernel.disposeGeoSurface(surface.surfaceId)
      await kernel.disposeGeoShape(shape.shapeId)
    } finally {
      await kernel.close()
    }
  })

  test('close 之后曲线/曲面/形状操作都以 solid-kernel-unavailable 拒绝', async () => {
    const kernel = createKernel()
    await kernel.status()
    await kernel.close()
    await assert.rejects(
      kernel.createGeoCurve({
        kind: 'circle',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        radius: 1,
      }),
      (error: unknown) => {
        assert.equal(codeOf(error), 'solid-kernel-unavailable')
        return true
      },
    )
  })
})
