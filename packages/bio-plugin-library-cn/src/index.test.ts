import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context } from 'cordis'

import { newGuid } from '@zhuoju36/bio-sdk'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  materialFromLibrary,
  sectionFromLibrary,
} from '@zhuoju36/bio-struct-analysis'
import type { LibrarySpec, ProjectDocument } from '@zhuoju36/bio-struct-analysis'
import structWorkbenchPlugin from '@zhuoju36/bio-plugin-struct-workbench'

import {
  CN_LIBRARIES,
  GB_CN_MATERIALS,
  GB_CN_MATERIAL_ENTRIES,
  GB_CN_SECTIONS,
  GB_CN_SECTION_ENTRIES,
  LibraryCnPlugin,
} from './index.ts'

/**
 * 内置库插件：数据质量 + 装配 + 端到端导入。
 *
 * 数据断言只校验"口径"（单位、正数、无强度字段、公式量级），
 * 不校验规范表逐位数值——本库是**常用值**，逐位对照需要另建"规范表库"
 * （文件头已写明口径与误差来源）。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

function blankDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '内置库导入测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 1,
    members: [],
    sections: [],
    materials: [],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      type: 'linear',
      discretization: { segmentsPerMember: 1 },
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
    ...overrides,
  }
}

/** 取材料条目；测试夹具用，找不到直接失败而不是继续跑一个空断言。 */
function materialEntry(entryId: string) {
  const entry = GB_CN_MATERIALS.get(entryId)
  if (entry === undefined) throw new Error(`夹具错误：材料库没有 ${entryId}`)
  return entry
}

function sectionEntry(entryId: string) {
  const entry = GB_CN_SECTIONS.get(entryId)
  if (entry === undefined) throw new Error(`夹具错误：截面库没有 ${entryId}`)
  return entry
}

/* ─────────────────────────── 数据质量 ─────────────────────────── */

test('材料库：id / kind / version 正确，材料条目覆盖 C20–C50 与 Q235/Q355', () => {
  assert.equal(GB_CN_MATERIALS.id, 'gb-cn')
  assert.equal(GB_CN_MATERIALS.kind, 'material')
  assert.equal(GB_CN_MATERIALS.version, '2024-11')
  assert.equal(GB_CN_SECTIONS.id, 'gb-cn')
  assert.equal(GB_CN_SECTIONS.kind, 'section')
  assert.equal(GB_CN_SECTIONS.version, '2024-11')

  assert.deepEqual(
    GB_CN_MATERIAL_ENTRIES.map((entry) => entry.entryId),
    ['C20', 'C25', 'C30', 'C35', 'C40', 'C45', 'C50', 'Q235', 'Q355'],
  )
  const ids = GB_CN_MATERIAL_ENTRIES.map((entry) => entry.entryId)
  assert.equal(new Set(ids).size, ids.length, 'entryId 必须唯一（origin 与去重都靠它）')
  assert.equal(GB_CN_MATERIALS.get('C30')?.name, 'C30 混凝土')
  assert.equal(GB_CN_MATERIALS.get('NOPE'), undefined)
})

test('材料库：C30 / Q235 的常用物理量与来源标注一致（E、ν、ρ、αT 均为正）', () => {
  const c30 = materialEntry('C30')
  assert.equal(c30.kind, 'concrete')
  assert.equal(c30.E, 3.0e10)
  assert.equal(c30.nu, 0.2)
  assert.equal(c30.density, 2500)
  assert.equal(c30.alphaT, 1.0e-5)

  const q235 = materialEntry('Q235')
  assert.equal(q235.kind, 'steel')
  assert.equal(q235.E, 2.06e11)
  assert.equal(q235.nu, 0.3)
  assert.equal(q235.density, 7850)
  assert.equal(q235.alphaT, 1.2e-5)

  for (const entry of GB_CN_MATERIAL_ENTRIES) {
    assert.ok(Number.isFinite(entry.E) && entry.E > 0, `${entry.entryId} 的 E 必须为正`)
    assert.ok(
      entry.nu !== undefined && entry.nu > 0 && entry.nu < 0.5,
      `${entry.entryId} 的 ν 必须在 (0, 0.5)`,
    )
    assert.ok(entry.density !== undefined && entry.density > 0, `${entry.entryId} 的密度必须为正`)
    assert.ok(entry.alphaT !== undefined && entry.alphaT > 0, `${entry.entryId} 的 αT 必须为正`)
  }
})

test('材料库条目不含任何规范强度字段（ADR-0019 §二/§四）', () => {
  const strengthKeys = ['fck', 'fcd', 'ftk', 'ftd', 'fy', 'fyd']
  for (const entry of GB_CN_MATERIAL_ENTRIES) {
    for (const key of strengthKeys) {
      assert.equal(
        Object.hasOwn(entry, key),
        false,
        `${entry.entryId} 不应带 ${key}：强度归规范插件，同一牌号在 GB/EN 下不同`,
      )
    }
  }
})

test('截面库：四类型号齐全、尺寸用米、特性 A/Iu/Iv/J 均为正', () => {
  assert.deepEqual(
    GB_CN_SECTION_ENTRIES.map((entry) => entry.entryId),
    ['HW200x200', 'HW300x300', 'HM294x200', 'BOX200x200x12'],
  )
  for (const entry of GB_CN_SECTION_ENTRIES) {
    for (const [key, value] of Object.entries(entry.params)) {
      assert.ok(
        Number.isFinite(value) && value > 0,
        `${entry.entryId}.params.${key} 必须是正的有限数值（米）`,
      )
      assert.ok(value < 1, `${entry.entryId}.params.${key}=${value} 看着像毫米：文档层一律米`)
    }
    assert.ok(entry.properties !== undefined, `${entry.entryId} 必须给出 properties`)
    for (const key of ['A', 'Iu', 'Iv', 'J'] as const) {
      const value = entry.properties[key]
      assert.ok(Number.isFinite(value) && value > 0, `${entry.entryId}.properties.${key} 必须为正`)
    }
  }
})

test('截面库：HW300×300 特性与名义尺寸公式一致（与规格表的差异只在圆角）', () => {
  const properties = sectionEntry('HW300x300').properties
  if (properties === undefined) throw new Error('夹具错误：HW300x300 缺 properties')

  // 手算值（h=0.3, b=0.3, tw=0.01, tf=0.015，不含圆角）：
  //   A  = 2×0.3×0.015 + 0.27×0.01            = 0.0117 m²
  //   Iu = [0.3×0.3³ − 0.29×0.27³]/12         = 1.9933e-4 m⁴
  //   Iv = [2×0.015×0.3³ + 0.27×0.01³]/12     = 6.752e-5 m⁴
  assert.ok(Math.abs(properties.A - 0.0117) < 1e-9, `A=${properties.A}`)
  assert.ok(Math.abs(properties.Iu - 1.9933e-4) < 1e-8, `Iu=${properties.Iu}`)
  assert.ok(Math.abs(properties.Iv - 6.752e-5) < 1e-8, `Iv=${properties.Iv}`)
  assert.ok(properties.Iu > properties.Iv, 'H 型钢的强轴必须是 Iu')
})

test('截面库：方箱 Iu≈Iv（正方形）、扭转常数按闭口薄壁近似为正', () => {
  const properties = sectionEntry('BOX200x200x12').properties
  if (properties === undefined) throw new Error('夹具错误：BOX 缺 properties')

  assert.ok(Math.abs(properties.Iu - properties.Iv) < 1e-12, '正方形箱形的两个主轴惯性矩必须相等')
  // A = 0.2² − 0.176² = 0.009024 m²；I = (0.2⁴ − 0.176⁴)/12 = 5.3373952e-5 m⁴。
  assert.ok(Math.abs(properties.A - 0.009024) < 1e-12, `A=${properties.A}`)
  assert.ok(Math.abs(properties.Iu - 5.3373952e-5) < 1e-15, `Iu=${properties.Iu}`)
  // J = 4·Am²·t/sm ≈ 7.974e-5 m⁴（近似值，误差来源见 sections.ts 文件头）。
  assert.ok(Math.abs(properties.J - 7.974e-5) < 1e-8, `J=${properties.J}`)
})

test('每一条材料/截面条目都能通过契约转换（库数据必须自身可导入）', () => {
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
    const definition = sectionFromLibrary(GB_CN_SECTIONS, entry)
    assert.equal(definition.shape, entry.shape)
    assert.deepEqual(definition.params, entry.params)
    assert.deepEqual(definition.properties, entry.properties)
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
  assert.equal(
    ctx.structLibraries.has('gb-cn', 'material'),
    false,
    'dispose 不注销会让热重载后的新实例撞上"库已登记"',
  )
  assert.equal(ctx.structLibraries.has('gb-cn', 'section'), false)
  assert.deepEqual(ctx.structLibraries.list(), [])

  await workbench.dispose()
})

test('装配：登记全有或全无——一个库撞名时，已登记的另一个也必须撤回', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)

  // 先占住截面库的 id：插件登记材料库会成功，登记截面库会撞名。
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

  assert.equal(
    ctx.structLibraries.has('gb-cn', 'material'),
    false,
    '半登记必须回滚：不能留下"材料库在、截面库不在"的状态',
  )

  await workbench.dispose()
})

/* ─────────────────────────── 端到端导入 ─────────────────────────── */

test('端到端：从内置库导入 C30 与 HW300×300，文档实体带 origin 且可再次复用', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  await ctx.plugin(LibraryCnPlugin)
  ctx.structAnalysis.open(blankDocument())

  const materialId = ctx.structAnalysis.importMaterial('gb-cn', 'C30')
  const sectionId = ctx.structAnalysis.importSection('gb-cn', 'HW300x300')

  const document = ctx.structAnalysis.document()
  const material = document.materials.find((candidate) => candidate.id === materialId)
  const section = document.sections.find((candidate) => candidate.id === sectionId)
  assert.equal(material?.name, 'C30', '文档实体名取 entryId；库显示名只给选择列表')
  assert.equal(material?.E, 3.0e10)
  assert.deepEqual(material?.origin, {
    kind: 'library',
    libraryId: 'gb-cn',
    libraryVersion: '2024-11',
    entryId: 'C30',
  })
  assert.equal(section?.name, 'HW300x300')
  assert.equal(section?.shape, 'H')
  assert.deepEqual(section?.params, { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 })
  assert.deepEqual(section?.origin, {
    kind: 'library',
    libraryId: 'gb-cn',
    libraryVersion: '2024-11',
    entryId: 'HW300x300',
  })

  assert.equal(ctx.structAnalysis.importMaterial('gb-cn', 'C30'), materialId)
  assert.equal(ctx.structAnalysis.importSection('gb-cn', 'HW300x300'), sectionId)
  assert.equal(ctx.structAnalysis.document().materials.length, 1)
  assert.equal(ctx.structAnalysis.document().sections.length, 1)

  await workbench.dispose()
})

test('缺库不影响可算性：没装库插件的环境也能打开并检查从库导入过的文档（ADR-0019 §五）', async () => {
  const withLibrary = new Context()
  const firstWorkbench = await withLibrary.plugin(structWorkbenchPlugin)
  const library = await withLibrary.plugin(LibraryCnPlugin)
  withLibrary.structAnalysis.open(blankDocument())
  withLibrary.structAnalysis.importMaterial('gb-cn', 'C30')
  withLibrary.structAnalysis.importSection('gb-cn', 'HW300x300')
  const document = withLibrary.structAnalysis.document()

  await library.dispose()
  await firstWorkbench.dispose()

  // 另一个环境：只装 workbench，没有任何库插件。
  const withoutLibrary = new Context()
  const secondWorkbench = await withoutLibrary.plugin(structWorkbenchPlugin)
  assert.deepEqual(withoutLibrary.structLibraries.list(), [])
  withoutLibrary.structAnalysis.open(document)

  const report = withoutLibrary.structAnalysis.check()
  assert.equal(report.ok, true, '物理量已在文档里，缺库插件不该产生 error')
  assert.deepEqual(
    withoutLibrary.structAnalysis.document().materials.map((material) => material.name),
    ['C30'],
  )

  await secondWorkbench.dispose()
})

test('CN_LIBRARIES 暴露的库与导出常量是同一批（profile 清单与数据不会漂移）', () => {
  assert.equal(CN_LIBRARIES.length, 2)
  assert.equal(CN_LIBRARIES[0], GB_CN_MATERIALS)
  assert.equal(CN_LIBRARIES[1], GB_CN_SECTIONS)
})
