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

import { derivationGeometryCounts, deriveAnalysisModel, probeFrameCoverIndex } from './derive.ts'
import type { DerivationGeometryCounts, DerivationResult } from './derive.ts'
import type { StructMember, StructModel } from './model.ts'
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

/** 仅给边覆盖索引探针用的最小 frame 构件。 */
function frameMember(id: number, start: Point3, end: Point3): StructMember {
  return { id, kind: 'frame', points: [start, end] }
}

/** 给虚面挂一条面荷载样式，并按 `cases` 重复引用（几何不变）。 */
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

type DistributionMode = 'auto' | 'one-way' | 'two-way'

/** 同一虚面按多个分配模式分别建样式 / 工况（验证按模式分键与跨模式并集）。 */
function loadedModelWithModes(
  corners: readonly Point3[],
  modes: readonly DistributionMode[],
): StructModel {
  const patterns: LoadPattern[] = []
  const loadCases: DocumentLoadCase[] = []
  for (const [index, mode] of modes.entries()) {
    const patternName = `样式 ${index + 1}`
    patterns.push({
      id: 10 + index,
      name: patternName,
      kind: 'live',
      loads: [
        {
          kind: 'surface',
          member: FACE_ID,
          direction: 'global-Z',
          q: -10_000,
          transfer: { target: 'frames', distribution: mode },
        },
      ],
    })
    loadCases.push({
      name: `工况 ${index + 1}`,
      type: 'linear-static',
      loads: [{ pattern: patternName, factor: 1 }],
      spec: { type: 'linear-static' },
    })
  }
  return { ...slabModel(corners), patterns, loadCases }
}

/** 同一虚面被一个施工阶段工况的 N 个阶段反复引用（几何不变）。 */
function stagedLoadedModel(corners: readonly Point3[], stageCount: number): StructModel {
  const base = loadedModel(corners, { cases: 0 })
  const stages = Array.from({ length: stageCount }, (_, index) => ({
    name: `阶段 ${index + 1}`,
    activates: index === 0 ? [2, 3, 4, 5] : [],
    loads: [{ pattern: PATTERN_NAME, factor: 1 }],
  }))
  return {
    ...base,
    loadCases: [
      {
        name: '施工阶段',
        type: 'staged-construction',
        spec: { type: 'staged-construction', stages },
      } as DocumentLoadCase,
    ],
  }
}

/** 两次计数快照的差值（测试只关心本次调用新增的计数）。 */
function geometryDelta(
  before: DerivationGeometryCounts,
  after: DerivationGeometryCounts,
): DerivationGeometryCounts {
  return {
    frameCoverIndexBuilds: after.frameCoverIndexBuilds - before.frameCoverIndexBuilds,
    planProfileComputations: after.planProfileComputations - before.planProfileComputations,
    planProfileCacheHits: after.planProfileCacheHits - before.planProfileCacheHits,
    planCoverComputations: after.planCoverComputations - before.planCoverComputations,
    planCoverCacheHits: after.planCoverCacheHits - before.planCoverCacheHits,
    planCoverCacheWrites: after.planCoverCacheWrites - before.planCoverCacheWrites,
    loadProfileComputations: after.loadProfileComputations - before.loadProfileComputations,
    loadCoverComputations: after.loadCoverComputations - before.loadCoverComputations,
  }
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

/** 构件 → 结点坐标的归一化字符串集合（用于比较“跨模式并集”）。 */
function nodeKeySets(result: DerivationResult): Map<number, Set<string>> {
  const sets = new Map<number, Set<string>>()
  for (const [memberId, coords] of splitNodeCoords(result)) {
    const keys = new Set<string>()
    for (const point of coords) {
      keys.add(point.map((value) => value.toFixed(9)).join(','))
    }
    sets.set(memberId, keys)
  }
  return sets
}

function canonicalNodeKeys(
  sets: ReadonlyMap<number, ReadonlySet<string>>,
): readonly (readonly [number, readonly string[]])[] {
  return [...sets.entries()]
    .sort(([left], [right]) => left - right)
    .map(([memberId, keys]) => [memberId, [...keys].sort()] as const)
}

function unionNodeKeySets(results: readonly DerivationResult[]): Map<number, Set<string>> {
  const union = new Map<number, Set<string>>()
  for (const result of results) {
    for (const [memberId, keys] of nodeKeySets(result)) {
      const existing = union.get(memberId) ?? new Set<string>()
      for (const key of keys) existing.add(key)
      union.set(memberId, existing)
    }
  }
  return union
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

test('B-02：多个工况重复引用同一样式不改变切点，且切分计划的几何计算次数与工况数无关', () => {
  const before = derivationGeometryCounts()
  const once = deriveAnalysisModel(loadedModel(RECT_6x4, { cases: 1 }))
  const onceCounts = derivationGeometryCounts()
  const manyCases = deriveAnalysisModel(loadedModel(RECT_6x4, { cases: 8 }))
  const manyCounts = derivationGeometryCounts()
  const onceDelta = geometryDelta(before, onceCounts)
  const manyDelta = geometryDelta(onceCounts, manyCounts)

  assert.deepEqual(
    splitNodeCoords(manyCases),
    splitNodeCoords(once),
    '重复工况只能复用同一份切分几何，不能改变梁上的切点',
  )
  // 夹具本身要真的发生切分，否则上面的“一致”退化成两个空集合一致。
  assert.equal(once.memberToElements.get(2)?.length, 3, '6×4 双向板长边切 3 段')
  assert.equal(once.memberToElements.get(3)?.length, 2, '6×4 双向板短边切 2 段')
  assert.equal(manyCases.memberToElements.get(2)?.length, 3)
  assert.equal(manyCases.memberToElements.get(3)?.length, 2)

  // 旧实现在这里会按 8 个工况各算一遍 profiles / 覆盖查询；现在计划侧只按
  // (虚面, 分配模式) 算一次，计数必须与工况数无关。实际导荷路径仍要按工况
  // 乘集度，那条路径的计数不在这里断言。
  assert.equal(onceDelta.planProfileComputations, 1)
  assert.equal(manyDelta.planProfileComputations, 1)
  assert.equal(onceDelta.planCoverComputations, 4, '6×4 双向板四条边各查一次覆盖')
  assert.equal(manyDelta.planCoverComputations, 4)
  assert.equal(onceDelta.planCoverCacheWrites, 4)
  assert.equal(manyDelta.planCoverCacheWrites, 4)
  assert.equal(manyDelta.planProfileCacheHits, 7, '8 个工况只有 1 个模式未命中')
  assert.equal(onceDelta.frameCoverIndexBuilds, 1)
  assert.equal(manyDelta.frameCoverIndexBuilds, 1, '重复工况不重建索引')
})

test('B-02：施工阶段反复引用同一样式时，切分计划的几何计算次数与阶段数无关', () => {
  const before = derivationGeometryCounts()
  const oneStage = deriveAnalysisModel(stagedLoadedModel(RECT_6x4, 1))
  const oneCounts = derivationGeometryCounts()
  const fourStages = deriveAnalysisModel(stagedLoadedModel(RECT_6x4, 4))
  const fourCounts = derivationGeometryCounts()
  const oneDelta = geometryDelta(before, oneCounts)
  const fourDelta = geometryDelta(oneCounts, fourCounts)

  assert.deepEqual(
    splitNodeCoords(fourStages),
    splitNodeCoords(oneStage),
    '阶段引用只复用切分几何，不改变切点',
  )
  assert.equal(oneDelta.planProfileComputations, 1)
  assert.equal(fourDelta.planProfileComputations, 1)
  assert.equal(oneDelta.planCoverComputations, 4)
  assert.equal(fourDelta.planCoverComputations, 4)
  assert.equal(fourDelta.planProfileCacheHits, 3, '4 个阶段只有 1 个模式未命中')
  assert.equal(fourDelta.frameCoverIndexBuilds, 1)
})

test('B-02：同一虚面同时以 auto 与 two-way / one-way 引用时按模式分键，折点为跨模式并集', () => {
  const rectangle: readonly Point3[] = [
    [0, 0, 0],
    [9, 0, 0],
    [9, 3, 0],
    [0, 3, 0],
  ]
  const trapezoid: readonly Point3[] = [
    [0, 0, 0],
    [6, 0, 0],
    [6, 4, 0],
    [0, 3, 0],
  ]
  const scenarios: readonly {
    readonly label: string
    readonly corners: readonly Point3[]
    readonly modes: readonly [DistributionMode, DistributionMode]
  }[] = [
    { label: 'auto + two-way', corners: rectangle, modes: ['auto', 'two-way'] },
    { label: 'auto + one-way', corners: trapezoid, modes: ['auto', 'one-way'] },
  ]

  for (const { label, corners, modes } of scenarios) {
    const [first, second] = modes
    const firstOnly = deriveAnalysisModel(loadedModelWithModes(corners, [first]))
    const secondOnly = deriveAnalysisModel(loadedModelWithModes(corners, [second]))
    const expected = canonicalNodeKeys(unionNodeKeySets([firstOnly, secondOnly]))

    const beforeForward = derivationGeometryCounts()
    const forward = deriveAnalysisModel(loadedModelWithModes(corners, modes))
    const forwardDelta = geometryDelta(beforeForward, derivationGeometryCounts())
    assert.deepEqual(
      canonicalNodeKeys(nodeKeySets(forward)),
      expected,
      `${label}：两种模式必须各自参与切分，折点取并集`,
    )
    assert.equal(
      forwardDelta.planProfileComputations,
      2,
      `${label}：缓存键必须含 distribution，不能按 faces 合并成一次`,
    )

    const reverse = deriveAnalysisModel(loadedModelWithModes(corners, [second, first]))
    assert.deepEqual(
      canonicalNodeKeys(nodeKeySets(reverse)),
      expected,
      `${label}：模式出现顺序不能改变并集结果`,
    )
  }
})

test('B-02：没有 target=frames 的面荷载时不构建边覆盖索引（惰性）', () => {
  const before = derivationGeometryCounts()
  deriveAnalysisModel(slabModel(RECT_6x4))
  const noLoad = derivationGeometryCounts()
  assert.equal(
    geometryDelta(before, noLoad).frameCoverIndexBuilds,
    0,
    '没有荷载工况时不应建索引',
  )

  deriveAnalysisModel(loadedModel(RECT_6x4, { transfer: { target: 'joints' } }))
  const jointsOnly = derivationGeometryCounts()
  assert.equal(
    geometryDelta(noLoad, jointsOnly).frameCoverIndexBuilds,
    0,
    "target='joints' 不经过边覆盖查询，也不应建索引",
  )
})

/* ───────────────────────── one-way 的真实几何 ───────────────────────── */

test('B-02：矩形 one-way 不产生内部折点', () => {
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

test('B-02：多工况引用同一缺口/重叠虚面时，错误指向首次触发工况与第一个失败边，失败不写缓存', () => {
  const base = loadedModel(RECT_6x4, { cases: 3 })
  const gap: StructModel = {
    ...base,
    members: [
      ...base.members.filter((member) => member.id !== 3),
      { id: 92, kind: 'frame', sectionId: 'sec-5', points: [[6, 0, 0], [6, 2, 0]] },
    ],
  }
  const overlap: StructModel = {
    ...base,
    members: [
      ...base.members,
      { id: 93, kind: 'frame', sectionId: 'sec-5', points: [[6, 0, 0], [6, 2, 0]] },
    ],
  }
  const scenarios: readonly {
    readonly label: string
    readonly model: StructModel
    readonly reason: RegExp
  }[] = [
    { label: '缺口', model: gap, reason: /没有梁 \/ 柱构件覆盖/ },
    { label: '重叠', model: overlap, reason: /重叠覆盖/ },
  ]

  for (const { label, model, reason } of scenarios) {
    const before = derivationGeometryCounts()
    let message = ''
    try {
      deriveAnalysisModel(model)
    } catch (error) {
      message = (error as Error).message
    }
    const delta = geometryDelta(before, derivationGeometryCounts())
    assert.match(message, /load-only-edge-unsupported/, `${label} 必须显式失败`)
    assert.match(message, reason, label)
    assert.match(message, /工况 1/, `${label}：错误 label 必须是首次触发该边的工况`)
    assert.doesNotMatch(message, /工况 [23]/, `${label}：后续工况不应抢到错误 label`)
    assert.match(message, /\(6, 0, 0\) → \(6, 4, 0\)/, `${label}：必须报第一个失败边（右边）`)
    assert.equal(delta.planCoverComputations, 2, `${label}：底边成功 + 右边失败`)
    assert.equal(
      delta.planCoverCacheWrites,
      1,
      `${label}：只缓存成功的底边，失败边不写缓存`,
    )

    // 第二次派生仍会重新计算并失败：失败结果没有被任何跨派生缓存留下。
    const secondBefore = derivationGeometryCounts()
    try {
      deriveAnalysisModel(model)
    } catch {
      // 预期仍失败；这里只观察计数。
    }
    const secondDelta = geometryDelta(secondBefore, derivationGeometryCounts())
    assert.equal(secondDelta.planCoverComputations, 2, `${label}：第二次派生仍重算失败边`)
  }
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

/* ───────────────────────── 索引决策分支（探针） ───────────────────────── */

test('B-02 探针：退化范围（gridUsable=false）时退回全量候选', () => {
  const members: StructMember[] = [
    frameMember(1, [0, 0, 0], [0, 0, 0]),
    frameMember(2, [0, 0, 0], [0, 0, 0]),
  ]
  const result = probeFrameCoverIndex(
    members,
    [{ start: [0, 0, 0], end: [2, 0, 0] }],
    NODE_SNAP_TOLERANCE,
  )
  assert.equal(result.gridUsable, false)
  assert.equal(result.entryCount, 2)
  assert.equal(result.alwaysCount, 0)
  assert.equal(result.queries[0]?.fallback, 'grid-unavailable')
  assert.deepEqual(result.queries[0]?.candidates, [1, 2])
})

test('B-02 探针：含 NaN / Infinity 端点的构件仍进入候选，不因入不了格被删', () => {
  const members: StructMember[] = [
    frameMember(1, [0, 0, 0], [1, 0, 0]),
    frameMember(2, [Number.NaN, 0, 0], [1, 0, 0]),
    frameMember(3, [0, 0, 0], [Number.POSITIVE_INFINITY, 0, 0]),
  ]
  const result = probeFrameCoverIndex(
    members,
    [{ start: [0, 0, 0], end: [1, 0, 0] }],
    NODE_SNAP_TOLERANCE,
  )
  assert.equal(result.gridUsable, true)
  assert.equal(result.entryCount, 3)
  assert.equal(result.alwaysCount, 2, '两个非有限端点构件走 always 候选')
  assert.equal(result.queries[0]?.fallback, undefined)
  assert.deepEqual(result.queries[0]?.candidates, [1, 2, 3])
})

test('B-02 探针：网格命中时只返回与边包围盒相交的候选，远处杆件被排除', () => {
  const members: StructMember[] = [
    frameMember(1, [0, 0, 0], [4, 0, 0]),
    frameMember(2, [0, 0, 100], [4, 0, 100]),
  ]
  const result = probeFrameCoverIndex(
    members,
    [{ start: [0, 0, 0], end: [4, 0, 0] }],
    NODE_SNAP_TOLERANCE,
  )
  assert.equal(result.gridUsable, true)
  assert.equal(result.queries[0]?.fallback, undefined)
  assert.deepEqual(
    result.queries[0]?.candidates,
    [1],
    '远处杆件不应进入候选（旧实现会对每条边遍历全部构件）',
  )
})

test('B-02 探针：入格 / 查询格数上限按设计退回全量候选', () => {
  const members: StructMember[] = [
    frameMember(1, [0, 0, 0], [10, 0, 0]),
    frameMember(2, [0, 0, 0], [0, 0, 0]),
  ]
  const query = { start: [0, 0, 0] as Point3, end: [10, 0, 0] as Point3 }
  const candidates = [1, 2]

  // 单根跨 2 格、上限 1：该构件进入 always（每次查询都参与，不会漏选）。
  const perEntry = probeFrameCoverIndex(members, [query], NODE_SNAP_TOLERANCE, {
    maxCellsPerEntry: 1,
  })
  assert.equal(perEntry.gridUsable, true)
  assert.equal(perEntry.alwaysCount, 1)
  assert.equal(perEntry.queries[0]?.fallback, undefined)
  assert.deepEqual(perEntry.queries[0]?.candidates, candidates)

  // 入格总量上限 0：放弃网格，查询退回全量候选。
  const insertion = probeFrameCoverIndex(members, [query], NODE_SNAP_TOLERANCE, {
    maxInsertions: 0,
  })
  assert.equal(insertion.gridUsable, false)
  assert.equal(insertion.queries[0]?.fallback, 'grid-unavailable')
  assert.deepEqual(insertion.queries[0]?.candidates, candidates)

  // 查询格数上限 1：网格保留，但本次查询退回全量候选。
  const queryLimit = probeFrameCoverIndex(members, [query], NODE_SNAP_TOLERANCE, {
    maxQueryCells: 1,
  })
  assert.equal(queryLimit.gridUsable, true)
  assert.equal(queryLimit.queries[0]?.fallback, 'query-cell-limit')
  assert.deepEqual(queryLimit.queries[0]?.candidates, candidates)

  // 非法容差 / 非法边同样退回全量候选，而不是返回空集合。
  const invalid = probeFrameCoverIndex(members, [query], -1)
  assert.equal(invalid.queries[0]?.fallback, 'invalid-edge')
  assert.deepEqual(invalid.queries[0]?.candidates, candidates)
})
