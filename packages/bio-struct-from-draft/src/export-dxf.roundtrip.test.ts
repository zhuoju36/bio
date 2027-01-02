/**
 * DXF 导出的**往返集成**测试（需要 draft-rs 的 `draft_io.js`；找不到则 skip）。
 *
 * 链路与生产一致（几何来源是 v7 的 joints，不是 v6 的构件内联坐标）：
 *
 * ```text
 * v7 混合模型 ─ documentToDraftJson ─▶ toDraftWriteJson ─▶ write_dxf ─▶ bytes
 *                                                                  │
 *                            read_drawing ◀────────────────────────┘
 * ```
 *
 * 钉住的是"写出的字节真的能被读回、且几何与源文档逐点一致"：
 *
 *  - 图元种类 / 数量 / 图层逐条一致；
 *  - 框架、面（闭合多段线）、体块 12 条棱、连接、支座点、结点点的坐标都在
 *    1e-9 m 内（坐标来自 `document.joints`）；
 *  - mm 单位往返 = 米制坐标 ×1000；
 *  - 图层数 = 导出图层 + DXF 默认图层 `0`。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createDraftNodeBackend, createDraftService } from '@building-in-one/bio-draft'
import type { DraftDocument } from '@building-in-one/bio-draft'
import type {
  DocumentMemberV8,
  FrameSection,
  LinkPropertyDef,
  Point3,
  ProjectDocumentV8,
  StructMaterial,
  SurfaceSection,
} from '@building-in-one/bio-struct-analysis'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'

import { documentToDraftJson, toDraftWriteJson } from './export-dxf.ts'
import type { DxfExportOptions } from './export-dxf.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const MODULE_CANDIDATES = [
  // 集成分支布局：<repo>/../draft-rs（worktree 与主仓库都覆盖）
  resolve(HERE, '../../../draft-rs/pkg/draft_io.js'),
  resolve(HERE, '../../../../draft-rs/pkg/draft_io.js'),
  // worktree 布局：仓库在 bio-wt/<task> 下，draft-rs 与本仓库同级（software-automation 根）
  resolve(HERE, '../../../../../draft-rs/pkg/draft_io.js'),
  resolve(process.cwd(), '../draft-rs/pkg/draft_io.js'),
]
const MODULE_PATH = MODULE_CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  MODULE_PATH === undefined
    ? '未找到 draft-io 的 wasm 产物（先在 draft-rs 构建 pkg/draft_io.js）'
    : false

const CUBE: readonly Point3[] = [
  [30, 0, 0],
  [31, 0, 0],
  [31, 1, 0],
  [30, 1, 0],
  [30, 0, 1],
  [31, 0, 1],
  [31, 1, 1],
  [30, 1, 1],
]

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
  directions: { U1: { effectiveStiffness: 1e6 } },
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

function roundtripDocument(): ProjectDocumentV8 {
  const joints = [
    // 1 / 2：框架端点；(0,0,0) 同时是面的第一个角点（v7 里同一个 joint）。
    // joint 1 带支座：支座是结点属性（ADR-0057），导出为 SUPPORT 图层的点。
    { id: 1, coords: [0, 0, 0] as Point3, support: { preset: 'fixed' as const } },
    { id: 2, coords: [6, 0, 0] as Point3 },
    // 3..5：面的其余角点。
    { id: 3, coords: [4, 0, 0] as Point3 },
    { id: 4, coords: [4, 3, 0] as Point3 },
    { id: 5, coords: [0, 3, 0] as Point3 },
    // 6..13：hex8。
    ...CUBE.map((coords, index) => ({ id: 6 + index, coords })),
    // 14 / 15：连接；16：没有被任何构件引用的孤立 joint。
    { id: 14, coords: [10, 0, 0] as Point3 },
    { id: 15, coords: [13, 0, 0] as Point3 },
    { id: 16, coords: [20, 0, 0] as Point3 },
  ]
  const members: DocumentMemberV8[] = [
    {
      id: 1,
      kind: 'frame',
      name: 'F1',
      joints: [1, 2],
      sectionId: FRAME_SECTION.id,
    },
    {
      id: 2,
      kind: 'surface',
      name: 'S1',
      joints: [1, 3, 4, 5],
      sectionId: SURFACE_SECTION.id,
    },
    {
      id: 3,
      kind: 'solid',
      name: 'V1',
      joints: [6, 7, 8, 9, 10, 11, 12, 13],
    },
    {
      id: 4,
      kind: 'link',
      name: 'L1',
      joints: [14, 15],
      linkPropertyId: LINK_PROPERTY.id,
    },
  ]
  return {
    formatVersion: FORMAT_VERSION,
    guid: '0123456789012345678901' as ProjectDocumentV8['guid'],
    name: 'P6.4 往返',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 10,
    nextJointId: 17,
    joints,
    members,
    frameSections: [FRAME_SECTION],
    surfaceSections: [SURFACE_SECTION],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    linkProperties: [LINK_PROPERTY],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

interface RawEntity {
  readonly kind: string
  readonly layer: string
  readonly points: readonly number[]
  readonly points3d?: readonly number[]
  readonly elevation?: number
}

interface Readback {
  readonly document: DraftDocument
  readonly entities: readonly { kind: string; layer: string; points: readonly number[] }[]
  /** `read_drawing` 的原始 JSON：bio-draft 契约不透出 points3d / elevation。 */
  readonly raw: { readonly entities: readonly RawEntity[] }
}

async function writeAndRead(options: DxfExportOptions): Promise<Readback> {
  const result = documentToDraftJson(roundtripDocument(), options)
  const backend = createDraftNodeBackend({ modulePath: MODULE_PATH! })
  const bytes = backend.write(toDraftWriteJson(result), 'dxf')
  assert.ok(bytes.length > 0, 'write_dxf 应返回非空字节')
  const document = await createDraftService(backend).open(bytes)
  const raw = JSON.parse(backend.read(bytes, 'dxf')) as { entities: RawEntity[] }
  return { document, entities: document.entities(), raw }
}

function findEntity(
  readback: Readback,
  criteria: { kind: string; layer: string; points?: readonly number[] },
) {
  return readback.entities.find((entity) => {
    if (entity.kind !== criteria.kind || entity.layer !== criteria.layer) return false
    if (criteria.points === undefined) return true
    if (entity.points.length !== criteria.points.length) return false
    return entity.points.every((value, index) => Math.abs(value - criteria.points![index]!) < 1e-9)
  })
}

test('往返：导出 → write_dxf → read_drawing，图元 / 图层 / 坐标一致', { skip: SKIP }, async () => {
  const result = documentToDraftJson(roundtripDocument(), {
    includeLinks: true,
    includeSupports: true,
    includeNodes: true,
  })
  const readback = await writeAndRead({
    includeLinks: true,
    includeSupports: true,
    includeNodes: true,
  })

  assert.equal(readback.document.format, 'dxf')
  // DXF 必有默认图层 "0"；其余是导出图层。
  for (const layer of result.layers) assert.ok(readback.document.layers.includes(layer), `缺少图层 ${layer}`)
  assert.equal(readback.document.layers.length, result.layers.length + 1, `图层数应为导出图层 + 默认 0`)
  assert.equal(readback.entities.length, result.entities.length, '图元数应一致')
  assert.equal(readback.document.skipped, 0, '往返不应产生未处理图元')

  // 逐条比对（writer 按输入顺序 add_entity，reader 也按该顺序输出）。
  for (let index = 0; index < result.entities.length; index += 1) {
    const expected = result.entities[index]!
    const actual = readback.entities[index]!
    assert.equal(actual.kind, expected.kind, `第 ${index} 个图元种类`)
    assert.equal(actual.layer, expected.layer, `第 ${index} 个图元图层`)
    assert.equal(actual.points.length, expected.points.length, `第 ${index} 个图元坐标数`)
    for (let offset = 0; offset < expected.points.length; offset += 1) {
      assert.ok(
        Math.abs(actual.points[offset]! - expected.points[offset]!) < 1e-9,
        `第 ${index} 个图元第 ${offset} 个分量：${actual.points[offset]} != ${expected.points[offset]}`,
      )
    }
    // draft-rs 产物支持 points3d / elevation：三维信息也要逐位一致。
    const rawEntity = readback.raw.entities[index]!
    if (expected.points3d !== undefined) {
      assert.deepEqual(rawEntity.points3d, expected.points3d, `第 ${index} 个图元 points3d`)
    }
    if (expected.elevation !== undefined) {
      assert.ok(
        Math.abs((rawEntity.elevation ?? 0) - expected.elevation) < 1e-9,
        `第 ${index} 个图元 elevation：${rawEntity.elevation} != ${expected.elevation}`,
      )
    }
  }
})

test('往返：源文档几何逐点可比（框架 / 面 / 体块棱 / 连接 / 支座 / 结点）', { skip: SKIP }, async () => {
  const readback = await writeAndRead({ includeLinks: true, includeSupports: true, includeNodes: true })

  // 框架：joints 1→2 (0,0,0)-(6,0,0) → line，points3d 保留真实 Z。
  assert.ok(
    findEntity(readback, { kind: 'line', layer: 'FRAME', points: [0, 0, 6, 0] }),
    '框架 F1 应为 (0,0)-(6,0)',
  )
  const frameRaw = readback.raw.entities.find(
    (entity) => entity.kind === 'line' && entity.layer === 'FRAME' && entity.points.join(',') === '0,0,6,0',
  )
  assert.deepEqual(frameRaw?.points3d, [0, 0, 0, 6, 0, 0], '框架 F1 的 points3d')

  // 面：joints 顺序闭合 + 重复首点。
  assert.ok(
    findEntity(readback, {
      kind: 'polyline',
      layer: 'SURFACE',
      points: [0, 0, 4, 0, 4, 3, 0, 3, 0, 0],
    }),
    '面 S1 应为闭合多段线 (0,0)→(4,0)→(4,3)→(0,3)→(0,0)',
  )
  const surfaceRaw = readback.raw.entities.find((entity) => entity.kind === 'polyline')
  assert.equal(surfaceRaw?.elevation, 0, '水平面的 OCS elevation = 0（夹具 z=0）')

  // 体块：hex8 的 12 条棱都在 SOLID 图层；抽查一条底棱与一条竖棱。
  const solidLines = readback.entities.filter((entity) => entity.kind === 'line' && entity.layer === 'SOLID')
  assert.equal(solidLines.length, 12, 'hex8 应写 12 条棱')
  assert.ok(findEntity(readback, { kind: 'line', layer: 'SOLID', points: [30, 0, 31, 0] }), '底棱')
  // 竖棱的 XY 投影退化成一个点，长度写不出来（报告里有一条 note）。
  assert.ok(findEntity(readback, { kind: 'line', layer: 'SOLID', points: [30, 0, 30, 0] }), '竖棱投影')

  // 连接：joints 14→15 (10,0,0)-(13,0,0) → line。
  assert.ok(findEntity(readback, { kind: 'line', layer: 'LINK', points: [10, 0, 13, 0] }), '连接 L1')
  const linkRaw = readback.raw.entities.find((entity) => entity.layer === 'LINK')
  assert.deepEqual(linkRaw?.points3d, [10, 0, 0, 13, 0, 0], '连接 L1 的 points3d')

  // 支座：joint 1 → point (0,0)；points3d 保留 z。
  assert.ok(findEntity(readback, { kind: 'point', layer: 'SUPPORT', points: [0, 0] }), '支座点 (0,0)')
  const supportRaw = readback.raw.entities.find((entity) => entity.layer === 'SUPPORT')
  assert.deepEqual(supportRaw?.points3d, [0, 0, 0], '支座点 points3d')

  // 结点：孤立 joint (20,0,0) → point (20,0)。
  assert.ok(findEntity(readback, { kind: 'point', layer: 'NODE', points: [20, 0] }), '结点 (20,0)')
  const nodeRaw = readback.raw.entities.find(
    (entity) => entity.layer === 'NODE' && entity.points.join(',') === '20,0',
  )
  assert.deepEqual(nodeRaw?.points3d, [20, 0, 0], '结点 points3d')
})

test('往返：mm 单位 = 米制坐标 ×1000（1e-6 mm 内）', { skip: SKIP }, async () => {
  const readback = await writeAndRead({ units: 'mm' })
  const frame = readback.entities.find((entity) => entity.kind === 'line' && entity.layer === 'FRAME')
  assert.ok(frame !== undefined)
  const expected = [0, 0, 6000, 0]
  for (let index = 0; index < expected.length; index += 1) {
    assert.ok(
      Math.abs(frame.points[index]! - expected[index]!) < 1e-6,
      `mm 坐标第 ${index} 个分量：${frame.points[index]} != ${expected[index]}`,
    )
  }
  const frameRaw = readback.raw.entities.find((entity) => entity.layer === 'FRAME')
  assert.deepEqual(frameRaw?.points3d, [0, 0, 0, 6000, 0, 0], 'mm 的 points3d 也 ×1000')
})

test('往返：图层数 = 导出图层 + 默认 0（三种图层模式一致）', { skip: SKIP }, async () => {
  for (const layerMode of ['kind', 'section', 'group'] as const) {
    const result = documentToDraftJson(roundtripDocument(), { layerMode })
    const readback = await writeAndRead({ layerMode })
    assert.equal(
      readback.document.layers.length,
      result.layers.length + 1,
      `${layerMode} 模式图层数`,
    )
  }
})
