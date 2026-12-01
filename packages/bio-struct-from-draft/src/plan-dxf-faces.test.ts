/**
 * P6.2 面导入的**决策点**测试（ADR-0038）。
 *
 * 锁的是"面导入到底会建出什么"：
 *
 *  - 闭合多段线 3 / 4 / n 点：三角面 / 四角面 / 三角化（面积和 = 原多边形）；
 *  - `3DFACE`（face3d）：3 点三角面 / 4 点四角面 / 5 点拒绝；
 *  - `HATCH`：只取第一环，多环（带洞）整图元跳过并说明归 P6.3；
 *  - 真实 Z（`points3d` / `elevation` / `loops` 的 z）与 `zOffset` 叠加；
 *  - `insunits` 预填单位、0 / 未知枚举时**要求用户选**；
 *  - 退化 / 自交 / 不共面 / 零面积：skipped 带可操作原因，不建面；
 *  - 吸附：面的角点与梁端共用结点；吸附后顶点并掉导致退化时点名跳过。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createDraftService, createMemoryBackend } from '@building-in-one/bio-draft'
import type { DraftEntity, DraftLoop } from '@building-in-one/bio-draft'

import { DxfRulesError, planDxfImport } from './plan-dxf.ts'
import type { DxfImportRules } from './plan-dxf.ts'
import { triangulatePolygon } from './triangulate.ts'

async function drawingOf(entities: readonly DraftEntity[], insunits?: number) {
  return createDraftService(
    createMemoryBackend({
      entities,
      ...(insunits === undefined ? {} : { insunits }),
    }),
  ).open(new Uint8Array([1]))
}

const FACE_RULES: DxfImportRules = {
  units: 'mm',
  layers: { FILL: { target: 'surface', zOffset: 0, sectionId: 21, materialId: 22 } },
}

function square(edge = 4000, z = 0): DraftLoop {
  return [
    [0, 0, z],
    [edge, 0, z],
    [edge, edge, z],
    [0, edge, z],
  ]
}

/**
 * 闭合多段线夹具：`points3d` 的 z 就是顶点 z（draft-io 把 OCS `elevation`
 * 直接写进 points3d，P6.2 的导入用**这一个**来源，不再叠加 elevation）。
 */
function closedPolyline(layer: string, points3d: readonly number[]): DraftEntity {
  return {
    kind: 'polyline',
    rawType: 'LWPOLYLINE',
    layer,
    points: points3d.filter((_, index) => index % 3 !== 2),
    points3d,
    closed: true,
  }
}

/* ───────────────────────── 闭合多段线 3 / 4 / n 点 ───────────────────────── */

test('面：闭合多段线 3 点 → 三角面（角点 = 顶点，z 来自 elevation）', async () => {
  const document = await drawingOf([
    // 真实 Z = 1500 mm → 1.5 m（多段线的 z 在 points3d 上）。
    closedPolyline('FILL', [0, 0, 1500, 4000, 0, 1500, 0, 3000, 1500]),
  ])
  const plan = planDxfImport(document, FACE_RULES)

  assert.equal(plan.skipped.length, 0, JSON.stringify(plan.skipped))
  assert.equal(plan.faces.length, 1)
  const face = plan.faces[0]!
  assert.equal(face.corners.length, 3, '3 个角点 → 三角面')
  // elevation = 1500 mm → 1.5 m。
  assert.deepEqual(face.corners, [
    [0, 0, 1.5],
    [4, 0, 1.5],
    [0, 3, 1.5],
  ])
  assert.equal(face.triangulated, false)
  assert.equal(plan.stats.triangles, 1)
  assert.equal(plan.stats.quads, 0)
  assert.equal(plan.stats.triangulated, 0)
  assert.equal(face.sectionId, 21)
  assert.equal(face.materialId, 22)
  assert.equal(face.name, 'FILL-S1')
})

test('面：闭合多段线 4 点 → 四角面（不再三角化）', async () => {
  const document = await drawingOf([
    closedPolyline('FILL', [0, 0, 0, 4000, 0, 0, 4000, 4000, 0, 0, 4000, 0]),
  ])
  const plan = planDxfImport(document, FACE_RULES)

  assert.equal(plan.faces.length, 1)
  assert.equal(plan.faces[0]!.corners.length, 4)
  assert.equal(plan.stats.quads, 1)
  assert.equal(plan.stats.triangles, 0)
})

test('面：闭合多段线 n>4 点 → 三角化，三角形面积和 = 原多边形面积', async () => {
  // L 形轮廓（6 个顶点）：耳切必须切出 4 个三角形，面积和 = 16 − 4 = 12 m²。
  const document = await drawingOf([
    closedPolyline('FILL', [
      0, 0, 0,
      4000, 0, 0,
      4000, 2000, 0,
      2000, 2000, 0,
      2000, 4000, 0,
      0, 4000, 0,
    ]),
  ])
  const plan = planDxfImport(document, FACE_RULES)

  assert.equal(plan.skipped.length, 0, JSON.stringify(plan.skipped))
  assert.equal(plan.faces.length, 4, '6 个顶点 → 4 个三角形')
  assert.ok(plan.faces.every((face) => face.corners.length === 3))
  assert.ok(plan.faces.every((face) => face.triangulated), '都标记为三角化产出')
  assert.equal(plan.stats.triangulated, 4)

  const area = plan.faces.reduce((total, face) => total + triangleArea(face.corners), 0)
  assert.ok(Math.abs(area - 12) < 1e-9, `面积和应为 12 m²，实际 ${area}`)
  // 三角化数一并进按层统计。
  assert.equal(plan.stats.layers.find((layer) => layer.name === 'FILL')?.triangulated, 4)
})

test('面：不闭合的多段线在面图层上跳过，原因指向"闭合 / 改目标"', async () => {
  const document = await drawingOf([
    {
      kind: 'polyline',
      rawType: 'LWPOLYLINE',
      layer: 'FILL',
      points: [0, 0, 4000, 0, 4000, 4000],
      closed: false,
    },
  ])
  const plan = planDxfImport(document, FACE_RULES)

  assert.equal(plan.faces.length, 0)
  assert.equal(plan.skipped[0]?.code, 'polyline-too-short')
  assert.match(plan.skipped[0]?.reason ?? '', /闭合/)
})

test('面：自交轮廓跳过（耳切结果会重叠，面积和大于原面积）', async () => {
  // "8" 字形：两条对角交叉的四边形（顶点顺序让边相交）。
  const document = await drawingOf([
    closedPolyline('FILL', [
      0, 0, 0,
      4000, 4000, 0,
      4000, 0, 0,
      0, 4000, 0,
    ]),
  ])
  const plan = planDxfImport(document, FACE_RULES)

  assert.equal(plan.faces.length, 0, '自交四边形不能建面')
  assert.equal(plan.skipped[0]?.code, 'polygon-not-simple')
  assert.match(plan.skipped[0]?.reason ?? '', /自交/)
})

/* ───────────────────────────── 3DFACE ───────────────────────────── */

test('面：3DFACE 3 点 → 三角面（真实 Z 逐点保留）', async () => {
  const document = await drawingOf([
    {
      kind: 'face3d',
      rawType: '3DFACE',
      layer: 'FILL',
      points: [],
      points3d: [0, 0, 1000, 4000, 0, 1250, 0, 3000, 1500],
    },
  ])
  const plan = planDxfImport(document, FACE_RULES)

  assert.equal(plan.faces.length, 1)
  assert.deepEqual(plan.faces[0]!.corners, [
    [0, 0, 1],
    [4, 0, 1.25],
    [0, 3, 1.5],
  ])
  assert.equal(plan.stats.triangles, 1)
})

test('面：3DFACE 4 点 → 四角面；5 点 → 跳过并说明"用 HATCH"', async () => {
  const four = await drawingOf([
    {
      kind: 'face3d',
      rawType: '3DFACE',
      layer: 'FILL',
      points: [],
      points3d: [0, 0, 0, 4000, 0, 0, 4000, 4000, 0, 0, 4000, 0],
    },
  ])
  assert.equal(planDxfImport(four, FACE_RULES).faces[0]?.corners.length, 4)

  const five = await drawingOf([
    {
      kind: 'face3d',
      rawType: '3DFACE',
      layer: 'FILL',
      points: [],
      points3d: [0, 0, 0, 4000, 0, 0, 4000, 4000, 0, 0, 4000, 0, 2000, 2000, 0],
    },
  ])
  const plan = planDxfImport(five, FACE_RULES)
  assert.equal(plan.faces.length, 0)
  assert.equal(plan.skipped[0]?.code, 'face-vertex-count-invalid')
  assert.match(plan.skipped[0]?.reason ?? '', /HATCH/)
})

/* ───────────────────────────── HATCH ───────────────────────────── */

test('面：HATCH 单环 4 点 → 四角面；z 取环上的 z', async () => {
  const document = await drawingOf([
    { kind: 'hatch', rawType: 'HATCH', layer: 'FILL', points: [], loops: [square(4000, 3200)] },
  ])
  const plan = planDxfImport(document, FACE_RULES)

  assert.equal(plan.skipped.length, 0)
  assert.equal(plan.faces.length, 1)
  assert.deepEqual(plan.faces[0]!.corners[0], [0, 0, 3.2])
})

test('面：HATCH 多环（带洞）整图元跳过，原因写明归 P6.3', async () => {
  const document = await drawingOf([
    {
      kind: 'hatch',
      rawType: 'HATCH',
      layer: 'FILL',
      points: [],
      loops: [
        square(4000),
        [
          [1000, 1000, 0],
          [2000, 1000, 0],
          [2000, 2000, 0],
          [1000, 2000, 0],
        ],
      ],
    },
  ])
  const plan = planDxfImport(document, FACE_RULES)

  assert.equal(plan.faces.length, 0, '带洞区域不建面（不静默只取外环）')
  assert.equal(plan.skipped[0]?.code, 'hatch-holes-unsupported')
  assert.match(plan.skipped[0]?.reason ?? '', /P6\.3/)
  assert.match(plan.skipped[0]?.reason ?? '', /岛|island/i)
})

test('面：HATCH 单环 n>4 → 三角化（圆形填充按弦离散后的多边形）', async () => {
  // 12 边形（每 30°）：面积 = 0.5·12·r²·sin(30°)。
  const radius = 3000
  const loop: DraftLoop = Array.from({ length: 12 }, (_, index) => {
    const angle = (index * Math.PI) / 6
    return [radius * Math.cos(angle), radius * Math.sin(angle), 0] as const
  })
  const document = await drawingOf([
    { kind: 'hatch', rawType: 'HATCH', layer: 'FILL', points: [], loops: [loop], arcApprox: true },
  ])
  const plan = planDxfImport(document, FACE_RULES)

  assert.equal(plan.faces.length, 10, '12 个顶点 → 10 个三角形')
  const expected = 0.5 * 12 * (radius / 1000) ** 2 * Math.sin(Math.PI / 6)
  const area = plan.faces.reduce((total, face) => total + triangleArea(face.corners), 0)
  assert.ok(Math.abs(area - expected) < 1e-9, `面积和应为 ${expected} m²，实际 ${area}`)
})

test('面：HATCH 环顶点不足 / 缺 loops → 跳过并说明', async () => {
  const degenerate = await drawingOf([
    { kind: 'hatch', rawType: 'HATCH', layer: 'FILL', points: [], loops: [[[0, 0, 0], [1, 0, 0]]] },
  ])
  // 契约层已经丢掉"少于 3 点"的环（`DraftEntity.loops` 的 sanitize）：
  // 走到导入层时它已经等于"没有可用边界环"。
  assert.equal(planDxfImport(degenerate, FACE_RULES).skipped[0]?.code, 'geometry-invalid')

  const missing = await drawingOf([
    { kind: 'hatch', rawType: 'HATCH', layer: 'FILL', points: [] },
  ])
  assert.equal(planDxfImport(missing, FACE_RULES).skipped[0]?.code, 'geometry-invalid')
})

/* ───────────────────────── 真实 Z / zOffset / 单位 ───────────────────────── */

test('面：真实 Z × 单位比例 + zOffset 三层叠加', async () => {
  const document = await drawingOf([
    {
      kind: 'face3d',
      rawType: '3DFACE',
      layer: 'FILL',
      points: [],
      // mm 单位的真实 Z：3000 mm = 3 m。
      points3d: [0, 0, 3000, 4000, 0, 3000, 0, 3000, 3000],
    },
  ])
  const plan = planDxfImport(document, {
    units: 'mm',
    layers: { FILL: { target: 'surface', zOffset: 0.5 } },
  })
  // 3 m + 0.5 m 偏移 = 3.5 m；xy 按 mm → m。
  assert.deepEqual(plan.faces[0]!.corners[0], [0, 0, 3.5])
  assert.deepEqual(plan.faces[0]!.corners[1], [4, 0, 3.5])
  assert.ok(plan.notes.some((note) => note.includes('zOffset')))
})

test('单位：rules.units 缺省时按 $INSUNITS 预填（mm / m / in）', async () => {
  const triangle: DraftEntity = {
    kind: 'face3d',
    rawType: '3DFACE',
    layer: 'FILL',
    points: [],
    points3d: [0, 0, 0, 1000, 0, 0, 0, 1000, 0],
  }
  for (const [insunits, firstX] of [
    [4, 1],
    [6, 1000],
    [1, 25.4],
  ] as const) {
    const document = await drawingOf([triangle], insunits)
    const plan = planDxfImport(document, {
      layers: { FILL: { target: 'surface' } },
    })
    assert.equal(plan.stats.units, insunits === 4 ? 'mm' : insunits === 6 ? 'm' : 'in')
    assert.deepEqual(plan.faces[0]!.corners[1], [firstX, 0, 0], `$INSUNITS=${insunits}`)
    assert.ok(
      plan.notes.some((note) => note.includes('$INSUNITS')),
      'note 要说明单位来自图纸变量预填',
    )
  }
})

test('单位：$INSUNITS 为 0 / 未知枚举时要求显式给 units（不猜）', async () => {
  const documentWithout = await drawingOf([
    { kind: 'face3d', rawType: '3DFACE', layer: 'FILL', points: [], points3d: [0, 0, 0, 1, 0, 0, 0, 1, 0] },
  ])
  assert.throws(
    () => planDxfImport(documentWithout, FACE_RULES_BLANK),
    (error: unknown) => error instanceof DxfRulesError && error.code === 'dxf-units-required',
  )

  // 3 = 英里、10 = 码、21 = 美制测量英尺：都不在五种里，也不近似。
  for (const insunits of [0, 3, 10, 21, 99]) {
    const document = await drawingOf(
      [{ kind: 'face3d', rawType: '3DFACE', layer: 'FILL', points: [], points3d: [0, 0, 0, 1, 0, 0, 0, 1, 0] }],
      insunits,
    )
    assert.throws(
      () => planDxfImport(document, FACE_RULES_BLANK),
      (error: unknown) => error instanceof DxfRulesError && error.code === 'dxf-units-required',
      `$INSUNITS=${insunits} 应要求显式单位`,
    )
  }
})

/* ─────────────────────────── 面与梁共用结点 ─────────────────────────── */

test('吸附：面的角点与梁端点共用同一坐标（面真的搭在梁上）', async () => {
  const document = await drawingOf([
    { kind: 'line', rawType: 'LINE', layer: 'BEAM', points: [0, 0, 4000, 0] },
    closedPolyline('FILL', [0, 0, 0, 4000, 0, 0, 4000, 4000, 0, 0, 4000, 0]),
  ])
  const plan = planDxfImport(document, {
    units: 'mm',
    snapTolerance: 0.001,
    layers: {
      BEAM: { target: 'frame' },
      FILL: { target: 'surface' },
    },
  })

  assert.equal(plan.faces.length, 1)
  // 梁端 (4, 0, 0) 与面角点 (4, 0, 0) 是同一坐标 → 派生 nodeKey 会合并。
  assert.deepEqual(plan.frames[0]!.points[1], [4, 0, 0])
  assert.deepEqual(plan.faces[0]!.corners[1], [4, 0, 0])
})

test('吸附：容差过大把轮廓顶点并掉后点名跳过（不是静默建一块错面）', async () => {
  const document = await drawingOf([
    // 3 个顶点里有 2 个相距 0.5 mm，1 mm 容差会并成一个点。
    {
      kind: 'face3d',
      rawType: '3DFACE',
      layer: 'FILL',
      points: [],
      points3d: [0, 0, 0, 4000, 0, 0, 4000.5, 0.2, 0],
    },
  ])
  const plan = planDxfImport(document, { ...FACE_RULES, snapTolerance: 0.001 })

  assert.equal(plan.faces.length, 0)
  assert.equal(plan.skipped[0]?.code, 'polygon-degenerate')
  assert.match(plan.skipped[0]?.reason ?? '', /吸附/)
})

/* ─────────────────────────── 去重 / 报告 ─────────────────────────── */

test('面：同层完全相同的两个面只保留一个，并计入 duplicates', async () => {
  const document = await drawingOf([
    { kind: 'hatch', rawType: 'HATCH', layer: 'FILL', points: [], loops: [square(4000)] },
    { kind: 'hatch', rawType: 'HATCH', layer: 'FILL', points: [], loops: [square(4000)] },
  ])
  const plan = planDxfImport(document, FACE_RULES)

  assert.equal(plan.faces.length, 1)
  assert.equal(plan.duplicates, 1)
  assert.equal(plan.stats.layers.find((layer) => layer.name === 'FILL')?.duplicates, 1)
})

test('面：图层目标是面时，LINE 跳过并提示改目标（不是静默丢）', async () => {
  const document = await drawingOf([
    { kind: 'line', rawType: 'LINE', layer: 'FILL', points: [0, 0, 4000, 0] },
  ])
  const plan = planDxfImport(document, FACE_RULES)

  assert.equal(plan.faces.length, 0)
  assert.equal(plan.skipped[0]?.code, 'kind-unsupported')
  assert.match(plan.skipped[0]?.reason ?? '', /面/)
})

test('面：没有 sectionId / materialId 时记 note（不编厚度与材料）', async () => {
  const document = await drawingOf([
    { kind: 'hatch', rawType: 'HATCH', layer: 'FILL', points: [], loops: [square()] },
  ])
  const plan = planDxfImport(document, { units: 'mm', layers: { FILL: { target: 'surface' } } })

  assert.equal(plan.faces[0]!.sectionId, undefined)
  assert.ok(
    plan.notes.some((note) => note.includes('面图层缺少') && note.includes('thickness')),
    plan.notes.join(' | '),
  )
})

/* ─────────────────────── 三角化单元（triangulate.ts）─────────────────────── */

test('三角化：凸多边形面积和 = 原面积，三角形数 = n − 2', () => {
  const polygon = [
    [0, 0, 0],
    [4, 0, 0],
    [5, 2, 0],
    [4, 4, 0],
    [1, 3, 0],
  ] as const
  const result = triangulatePolygon(polygon)
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.triangles.length, 3)
  const sum = result.triangles.reduce((total, triangle) => total + area3(triangle), 0)
  assert.ok(Math.abs(sum - result.area) < 1e-12)
})

test('三角化：凹多边形也能正确切（耳不能跨出轮廓）', () => {
  // 箭头形：凹点在 (2,2)。
  const polygon = [
    [0, 0, 0],
    [4, 0, 0],
    [2, 2, 0],
    [4, 4, 0],
    [0, 4, 0],
  ] as const
  const result = triangulatePolygon(polygon)
  assert.equal(result.ok, true)
  if (!result.ok) return
  const sum = result.triangles.reduce((total, triangle) => total + area3(triangle), 0)
  assert.ok(Math.abs(sum - result.area) < 1e-12)
  // 原面积 = 正方形 16 − 两个直角三角形 (2×2/2)×2 = 16 − 4 = 12。
  assert.ok(Math.abs(result.area - 12) < 1e-12, `面积应为 12，实际 ${result.area}`)
})

test('三角化：不共面 / 零面积 / 自交 / 顶点不足 都显式拒绝（带可读原因）', () => {
  const nonPlanar = triangulatePolygon([
    [0, 0, 0],
    [4, 0, 0],
    [4, 4, 0],
    [0, 4, 1],
  ])
  assert.equal(nonPlanar.ok, false)
  if (!nonPlanar.ok) assert.equal(nonPlanar.code, 'polygon-non-planar')

  const degenerate = triangulatePolygon([
    [0, 0, 0],
    [2, 0, 0],
    [4, 0, 0],
    [6, 0, 0],
  ])
  assert.equal(degenerate.ok, false)
  if (!degenerate.ok) assert.equal(degenerate.code, 'polygon-degenerate')

  const selfIntersect = triangulatePolygon([
    [0, 0, 0],
    [4, 4, 0],
    [4, 0, 0],
    [0, 4, 0],
  ])
  assert.equal(selfIntersect.ok, false)
  if (!selfIntersect.ok) assert.equal(selfIntersect.code, 'polygon-not-simple')

  const tooShort = triangulatePolygon([
    [0, 0, 0],
    [1, 0, 0],
  ])
  assert.equal(tooShort.ok, false)
  if (!tooShort.ok) assert.equal(tooShort.code, 'polygon-too-short')
})

test('三角化：重复相邻顶点也拒绝（零长度边）', () => {
  const result = triangulatePolygon([
    [0, 0, 0],
    [0, 0, 0],
    [4, 0, 0],
    [0, 4, 0],
  ])
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.code, 'polygon-degenerate')
})

/* ───────────────────────────── 工具 ───────────────────────────── */

const FACE_RULES_BLANK: DxfImportRules = {
  layers: { FILL: { target: 'surface' } },
}

function area3(triangle: readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]]): number {
  const [a, b, c] = triangle
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const
  const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const
  const nx = ab[1] * ac[2] - ab[2] * ac[1]
  const ny = ab[2] * ac[0] - ab[0] * ac[2]
  const nz = ab[0] * ac[1] - ab[1] * ac[0]
  return Math.hypot(nx, ny, nz) / 2
}

function triangleArea(corners: readonly (readonly [number, number, number])[]): number {
  if (corners.length !== 3) return 0
  return area3([corners[0]!, corners[1]!, corners[2]!])
}
