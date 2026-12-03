/**
 * **v6 → v7 迁移不改 DXF 导出几何**的对拍（P27）。
 *
 * 背景：v7 joints 硬切前，DXF 导出读构件内联几何（`member.points / corners /
 * vertices`、顶层 `links[].positions`、`supports[].target`、`isolatedNodes`）。
 * 切换后只读 `document.joints` + `member.joints` + `support.joint`（ADR-0056）。
 * 这条测试取**迁移前的 v6 文档**，按迁移后 v7 文档导出，再与"v6 导出规则"
 * 的参考结果逐条比对：
 *
 * ```
 * v6 文档 ──migrateV6ToV7──▶ v7 文档 ──documentToDraftJson──▶ 图元
 *    └──── v6ReferenceEntities（冻结的 v6 映射口径）─────────────┘
 * ```
 *
 * 参考实现只复制**几何映射**（不做选项校验 / skipped / notes）：框架取
 * `points`、面取 `corners`、体块取 `vertices` + 线框棱表、连接取 `positions`、
 * 支座按 `{kind:'member-end'}` 取构件端点、结点按"构件控制点 + 连接端点 +
 * `isolatedNodes`"按坐标去重。它冻结了 P27 之前的导出结果，作为对拍基准。
 *
 * **判定强度**：这里要求图元数组**逐条、逐坐标相同**（比"集合相同"更严）。
 * 若将来 members 数组顺序变化导致实体顺序不同，比较可以退化为按
 * `(kind, layer, points)` 排序后的集合，但必须在评审报告中说明差异来源。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type {
  DocumentMember,
  DocumentLink,
  Point3,
  ProjectDocument,
  SixDof,
  Support,
} from '@building-in-one/bio-struct-analysis'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  migrateV6ToV7,
  memberAnchorPoints,
  nodeKey,
} from '@building-in-one/bio-struct-analysis'

import { documentToDraftJson } from './export-dxf.ts'

/* ───────────────────────────── v6 夹具（迁移前） ───────────────────────────── */

const CUBE: readonly Point3[] = [
  [10, 0, 0],
  [11, 0, 0],
  [11, 1, 0],
  [10, 1, 0],
  [10, 0, 1],
  [11, 0, 1],
  [11, 1, 1],
  [10, 1, 1],
]

const TET: readonly Point3[] = [
  [20, 0, 0],
  [21, 0, 0],
  [20, 1, 0],
  [20, 0, 1],
]

const SURFACE_CORNERS: readonly [Point3, Point3, Point3, Point3] = [
  [0, 0, 4],
  [4, 0, 4],
  [4, 3, 4],
  [0, 3, 4],
]

const C30 = { id: 1, name: 'C30', kind: 'concrete' as const, E: 3e10, nu: 0.2, density: 2500 }
const FRAME_SECTION = { id: 10, name: '400×400', shape: 'rect' as const, params: { b: 0.4, h: 0.4 } }
const SURFACE_SECTION = { id: 11, name: '板 t=200', shape: 'rect' as const, params: { thickness: 0.2 } }

/**
 * 与 `export-dxf.test.ts` 的 v7 夹具同几何的 **v6 形状**（迁移前的文档）。
 *
 * 构件 / 连接 id 不重叠（v7 把它们并进同一数组后仍必须文档内唯一）。
 */
function parityV6Document(): ProjectDocument {
  const members: DocumentMember[] = [
    {
      id: 1,
      kind: 'frame',
      name: 'F1',
      points: [
        [0, 0, 0],
        [6, 0, 0],
      ],
      sectionId: FRAME_SECTION.id,
      materialId: C30.id,
      groupIds: [1, 2],
    },
    {
      id: 2,
      kind: 'frame',
      name: 'F2',
      points: [
        [6, 0, 4],
        [6, 0, 0],
      ],
      sectionId: FRAME_SECTION.id,
      materialId: C30.id,
    },
    {
      id: 3,
      kind: 'surface',
      name: 'S1',
      // v6 的"构件锚点"是 corners[0] / corners[2]（支座按它定位）。
      points: [SURFACE_CORNERS[0], SURFACE_CORNERS[2]],
      corners: SURFACE_CORNERS,
      sectionId: SURFACE_SECTION.id,
      materialId: C30.id,
      groupIds: [1],
    },
    {
      id: 4,
      kind: 'solid',
      name: 'V1',
      points: [CUBE[0]!, CUBE[7]!],
      vertices: CUBE,
      materialId: C30.id,
      groupIds: [2],
    },
    {
      id: 5,
      kind: 'solid',
      name: 'V2',
      points: [TET[0]!, TET[3]!],
      vertices: TET,
      materialId: C30.id,
    },
    {
      id: 6,
      kind: 'frame',
      name: 'F3',
      points: [
        [2, 0, 0],
        [2, 0, 4],
      ],
      materialId: C30.id,
    },
  ]
  const links: DocumentLink[] = [
    {
      id: 7,
      name: 'L1',
      positions: [
        [6, 0, 0],
        [6, 0, 4],
      ],
      stiffness: [0, 0, 0, 0, 0, 1e6] as SixDof,
    },
    {
      id: 8,
      name: 'L2',
      positions: [
        [100, 0, 0],
        [101, 0, 0],
      ],
      stiffness: [1e6, 0, 0, 0, 0, 0] as SixDof,
    },
  ]
  const supports: Support[] = [
    { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
    { id: 2, target: { kind: 'member-end', member: 3, end: 'j' }, preset: 'fixed' },
  ]
  return {
    formatVersion: FORMAT_VERSION,
    guid: '0123456789012345678901' as ProjectDocument['guid'],
    name: 'P6.4 混合模型（v6 迁移前）',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 20,
    members,
    frameSections: [FRAME_SECTION, SURFACE_SECTION],
    surfaceSections: [],
    materials: [C30],
    groups: [
      { id: 1, kind: 'zone', name: 'A 区', membership: 'explicit', attributes: {} },
      { id: 2, kind: 'zone', name: 'B 区', membership: 'explicit', attributes: {} },
    ],
    supports,
    links,
    // 一个重复坐标（派生会合并）+ 一个真正孤立点；v7 里"无引用 joint"即孤立结点。
    isolatedNodes: [
      [30, 0, 0],
      [0, 0, 0],
    ],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/* ───────────────────────────── v6 导出参考映射（冻结口径） ───────────────────────────── */

interface ReferenceEntity {
  readonly kind: 'line' | 'polyline' | 'point'
  readonly layer: string
  readonly points: readonly number[]
  readonly source: string
  readonly sourceId: number
}

/** hex8 / tet4 的棱表：与导出映射同一套线框约定（冻结在测试里作对拍基准）。 */
const HEX8_EDGES: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 0],
  [4, 5],
  [5, 6],
  [6, 7],
  [7, 4],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
]
const TET4_EDGES: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 2],
  [2, 0],
  [0, 3],
  [1, 3],
  [2, 3],
]

/** 与导出映射同一精度口径（默认 6 位、-0 归一）。 */
function coord(value: number): number {
  const rounded = Number(value.toFixed(6))
  return Object.is(rounded, -0) ? 0 : rounded
}

function flat2(points: readonly Point3[]): number[] {
  const flat: number[] = []
  for (const point of points) flat.push(coord(point[0]), coord(point[1]))
  return flat
}

/**
 * P27 之前的 v6 导出几何映射（只保留几何，不含选项 / skipped / notes）。
 *
 * 与旧实现的对应关系：
 *  - `exportMember` 的 frame / surface / solid 分支；
 *  - `exportLink`；
 *  - `exportSupport`（`member-end` → `memberAnchorPoints`）；
 *  - `includeNodes` 的坐标来源（构件控制点 + 连接端点 + `isolatedNodes`，按
 *    `nodeKey` 去重）。
 */
function v6ReferenceEntities(doc: ProjectDocument): ReferenceEntity[] {
  const entities: ReferenceEntity[] = []
  const links = doc.links ?? []
  for (const member of doc.members) {
    if (member.kind === 'frame') {
      entities.push({
        kind: 'line',
        layer: 'FRAME',
        points: flat2(member.points),
        source: 'frame',
        sourceId: member.id,
      })
    } else if (member.kind === 'surface') {
      const corners = member.corners
      if (corners === undefined) continue
      const points = flat2(corners)
      points.push(points[0]!, points[1]!)
      entities.push({
        kind: 'polyline',
        layer: 'SURFACE',
        points,
        source: 'surface',
        sourceId: member.id,
      })
    } else if (member.kind === 'solid') {
      const vertices = member.vertices
      if (vertices === undefined) continue
      const edges = vertices.length === 8 ? HEX8_EDGES : TET4_EDGES
      for (const [fromIndex, toIndex] of edges) {
        entities.push({
          kind: 'line',
          layer: 'SOLID',
          points: flat2([vertices[fromIndex]!, vertices[toIndex]!]),
          source: 'solid',
          sourceId: member.id,
        })
      }
    }
  }

  for (const link of links) {
    entities.push({
      kind: 'line',
      layer: 'LINK',
      points: flat2(link.positions),
      source: 'link',
      sourceId: link.id,
    })
  }

  const membersById = new Map(doc.members.map((member) => [member.id, member]))
  for (const support of doc.supports) {
    const target = support.target
    if (target.kind !== 'member-end') continue
    const member = membersById.get(target.member)
    if (member === undefined) continue
    const anchors = memberAnchorPoints(member)
    if (anchors === undefined || anchors.length === 0) continue
    const anchor = target.end === 'i' ? anchors[0] : anchors[anchors.length - 1]
    if (anchor === undefined) continue
    entities.push({
      kind: 'point',
      layer: 'SUPPORT',
      points: flat2([anchor]),
      source: 'support',
      sourceId: support.id,
    })
  }

  const nodePoints: Point3[] = []
  for (const member of doc.members) {
    if (member.kind === 'frame') nodePoints.push(...member.points)
    else if (member.kind === 'surface' && member.corners !== undefined) nodePoints.push(...member.corners)
    else if (member.kind === 'solid' && member.vertices !== undefined) nodePoints.push(...member.vertices)
  }
  for (const link of links) nodePoints.push(...link.positions)
  nodePoints.push(...(doc.isolatedNodes ?? []))
  const seen = new Set<string>()
  for (const point of nodePoints) {
    const key = nodeKey(point)
    if (seen.has(key)) continue
    seen.add(key)
    entities.push({
      kind: 'point',
      layer: 'NODE',
      points: flat2([point]),
      source: 'node',
      sourceId: 0,
    })
  }

  return entities
}

/* ───────────────────────────── 对拍 ───────────────────────────── */

test('v6 迁移到 v7 后，DXF 导出图元与迁移前 v6 规则逐条一致', () => {
  const v6 = parityV6Document()
  const migrated = migrateV6ToV7(v6)
  const errors = migrated.issues.filter((issue) => issue.severity === 'error')
  assert.deepEqual(errors, [], '迁移不应产生 error；否则对拍基准不成立')

  const options = { includeLinks: true, includeSupports: true, includeNodes: true } as const
  const v7 = documentToDraftJson(migrated.document, options)
  const reference = v6ReferenceEntities(v6)

  assert.equal(v7.entities.length, reference.length, '图元数应一致')
  for (let index = 0; index < reference.length; index += 1) {
    const actual = v7.entities[index]!
    const expected = reference[index]!
    assert.equal(actual.kind, expected.kind, `第 ${index} 个图元 kind`)
    assert.equal(actual.layer, expected.layer, `第 ${index} 个图元 layer`)
    assert.equal(actual.source, expected.source, `第 ${index} 个图元 source`)
    assert.equal(actual.sourceId, expected.sourceId, `第 ${index} 个图元 sourceId`)
    assert.deepEqual(actual.points, expected.points, `第 ${index} 个图元 points`)
  }

  // 统计口径也一致（按来源 / 图层），避免"图元相同、分类漂移"。
  const countBy = (items: readonly ReferenceEntity[], key: 'source' | 'layer') => {
    const counts: Record<string, number> = {}
    for (const item of items) counts[item[key]] = (counts[item[key]] ?? 0) + 1
    for (const name of Object.keys(counts)) {
      if (counts[name] === 0) delete counts[name]
    }
    return Object.fromEntries(Object.entries(counts).sort(([left], [right]) => (left < right ? -1 : 1)))
  }
  // bySource 数的是"导出的模型实体"（一个体块算 1，不按 12 条棱算），
  // 与图元数不同；节点按去重后的 point 数。
  const expectedBySource: Record<string, number> = {}
  for (const member of v6.members) {
    expectedBySource[member.kind] = (expectedBySource[member.kind] ?? 0) + 1
  }
  for (const _link of v6.links ?? []) expectedBySource['link'] = (expectedBySource['link'] ?? 0) + 1
  for (const _support of v6.supports) {
    expectedBySource['support'] = (expectedBySource['support'] ?? 0) + 1
  }
  const nodeCount = reference.filter((entity) => entity.source === 'node').length
  if (nodeCount > 0) expectedBySource['node'] = nodeCount
  assert.deepEqual(v7.stats.bySource, expectedBySource)
  assert.deepEqual(v7.stats.byLayer, countBy(reference, 'layer'))
  assert.equal(v7.stats.entities, reference.length)
  assert.equal(v7.stats.members, 6, 'members 只数几何构件（不含 2 条连接）')
  assert.deepEqual(v7.layers, [...new Set(reference.map((item) => item.layer))].sort())
})
