/**
 * 真机集成测试：**多重曲面 B-Rep 快照/还原**（P259）。
 *
 * 每个断言都经过真实 worker + wasm（`BRepTools.Write_2/Read_2`、`BRepMesh`、
 * `BRepCheck_Analyzer`），没有替身。锁三件事：
 *
 *  1. 两张 4×4 平面 sew 成 brep-N 后，`captureGeoBrep` 给出非空 BRep 字节、
 *     2 张面、精确面积 32、显示网格与边拓扑；
 *  2. `restoreGeoBrep` 用同一份字节还原出的新 brep-N，面积/面数/valid 与捕获
 *     时一致（不是网格近似，而是精确 BREP 往返）；
 *  3. 单张基础曲面也能 capture（`captureGeoSurface`），面积 16、1 面。
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import type {
  GeoBrepChainStep,
  GeoBrepResult,
  GeoSurfaceInfo,
  GeoSurfaceSpec,
  Vec3,
} from '@building-in-one/bio-solid'

import { brepRestoreInput } from '@building-in-one/bio-solid'

import { SolidKernelClient } from './solid-kernel.ts'

const kernel = new SolidKernelClient({ timeoutMs: 180_000, startupTimeoutMs: 180_000 })
const surfaces = new Set<string>()
const breps = new Set<string>()

async function createSurface(spec: GeoSurfaceSpec): Promise<GeoSurfaceInfo> {
  const info = await kernel.createGeoSurface(spec)
  surfaces.add(info.surfaceId)
  return info
}

async function buildChain(steps: readonly GeoBrepChainStep[]): Promise<GeoBrepResult> {
  const result = await kernel.buildGeoSurfaceChain(steps)
  breps.add(result.brepId)
  return result
}

function square(x: number, y: number, size = 4): Vec3[] {
  return [
    [x, y, 0],
    [x + size, y, 0],
    [x + size, y + size, 0],
    [x, y + size, 0],
  ]
}

function close(actual: number, expected: number, tolerance: number, what: string): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${what}：${actual} ≠ ${expected}（误差 ${Math.abs(actual - expected)} > ${tolerance}）`,
  )
}

describe('polysurface BRep snapshot/restore（P259）', () => {
  before(async () => {
    const status = await kernel.status()
    assert.equal(status.version.length > 0, true)
  })

  after(async () => {
    await kernel.close()
  })

  test('两张共边平面：sew → capture → 2 面/面积 32/边拓扑', async () => {
    await createSurface({ kind: 'planar', points: square(0, 0) })
    await createSurface({ kind: 'planar', points: square(4, 0) })
    const joined = await buildChain([
      { type: 'surface', spec: { kind: 'planar', points: square(0, 0) } },
      { type: 'surface', spec: { kind: 'planar', points: square(4, 0) } },
      { type: 'sew', sourceCount: 2 },
    ])
    close(joined.area, 32, 1e-9, 'sew 结果面积')
    assert.equal(joined.faceCount, 2)

    const snapshot = await kernel.captureGeoBrep(joined.brepId)
    assert.equal(snapshot.data.length > 0, true, 'BRep 字节不能为空')
    assert.equal(snapshot.faceCount, 2, '快照面数 = 2')
    assert.equal(snapshot.edgeCount >= 6, true, `快照边数应 >= 6（当前 ${snapshot.edgeCount}）`)
    close(snapshot.area, 32, 1e-9, '快照面积')
    assert.equal(snapshot.topology.faceAreas.length, 2, '拓扑面面积 2 项')
    close(snapshot.topology.faceAreas[0] ?? 0, 16, 1e-9, '左面面积')
    close(snapshot.topology.faceAreas[1] ?? 0, 16, 1e-9, '右面面积')
    assert.equal(snapshot.topology.edges.length, snapshot.edgeCount, '拓扑边数 = BRep 边数')
    assert.equal(snapshot.mesh.positions.length > 0, true, '显示网格顶点')
    assert.equal(snapshot.mesh.indices.length > 0, true, '显示网格三角形')
    assert.equal(snapshot.valid, true, '快照 valid')
    assert.equal(snapshot.topology.solid, false, '两张开放面不是封闭实体')
    assert.deepEqual(snapshot.bounds.min.map((value) => Math.round(value * 1e9) / 1e9), [0, 0, 0])

    const restored = await kernel.restoreGeoBrep(brepRestoreInput(snapshot.codec, snapshot.data))
    breps.add(restored.brepId)
    close(restored.area, snapshot.area, 1e-9, '还原面积')
    assert.equal(restored.faceCount, snapshot.faceCount, '还原面数')
    assert.equal(restored.valid, true, '还原 valid')
    const restoredSnapshot = await kernel.captureGeoBrep(restored.brepId)
    close(restoredSnapshot.area, snapshot.area, 1e-9, '还原后再捕获面积')
    assert.equal(restoredSnapshot.faceCount, snapshot.faceCount)
  })

  test('P261 captureGeoBrepFace：逐面三角形计数 + 单面精确提取/还原', async () => {
    const joined = await buildChain([
      { type: 'surface', spec: { kind: 'planar', points: square(20, 0) } },
      { type: 'surface', spec: { kind: 'planar', points: square(24, 0) } },
      { type: 'sew', sourceCount: 2 },
    ])
    const snapshot = await kernel.captureGeoBrep(joined.brepId)
    // 逐面三角形计数必须铺满显示网格（客户端靠前缀和做面选择映射）。
    assert.equal(snapshot.topology.faceTriangleCounts.length, 2)
    const sum = snapshot.topology.faceTriangleCounts.reduce((total, count) => total + count, 0)
    assert.equal(
      sum,
      snapshot.mesh.indices.length / 3,
      '逐面 triangleCount 之和 = 显示网格三角形数',
    )

    const face = await kernel.captureGeoBrepFace(joined.brepId, 0)
    assert.equal(face.faceCount, 1, '提取结果 1 面')
    assert.equal(face.topology.faceAreas.length, 1)
    assert.equal(face.topology.faceTriangleCounts.length, 1)
    close(face.area, 16, 1e-9, '提取面面积')
    assert.equal(face.data.length > 0, true, '提取面 BRep 字节非空')
    assert.equal(face.valid, true, '提取面 valid')

    const restored = await kernel.restoreGeoBrep(brepRestoreInput(face.codec, face.data))
    breps.add(restored.brepId)
    close(restored.area, 16, 1e-9, '提取面还原面积')
    assert.equal(restored.faceCount, 1)

    // 越界面号是参数错误（400），不是内核崩溃。
    await assert.rejects(
      () => kernel.captureGeoBrepFace(joined.brepId, 9),
      (error: unknown) => {
        const code = (error as { code?: string }).code
        assert.equal(code, 'solid-invalid-parameter')
        return true
      },
    )
  })

  test('单张基础曲面 captureGeoSurface：1 面/面积 16', async () => {
    const planar = await createSurface({ kind: 'planar', points: square(10, 0) })
    const snapshot = await kernel.captureGeoSurface(planar.surfaceId)
    assert.equal(snapshot.faceCount, 1)
    close(snapshot.area, 16, 1e-9, '单面面积')
    assert.equal(snapshot.topology.faceAreas.length, 1)
    assert.equal(snapshot.data.length > 0, true)
    const restored = await kernel.restoreGeoBrep(brepRestoreInput(snapshot.codec, snapshot.data))
    breps.add(restored.brepId)
    close(restored.area, 16, 1e-9, '单面还原面积')
  })

  test('损坏的 BRep 字节被如实拒绝（422，message 指明数据损坏）', async () => {
    await assert.rejects(
      () => kernel.restoreGeoBrep(brepRestoreInput('occt-brep@1', new TextEncoder().encode('not a brep'))),
      (error: unknown) => {
        const failure = error as { code?: string; message?: string }
        assert.equal(failure.code, 'solid-import-failed')
        assert.match(String(failure.message), /数据损坏/)
        return true
      },
    )
  })

  test('codec 不匹配在读取字节之前就被拒绝（422，message 带双方 codec）', async () => {
    const planar = await createSurface({ kind: 'planar', points: square(30, 0) })
    const snapshot = await kernel.captureGeoSurface(planar.surfaceId)
    assert.equal(snapshot.codec, 'occt-brep@1')
    await assert.rejects(
      () => kernel.restoreGeoBrep(brepRestoreInput('geom-brep@1', snapshot.data)),
      (error: unknown) => {
        const failure = error as { code?: string; message?: string }
        assert.equal(failure.code, 'solid-import-failed')
        assert.match(String(failure.message), /geom-brep@1/)
        assert.match(String(failure.message), /occt-brep@1/)
        return true
      },
    )
  })
})
