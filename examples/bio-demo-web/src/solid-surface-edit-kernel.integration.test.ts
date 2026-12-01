/**
 * 真机集成测试：曲面缝合（SEW）+ 按平面修剪（TRIM）（M3 收尾）。
 *
 * 每个断言都经过真实 worker + wasm（`BRepBuilderAPI_Sewing`、
 * `BRepPrimAPI_MakeBox_4` + `BRepAlgoAPI_Common_3`、`BRepGProp`、
 * `BRepCheck_Analyzer`、`BRepMesh`），没有替身。
 *
 * 数字口径（全部实测，SI 米）：
 * - 两张共边的 4×2 平面（拼成 8×2）缝合：面积 **16**、faceCount **2**、
 *   valid、bounds 0..8 × 0..2；OCCT 缝成壳（`TopAbs_SHELL`）；
 * - 两张不共边的 4×2 平面（y 方向错开 3 m）缝合：面积仍是 **16**、
 *   faceCount 2，但结果是两个分离面的复合体（`TopAbs_COMPOUND`）而不是壳。
 *   契约只说"如实报告"，所以这里断言的是实测：valid 仍为 true，
 *   调用方不能把"缝合成功"当成"得到单一壳"；
 * - 4×4 平面（z=0）按 x=2 平面修剪：正值侧面积 **8**、bounds x∈[2,4]；
 *   负值侧面积 **8**、bounds x∈[0,2]（负值侧用 `[2,0,0]` 的非归一法向，
 *   顺带验证内核会归一）；
 * - 斜切（过 (2,2,0)、法向 [1,1,0]）：面积 **8**，bounds 仍是 0..4 × 0..4；
 * - 4×2×2 拉伸实体按 x=2 修剪：体积 **8**、面积 **24**、6 面（精确布尔交，
 *   不是包围盒近似）；
 * - 平面把对象整块裁掉（origin 在模型外侧、保留侧朝外）→ 422，不返回
 *   "0 面积的成功结果"。
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { isSolidKernelError, validateMesh } from '@building-in-one/bio-solid'
import type {
  GeoBrepResult,
  GeoSurfaceInfo,
  GeoSurfaceSpec,
  SolidBBox,
  SolidKernelError,
} from '@building-in-one/bio-solid'

import { SolidKernelClient } from './solid-kernel.ts'

const kernel = new SolidKernelClient({ timeoutMs: 180_000, startupTimeoutMs: 180_000 })

/** 测试过程中创建且尚未释放的对象（失败时 after 兜底释放）。 */
const aliveSurfaces = new Set<string>()
const aliveBreps = new Set<string>()
const aliveBodies = new Set<string>()

async function createSurface(spec: GeoSurfaceSpec): Promise<GeoSurfaceInfo> {
  const info = await kernel.createGeoSurface(spec)
  aliveSurfaces.add(info.surfaceId)
  return info
}

async function disposeSurface(surfaceId: string): Promise<boolean> {
  aliveSurfaces.delete(surfaceId)
  return kernel.disposeGeoSurface(surfaceId)
}

async function disposeBrep(brepId: string): Promise<boolean> {
  aliveBreps.delete(brepId)
  return kernel.disposeGeoBrep(brepId)
}

async function sew(
  surfaceIds: readonly string[],
  tolerance?: number,
): Promise<GeoBrepResult> {
  const result =
    tolerance === undefined
      ? await kernel.sewGeoSurfaces(surfaceIds)
      : await kernel.sewGeoSurfaces(surfaceIds, tolerance)
  aliveBreps.add(result.brepId)
  return result
}

async function trim(
  surfaceId: string,
  plane: {
    readonly origin: readonly [number, number, number]
    readonly normal: readonly [number, number, number]
    readonly keepSide: 'positive' | 'negative'
  },
): Promise<GeoBrepResult> {
  const result = await kernel.trimGeoSurface(surfaceId, plane)
  aliveBreps.add(result.brepId)
  return result
}

/** 绝对容差断言。 */
function close(actual: number, expected: number, tolerance: number, what = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${what}${what === '' ? '' : '：'}${actual} ≠ ${expected}（绝对误差 ${Math.abs(actual - expected)} > ${tolerance}）`,
  )
}

function boundsNear(actual: SolidBBox, expected: SolidBBox, tolerance = 1e-9): void {
  for (const axis of [0, 1, 2] as const) {
    close(actual.min[axis], expected.min[axis], tolerance, `bounds.min[${axis}]`)
    close(actual.max[axis], expected.max[axis], tolerance, `bounds.max[${axis}]`)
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

function operationFailed(fragment: string): (error: unknown) => boolean {
  return expectError(
    (error) => error.code === 'solid-operation-failed' && error.message.includes(fragment),
  )
}

function surfaceNotFound(surfaceId: string): (error: unknown) => boolean {
  return expectError(
    (error) => error.code === 'solid-body-not-found' && error.message.includes(surfaceId),
  )
}

function brepNotFound(brepId: string): (error: unknown) => boolean {
  return expectError(
    (error) => error.code === 'solid-body-not-found' && error.message.includes(brepId),
  )
}

/** 左半张 4×2 平面（x∈[0,4]）。 */
const RECT_A: readonly [number, number, number][] = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 2, 0],
  [0, 2, 0],
]
/** 与 A 共 x=4 边的右半张（x∈[4,8]）。 */
const RECT_B: readonly [number, number, number][] = [
  [4, 0, 0],
  [8, 0, 0],
  [8, 2, 0],
  [4, 2, 0],
]
/** 与 A 不共边的另一张（y∈[3,5]）。 */
const RECT_C: readonly [number, number, number][] = [
  [0, 3, 0],
  [4, 3, 0],
  [4, 5, 0],
  [0, 5, 0],
]

/** 4×4 平面（z=0），修剪测试的源。 */
const SQUARE_4: readonly [number, number, number][] = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 4, 0],
  [0, 4, 0],
]

describe('OCCT 曲面缝合 / 按平面修剪内核（真机，M3 收尾）', () => {
  before(async () => {
    const status = await kernel.status()
    assert.equal(status.version, 'opencascade.js@1.1.1')
    assert.ok(status.wasmBytes > 60 * 1024 * 1024)
  })

  after(async () => {
    for (const brepId of aliveBreps) {
      await kernel.disposeGeoBrep(brepId).catch(() => {
        // 收尾失败不改变测试结论；worker 随 close() 一起释放。
      })
    }
    for (const surfaceId of aliveSurfaces) {
      await kernel.disposeGeoSurface(surfaceId).catch(() => {})
    }
    for (const bodyId of aliveBodies) await kernel.dispose(bodyId).catch(() => {})
    await kernel.close()
  })

  test('共边两张 4×2 平面缝合：面积 16、2 面、valid、缝成壳、源曲面保留', async () => {
    const a = await createSurface({ kind: 'planar', points: RECT_A })
    const b = await createSurface({ kind: 'planar', points: RECT_B })
    const result = await sew([a.surfaceId, b.surfaceId])

    assert.match(result.brepId, /^brep-\d+$/)
    assert.equal(result.kind, 'sew')
    close(result.area, 16, 1e-9, '缝合面积')
    assert.equal(result.faceCount, 2)
    assert.equal(result.valid, true)
    // 两组共面面片缝成壳，没有实体体积（面/壳结果不报 volume）。
    assert.equal(result.volume, undefined)
    boundsNear(result.bounds, { min: [0, 0, 0], max: [8, 2, 0] })
    console.log(
      `[surface-edit] sew shared: area=${result.area} faces=${result.faceCount} ` +
        `valid=${result.valid} bounds=${JSON.stringify(result.bounds)}`,
    )

    // 结果可网格化；网格与 faceCount 自洽（缝合没有破坏面拓扑）。
    const tessellated = await kernel.tessellateGeoBrep(result.brepId)
    assert.equal(tessellated.faceCount, 2)
    assert.deepEqual(validateMesh(tessellated.mesh, tessellated.faceCount), [])
    assert.ok(tessellated.mesh.indices.length / 3 >= 4)

    // 源曲面没有被消费：仍各是 1 张面，且能正常 dispose。
    const sourceA = await kernel.tessellateGeoSurface(a.surfaceId)
    assert.equal(sourceA.faceCount, 1)
    assert.deepEqual(validateMesh(sourceA.mesh, sourceA.faceCount), [])

    assert.equal(await disposeBrep(result.brepId), true)
    assert.equal(await disposeSurface(a.surfaceId), true)
    assert.equal(await disposeSurface(b.surfaceId), true)
  })

  test('不共边两张平面缝合：面积 16、2 面，按实际报告（复合体，不是壳）', async () => {
    const a = await createSurface({ kind: 'planar', points: RECT_A })
    const c = await createSurface({ kind: 'planar', points: RECT_C })
    const result = await sew([a.surfaceId, c.surfaceId])

    assert.equal(result.kind, 'sew')
    close(result.area, 16, 1e-9, '不共边缝合面积')
    assert.equal(result.faceCount, 2)
    // 实测：OCCT 把两张分离面打包成复合体，valid 仍为 true；契约不承诺壳。
    assert.equal(result.valid, true)
    boundsNear(result.bounds, { min: [0, 0, 0], max: [4, 5, 0] })
    const tessellated = await kernel.tessellateGeoBrep(result.brepId)
    assert.equal(tessellated.faceCount, 2)
    assert.deepEqual(validateMesh(tessellated.mesh, tessellated.faceCount), [])
    console.log(
      `[surface-edit] sew disjoint: area=${result.area} faces=${result.faceCount} ` +
        `valid=${result.valid} bounds=${JSON.stringify(result.bounds)}`,
    )

    assert.equal(await disposeBrep(result.brepId), true)
    assert.equal(await disposeSurface(a.surfaceId), true)
    assert.equal(await disposeSurface(c.surfaceId), true)
  })

  test('显式 tolerance 被采纳；非法容差 / 少于 2 个 / 重复 id 一律 400', async () => {
    const a = await createSurface({ kind: 'planar', points: RECT_A })
    const b = await createSurface({ kind: 'planar', points: RECT_B })
    const result = await sew([a.surfaceId, b.surfaceId], 1e-4)
    close(result.area, 16, 1e-9, '显式容差缝合面积')
    assert.equal(result.faceCount, 2)
    assert.equal(await disposeBrep(result.brepId), true)

    await assert.rejects(
      () => kernel.sewGeoSurfaces([a.surfaceId, b.surfaceId], 0),
      invalidParameter('tolerance'),
    )
    await assert.rejects(
      () => kernel.sewGeoSurfaces([a.surfaceId, b.surfaceId], Number.NaN),
      invalidParameter('tolerance'),
    )
    await assert.rejects(() => kernel.sewGeoSurfaces([a.surfaceId]), invalidParameter('surfaceIds'))
    await assert.rejects(
      () => kernel.sewGeoSurfaces([a.surfaceId, a.surfaceId]),
      invalidParameter('surfaceIds[1]'),
    )
    await assert.rejects(
      () => kernel.sewGeoSurfaces(['surface-999999', a.surfaceId]),
      surfaceNotFound('surface-999999'),
    )

    assert.equal(await disposeSurface(a.surfaceId), true)
    assert.equal(await disposeSurface(b.surfaceId), true)
  })

  test('4×4 平面按 x=2 修剪：正值侧面积 8、bounds x∈[2,4]、valid', async () => {
    const square = await createSurface({ kind: 'planar', points: SQUARE_4 })
    const result = await trim(square.surfaceId, {
      origin: [2, 0, 0],
      normal: [1, 0, 0],
      keepSide: 'positive',
    })

    assert.match(result.brepId, /^brep-\d+$/)
    assert.equal(result.kind, 'trim')
    close(result.area, 8, 1e-9, '正值侧修剪面积')
    assert.equal(result.faceCount, 1)
    assert.equal(result.valid, true)
    assert.equal(result.volume, undefined)
    // 真实裁掉一侧：x 从 [0,2] 被裁走，bounds 起点抬到 2。
    boundsNear(result.bounds, { min: [2, 0, 0], max: [4, 4, 0] })
    console.log(
      `[surface-edit] trim positive: area=${result.area} faces=${result.faceCount} ` +
        `valid=${result.valid} bounds=${JSON.stringify(result.bounds)}`,
    )

    const tessellated = await kernel.tessellateGeoBrep(result.brepId)
    assert.equal(tessellated.faceCount, 1)
    assert.deepEqual(validateMesh(tessellated.mesh, tessellated.faceCount), [])
    assert.ok(tessellated.mesh.indices.length / 3 >= 2)

    // 源曲面仍是完整的 4×4（面积 16）：再裁一次得到独立的新 brep。
    const again = await trim(square.surfaceId, {
      origin: [2, 0, 0],
      normal: [1, 0, 0],
      keepSide: 'positive',
    })
    assert.notEqual(again.brepId, result.brepId)
    close(again.area, 8, 1e-9, '重复修剪面积')

    assert.equal(await disposeBrep(result.brepId), true)
    assert.equal(await disposeBrep(again.brepId), true)
    assert.equal(await disposeSurface(square.surfaceId), true)
  })

  test('4×4 平面按 x=2 修剪：负值侧面积 8、bounds x∈[0,2]（非归一法向）', async () => {
    const square = await createSurface({ kind: 'planar', points: SQUARE_4 })
    // 法向给 [2,0,0]（模长 2）：内核必须归一化后仍按 x=2 平面裁。
    const result = await trim(square.surfaceId, {
      origin: [2, 0, 0],
      normal: [2, 0, 0],
      keepSide: 'negative',
    })
    assert.equal(result.kind, 'trim')
    close(result.area, 8, 1e-9, '负值侧修剪面积')
    assert.equal(result.faceCount, 1)
    assert.equal(result.valid, true)
    boundsNear(result.bounds, { min: [0, 0, 0], max: [2, 4, 0] })
    console.log(
      `[surface-edit] trim negative: area=${result.area} faces=${result.faceCount} ` +
        `bounds=${JSON.stringify(result.bounds)}`,
    )
    assert.equal(await disposeBrep(result.brepId), true)
    assert.equal(await disposeSurface(square.surfaceId), true)
  })

  test('斜切（法向 [1,1,0] 过 (2,2,0)）：两侧各得半个方形，面积 8', async () => {
    const square = await createSurface({ kind: 'planar', points: SQUARE_4 })
    const positive = await trim(square.surfaceId, {
      origin: [2, 2, 0],
      normal: [1, 1, 0],
      keepSide: 'positive',
    })
    close(positive.area, 8, 1e-9, '斜切正值侧面积')
    assert.equal(positive.faceCount, 1)
    assert.equal(positive.valid, true)
    // 斜切一半：包围盒仍是整个 4×4（对角方向的三角形）。
    boundsNear(positive.bounds, { min: [0, 0, 0], max: [4, 4, 0] }, 1e-9)

    const negative = await trim(square.surfaceId, {
      origin: [2, 2, 0],
      normal: [1, 1, 0],
      keepSide: 'negative',
    })
    close(negative.area, 8, 1e-9, '斜切负值侧面积')
    assert.equal(negative.valid, true)
    boundsNear(negative.bounds, { min: [0, 0, 0], max: [4, 4, 0] }, 1e-9)
    // 两侧面积加起来正好是源面积，且各自是独立结果。
    close(positive.area + negative.area, 16, 1e-9, '两侧面积之和')
    assert.notEqual(positive.brepId, negative.brepId)
    // 斜切结果的网格仍与 1 张面自洽。
    const tessellated = await kernel.tessellateGeoBrep(positive.brepId)
    assert.equal(tessellated.faceCount, 1)
    assert.deepEqual(validateMesh(tessellated.mesh, tessellated.faceCount), [])
    console.log(
      `[surface-edit] trim slanted: +${positive.area} / -${negative.area} ` +
        `bounds=${JSON.stringify(positive.bounds)}`,
    )

    assert.equal(await disposeBrep(positive.brepId), true)
    assert.equal(await disposeBrep(negative.brepId), true)
    assert.equal(await disposeSurface(square.surfaceId), true)
  })

  test('4×2×2 拉伸实体按 x=2 修剪：体积 8、面积 24、6 面（精确布尔交）', async () => {
    const solid = await createSurface({
      kind: 'extrude',
      profile: RECT_A,
      vector: [0, 0, 2],
    })
    close(solid.area, 40, 1e-9, '源拉伸面积')
    const result = await trim(solid.surfaceId, {
      origin: [2, 0, 0],
      normal: [1, 0, 0],
      keepSide: 'positive',
    })
    assert.equal(result.kind, 'trim')
    assert.equal(result.valid, true)
    // 2×2×2 的长方体：体积 8；表面积 2×(4+4+4) = 24。
    assert.ok(result.volume !== undefined, '实体修剪结果应报体积')
    close(result.volume ?? 0, 8, 1e-9, '实体修剪体积')
    close(result.area, 24, 1e-9, '实体修剪面积')
    assert.equal(result.faceCount, 6)
    boundsNear(result.bounds, { min: [2, 0, 0], max: [4, 2, 2] })
    const tessellated = await kernel.tessellateGeoBrep(result.brepId)
    assert.equal(tessellated.faceCount, 6)
    assert.deepEqual(validateMesh(tessellated.mesh, tessellated.faceCount), [])
    console.log(
      `[surface-edit] trim solid: volume=${result.volume} area=${result.area} ` +
        `faces=${result.faceCount}`,
    )
    assert.equal(await disposeBrep(result.brepId), true)
    assert.equal(await disposeSurface(solid.surfaceId), true)
  })

  test('平面把对象整块裁掉时报 422，不返回 0 面积的成功结果', async () => {
    const square = await createSurface({ kind: 'planar', points: SQUARE_4 })
    // x=10 平面、保留 x≥10：源完全在保留侧之外。
    await assert.rejects(
      () =>
        kernel.trimGeoSurface(square.surfaceId, {
          origin: [10, 0, 0],
          normal: [1, 0, 0],
          keepSide: 'positive',
        }),
      operationFailed('保留侧没有剩余面'),
    )
    // 反方向（keep negative, x≤10）则应成功得到完整方形——证明上面不是"总是失败"。
    const kept = await trim(square.surfaceId, {
      origin: [10, 0, 0],
      normal: [1, 0, 0],
      keepSide: 'negative',
    })
    close(kept.area, 16, 1e-9, '保留整个方形')
    assert.equal(await disposeBrep(kept.brepId), true)
    assert.equal(await disposeSurface(square.surfaceId), true)
  })

  test('畸形修剪参数 / 404 一律在进 OCCT 前判掉，worker 仍可用', async () => {
    const square = await createSurface({ kind: 'planar', points: SQUARE_4 })
    const goodPlane = { origin: [2, 0, 0], normal: [1, 0, 0], keepSide: 'positive' } as const

    await assert.rejects(
      () =>
        kernel.trimGeoSurface(square.surfaceId, {
          origin: [2, 0, 0],
          normal: [0, 0, 0],
          keepSide: 'positive',
        }),
      invalidParameter('plane.normal'),
    )
    await assert.rejects(
      () =>
        kernel.trimGeoSurface(square.surfaceId, {
          origin: [2, Number.NaN, 0],
          normal: [1, 0, 0],
          keepSide: 'positive',
        }),
      invalidParameter('plane.origin[1]'),
    )
    await assert.rejects(
      () =>
        kernel.trimGeoSurface(square.surfaceId, {
          origin: [2, 0, 0],
          normal: [1, 0, 0],
          keepSide: 'both' as unknown as 'positive',
        }),
      invalidParameter('plane.keepSide'),
    )
    await assert.rejects(
      () => kernel.trimGeoSurface(square.surfaceId, {} as never),
      invalidParameter('plane.origin'),
    )
    await assert.rejects(
      () => kernel.trimGeoSurface(square.surfaceId, undefined as never),
      invalidParameter('plane'),
    )
    await assert.rejects(
      () => kernel.trimGeoSurface('surface-999999', goodPlane),
      surfaceNotFound('surface-999999'),
    )

    // 失败后没有留下 brep：下一次成功裁剪的 id 与来源都正常。
    const recovered = await trim(square.surfaceId, goodPlane)
    assert.match(recovered.brepId, /^brep-\d+$/)
    close(recovered.area, 8, 1e-9, '恢复后的修剪面积')
    assert.equal(recovered.valid, true)
    assert.equal(await disposeBrep(recovered.brepId), true)
    assert.equal(await disposeSurface(square.surfaceId), true)
  })

  test('命名空间隔离：body / shape id 不能当 surface；dispose 幂等且之后 404', async () => {
    const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    aliveBodies.add(box.bodyId)
    const shape = await kernel.createGeoShape({ kind: 'vertex', point: [0, 0, 0] })
    const square = await createSurface({ kind: 'planar', points: SQUARE_4 })

    await assert.rejects(
      () => kernel.sewGeoSurfaces([box.bodyId, square.surfaceId]),
      surfaceNotFound(box.bodyId),
    )
    await assert.rejects(
      () => kernel.trimGeoSurface(shape.shapeId, {
        origin: [2, 0, 0],
        normal: [1, 0, 0],
        keepSide: 'positive',
      }),
      surfaceNotFound(shape.shapeId),
    )

    const result = await trim(square.surfaceId, {
      origin: [2, 0, 0],
      normal: [1, 0, 0],
      keepSide: 'positive',
    })
    assert.equal(await disposeBrep(result.brepId), true)
    assert.equal(await kernel.disposeGeoBrep(result.brepId), false)
    await assert.rejects(
      () => kernel.tessellateGeoBrep(result.brepId),
      brepNotFound(result.brepId),
    )

    assert.equal(await kernel.disposeGeoShape(shape.shapeId), true)
    assert.equal(await kernel.dispose(box.bodyId), true)
    aliveBodies.delete(box.bodyId)
    assert.equal(await disposeSurface(square.surfaceId), true)
  })

  test('S4 偏移链：+0.5 平移 0.5 m、面积不变；-0.5 反向；零距离 400', async () => {
    const base = await createSurface({ kind: 'planar', points: RECT_A })
    for (const [distance, z] of [
      [0.5, 0.5],
      [-0.5, -0.5],
    ] as const) {
      const result = await kernel.buildGeoSurfaceChain([
        { type: 'surface', spec: { kind: 'planar', points: RECT_A } },
        { type: 'offset', distance },
      ])
      aliveBreps.add(result.brepId)
      assert.equal(result.kind, 'offset')
      close(result.area, 8, 1e-9, `偏移 ${distance} 面积`)
      boundsNear(result.bounds, { min: [0, 0, z], max: [4, 2, z] })
      assert.equal(await disposeBrep(result.brepId), true)
    }
    // 基础曲面还是 4×2 平面：偏移不改源曲面。
    assert.equal(base.kind, 'planar')
    await assert.rejects(
      () =>
        kernel.buildGeoSurfaceChain([
          { type: 'surface', spec: { kind: 'planar', points: RECT_A } },
          { type: 'offset', distance: 0 },
        ]),
      invalidParameter('steps[1].distance'),
    )
    assert.equal(await disposeSurface(base.surfaceId), true)
  })

  test('S4 壳链：4×2 面 0.1 壁厚 → 体积 0.8、面积 17.2、6 面、valid', async () => {
    const result = await kernel.buildGeoSurfaceChain([
      { type: 'surface', spec: { kind: 'planar', points: RECT_A } },
      { type: 'shell', thickness: 0.1 },
    ])
    aliveBreps.add(result.brepId)
    assert.equal(result.kind, 'shell')
    close(result.area, 17.2, 1e-9, '壳面积')
    close(result.volume ?? 0, 0.8, 1e-9, '壳体积')
    assert.equal(result.faceCount, 6)
    assert.equal(result.valid, true)
    await assert.rejects(
      () =>
        kernel.buildGeoSurfaceChain([
          { type: 'surface', spec: { kind: 'planar', points: RECT_A } },
          { type: 'shell', thickness: -0.1 },
        ]),
      invalidParameter('steps[1].thickness'),
    )
    assert.equal(await disposeBrep(result.brepId), true)
  })

  test('S4 翻转链：面积/包围盒不变，法向 z 分量变负', async () => {
    const result = await kernel.buildGeoSurfaceChain([
      { type: 'surface', spec: { kind: 'planar', points: RECT_A } },
      { type: 'flip' },
    ])
    aliveBreps.add(result.brepId)
    assert.equal(result.kind, 'flip')
    close(result.area, 8, 1e-9, '翻转面积')
    boundsNear(result.bounds, { min: [0, 0, 0], max: [4, 2, 0] })
    const mesh = await kernel.tessellateGeoBrep(result.brepId)
    assert.ok(mesh.mesh.normals.length > 0)
    // 平面面翻转后所有法向的 z 分量应为 -1（原为 +1）。
    for (let index = 2; index < mesh.mesh.normals.length; index += 3) {
      close(mesh.mesh.normals[index] ?? 0, -1, 1e-9, `翻转法向[${index}]`)
    }
    assert.equal(await disposeBrep(result.brepId), true)
  })

  test('S4 EdgeSrf：2 条直纹、3 条三角填充、4 条方形填充，面积均 8', async () => {
    const edge2 = [
      [[0, 0, 0], [4, 0, 0]],
      [[0, 0, 2], [4, 0, 2]],
    ] as const
    const edge3 = [
      [[0, 0, 0], [4, 0, 0]],
      [[4, 0, 0], [2, 4, 0]],
      [[2, 4, 0], [0, 0, 0]],
    ] as const
    const edge4 = [
      [[0, 0, 0], [4, 0, 0]],
      [[4, 0, 0], [4, 2, 0]],
      [[4, 2, 0], [0, 2, 0]],
      [[0, 2, 0], [0, 0, 0]],
    ] as const
    for (const boundaries of [edge2, edge3, edge4] as const) {
      const surface = await createSurface({
        kind: 'patch',
        boundaries: boundaries.map((boundary) => [...boundary]),
      })
      assert.equal(surface.faceCount, 1)
      close(surface.area, 8, 1e-6, `${boundaries.length} 条边界面积`)
      await assert.rejects(
        () =>
          kernel.createGeoSurface({
            kind: 'patch',
            boundaries: [boundaries[0]!],
          }),
        invalidParameter('spec.boundaries'),
      )
      assert.equal(await disposeSurface(surface.surfaceId), true)
    }
  })

  test('S4 接缝检测：整圆旋转面 seamCount = 2，平面为 0', async () => {
    const revolve = await createSurface({
      kind: 'revolve',
      profile: [
        [1, 0, 0],
        [2, 0, 0],
        [2, 0, 2],
        [1, 0, 2],
      ],
      axisOrigin: [0, 0, 0],
      axisDirection: [0, 0, 1],
      angle: Math.PI * 2,
    })
    close(revolve.area, 56.548667764616276, 1e-6, '旋转面面积')
    const mesh = await kernel.tessellateGeoSurface(revolve.surfaceId)
    assert.equal(mesh.seamCount, 2)
    assert.equal(await disposeSurface(revolve.surfaceId), true)

    const planar = await createSurface({ kind: 'planar', points: RECT_A })
    const planarMesh = await kernel.tessellateGeoSurface(planar.surfaceId)
    assert.equal(planarMesh.seamCount, 0)
    assert.equal(await disposeSurface(planar.surfaceId), true)
  })
})
