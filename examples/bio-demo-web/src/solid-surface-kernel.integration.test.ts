/**
 * 真机集成测试：几何曲面的 OCCT 内核接线（M3）。
 *
 * 每个断言都经过真实 worker + wasm（`BRepBuilderAPI_MakeFace`、
 * `BRepPrimAPI_MakePrism/MakeRevol`、`BRepOffsetAPI_ThruSections/MakePipe/
 * MakeFilling`、`BRepGProp`、`BRepMesh`），没有替身。
 *
 * 解析数字：
 * - planar 4×2：面积 8；
 * - extrude 4×2 沿 +Z 2：顶底 2×8 + 侧面 2×(4+2)×2 = **40**（结果是带端盖实体，
 *   6 张面）；若某天改成只扫 wire（壳），应报 24，不能沿用 40；
 * - revolve 矩形 x∈[1,3]、z∈[0,2] 绕 Z 轴 360°：
 *   外柱面 2π·3·2 = 12π、内柱面 2π·1·2 = 4π、上下环 2×π(3²−1²) = 16π，
 *   合计 **32π ≈ 100.5309649148734**；
 * - sweep 截面 2×1（XY）沿 +Z 5 m：端盖 2×2 + 侧面 2×(2+1)×5 = **34**；
 * - patch 4×2 方形边界：填充面面积 **8**（浮点误差 1e-13 级）。
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { isSolidKernelError, validateMesh } from '@building-in-one/bio-solid'
import type {
  GeoSurfaceInfo,
  GeoSurfaceSpec,
  SolidBBox,
  SolidKernelError,
} from '@building-in-one/bio-solid'

import { SolidKernelClient } from './solid-kernel.ts'

const kernel = new SolidKernelClient({ timeoutMs: 180_000, startupTimeoutMs: 180_000 })

/** 测试过程中创建且尚未释放的对象（失败时 after 兜底释放）。 */
const aliveSurfaces = new Set<string>()
const aliveBodies = new Set<string>()
const aliveShapes = new Set<string>()

async function createSurface(spec: GeoSurfaceSpec): Promise<GeoSurfaceInfo> {
  const info = await kernel.createGeoSurface(spec)
  aliveSurfaces.add(info.surfaceId)
  return info
}

async function disposeSurface(surfaceId: string): Promise<boolean> {
  aliveSurfaces.delete(surfaceId)
  return kernel.disposeGeoSurface(surfaceId)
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

function surfaceNotFound(surfaceId: string): (error: unknown) => boolean {
  return expectError(
    (error) => error.code === 'solid-body-not-found' && error.message.includes(surfaceId),
  )
}

const RECT: readonly [number, number, number][] = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 2, 0],
  [0, 2, 0],
]

const REVOLVE_PROFILE: readonly [number, number, number][] = [
  [1, 0, 0],
  [3, 0, 0],
  [3, 0, 2],
  [1, 0, 2],
]

const SWEEP_PROFILE: readonly [number, number, number][] = [
  [-1, -0.5, 0],
  [1, -0.5, 0],
  [1, 0.5, 0],
  [-1, 0.5, 0],
]

const PATCH_BOUNDARIES: readonly (readonly [number, number, number][])[] = [
  [
    [0, 0, 0],
    [4, 0, 0],
  ],
  [
    [4, 0, 0],
    [4, 2, 0],
  ],
  [
    [4, 2, 0],
    [0, 2, 0],
  ],
  [
    [0, 2, 0],
    [0, 0, 0],
  ],
]

describe('OCCT 几何曲面内核（真机，M3）', () => {
  before(async () => {
    const status = await kernel.status()
    assert.equal(status.version, 'opencascade.js@1.1.1')
    assert.ok(status.wasmBytes > 60 * 1024 * 1024)
  })

  after(async () => {
    for (const surfaceId of aliveSurfaces) {
      await kernel.disposeGeoSurface(surfaceId).catch(() => {
        // 收尾失败不改变测试结论；worker 随 close() 一起释放。
      })
    }
    for (const bodyId of aliveBodies) await kernel.dispose(bodyId).catch(() => {})
    for (const shapeId of aliveShapes) await kernel.disposeGeoShape(shapeId).catch(() => {})
    await kernel.close()
  })

  test('planar 4×2：面积 8、faceCount 1、bounds 4×2、网格 4 节点/2 三角形', async () => {
    const info = await createSurface({ kind: 'planar', points: RECT })
    assert.match(info.surfaceId, /^surface-\d+$/)
    assert.equal(info.kind, 'planar')
    near(info.area, 8)
    assert.equal(info.faceCount, 1)
    boundsNear(info.bounds, { min: [0, 0, 0], max: [4, 2, 0] })

    const tessellated = await kernel.tessellateGeoSurface(info.surfaceId, { lod: 'medium' })
    assert.equal(tessellated.faceCount, 1)
    assert.equal(tessellated.mesh.positions.length, 12)
    assert.equal(tessellated.mesh.indices.length / 3, 2)
    assert.equal(tessellated.mesh.edges.length, 4)
    assert.deepEqual(validateMesh(tessellated.mesh, 1), [])
    console.log(
      `[surface] planar: area=${info.area} faces=${info.faceCount} ` +
        `nodes=${tessellated.mesh.positions.length / 3}`,
    )

    assert.equal(await disposeSurface(info.surfaceId), true)
  })

  test('extrude 4×2 沿 +Z 2：面积 40（带端盖实体，6 面）、bounds 4×2×2', async () => {
    const info = await createSurface({ kind: 'extrude', profile: RECT, vector: [0, 0, 2] })
    assert.equal(info.kind, 'extrude')
    // 顶底 2×8 = 16；侧面 2×(4+2)×2 = 24；合计 40。若实现改成只扫 wire 会得 24。
    near(info.area, 40)
    assert.equal(info.faceCount, 6)
    boundsNear(info.bounds, { min: [0, 0, 0], max: [4, 2, 2] })

    const tessellated = await kernel.tessellateGeoSurface(info.surfaceId)
    assert.equal(tessellated.faceCount, 6)
    assert.ok(tessellated.mesh.indices.length / 3 >= 12)
    assert.deepEqual(validateMesh(tessellated.mesh, 6), [])
    console.log(
      `[surface] extrude: area=${info.area} faces=${info.faceCount} ` +
        `triangles=${tessellated.mesh.indices.length / 3}`,
    )

    assert.equal(await disposeSurface(info.surfaceId), true)
  })

  test('revolve 矩形绕 Z 轴 360°：面积 = 32π、4 面、bounds 6×6×2', async () => {
    const info = await createSurface({
      kind: 'revolve',
      profile: REVOLVE_PROFILE,
      axisOrigin: [0, 0, 0],
      axisDirection: [0, 0, 1],
      angle: 2 * Math.PI,
    })
    assert.equal(info.kind, 'revolve')
    const expected = 32 * Math.PI
    near(info.area, expected)
    assert.equal(info.faceCount, 4)
    boundsNear(info.bounds, { min: [-3, -3, 0], max: [3, 3, 2] })
    console.log(
      `[surface] revolve: area=${info.area} expected=${expected} faces=${info.faceCount}`,
    )

    const tessellated = await kernel.tessellateGeoSurface(info.surfaceId)
    assert.equal(tessellated.faceCount, 4)
    assert.ok(tessellated.mesh.indices.length > 0)
    assert.deepEqual(validateMesh(tessellated.mesh, 4), [])

    assert.equal(await disposeSurface(info.surfaceId), true)
  })

  test('loft 两个错位矩形：面积 > 0、4 面、bounds 4×2×3', async () => {
    const sections = [
      RECT,
      [
        [1, 1, 3],
        [3, 1, 3],
        [3, 2, 3],
        [1, 2, 3],
      ] as const,
    ]
    const info = await createSurface({ kind: 'loft', sections })
    assert.equal(info.kind, 'loft')
    assert.ok(info.area > 0)
    assert.equal(info.faceCount, 4)
    boundsNear(info.bounds, { min: [0, 0, 0], max: [4, 2, 3] })
    console.log(`[surface] loft: area=${info.area} faces=${info.faceCount}`)

    const tessellated = await kernel.tessellateGeoSurface(info.surfaceId)
    assert.equal(tessellated.faceCount, 4)
    assert.ok(tessellated.mesh.indices.length > 0)
    assert.deepEqual(validateMesh(tessellated.mesh, 4), [])

    assert.equal(await disposeSurface(info.surfaceId), true)
  })

  test('sweep 2×1 截面沿 +Z 5：面积 34、6 面、bounds 2×1×5', async () => {
    const info = await createSurface({
      kind: 'sweep',
      profile: SWEEP_PROFILE,
      path: [
        [0, 0, 0],
        [0, 0, 5],
      ],
    })
    assert.equal(info.kind, 'sweep')
    // 端盖 2×(2×1) = 4；侧面 2×(2+1)×5 = 30；合计 34。
    near(info.area, 34)
    assert.equal(info.faceCount, 6)
    boundsNear(info.bounds, { min: [-1, -0.5, 0], max: [1, 0.5, 5] })
    console.log(`[surface] sweep: area=${info.area} faces=${info.faceCount}`)

    const tessellated = await kernel.tessellateGeoSurface(info.surfaceId)
    assert.equal(tessellated.faceCount, 6)
    assert.ok(tessellated.mesh.indices.length / 3 >= 12)
    assert.deepEqual(validateMesh(tessellated.mesh, 6), [])

    assert.equal(await disposeSurface(info.surfaceId), true)
  })

  test('patch 4×2 方形边界：面积 8、faceCount 1、bounds 4×2（网格化后取盒）', async () => {
    const info = await createSurface({ kind: 'patch', boundaries: PATCH_BOUNDARIES })
    assert.equal(info.kind, 'patch')
    near(info.area, 8, 1e-6)
    assert.equal(info.faceCount, 1)
    // 填充面的底层 B-spline 控制点盒会外扩（spike 实测最大 4.2/2.1），
    // 实现在生 info 前先网格化，所以这里应回到边界盒。
    boundsNear(info.bounds, { min: [0, 0, 0], max: [4, 2, 0] }, 1e-6)

    const tessellated = await kernel.tessellateGeoSurface(info.surfaceId)
    assert.equal(tessellated.faceCount, 1)
    assert.ok(tessellated.mesh.indices.length / 3 >= 2)
    assert.deepEqual(validateMesh(tessellated.mesh, 1), [])
    console.log(
      `[surface] patch: area=${info.area} faces=${info.faceCount} ` +
        `triangles=${tessellated.mesh.indices.length / 3}`,
    )

    assert.equal(await disposeSurface(info.surfaceId), true)
  })

  test('dispose 幂等；释放后 tessellate 报 solid-body-not-found 且 worker 可用', async () => {
    const info = await createSurface({ kind: 'planar', points: RECT })
    assert.equal(await disposeSurface(info.surfaceId), true)
    assert.equal(await kernel.disposeGeoSurface(info.surfaceId), false)
    await assert.rejects(
      () => kernel.tessellateGeoSurface(info.surfaceId),
      surfaceNotFound(info.surfaceId),
    )

    // 同一个 worker 仍可继续建曲面，且 id 递增。
    const again = await createSurface({ kind: 'planar', points: RECT })
    assert.notEqual(again.surfaceId, info.surfaceId)
    assert.equal(await disposeSurface(again.surfaceId), true)
  })

  test('命名空间隔离：bodyId / shapeId 传进曲面操作得到 solid-body-not-found', async () => {
    const body = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    aliveBodies.add(body.bodyId)
    const shape = await kernel.createGeoShape({ kind: 'vertex', point: [0, 0, 0] })
    aliveShapes.add(shape.shapeId)

    await assert.rejects(
      () => kernel.tessellateGeoSurface(body.bodyId),
      (error: unknown) =>
        isSolidKernelError(error) &&
        error.code === 'solid-body-not-found' &&
        error.message.includes(body.bodyId),
    )
    await assert.rejects(
      () => kernel.tessellateGeoSurface(shape.shapeId),
      (error: unknown) =>
        isSolidKernelError(error) &&
        error.code === 'solid-body-not-found' &&
        error.message.includes(shape.shapeId),
    )
    assert.equal(await kernel.disposeGeoSurface(shape.shapeId), false)

    assert.equal(await kernel.dispose(body.bodyId), true)
    aliveBodies.delete(body.bodyId)
    assert.equal(await kernel.disposeGeoShape(shape.shapeId), true)
    aliveShapes.delete(shape.shapeId)
  })

  test('畸形 spec 一律 solid-invalid-parameter（field 精确），且 worker 不崩溃', async () => {
    const cases: readonly { readonly spec: unknown; readonly field: string }[] = [
      {
        spec: {
          kind: 'planar',
          points: [
            [0, 0, 0],
            [Number.NaN, 0, 0],
            [1, 1, 0],
          ],
        },
        field: 'spec.points[1][0]',
      },
      { spec: { kind: 'extrude', profile: RECT, vector: [0, 0, 0] }, field: 'spec.vector' },
      {
        spec: {
          kind: 'revolve',
          profile: REVOLVE_PROFILE,
          axisOrigin: [0, 0, 0],
          axisDirection: [0, 0, 0],
          angle: Math.PI,
        },
        field: 'spec.axisDirection',
      },
      {
        spec: {
          kind: 'revolve',
          profile: REVOLVE_PROFILE,
          axisOrigin: [0, 0, 0],
          axisDirection: [0, 0, 1],
          angle: 0,
        },
        field: 'spec.angle',
      },
      {
        spec: { kind: 'loft', sections: [RECT, RECT.slice(0, 3)] },
        field: 'spec.sections[1]',
      },
      {
        spec: {
          kind: 'sweep',
          profile: RECT,
          path: [
            [0, 0, 0],
            [0, 0, 0],
          ],
        },
        field: 'spec.path[1]',
      },
      {
        spec: {
          kind: 'patch',
          boundaries: [
            [
              [0, 0, 0],
              [4, 0, 0],
            ],
          ],
        },
        field: 'spec.boundaries',
      },
      { spec: { kind: 'surface', points: RECT }, field: 'spec.kind' },
    ]
    for (const { spec, field } of cases) {
      await assert.rejects(
        () => kernel.createGeoSurface(spec as GeoSurfaceSpec),
        invalidParameter(field),
      )
    }

    // worker 仍能服务：status 与新建曲面都成功。
    const status = await kernel.status()
    assert.equal(status.wasmBytes > 60 * 1024 * 1024, true)
    const recovered = await createSurface({ kind: 'planar', points: RECT })
    near(recovered.area, 8)
    await disposeSurface(recovered.surfaceId)
  })

  test('网格化参数非法时报 400；曲面 LOD 不会退化成空网格', async () => {
    const info = await createSurface({ kind: 'extrude', profile: RECT, vector: [0, 0, 2] })
    await assert.rejects(
      () => kernel.tessellateGeoSurface(info.surfaceId, { chord: 0 }),
      invalidParameter('chord'),
    )
    await assert.rejects(
      () =>
        kernel.tessellateGeoSurface(info.surfaceId, {
          lod: 'ultra' as unknown as 'fine',
        }),
      invalidParameter('lod'),
    )
    const fine = await kernel.tessellateGeoSurface(info.surfaceId, { lod: 'fine' })
    assert.equal(fine.faceCount, 6)
    assert.ok(fine.mesh.indices.length > 0)
    assert.deepEqual(validateMesh(fine.mesh, fine.faceCount), [])
    await disposeSurface(info.surfaceId)
  })
})
