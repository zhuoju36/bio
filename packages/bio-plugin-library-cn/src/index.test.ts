import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context } from 'cordis'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  createBuiltinSectionShapeRegistry,
  materialFromLibrary,
  sectionFromLibrary,
} from '@building-in-one/bio-struct-analysis'
import type {
  LibrarySpec,
  MaterialLibraryEntry,
  ProjectDocumentV8,
  SectionLibraryEntry,
  SectionLibraryPart,
  SectionPart,
  StructMaterial,
} from '@building-in-one/bio-struct-analysis'
import structWorkbenchPlugin from '@building-in-one/bio-plugin-struct-workbench'

import {
  CN_LIBRARIES,
  GB_CN_MATERIALS,
  GB_CN_MATERIAL_ENTRIES,
  GB_CN_SECTIONS,
  GB_CN_SECTION_ENTRIES,
  LibraryCnPlugin,
} from './index.ts'

/**
 * 内置库插件（v8）：数据质量 + 装配 + 端到端导入。
 *
 * 数据断言只校验"口径"（v8 单位、正数、无 v6 顶层强度字段、公式量级），
 * 不校验规范表逐位数值——本库是**常用值**，逐位对照需要另建"规格表库"
 * （文件头已写明口径与误差来源）。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

function blankDocument(): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '内置库导入测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 1,
    nextJointId: 1,
    joints: [],
    members: [],
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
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

function materialEntry(entryId: string): MaterialLibraryEntry {
  const entry = GB_CN_MATERIALS.get(entryId)
  if (entry === undefined) throw new Error(`夹具错误：材料库没有 ${entryId}`)
  return entry
}

function sectionEntry(entryId: string): SectionLibraryEntry {
  const entry = GB_CN_SECTIONS.get(entryId)
  if (entry === undefined) throw new Error(`夹具错误：截面库没有 ${entryId}`)
  return entry
}

/** 文档里的材料实体（截面导入按材料名解析，需要先有这些材料）。 */
const DOC_MATERIALS: readonly StructMaterial[] = GB_CN_MATERIAL_ENTRIES.map((entry, index) => ({
  ...materialFromLibrary(GB_CN_MATERIALS, entry),
  id: `mat-${index + 1}`,
}))

const SHAPES = createBuiltinSectionShapeRegistry()

/** 库条目的唯一 part → 形状公式的 kind + params（v8 part 的形状映射）。 */
function computeEntry(entry: SectionLibraryEntry) {
  const part = entry.parts[0]
  if (part === undefined || entry.parts.length !== 1) {
    throw new Error(`夹具错误：${entry.entryId} 不是单 part 均匀截面`)
  }
  const mapped = shapeParamsOf(part)
  const spec = SHAPES.get(mapped.shape)
  if (spec === undefined) throw new Error(`夹具错误：形状 ${mapped.shape} 没有内置公式`)
  return spec.compute(mapped.params)
}

function shapeParamsOf(part: SectionPart | SectionLibraryPart): { shape: string; params: Record<string, number> } {
  switch (part.shape) {
    case 'I':
      return { shape: 'h', params: { h: part.height, b: part.flangeWidth, tw: part.webThickness, tf: part.flangeThickness } }
    case 'box':
      return { shape: 'box', params: { b: part.width, h: part.height, t: part.wallThickness } }
    case 'circle-tube':
      return { shape: 'ring', params: { d: part.outer, t: part.thickness } }
    case 'tee':
      return { shape: 'tee', params: { h: part.height, bf: part.flangeWidth, tw: part.webThickness, tf: part.flangeThickness } }
    case 'channel':
    case 'zed':
      return { shape: part.shape, params: { h: part.height, b: part.flangeWidth, tw: part.webThickness, tf: part.flangeThickness } }
    case 'angle':
      return { shape: 'angle', params: { a: part.legA, b: part.legB, t: part.thickness } }
    default:
      throw new Error(`夹具错误：形状 ${part.shape} 不在本库数据里`)
  }
}

/* ─────────────────────────── 数据质量 ─────────────────────────── */

test('材料库：id / kind / version 正确，条目覆盖混凝土 / 钢材 / 钢筋 / 铝合金 / 木材', () => {
  assert.equal(GB_CN_MATERIALS.id, 'gb-cn')
  assert.equal(GB_CN_MATERIALS.kind, 'material')
  assert.equal(GB_CN_MATERIALS.version, '2024-11')
  assert.equal(GB_CN_SECTIONS.id, 'gb-cn')
  assert.equal(GB_CN_SECTIONS.kind, 'section')
  assert.equal(GB_CN_SECTIONS.version, '2024-11')

  assert.deepEqual(
    GB_CN_MATERIAL_ENTRIES.map((entry) => entry.entryId),
    [
      'C20',
      'C25',
      'C30',
      'C35',
      'C40',
      'C45',
      'C50',
      'Q235',
      'Q355',
      'HPB300',
      'HRB400',
      'HRB500',
      '6061-T6',
      '6063-T5',
      '6082-T6',
      'TC17',
      'TC15',
      'TC13',
      'TC11',
    ],
  )
  const ids = GB_CN_MATERIAL_ENTRIES.map((entry) => entry.entryId)
  assert.equal(new Set(ids).size, ids.length, 'entryId 必须唯一（origin 与去重都靠它）')
  assert.equal(GB_CN_MATERIALS.get('C30')?.name, 'C30 混凝土')
  assert.equal(GB_CN_MATERIALS.get('NOPE'), undefined)
})

test('材料库：C30 / Q235 的常用物理量与 v8 单位一致（kPa / kN/m³ / 1/℃）', () => {
  const c30 = materialEntry('C30')
  assert.equal(c30.kind, 'concrete')
  assert.equal(c30.grade, 'C30')
  assert.equal(c30.elastic.E, 3.0e7)
  assert.equal(c30.elastic.nu, 0.2)
  assert.equal(c30.elastic.density, 25)
  assert.equal(c30.elastic.alpha, 1.0e-5)

  const q235 = materialEntry('Q235')
  assert.equal(q235.kind, 'steel')
  assert.equal(q235.grade, 'Q235')
  assert.equal(q235.elastic.E, 2.06e8)
  assert.equal(q235.elastic.nu, 0.3)
  assert.equal(q235.elastic.density, 78.5)
  assert.equal(q235.elastic.alpha, 1.2e-5)

  for (const entry of GB_CN_MATERIAL_ENTRIES) {
    assert.ok(Number.isFinite(entry.elastic.E) && entry.elastic.E > 0, `${entry.entryId} 的 E 必须为正`)
    assert.ok(entry.elastic.nu > 0 && entry.elastic.nu < 0.5, `${entry.entryId} 的 ν 必须在 (0, 0.5)`)
    assert.ok(entry.elastic.density > 0, `${entry.entryId} 的密度必须为正`)
    assert.ok(entry.elastic.alpha !== undefined && entry.elastic.alpha > 0, `${entry.entryId} 的 α 必须为正`)
    assert.ok(entry.grade !== undefined && entry.grade.length > 0, `${entry.entryId} 必须有规范牌号`)
  }
})

test('材料库：钢筋 / 铝合金 / 木材按 GB 50010 / GB 50429 / GB 50005 的物理量入库', () => {
  const rebar: readonly [string, string, number][] = [
    ['HPB300', 'HPB300', 2.1e8],
    ['HRB400', 'HRB400', 2.0e8],
    ['HRB500', 'HRB500', 2.0e8],
  ]
  for (const [entryId, grade, E] of rebar) {
    const entry = materialEntry(entryId)
    assert.equal(entry.kind, 'rebar', `${entryId} 必须是 rebar`)
    assert.equal(entry.grade, grade)
    assert.equal(entry.elastic.E, E, `${entryId} 的 E 按 GB 50010 表 4.2.5`)
    assert.equal(entry.elastic.nu, 0.3)
    assert.equal(entry.elastic.density, 78.5)
    assert.equal(entry.elastic.alpha, 1.2e-5)
  }

  for (const entryId of ['6061-T6', '6063-T5', '6082-T6'] as const) {
    const entry = materialEntry(entryId)
    assert.equal(entry.kind, 'aluminum')
    assert.equal(entry.grade, entryId)
    assert.equal(entry.elastic.E, 7.0e7, 'GB 50429 表 4.2.4：E = 7.0×10⁴ N/mm²')
    assert.equal(entry.elastic.nu, 0.3)
    assert.equal(entry.elastic.density, 27.0)
    assert.equal(entry.elastic.alpha, 2.3e-5)
  }

  for (const [entryId, E] of [
    ['TC17', 1.0e7],
    ['TC15', 1.0e7],
    ['TC13', 1.0e7],
    ['TC11', 9.0e6],
  ] as const) {
    const entry = materialEntry(entryId)
    assert.equal(entry.kind, 'timber')
    assert.equal(entry.grade, entryId)
    assert.equal(entry.elastic.E, E, `${entryId} 的 E 按 GB 50005-2017 表 4.3.1-3`)
    assert.equal(entry.elastic.nu, 0.3, '等效各向同性假设')
    assert.equal(entry.elastic.density, 5.0)
    assert.equal(entry.elastic.alpha, 5.0e-6)
    assert.equal(entry.design, undefined, '木材设计强度归设计插件按牌号 / 组别查表')
  }
})

test('材料库条目不含 v6 顶层规范强度字段（强度归规范插件 / v8 design）', () => {
  const strengthKeys = ['fck', 'fcd', 'ftk', 'ftd', 'fy', 'fyd']
  for (const entry of GB_CN_MATERIAL_ENTRIES) {
    for (const key of strengthKeys) {
      assert.equal(
        Object.hasOwn(entry, key),
        false,
        `${entry.entryId} 不应带 ${key}：强度归规范插件，同一牌号在 GB/EN 下不同`,
      )
    }
    assert.equal(entry.design, undefined, `${entry.entryId} 不应带 design：强度由规范插件按 grade 查表`)
  }
})

test('截面库：九条型号齐全、尺寸用米、parts 是单 part 且材料名引用 Q355', () => {
  assert.deepEqual(
    GB_CN_SECTION_ENTRIES.map((entry) => entry.entryId),
    [
      'HW200x200',
      'HW300x300',
      'HM294x200',
      'BOX200x200x12',
      'CHS400x12',
      'C20a',
      'L100x10',
      'T200x200',
      'Z200x70x2.5',
    ],
  )
  for (const entry of GB_CN_SECTION_ENTRIES) {
    assert.equal(entry.kind, 'uniform')
    assert.equal(entry.parts.length, 1, `${entry.entryId} 是单 part 均匀截面`)
    const part = entry.parts[0]!
    assert.equal(part.role, 'steel')
    assert.equal(part.material, 'Q355')
    const params = Object.entries(shapeParamsOf(part).params)
    for (const [key, value] of params) {
      assert.ok(Number.isFinite(value) && value > 0, `${entry.entryId}.${key} 必须是正的有限数值（米）`)
      assert.ok(value < 1, `${entry.entryId}.${key}=${value} 看着像毫米：文档层一律米`)
    }
    const computed = computeEntry(entry)
    for (const key of ['A', 'Iv', 'Iw', 'J'] as const) {
      const value = computed[key]
      assert.ok(
        Number.isFinite(value) && value > 0,
        `${entry.entryId} 算出的 ${key} 必须为正的有限数，实际 ${String(value)}`,
      )
    }
  }
})

/** 旧 `hSectionProperties` 的公式（改造前库里写死特性的来源），用于回归对拍。 */
function legacyHSection(h: number, b: number, tw: number, tf: number) {
  const hw = h - 2 * tf
  return {
    A: 2 * b * tf + hw * tw,
    Iw: (b * h ** 3 - (b - tw) * hw ** 3) / 12,
    Iv: (2 * tf * b ** 3 + hw * tw ** 3) / 12,
    J: (2 * b * tf ** 3 + hw * tw ** 3) / 3,
  }
}

test('截面库：HW/HM 三型号与改造前 hSectionProperties 的旧值逐位相同', () => {
  for (const entryId of ['HW200x200', 'HW300x300', 'HM294x200']) {
    const entry = sectionEntry(entryId)
    const part = entry.parts[0]!
    if (part.shape !== 'I') throw new Error(`夹具错误：${entryId} 不是 I part`)
    const expected = legacyHSection(part.height, part.flangeWidth, part.webThickness, part.flangeThickness)
    const computed = computeEntry(entry)
    for (const key of ['A', 'Iv', 'Iw', 'J'] as const) {
      const relative = Math.abs(computed[key] - expected[key]) / Math.max(Math.abs(expected[key]), 1)
      assert.ok(relative < 1e-12, `${entryId}.${key} 应与旧公式逐位一致（相对 ${relative}）`)
    }
  }

  const hw300 = computeEntry(sectionEntry('HW300x300'))
  assert.ok(Math.abs(hw300.A - 0.0117) < 1e-12, `A=${hw300.A}`)
  assert.ok(Math.abs(hw300.Iw - 1.9932749999999996e-4) < 1e-12, `Iw=${hw300.Iw}`)
  assert.ok(Math.abs(hw300.Iv - 6.752249999999999e-5) < 1e-12, `Iv=${hw300.Iv}`)
  assert.ok(hw300.Iw > hw300.Iv, 'H 型钢的强轴必须是 Iw')
})

test('截面库：与 GB/T 11263 规格表（含圆角）的偏差来自圆角，A/Iw 偏小 5% 以内', () => {
  const specTable = {
    HW200x200: { A: 6.353e-3, Iw: 4.72e-5, Iv: 1.6e-5 },
    HW300x300: { A: 1.198e-2, Iw: 2.04e-4, Iv: 6.75e-5 },
    HM294x200: { A: 7.303e-3, Iw: 1.14e-4, Iv: 1.6e-5 },
  } as const
  for (const [entryId, expected] of Object.entries(specTable)) {
    const computed = computeEntry(sectionEntry(entryId))
    const deviation = (actual: number, reference: number) => (actual - reference) / reference
    const aDev = deviation(computed.A, expected.A)
    const iwDev = deviation(computed.Iw, expected.Iw)
    const ivDev = deviation(computed.Iv, expected.Iv)
    assert.ok(aDev > -0.05 && aDev < 0.02, `${entryId} A 偏差 ${(aDev * 100).toFixed(2)}% 超限`)
    assert.ok(iwDev > -0.05 && iwDev < 0.02, `${entryId} Iw 偏差 ${(iwDev * 100).toFixed(2)}% 超限`)
    assert.ok(Math.abs(ivDev) < 0.02, `${entryId} Iv 偏差 ${(ivDev * 100).toFixed(2)}% 应小于 2%`)
  }
})

test('截面库：方箱 / 圆管 / 槽钢 / 角钢 / T / Z 形的量级正确', () => {
  const box = computeEntry(sectionEntry('BOX200x200x12'))
  assert.ok(Math.abs(box.Iw - box.Iv) < 1e-12, '正方形箱形的两个主轴惯性矩必须相等')
  assert.ok(Math.abs(box.A - 0.009024) < 1e-12, `A=${box.A}`)

  const pipe = computeEntry(sectionEntry('CHS400x12'))
  assert.ok(Math.abs(pipe.A - 0.0146272553951141) < 1e-12, `A=${pipe.A}`)
  assert.ok(Math.abs(pipe.J - 2 * pipe.Iw) < 1e-15, '圆管 J = 2I')

  const channel = computeEntry(sectionEntry('C20a'))
  assert.ok(Math.abs(channel.A - 0.002852) < 1e-12, `A=${channel.A}`)
  assert.ok(Math.abs(channel.A - 2.883e-3) / 2.883e-3 < 0.02, 'A 与规格表偏差应 < 2%')
  assert.ok((channel.centroidOffset?.[0] ?? 0) < 0, '槽钢形心偏向腹板')

  const angle = computeEntry(sectionEntry('L100x10'))
  assert.ok(Math.abs(angle.A - 0.0019) < 1e-12, `A=${angle.A}`)
  assert.ok(Math.abs(Math.abs(angle.principalAngle ?? 0) - Math.PI / 4) < 1e-12, '等边角钢主轴 |角度|=45°')

  const tee = computeEntry(sectionEntry('T200x200'))
  assert.ok(Math.abs(tee.A - (0.2 * 0.012 + (0.2 - 0.012) * 0.008)) < 1e-12, `A=${tee.A}`)
  assert.equal(tee.principalAngle, undefined, 'T 形单轴对称，主轴不斜')
  assert.ok((tee.centroidOffset?.[1] ?? 0) > 0, '翼缘在上 → 形心高于轮廓中心')

  const zed = computeEntry(sectionEntry('Z200x70x2.5'))
  assert.ok(Math.abs(zed.A - 8.375e-4) < 1e-12, `A=${zed.A}`)
  assert.equal(zed.centroidOffset, undefined, '点对称 → 形心在轮廓中心')
  assert.ok(Math.abs(zed.principalAngle ?? 0) > 0.1, 'Z 形主轴必须斜')
})

test('每一条材料/截面条目都能通过 v8 契约转换（库数据必须自身可导入）', () => {
  for (const entry of GB_CN_MATERIAL_ENTRIES) {
    const definition = materialFromLibrary(GB_CN_MATERIALS, entry)
    assert.equal(definition.origin.kind, 'library')
    assert.equal(
      definition.origin.kind === 'library' ? definition.origin.libraryVersion : undefined,
      '2024-11',
    )
    assert.equal(
      definition.origin.kind === 'library' ? definition.origin.entryId : undefined,
      entry.entryId,
    )
  }
  for (const entry of GB_CN_SECTION_ENTRIES) {
    const definition = sectionFromLibrary(GB_CN_SECTIONS, entry, DOC_MATERIALS)
    assert.equal(definition.kind, 'uniform')
    assert.equal(definition.parts.length, 1)
    const materialId = definition.parts[0]!.materialId
    const material = DOC_MATERIALS.find((candidate) => candidate.id === materialId)
    assert.equal(material?.name, 'Q355', `${entry.entryId} 的 part 必须解析到 Q355`)
  }
})

/* ─────────────────────────── 装配 ─────────────────────────── */

test('装配：插件把材料库与截面库登记进 ctx.structLibraries，dispose 时注销', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const library = await ctx.plugin(LibraryCnPlugin)

  assert.equal(ctx.structLibraries.has('gb-cn', 'material'), true)
  assert.equal(ctx.structLibraries.has('gb-cn', 'section'), true)
  assert.deepEqual(
    ctx.structLibraries.list().map((spec: LibrarySpec) => [spec.kind, spec.id]),
    [
      ['material', 'gb-cn'],
      ['section', 'gb-cn'],
    ],
  )
  assert.equal(ctx.structLibraries.get('gb-cn', 'material')?.version, '2024-11')

  await library.dispose()
  assert.equal(ctx.structLibraries.has('gb-cn', 'material'), false)
  assert.equal(ctx.structLibraries.has('gb-cn', 'section'), false)
  assert.deepEqual(ctx.structLibraries.list(), [])

  await workbench.dispose()
})

test('装配：登记全有或全无——一个库撞名时，已登记的另一个也必须撤回', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)

  ctx.structLibraries.register({
    id: 'gb-cn',
    label: '占位截面库',
    kind: 'section',
    version: 'x',
    list: () => [],
    get: () => undefined,
  })

  await assert.rejects(async () => {
    await ctx.plugin(LibraryCnPlugin)
  }, /库已登记：截面库 "gb-cn"/u)

  assert.equal(ctx.structLibraries.has('gb-cn', 'material'), false, '半登记必须回滚')

  await workbench.dispose()
})

/* ─────────────────────────── 端到端导入 ─────────────────────────── */

test('端到端：从内置库导入 Q355 + C30 + HW300×300，文档实体带 origin 且可再次复用', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  await ctx.plugin(LibraryCnPlugin)
  ctx.structAnalysis.open(blankDocument())

  const steelId = ctx.structAnalysis.importMaterial('gb-cn', 'Q355')
  const concreteId = ctx.structAnalysis.importMaterial('gb-cn', 'C30')
  const sectionId = ctx.structAnalysis.importSection('gb-cn', 'HW300x300')

  const document = ctx.structAnalysis.document()
  const steel = document.materials.find((candidate) => candidate.id === steelId)
  const concrete = document.materials.find((candidate) => candidate.id === concreteId)
  const section = document.frameSections.find((candidate) => candidate.id === sectionId)
  assert.equal(steel?.name, 'Q355', '文档实体名取 entryId；库显示名只给选择列表')
  assert.equal(steel?.grade, 'Q355')
  assert.equal(steel?.elastic.E, 2.06e8)
  assert.equal(concrete?.name, 'C30')
  assert.deepEqual(steel?.origin, {
    kind: 'library',
    libraryId: 'gb-cn',
    libraryVersion: '2024-11',
    entryId: 'Q355',
  })
  assert.equal(section?.name, 'HW300x300')
  assert.equal(section?.kind, 'uniform')
  assert.equal(section?.parts[0]?.['shape'], 'I')
  assert.equal(section?.parts[0]?.['materialId'], steelId)
  assert.deepEqual(section?.origin, {
    kind: 'library',
    libraryId: 'gb-cn',
    libraryVersion: '2024-11',
    entryId: 'HW300x300',
  })

  assert.equal(ctx.structAnalysis.importMaterial('gb-cn', 'Q355'), steelId)
  assert.equal(ctx.structAnalysis.importSection('gb-cn', 'HW300x300'), sectionId)
  assert.equal(ctx.structAnalysis.document().materials.length, 2)
  assert.equal(ctx.structAnalysis.document().frameSections.length, 1)

  await workbench.dispose()
})

test('缺库不影响可算性：没装库插件的环境也能打开从库导入过的文档（ADR-0019 §五）', async () => {
  const withLibrary = new Context()
  const firstWorkbench = await withLibrary.plugin(structWorkbenchPlugin)
  const library = await withLibrary.plugin(LibraryCnPlugin)
  withLibrary.structAnalysis.open(blankDocument())
  withLibrary.structAnalysis.importMaterial('gb-cn', 'Q355')
  withLibrary.structAnalysis.importSection('gb-cn', 'HW300x300')
  const document = withLibrary.structAnalysis.document()

  await library.dispose()
  await firstWorkbench.dispose()

  const withoutLibrary = new Context()
  const secondWorkbench = await withoutLibrary.plugin(structWorkbenchPlugin)
  assert.deepEqual(withoutLibrary.structLibraries.list(), [])
  withoutLibrary.structAnalysis.open(document)

  const report = withoutLibrary.structAnalysis.check()
  assert.equal(report.ok, true, '物理量已在文档里，缺库插件不该产生 error')
  assert.deepEqual(
    withoutLibrary.structAnalysis.document().materials.map((material) => material.name),
    ['Q355'],
  )

  await secondWorkbench.dispose()
})

test('CN_LIBRARIES 暴露的库与导出常量是同一批（profile 清单与数据不会漂移）', () => {
  assert.equal(CN_LIBRARIES.length, 2)
  assert.equal(CN_LIBRARIES[0], GB_CN_MATERIALS)
  assert.equal(CN_LIBRARIES[1], GB_CN_SECTIONS)
})
