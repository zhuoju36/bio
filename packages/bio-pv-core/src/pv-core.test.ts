import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  computeSurfaceBounds,
  createDefaultPvProject,
  derivePvProject,
  holeInOutline,
  holesOverlap,
  isSimplePolygon2d,
  parsePvProject,
  PV_MAX_ARRAYS,
  PV_MAX_HOLES_PER_SURFACE,
  PV_MAX_MODULE_SPECS,
  PV_MAX_RING_VERTICES,
  PV_MAX_ROOFS,
  PV_MAX_SURFACES_PER_ROOF,
  PV_MAX_TOTAL_VERTICES,
  PV_PROJECT_FORMAT_VERSION,
  rectInSurface,
  validatePvProject,
  type PvPoint2,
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

test('B3-H13：rectInSurface 拒绝跨凹区（U 形天井 / V 形缺口）且允许贴边组件', () => {
  const uOutline: readonly PvPoint2[] = [
    [0, 0],
    [10000, 0],
    [10000, 10000],
    [6000, 10000],
    [6000, 2000],
    [4000, 2000],
    [4000, 10000],
    [0, 10000],
  ]
  const uBounds = computeSurfaceBounds(uOutline, [])
  assert.equal(
    rectInSurface({ x0: 2000, y0: 4000, x1: 8000, y1: 6000 }, uOutline, [], uBounds),
    false,
  )
  // 偏心 U 形：即使四角和中心都落在轮廓内，跨过右翼槽口也必须由边裁剪拒绝。
  assert.equal(
    rectInSurface({ x0: 500, y0: 4000, x1: 6500, y1: 6000 }, uOutline, [], uBounds),
    false,
  )
  // U 形左翼内部合法组件必须允许。
  assert.equal(
    rectInSurface({ x0: 0, y0: 4000, x1: 4000, y1: 6000 }, uOutline, [], uBounds),
    true,
  )

  const vOutline: readonly PvPoint2[] = [
    [0, 0],
    [10000, 0],
    [10000, 10000],
    [5000, 5000],
    [0, 10000],
  ]
  assert.equal(
    rectInSurface({ x0: 1000, y0: 5000, x1: 9000, y1: 8000 }, vOutline, []),
    false,
  )

  const square: readonly PvPoint2[] = [
    [0, 0],
    [10000, 0],
    [10000, 10000],
    [0, 10000],
  ]
  assert.equal(rectInSurface({ x0: 0, y0: 0, x1: 10000, y1: 10000 }, square, []), true)
  assert.equal(rectInSurface({ x0: 0, y0: 0, x1: 2000, y1: 3000 }, square, []), true)

  // 通过 parsePvProject 集成验证：阵列跨越 U 形天井时返回 pv-array-outside-roof。
  const project = cloneDefault() as unknown as {
    moduleSpecs: { widthMm: number; heightMm: number }[]
    roofs: { surfaces: { outline: PvPoint2[] }[] }[]
    arrays: { origin: PvPoint2; columns: number; rows: number }[]
  }
  project.roofs[0]!.surfaces[0]!.outline = [...uOutline]
  project.moduleSpecs[0]!.widthMm = 6000
  project.moduleSpecs[0]!.heightMm = 2000
  project.arrays[0]!.origin = [2000, 4000]
  project.arrays[0]!.columns = 1
  project.arrays[0]!.rows = 1
  const parsed = parsePvProject(project)
  assert.equal(parsed.ok, false)
  if (!parsed.ok) {
    assert.equal(parsed.issues.some((item) => item.code === 'pv-array-outside-roof'), true)
  }
})

test('B3-H14：数量与顶点数上限防止 DoS', () => {
  const tooManySpecs = cloneDefault() as unknown as { moduleSpecs: unknown[] }
  tooManySpecs.moduleSpecs = Array.from({ length: PV_MAX_MODULE_SPECS + 1 }, (_, i) => ({
    ...cloneDefault().moduleSpecs[0],
    id: `spec-${i}`,
  }))
  const specRes = parsePvProject(tooManySpecs)
  assert.equal(specRes.ok, false)
  if (!specRes.ok) assert.equal(specRes.issues.some((item) => item.code === 'pv-module-specs-limit'), true)

  const tooManyRoofs = cloneDefault() as unknown as { roofs: unknown[] }
  tooManyRoofs.roofs = Array.from({ length: PV_MAX_ROOFS + 1 }, (_, i) => ({
    id: `roof-${i}`,
    name: `屋面 ${i}`,
    surfaces: [],
  }))
  const roofRes = parsePvProject(tooManyRoofs)
  assert.equal(roofRes.ok, false)
  if (!roofRes.ok) assert.equal(roofRes.issues.some((item) => item.code === 'pv-roofs-limit'), true)

  const tooManySurfaces = cloneDefault() as unknown as { roofs: { surfaces: unknown[] }[] }
  tooManySurfaces.roofs[0]!.surfaces = Array.from({ length: PV_MAX_SURFACES_PER_ROOF + 1 }, (_, i) => ({
    ...cloneDefault().roofs[0]!.surfaces[0],
    id: `surf-${i}`,
  }))
  const surfRes = parsePvProject(tooManySurfaces)
  assert.equal(surfRes.ok, false)
  if (!surfRes.ok) assert.equal(surfRes.issues.some((item) => item.code === 'pv-surfaces-limit'), true)

  const tooManyArrays = cloneDefault() as unknown as { arrays: unknown[] }
  tooManyArrays.arrays = Array.from({ length: PV_MAX_ARRAYS + 1 }, (_, i) => ({
    ...cloneDefault().arrays[0],
    id: `arr-${i}`,
  }))
  const arrRes = parsePvProject(tooManyArrays)
  assert.equal(arrRes.ok, false)
  if (!arrRes.ok) assert.equal(arrRes.issues.some((item) => item.code === 'pv-arrays-limit'), true)

  const tooManyHoles = cloneDefault() as unknown as { roofs: { surfaces: { holes: unknown[] }[] }[] }
  tooManyHoles.roofs[0]!.surfaces[0]!.holes = Array.from({ length: PV_MAX_HOLES_PER_SURFACE + 1 }, () => [
    [100, 100],
    [200, 100],
    [200, 200],
  ])
  const holesRes = parsePvProject(tooManyHoles)
  assert.equal(holesRes.ok, false)
  if (!holesRes.ok) assert.equal(holesRes.issues.some((item) => item.code === 'pv-holes-limit'), true)

  const tooManyRingVertices = cloneDefault() as unknown as { roofs: { surfaces: { outline: PvPoint2[] }[] }[] }
  tooManyRingVertices.roofs[0]!.surfaces[0]!.outline = Array.from({ length: PV_MAX_RING_VERTICES + 1 }, (_, i) => {
    const angle = (2 * Math.PI * i) / (PV_MAX_RING_VERTICES + 1)
    return [5000 + 4000 * Math.cos(angle), 5000 + 4000 * Math.sin(angle)]
  })
  const ringRes = parsePvProject(tooManyRingVertices)
  assert.equal(ringRes.ok, false)
  if (!ringRes.ok) assert.equal(ringRes.issues.some((item) => item.code === 'pv-ring-vertex-limit'), true)

  // 多个合法小环累加超过 PV_MAX_TOTAL_VERTICES。
  const perRing = 200
  const ringCount = Math.floor(PV_MAX_TOTAL_VERTICES / perRing) + 1
  const circle = Array.from({ length: perRing }, (_, i): PvPoint2 => {
    const angle = (2 * Math.PI * i) / perRing
    return [5000 + 4000 * Math.cos(angle), 5000 + 4000 * Math.sin(angle)]
  })
  const tooManyTotal = cloneDefault() as unknown as {
    roofs: { surfaces: unknown[] }[]
    arrays: unknown[]
  }
  tooManyTotal.arrays = []
  tooManyTotal.roofs[0]!.surfaces = Array.from({ length: ringCount }, (_, i) => ({
    ...cloneDefault().roofs[0]!.surfaces[0],
    id: `surface-circle-${i}`,
    outline: circle,
    holes: [],
  }))
  const totalRes = parsePvProject(tooManyTotal)
  assert.equal(totalRes.ok, false)
  if (!totalRes.ok) assert.equal(totalRes.issues.some((item) => item.code === 'pv-total-vertex-limit'), true)
})

test('B3-M20：拒绝自相交环、越界/重叠孔洞，以及同屋面阵列内部重叠', () => {
  const symmetricBowtie: readonly PvPoint2[] = [
    [0, 0],
    [10000, 10000],
    [10000, 0],
    [0, 10000],
  ]
  // 非对称领结多边形：带符号面积 > 0，验证必须由 isSimplePolygon2d 拦下而非漏过。
  const asymmetricBowtie: readonly PvPoint2[] = [
    [0, 0],
    [10000, 0],
    [0, 10000],
    [12000, 10000],
  ]
  assert.equal(isSimplePolygon2d(symmetricBowtie), false)
  assert.equal(isSimplePolygon2d(asymmetricBowtie), false)
  assert.equal(
    isSimplePolygon2d([
      [0, 0],
      [10000, 0],
      [10000, 10000],
      [0, 10000],
    ]),
    true,
  )

  const selfInt = cloneDefault() as unknown as {
    roofs: { surfaces: { outline: PvPoint2[] }[] }[]
    arrays: unknown[]
  }
  selfInt.arrays = []
  selfInt.roofs[0]!.surfaces[0]!.outline = [...asymmetricBowtie]
  const selfIntRes = parsePvProject(selfInt)
  assert.equal(selfIntRes.ok, false)
  if (!selfIntRes.ok) {
    assert.equal(selfIntRes.issues.some((item) => item.code === 'pv-ring-self-intersecting'), true)
  }

  // 孔洞越出外轮廓。
  const outline: readonly PvPoint2[] = [
    [0, 0],
    [14000, 0],
    [14000, 9000],
    [0, 9000],
  ]
  const outsideHole: readonly PvPoint2[] = [
    [12000, 1000],
    [16000, 1000],
    [16000, 2000],
    [12000, 2000],
  ]
  assert.equal(holeInOutline(outsideHole, outline), false)
  const badHoleProj = cloneDefault() as unknown as {
    roofs: { surfaces: { holes: PvPoint2[][] }[] }[]
    arrays: unknown[]
  }
  badHoleProj.arrays = []
  badHoleProj.roofs[0]!.surfaces[0]!.holes = [[...outsideHole]]
  const badHoleRes = parsePvProject(badHoleProj)
  assert.equal(badHoleRes.ok, false)
  if (!badHoleRes.ok) {
    assert.equal(badHoleRes.issues.some((item) => item.code === 'pv-hole-outside-outline'), true)
  }

  // 两个孔洞相互重叠。
  const holeA: readonly PvPoint2[] = [
    [1000, 1000],
    [3000, 1000],
    [3000, 3000],
    [1000, 3000],
  ]
  const holeB: readonly PvPoint2[] = [
    [2500, 2000],
    [4500, 2000],
    [4500, 4000],
    [2500, 4000],
  ]
  assert.equal(holesOverlap(holeA, holeB), true)
  const overlapHolesProj = cloneDefault() as unknown as {
    roofs: { surfaces: { holes: PvPoint2[][] }[] }[]
    arrays: unknown[]
  }
  overlapHolesProj.arrays = []
  overlapHolesProj.roofs[0]!.surfaces[0]!.holes = [[...holeA], [...holeB]]
  const overlapHolesRes = parsePvProject(overlapHolesProj)
  assert.equal(overlapHolesRes.ok, false)
  if (!overlapHolesRes.ok) {
    assert.equal(overlapHolesRes.issues.some((item) => item.code === 'pv-holes-overlap'), true)
  }

  // 同一 surfaceId 上两个阵列组件内部重叠 -> 拒绝。
  const overlapArrays = cloneDefault() as unknown as {
    arrays: {
      id: string
      name: string
      roofId: string
      surfaceId: string
      moduleSpecId: string
      origin: PvPoint2
      columns: number
      rows: number
      orientation: 'portrait' | 'landscape'
      columnGapMm: number
      rowGapMm: number
    }[]
  }
  overlapArrays.arrays = [
    {
      ...overlapArrays.arrays[0]!,
      id: 'array-a',
      origin: [1000, 1000],
      columns: 2,
      rows: 1,
      columnGapMm: 0,
      rowGapMm: 0,
    },
    {
      ...overlapArrays.arrays[0]!,
      id: 'array-b',
      origin: [2000, 1500],
      columns: 1,
      rows: 1,
      columnGapMm: 0,
      rowGapMm: 0,
    },
  ]
  const overlapArrRes = parsePvProject(overlapArrays)
  assert.equal(overlapArrRes.ok, false)
  if (!overlapArrRes.ok) {
    assert.equal(overlapArrRes.issues.some((item) => item.code === 'pv-array-overlap'), true)
  }

  // 同一 surfaceId 上两个阵列仅边缘贴合（无严格内部重叠）-> 允许。
  const flushArrays = structuredClone(overlapArrays)
  flushArrays.arrays[1]!.origin = [1000 + 2 * 1134, 1000]
  const flushArrRes = parsePvProject(flushArrays)
  assert.equal(flushArrRes.ok, true)
})

test('B3-M21：超大数值（1e190 / 1e200）在校验阶段以诊断拒绝，不进入 derive 抛错', () => {
  const hugeOutline = cloneDefault() as unknown as {
    roofs: { surfaces: { outline: PvPoint2[] }[] }[]
    arrays: unknown[]
  }
  hugeOutline.arrays = []
  hugeOutline.roofs[0]!.surfaces[0]!.outline = [
    [0, 0],
    [1e190, 0],
    [1e190, 1e190],
    [0, 1e190],
  ]
  assert.doesNotThrow(() => parsePvProject(hugeOutline))
  const hugeOutlineRes = parsePvProject(hugeOutline)
  assert.equal(hugeOutlineRes.ok, false)
  if (!hugeOutlineRes.ok) {
    assert.equal(hugeOutlineRes.issues.some((item) => item.code === 'pv-coord-out-of-range'), true)
  }

  const hugeSpec = cloneDefault() as unknown as {
    moduleSpecs: { widthMm: number; heightMm: number; ratedPowerW: number }[]
    arrays: { columnGapMm: number; rowGapMm: number }[]
  }
  hugeSpec.moduleSpecs[0]!.widthMm = 1e190
  hugeSpec.moduleSpecs[0]!.ratedPowerW = 1e200
  hugeSpec.arrays[0]!.columnGapMm = 1e200
  const hugeSpecRes = parsePvProject(hugeSpec)
  assert.equal(hugeSpecRes.ok, false)
  if (!hugeSpecRes.ok) {
    assert.equal(hugeSpecRes.issues.some((item) => item.code === 'pv-value-out-of-range'), true)
  }

  // 直接绕过 parse 调用 derivePvProject 传入溢出值时，必须抛 RangeError 而不是静默产出 Infinity。
  const unchecked = cloneDefault() as unknown as {
    moduleSpecs: { ratedPowerW: number }[]
  }
  unchecked.moduleSpecs[0]!.ratedPowerW = 1e308
  assert.throws(() => derivePvProject(unchecked as unknown as PvProject), RangeError)
})
