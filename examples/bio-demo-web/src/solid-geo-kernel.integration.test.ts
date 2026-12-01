/**
 * 真机集成测试：几何 shape 的 OCCT 内核接线（P169/M1b）。
 *
 * 与 `solid-kernel.integration.test.ts` 同一口径：每个断言都经过真实 worker +
 * wasm（`BRepBuilderAPI_MakeVertex/MakeEdge/MakePolygon/MakeFace`、`BRepMesh`、
 * `BRep_Tool.Triangulation`、`IntCurvesFace_ShapeIntersector`），没有替身。
 *
 * 数字来自 p169 §1.2 的 spike：边 (0,0,0)-(3,4,0) 长 5；4×2 面面积 8、
 * 4 节点 / 2 三角形；射线从 (2,1,-5) 沿 +Z 命中 (2,1,0)，距离 5。
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { isSolidKernelError, validateMesh } from '@building-in-one/bio-solid'
import type {
  GeoShapeInfo,
  GeoShapeSpec,
  SolidBBox,
  SolidKernelError,
} from '@building-in-one/bio-solid'

import { SolidKernelClient } from './solid-kernel.ts'

const kernel = new SolidKernelClient({ timeoutMs: 180_000, startupTimeoutMs: 180_000 })

/** 测试过程中创建且尚未释放的 shape（失败时 after 兜底释放，避免 worker 留垃圾）。 */
const aliveShapes = new Set<string>()

async function createShape(spec: GeoShapeSpec): Promise<GeoShapeInfo> {
  const info = await kernel.createGeoShape(spec)
  aliveShapes.add(info.shapeId)
  return info
}

async function disposeShape(shapeId: string): Promise<boolean> {
  aliveShapes.delete(shapeId)
  return kernel.disposeGeoShape(shapeId)
}

function near(actual: number, expected: number, relative = 1e-9): void {
  const scale = Math.max(1, Math.abs(expected))
  assert.ok(
    Math.abs(actual - expected) <= relative * scale,
    `${actual} ≠ ${expected}（相对误差 ${Math.abs(actual - expected) / scale}）`,
  )
}

function boundsNear(actual: SolidBBox, expected: SolidBBox, tolerance = 1e-9): void {
  for (const axis of [0, 1, 2] as const) {
    near(actual.min[axis], expected.min[axis], tolerance)
    near(actual.max[axis], expected.max[axis], tolerance)
  }
}

function expectError(
  predicate: (error: SolidKernelError) => boolean,
): (error: unknown) => boolean {
  return (error: unknown) => {
    assert.equal(isSolidKernelError(error), true, `不是契约错误：${String(error)}`)
    if (!isSolidKernelError(error)) return false
    assert.equal(predicate(error), true, `错误不符合预期：${JSON.stringify(error)}`)
    return true
  }
}

function invalidParameter(field?: string): (error: unknown) => boolean {
  return expectError(
    (error) =>
      error.code === 'solid-invalid-parameter' && (field === undefined || error.field === field),
  )
}

function shapeNotFound(shapeId: string): (error: unknown) => boolean {
  return expectError(
    (error) => error.code === 'solid-body-not-found' && error.message.includes(shapeId),
  )
}

function matchesPoint(actual: ArrayLike<number>, expected: readonly [number, number, number]): boolean {
  return (
    Math.abs((actual[0] as number) - expected[0]) < 1e-9 &&
    Math.abs((actual[1] as number) - expected[1]) < 1e-9 &&
    Math.abs((actual[2] as number) - expected[2]) < 1e-9
  )
}

const RECTANGLE: readonly [number, number, number][] = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 2, 0],
  [0, 2, 0],
]

describe('OCCT 几何 shape 内核（真机，P169/M1b）', () => {
  before(async () => {
    const status = await kernel.status()
    assert.equal(status.version, 'opencascade.js@1.1.1')
    assert.ok(status.wasmBytes > 60 * 1024 * 1024)
    assert.equal(status.bodies, 0)
  })

  after(async () => {
    for (const shapeId of aliveShapes) {
      await kernel.disposeGeoShape(shapeId).catch(() => {
        // 收尾失败不改变测试结论；worker 随 close() 一起释放。
      })
    }
    await kernel.close()
  })

  test('vertex：bounds 精确 (1,2,3)、faceCount 0、网格是单点', async () => {
    const info = await createShape({ kind: 'vertex', point: [1, 2, 3] })
    assert.match(info.shapeId, /^shape-\d+$/)
    assert.equal(info.kind, 'vertex')
    assert.equal(info.faceCount, 0)
    assert.equal(info.length, undefined)
    assert.equal(info.area, undefined)
    boundsNear(info.bounds, { min: [1, 2, 3], max: [1, 2, 3] })

    const tessellated = await kernel.tessellateGeoShape(info.shapeId)
    assert.equal(tessellated.faceCount, 0)
    assert.equal(tessellated.mesh.positions.length, 3)
    assert.ok(matchesPoint(tessellated.mesh.positions, [1, 2, 3]))
    assert.equal(tessellated.mesh.indices.length, 0)
    assert.equal(tessellated.mesh.faceOfTriangle.length, 0)
    assert.deepEqual(tessellated.mesh.edges, [])
    assert.deepEqual(validateMesh(tessellated.mesh, 0), [])

    assert.equal(await disposeShape(info.shapeId), true)
  })

  test('edge (0,0,0)-(3,4,0)：长度 5、bounds 3×4、线框网格合法', async () => {
    const info = await createShape({ kind: 'edge', start: [0, 0, 0], end: [3, 4, 0] })
    assert.equal(info.kind, 'edge')
    assert.equal(info.faceCount, 0)
    near(info.length ?? Number.NaN, 5)
    assert.equal(info.area, undefined)
    boundsNear(info.bounds, { min: [0, 0, 0], max: [3, 4, 0] })

    const tessellated = await kernel.tessellateGeoShape(info.shapeId)
    assert.equal(tessellated.faceCount, 0)
    assert.equal(tessellated.mesh.edges.length, 1)
    const edge = tessellated.mesh.edges[0]
    assert.ok(edge)
    assert.equal(edge.points.length, 6)
    const first = edge.points.subarray(0, 3)
    const second = edge.points.subarray(3, 6)
    const endpointsMatch =
      (matchesPoint(first, [0, 0, 0]) && matchesPoint(second, [3, 4, 0])) ||
      (matchesPoint(first, [3, 4, 0]) && matchesPoint(second, [0, 0, 0]))
    assert.equal(endpointsMatch, true, `端点不符：${Array.from(edge.points).join(',')}`)
    assert.equal(tessellated.mesh.positions.length, 6)
    assert.equal(tessellated.mesh.indices.length, 0)
    assert.deepEqual(validateMesh(tessellated.mesh, 0), [])

    assert.equal(await disposeShape(info.shapeId), true)
  })

  test('polyline 开放 3 点 / 闭合 4 点：bounds 4×2、长度 6 / 12、边数 2 / 4', async () => {
    const open = await createShape({
      kind: 'polyline',
      points: [
        [0, 0, 0],
        [4, 0, 0],
        [4, 2, 0],
      ],
      closed: false,
    })
    assert.equal(open.kind, 'polyline')
    assert.equal(open.faceCount, 0)
    near(open.length ?? Number.NaN, 6)
    boundsNear(open.bounds, { min: [0, 0, 0], max: [4, 2, 0] })
    const openMesh = await kernel.tessellateGeoShape(open.shapeId)
    assert.equal(openMesh.faceCount, 0)
    assert.equal(openMesh.mesh.edges.length, 2)
    // 逐边离散：3 个折点 → 2 条边各 2 点（共享折点在 positions 里重复出现）。
    assert.equal(openMesh.mesh.positions.length, 12)
    assert.deepEqual(validateMesh(openMesh.mesh, 0), [])

    const closed = await createShape({ kind: 'polyline', points: RECTANGLE, closed: true })
    assert.equal(closed.faceCount, 0)
    near(closed.length ?? Number.NaN, 12)
    boundsNear(closed.bounds, { min: [0, 0, 0], max: [4, 2, 0] })
    const closedMesh = await kernel.tessellateGeoShape(closed.shapeId)
    assert.equal(closedMesh.mesh.edges.length, 4)
    assert.equal(closedMesh.mesh.positions.length, 24)
    assert.deepEqual(validateMesh(closedMesh.mesh, 0), [])

    assert.equal(await disposeShape(open.shapeId), true)
    assert.equal(await disposeShape(closed.shapeId), true)
  })

  test('face 4×2：面积 8、faceCount 1、2 三角形 4 节点、边界 4 条', async () => {
    const info = await createShape({ kind: 'face', points: RECTANGLE })
    assert.equal(info.kind, 'face')
    assert.equal(info.faceCount, 1)
    near(info.area ?? Number.NaN, 8)
    assert.equal(info.length, undefined)
    boundsNear(info.bounds, { min: [0, 0, 0], max: [4, 2, 0] })

    const tessellated = await kernel.tessellateGeoShape(info.shapeId, { lod: 'medium' })
    assert.equal(tessellated.faceCount, 1)
    assert.equal(tessellated.mesh.positions.length, 12, '平面矩形应是 4 节点')
    assert.equal(tessellated.mesh.indices.length, 6)
    assert.equal(tessellated.mesh.indices.length / 3, 2)
    assert.equal(tessellated.mesh.faceOfTriangle.length, 2)
    assert.deepEqual(Array.from(tessellated.mesh.faceOfTriangle), [0, 0])
    assert.equal(tessellated.mesh.edges.length, 4)
    for (const edge of tessellated.mesh.edges) assert.ok(edge.points.length >= 6)
    for (let index = 2; index < tessellated.mesh.positions.length; index += 3) {
      near(tessellated.mesh.positions[index] as number, 0)
    }
    assert.deepEqual(validateMesh(tessellated.mesh, 1), [])
    console.log(
      `[geo] face 4×2: area=${info.area} nodes=${tessellated.mesh.positions.length / 3} ` +
        `triangles=${tessellated.mesh.indices.length / 3} edges=${tessellated.mesh.edges.length}`,
    )

    assert.equal(await disposeShape(info.shapeId), true)
  })

  test('raycast face：最近正向命中 (2,1,0)、distance=5、faceId=0；背后/偏移返回 null', async () => {
    const info = await createShape({ kind: 'face', points: RECTANGLE })

    const hit = await kernel.raycastGeoShape(info.shapeId, {
      origin: [2, 1, -5],
      direction: [0, 0, 1],
    })
    assert.ok(hit)
    if (hit) {
      assert.equal(hit.faceId, 0)
      near(hit.distance, 5)
      assert.ok(matchesPoint(hit.point, [2, 1, 0]), `命中点 ${hit.point.join(',')}`)
      console.log(
        `[geo] ray: faceId=${hit.faceId} point=(${hit.point.join(',')}) distance=${hit.distance}`,
      )
    }

    // 从上方朝下：仍应命中原点上方同一位置。
    const fromAbove = await kernel.raycastGeoShape(info.shapeId, {
      origin: [2, 1, 5],
      direction: [0, 0, -1],
    })
    assert.ok(fromAbove)
    if (fromAbove) {
      near(fromAbove.distance, 5)
      assert.ok(matchesPoint(fromAbove.point, [2, 1, 0]))
    }

    // 从面上方朝上（远离面）：不能返回背后（负距离）的命中。
    assert.equal(
      await kernel.raycastGeoShape(info.shapeId, {
        origin: [2, 1, 5],
        direction: [0, 0, 1],
      }),
      null,
    )
    // 完全偏出：null。
    assert.equal(
      await kernel.raycastGeoShape(info.shapeId, {
        origin: [10, 10, -5],
        direction: [0, 0, 1],
      }),
      null,
    )

    assert.equal(await disposeShape(info.shapeId), true)
  })

  test('raycast：edge / vertex 在 M1b 返回 null（不做线拾取）', async () => {
    const edge = await createShape({ kind: 'edge', start: [0, 0, 0], end: [3, 4, 0] })
    assert.equal(
      await kernel.raycastGeoShape(edge.shapeId, { origin: [0, 0, -5], direction: [0, 0, 1] }),
      null,
    )
    const vertex = await createShape({ kind: 'vertex', point: [1, 2, 3] })
    assert.equal(
      await kernel.raycastGeoShape(vertex.shapeId, {
        origin: [1, 2, 8],
        direction: [0, 0, -1],
      }),
      null,
    )
    // 零方向仍是参数错误（与 body 口径一致），不是 null。
    await assert.rejects(
      () =>
        kernel.raycastGeoShape(vertex.shapeId, {
          origin: [1, 2, 3],
          direction: [0, 0, 0],
        }),
      invalidParameter('ray.direction'),
    )
    await disposeShape(edge.shapeId)
    await disposeShape(vertex.shapeId)
  })

  test('dispose 幂等；释放后 tessellate/raycast 报 solid-body-not-found 且 worker 可用', async () => {
    const info = await createShape({ kind: 'vertex', point: [1, 2, 3] })
    assert.equal(await disposeShape(info.shapeId), true)
    assert.equal(await kernel.disposeGeoShape(info.shapeId), false)

    await assert.rejects(() => kernel.tessellateGeoShape(info.shapeId), shapeNotFound(info.shapeId))
    await assert.rejects(
      () =>
        kernel.raycastGeoShape(info.shapeId, {
          origin: [0, 0, -1],
          direction: [0, 0, 1],
        }),
      shapeNotFound(info.shapeId),
    )

    // 释放后同一个 worker 仍能继续建 shape。
    const again = await createShape({ kind: 'vertex', point: [4, 5, 6] })
    assert.notEqual(again.shapeId, info.shapeId)
    assert.equal(await disposeShape(again.shapeId), true)
  })

  test('body 与 shape 命名空间隔离：把 bodyId 传进 shape 操作得到 not-found', async () => {
    const body = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    await assert.rejects(
      () => kernel.tessellateGeoShape(body.bodyId),
      (error: unknown) =>
        isSolidKernelError(error) &&
        error.code === 'solid-body-not-found' &&
        error.message.includes(body.bodyId),
    )
    assert.equal(await kernel.disposeGeoShape(body.bodyId), false)
    assert.equal(await kernel.dispose(body.bodyId), true)
  })

  test('update：同一 id 换 kind；失败时旧 shape 原样保留', async () => {
    const info = await createShape({ kind: 'vertex', point: [1, 2, 3] })

    const asEdge = await kernel.updateGeoShape(info.shapeId, {
      kind: 'edge',
      start: [0, 0, 0],
      end: [3, 4, 0],
    })
    assert.equal(asEdge.shapeId, info.shapeId)
    assert.equal(asEdge.kind, 'edge')
    near(asEdge.length ?? Number.NaN, 5)
    assert.equal(asEdge.area, undefined)

    const asFace = await kernel.updateGeoShape(info.shapeId, { kind: 'face', points: RECTANGLE })
    assert.equal(asFace.shapeId, info.shapeId)
    assert.equal(asFace.kind, 'face')
    assert.equal(asFace.faceCount, 1)
    near(asFace.area ?? Number.NaN, 8)

    // 失败更新：旧 face 仍是 4×2 的 2 三角形面，且仍可拾取。
    await assert.rejects(
      () =>
        kernel.updateGeoShape(info.shapeId, {
          kind: 'face',
          points: [
            [0, 0, 0],
            [Number.NaN, 0, 0],
            [4, 2, 0],
          ],
        }),
      invalidParameter('spec.points[1][0]'),
    )
    const stillThere = await kernel.tessellateGeoShape(info.shapeId)
    assert.equal(stillThere.mesh.indices.length / 3, 2)
    const hit = await kernel.raycastGeoShape(info.shapeId, {
      origin: [2, 1, -5],
      direction: [0, 0, 1],
    })
    assert.ok(hit)

    // 更新不存在的 id：先报 not-found，不创建孤儿 shape。
    await assert.rejects(
      () => kernel.updateGeoShape('shape-does-not-exist', { kind: 'vertex', point: [0, 0, 0] }),
      (error: unknown) =>
        isSolidKernelError(error) &&
        error.code === 'solid-body-not-found' &&
        error.message.includes('shape-does-not-exist'),
    )

    assert.equal(await disposeShape(info.shapeId), true)
  })

  test('畸形 spec 一律 solid-invalid-parameter，且 worker 不崩溃', async () => {
    const cases: readonly { readonly spec: unknown; readonly field: string }[] = [
      { spec: { kind: 'vertex', point: [1, Number.NaN, 3] }, field: 'spec.point[1]' },
      { spec: { kind: 'face', points: [[0, 0, 0], [1, 0, 0]] }, field: 'spec.points' },
      { spec: { kind: 'edge', start: [0, 0, 0], end: [0, 0, 0] }, field: 'spec.end' },
      { spec: { kind: 'polyline', points: [[0, 0, 0]], closed: false }, field: 'spec.points' },
      {
        spec: { kind: 'polyline', points: [[0, 0, 0], [1, 0, 0]], closed: true },
        field: 'spec.points',
      },
      {
        spec: {
          kind: 'face',
          points: [[0, 0, 0], [1, 0, 0.5], [1, 1, 0], [0, 1, 0]],
        },
        field: 'spec.points[3]',
      },
      { spec: { kind: 'surface', points: [] }, field: 'spec.kind' },
    ]
    for (const { spec, field } of cases) {
      await assert.rejects(
        () => kernel.createGeoShape(spec as GeoShapeSpec),
        invalidParameter(field),
      )
    }

    // worker 仍能服务：status 与新建 shape 都成功。
    const status = await kernel.status()
    assert.equal(status.wasmBytes > 60 * 1024 * 1024, true)
    const recovered = await createShape({ kind: 'vertex', point: [7, 8, 9] })
    boundsNear(recovered.bounds, { min: [7, 8, 9], max: [7, 8, 9] })
    await disposeShape(recovered.shapeId)
  })

  test('网格化参数非法时报 400；face 的 LOD 不会退化成空网格', async () => {
    const info = await createShape({ kind: 'face', points: RECTANGLE })
    await assert.rejects(
      () => kernel.tessellateGeoShape(info.shapeId, { chord: 0 }),
      invalidParameter('chord'),
    )
    await assert.rejects(
      () =>
        kernel.tessellateGeoShape(info.shapeId, {
          lod: 'ultra' as unknown as 'fine',
        }),
      invalidParameter('lod'),
    )
    const fine = await kernel.tessellateGeoShape(info.shapeId, { lod: 'fine' })
    assert.equal(fine.mesh.indices.length / 3, 2)
    assert.deepEqual(validateMesh(fine.mesh, fine.faceCount), [])
    await disposeShape(info.shapeId)
  })
})
