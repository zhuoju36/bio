/**
 * 真机集成测试：B-rep 编辑内核（M4）——圆角/倒角/抽壳/偏移/加厚/截面。
 *
 * 每个断言都经过真实 worker + wasm（`BRepFilletAPI_MakeFillet/MakeChamfer`、
 * `BRepOffsetAPI_MakeThickSolid/MakeOffsetShape`、`BRepAlgoAPI_Section`、
 * `BRepGProp`、`BRepCheck_Analyzer`、`BRepMesh`），没有替身。
 *
 * 数字口径（全部实测，1 m 立方体）：
 * - fillet r=0.1：体积 **0.9755870138909416**、26 面；
 * - chamfer 0.1：体积 **0.9453333333333331**、26 面；
 * - shell 0.05 开一个面（faceId 0）：体积 **0.2305**、11 面；
 * - shell 0.05 不开面（封闭空腔）：体积 **0.271**、12 面（= 1 − 0.9³）；
 * - offset 0.1：体积 **1.6984365737320355**、26 面（圆角化外扩）；
 * - thicken 4×2 面 0.1：体积 **0.8**（4×2×0.1）、6 面；
 * - section 两个立方体（第二个平移 0.5）：交线 6 条、无面、bounds 0.5..1。
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { isSolidKernelError, validateMesh } from '@building-in-one/bio-solid'
import type {
  GeoBrepOp,
  GeoBrepResult,
  GeoShapeInfo,
  SolidBBox,
  SolidKernelError,
} from '@building-in-one/bio-solid'

import { SolidKernelClient } from './solid-kernel.ts'

const kernel = new SolidKernelClient({ timeoutMs: 180_000, startupTimeoutMs: 180_000 })

/** 测试过程中创建且尚未释放的对象（失败时 after 兜底释放）。 */
const aliveBreps = new Set<string>()
const aliveBodies = new Set<string>()
const aliveShapes = new Set<string>()

async function createBox(position?: readonly [number, number, number]): Promise<string> {
  const body = await kernel.create({
    kind: 'box',
    size: [1, 1, 1],
    ...(position === undefined ? {} : { position }),
  })
  aliveBodies.add(body.bodyId)
  return body.bodyId
}

async function apply(op: GeoBrepOp): Promise<GeoBrepResult> {
  const result = await kernel.applyGeoBrep(op)
  aliveBreps.add(result.brepId)
  return result
}

async function disposeBrep(brepId: string): Promise<boolean> {
  aliveBreps.delete(brepId)
  return kernel.disposeGeoBrep(brepId)
}

async function disposeBody(bodyId: string): Promise<boolean> {
  aliveBodies.delete(bodyId)
  return kernel.dispose(bodyId)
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

function brepNotFound(brepId: string): (error: unknown) => boolean {
  return expectError(
    (error) => error.code === 'solid-body-not-found' && error.message.includes(brepId),
  )
}

const RECT_4_BY_2: readonly [number, number, number][] = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 2, 0],
  [0, 2, 0],
]

describe('OCCT B-rep 编辑内核（真机，M4）', () => {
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
    for (const bodyId of aliveBodies) await kernel.dispose(bodyId).catch(() => {})
    for (const shapeId of aliveShapes) await kernel.disposeGeoShape(shapeId).catch(() => {})
    await kernel.close()
  })

  test('1 m 立方体 fillet 0.1：valid、体积 0.9756、26 面、源 body 不变', async () => {
    const bodyId = await createBox()
    const result = await apply({ kind: 'fillet', bodyId, radius: 0.1 })
    assert.match(result.brepId, /^brep-\d+$/)
    assert.equal(result.kind, 'fillet')
    assert.equal(result.valid, true)
    assert.ok(result.volume !== undefined, '圆角结果应报实体体积')
    // 0.1 m 圆角从 12 条棱与 8 个角各切掉一块，理论体积略小于 1。
    assert.ok((result.volume ?? 0) < 1, `体积 ${result.volume} 应小于 1`)
    assert.ok((result.volume ?? 0) > 0.9, `体积 ${result.volume} 应大于 0.9`)
    close(result.volume ?? 0, 0.9755870138909416, 1e-9, '圆角体积')
    // 6 个平面 + 12 个圆柱面 + 8 个角面 = 26。
    assert.ok(result.faceCount > 6, `faceCount=${result.faceCount} 应大于 6`)
    assert.equal(result.faceCount, 26)
    assert.ok(result.area > 0)
    boundsNear(result.bounds, { min: [0, 0, 0], max: [1, 1, 1] }, 1e-9)
    console.log(
      `[brep] fillet: volume=${result.volume} area=${result.area} faces=${result.faceCount}`,
    )

    // 结果可网格化；网格结构与 faceCount 自洽。
    const tessellated = await kernel.tessellateGeoBrep(result.brepId)
    assert.equal(tessellated.faceCount, result.faceCount)
    assert.ok(tessellated.mesh.indices.length > 0)
    assert.deepEqual(validateMesh(tessellated.mesh, tessellated.faceCount), [])

    // 编辑不修改源 body：仍是 6 个面的 1 m³ 立方体。
    const source = await kernel.tessellate(bodyId)
    assert.equal(source.faceCount, 6)
    assert.deepEqual(validateMesh(source.mesh, source.faceCount), [])

    assert.equal(await disposeBrep(result.brepId), true)
    assert.equal(await disposeBody(bodyId), true)
  })

  test('1 m 立方体 chamfer 0.1：valid、体积 0.9453、26 面', async () => {
    const bodyId = await createBox()
    const result = await apply({ kind: 'chamfer', bodyId, distance: 0.1 })
    assert.equal(result.kind, 'chamfer')
    assert.equal(result.valid, true)
    assert.ok((result.volume ?? 0) < 1)
    assert.ok((result.volume ?? 0) > 0.9)
    close(result.volume ?? 0, 0.9453333333333331, 1e-9, '倒角体积')
    assert.ok(result.faceCount > 6)
    assert.equal(result.faceCount, 26)
    boundsNear(result.bounds, { min: [0, 0, 0], max: [1, 1, 1] }, 1e-9)
    const tessellated = await kernel.tessellateGeoBrep(result.brepId)
    assert.equal(tessellated.faceCount, result.faceCount)
    assert.deepEqual(validateMesh(tessellated.mesh, tessellated.faceCount), [])
    console.log(
      `[brep] chamfer: volume=${result.volume} area=${result.area} faces=${result.faceCount}`,
    )
    assert.equal(await disposeBrep(result.brepId), true)
    assert.equal(await disposeBody(bodyId), true)
  })

  test('shell 0.05 开一个面：valid、体积 0.2305、11 面；不开面：封闭空腔 0.271', async () => {
    const bodyId = await createBox()
    const open = await apply({
      kind: 'shell',
      bodyId,
      thickness: 0.05,
      faceIds: [0],
    })
    assert.equal(open.kind, 'shell')
    assert.equal(open.valid, true)
    assert.ok((open.volume ?? 0) > 0 && (open.volume ?? 0) < 1)
    close(open.volume ?? 0, 0.2305, 1e-9, '开口抽壳体积')
    assert.equal(open.faceCount, 11)
    boundsNear(open.bounds, { min: [0, 0, 0], max: [1, 1, 1] }, 1e-9)
    const openMesh = await kernel.tessellateGeoBrep(open.brepId)
    assert.equal(openMesh.faceCount, open.faceCount)
    assert.deepEqual(validateMesh(openMesh.mesh, openMesh.faceCount), [])
    console.log(
      `[brep] shell open: volume=${open.volume} area=${open.area} faces=${open.faceCount}`,
    )

    const closed = await apply({ kind: 'shell', bodyId, thickness: 0.05 })
    assert.equal(closed.valid, true)
    // 封闭空腔 = 1 − 0.9³ = 0.271（内偏移 + 精确布尔差）。
    close(closed.volume ?? 0, 0.271, 1e-9, '封闭抽壳体积')
    assert.equal(closed.faceCount, 12)
    boundsNear(closed.bounds, { min: [0, 0, 0], max: [1, 1, 1] }, 1e-9)
    assert.notEqual(open.brepId, closed.brepId)
    console.log(
      `[brep] shell closed: volume=${closed.volume} area=${closed.area} faces=${closed.faceCount}`,
    )

    assert.equal(await disposeBrep(open.brepId), true)
    assert.equal(await disposeBrep(closed.brepId), true)
    assert.equal(await disposeBody(bodyId), true)
  })

  test('shell 失败路径明确：面不能抽壳（422）、faceId 越界（400）', async () => {
    const bodyId = await createBox()
    const face = await kernel.createGeoShape({ kind: 'face', points: RECT_4_BY_2 })
    aliveShapes.add(face.shapeId)

    await assert.rejects(
      () => kernel.applyGeoBrep({ kind: 'shell', bodyId: face.shapeId, thickness: 0.1 }),
      operationFailed('抽壳需要实体或壳体'),
    )
    await assert.rejects(
      () =>
        kernel.applyGeoBrep({
          kind: 'shell',
          bodyId,
          thickness: 0.05,
          faceIds: [99],
        }),
      invalidParameter('faceIds'),
    )
    // 失败后 worker 仍可用，且没有留下 brep。
    const status = await kernel.status()
    assert.equal(status.bodies, 1)

    assert.equal(await kernel.disposeGeoShape(face.shapeId), true)
    aliveShapes.delete(face.shapeId)
    assert.equal(await disposeBody(bodyId), true)
  })

  test('offset 0.1：外扩实体 valid、体积 1.6984、bounds -0.1..1.1', async () => {
    const bodyId = await createBox()
    const result = await apply({ kind: 'offset', bodyId, distance: 0.1 })
    assert.equal(result.kind, 'offset')
    assert.equal(result.valid, true)
    assert.ok((result.volume ?? 0) > 1, `体积 ${result.volume} 应大于原立方体`)
    close(result.volume ?? 0, 1.6984365737320355, 1e-9, '外扩体积')
    boundsNear(result.bounds, { min: [-0.1, -0.1, -0.1], max: [1.1, 1.1, 1.1] }, 1e-9)
    console.log(`[brep] offset: volume=${result.volume} faces=${result.faceCount}`)
    assert.equal(await disposeBrep(result.brepId), true)
    assert.equal(await disposeBody(bodyId), true)
  })

  test('thicken 4×2 面 0.1：体积 0.8、6 面、valid；源 face 保留', async () => {
    const face: GeoShapeInfo = await kernel.createGeoShape({
      kind: 'face',
      points: RECT_4_BY_2,
    })
    aliveShapes.add(face.shapeId)
    const result = await apply({ kind: 'thicken', bodyId: face.shapeId, thickness: 0.1 })
    assert.equal(result.kind, 'thicken')
    assert.equal(result.valid, true)
    // 4 m × 2 m × 0.1 m = 0.8 m³。
    assert.ok(result.volume !== undefined)
    close(result.volume ?? 0, 0.8, 1e-9, '加厚体积')
    assert.equal(result.faceCount, 6)
    assert.ok(result.area > 0)
    boundsNear(result.bounds, { min: [0, 0, -0.1], max: [4, 2, 0] }, 1e-9)
    const tessellated = await kernel.tessellateGeoBrep(result.brepId)
    assert.equal(tessellated.faceCount, 6)
    assert.deepEqual(validateMesh(tessellated.mesh, tessellated.faceCount), [])
    console.log(
      `[brep] thicken: volume=${result.volume} area=${result.area} faces=${result.faceCount}`,
    )

    // 源面仍在，且仍是 1 张面（加厚没有把它改成实体）。
    const source = await kernel.tessellateGeoShape(face.shapeId)
    assert.equal(source.faceCount, 1)
    assert.deepEqual(validateMesh(source.mesh, source.faceCount), [])

    // 实体 body 不能 thicken：明确 422，而不是返回奇怪结果。
    const bodyId = await createBox()
    await assert.rejects(
      () => kernel.applyGeoBrep({ kind: 'thicken', bodyId, thickness: 0.1 }),
      operationFailed('thicken 需要面/壳体'),
    )
    assert.equal(await disposeBody(bodyId), true)

    assert.equal(await disposeBrep(result.brepId), true)
    assert.equal(await kernel.disposeGeoShape(face.shapeId), true)
    aliveShapes.delete(face.shapeId)
  })

  test('section 两个相交立方体：非空（6 条交线）、valid；不相交时报 422', async () => {
    const a = await createBox()
    const b = await createBox([0.5, 0.5, 0.5])
    const result = await apply({ kind: 'section', bodyId: a, otherBodyId: b })
    assert.equal(result.kind, 'section')
    assert.equal(result.valid, true)
    // 两个实体的边界交出来的是交线，不是面：faceCount 0、area 0。
    assert.equal(result.faceCount, 0)
    assert.equal(result.area, 0)
    assert.ok(result.volume === undefined, '纯边截面不应报体积')
    boundsNear(result.bounds, { min: [0.5, 0.5, 0.5], max: [1, 1, 1] }, 1e-9)

    const tessellated = await kernel.tessellateGeoBrep(result.brepId)
    assert.equal(tessellated.faceCount, 0)
    assert.ok(tessellated.mesh.edges.length > 0, '截面结果必须至少有一条边')
    close(tessellated.mesh.edges.length, 6, 0, '截面边数')
    assert.deepEqual(validateMesh(tessellated.mesh, 0), [])
    console.log(
      `[brep] section: edges=${tessellated.mesh.edges.length} area=${result.area} ` +
        `bounds=${JSON.stringify(result.bounds)}`,
    )

    // 不相交：结果为空，必须报 422 而不是"成功但空"。
    const far = await createBox([3, 3, 3])
    await assert.rejects(
      () => kernel.applyGeoBrep({ kind: 'section', bodyId: a, otherBodyId: far }),
      operationFailed('没有相交结果'),
    )
    // 同一个 id 求交是参数错误（400）。
    await assert.rejects(
      () => kernel.applyGeoBrep({ kind: 'section', bodyId: a, otherBodyId: a }),
      invalidParameter('otherBodyId'),
    )

    assert.equal(await disposeBrep(result.brepId), true)
    assert.equal(await disposeBody(a), true)
    assert.equal(await disposeBody(b), true)
    assert.equal(await disposeBody(far), true)
  })

  test('dispose 幂等；释放后 tessellate 报 solid-body-not-found 且 worker 可用', async () => {
    const bodyId = await createBox()
    const result = await apply({ kind: 'fillet', bodyId, radius: 0.1 })
    assert.equal(await disposeBrep(result.brepId), true)
    assert.equal(await kernel.disposeGeoBrep(result.brepId), false)
    await assert.rejects(
      () => kernel.tessellateGeoBrep(result.brepId),
      brepNotFound(result.brepId),
    )

    // 新结果用新编号，不复用已释放的 brepId。
    const again = await apply({ kind: 'fillet', bodyId, radius: 0.1 })
    assert.notEqual(again.brepId, result.brepId)
    assert.match(again.brepId, /^brep-\d+$/)
    assert.equal(await disposeBrep(again.brepId), true)
    assert.equal(await disposeBody(bodyId), true)
  })

  test('畸形参数矩阵：全部 400 且 field 精确，worker 不崩溃', async () => {
    const bodyId = await createBox()
    const cases: readonly { readonly op: unknown; readonly field: string }[] = [
      { op: { kind: 'fuse', bodyId }, field: 'spec.kind' },
      { op: { kind: 'fillet', radius: 0.1 }, field: 'bodyId' },
      { op: { kind: 'fillet', bodyId: '', radius: 0.1 }, field: 'bodyId' },
      { op: { kind: 'fillet', bodyId, radius: 0 }, field: 'radius' },
      { op: { kind: 'fillet', bodyId, radius: Number.NaN }, field: 'radius' },
      { op: { kind: 'chamfer', bodyId, distance: -0.1 }, field: 'distance' },
      { op: { kind: 'shell', bodyId, thickness: 0 }, field: 'thickness' },
      {
        op: { kind: 'shell', bodyId, thickness: 0.05, faceIds: [1.5] },
        field: 'faceIds[0]',
      },
      {
        op: { kind: 'shell', bodyId, thickness: 0.05, faceIds: [0, 0] },
        field: 'faceIds[1]',
      },
      { op: { kind: 'offset', bodyId, distance: -0.1 }, field: 'distance' },
      { op: { kind: 'thicken', bodyId, thickness: Infinity }, field: 'thickness' },
      { op: { kind: 'section', bodyId }, field: 'otherBodyId' },
      { op: { kind: 'section', bodyId, otherBodyId: bodyId }, field: 'otherBodyId' },
      { op: 'fillet', field: 'spec' },
    ]
    for (const { op, field } of cases) {
      await assert.rejects(() => kernel.applyGeoBrep(op as GeoBrepOp), invalidParameter(field))
    }

    // 不存在的对象是 404；不存在的 brep 也是 404。
    await assert.rejects(
      () => kernel.applyGeoBrep({ kind: 'fillet', bodyId: 'body-999999', radius: 0.1 }),
      expectError(
        (error) =>
          error.code === 'solid-body-not-found' && error.message.includes('body-999999'),
      ),
    )
    await assert.rejects(() => kernel.tessellateGeoBrep('brep-999999'), brepNotFound('brep-999999'))
    // dispose 不存在时返回 false（幂等），不抛 404。
    assert.equal(await kernel.disposeGeoBrep('brep-999999'), false)

    // worker 仍能正常编辑与网格化。
    const recovered = await apply({ kind: 'fillet', bodyId, radius: 0.1 })
    assert.equal(recovered.valid, true)
    const tessellated = await kernel.tessellateGeoBrep(recovered.brepId)
    assert.deepEqual(validateMesh(tessellated.mesh, tessellated.faceCount), [])
    assert.equal(await disposeBrep(recovered.brepId), true)
    assert.equal(await disposeBody(bodyId), true)
  })
})
