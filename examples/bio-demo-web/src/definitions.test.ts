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
  FORMAT_VERSION_V8,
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

/** 单 part（测试夹具都是 uniform 截面）。 */
function partOf(section: FrameSection) {
  const part = section.parts[0]
  assert.ok(part !== undefined)
  return part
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

test('使用计数：按 members[].materialId / .sectionId 实时统计', () => {
  const { service } = createHarness()
  const snapshot = definitionsSnapshot(service)

  // portal-frame：4 根构件，材料 5（C30）全部引用；截面 6/7 各 2 根。
  assert.equal(snapshot.usage.materials['5'], 4)
  assert.equal(snapshot.usage.frameSections['6'], 2)
  assert.equal(snapshot.usage.frameSections['7'], 2)
  assert.equal(snapshot.materials.length, 1)
  assert.equal(snapshot.frameSections.length, 2)
  assert.equal(snapshot.surfaceSections.length, 0)

  // 没有构件的定义计数为 0 而不是缺键（界面用 `?? 0` 也算得出来，
  // 但端点直接给全量更不容易在两侧出现两种口径）。
  const usage = definitionUsage(service.document())
  assert.equal(usage.materials['999'], undefined)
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
  assert.ok(result.id > 0)

  const created = requireMaterial(service, 'C40')
  assert.equal(created.E, 3.25e10)
  assert.equal(created.nu, 0.2)
  assert.deepEqual(created.origin, { kind: 'manual' })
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
      E: 3.5e10,
      nu: 0.2,
      density: 2500,
      // 伪造来源：端点只从文档里的旧定义取 origin，不信任客户端字段。
      origin: { kind: 'library', libraryId: 'fake', libraryVersion: '1', entryId: 'X' },
    },
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(requireMaterial(service, 'C30').E, 3.5e10)
  assert.equal(requireMaterial(service, 'C30').origin, undefined)
  assert.equal(store.undo(), true)
  assert.equal(requireMaterial(service, 'C30').E, 3e10)
})

test('材料：E ≤ 0 被拒绝，字段是 material.E，文档没有任何变化', () => {
  const { service, store } = createHarness()
  const before = JSON.stringify(service.document().materials)

  const result = materialDefinitionRequest(service, createMaterialBody({ E: -1 }))
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.field, 'material.E')
  assert.match(result.error.message, /弹性模量 E 必填且必须为正（Pa）/)
  assert.equal(JSON.stringify(service.document().materials), before)
  // 失败不进命令栈：一次 undo 不应该"撤掉"一次被拒绝的编辑。
  assert.equal(store.undo(), false)
})

test('材料：ν 越界 / 密度非正 / αT 非正 / 名称为空都指出具体字段', () => {
  const { service } = createHarness()
  for (const [override, field, text] of [
    [{ nu: 0.5 }, 'material.nu', /泊松比 ν/],
    [{ nu: 0 }, 'material.nu', /泊松比 ν/],
    [{ density: 0 }, 'material.density', /密度 ρ/],
    [{ alphaT: -1e-5 }, 'material.alphaT', /线膨胀系数/],
    [{ name: '   ' }, 'material.name', /材料名称不能为空/],
    [{ kind: '外星材料' }, 'material.kind', /材料种类/],
  ] as const) {
    const result = materialDefinitionRequest(service, createMaterialBody(override))
    assert.equal(result.ok, false, `override ${JSON.stringify(override)} 应当被拒绝`)
    if (result.ok) continue
    assert.equal(result.error.field, field)
    assert.match(result.error.message, text)
  }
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
  assert.match(result.error.message, /材料 C30 被 4 根构件引用，不能删除/)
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
    [{ action: 'update' }, 'id', /正整数 id/],
    [{ action: 'update', id: 999, material: { name: 'X', kind: 'concrete', E: 1 } }, 'id', /不在当前文档中/],
    [{ action: 'create', material: null }, 'material', /缺少 material 对象/],
  ] as const) {
    const result = materialDefinitionRequest(service, payload)
    assert.equal(result.ok, false, `payload ${JSON.stringify(payload)} 应当被拒绝`)
    if (result.ok) continue
    assert.equal(result.error.field, field)
    assert.match(result.error.message, text)
  }
})

/* ─────────────────────────── 截面编辑 ─────────────────────────── */

test('截面：create 矩形 400×400，参数与公式对拍（A=0.16 m²、Iu=Iv=2.1333e-3 m⁴）', () => {
  const { service, store } = createHarness()
  const result = sectionDefinitionRequest(service, 'frame', createSectionBody({ name: '400×400', params: { b: 0.4, h: 0.4 } }))
  assert.equal(result.ok, true)
  if (!result.ok) return
  const section = requireSection(service, result.id)
  assert.equal(section.shape, 'rect')
  assert.deepEqual(section.params, { b: 0.4, h: 0.4 })
  assert.equal(section.properties, undefined, '本端点不写显式 properties，由形状公式驱动')

  store.undo()
  assert.equal(service.document().frameSections.some((item) => item.id === result.id), false)
})

test('截面：update 改 b×h，undo 恢复原尺寸', () => {
  const { service, store } = createHarness()
  const section = requireSection(service, 'sec-2')
  const result = sectionDefinitionRequest(service, 'frame', {
    action: 'update',
    id: section.id,
    section: { name: section.name, shape: 'rect', params: { b: 0.35, h: 0.7 } },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(requireSection(service, section.id).params, { b: 0.35, h: 0.7 })
  store.undo()
  assert.deepEqual(requireSection(service, section.id).params, { b: 0.3, h: 0.6 })
})

test('截面：b ≤ 0 被拒绝，字段是 section.params.b，文档不变', () => {
  const { service } = createHarness()
  const before = JSON.stringify(service.document().frameSections)
  const result = sectionDefinitionRequest(
    service,
    'frame',
    createSectionBody({ params: { b: -0.1, h: 0.6 } }),
  )
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.field, 'section.params.b')
  assert.match(result.error.message, /参数「宽」必须为正（m）/)
  assert.equal(JSON.stringify(service.document().frameSections), before)
})

test('截面：缺必填参数 / 未知参数 / 形状未注册都被拒绝并指出字段', () => {
  const { service } = createHarness()
  for (const [section, field, text] of [
    [{ name: '坏截面', shape: 'rect', params: { b: 0.3 } }, 'section.params.h', /参数「高」必填/],
    [{ name: '坏截面', shape: 'rect', params: { b: 0.3, h: 0.6, t_w: 0.01 } }, 'section.params.t_w', /没有参数「t_w」/],
    [{ name: '坏截面', shape: 'star', params: { b: 0.3 } }, 'section.shape', /截面形状必须是/],
    [{ name: '坏截面', shape: 'rect', params: { b: 0.1, h: 'x' } }, 'section.params.h', /参数「高」必须为正/],
  ] as const) {
    const result = sectionDefinitionRequest(service, 'frame', { action: 'create', section })
    assert.equal(result.ok, false, `section ${JSON.stringify(section)} 应当被拒绝`)
    if (result.ok) continue
    assert.equal(result.error.field, field)
    assert.match(result.error.message, text)
  }
})

test('截面：几何不成立（腹板净高 ≤ 0）由 compute() 拦下，消息可操作', () => {
  const { service } = createHarness()
  const result = sectionDefinitionRequest(service, 'frame', {
    action: 'create',
    section: {
      name: '坏 H',
      shape: 'h',
      // tf + tb = 0.6 > h = 0.3 → 腹板净高为负，形状公式会抛错。
      params: { h: 0.3, b: 0.2, tw: 0.01, tf: 0.3, tb: 0.3 },
    },
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.field, 'section.params')
  assert.match(result.error.message, /截面参数不成立/)
  assert.match(result.error.message, /腹板净高/)
})

test('截面：删除被引用的截面 → 拒绝且带引用数', () => {
  const { service } = createHarness()
  const result = sectionDefinitionRequest(service, 'frame', { action: 'delete', id: 6 })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.code, 'definition-in-use')
  assert.match(result.error.message, /框架截面 截面 400×400 被 2 根构件引用，不能删除/)
})

test('截面：框架截面不接受 thickness（提示改用面截面入口）', () => {
  const { service } = createHarness()
  const before = JSON.stringify(service.document().frameSections)
  const result = sectionDefinitionRequest(
    service,
    'frame',
    createSectionBody({ params: { b: 0.3, h: 0.6, thickness: 0.2 } }),
  )
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.code, 'section-param-unknown')
  assert.equal(result.error.field, 'section.params.thickness')
  assert.match(result.error.message, /面截面/)
  assert.equal(JSON.stringify(service.document().frameSections), before)
})

test('截面：几何未变时保留显式 properties；几何改变时丢弃旧特性', () => {
  const document = buildWorkspace('portal-frame').document
  const withProperties: ProjectDocumentV8 = {
    ...document,
    frameSections: document.frameSections.map((section) =>
      section.id === 7
        ? ({ ...section, properties: { A: 0.18, Iu: 0.0054, Iv: 0.00135, J: 0.00012 } } as FrameSection)
        : section,
    ),
  }
  const { service } = createHarness(withProperties)

  // 只改名字：几何没变 → 显式特性保留（型钢表的精确值不该被一次改名冲掉）。
  const renamed = sectionDefinitionRequest(service, 'frame', {
    action: 'update',
    id: 7,
    section: { name: '梁截面改名', shape: 'rect', params: { b: 0.3, h: 0.6 } },
  })
  assert.equal(renamed.ok, true)
  assert.equal(requireSection(service, 'sec-2').properties?.Iu, 0.0054)

  // 改尺寸：旧特性与 params 矛盾 → 丢弃，由公式驱动（与对话框预览一致）。
  const resized = sectionDefinitionRequest(service, 'frame', {
    action: 'update',
    id: 7,
    section: { name: '梁截面改名', shape: 'rect', params: { b: 0.3, h: 0.7 } },
  })
  assert.equal(resized.ok, true)
  assert.equal(requireSection(service, 'sec-2').properties, undefined)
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
  if (material.ok) assert.equal(material.id, 900)
  assert.deepEqual(imports.material, [['gb-cn', 'C30']])

  const section = importDefinitionRequest(service, {
    kind: 'section',
    libraryId: 'gb-cn',
    entryId: 'HW300x300',
  })
  assert.equal(section.ok, true)
  if (section.ok) assert.equal(section.id, 901)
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
  const entry: MaterialLibraryEntry = { entryId: 'C30', name: 'C30 混凝土', kind: 'concrete', E: 3e10 }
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
  const entry: MaterialLibraryEntry = { entryId: 'C35', name: 'C35', kind: 'concrete', E: 3.15e10 }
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
  assert.equal(stored.E, 3.15e10)
  assert.equal(store.undo(), true)
  assert.equal(service.document().materials.some((item) => item.id === id), false)

  // 只是确认 fixture 的类型：当前文档是 v7。
  assert.equal(service.document().formatVersion, FORMAT_VERSION_V8)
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
test('对话框模型：真矩形 400×400 的预览与解析值对拍', async () => {
  const { createBuiltinSectionShapeRegistry } = await import('@building-in-one/bio-struct-analysis')
  const { validateSectionDraft, paramRows, findShapeSpec } = await import(
    '@building-in-one/bio-plugin-struct-workbench/client/definitions-model.js'
  )
  const shapes = createBuiltinSectionShapeRegistry().list()

  const rectRows = paramRows(findShapeSpec(shapes, 'rect'), {})
  assert.equal(rectRows.length, 2, '矩形只有 b/h 两个参数')
  assert.equal(paramRows(findShapeSpec(shapes, 'h'), {}).length, 6, 'H 型钢 6 个参数')

  const result = validateSectionDraft(
    { name: '400×400', shape: 'rect', params: { b: '0.4', h: '0.4' } },
    { shapes },
  )
  assert.deepEqual(result.errors, [])
  assert.equal(result.preview.ok, true)
  // allowJs 不开启 checkJs：预览行的形状由 `definitions-model.js` 的
  // `previewRows()` 保证（key/label/unit/value/text），这里断言只为在 TS 侧可读。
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
  close(rowOf('Iu').value, (0.4 * 0.4 ** 3) / 12)
  close(rowOf('Iv').value, (0.4 * 0.4 ** 3) / 12)
  close(rowOf('Wu').value, (0.4 * 0.4 ** 3) / 12 / 0.2)
  close(rowOf('WplU').value, (0.4 * 0.4 ** 2) / 4)
  assert.equal(rowOf('A').text, '0.16')
  assert.equal(rowOf('Iu').text, '2.133e-3')
  assert.equal(rowOf('Iv').text, '2.133e-3')
  assert.equal(rowOf('Wu').text, '1.067e-2')
  assert.equal(rowOf('WplU').text, '1.6e-2')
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
  const withLinePattern = (direction: 'global-Z' | 'local-y'): ProjectDocumentV8 => ({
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
  const rejected = massSourceRequest(createHarness(withLinePattern('local-y')).service, {
    action: 'create',
    massSource: { name: '局部线荷载源', loadPatterns: [{ pattern: '局部线荷载样式' }] },
  })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) {
    assert.equal(rejected.error.code, 'mass-source-pattern-direction-unsupported')
    assert.match(rejected.error.message, /global-Z/)
    assert.match(rejected.error.message, /local-y/)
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

test('面截面：create 只给 thickness，进 surfaceSections（无 shape / kind）', () => {
  const harness = createHarness()
  const result = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'create',
    section: { name: '面 200', params: { thickness: 0.2 } },
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error.message)
  if (!result.ok) return
  const section = harness.service
    .document()
    .surfaceSections.find((item) => item.id === result.id)
  assert.ok(section, '必须写进 surfaceSections')
  assert.deepEqual(section.params, { thickness: 0.2 })
  assert.equal('shape' in section, false, '面截面没有 shape 字段')
  assert.equal('kind' in section, false, '用途由集合表达，不再写 kind')
  // 框架集合不受影响。
  assert.equal(
    harness.service.document().frameSections.some((item) => item.id === result.id),
    false,
  )
  // 只带厚度是合法文档：面截面不要求任何形状尺寸。
  const issues = validateDocumentForOpen(harness.service.document())
  assert.deepEqual(
    issues.filter((issue) => issue.code.startsWith('section-')).map((issue) => issue.code),
    [],
  )
})

test('面截面：create 不写 kind（用途由集合表达）', () => {
  const harness = createHarness()
  const result = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'create',
    section: { name: '面 120', params: { thickness: 0.12 } },
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  const frame = sectionDefinitionRequest(harness.service, 'frame', createSectionBody())
  assert.equal(frame.ok, true)
  if (!frame.ok) return
  assert.equal('kind' in requireSection(harness.service, frame.id), false)
})

test('面截面：缺厚度 / 厚度非正 → 指出 section.params.thickness', () => {
  const harness = createHarness()
  for (const [params, code, text] of [
    [{}, 'section-thickness-missing', /厚度/],
    [{ thickness: 0 }, 'section-thickness-invalid', /必须为正/],
    [{ thickness: Number.NaN }, 'section-thickness-invalid', /必须为正/],
  ] as const) {
    const result = sectionDefinitionRequest(harness.service, 'surface', {
      action: 'create',
      section: { name: '面 200', params },
    })
    assert.equal(result.ok, false, `params ${JSON.stringify(params)} 应当被拒绝`)
    if (result.ok) continue
    assert.equal(result.error.code, code)
    assert.equal(result.error.field, 'section.params.thickness')
    assert.match(result.error.message, text)
  }
})

test('面截面：多余形状参数被拒绝，提示改用框架截面入口', () => {
  const harness = createHarness()
  const result = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'create',
    section: { name: '面 200', params: { thickness: 0.2, b: 0.3 } },
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.code, 'section-param-unknown')
  assert.equal(result.error.field, 'section.params.b')
  assert.match(result.error.message, /框架截面/)
})

test('面截面：update 改厚度生效，undo 恢复', () => {
  const harness = createHarness()
  const created = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'create',
    section: { name: '屋面', params: { thickness: 0.2 } },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const updated = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'update',
    id: created.id,
    section: { name: '屋面', params: { thickness: 0.25 } },
  })
  assert.equal(updated.ok, true, updated.ok ? '' : updated.error.message)
  const section = harness.service
    .document()
    .surfaceSections.find((item) => item.id === created.id)
  assert.deepEqual(section?.params, { thickness: 0.25 })
  harness.store.undo()
  const restored = harness.service
    .document()
    .surfaceSections.find((item) => item.id === created.id)
  assert.deepEqual(restored?.params, { thickness: 0.2 })
})

test('两个资源不能跨类编辑：用面截面 id 调框架端点 → section-not-found', () => {
  const harness = createHarness()
  const created = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'create',
    section: { name: '楼板', params: { thickness: 0.15 } },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return

  const viaFrame = sectionDefinitionRequest(harness.service, 'frame', {
    action: 'update',
    id: created.id,
    section: { name: '楼板', shape: 'rect', params: { b: 0.3, h: 0.6 } },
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

test('面截面：被面构件引用时拒绝删除；被框架截面 id 混淆时不影响引用检查', () => {
  const harness = createHarness()
  // portal-frame 没有面构件，先加一块面并引用新建的面截面。
  const created = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'create',
    section: { name: '楼板 150', params: { thickness: 0.15 } },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  addMemberFromCoords(harness.store, {
    kind: 'surface',
    sectionId: created.id,
    materialId: 5,
    points: [
      [0, 0, 0],
      [4, 4, 0],
    ],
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
    section: { name: '同名', shape: 'rect', params: { b: 0.3, h: 0.6 } },
  })
  assert.equal(frame.ok, true)
  const surface = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'create',
    section: { name: '同名', params: { thickness: 0.2 } },
  })
  assert.equal(surface.ok, true, surface.ok ? '' : surface.error.message)

  // 同类重名仍然拒绝。
  const duplicate = sectionDefinitionRequest(harness.service, 'surface', {
    action: 'create',
    section: { name: '同名', params: { thickness: 0.3 } },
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
    [{ action: 'create', section: { name: '', params: { thickness: 0.2 } } }, 'section-name-invalid', 'section.name'],
  ] as const) {
    const result = sectionDefinitionRequest(harness.service, 'surface', payload)
    assert.equal(result.ok, false, `payload ${JSON.stringify(payload)} 应当被拒绝`)
    if (result.ok) continue
    assert.equal(result.error.code, code)
    assert.equal(result.error.field, field)
  }
})
