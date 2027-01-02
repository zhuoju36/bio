import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createDefaultPvProject,
  derivePvProject,
  parsePvProject,
  PV_PROJECT_FORMAT_VERSION,
  validatePvProject,
  type PvProject,
} from './index.ts'

function cloneDefault(): PvProject {
  return structuredClone(createDefaultPvProject())
}

test('M0 示例项目：合法、可派生、摘要口径固定', () => {
  const project = createDefaultPvProject()
  const parsed = parsePvProject(project)
  assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.issues.map((item) => item.message).join('；'))
  if (!parsed.ok) return
  assert.equal(parsed.value.formatVersion, PV_PROJECT_FORMAT_VERSION)
  const derived = derivePvProject(parsed.value)
  assert.equal(derived.summary.roofCount, 1)
  assert.equal(derived.summary.surfaceCount, 1)
  assert.equal(derived.summary.arrayCount, 1)
  assert.equal(derived.summary.moduleCount, 18)
  assert.equal(derived.summary.dcCapacityKWp, 9.9)
  assert.ok(Math.abs(derived.summary.moduleAreaM2 - (18 * 1.134 * 2.278)) < 1e-9)
  assert.equal(derived.surfaces.length, 1)
  assert.equal(derived.surfaces[0]?.outline.length, 4)
  assert.equal(derived.modules[0]?.id, 'array-1:0:0')
  assert.equal(derived.modules[17]?.id, 'array-1:2:5')
  assert.deepEqual(derived.modules[0]?.corners[0], [900, 700, 0])
  assert.deepEqual(derived.modules[0]?.corners[2], [2034, 2978, 0])
  assert.deepEqual(derived.modules[0]?.normal, [0, 0, 1])
})

test('归一化：未知字段被丢弃，真北角归一到 (-180, 180]', () => {
  const raw = { ...cloneDefault(), extra: 'drop me', location: { lat: 31, lng: 121, trueNorthDeg: 350 } }
  const parsed = parsePvProject(raw)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal('extra' in parsed.value, false)
  assert.equal(parsed.value.location.trueNorthDeg, -10)
  assert.equal(JSON.stringify(parsed.value).includes('drop me'), false)
})

test('省略 holes 的旧输入归一化为空孔洞数组', () => {
  const raw = cloneDefault() as unknown as { roofs: { surfaces: Record<string, unknown>[] }[] }
  delete raw.roofs[0]!.surfaces[0]!['holes']
  const parsed = parsePvProject(raw)
  assert.equal(parsed.ok, true)
  if (parsed.ok) assert.deepEqual(parsed.value.roofs[0]?.surfaces[0]?.holes, [])
})

test('畸形输入不抛异常并返回路径化诊断', () => {
  const badInputs: readonly unknown[] = [
    null,
    [],
    'pv',
    { ...cloneDefault(), formatVersion: 2 },
    { ...cloneDefault(), location: { lat: 91, lng: 0, trueNorthDeg: 0 } },
    { ...cloneDefault(), location: { lat: 0, lng: 0, trueNorthDeg: Number.NaN } },
    { ...cloneDefault(), moduleSpecs: [{ ...cloneDefault().moduleSpecs[0], widthMm: Number.NaN }] },
  ]
  for (const input of badInputs) {
    assert.doesNotThrow(() => validatePvProject(input))
    const parsed = parsePvProject(input)
    assert.equal(parsed.ok, false)
  }
  const duplicate = cloneDefault()
  const duplicateRoof = {
    ...duplicate.roofs[0]!,
    id: duplicate.moduleSpecs[0]!.id,
  }
  const result = parsePvProject({ ...duplicate, roofs: [duplicateRoof] })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.issues.some((item) => item.code === 'pv-id-duplicate'), true)
  }
})

test('平面基必须单位正交，退化多边形被拒绝', () => {
  const raw = structuredClone(createDefaultPvProject()) as unknown as {
    roofs: { surfaces: { plane: { u: number[]; v: number[] }; outline: number[][] }[] }[]
  }
  raw.roofs[0]!.surfaces[0]!.plane.u = [2, 0, 0]
  const nonUnit = parsePvProject(raw)
  assert.equal(nonUnit.ok, false)
  if (!nonUnit.ok) assert.equal(nonUnit.issues.some((item) => item.code === 'pv-plane-not-unit'), true)

  const raw2 = cloneDefault() as unknown as {
    roofs: { surfaces: { plane: { u: number[]; v: number[] }; outline: number[][] }[] }[]
  }
  raw2.roofs[0]!.surfaces[0]!.plane.v = [1, 0, 0]
  const nonOrthogonal = parsePvProject(raw2)
  assert.equal(nonOrthogonal.ok, false)
  if (!nonOrthogonal.ok) {
    assert.equal(nonOrthogonal.issues.some((item) => item.code === 'pv-plane-not-orthogonal'), true)
  }

  const raw3 = cloneDefault() as unknown as { roofs: { surfaces: { outline: number[][] }[] }[] }
  raw3.roofs[0]!.surfaces[0]!.outline = [[0, 0], [10, 10], [20, 20]]
  const degenerate = parsePvProject(raw3)
  assert.equal(degenerate.ok, false)
  if (!degenerate.ok) assert.equal(degenerate.issues.some((item) => item.code === 'pv-ring-degenerate'), true)
})

test('阵列必须引用同一屋面下的平面，组件不得超出轮廓或落入孔洞', () => {
  const raw = cloneDefault() as unknown as { arrays: { roofId: string; columns: number; rows: number }[] }
  raw.arrays[0]!.roofId = 'missing'
  const missing = parsePvProject(raw)
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.equal(missing.issues.some((item) => item.code === 'pv-reference-missing'), true)

  const outside = cloneDefault() as unknown as { arrays: { columns: number }[] }
  outside.arrays[0]!.columns = 20
  const tooWide = parsePvProject(outside)
  assert.equal(tooWide.ok, false)
  if (!tooWide.ok) assert.equal(tooWide.issues.some((item) => item.code === 'pv-array-outside-roof'), true)

  const withHole = structuredClone(createDefaultPvProject()) as unknown as {
    roofs: { surfaces: { holes: number[][][] }[] }[]
  }
  withHole.roofs[0]!.surfaces[0]!.holes = [
    [
      [800, 600],
      [2200, 600],
      [2200, 3200],
      [800, 3200],
    ],
  ]
  const inHole = parsePvProject(withHole)
  assert.equal(inHole.ok, false)
  if (!inHole.ok) assert.equal(inHole.issues.some((item) => item.code === 'pv-array-outside-roof'), true)

  // 孔洞完全落在第一块组件内部：四个组件角点都不在孔洞里，也不能通过。
  const smallHole = structuredClone(createDefaultPvProject()) as unknown as {
    roofs: { surfaces: { holes: number[][][] }[] }[]
  }
  smallHole.roofs[0]!.surfaces[0]!.holes = [
    [
      [1200, 1200],
      [1500, 1200],
      [1500, 1600],
      [1200, 1600],
    ],
  ]
  const coveredHole = parsePvProject(smallHole)
  assert.equal(coveredHole.ok, false)
  if (!coveredHole.ok) {
    assert.equal(coveredHole.issues.some((item) => item.code === 'pv-array-outside-roof'), true)
  }
})

test('组件总数有上限，超出在几何展开前拒绝', () => {
  const raw = cloneDefault() as unknown as { arrays: { columns: number; rows: number }[] }
  raw.arrays[0]!.columns = 1000
  raw.arrays[0]!.rows = 1000
  const result = parsePvProject(raw)
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.issues.some((item) => item.code === 'pv-module-limit'), true)
})

test('横排朝向交换组件平面尺寸并反映到派生摘要', () => {
  const raw = cloneDefault() as unknown as {
    arrays: { orientation: 'portrait' | 'landscape'; columns: number; rows: number }[]
  }
  raw.arrays[0]!.orientation = 'landscape'
  raw.arrays[0]!.columns = 3
  raw.arrays[0]!.rows = 3
  const parsed = parsePvProject(raw)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  const derived = derivePvProject(parsed.value)
  assert.equal(derived.modules[0]?.widthMm, 2278)
  assert.equal(derived.modules[0]?.heightMm, 1134)
  assert.equal(derived.summary.moduleCount, 9)
})
