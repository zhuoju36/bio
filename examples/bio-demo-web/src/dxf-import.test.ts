/**
 * `POST /api/struct/import-dxf` 端点的**契约测试**。
 *
 * 锁的是"一次导入能不能被信任"的决策点：
 *
 *  - `preview` **只算不写**（文档与命令栈都不动）；
 *  - `apply` 用同一份 payload 重算，写入前校验**候选文档**，有 error → 422 且
 *    一个字节都不写；
 *  - 写入是**一步撤销**（N 根构件 + M 条连接共用一个撤销步）；
 *  - 锁定 → 422 + 解锁指引；缺内核 → 503 + 构建/配置步骤；
 *  - 坏 base64 / 超限 / 坏规则 / 没东西可导入 / 解析失败都给出可读的失败，
 *    且不改文档。
 *
 * 服务面替身用真的 `StructModelStore`（撤销语义就是生产用的那份），只把
 * "文档 → store → 快照"手写出来。内核用 `createMemoryBackend` 造的
 * `DraftDocument` 代替 wasm，因此这些用例不依赖 draft-rs 构建产物。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION_COORDINATE } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocument, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { createDraftService, createMemoryBackend } from '@building-in-one/bio-draft'
import type { DraftDocument, DraftEntity } from '@building-in-one/bio-draft'
import { StructModelStore } from '@building-in-one/bio-struct-model'
import {
  MAX_DXF_BYTES,
  dxfImportRequest,
  resetDxfOpenerCache,
} from './dxf-import.ts'
import {v8Document,  projectV6 } from './test-support.ts'
import type { DxfImportResponse, DxfImportService, DxfOpener } from './dxf-import.ts'

const SECTION = { id: 1, name: '300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const C30 = { id: 2, name: 'C30', kind: 'concrete' as const, E: 3e10 }

/** 一根已有梁 (0,0,0)–(6,0,0)，可派生。 */
function baseDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: 'DXF 导入端点',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 3,
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: SECTION.id,
        materialId: C30.id,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...overrides,
  }
}

interface Harness {
  readonly service: DxfImportService
  readonly store: StructModelStore
}

function createHarness(
  document: ProjectDocumentV8 = v8Document(baseDocument()),
): Harness {
  const store = StructModelStore.from(document)
  const service: DxfImportService = {
    document: () => store.documentV8(),
    // 导入写入口直接消费 v7（joint 身份），不按坐标二次换算。
    edit: (mutate) => {
      mutate(store)
    },
  }
  return { service, store }
}

/** 内存图纸 → 打开入口（不依赖 draft-rs wasm）。 */
async function openerOf(
  entities: readonly DraftEntity[],
): Promise<DxfOpener> {
  const document: DraftDocument = await createDraftService(
    createMemoryBackend({ entities }),
  ).open(new Uint8Array([1]))
  return { ok: true, modulePath: '<memory>', open: async () => document }
}

function encodeBase64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64')
}

const RULES = {
  units: 'mm',
  snapTolerance: 0.001,
  arcSegments: 16,
  layers: {
    // v8：图层规则只给字符串截面引用（`sec-N`）；材料由截面 parts 承载。
    BEAM: { target: 'frame', zOffset: 4, sectionId: 'sec-1' },
    AXIS: { target: 'ignore', zOffset: 0 },
  },
}

const BEAM_LINE: DraftEntity = {
  kind: 'line',
  rawType: 'LINE',
  layer: 'BEAM',
  points: [0, 0, 3000, 0],
}

function request(
  payload: unknown,
  options: {
    readonly service?: DxfImportService
    readonly opener: DxfOpener
    readonly locked?: boolean
  },
): Promise<DxfImportResponse> {
  return dxfImportRequest({
    payload,
    ...(options.service === undefined ? {} : { service: options.service }),
    opener: options.opener,
    ...(options.locked === true ? { locked: true } : {}),
  })
}

function previewPayload(entitiesFile = 'stub'): unknown {
  return { action: 'preview', file: { name: 'plan.dxf', dataBase64: encodeBase64(entitiesFile) }, rules: RULES }
}

function applyPayload(): unknown {
  return {
    action: 'apply',
    file: { name: 'plan.dxf', dataBase64: encodeBase64('stub') },
    rules: RULES,
  }
}

function failureOf(response: DxfImportResponse): {
  readonly code: string
  readonly message: string
  readonly field: string
  readonly issues: readonly { code: string; message: string }[]
} {
  assert.equal(response.body.ok, false, '应当是失败响应')
  if (response.body.ok) throw new Error('unreachable')
  return {
    code: response.body.error.code,
    message: response.body.error.message,
    field: response.body.error.field,
    issues: response.body.issues ?? [],
  }
}

/* ─────────────────────────── preview ─────────────────────────── */

test('preview：只算不写，报告给出构件数 / 跳过分类 / 吸附 / 去重 / 按层统计', async () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const response = await request(previewPayload(), {
    service,
    opener: await openerOf([BEAM_LINE]),
  })

  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
  if (!response.body.ok) return
  assert.equal(response.body.action, 'preview')
  assert.equal(response.body.report.frames, 1)
  assert.equal(response.body.report.links, 0)
  assert.equal(response.body.report.entities, 1)
  assert.equal(response.body.report.snapPairs, 0)
  // 1 µm 吸附统计：BEAM 线两端都不在已有 joint 上 → 新建 2 个，无合并。
  assert.equal(response.body.report.joints, 2, '计划涉及 2 个 joint')
  assert.equal(response.body.report.created, 2, '2 个 joint 都要新建')
  assert.equal(response.body.report.mergedPoints, 0, '没有坐标可吸附')
  assert.deepEqual(
    response.body.report.layers.map((layer) => [layer.name, layer.target, layer.frames]),
    [['BEAM', 'frame', 1]],
  )
  assert.deepEqual(projectV6(store), before, 'preview 不得改文档')
  assert.equal(store.undo(), false, 'preview 不得压撤销步')
})

test('preview：skipped 按原因分类（图层未映射 / 图元不支持 / 零长度）', async () => {
  const { service } = createHarness()
  const response = await request(previewPayload(), {
    service,
    opener: await openerOf([
      BEAM_LINE,
      { kind: 'point', rawType: 'POINT', layer: 'BEAM', points: [0, 0] },
      { kind: 'text', rawType: 'TEXT', layer: 'TEXT', points: [0, 0], text: 'KL1' },
      { kind: 'line', rawType: 'LINE', layer: 'AXIS', points: [0, 0, 1, 1] },
      { kind: 'line', rawType: 'LINE', layer: 'BEAM', points: [500, 0, 500, 0] },
    ]),
  })
  assert.equal(response.status, 200)
  if (!response.body.ok) return
  assert.equal(response.body.report.frames, 1)
  assert.equal(response.body.report.skippedTotal, 4)
  assert.deepEqual(
    response.body.report.skipped.map((group) => [group.code, group.count, group.layers.join('/')]),
    [
      ['kind-unsupported', 1, 'BEAM'],
      ['layer-ignored', 1, 'AXIS'],
      ['layer-not-mapped', 1, 'TEXT'],
      ['zero-length', 1, 'BEAM'],
    ],
  )
  for (const group of response.body.report.skipped) {
    assert.ok(group.reason.length > 0, `${group.code} 必须带原因`)
    assert.ok(group.rawTypes.length > 0, `${group.code} 必须带原始类型`)
  }
})

/* ─────────────────────────── apply ─────────────────────────── */

test('apply：写入构件 / 连接，坐标精确到 1e-6 m，返回前后计数', async () => {
  const { service, store } = createHarness()
  const response = await request(applyPayload(), {
    service,
    opener: await openerOf([
      BEAM_LINE,
      { kind: 'circle', rawType: 'CIRCLE', layer: 'BEAM', points: [6000, 0, 500] },
    ]),
  })

  assert.equal(response.status, 200, JSON.stringify(response.body))
  if (!response.body.ok) return
  assert.equal(response.body.action, 'apply')
  assert.equal(response.body.report.frames, 17, '1 根梁 + 16 段圆')
  assert.equal(response.body.applied?.membersBefore, 1)
  assert.equal(response.body.applied?.membersAfter, 18)
  assert.equal(response.body.applied?.frames, 17)
  assert.equal(response.body.applied?.memberIds.length, 17)
  // joint 报告与写入共用同一份计划 / 同一份当前文档：梁 2 点 + 圆 16 段点都新。
  assert.equal(response.body.report.joints, 18)
  assert.equal(response.body.report.created, 18)
  // 16 段圆共享端点：计划里 34 个坐标点只有 18 个唯一 joint → 合并 16 次。
  assert.equal(response.body.report.mergedPoints, 16)

  const document = projectV6(store)
  const imported = document.members.filter((member) => member.id !== 1)
  assert.equal(imported.length, 17)
  // 坐标：图纸 3000 mm → 3 m，标高取图层映射 4 m。
  assert.deepEqual(imported[0]!.points, [
    [0, 0, 4],
    [3, 0, 4],
  ])
  // 圆的 16 段：第一段从 0 rad 的 (6.5, 0) 到 π/8 的 (6.5cos, 0.5sin)。
  const chordStart = imported[1]!.points[0]!
  const chordEnd = imported[1]!.points[1]!
  assert.deepEqual(chordStart, [6.5, 0, 4])
  assert.ok(Math.abs(chordEnd[0] - (6 + 0.5 * Math.cos(Math.PI / 8))) < 1e-12, '弦终点 x')
  assert.ok(Math.abs(chordEnd[1] - 0.5 * Math.sin(Math.PI / 8)) < 1e-12, '弦终点 y')
  // v8 属性引用按规则带出（不猜，但给了就用）：构件只带字符串 sectionId，
  // 材料由截面 parts 承载（构件没有 materialId）。
  const importedV8 = store.documentV8().members.filter((member) => member.id !== 1)
  assert.equal(importedV8[0]!.sectionId, 'sec-1')
  assert.equal(
    Object.hasOwn(importedV8[0] as unknown as Record<string, unknown>, 'materialId'),
    false,
    'v8 构件不得有 materialId',
  )
  // 规则引用的截面的 parts 材料必须是文档里真实存在的材料。
  const beamSection = store.documentV8().frameSections.find((section) => section.id === 'sec-1')
  assert.ok(beamSection)
  const materialIds = new Set(store.documentV8().materials.map((material) => material.id))
  for (const part of beamSection.parts) assert.ok(materialIds.has(part.materialId))
})

test('apply：N 根构件 + M 条连接是**一步撤销**', async () => {
  const { service, store } = createHarness()
  const before = store.documentV8()
  const rules = {
    ...RULES,
    layers: {
      BEAM: { target: 'frame', zOffset: 0, sectionId: 'sec-1' },
      SPRING: { target: 'link', zOffset: 0, stiffness: [0, 0, 1e6, 0, 0, 0] },
    },
  }
  const response = await request(
    {
      action: 'apply',
      file: { name: 'plan.dxf', dataBase64: encodeBase64('stub') },
      rules,
    },
    {
      service,
      opener: await openerOf([
        BEAM_LINE,
        { kind: 'polyline', rawType: 'LWPOLYLINE', layer: 'BEAM', points: [0, 0, 0, 2000, 3000, 2000] },
        { kind: 'line', rawType: 'LINE', layer: 'SPRING', points: [0, 0, 3000, 0] },
      ]),
    },
  )
  assert.equal(response.status, 200, JSON.stringify(response.body))
  if (!response.body.ok) return
  assert.equal(response.body.applied?.membersAfter, 4, '1 根既有 + 2 段梁 + 1 条梁')
  assert.equal(response.body.applied?.linksAfter, 1)
  const importedDocument = store.documentV8()
  const importedLink = importedDocument.members.find((member) => member.kind === 'link')
  assert.ok(importedLink !== undefined, 'DXF 导入后应有 Link 构件')
  assert.ok(importedLink.linkPropertyId !== undefined, 'DXF 导入的 Link 必须引用 Link 属性')
  assert.equal(Object.hasOwn(importedLink, 'stiffness'), false, 'DXF 导入不得把规则刚度写成 v10 内联字段')
  const importedProperty = importedDocument.linkProperties?.find(
    (property) => property.id === importedLink.linkPropertyId,
  )
  assert.equal(importedProperty?.type, 'linear', 'DXF 规则的六刚度应物化为 linear 属性')
  assert.equal(importedProperty?.directions.U3?.effectiveStiffness, 1e6)

  const undone = store.undo()
  assert.equal(undone, true, '应当能撤销一步')
  const after = store.documentV8()
  assert.deepEqual(after.members.map((member) => member.id), [1], '一次撤销回到导入前（构件数回原值）')
  // 全量恢复：joints / nextJointId 也回到导入前，而不只是成员数。
  assert.deepEqual(after.joints, before.joints, '撤销恢复 joints（含新建结点的身份）')
  assert.equal(after.nextJointId, before.nextJointId, '撤销恢复 nextJointId')
  // 核心 addLinkProperty 的撤销把字段恢复成空数组（原文档可能是 undefined）；
  // 两者在文档语义上都是"没有 Link 属性"，这里只断言属性确实随导入撤销。
  assert.equal(
    after.linkProperties?.length ?? 0,
    before.linkProperties?.length ?? 0,
    '撤销移除随导入新建的 Link 属性',
  )
  assert.equal(
    after.members.some((member) => member.kind === 'link'),
    false,
    '连接也一起撤销',
  )
})

test('apply：候选文档校验失败 → 422 列 issues，不写、不压撤销步', async () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const rules = {
    ...RULES,
    layers: { BEAM: { target: 'frame', zOffset: 0, sectionId: 'sec-999' } },
  }
  const response = await request(
    { action: 'apply', file: { name: 'plan.dxf', dataBase64: encodeBase64('stub') }, rules },
    { service, opener: await openerOf([BEAM_LINE]) },
  )

  assert.equal(response.status, 422)
  const failure = failureOf(response)
  assert.equal(failure.code, 'dxf-candidate-invalid')
  assert.ok(failure.issues.length > 0, '必须列出具体问题')
  // v7 校验器把它报成 `member-section-missing`，旧的 v6 只读投影报
  // `frame-section-missing`；两者都是"悬空截面引用"，脚本不绑死其中一个。
  assert.ok(
    failure.issues.some((issue) => issue.code === 'member-section-missing'),
    `应报 member-section-missing（v7 校验器已接管截面引用）：${failure.issues.map((issue) => issue.code).join(', ')}`,
  )
  assert.deepEqual(projectV6(store), before, '失败不得改文档')
  assert.equal(store.undo(), false, '失败不得压撤销步')
})

test('apply：写入前回调拿到"即将被改的"文档（撤销点不记错文档）', async () => {
  const { service } = createHarness()
  const seen: number[] = []
  const response = await dxfImportRequest({
    payload: applyPayload(),
    service,
    opener: await openerOf([BEAM_LINE]),
    onWillWrite: (document) => {
      seen.push(document.members.length)
    },
  })
  assert.equal(response.status, 200)
  assert.deepEqual(seen, [1], '回调在写入前调用一次，拿到的是导入前的成员数')

  // 预览 / 失败路径不调用：没有写入就没有撤销点。
  const previewSeen: number[] = []
  const preview = await dxfImportRequest({
    payload: previewPayload(),
    service,
    opener: await openerOf([BEAM_LINE]),
    onWillWrite: (document) => {
      previewSeen.push(document.members.length)
    },
  })
  assert.equal(preview.status, 200)
  assert.deepEqual(previewSeen, [])

  const failedSeen: number[] = []
  const failed = await dxfImportRequest({
    payload: {
      action: 'apply',
      file: { name: 'plan.dxf', dataBase64: encodeBase64('stub') },
      rules: { ...RULES, layers: { BEAM: { target: 'frame', zOffset: 0, sectionId: 'sec-999' } } },
    },
    service,
    opener: await openerOf([BEAM_LINE]),
    onWillWrite: (document) => {
      failedSeen.push(document.members.length)
    },
  })
  assert.equal(failed.status, 422)
  assert.deepEqual(failedSeen, [], '候选校验失败不调用写入前回调')
})

test('apply：没有可导入的构件 → 422，不改文档', async () => {
  const { service, store } = createHarness()
  const response = await request(applyPayload(), {
    service,
    opener: await openerOf([{ kind: 'line', rawType: 'LINE', layer: 'AXIS', points: [0, 0, 1, 1] }]),
  })
  assert.equal(response.status, 422)
  const failure = failureOf(response)
  assert.equal(failure.code, 'dxf-nothing-to-import')
  assert.equal(store.undo(), false)
})

/* ─────────────────────────── 拒绝路径 ─────────────────────────── */

test('锁定：422 + 解锁指引，文档不变', async () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const response = await request(applyPayload(), {
    service,
    opener: await openerOf([BEAM_LINE]),
    locked: true,
  })
  assert.equal(response.status, 422)
  const failure = failureOf(response)
  assert.equal(failure.code, 'model-locked')
  assert.match(failure.message, /解锁/)
  assert.deepEqual(projectV6(store), before)

  // 锁定只拦写入：预览仍然可用（只读）。
  const preview = await request(previewPayload(), {
    service,
    opener: await openerOf([BEAM_LINE]),
    locked: true,
  })
  assert.equal(preview.status, 200, '锁定态 preview 仍可用')
})

test('缺内核：503 + 可操作的构建 / 配置说明', async () => {
  const { service } = createHarness()
  resetDxfOpenerCache()
  // 用真实解析器：环境里既没有 DXF_MODULE 也没有 DRAFT_MODULE。
  const { createDxfOpener } = await import('./dxf-import.ts')
  const opener = createDxfOpener({})
  const response = await request(previewPayload(), { service, opener })
  assert.equal(response.status, 503)
  const failure = failureOf(response)
  assert.equal(failure.code, 'dxf-module-missing')
  assert.match(failure.message, /未配置 DXF 解析组件/)
  assert.match(failure.message, /draft_io\.js/)
})

test('缺内核：配置了不存在的路径 → 503 且点名那个路径', async () => {
  const { service } = createHarness()
  const { createDxfOpener } = await import('./dxf-import.ts')
  const opener = createDxfOpener({ DXF_MODULE: '/nonexistent/draft_io.js' })
  const response = await request(previewPayload(), { service, opener })
  assert.equal(response.status, 503)
  const failure = failureOf(response)
  assert.match(failure.message, /nonexistent/)
})

test('坏 base64 / 空文件 / 超限：400 / 400 / 413，均不改文档', async () => {
  const { service, store } = createHarness()
  const opener = await openerOf([BEAM_LINE])

  const bad = await request(
    { action: 'preview', file: { name: 'x.dxf', dataBase64: 'not base64!!' }, rules: RULES },
    { service, opener },
  )
  assert.equal(bad.status, 400)
  assert.equal(failureOf(bad).code, 'dxf-file-base64-invalid')

  const empty = await request(
    { action: 'preview', file: { name: 'x.dxf', dataBase64: '' }, rules: RULES },
    { service, opener },
  )
  assert.equal(empty.status, 400)
  assert.equal(failureOf(empty).code, 'dxf-file-empty')

  // 只按长度估算就该被拒（不需要真的分配 20 MB 的解码结果）。
  const oversized = 'A'.repeat(Math.ceil((MAX_DXF_BYTES * 4) / 3) + 8)
  const big = await request(
    { action: 'preview', file: { name: 'big.dxf', dataBase64: oversized }, rules: RULES },
    { service, opener },
  )
  assert.equal(big.status, 413)
  assert.equal(failureOf(big).code, 'dxf-file-too-large')

  assert.equal(store.undo(), false, '拒绝路径不得压撤销步')
})

test('坏规则：连接缺刚度 → 422 dxf-stiffness-missing，不改文档', async () => {
  const { service, store } = createHarness()
  const response = await request(
    {
      action: 'apply',
      file: { name: 'plan.dxf', dataBase64: encodeBase64('stub') },
      rules: { units: 'mm', layers: { BEAM: { target: 'link', zOffset: 0 } } },
    },
    { service, opener: await openerOf([BEAM_LINE]) },
  )
  assert.equal(response.status, 422)
  const failure = failureOf(response)
  assert.equal(failure.code, 'dxf-stiffness-missing')
  assert.equal(failure.field, 'rules.layers.BEAM.stiffness')
  assert.equal(store.undo(), false)
})

test('解析失败（不是 DXF）→ 422 dxf-parse-failed', async () => {
  const { service, store } = createHarness()
  const opener: DxfOpener = {
    ok: true,
    modulePath: '<boom>',
    open: async () => {
      throw new Error('DXF 解析失败: 缺少 SECTION')
    },
  }
  const response = await request(previewPayload(), { service, opener })
  assert.equal(response.status, 422)
  const failure = failureOf(response)
  assert.equal(failure.code, 'dxf-parse-failed')
  assert.match(failure.message, /缺少 SECTION/)
  assert.equal(store.undo(), false)
})

test('没有打开文档 → 400 document-missing；未装配工作台 → 503', async () => {
  const broken: DxfImportService = {
    document: () => {
      throw new Error('尚未打开文档')
    },
    edit: () => {
      throw new Error('unreachable')
    },
  }
  const opener = await openerOf([BEAM_LINE])
  const missing = await request(previewPayload(), { service: broken, opener })
  assert.equal(missing.status, 400)
  assert.equal(failureOf(missing).code, 'document-missing')

  const noWorkbench = await request(previewPayload(), { opener })
  assert.equal(noWorkbench.status, 503)
  assert.equal(failureOf(noWorkbench).code, 'capability-missing')
})

test('请求体畸形：非对象 / 未知 action / 缺 rules / 缺 file 都是可读 400', async () => {
  const { service } = createHarness()
  const opener = await openerOf([BEAM_LINE])

  const notObject = await request('nope', { service, opener })
  assert.equal(notObject.status, 400)
  assert.equal(failureOf(notObject).code, 'request-invalid')

  const unknownAction = await request({ action: 'merge', rules: RULES }, { service, opener })
  assert.equal(unknownAction.status, 400)
  assert.equal(failureOf(unknownAction).code, 'dxf-action-invalid')

  const missingRules = await request(
    { action: 'preview', file: { name: 'x.dxf', dataBase64: encodeBase64('x') } },
    { service, opener },
  )
  assert.equal(missingRules.status, 400)
  assert.equal(failureOf(missingRules).code, 'dxf-rules-invalid')

  const missingFile = await request({ action: 'preview', rules: RULES }, { service, opener })
  assert.equal(missingFile.status, 400)
  assert.equal(failureOf(missingFile).code, 'dxf-file-missing')
})

/* ───────────────────── P6.2：面导入（三角面 / 四角面）───────────────────── */

/** 带一块面截面的文档：面构件要 `params.thickness`，且需要材料 E。 */
function documentWithSlabSection(): ProjectDocumentV8 {
  return v8Document(
    baseDocument({
      nextId: 5,
      frameSections: [SECTION],
      // 面截面只有厚度（ADR-0045）：不再带 shape / kind。
      surfaceSections: [
        { id: 3, name: '板 t=200', params: { thickness: 0.2 } },
        // 故意缺厚度的面截面：用来验证候选文档校验会在写盘前拦下它。
        { id: 4, name: '无厚度面', params: {} },
      ],
    }),
  )
}

const FILL_RULES = {
  units: 'mm',
  snapTolerance: 0.001,
  layers: {
    FILL: { target: 'surface', zOffset: 0, sectionId: 'sec-3' },
  },
}

const FILL_HATCH: DraftEntity = {
  kind: 'hatch',
  rawType: 'HATCH',
  layer: 'FILL',
  points: [],
  loops: [
    [
      [0, 0, 0],
      [4000, 0, 0],
      [4000, 3000, 0],
      [0, 3000, 0],
    ],
  ],
}

const FILL_FACE3D: DraftEntity = {
  kind: 'face3d',
  rawType: '3DFACE',
  layer: 'FILL',
  points: [],
  points3d: [0, 0, 1000, 4000, 0, 1000, 0, 3000, 1000],
}

test('preview：HATCH 单环 → 四角面，报告给出面 / 三角面 / 四角面计数与单位', async () => {
  const { service, store } = createHarness(documentWithSlabSection())
  const before = projectV6(store)
  const response = await request(
    {
      action: 'preview',
      file: { name: 'plan.dxf', dataBase64: encodeBase64('stub') },
      rules: FILL_RULES,
    },
    { service, opener: await openerOf([FILL_HATCH, FILL_FACE3D]) },
  )

  assert.equal(response.status, 200)
  if (!response.body.ok) return assert.fail(response.body.error.message)
  const report = response.body.report
  assert.equal(report.faces, 2, '一个四角面 + 一个三角面')
  assert.equal(report.quads, 1)
  assert.equal(report.triangles, 1)
  assert.equal(report.triangulated, 0)
  assert.equal(report.units, 'mm')
  assert.equal(report.skippedTotal, 0)
  assert.deepEqual(
    report.layers.map((layer) => [layer.name, layer.target, layer.faces, layer.triangles, layer.quads]),
    [['FILL', 'surface', 2, 1, 1]],
  )
  assert.deepEqual(projectV6(store), before, 'preview 不得改文档')
})

test('apply：面写成 surface 构件（corners + 锚点 points），一步撤销', async () => {
  const { service, store } = createHarness(documentWithSlabSection())
  const response = await request(
    {
      action: 'apply',
      file: { name: 'plan.dxf', dataBase64: encodeBase64('stub') },
      rules: FILL_RULES,
    },
    { service, opener: await openerOf([FILL_HATCH, FILL_FACE3D]) },
  )

  assert.equal(response.status, 200)
  if (!response.body.ok) return assert.fail(response.body.error.message)
  const applied = response.body.applied
  assert.equal(applied?.faces, 2)
  assert.equal(applied?.quads, 1)
  assert.equal(applied?.triangles, 1)
  assert.equal(applied?.faceIds.length, 2)
  const after = projectV6(store)
  assert.equal(after.members.length, 3, '原 1 根梁 + 2 块面')
  const faces = after.members.filter((member) => member.kind === 'surface')
  assert.equal(faces.length, 2)
  const quad = faces.find((face) => face.corners?.length === 4)
  assert.ok(quad !== undefined)
  assert.deepEqual(quad.corners, [
    [0, 0, 0],
    [4, 0, 0],
    [4, 3, 0],
    [0, 3, 0],
  ])
  // 锚点口径：points = [corners[0], corners[2]]（与文档契约同一条公式）。
  assert.deepEqual(quad.points, [
    [0, 0, 0],
    [4, 3, 0],
  ])
  const quadV8 = store.documentV8().members.find((member) => member.id === quad.id)
  assert.ok(quadV8)
  assert.equal(quadV8.sectionId, 'sec-3', '面构件引用规则给的字符串截面 id')
  assert.equal(
    Object.hasOwn(quadV8 as unknown as Record<string, unknown>, 'materialId'),
    false,
    'v8 构件不得有 materialId',
  )
  assert.equal('surface' in quad, false, '缺省 shell 不写进文档（避免两份逐位不同的 JSON）')
  const triangle = faces.find((face) => face.corners?.length === 3)
  assert.ok(triangle !== undefined)
  assert.deepEqual(triangle.points, [
    [0, 0, 1],
    [0, 3, 1],
  ])

  // 一步撤销：两块面 + 无连接共用一个撤销步。
  assert.equal(store.undo(), true)
  assert.equal(projectV6(store).members.length, 1)
})

test('apply：HATCH 带洞 → 整图元 skipped（归 P6.3），只写得出的面', async () => {
  const { service, store } = createHarness(documentWithSlabSection())
  const response = await request(
    {
      action: 'apply',
      file: { name: 'plan.dxf', dataBase64: encodeBase64('stub') },
      rules: FILL_RULES,
    },
    {
      service,
      opener: await openerOf([
        FILL_HATCH,
        {
          kind: 'hatch',
          rawType: 'HATCH',
          layer: 'FILL',
          points: [],
          loops: [
            [
              [0, 0, 0],
              [9000, 0, 0],
              [9000, 9000, 0],
              [0, 9000, 0],
            ],
            [
              [1000, 1000, 0],
              [2000, 1000, 0],
              [2000, 2000, 0],
            ],
          ],
        },
      ]),
    },
  )

  assert.equal(response.status, 200)
  if (!response.body.ok) return assert.fail(response.body.error.message)
  assert.equal(response.body.report.faces, 1, '只有单环那块面能建')
  const skip = response.body.report.skipped.find((group) => group.code === 'hatch-holes-unsupported')
  assert.ok(skip !== undefined, '带洞图元必须出现在 skipped 分类里')
  assert.equal(skip.count, 1)
  assert.match(skip.reason, /P6\.3/)
  assert.equal(projectV6(store).members.filter((member) => member.kind === 'surface').length, 1)
})

test('apply：面缺截面厚度 → 候选文档校验 422，不写文档', { skip: 'v8 的 SurfaceSection 必填正 thickness，且 parts 宽高必须等于厚度：可打开的 v8 文档里不存在“缺厚度的面截面”，原「缺厚度 → 候选校验 422」场景已不可构造（由打开期 validateProjectDocumentV8 的 section-thickness-invalid 拦截）。本轮 from-draft 迁移后同一请求的 422 路径变成 member-section-missing（面构件引用了不存在的 sec-4：无厚度的旧面截面在 v8 构造时就被丢弃），不再验证“缺厚度”；保留 skip，避免用一个语义已变的断言假装覆盖。' }, async () => {
  const { service, store } = createHarness(documentWithSlabSection())
  const before = projectV6(store)
  const response = await request(
    {
      action: 'apply',
      file: { name: 'plan.dxf', dataBase64: encodeBase64('stub') },
      rules: {
        ...FILL_RULES,
        // 引用的梁截面没有 params.thickness：面派生不出壳厚。
        layers: { FILL: { target: 'surface', zOffset: 0, sectionId: 'sec-4' } },
      },
    },
    { service, opener: await openerOf([FILL_HATCH]) },
  )

  assert.equal(response.status, 422)
  const failure = failureOf(response)
  assert.equal(failure.code, 'dxf-candidate-invalid')
  assert.ok(
    failure.issues.some((issue) => issue.code === 'section-thickness-missing'),
    JSON.stringify(failure.issues),
  )
  assert.deepEqual(projectV6(store), before)
})

test('import：图层面 → 三角化 n>4 轮廓，报告 triangulated 数', async () => {
  const { service } = createHarness(documentWithSlabSection())
  const polygon: DraftEntity = {
    kind: 'polyline',
    rawType: 'LWPOLYLINE',
    layer: 'FILL',
    points: [],
    points3d: [0, 0, 0, 6000, 0, 0, 6000, 2000, 0, 3000, 2000, 0, 3000, 6000, 0, 0, 6000, 0],
    closed: true,
  }
  const response = await request(
    {
      action: 'preview',
      file: { name: 'plan.dxf', dataBase64: encodeBase64('stub') },
      rules: FILL_RULES,
    },
    { service, opener: await openerOf([polygon]) },
  )

  assert.equal(response.status, 200)
  if (!response.body.ok) return assert.fail(response.body.error.message)
  // 6 个顶点 → 4 个三角形，全部标记为 triangulated。
  assert.equal(response.body.report.faces, 4)
  assert.equal(response.body.report.triangles, 4)
  assert.equal(response.body.report.triangulated, 4)
})
