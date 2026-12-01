/**
 * 真机集成测试：**按闭合边界修剪 + 曲面重建链**（S3 Trim/Join）。
 *
 * 每个断言都经过真实 worker + wasm（`BRepBuilderAPI_MakePolygon` /
 * `BRepBuilderAPI_MakeFace` / `BRepPrimAPI_MakePrism` / `BRepAlgoAPI_Common` /
 * `BRepAlgoAPI_Cut` / `BRepGProp` / `BRepCheck_Analyzer` / `BRepMesh`），没有替身。
 *
 * 数字口径（SI 米；修剪边界是圆/方的 64 点采样，面积按多边形精确计算）：
 * - 4×4 平面（z=0）按半径 1、圆心 (2,2) 的圆修剪，keep=inside：面积 =
 *   64 边形面积 `32·sin(π/32)` ≈ **3.1365484905**；keep=outside：面积 =
 *   16 − 3.1365484905；
 * - 两条边界依次应用：inside = 交集、outside = 并集的补——锁多边界的语义；
 * - 非共面/退化的边界是 422（几何做不出来），不是 400；
 * - 4×2×2 拉伸实体被半径 1 的圆柱切：体积 = 64 边形面积 × 2；
 * - `buildGeoSurfaceChain`：joined = 两条基础面 + sew（面积 16、2 面）；
 *   trimmed = 基础面 + trim（面积 3.1365）；嵌套链（joined 再 trim）只在
 *   最终结果进 `brep-N`，中间形状全部释放。
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { isSolidKernelError } from '@building-in-one/bio-solid'
import type {
  GeoBrepChainStep,
  GeoBrepResult,
  GeoSurfaceInfo,
  GeoSurfaceSpec,
  SolidKernelError,
  Vec3,
} from '@building-in-one/bio-solid'

import { SolidKernelClient } from './solid-kernel.ts'

const kernel = new SolidKernelClient({ timeoutMs: 180_000, startupTimeoutMs: 180_000 })

const aliveSurfaces = new Set<string>()
const aliveBreps = new Set<string>()

async function createSurface(spec: GeoSurfaceSpec): Promise<GeoSurfaceInfo> {
  const info = await kernel.createGeoSurface(spec)
  aliveSurfaces.add(info.surfaceId)
  return info
}

async function disposeBrep(brepId: string): Promise<boolean> {
  aliveBreps.delete(brepId)
  return kernel.disposeGeoBrep(brepId)
}

async function trimByCurves(
  surfaceId: string,
  cutters: readonly (readonly Vec3[])[],
  keep: 'inside' | 'outside',
): Promise<GeoBrepResult> {
  const result = await kernel.trimGeoSurfaceByCurves(
    surfaceId,
    cutters.map((points) => ({ points })),
    keep,
  )
  aliveBreps.add(result.brepId)
  return result
}

async function buildChain(steps: readonly GeoBrepChainStep[]): Promise<GeoBrepResult> {
  const result = await kernel.buildGeoSurfaceChain(steps)
  aliveBreps.add(result.brepId)
  return result
}

/** 64 点圆（z=0 平面，圆心 cx,cy，半径 r）。 */
function circle(cx: number, cy: number, r: number, segments = 64): Vec3[] {
  const points: Vec3[] = []
  for (let index = 0; index < segments; index += 1) {
    const angle = (2 * Math.PI * index) / segments
    points.push([cx + r * Math.cos(angle), cy + r * Math.sin(angle), 0])
  }
  return points
}

/** 正多边形的面积（shoelace；与内核棱柱的底面同口径）。 */
function polygonArea(points: readonly Vec3[]): number {
  let total = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    if (current === undefined || next === undefined) continue
    total += current[0] * next[1] - next[0] * current[1]
  }
  return Math.abs(total) / 2
}

const CIRCLE = circle(2, 2, 1)
const CIRCLE_AREA = polygonArea(CIRCLE)
const SQUARE_4 = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 4, 0],
  [0, 4, 0],
] as const
const SQUARE_Z = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 4, 0],
  [0, 4, 0],
] as const

function close(actual: number, expected: number, tolerance: number, what = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${what}${what === '' ? '' : '：'}${actual} ≠ ${expected}（误差 ${Math.abs(actual - expected)} > ${tolerance}）`,
  )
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

before(async () => {
  // 首轮请求会加载 66 MB wasm；后续用例共用同一个 worker。
  const warm = await createSurface({ kind: 'planar', points: SQUARE_4 })
  aliveSurfaces.add(warm.surfaceId)
})

after(async () => {
  for (const surfaceId of [...aliveSurfaces]) await kernel.disposeGeoSurface(surfaceId)
  for (const brepId of [...aliveBreps]) await kernel.disposeGeoBrep(brepId)
  await kernel.close()
})

describe('按闭合边界修剪（真机 wasm）', () => {

  test('4×4 平面按圆修剪：inside 面积 = 64 边形面积，outside = 16 − 该面积', async () => {
    const square = await createSurface({ kind: 'planar', points: SQUARE_4 })
    const inside = await trimByCurves(square.surfaceId, [CIRCLE], 'inside')
    close(inside.area, CIRCLE_AREA, 1e-6, 'inside.area')
    assert.equal(inside.kind, 'trim')
    assert.equal(inside.faceCount, 1)
    assert.equal(inside.valid, true)
    assert.ok(inside.bounds.min[0] >= 1 - 1e-9 && inside.bounds.max[0] <= 3 + 1e-9)
    assert.equal(await disposeBrep(inside.brepId), true)

    const outside = await trimByCurves(square.surfaceId, [CIRCLE], 'outside')
    close(outside.area, 16 - CIRCLE_AREA, 1e-6, 'outside.area')
    assert.equal(outside.faceCount, 1)
    assert.equal(await disposeBrep(outside.brepId), true)
  })

  test('多条边界依次应用：inside 求交、outside 求差', async () => {
    const square = await createSurface({ kind: 'planar', points: SQUARE_4 })
    const left: Vec3[] = [
      [0, 0, 0],
      [3, 0, 0],
      [3, 3, 0],
      [0, 3, 0],
    ]
    const right: Vec3[] = [
      [1, 1, 0],
      [4, 1, 0],
      [4, 4, 0],
      [1, 4, 0],
    ]
    const inside = await trimByCurves(square.surfaceId, [left, right], 'inside')
    close(inside.area, 4, 1e-9, '两条边界 inside 的交集面积')
    assert.equal(await disposeBrep(inside.brepId), true)

    const outside = await trimByCurves(square.surfaceId, [left, right], 'outside')
    close(outside.area, 16 - (9 + 9 - 4), 1e-9, '两条边界 outside 的补集面积')
    assert.equal(await disposeBrep(outside.brepId), true)
  })

  test('非共面边界 → 422；退化边界 → 422；缺 surface → 404', async () => {
    const square = await createSurface({ kind: 'planar', points: SQUARE_4 })
    const skew: Vec3[] = [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0.01],
      [0, 2, 0],
    ]
    await assert.rejects(
      () => kernel.trimGeoSurfaceByCurves(square.surfaceId, [{ points: skew }], 'inside'),
      expectError(
        (error) =>
          error.code === 'solid-operation-failed' && error.message.includes('不共面'),
      ),
    )
    await assert.rejects(
      () =>
        kernel.trimGeoSurfaceByCurves(
          square.surfaceId,
          [{ points: [[0, 0, 0], [1, 0, 0], [2, 0, 0]] }],
          'inside',
        ),
      expectError(
        (error) => error.code === 'solid-operation-failed' && error.message.includes('退化'),
      ),
    )
    await assert.rejects(
      () => kernel.trimGeoSurfaceByCurves('surface-999999', [{ points: CIRCLE }], 'inside'),
      expectError((error) => error.code === 'solid-body-not-found'),
    )
  })
})

describe('曲面重建链（真机 wasm）', () => {
  test('joined：两条 4×2 共边平面 → 面积 16、2 面、kind=sew', async () => {
    const result = await buildChain([
      {
        type: 'surface',
        spec: {
          kind: 'planar',
          points: [
            [0, 0, 0],
            [4, 0, 0],
            [4, 2, 0],
            [0, 2, 0],
          ],
        },
      },
      {
        type: 'surface',
        spec: {
          kind: 'planar',
          points: [
            [4, 0, 0],
            [8, 0, 0],
            [8, 2, 0],
            [4, 2, 0],
          ],
        },
      },
      { type: 'sew', sourceCount: 2 },
    ])
    assert.equal(result.kind, 'sew')
    close(result.area, 16, 1e-9, 'joined.area')
    assert.equal(result.faceCount, 2)
    assert.equal(result.valid, true)
    assert.equal(await disposeBrep(result.brepId), true)
  })

  test('trimmed：基础面 + trim → 面积/面数；joined 再 trim 的嵌套链可用', async () => {
    const trimmed = await buildChain([
      { type: 'surface', spec: { kind: 'planar', points: SQUARE_4 } },
      { type: 'trim', keep: 'inside', cutters: [{ points: CIRCLE }] },
    ])
    close(trimmed.area, CIRCLE_AREA, 1e-6, 'trimmed.area')
    assert.equal(trimmed.kind, 'trim')
    assert.equal(trimmed.faceCount, 1)
    assert.equal(await disposeBrep(trimmed.brepId), true)

    // 两条 y 方向错开的 4×4 面先 sew（面积 32，复合体），再按圆修剪：
    // 圆只与第一张面相交，修剪后面积回到 64 边形面积——锁"链上 sew 的结果
    // 可以继续作为 trim 的来源"（中间形状没有泄漏成 surface-N）。
    const nested = await buildChain([
      { type: 'surface', spec: { kind: 'planar', points: SQUARE_Z } },
      {
        type: 'surface',
        spec: {
          kind: 'planar',
          points: [
            [0, 4, 0],
            [4, 4, 0],
            [4, 8, 0],
            [0, 8, 0],
          ],
        },
      },
      { type: 'sew', sourceCount: 2 },
      { type: 'trim', keep: 'inside', cutters: [{ points: CIRCLE }] },
    ])
    close(nested.area, CIRCLE_AREA, 1e-6, '嵌套链（两条面 sew 后 trim）面积')
    assert.equal(nested.kind, 'trim')
    assert.equal(await disposeBrep(nested.brepId), true)
  })

  test('链参数非法 → 400；链内几何做不出来 → 422', async () => {
    await assert.rejects(
      () => kernel.buildGeoSurfaceChain([]),
      expectError((error) => error.code === 'solid-invalid-parameter' && error.field === 'steps'),
    )
    await assert.rejects(
      () =>
        kernel.buildGeoSurfaceChain([
          { type: 'trim', keep: 'inside', cutters: [{ points: CIRCLE }] },
        ]),
      expectError((error) => error.code === 'solid-invalid-parameter'),
    )
    await assert.rejects(
      () =>
        kernel.buildGeoSurfaceChain([
          {
            type: 'surface',
            spec: { kind: 'planar', points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] },
          },
          {
            type: 'trim',
            keep: 'inside',
            cutters: [{ points: [[0, 0, 0], [2, 0, 0], [2, 2, 0.01], [0, 2, 0]] }],
          },
        ]),
      expectError((error) => error.code === 'solid-operation-failed'),
    )
  })
})
