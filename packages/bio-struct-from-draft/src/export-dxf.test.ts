/**
 * DXF 导出计划（P6.4，v7 joints）的**决策点**测试。
 *
 * 不依赖 wasm：这里验证"v7 文档 → 扁平图元 / 图层 / 统计 / skipped"的映射规则。
 * 与真实 `draft-rs` 的往返在 `export-dxf.roundtrip.test.ts`（同一包），
 * 服务端契约在 `examples/bio-demo-web/src/dxf-export.test.ts`。
 *
 * 钉住的决策：
 *
 *  - 几何**只**从 `document.joints` + `member.joints` 读；v6 的
 *    `points / corners / vertices / links / isolatedNodes / support.target`
 *    不再是导出输入；
 *  - 框架 1 条线、面 1 条闭合多段线、hex8 12 条棱 / tet4 6 条棱、连接 1 条线；
 *  - 支座读 `support.joint`、结点 = `document.joints`，按三维坐标去重；
 *  - 三种图层模式（kind / section / group）的命名与计数；
 *  - mm 换算与 precision 取整；
 *  - 选择范围只导所选构件 + 两端 joint 都落在其上的连接；
 *  - 不可表达项（体块面、坏 joints、未知构件种类）进 `skipped`，不静默丢；
 *  - 同输入两次逐位相同、空模型 / 畸形文档不抛异常。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type {
  DocumentMemberV8,
  FrameSection,
  GroupV7,
  Joint,
  LinkPropertyDef,
  Point3,
  ProjectDocumentV8,
  StructMaterial,
  SurfaceSection,
} from '@building-in-one/bio-struct-analysis'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'

import {
  documentToDraftJson,
  toDraftWriteJson,
} from './export-dxf.ts'
import type { DxfExportResult } from './export-dxf.ts'

/* ───────────────────────────── 夹具 ───────────────────────────── */

const C30: StructMaterial = {
  id: 'mat-1',
  name: 'C30',
  kind: 'concrete',
  elastic: { E: 3e7, nu: 0.2, density: 25 },
}

const LINK_PROPERTY: LinkPropertyDef = {
  id: 'linkprop-1',
  name: 'L1 线性连接',
  type: 'linear',
  directions: { U1: { effectiveStiffness: 1e6 }, R3: { effectiveStiffness: 1e6 } },
}

const FRAME_SECTION: FrameSection = {
  id: 'sec-10',
  name: '400×400',
  family: 'frame',
  kind: 'uniform',
  parts: [
    { id: 'part-1', role: 'concrete', materialId: C30.id, shape: 'rect', width: 0.4, height: 0.4 },
  ],
}

const SURFACE_SECTION: SurfaceSection = {
  id: 'sec-11',
  name: '板 t=200',
  family: 'surface',
  kind: 'uniform',
  parts: [
    { id: 'part-1', role: 'concrete', materialId: C30.id, shape: 'rect', width: 0.2, height: 0.2 },
  ],
  thickness: 0.2,
}

const GROUPS: readonly GroupV7[] = [
  { id: 1, kind: 'zone', name: 'A 区', membership: 'explicit', attributes: {} },
  { id: 2, kind: 'zone', name: 'B 区', membership: 'explicit', attributes: {} },
]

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

/** joint 表：框架 1..5、面 6..9、hex8 10..17、tet4 18..21、连接 22..23、孤立 24。 */
function fixtureJoints(): readonly Joint[] {
  const joints: Joint[] = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [6, 0, 0] },
    { id: 3, coords: [6, 0, 4] },
    { id: 4, coords: [2, 0, 0] },
    { id: 5, coords: [2, 0, 4] },
  ]
  SURFACE_CORNERS.forEach((coords, index) => joints.push({ id: 6 + index, coords }))
  CUBE.forEach((coords, index) => joints.push({ id: 10 + index, coords }))
  TET.forEach((coords, index) => joints.push({ id: 18 + index, coords }))
  joints.push(
    { id: 22, coords: [100, 0, 0] },
    { id: 23, coords: [101, 0, 0] },
    // v6 的 isolatedNodes = 没有被任何构件引用的 joint；这里只有一个新坐标。
    { id: 24, coords: [30, 0, 0] },
  )
  // 支座是结点属性（ADR-0057）：joint 1 与面角点 joint 8 各一个。
  return joints.map((joint) =>
    joint.id === 1
      ? { ...joint, support: { preset: 'fixed' } as const }
      : joint.id === 8
        ? { ...joint, support: { preset: 'fixed' } as const }
        : joint,
  )
}

/**
 * 一个混合模型（v7）：框架 ×3、面 ×1、hex8 / tet4 各 1、连接 ×2、支座 ×2、
 * 未被引用（孤立）的 joint ×1。连接是 `members[kind:'link']`，与框架共享 joint。
 */
function fixtureDocument(): ProjectDocumentV8 {
  const members: DocumentMemberV8[] = [
    {
      id: 1,
      kind: 'frame',
      name: 'F1',
      joints: [1, 2],
      sectionId: FRAME_SECTION.id,
      groupIds: [1, 2],
    },
    {
      id: 2,
      kind: 'frame',
      name: 'F2',
      joints: [3, 2],
      sectionId: FRAME_SECTION.id,
    },
    {
      id: 3,
      kind: 'surface',
      name: 'S1',
      joints: [6, 7, 8, 9],
      sectionId: SURFACE_SECTION.id,
      groupIds: [1],
    },
    {
      id: 4,
      kind: 'solid',
      name: 'V1',
      joints: [10, 11, 12, 13, 14, 15, 16, 17],
      groupIds: [2],
    },
    {
      id: 5,
      kind: 'solid',
      name: 'V2',
      joints: [18, 19, 20, 21],
    },
    {
      id: 6,
      kind: 'frame',
      name: 'F3',
      joints: [4, 5],
    },
    {
      id: 7,
      kind: 'link',
      name: 'L1',
      joints: [2, 3],
      linkPropertyId: LINK_PROPERTY.id,
    },
    {
      id: 8,
      kind: 'link',
      name: 'L2',
      joints: [22, 23],
      linkPropertyId: LINK_PROPERTY.id,
    },
  ]
  return {
    formatVersion: FORMAT_VERSION,
    guid: '0123456789012345678901' as ProjectDocumentV8['guid'],
    name: 'P6.4 混合模型',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 20,
    nextJointId: 25,
    joints: fixtureJoints(),
    members,
    frameSections: [FRAME_SECTION],
    surfaceSections: [SURFACE_SECTION],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    linkProperties: [LINK_PROPERTY],
    groups: GROUPS,
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

function exportWith(options: Parameters<typeof documentToDraftJson>[1]): DxfExportResult {
  return documentToDraftJson(fixtureDocument(), options)
}

/** 某图层上的图元。 */
function entitiesOn(result: DxfExportResult, layer: string) {
  return result.entities.filter((entity) => entity.layer === layer)
}

function skipSum(result: DxfExportResult, code: string): number {
  return result.skipped
    .filter((entry) => entry.code === code)
    .reduce((total, entry) => total + entry.count, 0)
}

const ALL_OPTIONS = {
  includeLinks: true,
  includeSupports: true,
  includeNodes: true,
} as const

/* ───────────────────────────── 基本映射 ───────────────────────────── */

test('框架 → 1 条 line，坐标是 x,y（米）', () => {
  const result = documentToDraftJson(fixtureDocument(), {})
  const lines = entitiesOn(result, 'FRAME')
  // 三根框架（其中一根没有截面，kind 模式仍进 FRAME）
  assert.equal(lines.length, 3)
  const first = lines.find((entity) => entity.sourceId === 1)
  assert.ok(first !== undefined)
  assert.equal(first.kind, 'line')
  assert.deepEqual(first.points, [0, 0, 6, 0])
  // draft-rs 产物支持 points3d：框架按 joints 的 z 保留真实标高。
  assert.deepEqual(first.points3d, [0, 0, 0, 6, 0, 0])
})

test('面 → 闭合 polyline：joints 顺序 + 重复首点（5 个顶点）', () => {
  const result = documentToDraftJson(fixtureDocument(), {})
  const surfaces = entitiesOn(result, 'SURFACE')
  assert.equal(surfaces.length, 1)
  const polyline = surfaces[0]!
  assert.equal(polyline.kind, 'polyline')
  assert.deepEqual(polyline.points, [0, 0, 4, 0, 4, 3, 0, 3, 0, 0])
  // 四角同 Z：写 OCS elevation = 4（二维多段线唯一的标高表达）。
  assert.equal(polyline.elevation, 4)
  assert.equal(polyline.points3d, undefined)
})

test('体块 → 线框：hex8 12 条棱、tet4 6 条棱（joints 顺序）', () => {
  const result = documentToDraftJson(fixtureDocument(), {})
  const solidLines = entitiesOn(result, 'SOLID')
  assert.equal(solidLines.length, 18)
  const hex = solidLines.filter((entity) => entity.sourceId === 4)
  const tet = solidLines.filter((entity) => entity.sourceId === 5)
  assert.equal(hex.length, 12)
  assert.equal(tet.length, 6)
  // hex8 的底面 4 条棱都在 z=0 平面；另加 4 条竖棱 + 顶面 4 条
  assert.deepEqual(hex[0]!.points, [10, 0, 11, 0])
  assert.deepEqual(hex[0]!.points3d, [10, 0, 0, 11, 0, 0])
  // 竖棱的二维投影是点，但 points3d 保留 z=0→1
  const vertical = hex.find((entity) => entity.points.join(',') === '10,0,10,0')
  assert.deepEqual(vertical!.points3d, [10, 0, 0, 10, 0, 1])
  // tet4 的基面三条 + 顶点三条
  assert.deepEqual(tet[0]!.points, [20, 0, 21, 0])
})

test('连接（members[kind:link]）→ 单独 LINK 图层的 line；支座 / 结点默认不导出', () => {
  const result = documentToDraftJson(fixtureDocument(), {})
  assert.equal(entitiesOn(result, 'LINK').length, 2)
  assert.equal(entitiesOn(result, 'SUPPORT').length, 0)
  assert.equal(entitiesOn(result, 'NODE').length, 0)
  // L1 是竖直连接：二维投影退化成一个点，但 points3d 保留真实 Z。
  assert.deepEqual(entitiesOn(result, 'LINK')[0]!.points, [6, 0, 6, 0])
  assert.deepEqual(entitiesOn(result, 'LINK')[0]!.points3d, [6, 0, 0, 6, 0, 4])
  assert.deepEqual(entitiesOn(result, 'LINK')[1]!.points, [100, 0, 101, 0])
})

test('支座 → point：支座是结点属性，锚点就是该结点坐标（sourceId = joint id）', () => {
  const result = exportWith({ includeSupports: true })
  const points = entitiesOn(result, 'SUPPORT')
  assert.equal(points.length, 2)
  const byId = new Map(points.map((entity) => [entity.sourceId, entity]))
  assert.deepEqual(byId.get(1)!.points, [0, 0])
  assert.deepEqual(byId.get(1)!.points3d, [0, 0, 0])
  assert.deepEqual(byId.get(8)!.points, [4, 3])
  // joint 8 = 面角点 corners[2]，z = 4。
  assert.deepEqual(byId.get(8)!.points3d, [4, 3, 4])
})

test('结点 → point：document.joints 去重写出（孤立 joint 不重复）', () => {
  const result = exportWith({ includeNodes: true })
  const nodes = entitiesOn(result, 'NODE')
  // 夹具的 joint：框架 5 + 面 4 + hex8 8 + tet4 4 + 连接 2 + 孤立 1 = 24
  assert.equal(nodes.length, 24)
  assert.equal(result.stats.bySource.node, 24)
  assert.deepEqual(nodes[0]!.points, [0, 0])
})

/* ───────────────────────────── 图层模式 ───────────────────────────── */

test('kind 模式：FRAME / SURFACE / SOLID / LINK / SUPPORT / NODE', () => {
  const result = exportWith(ALL_OPTIONS)
  assert.deepEqual(result.layers, ['FRAME', 'LINK', 'NODE', 'SOLID', 'SUPPORT', 'SURFACE'])
  assert.equal(result.stats.byLayer.FRAME, 3)
  assert.equal(result.stats.byLayer.SOLID, 18)
})

test('section 模式：FRAME-<id> / SURFACE-<id>，缺截面落 UNSET 并记 note', () => {
  const result = exportWith({ ...ALL_OPTIONS, layerMode: 'section' })
  assert.ok(result.layers.includes('FRAME-sec-10'))
  assert.ok(result.layers.includes('FRAME-UNSET'))
  assert.ok(result.layers.includes('SURFACE-sec-11'))
  assert.ok(result.layers.includes('SOLID'))
  assert.equal(entitiesOn(result, 'FRAME-sec-10').length, 2)
  assert.equal(entitiesOn(result, 'FRAME-UNSET').length, 1)
  // 连接不随 section 模式漂移，仍是 LINK。
  assert.equal(entitiesOn(result, 'LINK').length, 2)
  assert.ok(result.notes.some((note) => note.includes('#6') && note.includes('没有截面')))
})

test('group 模式：GROUP-<first>，未分组 UNGROUPED，多组取第一个并报告', () => {
  const result = exportWith({ ...ALL_OPTIONS, layerMode: 'group' })
  assert.ok(result.layers.includes('GROUP-1'))
  assert.ok(result.layers.includes('GROUP-2'))
  assert.ok(result.layers.includes('UNGROUPED'))
  assert.equal(entitiesOn(result, 'GROUP-1').length, 2) // 框架 1 + 面
  assert.equal(entitiesOn(result, 'GROUP-2').length, 12) // hex8
  // UNGROUPED：框架 2 + 框架 6 + tet4 6 条
  assert.equal(entitiesOn(result, 'UNGROUPED').length, 8)
  assert.ok(result.notes.some((note) => note.includes('#1') && note.includes('多个编组')))
})

/* ───────────────────────────── 单位 / 精度 ───────────────────────────── */

test('mm：坐标 ×1000；elevationM 仍是米', () => {
  const result = exportWith({ units: 'mm' })
  const frame1 = result.entities.find((entity) => entity.sourceId === 1 && entity.source === 'frame')!
  assert.deepEqual(frame1.points, [0, 0, 6000, 0])
  const frameLayer = result.layerInfo.find((layer) => layer.name === 'FRAME')!
  assert.equal(frameLayer.elevationM, null, 'FRAME 图层含 z=0 与 z=4 两个标高')
  const surfaceLayer = result.layerInfo.find((layer) => layer.name === 'SURFACE')!
  assert.equal(surfaceLayer.elevationM, 4)
  assert.ok(result.notes.some((note) => note.includes('毫米')))
})

test('P322 units：未知值显式抛错，不静默按 m 回落', () => {
  for (const invalid of ['cm', '', null, 1]) {
    assert.throws(
      () =>
        documentToDraftJson(fixtureDocument(), {
          units: invalid as unknown as 'm',
        }),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes('units') &&
        error.message.includes('只支持'),
      `units=${JSON.stringify(invalid)} 应抛错`,
    )
  }
  // 缺省仍是 m（既有行为）。
  const defaulted = exportWith({})
  assert.ok(defaulted.layers.includes('FRAME'))
})

test('precision：默认 6 位；显式给 2 位时按 mm 取整', () => {
  const doc = fixtureDocument()
  // 1/3 m 的框架用来观察取整（几何不在夹具里，单独造一份 joint + 构件）
  const oneThird: DocumentMemberV8 = {
    id: 99,
    kind: 'frame',
    joints: [1, 100],
    sectionId: FRAME_SECTION.id,
  }
  const withThird: ProjectDocumentV8 = {
    ...doc,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 100, coords: [1 / 3, 0, 0] },
    ],
    members: [oneThird],
    groups: [],
  }
  const meters = documentToDraftJson(withThird, {})
  assert.deepEqual(meters.entities[0]!.points, [0, 0, 0.333333, 0])
  const millimetres = documentToDraftJson(withThird, { units: 'mm', precision: 2 })
  assert.deepEqual(millimetres.entities[0]!.points, [0, 0, 333.33, 0])
})

/* ───────────────────────────── 选择范围 ───────────────────────────── */

test('selection 范围：只导所选构件 + 两端 joint 都在所选结点上的连接 / 支座 / 结点', () => {
  const result = exportWith({ ...ALL_OPTIONS, scope: 'selection', memberIds: [1, 2] })
  assert.equal(result.stats.members, 2)
  assert.equal(entitiesOn(result, 'FRAME').length, 2)
  // L1 两端 joint 2/3 都是框架 1/2 的结点；L2 远离，省略
  assert.equal(entitiesOn(result, 'LINK').length, 1)
  // 支座 1 锚 joint 1；支座 2 锚未选中的面 3 的 joint 8，省略
  assert.equal(entitiesOn(result, 'SUPPORT').length, 1)
  // 结点只来自所选构件引用的 joint（1/2/3），孤立 joint 不导出
  assert.equal(entitiesOn(result, 'NODE').length, 3)
  assert.ok(result.notes.some((note) => note.includes('当前选中')))
})

/* ───────────────────────────── 空 / 不可表达 / 畸形 ───────────────────────────── */

test('空模型：0 图元、无图层、bbox=null、skipped=[]', () => {
  const empty: ProjectDocumentV8 = {
    ...fixtureDocument(),
    joints: [],
    members: [],
  }
  const result = documentToDraftJson(empty, ALL_OPTIONS)
  assert.deepEqual(result.entities, [])
  assert.deepEqual(result.layers, [])
  assert.equal(result.bbox, null)
  assert.deepEqual(result.skipped, [])
  assert.equal(result.stats.entities, 0)
})

test('3 角点面：按 3 点闭合多段线导出（v7 允许 3 / 4 个 joint）', () => {
  const doc = fixtureDocument()
  const surface = doc.members.find((member) => member.id === 3)!
  const three: DocumentMemberV8 = { ...surface, joints: [6, 7, 8] }
  const result = documentToDraftJson({ ...doc, members: [three] }, {})
  const polyline = result.entities.find((entity) => entity.kind === 'polyline')!
  assert.deepEqual(polyline.points, [0, 0, 4, 0, 4, 3, 0, 0])
  assert.ok(result.notes.some((note) => note.includes('3 角点')))
})

test('不可表达项进 skipped：坏 joints / 未知种类，不静默丢', () => {
  const doc = fixtureDocument()
  const broken: ProjectDocumentV8 = {
    ...doc,
    // 两条非法 joint 条目：一条 id 非正整数，一条 id 重复。
    joints: [
      ...fixtureJoints(),
      { id: 0, coords: [0, 0, 0] },
      { id: 2, coords: [1, 1, 1] },
    ],
    members: [
      // joints 不是 2 个
      { id: 21, kind: 'frame', joints: [1, 2, 3], sectionId: 'sec-10' },
      // 引用不存在的 joint
      { id: 25, kind: 'frame', joints: [99, 2] },
      // joints 5 个（既不是 3/4，也不是 4/8）
      { id: 22, kind: 'surface', joints: [6, 7, 8, 9, 1], sectionId: 'sec-11' },
      { id: 23, kind: 'solid', joints: [10, 11, 12, 13, 14] },
      { id: 24, kind: 'beam' as DocumentMemberV8['kind'], joints: [1, 2] },
      { id: 31, kind: 'link', joints: [1], linkPropertyId: LINK_PROPERTY.id },
    ],
  }
  const result = documentToDraftJson(broken, ALL_OPTIONS)
  assert.equal(skipSum(result, 'frame-joints-invalid'), 2)
  assert.equal(skipSum(result, 'surface-joints-unsupported'), 1)
  assert.equal(skipSum(result, 'solid-joints-unsupported'), 1)
  assert.equal(skipSum(result, 'member-kind-unsupported'), 1)
  assert.equal(skipSum(result, 'link-joints-invalid'), 1)
  assert.equal(skipSum(result, 'joint-invalid'), 2)
  assert.ok(result.skipped.every((entry) => entry.reason.length > 0))
})

test('体块面进 skipped（线框已导出，面按面数计）', () => {
  const result = documentToDraftJson(fixtureDocument(), {})
  assert.equal(skipSum(result, 'solid-face-not-exported'), 10) // hex8 6 + tet4 4
  const ids = result.skipped
    .filter((entry) => entry.code === 'solid-face-not-exported')
    .flatMap((entry) => entry.ids)
    .sort((left, right) => left - right)
  assert.deepEqual(ids, [4, 5])
})

test('畸形文档（null / 缺数组）不抛异常，按空模型返回', () => {
  const nullDoc = documentToDraftJson(null as unknown as ProjectDocumentV8, ALL_OPTIONS)
  assert.deepEqual(nullDoc.entities, [])
  const malformed = documentToDraftJson(
    { members: null, joints: 'bad' } as unknown as ProjectDocumentV8,
    ALL_OPTIONS,
  )
  assert.deepEqual(malformed.entities, [])
  assert.equal(malformed.bbox, null)
})

/* ───────────────────────────── 确定性与写盘形状 ───────────────────────────── */

test('确定性：同输入两次调用逐位相同（含 skipped / notes）', () => {
  const first = JSON.stringify(documentToDraftJson(fixtureDocument(), { ...ALL_OPTIONS, layerMode: 'group' }))
  const second = JSON.stringify(documentToDraftJson(fixtureDocument(), { ...ALL_OPTIONS, layerMode: 'group' }))
  assert.equal(first, second)
})

test('toDraftWriteJson：只保留 writer 认识的 layers / entities（含可选 points3d / elevation）', () => {
  const result = documentToDraftJson(fixtureDocument(), {})
  const payload = JSON.parse(toDraftWriteJson(result)) as {
    layers: string[]
    entities: { kind: string; layer: string; points: number[] }[]
  }
  assert.deepEqual(payload.layers, result.layers)
  assert.equal(payload.entities.length, result.entities.length)
  assert.deepEqual(Object.keys(payload.entities[0]!).sort(), ['kind', 'layer', 'points', 'points3d'])
})
