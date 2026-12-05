/**
 * `bio-3dm-native` 的集成测试：真实 Python `rhino3dm` + 真实 3dm 文件。
 *
 * 为什么需要它：单测里的 sidecar 是 Node 假脚本，能覆盖协议分支，但覆盖不了
 * “Python 版 rhino3dm 到底把某种几何读成什么类型”（例如 `AddCircle` 写盘后
 * 读回来是 `NurbsCurve`，要靠 `TryGetCircle` 才还原）。这里用 venv 现场生成
 * 一个包含 point/line/polyline/arc/circle/mesh 的小 3dm，再走完整导入链路。
 *
 * 没有 `/tmp/bio-3dm-native-venv/bin/python` 或没装 rhino3dm 时**整组 skip**，
 * 不阻塞普通 CI（该 venv 是 `tools/rhino3dm-sidecar/README.md` 的开发约定）。
 *
 * 大文件（206 MiB / 1.73 GiB）不放进自动化测试：读取一次要 10 s/70 s，验收
 * 用 `BIO_3DM_NATIVE_FULL_TEST=1` 显式开启（见 README 的验收命令）。
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { evaluateNurbsCurve, findGeoObject } from '@building-in-one/bio-geo'
import type { Vec3 } from '@building-in-one/bio-geo'

import { import3dmFromPath } from './import.ts'
import { defaultSidecarPath } from './sidecar.ts'

const PYTHON = '/tmp/bio-3dm-native-venv/bin/python'

/** 探测 venv + rhino3dm + sidecar 是否齐备。 */
function detectEnvironment(): { available: boolean; reason: string } {
  if (!existsSync(PYTHON)) {
    return {
      available: false,
      reason: `没有 ${PYTHON}（先 python3 -m venv /tmp/bio-3dm-native-venv）`,
    }
  }
  try {
    execFileSync(PYTHON, ['-c', 'import rhino3dm'], { stdio: 'ignore', timeout: 15_000 })
  } catch {
    return {
      available: false,
      reason: `${PYTHON} 里没有 rhino3dm（先 pip install rhino3dm）`,
    }
  }
  const sidecar = defaultSidecarPath()
  if (!existsSync(sidecar)) {
    return { available: false, reason: `sidecar 脚本不存在：${sidecar}` }
  }
  return { available: true, reason: '' }
}

const environment = detectEnvironment()
const skip = environment.available ? false : environment.reason

/** rhino3dm 的 TryGetArc/TryGetCircle 会有 1e-16 级浮点噪声，按容差比较。 */
function assertCloseVec(actual: Vec3, expected: readonly [number, number, number]): void {
  for (const index of [0, 1, 2] as const) {
    assert.ok(
      Math.abs(actual[index] - expected[index]) < 1e-9,
      `第 ${index} 个分量不一致：${actual[index]} vs ${expected[index]}`,
    )
  }
}

/** 用 Python 现场造一个毫米单位、覆盖所有受支持几何的小 3dm。 */
function createFixture(path: string): void {
  const script = `
import rhino3dm as r
import sys

model = r.File3dm()
model.Settings.ModelUnitSystem = r.UnitSystem.Millimeters

layer = r.Layer()
layer.Name = "结构"
layer.Color = (255, 0, 0, 255)
model.Layers.Add(layer)
child = r.Layer()
child.Name = "梁"
child.ParentLayerId = layer.Id
model.Layers.Add(child)

# 1) 点：文件单位是 mm，导入后应换算成 (1,2,3) m。
model.Objects.AddPoint(r.Point3d(1000, 2000, 3000))
# 2) 直线（写在子图层上）。
attrs = r.ObjectAttributes()
attrs.LayerIndex = 1
model.Objects.AddLine(r.Point3d(0, 0, 0), r.Point3d(1000, 0, 0), attrs)
# 3) 折线。
model.Objects.AddPolyline(r.Polyline([
    r.Point3d(0, 0, 0), r.Point3d(1000, 0, 0), r.Point3d(1000, 1000, 0),
]))
# 4) 弧：AddArc 写盘后是 NurbsCurve，sidecar 用 TryGetArc 还原成三点弧。
model.Objects.AddArc(r.Arc(r.Point3d(0, 0, 0), r.Point3d(1000, 1000, 0), r.Point3d(2000, 0, 0)))
# 5) 整圆：写盘后是 NurbsCurve，sidecar 用 TryGetCircle 还原成圆。
model.Objects.AddCircle(r.Circle(r.Point3d(0, 0, 0), 1000))
# 6) 网格：4 顶点 2 三角。
mesh = r.Mesh()
mesh.Vertices.Add(0, 0, 0)
mesh.Vertices.Add(1000, 0, 0)
mesh.Vertices.Add(1000, 1000, 0)
mesh.Vertices.Add(0, 1000, 0)
mesh.Faces.AddFace(0, 1, 2)
mesh.Faces.AddFace(0, 2, 3)
mesh.Normals.Add(0, 0, 1)
mesh.Normals.Add(0, 0, 1)
mesh.Normals.Add(0, 0, 1)
mesh.Normals.Add(0, 0, 1)
model.Objects.AddMesh(mesh)

ok = model.Write(sys.argv[1], 7)
sys.exit(0 if ok else 1)
`
  execFileSync(PYTHON, ['-c', script, path], { timeout: 60_000 })
}

test('真实 sidecar：小 3dm 的 6 种几何 + mm→m + 网格法线', { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-3dm-native-integration-'))
  try {
    const file = join(dir, 'fixture.3dm')
    createFixture(file)
    const { document, warnings, stats } = await import3dmFromPath(file, {
      pythonPath: PYTHON,
      timeoutMs: 120_000,
    })

    assert.equal(stats.importedObjects, 6)
    assert.equal(stats.skippedObjects, 0)
    assert.equal(stats.layerCount, 2)
    assert.equal(stats.sourceUnits, 'mm')
    assert.equal(stats.metersPerUnit, 0.001)
    assert.ok(stats.sidecarRssBytes > 0, 'sidecar 应报告峰值 RSS')
    assert.ok(
      warnings.some((warning) => warning.includes('mm') && warning.includes('换算')),
      `应有单位换算 warning：${JSON.stringify(warnings)}`,
    )

    const kinds = document.objects.map((object) => object.kind).sort()
    assert.deepEqual(kinds, [
      'mesh',
      'nurbs-curve',
      'nurbs-curve',
      'nurbs-curve',
      'nurbs-curve',
      'point',
    ])

    const point = findGeoObject(document, 'pt-1')
    if (point?.kind !== 'point') assert.fail(`期望 point，实际 ${point?.kind}`)
    assertCloseVec(point.point, [1, 2, 3])

    const line = findGeoObject(document, 'cv-1')
    if (line?.kind !== 'nurbs-curve' || line.primitive?.kind !== 'line') {
      assert.fail(`期望 nurbs-curve + line 提示，实际 ${line?.kind}`)
    }
    assertCloseVec(line.primitive.end, [1, 0, 0])
    assert.equal(line.layerId, 'ly-2')

    const arc = document.objects.find(
      (object) => object.kind === 'nurbs-curve' && object.primitive?.kind === 'arc',
    )
    if (arc?.kind !== 'nurbs-curve' || arc.primitive?.kind !== 'arc') assert.fail('没有导入弧')
    const arcStart = evaluateNurbsCurve(arc, 0)
    const arcEnd = evaluateNurbsCurve(arc, 1)
    assert.ok(arcStart !== undefined && arcEnd !== undefined)
    assert.ok(
      Math.hypot(arcStart[0], arcStart[1], arcStart[2]) < 1e-9,
      `弧起点应回到原点，实际 ${arcStart.join(',')}`,
    )
    assertCloseVec(arcEnd, [2, 0, 0])

    const circle = document.objects.find(
      (object) => object.kind === 'nurbs-curve' && object.primitive?.kind === 'circle',
    )
    if (circle?.kind !== 'nurbs-curve' || circle.primitive?.kind !== 'circle') assert.fail('没有导入圆')
    assert.ok(Math.abs(circle.primitive.radius - 1) < 1e-9, `半径 ${circle.primitive.radius}`)

    const mesh = document.objects.find((object) => object.kind === 'mesh')
    if (mesh?.kind !== 'mesh') assert.fail('没有导入网格')
    assert.equal(mesh.vertexCount, 4)
    assert.equal(mesh.triangleCount, 2)
    assert.ok(mesh.normalsBase64 !== undefined, '网格应保留法线')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('真实 sidecar：大文件（需 BIO_3DM_NATIVE_FULL_TEST=1）', async () => {
  const enabled = process.env.BIO_3DM_NATIVE_FULL_TEST === '1'
  const bigFile = '/home/zhuoju36/software-automation/bio-workspaces/221125_Export 3D Model.3dm'
  if (!enabled || !existsSync(bigFile)) return
  const { stats, warnings } = await import3dmFromPath(bigFile, {
    pythonPath: PYTHON,
    // 旧验收数字（1,270 对象 / 30,552 跳过 Brep）是"Brep 未转换"路径；
    // Brep→polysurface 的验收在 native.integration.test.ts 单独跑。
    maxBreps: 0,
    timeoutMs: 300_000,
  })
  assert.equal(stats.sourceUnits, 'm')
  assert.equal(stats.importedObjects, 1270)
  assert.equal(stats.skippedByKind['Brep'], 30_552)
  assert.ok(warnings.some((warning) => warning.includes('Brep')))
})
