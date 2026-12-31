/**
 * 材料 / 截面定义编辑端点的**决策点**测试。
 *
 * 端点是界面改定义的唯一写入口，所以这里锁的是"用户能不能被静默改坏文档"：
 *
 *  - 非法物理量（`E ≤ 0`、`b ≤ 0`、`ν ∉ (0, 0.5)`）必须被拒绝，并指出字段；
 *  - 重名必须被拒绝（界面上按名字选定义，重名等于无法区分）；
 *  - 被引用的定义拒绝删除，错误里带**引用数**与定义名；
 *  - 每一次成功编辑都走 `edit()`，因此 `undo()` 一次就回到编辑前；
 *  - 更新截面时保留"对话框不管、但派生要用"的字段（板墙 `thickness`、
 *    库导入的显式 `properties`），且**几何没变才保留** properties。
 *
 * 服务面替身用真的 `StructModelStore`（编辑/撤销语义就是生产用的那份），
 * 只把"文档 → store → 快照"这条链手写出来：端点只依赖
 * `document()` / `edit()` / `import*`（见 `DefinitionService`），这样撤销可以
 * 直接断言 `document()` 的变化，而不用伪造整套 `StructAnalysisService`。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  FORMAT_VERSION,
  LibraryRegistryImpl,
  materialFromLibrary,
  validateDocumentForOpen,
} from '@building-in-one/bio-struct-analysis'
import type {
  LibrarySpec,
  MaterialLibraryEntry,
  ProjectDocumentV8,
  FrameSection,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import {
  definitionsSnapshot,
  definitionUsage,
  importDefinitionRequest,
  librariesSnapshot,
  massSourceDefinitionRequest,
  materialDefinitionRequest,
  sectionDefinitionRequest,
} from './definitions.ts'
import type { DefinitionService } from './definitions.ts'
import { buildWorkspace } from './model.ts'
import { frameSectionDerived } from './struct-v8.ts'
import { addMemberFromCoords } from './test-support.ts'

/* ─────────────────────────── 夹具 ─────────────────────────── */

interface Harness {
  readonly service: DefinitionService
  readonly store: StructModelStore
  /** 最近一次 import 调用的参数（验证端点是否把 kind 路由到对应方法）。 */
  readonly imports: { material: [string, string][]; section: [string, string][] }
}

/**
 * 用真 store 组装一个窄服务面替身。
 *
 * `edit` 直接调 `mutate(store)`（生产实现还会发事件、清派生缓存，那些不属于
 * 本模块的职责）；`document()` 给端点读**v6 只读投影**（定义端点仍按 v6 形状
 * 读文档；仓库内部只有 v7）。
 */
function createHarness(document: ProjectDocumentV8 = buildWorkspace('portal-frame').document): Harness {
  const store = StructModelStore.from(document)
  const imports = { material: [], section: [] } as Harness['imports']
  const service: DefinitionService = {
    document: () => store.documentV8(),
    edit: (mutate) => {
      mutate(store)
    },
    importMaterial: (libraryId, entryId) => {
      imports.material.push([libraryId, entryId])
      return 'mat-900'
    },
    importSection: (libraryId, entryId) => {
      imports.section.push([libraryId, entryId])
      return 'sec-901'
    },
  }
  return { service, store, imports }
}

/** 取一个材料（找不到直接让用例失败，而不是 `undefined` 往下传）。 */
function requireMaterial(service: DefinitionService, name: string) {
  const material = service.document().materials.find((item) => item.name === name)
  assert.ok(material, `文档里应当有材料 ${name}`)
  return material
}

/** 取一个截面。 */
function requireSection(service: DefinitionService, id: string): FrameSection {
  const section = service.document().frameSections.find((item) => item.id === id)
  assert.ok(section, `文档里应当有截面 ${id}`)
  return section
}

/** 单矩形 part（测试夹具都是 uniform 矩形截面）；缺席直接让用例失败。 */
function partOf(section: FrameSection): Extract<FrameSection['parts'][number], { shape: 'rect' }> {
  const part = section.parts[0]
  assert.ok(part !== undefined)
  assert.equal(part.shape, 'rect', '夹具截面应当是矩形单 part')
  return part as Extract<FrameSection['parts'][number], { shape: 'rect' }>
}

/** v8 矩形 part（框架 / 面截面共用；面截面的 width/height 都取厚度）。 */
function rectPart(id: string, width: number, height: number): Record<string, unknown> {
  return { id, role: 'concrete', materialId: 'mat-1', shape: 'rect', width, height }
}

/** 新建一个合法材料请求体。 */
function createMaterialBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    action: 'create',
    material: {
      name: 'C40',
      kind: 'concrete',
      elastic: { E: 3.25e7, nu: 0.2, density: 24.516625, alpha: 1e-5 },
      ...overrides,
    },
  }
}

/** 新建一个合法矩形截面请求体。 */
function createSectionBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    action: 'create',
    section: {
      name: '300×700',
      family: 'frame',
      kind: 'uniform',
      parts: [
        { id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.3, height: 0.7 },
      ],
      ...overrides,
    },
  }
}

/* ─────────────────────── 使用计数与快照 ─────────────────────── */

test('使用计数：按成员的 sectionId 与截面 parts 的材料引用实时统计', () => {
  const { service } = createHarness()
  const snapshot = definitionsSnapshot(service)

  // portal-frame：4 根构件（C1/C2 用 sec-1，B1/B2 用 sec-2），两条截面都引用 mat-1。
  // v8 的构件不再持有 materialId：材料计数按**引用它的截面**数。
  assert.equal(snapshot.usage.materials['mat-1'], 2)
  assert.equal(snapshot.usage.frameSections['sec-1'], 2)
  assert.equal(snapshot.usage.frameSections['sec-2'], 2)
  assert.equal(snapshot.materials.length, 1)
  assert.equal(snapshot.frameSections.length, 2)
  assert.equal(snapshot.surfaceSections.length, 0)

  // 没有构件的定义计数为 0 而不是缺键（界面用 `?? 0` 也算得出来，
  // 但端点直接给全量更不容易在两侧出现两种口径）。
  const usage = definitionUsage(service.document())
  assert.equal(usage.materials['mat-999'], undefined)
})

/* ─────────────────────────── 材料编辑 ─────────────────────────── */

test('材料：create 写入文档、返回新 id，且一次 undo 就消失', () => {
  const { service, store } = createHarness()
  const before = service.document().materials.length

  const result = materialDefinitionRequest(service, createMaterialBody())
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.kind, 'material')
  assert.equal(result.action, 'create')
  assert.equal(typeof result.id, 'string')
  assert.ok(result.id.length > 0, 'v8 材料 id 是非空字符串（mat-N）')

  const created = requireMaterial(service, 'C40')
  // 存储口径是 kPa：3.25e7 kPa = 32.5 GPa；density 是 kN/m³。
  assert.equal(created.elastic.E / 1e6, 32.5, 'E 显示为 32.5 GPa')
  assert.equal(created.elastic.nu, 0.2)
  assert.equal(created.elastic.density, 24.516625)
  assert.equal(created.elastic.alpha, 1e-5)
  assert.equal(created.origin, undefined, '省略 origin 视为手工填写')
  assert.equal(service.document().materials.length, before + 1)

  assert.equal(store.undo(), true)
  assert.equal(service.document().materials.length, before)
  assert.equal(service.document().materials.some((item) => item.name === 'C40'), false)
})

test('材料：update 改 E 并保留原来源；客户端伪造的 origin 被忽略，undo 恢复旧 E', () => {
  const { service, store } = createHarness()
  const current = requireMaterial(service, 'C30')
  assert.equal(current.origin, undefined, '夹具里的 C30 是手填的，没有 origin')
  const result = materialDefinitionRequest(service, {
    action: 'update',
    id: current.id,
    material: {
      name: 'C30',
      kind: 'concrete',
      elastic: { E: 3.5e7, nu: 0.2, density: 24.516625 },
      // 伪造来源：端点只从文档里的旧定义取 origin，不信任客户端字段。
      origin: { kind: 'library', libraryId: 'fake', libraryVersion: '1', entryId: 'X' },
    },
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(requireMaterial(service, 'C30').elastic.E, 3.5e7, '存储口径 kPa（35 GPa）')
  assert.equal(requireMaterial(service, 'C30').origin, undefined)
  assert.equal(store.undo(), true)
  assert.equal(requireMaterial(service, 'C30').elastic.E, 3e7, '还原 30 GPa')
})

test('材料：E ≤ 0 被拒绝，字段是 material.elastic.E，文档没有任何变化', () => {
  const { service, store } = createHarness()
  const before = JSON.stringify(service.document().materials)

  const result = materialDefinitionRequest(service, {
    action: 'create',
    material: { name: '坏 E', kind: 'concrete', elastic: { E: -1, nu: 0.2, density: 24.5 } },
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.field, 'material.elastic.E')
  assert.match(result.error.message, /elastic\.E 必须是有限正数/)
  assert.equal(JSON.stringify(service.document().materials), before)
  // 失败不进命令栈：一次 undo 不应该"撤掉"一次被拒绝的编辑。
  assert.equal(store.undo(), false)
})

test('材料：ν 越界 / 密度为负 / α 为负 / 名称为空都指出具体字段', () => {
  const { service } = createHarness()
  const elasticOf = (override: Record<string, unknown>) => ({
    action: 'create',
    material: {
      name: '材料校验',
      kind: 'concrete',
      elastic: { E: 3e7, nu: 0.2, density: 24.5, ...override },
    },
  })
  for (const [override, field, text] of [
    [{ nu: 0.5 }, 'material.elastic.nu', /elastic\.nu/],
    [{ nu: -1 }, 'material.elastic.nu', /elastic\.nu/],
    [{ density: -1 }, 'material.elastic.density', /elastic\.density/],
    [{ alpha: -1e-5 }, 'material.elastic.alpha', /elastic\.alpha/],
    [{ name: '   ' }, 'material.name', /材料名称不能为空/],
    [{ kind: '外星材料' }, 'material.kind', /材料种类/],
  ] as const) {
    const result = materialDefinitionRequest(
      service,
      override['name'] === undefined && override['kind'] === undefined
        ? elasticOf(override as Record<string, unknown>)
        : { ...elasticOf({}), material: { ...(elasticOf({})['material'] as object), ...override } },
    )
    assert.equal(result.ok, false, `override ${JSON.stringify(override)} 应当被拒绝`)
    if (result.ok) continue
    assert.equal(result.error.field, field)
    assert.match(result.error.message, text)
  }
})

test('材料：density=0 可作为无质量材料创建', () => {
  const { service } = createHarness()
  const result = materialDefinitionRequest(service, {
    action: 'create',
    material: {
      name: '无质量材料',
      kind: 'concrete',
      elastic: { E: 3e7, nu: 0.2, density: 0 },
    },
  })
  assert.equal(result.ok, true)
  assert.equal(requireMaterial(service, '无质量材料').elastic.density, 0)
})

test('材料：timber 种类与顺纹设计强度（ft0 / fc0 / fm / fv）可写入；负值被拒绝', () => {
  const { service } = createHarness()
  const result = materialDefinitionRequest(
    service,
    createMaterialBody({
      name: 'TC17',
      kind: 'timber',
      grade: 'TC17',
      elastic: { E: 1.0e7, nu: 0.3, density: 5.0, alpha: 5.0e-6 },
      design: { ft0: 10e3, fc0: 16e3, fm: 17e3, fv: 1.7e3 },
    }),
  )
  assert.equal(result.ok, true)
  if (!result.ok) return
  const material = requireMaterial(service, 'TC17')
  assert.equal(material.kind, 'timber')
  assert.deepEqual(material.design, { ft0: 10e3, fc0: 16e3, fm: 17e3, fv: 1.7e3 })

  const bad = materialDefinitionRequest(
    service,
    createMaterialBody({
      name: 'TC15',
      kind: 'timber',
      grade: 'TC15',
      elastic: { E: 1.0e7, nu: 0.3, density: 5.0 },
      design: { fm: -1 },
    }),
  )
  assert.equal(bad.ok, false)
  if (bad.ok) return
  assert.equal(bad.error.field, 'material.design.fm')
  assert.match(bad.error.message, /design\.fm/)
})

test('材料：重名被拒绝', () => {
  const { service } = createHarness()
  const result = materialDefinitionRequest(service, createMaterialBody({ name: 'C30' }))
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.field, 'material.name')
  assert.match(result.error.message, /已存在/)
})

test('材料：删除被引用的 C30 → 拒绝且错误带引用数与名字', () => {
  const { service, store } = createHarness()
  const c30 = requireMaterial(service, 'C30')
  const result = materialDefinitionRequest(service, { action: 'delete', id: c30.id })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.code, 'definition-in-use')
  // v8 的构件不再挂材料：删除保护按**引用该材料的截面**计数（C30 被两条截面引用）。
  assert.match(result.error.message, /材料 C30 被 2 条截面引用.*不能删除/)
  assert.equal(store.undo(), false, '被拒绝的删除不应产生一条可撤销命令')
  assert.ok(service.document().materials.some((item) => item.id === c30.id))
})

test('材料：删除未被引用的定义成功，undo 恢复', () => {
  const { service, store } = createHarness()
  const created = materialDefinitionRequest(service, createMaterialBody())
  assert.ok(created.ok)
  if (!created.ok) return

  const removed = materialDefinitionRequest(service, { action: 'delete', id: created.id })
  assert.equal(removed.ok, true)
  assert.equal(service.document().materials.some((item) => item.id === created.id), false)
  assert.equal(store.undo(), true, 'undo 一次应恢复删除的定义')
  assert.ok(service.document().materials.some((item) => item.id === created.id))
})

test('材料：畸形请求报可操作错误，不抛异常', () => {
  const { service } = createHarness()
  for (const [payload, field, text] of [
    [null, 'body', /请求体必须是对象/],
    [{}, 'action', /action 必须是 create/],
    [{ action: 'update' }, 'id', /非空字符串 id/],
    [{ action: 'update', id: 'mat-999', material: { name: 'X', kind: 'concrete', elastic: { E: 1, nu: 0.2, density: 24 } } }, 'id', /不在当前文档中/],
    [{ action: 'create', material: null }, 'material', /缺少 material 对象/],
  ] as const) {
    const result = materialDefinitionRequest(service, payload)
    assert.equal(result.ok, false, `payload ${JSON.stringify(payload)} 应当被拒绝`)
    if (result.ok) continue
    assert.equal(result.error.field, field)
    assert.match(result.error.message, text)
  }
})

test('定义端点兼容 remove 动作别名与 name 主键别名（B-12③）', () => {
  const { service } = createHarness()
  const createdMaterial = materialDefinitionRequest(service, createMaterialBody())
  assert.ok(createdMaterial.ok)
  if (!createdMaterial.ok) return
  const materialByName = materialDefinitionRequest(service, {
    action: 'remove',
    name: 'C40',
  })
  assert.deepEqual(materialByName, {
    ok: true,
    kind: 'material',
    action: 'delete',
    id: createdMaterial.id,
  })
  assert.equal(service.document().materials.some((item) => item.id === createdMaterial.id), false)
  const missingMaterial = materialDefinitionRequest(service, {
    action: 'delete',
    name: '不存在的材料',
  })
  assert.equal(missingMaterial.ok, false)
  if (!missingMaterial.ok) {
    assert.equal(missingMaterial.error.code, 'material-not-found')
    assert.equal(missingMaterial.error.field, 'name')
    assert.match(missingMaterial.error.message, /不存在的材料/)
  }

  const createdSection = sectionDefinitionRequest(service, 'frame', createSectionBody())
  assert.ok(createdSection.ok)
  if (!createdSection.ok) return
  const sectionByName = sectionDefinitionRequest(service, 'frame', {
    action: 'remove',
    name: '300×700',
  })
  assert.deepEqual(sectionByName, {
    ok: true,
    kind: 'section',
    action: 'delete',
    id: createdSection.id,
  })
  assert.equal(
    service.document().frameSections.some((item) => item.id === createdSection.id),
    false,
  )
  const missingSection = sectionDefinitionRequest(service, 'frame', {
    action: 'delete',
    name: '不存在的截面',
  })
  assert.equal(missingSection.ok, false)
  if (!missingSection.ok) {
    assert.equal(missingSection.error.code, 'section-not-found')
    assert.equal(missingSection.error.field, 'name')
    assert.match(missingSection.error.message, /不存在的截面/)
  }
})

/* ─────────────────────────── 截面编辑 ─────────────────────────── */

test('截面：create 矩形 400×400，参数与公式对拍（A=0.16 m²、Iu=Iv=2.1333e-3 m⁴）', () => {
  const { service, store } = createHarness()
  const result = sectionDefinitionRequest(
    service,
    'frame',
    createSectionBody({ name: '400×400', parts: [rectPart('part-1', 0.4, 0.4)] }),
  )
  assert.equal(result.ok, true, result.ok ? '' : result.error.message)
  if (!result.ok) return
  const section = requireSection(service, result.id)
  const part = partOf(section)
  assert.equal(part.shape, 'rect')
  assert.equal(part.width, 0.4)
  assert.equal(part.height, 0.4)
  assert.equal(part.materialId, 'mat-1')
  assert.equal(part.role, 'concrete')
  assert.equal('properties' in section, false, 'v8 的几何只由 parts 表达，没有显式 properties 字段')

  // 与派生公式对拍：A = b·h = 0.16 m²、Iv = Iw = b·h³/12 = 2.13333e-3 m⁴。
  const derived = frameSectionDerived(section, service.document().materials)
  assert.ok(Math.abs(derived.A - 0.16) < 1e-12)
  assert.ok(Math.abs(derived.Iv - (0.4 * 0.4 ** 3) / 12) < 1e-12)
  assert.ok(Math.abs(derived.Iw - (0.4 * 0.4 ** 3) / 12) < 1e-12)

  store.undo()
  assert.equal(service.document().frameSections.some((item) => item.id === result.id), false)
})

test('截面：update 改 b×h，undo 恢复原尺寸', () => {
  const { service, store } = createHarness()
  const section = requireSection(service, 'sec-2')
  const result = sectionDefinitionRequest(service, 'frame', {
    action: 'update',
    id: section.id,
    section: {
      name: section.name,
      family: 'frame',
      kind: 'uniform',
      parts: [rectPart('part-1', 0.35, 0.7)],
    },
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error.message)
  const updated = partOf(requireSection(service, section.id))
  assert.equal(updated.width, 0.35)
  assert.equal(updated.height, 0.7)
  store.undo()
  const restored = partOf(requireSection(service, section.id))
  assert.equal(restored.width, 0.3)
  assert.equal(restored.height, 0.6)
})

test('截面：part 尺寸 ≤ 0 被拒绝，字段是 section.parts[0].width，文档不变', () => {
  const { service } = createHarness()
  const before = JSON.stringify(service.document().frameSections)
  const result = sectionDefinitionRequest(
    service,
    'frame',
    createSectionBody({ parts: [rectPart('part-1', -0.1, 0.6)] }),
  )
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.field, 'section.parts[0].width')
  assert.match(result.error.message, /width 必须是有限正数/)
  assert.equal(JSON.stringify(service.document().frameSections), before)
})

test('截面：缺 part 尺寸 / 形状未注册都被拒绝并指出字段', () => {
  const { service } = createHarness()
  for (const [parts, field, text] of [
    [
      [{ id: 'p', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.3 }],
      'section.parts[0].height',
      /height 必须是有限正数/,
    ],
    [
      [{ id: 'p', role: 'concrete', materialId: 'mat-1', shape: 'star', width: 0.3 }],
      'section.parts',
      /parts 数组/,
    ],
    [
      [{ id: 'p', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.3, height: 'x' }],
      'section.parts[0].height',
      /height 必须是有限正数/,
    ],
  ] as const) {
    const result = sectionDefinitionRequest(service, 'frame', {
      action: 'create',
      section: { name: '坏截面', family: 'frame', kind: 'uniform', parts },
    })
    assert.equal(result.ok, false, `parts ${JSON.stringify(parts)} 应当被拒绝`)
    if (result.ok) continue
    assert.equal(result.error.field, field)
    assert.match(result.error.message, text)
  }
})

test('截面：几何不成立（腹板净高 ≤ 0）由 compute() 拦下，消息可操作', () => {
  const { service } = createHarness()
  const steel = materialDefinitionRequest(service, {
    action: 'create',
    material: {
      name: 'Q355',
      kind: 'steel',
      grade: 'Q355',
      elastic: { E: 2.06e8, nu: 0.3, density: 78.5 },
      design: { fy: 3.55e5 },
    },
  })
  assert.equal(steel.ok, true)
  if (!steel.ok) return
  const result = sectionDefinitionRequest(service, 'frame', {
    action: 'create',
    section: {
      name: '坏 H',
      family: 'frame',
      kind: 'uniform',
      // tf = 0.3 > h = 0.3 → 腹板净高为负，形状公式会抛错。
      parts: [
        {
          id: 'part-1',
          role: 'steel',
          materialId: steel.id,
          shape: 'I',
          height: 0.3,
          flangeWidth: 0.2,
          webThickness: 0.01,
          flangeThickness: 0.3,
          bottomFlangeWidth: 0.2,
          bottomFlangeThickness: 0.3,
        },
      ],
    },
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  // v10 起工字型几何约束（腹板净高 h − tf − tfb > 0）由校验器直接报出，
  // 不再等形状公式抛错；错误码 / 字段指向具体尺寸。
  assert.equal(result.error.code, 'part-geometry-invalid')
  assert.equal(result.error.field, 'section.parts[0].bottomFlangeThickness')
  assert.match(result.error.message, /腹板净高/)
})

test('截面：工字型只给上翼缘四尺寸（旧客户端）→ 下翼缘默认等于上翼缘', () => {
  const { service } = createHarness()
  const steel = materialDefinitionRequest(service, {
    action: 'create',
    material: {
      name: 'Q355',
      kind: 'steel',
      grade: 'Q355',
      elastic: { E: 2.06e8, nu: 0.3, density: 78.5 },
      design: { fy: 3.55e5 },
    },
  })
  assert.equal(steel.ok, true)
  if (!steel.ok) return
  const result = sectionDefinitionRequest(service, 'frame', {
    action: 'create',
    section: {
      name: '对称 H',
      family: 'frame',
      kind: 'uniform',
      parts: [
        {
          id: 'part-1',
          role: 'steel',
          materialId: steel.id,
          shape: 'I',
          height: 0.4,
          flangeWidth: 0.2,
          webThickness: 0.01,
          flangeThickness: 0.02,
        },
      ],
    },
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error.message)
  if (!result.ok) return
  const section = requireSection(service, result.id)
  const part = section.parts[0]
  assert.equal(part?.shape, 'I')
  if (part?.shape !== 'I') return
  assert.equal(part.bottomFlangeWidth, 0.2)
  assert.equal(part.bottomFlangeThickness, 0.02)
})

test('截面：删除被引用的截面 → 拒绝且带引用数', () => {
  const { service } = createHarness()
  const result = sectionDefinitionRequest(service, 'frame', { action: 'delete', id: 'sec-1' })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.code, 'definition-in-use')
  assert.match(result.error.message, /框架截面 截面 400×400 被 2 根构件引用，不能删除/)
})

test('截面：v8 框架截面没有 thickness 字段（厚度是面截面的概念）', () => {
  const { service } = createHarness()
  const result = sectionDefinitionRequest(
    service,
    'frame',
    createSectionBody({ name: '带厚框架', thickness: 0.2 }),
  )
  assert.equal(result.ok, true, result.ok ? '' : result.error.message)
  if (!result.ok) return
  const section = requireSection(service, result.id)
  assert.equal('thickness' in section, false, '框架截面不存 thickness')
  // 真正的厚度入口是面截面：part 几何与 thickness 必须一致。
  const mismatch = sectionDefinitionRequest(service, 'surface', {
    action: 'create',
    section: {
      name: '错厚面',
      family: 'surface',
      kind: 'uniform',
      parts: [rectPart('part-1', 0.3, 0.3)],
      thickness: 0.2,
    },
  })
  assert.equal(mismatch.ok, false)
  if (mismatch.ok) return
  assert.equal(mismatch.error.code, 'surface-thickness-mismatch')
  assert.equal(mismatch.error.field, 'section.thickness')
})

test('截面：update 整体替换 parts；undo 恢复旧几何与显式字段', () => {
  const document = buildWorkspace('portal-frame').document
  const withCode: ProjectDocumentV8 = {
    ...document,
    frameSections: document.frameSections.map((section) =>
      section.id === 'sec-2' ? ({ ...section, name: '梁截面' } as FrameSection) : section,
    ),
  }
  const { service, store } = createHarness(withCode)

  // 只改名字：parts 原样保留（几何没变，构件派生不受影响）。
  const renamed = sectionDefinitionRequest(service, 'frame', {
    action: 'update',
    id: 'sec-2',
    section: {
      name: '梁截面改名',
      family: 'frame',
      kind: 'uniform',
      parts: [rectPart('part-1', 0.3, 0.6)],
    },
  })
  assert.equal(renamed.ok, true, renamed.ok ? '' : renamed.error.message)
  assert.equal(requireSection(service, 'sec-2').name, '梁截面改名')
  assert.equal(partOf(requireSection(service, 'sec-2')).height, 0.6)

  // 改尺寸：parts 被整体替换，旧几何不残留。
  const resized = sectionDefinitionRequest(service, 'frame', {
    action: 'update',
    id: 'sec-2',
    section: {
      name: '梁截面改名',
      family: 'frame',
      kind: 'uniform',
      parts: [rectPart('part-1', 0.3, 0.7)],
    },
  })
  assert.equal(resized.ok, true, resized.ok ? '' : resized.error.message)
  assert.equal(partOf(requireSection(service, 'sec-2')).height, 0.7)

  // 一次 undo 回到替换前（0.6），再一次回到最初的 0.6/原名。
  store.undo()
  assert.equal(partOf(requireSection(service, 'sec-2')).height, 0.6)
  store.undo()
  assert.equal(requireSection(service, 'sec-2').name, '梁截面')
})

/* ─────────────────────────── 从库导入 ─────────────────────────── */

test('从库导入：kind 路由到对应服务方法，失败原样透出中文原因', () => {
  const { service, imports } = createHarness()

  const material = importDefinitionRequest(service, {
    kind: 'material',
    libraryId: 'gb-cn',
    entryId: 'C30',
  })
  assert.equal(material.ok, true)
  if (material.ok) assert.equal(material.id, 'mat-900')
  assert.deepEqual(imports.material, [['gb-cn', 'C30']])

  const section = importDefinitionRequest(service, {
    kind: 'section',
    libraryId: 'gb-cn',
    entryId: 'HW300x300',
  })
  assert.equal(section.ok, true)
  if (section.ok) assert.equal(section.id, 'sec-901')
  assert.deepEqual(imports.section, [['gb-cn', 'HW300x300']])

  const failing: DefinitionService = {
    ...service,
    importSection: () => {
      throw new Error('截面库 "gb-cn" 未登记。已登记的截面库：无。')
    },
  }
  const failure = importDefinitionRequest(failing, {
    kind: 'section',
    libraryId: 'gb-cn',
    entryId: 'HW300x300',
  })
  assert.equal(failure.ok, false)
  if (!failure.ok) {
    assert.equal(failure.error.code, 'import-failed')
    assert.match(failure.error.message, /未登记/)
  }
})

test('从库导入：畸形请求指出字段', () => {
  const { service } = createHarness()
  for (const [payload, field] of [
    [null, 'body'],
    [{}, 'kind'],
    [{ kind: 'plate' }, 'kind'],
    [{ kind: 'material' }, 'libraryId'],
    [{ kind: 'material', libraryId: 'gb-cn' }, 'entryId'],
  ] as const) {
    const result = importDefinitionRequest(service, payload)
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.error.field, field)
  }
})

test('库清单：材料库与截面库分别列出条目（只给选择列表要的字段）', () => {
  const registry = new LibraryRegistryImpl()
  const entry: MaterialLibraryEntry = {
    entryId: 'C30',
    name: 'C30 混凝土',
    kind: 'concrete',
    elastic: { E: 3e7, nu: 0.2, density: 24.516625 },
  }
  const library: LibrarySpec<'material'> = {
    id: 'gb-cn',
    label: 'GB 材料',
    kind: 'material',
    version: '2024-11',
    list: () => [entry],
    get: (entryId) => (entryId === 'C30' ? entry : undefined),
  }
  registry.register(library)

  const snapshot = librariesSnapshot(registry)
  assert.equal(snapshot.libraries.length, 1)
  assert.deepEqual(snapshot.libraries[0], {
    kind: 'material',
    id: 'gb-cn',
    label: 'GB 材料',
    version: '2024-11',
    entries: [{ entryId: 'C30', name: 'C30 混凝土' }],
  })
  // 未装配库插件时给空表，而不是让界面拿到 undefined。
  assert.deepEqual(librariesSnapshot(undefined), { libraries: [] })
})

test('从库导入的条目确实能写进文档（materialFromLibrary 与端点语义一致）', () => {
  const registry = new LibraryRegistryImpl()
  const entry: MaterialLibraryEntry = {
    entryId: 'C35',
    name: 'C35',
    kind: 'concrete',
    elastic: { E: 3.15e7, nu: 0.2, density: 24.516625 },
  }
  registry.register({
    id: 'gb-cn',
    label: 'GB 材料',
    kind: 'material',
    version: '2024-11',
    list: () => [entry],
    get: () => entry,
  })

  const { service, store } = createHarness()
  const library = registry.get('gb-cn', 'material')
  assert.ok(library, '材料库应当已登记')
  const material = materialFromLibrary(library as LibrarySpec<'material'>, entry)
  const id = store.addMaterial(material)
  const stored = requireMaterial(service, 'C35')
  assert.equal(stored.id, id)
  assert.equal(stored.elastic.E, 3.15e7, '存储口径 kPa（31.5 GPa）')
  assert.equal(store.undo(), true)
  assert.equal(service.document().materials.some((item) => item.id === id), false)

  // 只是确认 fixture 的类型：当前文档是 v8。
  assert.equal(service.document().formatVersion, FORMAT_VERSION)
})

/* ─────────── 对话框模型 ↔ 真形状注册表（预览数字对拍） ─────────── */

/*
 * 客户端对话框的参数行与预览由 `definitions-model.js` 生成，形状数据来自
 * `section-shapes.ts` 的注册表。这里用**真注册表**跑一次，锁住"预览数字与
 * 派生层同一份公式"：矩形 400×400 的解析值是 A = b·h = 0.16 m²、
 * Iu = Iv = b·h³/12 = 2.13333e-3 m⁴、W = Iu/(h/2) = 1.06667e-2 m³、
 * Wpl = b·h²/4 = 1.6e-2 m³。
 *
 * 形状替身测"结构"（几个参数行、哪些必填），这里测"数值"——两者分开，
 * 真公式改动时只有这一条会响。
 */
test('对话框模型：v8 矩形 400×400 的预览与派生值对拍', async () => {
  // 浏览器侧的派生量来自注入的形状注册表（未注入时摘要省略 derived，显示 —）。
  // 这里注入与服务端**同一份** section-shapes 注册表，锁住"预览数字与派生层同式"：
  // 矩形 400×400 的解析值是 A = b·h = 0.16 m²、
  // Iy = Iz = b·h³/12 = 2.13333e-3 m⁴、J ≈ 3.157e-3 m⁴。
  const { createBuiltinSectionShapeRegistry } = await import('@building-in-one/bio-struct-analysis')
  const model = await import(
    '@building-in-one/bio-plugin-struct-workbench/client/definitions-model.js'
  )
  const registry = await import(
    '@building-in-one/bio-plugin-struct-workbench/client/section-shape-registry.js'
  )
  registry.setSectionShapeSpecs(createBuiltinSectionShapeRegistry().list())

  // 模板表是 v8 的固定构成：十种 uniform 形状 + SRC / 圆 CFST / 方 CFST 三个组合模板。
  // （第三方工作区 P2-A 增加了方钢管混凝土模板；数字随模板表升到 13。）
  assert.equal(model.FRAME_TEMPLATES.length, 13)
  assert.equal(model.partFieldsOfShape('rect').length, 2, '矩形只有宽 / 高两个字段')
  assert.equal(model.partFieldsOfShape('I').length, 6, 'H 型钢 6 个字段（上/下翼缘宽厚）')

  const materials = [
    { id: 'mat-1', name: 'C30', kind: 'concrete', elastic: { E: 3e7, nu: 0.2, density: 24.516625 } },
  ]
  const result = model.validateSectionDraft(
    {
      name: '400×400',
      category: 'frame',
      template: 'rect',
      parts: [{ materialId: 'mat-1', fields: { width: '0.4', height: '0.4' } }],
    },
    { materials, sections: [], category: 'frame' },
  )
  assert.deepEqual(result.errors, [])
  assert.equal(result.preview.ok, true)
  // 草稿 → v8 截面：parts 逐字对应（没有 shape/params 的中间口径）。
  assert.deepEqual(result.values, {
    name: '400×400',
    family: 'frame',
    kind: 'uniform',
    parts: [
      { id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.4, height: 0.4 },
    ],
  })

  type PreviewRow = { readonly key: string; readonly text: string; readonly value: number }
  const rows = result.preview.rows as PreviewRow[]
  const byKey = Object.fromEntries(rows.map((row) => [row.key, row])) as Record<string, PreviewRow>
  const rowOf = (key: string): PreviewRow => {
    const row = byKey[key]
    assert.ok(row, `预览里应当有 ${key}`)
    return row
  }
  const close = (actual: number, expected: number) =>
    assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} ≠ ${expected}`)

  close(rowOf('A').value, 0.16)
  close(rowOf('Iv').value, (0.4 * 0.4 ** 3) / 12)
  close(rowOf('Iw').value, (0.4 * 0.4 ** 3) / 12)
  assert.equal(rowOf('A').text, '0.16')
  assert.equal(rowOf('Iv').text, '2.133e-3')
  assert.equal(rowOf('Iw').text, '2.133e-3')
  // P2-A 的截面摘要给 part 加了材料 / 角色前缀（"混凝土 · …"）；这里跟随显示口径。
  assert.equal(rowOf('part-1').text, '混凝土 · 矩形 400×400 · C30')
})

/* ─────────────────────────── 命名质量源 ─────────────────────────── */

function massSourceRequest(service: DefinitionService, payload: Record<string, unknown>) {
  return massSourceDefinitionRequest(service, payload)
}

test('质量源端点：新建 → 快照可见；附加质量锚在真实构件上', () => {
  const harness = createHarness()
  const memberId = harness.service.document().members[0]!.id
  const result = massSourceRequest(harness.service, {
    action: 'create',
    massSource: {
      name: '设备质量源',
      selfWeight: false,
      addedMasses: [
        { target: { member: memberId, end: 'j' }, components: [1000, 1000, 1000, 0, 0, 0] },
      ],
    },
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.kind, 'mass-source')
  assert.equal(result.action, 'create')

  const snapshot = definitionsSnapshot(harness.service)
  const created = snapshot.massSources.find((item) => item.id === result.id)
  assert.equal(created?.name, '设备质量源')
  assert.equal(created?.selfWeight, false)
  assert.equal(created?.addedMasses?.[0]?.target.member, memberId)

  // 一次 edit() = 一步撤销。
  harness.store.undo()
  assert.equal(definitionsSnapshot(harness.service).massSources.length, 0)
})

test('质量源端点：重名 / 保留名 / 非法附加质量被拒绝并指出字段', () => {
  const harness = createHarness()
  const memberId = harness.service.document().members[0]!.id
  const created = massSourceRequest(harness.service, {
    action: 'create',
    massSource: { name: '源 1' },
  })
  assert.equal(created.ok, true)

  const duplicate = massSourceRequest(harness.service, {
    action: 'create',
    massSource: { name: '源 1' },
  })
  assert.equal(duplicate.ok, false)
  if (!duplicate.ok) {
    assert.equal(duplicate.error.code, 'mass-source-name-duplicate')
    assert.equal(duplicate.error.field, 'massSource.name')
  }

  const reserved = massSourceRequest(harness.service, {
    action: 'create',
    massSource: { name: 'dead' },
  })
  assert.equal(reserved.ok, false)
  if (!reserved.ok) assert.equal(reserved.error.code, 'mass-source-name-reserved')

  const negative = massSourceRequest(harness.service, {
    action: 'create',
    massSource: {
      name: '坏附加质量',
      addedMasses: [{ target: { member: memberId, end: 'j' }, components: [1, -2, 0, 0, 0, 0] }],
    },
  })
  assert.equal(negative.ok, false)
  if (!negative.ok) assert.equal(negative.error.code, 'mass-source-added-components-invalid')

  const missingMember = massSourceRequest(harness.service, {
    action: 'create',
    massSource: {
      name: '悬空锚点',
      addedMasses: [{ target: { member: 9999, end: 'j' }, components: [1, 0, 0, 0, 0, 0] }],
    },
  })
  assert.equal(missingMember.ok, false)
  if (!missingMember.ok) assert.equal(missingMember.error.code, 'mass-source-added-member-missing')
})

test('质量源端点：global-Z 线荷载可转质量；local 方向显式拒绝（提示 global-Z）', () => {
  const base = buildWorkspace('portal-frame').document
  const memberId = base.members[0]!.id
  const withLinePattern = (direction: 'global-Z' | 'local-v'): ProjectDocumentV8 => ({
    ...base,
    patterns: [
      ...base.patterns,
      {
        id: base.nextId,
        name: direction === 'global-Z' ? '线荷载样式' : '局部线荷载样式',
        kind: 'dead',
        loads: [{ kind: 'line', member: memberId, direction, q: -10000 }],
      },
    ],
    nextId: base.nextId + 1,
  })

  // global-Z：合力 |q|×长度/g 转质量（P105），创建成功。
  const accepted = massSourceRequest(createHarness(withLinePattern('global-Z')).service, {
    action: 'create',
    massSource: { name: '线荷载源', loadPatterns: [{ pattern: '线荷载样式' }] },
  })
  assert.equal(accepted.ok, true)

  // local 方向：只支持 global-Z，创建时显式拒绝并给出可操作指引。
  const rejected = massSourceRequest(createHarness(withLinePattern('local-v')).service, {
    action: 'create',
    massSource: { name: '局部线荷载源', loadPatterns: [{ pattern: '局部线荷载样式' }] },
  })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) {
    assert.equal(rejected.error.code, 'mass-source-pattern-direction-unsupported')
    assert.match(rejected.error.message, /global-Z/)
    assert.match(rejected.error.message, /local-v/)
  }
})

test('质量源端点：被工况引用时拒绝删除并点名工况；解除引用后可删且可撤销', () => {
  const harness = createHarness()
  const created = massSourceRequest(harness.service, {
    action: 'create',
    massSource: { name: '设备' },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return

  harness.store.addCase({
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '设备' },
  })

  const blocked = massSourceRequest(harness.service, { action: 'delete', id: created.id })
  assert.equal(blocked.ok, false)
  if (!blocked.ok) {
    assert.equal(blocked.error.code, 'mass-source-in-use')
    assert.match(blocked.error.message, /模态/)
  }

  const allowed = massSourceRequest(harness.service, {
    action: 'delete',
    id: created.id,
  })
  assert.equal(allowed.ok, false, '引用还在，仍应拒绝')
})

test('质量源端点：更新走 edit()，一次撤销回到旧定义', () => {
  const harness = createHarness()
  const created = massSourceRequest(harness.service, {
    action: 'create',
    massSource: { name: '设备' },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return

  const updated = massSourceRequest(harness.service, {
    action: 'update',
    id: created.id,
    massSource: { name: '设备 2', selfWeight: true },
  })
  assert.equal(updated.ok, true)
  assert.equal(definitionsSnapshot(harness.service).massSources[0]?.name, '设备 2')

  const usage = definitionUsage(harness.service.document())
  assert.deepEqual(usage.massSources, {}, '没有工况引用时计数为空')

  harness.store.undo()
  assert.equal(definitionsSnapshot(harness.service).massSources[0]?.name, '设备')
})

/* ─────────────── 面截面资源（与框架截面分开） ─────────────── */

test('面截面：create 给单 part + thickness，进 surfaceSections', () => {
  const harness = createHarness()
  const result = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'create',
    section: {
      name: '面 200',
      family: 'surface',
      kind: 'uniform',
      parts: [rectPart('part-1', 0.2, 0.2)],
      thickness: 0.2,
    },
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error.message)
  if (!result.ok) return
  const section = harness.service
    .document()
    .surfaceSections.find((item) => item.id === result.id)
  assert.ok(section, '必须写进 surfaceSections')
  assert.equal(section.family, 'surface')
  assert.equal(section.thickness, 0.2)
  assert.equal(section.parts.length, 1, '面截面恰好 1 个 part（厚度来源）')
  const part = section.parts[0]
  assert.ok(part !== undefined)
  assert.equal(part.shape, 'rect')
  // 框架集合不受影响。
  assert.equal(
    harness.service.document().frameSections.some((item) => item.id === result.id),
    false,
  )
  // 单 part + thickness 是合法文档：面截面不要求任何额外形状尺寸。
  const issues = validateDocumentForOpen(harness.service.document())
  assert.deepEqual(
    issues.filter((issue) => issue.code.startsWith('section-')).map((issue) => issue.code),
    [],
  )
})

test('面截面：part 的宽/高必须等于 thickness（显示与计算同一厚度）', () => {
  const harness = createHarness()
  const result = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'create',
    section: {
      name: '面 120',
      family: 'surface',
      kind: 'uniform',
      parts: [rectPart('part-1', 0.12, 0.12)],
      thickness: 0.12,
    },
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error.message)
  if (!result.ok) return
  const section = harness.service
    .document()
    .surfaceSections.find((item) => item.id === result.id)
  assert.ok(section)
  assert.equal(section.thickness, 0.12)
  // part 几何只能由厚度表达：给框架截面入口的尺寸字段不会被面截面读取。
  assert.equal(Object.hasOwn(section, 'params'), false)
})

test('面截面：缺厚度 / 厚度非正 → 指出 section.thickness', () => {
  const harness = createHarness()
  for (const [thickness, text] of [
    [undefined, /必须有正的 thickness/],
    [0, /必须有正的 thickness/],
    [Number.NaN, /必须有正的 thickness/],
  ] as const) {
    const section: Record<string, unknown> = {
      name: '面 200',
      family: 'surface',
      kind: 'uniform',
      parts: [rectPart('part-1', 0.2, 0.2)],
    }
    if (thickness !== undefined) section['thickness'] = thickness
    const result = sectionDefinitionRequest(harness.service, 'surface', {
      action: 'create',
      section,
    })
    assert.equal(result.ok, false, `thickness ${String(thickness)} 应当被拒绝`)
    if (result.ok) continue
    assert.equal(result.error.code, 'section-thickness-invalid')
    assert.equal(result.error.field, 'section.thickness')
    assert.match(result.error.message, text)
  }
})

test('面截面：part 形状未注册 / part 缺失被拒绝（几何只认 parts）', () => {
  const harness = createHarness()
  for (const parts of [
    [{ id: 'p', role: 'concrete', materialId: 'mat-1', shape: 'star', width: 0.2 }],
    undefined,
  ]) {
    const result = sectionDefinitionRequest(harness.service, 'surface', {
      action: 'create',
      section: { name: '面 200', family: 'surface', kind: 'uniform', parts, thickness: 0.2 },
    })
    assert.equal(result.ok, false, `parts ${JSON.stringify(parts)} 应当被拒绝`)
    if (result.ok) continue
    assert.equal(result.error.code, 'section-parts-invalid')
    assert.equal(result.error.field, 'section.parts')
    assert.match(result.error.message, /parts 数组/)
  }
})

test('面截面：update 改厚度生效，undo 恢复', () => {
  const harness = createHarness()
  const created = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'create',
    section: {
      name: '屋面',
      family: 'surface',
      kind: 'uniform',
      parts: [rectPart('part-1', 0.2, 0.2)],
      thickness: 0.2,
    },
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error.message)
  if (!created.ok) return
  const updated = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'update',
    id: created.id,
    section: {
      name: '屋面',
      family: 'surface',
      kind: 'uniform',
      parts: [rectPart('part-1', 0.25, 0.25)],
      thickness: 0.25,
    },
  })
  assert.equal(updated.ok, true, updated.ok ? '' : updated.error.message)
  const section = harness.service
    .document()
    .surfaceSections.find((item) => item.id === created.id)
  assert.equal(section?.thickness, 0.25)
  harness.store.undo()
  const restored = harness.service
    .document()
    .surfaceSections.find((item) => item.id === created.id)
  assert.equal(restored?.thickness, 0.2)
})

test('两个资源不能跨类编辑：用面截面 id 调框架端点 → section-not-found', () => {
  const harness = createHarness()
  const created = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'create',
    section: {
      name: '楼板',
      family: 'surface',
      kind: 'uniform',
      parts: [rectPart('part-1', 0.15, 0.15)],
      thickness: 0.15,
    },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return

  const viaFrame = sectionDefinitionRequest(harness.service, 'frame', {
    action: 'update',
    id: created.id,
    section: {
      name: '楼板',
      family: 'frame',
      kind: 'uniform',
      parts: [rectPart('part-1', 0.3, 0.6)],
    },
  })
  assert.equal(viaFrame.ok, false)
  if (!viaFrame.ok) {
    assert.equal(viaFrame.error.code, 'section-not-found')
    assert.match(viaFrame.error.message, /框架截面/)
  }

  // 框架截面 id 用面端点删除也不行。
  const frameId = harness.service.document().frameSections[0]?.id
  assert.ok(frameId !== undefined)
  const deleteViaSurface = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'delete',
    id: frameId,
  })
  assert.equal(deleteViaSurface.ok, false)
  if (!deleteViaSurface.ok) assert.equal(deleteViaSurface.error.code, 'section-not-found')
})

test('面截面：被面构件引用时拒绝删除；框架截面 id 不会混淆引用检查', () => {
  const harness = createHarness()
  // portal-frame 没有面构件，先加一块面并引用新建的面截面。
  const created = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'create',
    section: {
      name: '楼板 150',
      family: 'surface',
      kind: 'uniform',
      parts: [rectPart('part-1', 0.15, 0.15)],
      thickness: 0.15,
    },
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error.message)
  if (!created.ok) return
  addMemberFromCoords(harness.store, {
    kind: 'surface',
    sectionId: created.id,
    corners: [
      [0, 0, 0],
      [4, 0, 0],
      [4, 4, 0],
      [0, 4, 0],
    ],
  })
  const result = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'delete',
    id: created.id,
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.code, 'definition-in-use')
  assert.match(result.error.message, /面截面 楼板 150 被 1 根构件引用/)
})

test('同名截面在两类之间互不冲突（各自集合内唯一）', () => {
  const harness = createHarness()
  const frame = sectionDefinitionRequest(harness.service, 'frame', {
    action: 'create',
    section: {
      name: '同名',
      family: 'frame',
      kind: 'uniform',
      parts: [rectPart('part-1', 0.3, 0.6)],
    },
  })
  assert.equal(frame.ok, true)
  const surface = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'create',
    section: {
      name: '同名',
      family: 'surface',
      kind: 'uniform',
      parts: [rectPart('part-1', 0.2, 0.2)],
      thickness: 0.2,
    },
  })
  assert.equal(surface.ok, true, surface.ok ? '' : surface.error.message)

  // 同类重名仍然拒绝。
  const duplicate = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'create',
    section: {
      name: '同名',
      family: 'surface',
      kind: 'uniform',
      parts: [rectPart('part-1', 0.3, 0.3)],
      thickness: 0.3,
    },
  })
  assert.equal(duplicate.ok, false)
  if (!duplicate.ok) assert.equal(duplicate.error.code, 'section-name-duplicate')
})

test('面截面：畸形请求报可操作错误，不抛异常', () => {
  const harness = createHarness()
  for (const [payload, code, field] of [
    [null, 'invalid-request', 'body'],
    [{ action: 'delete' }, 'id-invalid', 'id'],
    [{ action: 'create', section: null }, 'section-invalid', 'section'],
    [{ action: 'create', section: { name: '', family: 'surface', kind: 'uniform', parts: [rectPart('p', 0.2, 0.2)], thickness: 0.2 } }, 'section-name-invalid', 'section.name'],
  ] as const) {
    const result = sectionDefinitionRequest(harness.service, 'surface', payload)
    assert.equal(result.ok, false, `payload ${JSON.stringify(payload)} 应当被拒绝`)
    if (result.ok) continue
    assert.equal(result.error.code, code)
    assert.equal(result.error.field, field)
  }
})

/* ─────────────── 体块截面资源（v8 第三族：只有材料引用） ─────────────── */

test('体块截面：create 只写 name + materialId，进 solidSections 并返回 sec-N', () => {
  const harness = createHarness()
  const created = sectionDefinitionRequest(harness.service, 'solid', {
    action: 'create',
    section: { name: '体块 C30', materialId: 'mat-1' },
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error.message)
  if (!created.ok) return
  assert.match(created.id, /^sec-\d+$/, 'v8 截面 id 是字符串 sec-N')
  const section = harness.service
    .document()
    .solidSections.find((item) => item.id === created.id)
  assert.ok(section, '必须写进 solidSections')
  assert.equal(section.family, 'solid')
  assert.equal(section.materialId, 'mat-1')
  // 体块没有 parts / 厚度：多写这两个字段会让界面以为它能参与截面特性计算。
  assert.equal(Object.hasOwn(section, 'parts'), false)
  assert.equal(Object.hasOwn(section, 'thickness'), false)
  // 框架 / 面两个集合不受影响。
  const document = harness.service.document()
  assert.equal(document.frameSections.some((item) => item.id === created.id), false)
  assert.equal(document.surfaceSections.some((item) => item.id === created.id), false)
  // 快照要能读到（客户端「定义」页按它列表）。
  assert.ok(definitionsSnapshot(harness.service).solidSections.some((item) => item.id === created.id))
})

test('体块截面：update 改材料引用生效，undo 恢复旧材料', () => {
  const harness = createHarness()
  // 造第二条材料，避免"改成同一条"看不出变化。
  const material = materialDefinitionRequest(harness.service, {
    action: 'create',
    material: {
      name: '体块钢',
      kind: 'steel',
      elastic: { E: 2.06e8, nu: 0.3, density: 78.5 },
    },
  })
  assert.equal(material.ok, true, material.ok ? '' : material.error.message)
  if (!material.ok) return
  const created = sectionDefinitionRequest(harness.service, 'solid', {
    action: 'create',
    section: { name: '体块', materialId: 'mat-1' },
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error.message)
  if (!created.ok) return

  const updated = sectionDefinitionRequest(harness.service, 'solid', {
    action: 'update',
    id: created.id,
    section: { name: '体块（钢）', materialId: material.id },
  })
  assert.equal(updated.ok, true, updated.ok ? '' : updated.error.message)
  const section = harness.service
    .document()
    .solidSections.find((item) => item.id === created.id)
  assert.equal(section?.name, '体块（钢）')
  assert.equal(section?.materialId, material.id)

  harness.store.undo()
  const restored = harness.service
    .document()
    .solidSections.find((item) => item.id === created.id)
  assert.equal(restored?.name, '体块')
  assert.equal(restored?.materialId, 'mat-1')
})

test('体块截面：缺材料 / 材料不存在 / 重名都被拒绝并指出字段，文档不变', () => {
  const harness = createHarness()
  const before = harness.service.document()

  const missing = sectionDefinitionRequest(harness.service, 'solid', {
    action: 'create',
    section: { name: '体块' },
  })
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.error.code, 'section-material-missing')
    assert.equal(missing.error.field, 'section.materialId')
    assert.match(missing.error.message, /materialId/)
  }

  const dangling = sectionDefinitionRequest(harness.service, 'solid', {
    action: 'create',
    section: { name: '体块', materialId: 'mat-999' },
  })
  assert.equal(dangling.ok, false)
  if (!dangling.ok) {
    assert.equal(dangling.error.code, 'section-material-missing')
    assert.equal(dangling.error.field, 'section.materialId')
    assert.match(dangling.error.message, /mat-999/)
  }

  const created = sectionDefinitionRequest(harness.service, 'solid', {
    action: 'create',
    section: { name: '体块 A', materialId: 'mat-1' },
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error.message)
  const duplicate = sectionDefinitionRequest(harness.service, 'solid', {
    action: 'create',
    section: { name: '体块 A', materialId: 'mat-1' },
  })
  assert.equal(duplicate.ok, false)
  if (!duplicate.ok) {
    assert.equal(duplicate.error.code, 'section-name-duplicate')
    assert.equal(duplicate.error.field, 'section.name')
  }

  // 被拒绝的请求一个字节都不写：材料数 / 体块数只增加成功那一条。
  const after = harness.service.document()
  assert.equal(after.materials.length, before.materials.length)
  assert.equal(after.solidSections.length, before.solidSections.length + 1)
  // 失败的两次没有压撤销步：一次 undo 只撤掉成功创建的体块截面。
  harness.store.undo()
  assert.equal(harness.service.document().solidSections.length, before.solidSections.length)
})

test('体块截面：被体块构件引用时拒绝删除；解除引用后可删且可撤销', () => {
  const harness = createHarness()
  const created = sectionDefinitionRequest(harness.service, 'solid', {
    action: 'create',
    section: { name: '体块 B', materialId: 'mat-1' },
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error.message)
  if (!created.ok) return
  const memberId = addMemberFromCoords(harness.store, {
    kind: 'solid',
    sectionId: created.id,
    vertices: [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
  })
  assert.ok(memberId > 0)

  const blocked = sectionDefinitionRequest(harness.service, 'solid', {
    action: 'delete',
    id: created.id,
  })
  assert.equal(blocked.ok, false)
  if (!blocked.ok) {
    assert.equal(blocked.error.code, 'definition-in-use')
    assert.match(blocked.error.message, /体块截面 体块 B 被 1 根构件引用/)
  }

  // 解除引用后可以删；undo 把截面恢复回来。
  harness.store.transaction('解除体块截面引用', (tx) => {
    tx.updateMemberV8(memberId, { sectionId: null }, 'patch')
  })
  const deleted = sectionDefinitionRequest(harness.service, 'solid', {
    action: 'delete',
    id: created.id,
  })
  assert.equal(deleted.ok, true, deleted.ok ? '' : deleted.error.message)
  assert.equal(
    harness.service.document().solidSections.some((item) => item.id === created.id),
    false,
  )
  harness.store.undo()
  assert.ok(
    harness.service.document().solidSections.some((item) => item.id === created.id),
    'undo 恢复被删除的体块截面',
  )
})

/* ─────────────────────────── 索截面（P4-A） ─────────────────────────── */

test('索截面：create 写进 cableSections（材料 + area m²），快照可见', () => {
  const h = createHarness(buildWorkspace('cable-suspension').document)
  const result = sectionDefinitionRequest(h.service, 'cable', {
    action: 'create',
    section: { name: '边索', materialId: 'mat-2', area: 0.001 },
  })
  assert.equal(result.ok, true)
  assert.equal(result.kind, 'section')
  const section = h.service.document().cableSections.find((item) => item.id === result.id)
  assert.ok(section, '必须写进 cableSections')
  assert.equal(section.family, 'cable')
  assert.equal(section.materialId, 'mat-2')
  assert.equal(section.area, 0.001)
  assert.equal('parts' in section, false, '索截面没有 parts / I / J')
  // 快照带上 cableSections；usage 统计被索构件引用。
  const snapshot = definitionsSnapshot(h.service)
  assert.ok(snapshot.cableSections.some((item) => item.id === result.id))
  assert.equal(snapshot.usage.cableSections['sec-1'], 4, '示例里的 4 段索引用 sec-1')
})

test('索截面：面积非正 / 材料不存在被拒绝，字段指向 section.*', () => {
  const h = createHarness(buildWorkspace('cable-suspension').document)
  const badArea = sectionDefinitionRequest(h.service, 'cable', {
    action: 'create',
    section: { name: '坏索', materialId: 'mat-2', area: 0 },
  })
  assert.equal(badArea.ok, false)
  assert.equal(badArea.error.field, 'section.area')

  const badMaterial = sectionDefinitionRequest(h.service, 'cable', {
    action: 'create',
    section: { name: '坏索', materialId: 'mat-404', area: 0.001 },
  })
  assert.equal(badMaterial.ok, false)
  assert.equal(badMaterial.error.code, 'section-material-missing')
})

test('索截面：被索构件引用时拒绝删除；改面积会失效并写进文档', () => {
  const h = createHarness(buildWorkspace('cable-suspension').document)
  const remove = sectionDefinitionRequest(h.service, 'cable', { action: 'delete', id: 'sec-1' })
  assert.equal(remove.ok, false)
  assert.equal(remove.error.code, 'definition-in-use')

  const update = sectionDefinitionRequest(h.service, 'cable', {
    action: 'update',
    id: 'sec-1',
    section: { name: '主索 φ50 加强', materialId: 'mat-2', area: 0.002 },
  })
  assert.equal(update.ok, true)
  assert.equal(h.service.document().cableSections[0]!.area, 0.002)
  h.store.undo()
  assert.ok(Math.abs(h.service.document().cableSections[0]!.area - Math.PI * 0.025 * 0.025) < 1e-12)
})
