/**
 * `POST /api/struct/export-dxf` 的**契约测试**（P6.4，v7 joints）。
 *
 * 锁的是"一次导出能不能被信任"的决策点：
 *
 *  - 服务面只消费 `document()`（几何来自 `document.joints`），不再走 v6 投影；
 *  - 成功返回的 base64 字节可被 `draft_io.read_drawing` **原样读回**，图元 /
 *    图层 / 坐标与转换层一致；
 *  - 锁定态**允许**导出（只读命令，不占撤销栈、不改文档）；
 *  - 缺内核 / 旧产物缺 `write_dxf` → 503 + 构建 / 配置步骤；
 *  - 选择范围的未知构件 id、非法单位 / 图层模式 / 布尔选项 → 400；
 *  - 空模型 / 无可表达几何 → 422 并带回 skipped 原因。
 *
 * 内核用真实的 draft-rs 产物；找不到时整组 skip（契约测试用替身 writer 覆盖，
 * 但"字节能被 read_drawing 读回"必须用真 wasm 验证）。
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
  Point3,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import { materialOf, rectFrameSection, solidSectionOf, surfaceSectionOf } from './struct-v8.ts'

import {
  DXF_EXPORT_ENDPOINT,
  createDxfWriter,
  dxfExportRequest,
  resetDxfWriterCache,
} from './dxf-export.ts'
import type {
  DxfExportRequestOptions,
  DxfExportResponse,
  DxfExportService,
  DxfWriter,
} from './dxf-export.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const MODULE_CANDIDATES = [
  resolve(HERE, '../../../draft-rs/pkg/draft_io.js'),
  resolve(HERE, '../../../../draft-rs/pkg/draft_io.js'),
  resolve(HERE, '../../../../../draft-rs/pkg/draft_io.js'),
  resolve(process.cwd(), '../draft-rs/pkg/draft_io.js'),
]
const MODULE_PATH = MODULE_CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP =
  MODULE_PATH === undefined ? '未找到 draft-io 的 wasm 产物（先在 draft-rs 构建）' : false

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

const SURFACE_CORNERS: readonly [Point3, Point3, Point3, Point3] = [
  [0, 0, 4],
  [4, 0, 4],
  [4, 3, 4],
  [0, 3, 4],
]

const C30 = materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 })
const FRAME_SECTION = rectFrameSection('sec-10', '400×400', 'mat-1', 0.4, 0.4)
const SURFACE_SECTION = surfaceSectionOf('sec-11', '板 t=200', 'mat-1', 0.2)
const SOLID_SECTION = solidSectionOf('sec-12', '体块 C30', 'mat-1')

function fixtureDocument(): ProjectDocumentV8 {
  const joints = [
    // 1 / 2：框架 1；(0,0,0) 同时是面的第一个角点，柱脚固定（结点属性）。
    { id: 1, coords: [0, 0, 0] as Point3, support: { preset: 'fixed' as const } },
    { id: 2, coords: [6, 0, 0] as Point3 },
    // 3..6：面的四个角点。
    ...SURFACE_CORNERS.map((coords, index) => ({ id: 3 + index, coords })),
    // 7..14：hex8。
    ...CUBE.map((coords, index) => ({ id: 7 + index, coords })),
    // 15 / 16：连接；17：孤立 joint；18 / 19：框架 2。
    { id: 15, coords: [10, 0, 0] as Point3 },
    { id: 16, coords: [13, 0, 0] as Point3 },
    { id: 17, coords: [20, 0, 0] as Point3 },
    { id: 18, coords: [6, 0, 4] as Point3 },
    { id: 19, coords: [6, 3, 4] as Point3 },
  ]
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
      kind: 'surface',
      name: 'S1',
      joints: [3, 4, 5, 6],
      sectionId: SURFACE_SECTION.id,
      groupIds: [1],
    },
    {
      id: 3,
      kind: 'solid',
      name: 'V1',
      sectionId: SOLID_SECTION.id,
      joints: [7, 8, 9, 10, 11, 12, 13, 14],
      groupIds: [2],
    },
    {
      id: 4,
      kind: 'frame',
      name: 'F2',
      sectionId: FRAME_SECTION.id,
      joints: [18, 19],
    },
    {
      id: 5,
      kind: 'link',
      name: 'L1',
      joints: [15, 16],
      linkPropertyId: 'linkprop-1',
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
    nextId: 10,
    nextJointId: 20,
    joints,
    members,
    frameSections: [FRAME_SECTION],
    surfaceSections: [SURFACE_SECTION],
    solidSections: [SOLID_SECTION],
    cableSections: [],
    materials: [C30],
    linkProperties: [
      {
        id: 'linkprop-1',
        name: 'L1 弹簧',
        type: 'linear',
        directions: { U1: { effectiveStiffness: 1e6 } },
      },
    ],
    groups: [
      { id: 1, kind: 'zone', name: 'A 区', membership: 'explicit', attributes: {} },
      { id: 2, kind: 'zone', name: 'B 区', membership: 'explicit', attributes: {} },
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

interface Harness {
  readonly service: DxfExportService
  readonly writer: DxfWriter
}

function harness(document: ProjectDocumentV8 = fixtureDocument()): Harness {
  return {
    // 只提供 v7 出口：导出必须从 joints 读几何（v6 `document()` 已不是入口）。
    service: { document: () => document },
    writer: createDxfWriter({ DXF_MODULE: MODULE_PATH ?? '<missing>' }),
  }
}

function request(
  payload: unknown,
  options: Partial<DxfExportRequestOptions> & { readonly writer?: DxfWriter; readonly doc?: ProjectDocumentV8 } = {},
): Promise<DxfExportResponse> {
  const base = harness(options.doc ?? fixtureDocument())
  return dxfExportRequest({
    payload,
    ...(options.service === undefined ? { service: base.service } : { service: options.service }),
    writer: options.writer ?? base.writer,
    ...(options.locked === undefined ? {} : { locked: options.locked }),
  })
}

function bytesOf(response: DxfExportResponse): Uint8Array {
  assert.equal(response.body.ok, true)
  if (!response.body.ok) throw new Error('unreachable')
  assert.match(response.body.bytesBase64, /^[A-Za-z0-9+/]+={0,2}$/)
  return new Uint8Array(Buffer.from(response.body.bytesBase64, 'base64'))
}

async function readback(bytes: Uint8Array): Promise<DraftDocument> {
  const backend = createDraftNodeBackend({ modulePath: MODULE_PATH! })
  return createDraftService(backend).open(bytes)
}

const ALL = {
  scope: 'all',
  units: 'm',
  layerMode: 'kind',
  includeLinks: true,
  includeSupports: true,
  includeNodes: true,
} as const

test('端点常量：与路由一致', () => {
  assert.equal(DXF_EXPORT_ENDPOINT, '/api/struct/export-dxf')
})

test('导出成功：200 + bytesBase64 + stats / layers / skipped；字节可被 read_drawing 读回', { skip: SKIP }, async () => {
  const response = await request(ALL)
  assert.equal(response.status, 200, JSON.stringify(response.body))
  const body = response.body
  assert.equal(body.ok, true)
  if (!body.ok) return

  assert.equal(body.format, 'dxf')
  assert.equal(body.filename, 'P6.4 混合模型.dxf')
  assert.ok(body.bytes > 1000, `DXF 字节数应 > 1000，实际 ${body.bytes}`)
  assert.equal(body.stats.members, 4) // 框架 ×2 + 面 ×1 + 体块 ×1
  assert.equal(body.stats.bySource.solid, 1)
  assert.equal(body.stats.bySource.link, 1)
  assert.equal(body.stats.bySource.support, 1)
  assert.ok(body.stats.entities > 0)
  assert.ok(body.layers.some((layer) => layer.name === 'FRAME'))
  assert.ok(body.skipped.some((entry) => entry.code === 'solid-face-not-exported'))
  assert.ok(body.notes.some((note) => note.includes('二维')))

  const bytes = bytesOf(response)
  const drawing = await readback(bytes)
  assert.equal(drawing.format, 'dxf')
  assert.equal(drawing.skipped, 0, '写出的图元都应在 draft-io 支持的范围内')
  assert.equal(drawing.entities().length, body.stats.entities)
  // 默认图层 "0" + 导出的 6 个图层
  assert.equal(drawing.layers.length, body.layers.length + 1)

  const line = drawing.entities().find((entity) => entity.kind === 'line' && entity.layer === 'FRAME')
  assert.ok(line !== undefined)
  assert.ok(
    line.points.every((value, index) => Math.abs(value - [0, 0, 6, 0][index]!) < 1e-9),
    JSON.stringify(line.points),
  )
  const polyline = drawing.entities().find(
    (entity) => entity.kind === 'polyline' && entity.layer === 'SURFACE',
  )
  assert.ok(polyline !== undefined)
  assert.deepEqual(polyline.points, [0, 0, 4, 0, 4, 3, 0, 3, 0, 0])
})

test('锁定态允许导出（只读命令，不因模型锁拒绝）', { skip: SKIP }, async () => {
  const response = await request(ALL, { locked: true })
  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
})

test('选择范围：只导所选构件；未知 id → 400', { skip: SKIP }, async () => {
  const selected = await request({
    ...ALL,
    scope: 'selection',
    memberIds: [1],
  })
  assert.equal(selected.status, 200, JSON.stringify(selected.body))
  if (!selected.body.ok) return
  assert.equal(selected.body.stats.members, 1)
  assert.equal(selected.body.stats.bySource.frame, 1)
  assert.equal(selected.body.stats.bySource.surface, undefined)
  assert.equal(selected.body.stats.bySource.solid, undefined)
  // L1 两端 joint 15 / 16 不在框架 1 上，连接不导出
  assert.equal(selected.body.stats.bySource.link, undefined)
  // 支座 1 锚在框架 1 的 joint 1
  assert.equal(selected.body.stats.bySource.support, 1)

  const unknown = await request({ ...ALL, scope: 'selection', memberIds: [9999] })
  assert.equal(unknown.status, 400)
  assert.equal(unknown.body.ok, false)
  if (!unknown.body.ok) {
    assert.equal(unknown.body.error.code, 'dxf-member-ids-unknown')
    assert.match(unknown.body.error.message, /#9999/)
  }
})

test('mm 单位：坐标 ×1000，可读回', { skip: SKIP }, async () => {
  const response = await request({ ...ALL, units: 'mm' })
  assert.equal(response.status, 200)
  const drawing = await readback(bytesOf(response))
  const line = drawing.entities().find((entity) => entity.kind === 'line' && entity.layer === 'FRAME')
  assert.ok(line !== undefined)
  assert.deepEqual(line.points, [0, 0, 6000, 0])
})

test('三种图层模式：kind / section / group 的图层名与计数', { skip: SKIP }, async () => {
  const kind = await request(ALL)
  assert.equal(kind.status, 200)
  if (!kind.body.ok) return
  const kindNames = kind.body.layers.map((layer) => layer.name)
  assert.ok(kindNames.includes('FRAME') && kindNames.includes('SURFACE') && kindNames.includes('SOLID'))

  const section = await request({ ...ALL, layerMode: 'section' })
  assert.equal(section.status, 200)
  if (!section.body.ok) return
  const sectionNames = section.body.layers.map((layer) => layer.name)
  // P1-G：导出器已按 v8 的**字符串** sectionId 命名图层（`FRAME-sec-10` /
  // `SURFACE-sec-11`）。夹具里的构件都带引用，不再落 UNSET。
  assert.ok(sectionNames.includes('FRAME-sec-10'))
  assert.ok(sectionNames.includes('SURFACE-sec-11'))
  assert.equal(
    sectionNames.some((name) => name.endsWith('-UNSET')),
    false,
    '夹具构件都带 sectionId，section 模式不应出现 UNSET',
  )

  const group = await request({ ...ALL, layerMode: 'group' })
  assert.equal(group.status, 200)
  if (!group.body.ok) return
  const groupNames = group.body.layers.map((layer) => layer.name)
  assert.ok(groupNames.includes('GROUP-1'))
  assert.ok(groupNames.includes('GROUP-2'))
  assert.ok(groupNames.includes('UNGROUPED'))
  assert.ok(group.body.notes.some((note) => note.includes('多个编组')))
})

test('缺内核 → 503 + 构建 / 配置指引', async () => {
  const response = await request(ALL, {
    writer: {
      ok: false,
      code: 'dxf-module-missing',
      message: '未配置 DXF 内核：请设置 DXF_MODULE=.../draft_io.js',
    },
  })
  assert.equal(response.status, 503)
  assert.equal(response.body.ok, false)
  if (!response.body.ok) {
    assert.equal(response.body.error.code, 'dxf-module-missing')
    assert.match(response.body.error.message, /DXF_MODULE/)
  }
})

test('旧产物缺 write_dxf → 503（不是 422 模型错误）', async () => {
  const response = await request(ALL, {
    writer: {
      ok: true,
      modulePath: '<old>',
      write: () => {
        throw new Error('draft-io 产物不支持写出（缺少 write_dxf）——请重新生成 wasm')
      },
    },
  })
  assert.equal(response.status, 503)
  assert.equal(response.body.ok, false)
  if (!response.body.ok) {
    assert.equal(response.body.error.code, 'dxf-write-unsupported')
    assert.match(response.body.error.message, /wasm-pack/)
  }
})

test('写字节失败（其它原因）→ 422 dxf-write-failed', async () => {
  const response = await request(ALL, {
    writer: {
      ok: true,
      modulePath: '<broken>',
      write: () => {
        throw new Error('第 0 个图元的类型不支持写出')
      },
    },
  })
  assert.equal(response.status, 422)
  assert.equal(response.body.ok, false)
  if (!response.body.ok) assert.equal(response.body.error.code, 'dxf-write-failed')
})

test('错误参数：scope / units / layerMode / 布尔选项 / 选择范围缺 memberIds 都 400', async () => {
  const cases: readonly [unknown, string][] = [
    [{ ...ALL, scope: 'viewport' }, 'dxf-scope-invalid'],
    [{ ...ALL, units: 'ft' }, 'dxf-units-invalid'],
    [{ ...ALL, layerMode: 'color' }, 'dxf-layer-mode-invalid'],
    [{ ...ALL, includeLinks: 'yes' }, 'dxf-export-option-invalid'],
    [{ ...ALL, scope: 'selection' }, 'dxf-member-ids-invalid'],
    [{ ...ALL, memberIds: [1] }, 'dxf-member-ids-unexpected'],
    [{ ...ALL, scope: 'selection', memberIds: [0] }, 'dxf-member-ids-invalid'],
  ]
  for (const [payload, code] of cases) {
    const response = await request(payload)
    assert.equal(response.status, 400, `${code}: ${JSON.stringify(response.body)}`)
    assert.equal(response.body.ok, false)
    if (!response.body.ok) assert.equal(response.body.error.code, code)
  }
  const notObject = await request('not-an-object')
  assert.equal(notObject.status, 400)
  if (!notObject.body.ok) assert.equal(notObject.body.error.code, 'request-invalid')
})

test('能力缺失 / 没有文档：503 / 409', async () => {
  const noCapability = await dxfExportRequest({
    payload: ALL,
    writer: createDxfWriter({ DXF_MODULE: MODULE_PATH ?? '<missing>' }),
  })
  assert.equal(noCapability.status, 503)
  if (!noCapability.body.ok) assert.equal(noCapability.body.error.code, 'capability-missing')

  const noDocument = await request(ALL, {
    service: {
      document: () => {
        throw new Error('还没有打开文档')
      },
    },
  })
  assert.equal(noDocument.status, 409)
  if (!noDocument.body.ok) assert.equal(noDocument.body.error.code, 'document-missing')
})

test('空模型 / 无几何可导出 → 422 dxf-nothing-to-export + 跳过原因', async () => {
  const empty: ProjectDocumentV8 = {
    ...fixtureDocument(),
    joints: [],
    members: [],
  }
  const response = await request(ALL, {
    doc: empty,
    writer: { ok: true, modulePath: '<stub>', write: () => new Uint8Array() },
  })
  assert.equal(response.status, 422)
  assert.equal(response.body.ok, false)
  if (!response.body.ok) {
    assert.equal(response.body.error.code, 'dxf-nothing-to-export')
    assert.match(response.body.error.message, /没有可写出的几何/)
  }
})

test('构建与路由不得共用同一个 writer 缓存污染（reset 后仍可用）', { skip: SKIP }, async () => {
  resetDxfWriterCache()
  const response = await request(ALL)
  assert.equal(response.status, 200)
})
