/**
 * B-02 回归：load-only 虚面的切分计划去重与边覆盖候选索引。
 *
 * 两件事必须同时成立：
 *  - 同一虚面（同一分配模式）被多个工况 / 样式引用反复命中时，折点与覆盖梁
 *    只算一次，且派生结果与只引用一次时逐位一致；
 *  - 边覆盖查询从“遍历全部杆件”变成“先按包围盒预筛”，但覆盖 / 缺口 / 重叠
 *    的判定语义、以及 `one-way` 在非矩形虚面上确实产生内部折点这一事实都不变。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { NODE_SNAP_TOLERANCE } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLoadCase,
  LoadPattern,
  Point3,
  SurfaceLoad,
} from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModel } from './derive.ts'
import type { DerivationResult } from './derive.ts'
import type { StructModel } from './model.ts'
import { materialOf, rectFrameSection, rectSurfaceSection } from './test-support.ts'

const C30 = materialOf({ id: 'mat-6', name: 'C30', kind: 'concrete', E: 3.0e10 })
const BEAM = rectFrameSection('sec-5', '梁 300×600', 'mat-6', 0.3, 0.6)
const VIRTUAL = rectSurfaceSection('sec-8', '虚面（不参刚，无壳厚）', 'mat-6', 0.2)
const PATTERN_NAME = '楼面荷载样式'
const FACE_ID = 1
const EDGE_BASE = 2

/** 一块 load-only 虚面 + 沿四条边的梁（member 1 是虚面，2..5 是梁）。 */
function slabModel(corners: readonly Point3[]): StructModel {
  return {
    name: '虚面切分计划',
    frameSections: [BEAM],
    surfaceSections: [VIRTUAL],
    materials: [C30],
    members: [
      {
        id: FACE_ID,
        kind: 'surface',
        surface: { behavior: 'none' },
        sectionId: 'sec-8',
        points: [corners[0]!, corners[2]!],
        corners,
      },
      ...corners.map((start, index) => ({
        id: EDGE_BASE + index,
        kind: 'frame' as const,
        sectionId: 'sec-5',
        points: [start, corners[(index + 1) % corners.length]!],
      })),
    ],
  }
}

/** 给虚面挂一条面荷载样式，并按 `cases` / `references` 重复引用（几何不变）。 */
function loadedModel(
  corners: readonly Point3[],
  options: {
    readonly transfer?: SurfaceLoad['transfer']
    readonly cases?: number
  } = {},
): StructModel {
  const load: SurfaceLoad = {
    kind: 'surface',
    member: FACE_ID,
    direction: 'global-Z',
    q: -10_000,
    ...(options.transfer === undefined ? {} : { transfer: options.transfer }),
  }
  const pattern: LoadPattern = {
    id: 10,
    name: PATTERN_NAME,
    kind: 'live',
    loads: [load],
  }
  const cases = options.cases ?? 1
  const loadCases: DocumentLoadCase[] = Array.from({ length: cases }, (_, caseIndex) => ({
    name: `工况 ${caseIndex + 1}`,
    type: 'linear-static' as const,
    loads: [{ pattern: PATTERN_NAME, factor: 1 }],
    spec: { type: 'linear-static' as const },
  }))
  return { ...slabModel(corners), patterns: [pattern], loadCases }
}

/** 构件 → 它派生出的结点坐标（切点位置改了这里一定看得出来）。 */
function splitNodeCoords(result: DerivationResult): ReadonlyMap<number, readonly Point3[]> {
  const coordsById = new Map<number, Point3>()
  for (const node of result.model.nodes) coordsById.set(node.id, node.coords)
  const geometry = new Map<number, readonly Point3[]>()
  for (const [memberId, nodeIds] of result.memberToNodes) {
    const coords: Point3[] = []
    for (const nodeId of nodeIds) {
      const coords3 = coordsById.get(nodeId)
      if (coords3 !== undefined) coords.push(coords3)
    }
    geometry.set(memberId, coords)
  }
  return geometry
}

/** 断言某构件的一组结点里存在给定坐标（容差 1e-9）。 */
function hasNode(result: DerivationResult, memberId: number, target: Point3): boolean {
  return (splitNodeCoords(result).get(memberId) ?? []).some(
    (coords) =>
      Math.abs(coords[0] - target[0]) <= 1e-9 &&
      Math.abs(coords[1] - target[1]) <= 1e-9 &&
      Math.abs(coords[2] - target[2]) <= 1e-9,
  )
}

const RECT_6x4: readonly Point3[] = [
  [0, 0, 0],
  [6, 0, 0],
  [6, 4, 0],
  [0, 4, 0],
]

/* ───────────────────────── 工况 / 样式去重 ───────────────────────── */

test('B-02：多个工况重复引用同一样式不改变切点（结果与只引用一次逐位一致）', () => {
  const once = deriveAnalysisModel(loadedModel(RECT_6x4, { cases: 1 }))
  const manyCases = deriveAnalysisModel(loadedModel(RECT_6x4, { cases: 8 }))

  assert.deepEqual(
    splitNodeCoords(manyCases),
    splitNodeCoords(once),
    '重复工况只能复用同一份切分几何，不能改变梁上的切点',
  )
  // 夹具本身要真的发生切分，否则上面的“一致”退化成两个空集合一致。
  assert.equal(once.memberToElements.get(2)?.length, 3, '6×4 双向板长边切 3 段')
  assert.equal(once.memberToElements.get(3)?.length, 2, '6×4 双向板短边切 2 段')
  assert.equal(manyCases.memberToElements.get(2)?.length, 3)
})

/* ───────────────────────── one-way 的真实几何 ───────────────────────── */

test('B-02：矩形 one-way 不产生内部折点（计划与校验器对矩形的跳过口径一致）', () => {
  const result = deriveAnalysisModel(
    loadedModel(RECT_6x4, { transfer: { target: 'frames', distribution: 'one-way' } }),
  )
  for (const memberId of [2, 3, 4, 5]) {
    assert.equal(
      result.memberToElements.get(memberId)?.length,
      1,
      `矩形单向板边梁 ${memberId} 不应被切分`,
    )
  }
})

test('B-02：非矩形 one-way 会产生内部折点，因此计划不能整体跳过 one-way', () => {
  // 梯形：边 1→2 的 y 从 0 到 4，角点 (0,3) 在它上面的投影是内部参数 0.75。
  const trapezoid: readonly Point3[] = [
    [0, 0, 0],
    [6, 0, 0],
    [6, 4, 0],
    [0, 3, 0],
  ]
  const result = deriveAnalysisModel(
    loadedModel(trapezoid, { transfer: { target: 'frames', distribution: 'one-way' } }),
  )
  assert.equal(result.memberToElements.get(3)?.length, 2, '边 1→2 在 y=3 处有内部折点')
  assert.ok(
    hasNode(result, 3, [6, 3, 0]),
    '内部折点应落在边梁 3 的 (6, 3, 0) 处，而不是被整体跳过',
  )
})

/* ───────────────────────── 候选索引语义 ───────────────────────── */

test('B-02：多根首尾相接的梁（含反向梁）仍按同一套覆盖判定与参数映射切分', () => {
  const base = loadedModel(RECT_6x4)
  // 底边（原 member 2，0→6）拆成两段：6 = 0→2，7 = 6→2（反向）。
  const model: StructModel = {
    ...base,
    members: [
      ...base.members.filter((member) => member.id !== 2),
      { id: 6, kind: 'frame', sectionId: 'sec-5', points: [[0, 0, 0], [2, 0, 0]] },
      { id: 7, kind: 'frame', sectionId: 'sec-5', points: [[6, 0, 0], [2, 0, 0]] },
    ],
  }
  const result = deriveAnalysisModel(model)

  assert.equal(result.memberToElements.get(6)?.length, 1, '第一段只覆盖到 t=1/3，折点落在端点')
  assert.equal(result.memberToElements.get(7)?.length, 2, '第二段内部包含 t=2/3 的折点')
  assert.ok(
    hasNode(result, 7, [4, 0, 0]),
    '反向梁的构件参数映射不能镜像：折点应在 x=4 而不是 x=2',
  )
})

test('B-02：候选索引不改变缺口 / 重叠的诊断', () => {
  const base = loadedModel(RECT_6x4)

  // 缺口：底边只覆盖一半。远处的干扰梁不能把缺口“补”上。
  const missingEdge: StructModel = {
    ...base,
    members: [
      ...base.members.filter((member) => member.id !== 2),
      { id: 89, kind: 'frame', sectionId: 'sec-5', points: [[0, 0, 0], [3, 0, 0]] },
      { id: 90, kind: 'frame', sectionId: 'sec-5', points: [[0, 0, 100], [6, 0, 100]] },
    ],
  }
  assert.throws(
    () => deriveAnalysisModel(missingEdge),
    /load-only-edge-unsupported[\s\S]*没有梁 \/ 柱构件覆盖/,
  )

  // 重叠：底边已经有一根完整梁，再叠一根 0→3 的梁。
  const overlapping: StructModel = {
    ...base,
    members: [
      ...base.members,
      { id: 91, kind: 'frame', sectionId: 'sec-5', points: [[0, 0, 0], [3, 0, 0]] },
    ],
  }
  assert.throws(
    () => deriveAnalysisModel(overlapping),
    /load-only-edge-unsupported[\s\S]*重叠覆盖/,
  )
})

test('B-02：边覆盖查询的容差边界与旧的全量扫描一致', () => {
  const square: readonly Point3[] = [
    [0, 0, 0],
    [4, 0, 0],
    [4, 4, 0],
    [0, 4, 0],
  ]
  // 底边梁在容差内偏离边线：仍应被识别为覆盖，并在跨中切分。
  const withinOffset = NODE_SNAP_TOLERANCE / 2
  const within = loadedModel(square)
  const withinModel: StructModel = {
    ...within,
    members: [
      ...within.members.filter((member) => member.id !== 2),
      {
        id: 6,
        kind: 'frame',
        sectionId: 'sec-5',
        points: [[0, withinOffset, 0], [4, withinOffset, 0]],
      },
    ],
  }
  const result = deriveAnalysisModel(withinModel)
  assert.equal(result.memberToElements.get(6)?.length, 2, '容差内的偏移梁仍覆盖底边并切分')

  // 超出容差的梁不算覆盖：预筛多选了也必须由投影判定拒绝，底边不应被切分。
  const beyondModel: StructModel = {
    ...within,
    members: [
      ...within.members.filter((member) => member.id !== 2),
      {
        id: 6,
        kind: 'frame',
        sectionId: 'sec-5',
        points: [[0, NODE_SNAP_TOLERANCE * 2, 0], [4, NODE_SNAP_TOLERANCE * 2, 0]],
      },
    ],
  }
  const beyondResult = deriveAnalysisModel(beyondModel)
  assert.equal(
    beyondResult.memberToElements.get(6)?.length,
    1,
    '超出容差的梁不算覆盖，不能被当成边梁切分',
  )
})
