/**
 * `bio-3dm-native` 的**真实二进制**集成测试：C++ `3dm-sidecar` 对拍 Python
 * `rhino3dm`。
 *
 * 为什么必须有它：单测里的“假二进制”只能证明协议/进程管理正确，证明不了
 * OpenNURBS 对同一份 3dm 的几何分类（TryGetPolyline/IsArc/Mesh 面拆分）与
 * Python 版一致。这里用真实文件比较对象数、kinds 计数、skippedByKind、图层数
 * 与单位；本机没构建二进制时**整组 skip**，不阻塞普通 CI。
 *
 * 206 MiB 文件跑一次 C++ + 一次 Python 约 20 s；1.73 GiB 只在
 * `BIO_3DM_NATIVE_FULL_TEST=1` 时跑（两后端各 40–70 s）。
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { import3dm } from '@building-in-one/bio-3dm'
import { decodeMeshDef, evaluateNurbsCurve } from '@building-in-one/bio-geo'

import { import3dmFromPath } from './import.ts'
import { resolveNative3dmBinary } from './sidecar.ts'

const PYTHON = '/tmp/bio-3dm-native-venv/bin/python'
const MEDIUM_3DM = '/home/zhuoju36/software-automation/bio-workspaces/221125_Export 3D Model.3dm'
const LARGE_3DM = '/home/zhuoju36/software-automation/bio-workspaces/230927-951-AJN-SD-3D-ENV.3dm'

/** 当前可用的 C++ 二进制（没有则返回 undefined，整组 skip）。 */
function detectBinary(): { binPath: string } | undefined {
  const resolution = resolveNative3dmBinary()
  return resolution.ok && resolution.binPath !== undefined ? { binPath: resolution.binPath } : undefined
}

/** 当前可用的 Python + rhino3dm（没有则只跑 C++ 侧断言）。 */
function detectPython(): boolean {
  if (!existsSync(PYTHON)) return false
  try {
    execFileSync(PYTHON, ['-c', 'import rhino3dm'], { stdio: 'ignore', timeout: 15_000 })
    return true
  } catch {
    return false
  }
}

const binary = detectBinary()
const nativeSkip = binary === undefined ? '没有构建 tools/3dm-sidecar（3dm-sidecar）' : false
const pythonAvailable = detectPython()

function countKinds(objects: readonly { kind: string }[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const object of objects) counts[object.kind] = (counts[object.kind] ?? 0) + 1
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)))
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

model.Objects.AddPoint(r.Point3d(1000, 2000, 3000))
attrs = r.ObjectAttributes()
attrs.LayerIndex = 1
model.Objects.AddLine(r.Point3d(0, 0, 0), r.Point3d(1000, 0, 0), attrs)
model.Objects.AddPolyline(r.Polyline([
    r.Point3d(0, 0, 0), r.Point3d(1000, 0, 0), r.Point3d(1000, 1000, 0),
]))
model.Objects.AddArc(r.Arc(r.Point3d(0, 0, 0), r.Point3d(1000, 1000, 0), r.Point3d(2000, 0, 0)))
model.Objects.AddCircle(r.Circle(r.Point3d(0, 0, 0), 1000))

# Extrusion：闭合轮廓 + 顶/底封盖 → 轮廓曲线 + extrude-surface；另有开放轮廓
# 用来验证“跳过 + 告警”在两个后端与 wasm 路径上一致。
ext_profile = r.PolylineCurve([
    r.Point3d(0, 0, 0), r.Point3d(1000, 0, 0), r.Point3d(1000, 1000, 0),
    r.Point3d(0, 1000, 0), r.Point3d(0, 0, 0),
])
model.Objects.AddExtrusion(r.Extrusion.Create(ext_profile, 3000, True))
open_profile = r.PolylineCurve([
    r.Point3d(0, 0, 0), r.Point3d(1000, 0, 0), r.Point3d(1000, 1000, 0),
])
model.Objects.AddExtrusion(r.Extrusion.Create(open_profile, 1000, False))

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

function assertClose(actual: readonly number[], expected: readonly number[], tolerance = 1e-9): void {
  assert.equal(actual.length, expected.length, `数组长度不一致：${actual.length} vs ${expected.length}`)
  for (let index = 0; index < actual.length; index += 1) {
    const a = actual[index] ?? Number.NaN
    const b = expected[index] ?? Number.NaN
    assert.ok(
      Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(a), Math.abs(b)),
      `第 ${index} 个分量不一致：${a} vs ${b}`,
    )
  }
}

/** 小文件逐对象比较几何值（大文件只比计数，避免测试里再建一份 Node 文档）。 */
function assertSameGeometry(
  a: Awaited<ReturnType<typeof import3dmFromPath>>,
  b: Awaited<ReturnType<typeof import3dmFromPath>>,
): void {
  assert.deepEqual(countKinds(a.document.objects), countKinds(b.document.objects))
  assert.equal(a.document.objects.length, b.document.objects.length)
  for (let index = 0; index < a.document.objects.length; index += 1) {
    const left = a.document.objects[index]
    const right = b.document.objects[index]
    if (left === undefined || right === undefined) assert.fail(`第 ${index} 个对象缺失`)
    assert.equal(left.kind, right.kind)
    switch (left.kind) {
      case 'point':
        if (right.kind !== 'point') assert.fail('kind 不一致')
        assertClose(left.point, right.point)
        break
      case 'mesh': {
        if (right.kind !== 'mesh') assert.fail('kind 不一致')
        assert.equal(left.vertexCount, right.vertexCount)
        assert.equal(left.triangleCount, right.triangleCount)
        const leftMesh = decodeMeshDef(left)
        const rightMesh = decodeMeshDef(right)
        assertClose(Array.from(leftMesh.positions), Array.from(rightMesh.positions), 1e-6)
        assert.deepEqual(Array.from(leftMesh.indices), Array.from(rightMesh.indices))
        assert.equal(leftMesh.normals !== undefined, rightMesh.normals !== undefined)
        break
      }
      case 'extrude-surface': {
        if (right.kind !== 'extrude-surface') assert.fail('kind 不一致')
        assert.equal(left.profile, right.profile)
        assertClose(left.vector, right.vector)
        break
      }
      case 'nurbs-curve': {
        if (right.kind !== 'nurbs-curve') assert.fail('kind 不一致')
        assert.equal(left.primitive?.kind, right.primitive?.kind)
        assert.equal(left.periodic, right.periodic)
        // 曲线按归一化参数逐点对拍：几何相同则参数化也相同（Stage 1 构造器规范形）。
        for (let step = 0; step <= 32; step += 1) {
          const parameter = step / 32
          const leftPoint = evaluateNurbsCurve(left, parameter)
          const rightPoint = evaluateNurbsCurve(right, parameter)
          if (leftPoint === undefined || rightPoint === undefined) assert.fail('曲线求值失败')
          assertClose(leftPoint, rightPoint, 1e-7)
        }
        break
      }
      default:
        break
    }
  }
}

test(
  '真实二进制：小 3dm 与 Python 后端逐值对拍',
  { skip: nativeSkip || (pythonAvailable ? false : `没有 ${PYTHON} + rhino3dm`) },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bio-3dm-native-parity-'))
    try {
      const file = join(dir, 'fixture.3dm')
      createFixture(file)
      const native = await import3dmFromPath(file, {
        backend: 'native',
        ...(binary !== undefined ? { binaryPath: binary.binPath } : {}),
        // 对拍用旧行为（Brep 跳过）：Brep 转换是 P362 新增链路，另有专门用例。
        maxBreps: 0,
        timeoutMs: 120_000,
      })
      const python = await import3dmFromPath(file, {
        backend: 'python',
        pythonPath: PYTHON,
        timeoutMs: 120_000,
      })

      assert.equal(native.stats.backend, 'native-cpp')
      assert.equal(python.stats.backend, 'python')
      assert.deepEqual(
        [native.stats.objectCount, native.stats.importedObjects, native.stats.layerCount],
        [python.stats.objectCount, python.stats.importedObjects, python.stats.layerCount],
      )
      assert.deepEqual(native.stats.skippedByKind, python.stats.skippedByKind)
      assert.equal(native.stats.sourceUnits, python.stats.sourceUnits)
      assert.equal(native.stats.metersPerUnit, python.stats.metersPerUnit)
      assertSameGeometry(native, python)

      // wasm 路径与 sidecar 路径对拍：同一份小 3dm 的对象数/primitive/采样点一致。
      // （wasm 有 64 MiB 上限，206 MiB 夹具只能在 sidecar 路径上比计数。）
      const wasm = import3dm(readFileSync(file))
      assert.equal(wasm.document.objects.length, native.document.objects.length)
      assert.deepEqual(
        countKinds(wasm.document.objects),
        countKinds(native.document.objects),
      )
      for (let index = 0; index < wasm.document.objects.length; index += 1) {
        const left = wasm.document.objects[index]
        const right = native.document.objects[index]
        if (left === undefined || right === undefined) assert.fail(`第 ${index} 个对象缺失`)
        assert.equal(left.kind, right.kind)
        if (left.kind !== 'nurbs-curve' || right.kind !== 'nurbs-curve') continue
        assert.equal(left.primitive?.kind, right.primitive?.kind)
        for (let step = 0; step <= 32; step += 1) {
          const leftPoint = evaluateNurbsCurve(left, step / 32)
          const rightPoint = evaluateNurbsCurve(right, step / 32)
          if (leftPoint === undefined || rightPoint === undefined) assert.fail('曲线求值失败')
          assertClose(leftPoint, rightPoint, 1e-7)
        }
      }

      // 两种后端都应报告自己进程的峰值 RSS。
      assert.ok(native.stats.sidecarRssBytes > 0)
      assert.ok(python.stats.sidecarRssBytes > 0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

test(
  '真实二进制：206 MiB 真实 3dm 与 Python 对拍（对象数 / kinds / skipped）',
  { skip: nativeSkip || (existsSync(MEDIUM_3DM) ? false : `缺少测试文件 ${MEDIUM_3DM}`) },
  async () => {
    const native = await import3dmFromPath(MEDIUM_3DM, {
      backend: 'native',
      ...(binary !== undefined ? { binaryPath: binary.binPath } : {}),
      maxBreps: 0,
      timeoutMs: 300_000,
    })
    assert.equal(native.stats.backend, 'native-cpp')
    assert.ok(native.stats.objectCount > 10_000)
    assert.ok(native.stats.importedObjects > 0)
    // M1-B2：默认走 --breps-topology，Brep 直接落成中性 brep 对象，
    // 因此不再出现在 skippedByKind.Brep 里。
    assert.equal(native.stats.brepMode, 'neutral')
    assert.ok(native.stats.brepsTopology > 0)
    assert.equal(native.stats.brepsImported, 0)
    assert.ok(native.stats.brepsJsonBytes > 0)
    assert.ok(native.stats.sidecarElapsedMs > 0)
    assert.ok(native.stats.sidecarRssBytes > 0)

    if (!pythonAvailable) return
    const python = await import3dmFromPath(MEDIUM_3DM, {
      backend: 'python',
      pythonPath: PYTHON,
      timeoutMs: 300_000,
    })
    assert.deepEqual(
      [native.stats.objectCount, native.stats.layerCount],
      [python.stats.objectCount, python.stats.layerCount],
    )
    assert.equal(native.stats.sourceUnits, python.stats.sourceUnits)
    // Python 后端没有 Brep 行，因此 skippedByKind 只在 Brep 上不同；其余类型
    // 必须逐项一致（这正是“对象分类没有回归”的断言）。
    const nativeSkipped = { ...native.stats.skippedByKind }
    delete nativeSkipped['Brep']
    const pythonSkipped = { ...python.stats.skippedByKind }
    delete pythonSkipped['Brep']
    assert.deepEqual(nativeSkipped, pythonSkipped)
    // native 多出来的对象就是中性 brep（1 Brep = 1 对象）。
    assert.equal(
      native.stats.importedObjects,
      python.stats.importedObjects + native.stats.brepsTopology,
    )
    const nativeKinds = countKinds(native.document.objects)
    const pythonKinds = countKinds(python.document.objects)
    delete nativeKinds['brep']
    assert.deepEqual(nativeKinds, pythonKinds)
    assert.ok((nativeKinds['brep'] ?? 0) === 0)
    assert.ok(native.stats.brepsTopology > 0)
  },
)

test(
  '真实二进制：1.73 GiB 真实 3dm 对拍（BIO_3DM_NATIVE_FULL_TEST=1）',
  {
    skip:
      nativeSkip ||
      (process.env.BIO_3DM_NATIVE_FULL_TEST === '1'
        ? existsSync(LARGE_3DM)
          ? false
          : `缺少测试文件 ${LARGE_3DM}`
        : '设置 BIO_3DM_NATIVE_FULL_TEST=1 才跑（两个后端各 40–70 s）'),
  },
  async () => {
    const native = await import3dmFromPath(LARGE_3DM, {
      backend: 'native',
      ...(binary !== undefined ? { binaryPath: binary.binPath } : {}),
      maxBreps: 0,
      timeoutMs: 600_000,
    })
    assert.equal(native.stats.objectCount, 113_988)
    assert.ok(native.stats.importedObjects > 4_000)
    assert.equal(native.stats.brepMode, 'neutral')
    assert.ok(native.stats.brepsTopology > 0)
    if (!pythonAvailable) return
    const python = await import3dmFromPath(LARGE_3DM, {
      backend: 'python',
      pythonPath: PYTHON,
      timeoutMs: 600_000,
    })
    assert.deepEqual(
      [native.stats.objectCount, native.stats.layerCount],
      [python.stats.objectCount, python.stats.layerCount],
    )
    const nativeSkipped = { ...native.stats.skippedByKind }
    delete nativeSkipped['Brep']
    const pythonSkipped = { ...python.stats.skippedByKind }
    delete pythonSkipped['Brep']
    assert.deepEqual(nativeSkipped, pythonSkipped)
    assert.equal(
      native.stats.importedObjects,
      python.stats.importedObjects + native.stats.brepsTopology,
    )
    const nativeKinds = countKinds(native.document.objects)
    const pythonKinds = countKinds(python.document.objects)
    delete nativeKinds['brep']
    assert.deepEqual(nativeKinds, pythonKinds)
  },
)


test(
  '真实二进制：206 MiB 前 50 个 Brep → polysurface（需要 OCCT sidecar）',
  {
    skip:
      nativeSkip ||
      (process.env.BIO_OCCT_NATIVE_BIN === undefined
        ? '未设置 BIO_OCCT_NATIVE_BIN（没有 OCCT sidecar，Brep 转换 skipped）'
        : existsSync(MEDIUM_3DM)
          ? false
          : `缺少测试文件 ${MEDIUM_3DM}`),
  },
  async () => {
    const { document, stats, warnings } = await import3dmFromPath(MEDIUM_3DM, {
      backend: 'native',
      ...(binary !== undefined ? { binaryPath: binary.binPath } : {}),
      maxBreps: 50,
      // 这条专门验收旧 P362 OCCT 重建路径；M1-B2 默认已改中性拓扑。
      brepFallback: 'occt',
      brepDeflection: 0.5,
      brepAngle: 0.5,
      timeoutMs: 300_000,
    })
    assert.equal(stats.backend, 'native-cpp')
    // 50 个 Brep 里 46 个在 2026-12-05 真机上成功（4 个 NURBS 面 pcurve/缝合
    // 组合失败）；这里只断言"转换链路真的产出了 polysurface 且有效"，
    // 不把具体数字写死成回归门槛。
    assert.ok(stats.brepsImported > 0, `应至少转换 1 个 Brep，实际 ${stats.brepsImported}`)
    assert.ok(stats.brepsSkipped > 0)
    assert.equal(stats.brepsBudgetHit, true)
    const polysurfaces = document.objects.filter((object) => object.kind === 'polysurface')
    assert.equal(polysurfaces.length, stats.brepsImported)
    const valid = polysurfaces.filter(
      (object) => object.kind === 'polysurface' && object.valid,
    )
    assert.ok(valid.length > 0, '至少一个 polysurface valid=true')
    const sample = valid[0]
    if (sample?.kind !== 'polysurface') assert.fail('没有有效的 polysurface')
    assert.ok(sample.mesh.triangleCount > 0)
    assert.ok(sample.brepBase64.length > 0)
    assert.ok(sample.topology.faces.length > 0)
    assert.ok(warnings.some((warning) => warning.includes('Brep：已转换')))
  },
)
