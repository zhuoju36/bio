import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context } from 'cordis'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  createBuiltinSectionShapeRegistry,
  documentV7FromV6Shape,
  materialFromLibrary,
  sectionFromLibrary,
} from '@building-in-one/bio-struct-analysis'
import type {
  LibrarySpec,
  ProjectDocument,
  ProjectDocumentV7,
  SectionLibraryEntry,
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
 * 内置库插件：数据质量 + 装配 + 端到端导入。
 *
 * 数据断言只校验"口径"（单位、正数、无强度字段、公式量级），
 * 不校验规范表逐位数值——本库是**常用值**，逐位对照需要另建"规范表库"
 * （文件头已写明口径与误差来源）。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

/** v7 夹具：override 仍按 v6 写法给，进产品前由构造核心落成 v7。 */
function blankDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocumentV7 {
  return documentV7FromV6Shape(blankDocumentV6(overrides)).document
}

function blankDocumentV6(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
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
    frameSections: [],
    surfaceSections: [],
    materials: [],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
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

/** 内置形状注册表：库条目的特性由公式算，测试按同一条路径取数（不是另写一份公式）。 */
const SHAPES = createBuiltinSectionShapeRegistry()

function computeEntry(entry: SectionLibraryEntry) {
  const spec = SHAPES.get(entry.shape)
  if (spec === undefined) throw new Error(`夹具错误：形状 ${entry.shape} 没有内置公式`)
  return spec.compute(entry.params, entry.outline === undefined ? {} : { outline: entry.outline })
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

test('截面库：八条型号齐全、尺寸用米、只给 params（特性由形状公式算）', () => {
  assert.deepEqual(
    GB_CN_SECTION_ENTRIES.map((entry) => entry.entryId),
    ['HW200x200', 'HW300x300', 'HM294x200', 'BOX200x200x12', 'CHS400x12', 'C20a', 'L100x10', 'Z200x70x2.5'],
  )
  for (const entry of GB_CN_SECTION_ENTRIES) {
    assert.equal(
      entry.properties,
      undefined,
      `${entry.entryId} 不应写死 properties：特性由形状公式算，写死就成了第二套真相`,
    )
    assert.equal(SHAPES.has(entry.shape), true, `${entry.entryId} 的形状 ${entry.shape} 必须有内置公式`)
    for (const [key, value] of Object.entries(entry.params)) {
      assert.ok(
        Number.isFinite(value) && value > 0,
        `${entry.entryId}.params.${key} 必须是正的有限数值（米）`,
      )
      assert.ok(value < 1, `${entry.entryId}.params.${key}=${value} 看着像毫米：文档层一律米`)
    }
    const computed = computeEntry(entry)
    for (const key of ['A', 'Iu', 'Iv', 'J'] as const) {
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
    Iu: (b * h ** 3 - (b - tw) * hw ** 3) / 12,
    Iv: (2 * tf * b ** 3 + hw * tw ** 3) / 12,
    J: (2 * b * tf ** 3 + hw * tw ** 3) / 3,
  }
}

test('截面库：HW/HM 三型号与改造前 hSectionProperties 的旧值逐位相同（<2% 回归门槛）', () => {
  for (const entryId of ['HW200x200', 'HW300x300', 'HM294x200']) {
    const entry = sectionEntry(entryId)
    const { h, b, tw, tf } = entry.params as Record<string, number>
    const expected = legacyHSection(h!, b!, tw!, tf!)
    const computed = computeEntry(entry)
    for (const key of ['A', 'Iu', 'Iv', 'J'] as const) {
      const relative = Math.abs(computed[key] - expected[key]) / Math.max(Math.abs(expected[key]), 1)
      assert.ok(
        relative < 0.02,
        `${entryId}.${key} 与旧值偏差 ${(relative * 100).toFixed(3)}% 超过 2%：` +
          `新 ${computed[key]} vs 旧 ${expected[key]}`,
      )
      // 实际上同一套公式，差别只来自浮点结合顺序，远小于 1e-12。
      assert.ok(relative < 1e-12, `${entryId}.${key} 应与旧公式逐位一致（相对 ${relative}）`)
    }
  }

  // 手算（HW300×300×10×15，不含圆角）：
  //   A  = 2×0.3×0.015 + 0.27×0.01        = 0.0117 m²
  //   Iu = [0.3×0.3³ − 0.29×0.27³]/12     = 1.9932749e-4 m⁴
  //   Iv = [2×0.015×0.3³ + 0.27×0.01³]/12 = 6.75225e-5 m⁴
  const hw300 = computeEntry(sectionEntry('HW300x300'))
  assert.ok(Math.abs(hw300.A - 0.0117) < 1e-12, `A=${hw300.A}`)
  assert.ok(Math.abs(hw300.Iu - 1.9932749999999996e-4) < 1e-12, `Iu=${hw300.Iu}`)
  assert.ok(Math.abs(hw300.Iv - 6.752249999999999e-5) < 1e-12, `Iv=${hw300.Iv}`)
  assert.ok(hw300.Iu > hw300.Iv, 'H 型钢的强轴必须是 Iu')
})

test('截面库：与 GB/T 11263 规格表（含圆角）的偏差来自圆角，A/Iu 偏小 2%–5%', () => {
  // 规格表值（GB/T 11263-2017，单位换算成 m² / m⁴；含圆角、含工艺偏差）。
  // 注意：**不是**把规格表值当权威——本库按名义尺寸算（无圆角），
  // 需要逐位对照的项目应自建规格表库并显式给 properties。
  const specTable = {
    HW200x200: { A: 6.353e-3, Iu: 4.72e-5, Iv: 1.6e-5 },
    HW300x300: { A: 1.198e-2, Iu: 2.04e-4, Iv: 6.75e-5 },
    HM294x200: { A: 7.303e-3, Iu: 1.14e-4, Iv: 1.6e-5 },
  } as const
  for (const [entryId, expected] of Object.entries(specTable)) {
    const computed = computeEntry(sectionEntry(entryId))
    const deviation = (actual: number, reference: number) => (actual - reference) / reference
    const aDev = deviation(computed.A, expected.A)
    const iuDev = deviation(computed.Iu, expected.Iu)
    const ivDev = deviation(computed.Iv, expected.Iv)
    // 圆角材料加在翼缘与腹板交界处，对 Iu 的贡献大于对 A 的贡献；因此 A、Iu 一律偏小
    // （偏保守），Iv 几乎不受影响。整个偏差必须落在 5% 以内，否则说明公式或尺寸抄错了。
    assert.ok(aDev > -0.05 && aDev < 0.02, `${entryId} A 偏差 ${(aDev * 100).toFixed(2)}% 超限`)
    assert.ok(iuDev > -0.05 && iuDev < 0.02, `${entryId} Iu 偏差 ${(iuDev * 100).toFixed(2)}% 超限`)
    assert.ok(Math.abs(ivDev) < 0.02, `${entryId} Iv 偏差 ${(ivDev * 100).toFixed(2)}% 应小于 2%`)
  }
})

test('截面库：方箱 Iu≈Iv（正方形）、扭转常数按闭口薄壁近似为正', () => {
  const computed = computeEntry(sectionEntry('BOX200x200x12'))
  assert.ok(Math.abs(computed.Iu - computed.Iv) < 1e-12, '正方形箱形的两个主轴惯性矩必须相等')
  // A = 0.2² − 0.176² = 0.009024 m²；I = (0.2⁴ − 0.176⁴)/12 = 5.3373952e-5 m⁴。
  assert.ok(Math.abs(computed.A - 0.009024) < 1e-12, `A=${computed.A}`)
  assert.ok(Math.abs(computed.Iu - 5.3373952e-5) < 1e-15, `Iu=${computed.Iu}`)
  // J = 4·Am²·t/sm = 7.9736064e-5 m⁴（近似值，误差来源见 sections.ts 文件头）。
  assert.ok(Math.abs(computed.J - 7.9736064e-5) < 1e-14, `J=${computed.J}`)
})

test('截面库：新增的圆管/槽钢/角钢/Z 形条目能算且量级正确', () => {
  // 圆管 Φ400×12（示例值）：A = π(0.4² − 0.376²)/4 = 0.0146272554 m²，J = 2I。
  const pipe = computeEntry(sectionEntry('CHS400x12'))
  assert.ok(Math.abs(pipe.A - 0.0146272553951141) < 1e-12, `A=${pipe.A}`)
  assert.ok(Math.abs(pipe.J - 2 * pipe.Iu) < 1e-15, '圆管 J = 2I')
  assert.equal(pipe.principalAngle, undefined, '圆管双轴对称，主轴不斜')

  // 槽钢 [20a（GB/T 706 名义尺寸，忽略圆角）：
  //   A  = 0.178×0.007 + 2×0.073×0.011 = 0.002852 m²（规格表 28.83 cm²，偏小 1.1%）
  //   Iu = 1.76480307e-5 m⁴（规格表 1780 cm⁴，偏小 0.9%）
  const channel = computeEntry(sectionEntry('C20a'))
  assert.ok(Math.abs(channel.A - 0.002852) < 1e-12, `A=${channel.A}`)
  assert.ok(Math.abs(channel.A - 2.883e-3) / 2.883e-3 < 0.02, 'A 与规格表偏差应 < 2%')
  assert.ok(Math.abs(channel.Iu - 1.78e-5) / 1.78e-5 < 0.02, 'Iu 与规格表偏差应 < 2%')
  assert.ok(channel.Iu > channel.Iv, '槽钢强轴是 Iu')
  assert.ok((channel.centroidOffset?.[0] ?? 0) < 0, '槽钢形心偏向腹板')

  // 等边角钢 L100×10（GB/T 706 名义尺寸）：
  //   A  = 0.01×(0.1+0.1−0.01) = 0.0019 m²（规格表 19.261 cm²，偏小 1.4%）
  //   Iu = 1.8000438596e-6 m⁴（规格表 179.51 cm⁴，偏大 0.3%）
  const angle = computeEntry(sectionEntry('L100x10'))
  assert.ok(Math.abs(angle.A - 0.0019) < 1e-12, `A=${angle.A}`)
  assert.ok(Math.abs(angle.Iu - 1.7951e-6) / 1.7951e-6 < 0.02, 'Iu 与规格表偏差应 < 2%')
  assert.ok(Math.abs((angle.principalAngle ?? 0) - Math.PI / 4) < 1e-12, '等边角钢主轴 45°')

  // 冷弯 Z 形 Z200×70×2.5（示例值，不含卷边）：点对称、形心在中心、主轴斜。
  const zed = computeEntry(sectionEntry('Z200x70x2.5'))
  assert.ok(Math.abs(zed.A - 8.375e-4) < 1e-12, `A=${zed.A}`)
  assert.equal(zed.centroidOffset, undefined, '点对称 → 形心在轮廓中心')
  assert.ok(Math.abs(zed.principalAngle ?? 0) > 0.1, 'Z 形主轴必须斜（约 −13.9°）')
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
    // 库条目不带 properties：派生层按形状公式算，导入时不需要（也不应该）复制一份。
    assert.equal(definition.properties, undefined)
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
  const section = document.frameSections.find((candidate) => candidate.id === sectionId)
  assert.equal(material?.name, 'C30', '文档实体名取 entryId；库显示名只给选择列表')
  assert.equal(material?.E, 3.0e10)
  assert.deepEqual(material?.origin, {
    kind: 'library',
    libraryId: 'gb-cn',
    libraryVersion: '2024-11',
    entryId: 'C30',
  })
  assert.equal(section?.name, 'HW300x300')
  assert.equal(section?.shape, 'h')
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
  assert.equal(ctx.structAnalysis.document().frameSections.length, 1)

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
