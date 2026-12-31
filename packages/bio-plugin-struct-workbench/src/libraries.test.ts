import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  CheckRegistry,
  CONVENTIONS,
  FORMAT_VERSION,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
  sectionToLibraryEntry,
} from '@building-in-one/bio-struct-analysis'
import type {
  DefinitionOrigin,
  LibrarySpec,
  MaterialLibraryEntry,
  ProjectDocumentV8,
  SectionLibraryEntry,
  SolveResult,
  StructMaterial,
} from '@building-in-one/bio-struct-analysis'

import type { StructDocumentChangedPayload } from './services.ts'
import { StructWorkbench } from './workbench.ts'

/**
 * "从库导入"的编排语义（ADR-0019 §三 + ADR-0059 P1-F）：
 *
 *  - 导入即快照：v8 材料对象 / 截面 parts 完整写进文档并带 `origin`；
 *  - 去重：同来源 + 内容相同 → 复用 id；否则**新建**，不覆盖不合并；
 *  - 名称冲突：新建时加后缀，文档里不出现两条同名定义；
 *  - 库升级：再导入拿到的是新值，但**已导入的旧定义完全不变**；
 *  - 截面 part 的材料名按文档材料解析：缺失 / 同名冲突显式失败；
 *  - 未知库/条目、命名空间传错时显式失败（消息可操作）；
 *  - 导入是一次可撤销的文档编辑。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

function blankDocument(overrides: Partial<ProjectDocumentV8> = {}): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '库导入测试',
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
    ...overrides,
  }
}

const C30: MaterialLibraryEntry = {
  entryId: 'C30',
  name: 'C30 混凝土',
  kind: 'concrete',
  grade: 'C30',
  elastic: { E: 3.0e7, nu: 0.2, density: 25, alpha: 1.0e-5 },
}

const Q355: MaterialLibraryEntry = {
  entryId: 'Q355',
  name: 'Q355 钢材',
  kind: 'steel',
  grade: 'Q355',
  elastic: { E: 2.06e8, nu: 0.3, density: 78.5, alpha: 1.2e-5 },
}

const HW300: SectionLibraryEntry = {
  entryId: 'HW300x300',
  name: 'HW300×300 H 型钢',
  kind: 'uniform',
  parts: [
    {
      id: 'part-1',
      role: 'steel',
      material: 'Q355',
      shape: 'I',
      height: 0.3,
      flangeWidth: 0.3,
      webThickness: 0.01,
      flangeThickness: 0.015,
      bottomFlangeWidth: 0.3,
      bottomFlangeThickness: 0.015,
    },
  ],
}

interface MutableMaterialLibrary {
  readonly library: LibrarySpec<'material'>
  setVersion(version: string): void
  setEntries(entries: readonly MaterialLibraryEntry[]): void
}

/** 可"升级"的材料库替身：版本与条目都能换，用来验证导入即快照。 */
function mutableMaterialLibrary(
  entries: readonly MaterialLibraryEntry[] = [C30, Q355],
  version = 'A',
): MutableMaterialLibrary {
  let currentEntries = entries
  let currentVersion = version
  return {
    library: {
      id: 'gb-cn',
      label: 'GB 常用材料',
      kind: 'material',
      get version() {
        return currentVersion
      },
      list: () => currentEntries,
      get: (entryId) => currentEntries.find((entry) => entry.entryId === entryId),
    },
    setVersion(next) {
      currentVersion = next
    },
    setEntries(next) {
      currentEntries = next
    },
  }
}

function sectionLibrary(
  entries: readonly SectionLibraryEntry[] = [HW300],
  version = '2024-11',
): LibrarySpec<'section'> {
  return {
    id: 'gb-cn',
    label: 'GB 常用截面',
    kind: 'section',
    version,
    list: () => entries,
    get: (entryId) => entries.find((entry) => entry.entryId === entryId),
  }
}

function libraryVersionOf(origin: DefinitionOrigin | undefined): string | undefined {
  return origin?.kind === 'library' ? origin.libraryVersion : undefined
}

/** 文档里预置 Q355 材料（截面导入按材料名解析，必须先有材料）。 */
function withQ355(document: ProjectDocumentV8 = blankDocument()): ProjectDocumentV8 {
  if (document.materials.length > 0) return document
  return {
    ...document,
    materials: [
      {
        id: 'mat-1',
        name: 'Q355',
        kind: 'steel',
        grade: 'Q355',
        elastic: { E: 2.06e8, nu: 0.3, density: 78.5, alpha: 1.2e-5 },
      },
    ],
  }
}

interface Harness {
  readonly workbench: StructWorkbench
  readonly libraries: LibraryRegistryImpl
  readonly solvers: StructSolverRegistryImpl
  readonly documentChanged: StructDocumentChangedPayload[]
}

function harness(libraries: LibraryRegistryImpl = new LibraryRegistryImpl()): Harness {
  const documentChanged: StructDocumentChangedPayload[] = []
  const solvers = new StructSolverRegistryImpl()
  const workbench = new StructWorkbench({
    solvers,
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries,
    emitDocumentChanged: (payload) => {
      documentChanged.push(payload)
    },
    emitResultChanged: () => {},
  })
  return { workbench, libraries, solvers, documentChanged }
}

/* ─────────────────────────── 材料导入 ─────────────────────────── */

test('importMaterial：返回实体 id，v8 材料对象（grade / elastic / design）+ origin 全量复制', () => {
  const { workbench, libraries, documentChanged } = harness()
  libraries.register(mutableMaterialLibrary().library)
  workbench.open(blankDocument())

  const eventsAfterOpen = documentChanged.length
  const id = workbench.importMaterial('gb-cn', 'C30')

  const document = workbench.document()
  assert.equal(document.materials.length, 1)
  const material = document.materials[0]
  assert.equal(material?.id, id)
  assert.match(String(id), /^mat-/)
  assert.equal(material?.name, 'C30', '文档实体名取 entryId，不是库显示名')
  assert.equal(material?.kind, 'concrete')
  assert.equal(material?.grade, 'C30')
  assert.deepEqual(material?.elastic, { E: 3.0e7, nu: 0.2, density: 25, alpha: 1.0e-5 })
  assert.deepEqual(material?.origin, {
    kind: 'library',
    libraryId: 'gb-cn',
    libraryVersion: 'A',
    entryId: 'C30',
  })
  assert.equal(document.nextId, 1, '字符串 id 不消耗数字 id 高水位')
  assert.equal(
    documentChanged.length,
    eventsAfterOpen + 1,
    '导入必须发 document-changed（可订阅、可审计）',
  )
  assert.deepEqual(documentChanged.at(-1)?.issues, [], '合法导入的事件载荷应为空问题清单')
})

test('importMaterial：同来源 + 物理量相同 → 复用同一 id，不产生重复条目', () => {
  const { workbench, libraries, documentChanged } = harness()
  libraries.register(mutableMaterialLibrary().library)
  workbench.open(blankDocument())

  const eventsAfterOpen = documentChanged.length
  const first = workbench.importMaterial('gb-cn', 'C30')
  const eventsAfterFirstImport = documentChanged.length
  const second = workbench.importMaterial('gb-cn', 'C30')

  assert.equal(second, first)
  assert.equal(workbench.document().materials.length, 1)
  assert.equal(eventsAfterFirstImport, eventsAfterOpen + 1)
  assert.equal(documentChanged.length, eventsAfterFirstImport, '复用不写文档，不该再发一次编辑事件')
})

test('importMaterial：来源相同但物理量被手工改过 → 新建一条并避开名称冲突', () => {
  const { workbench, libraries } = harness()
  libraries.register(mutableMaterialLibrary().library)
  workbench.open(blankDocument())

  const originalId = workbench.importMaterial('gb-cn', 'C30')
  workbench.edit((store) => {
    const material = store.getMaterial(originalId)
    if (material === undefined) throw new Error('夹具错误：刚导入的材料不存在')
    store.updateMaterial(originalId, { ...material, elastic: { ...material.elastic, E: 2.5e7 } })
  })

  const newId = workbench.importMaterial('gb-cn', 'C30')

  assert.notEqual(newId, originalId, '手工改过的定义不是"同一条"，必须新建')
  const materials = workbench.document().materials
  assert.equal(materials.length, 2)
  assert.equal(materials.find((material) => material.id === originalId)?.elastic.E, 2.5e7)
  assert.equal(materials.find((material) => material.id === newId)?.elastic.E, 3.0e7)
  const names = materials.map((material) => material.name)
  assert.equal(new Set(names).size, names.length, '文档里不能出现两条同名材料')
  assert.deepEqual(names, ['C30', 'C30（2）'])
})

test('importMaterial：物理量相同但来源不同（另一个库 id / 条目）→ 新建一条', () => {
  const { workbench, libraries } = harness()
  libraries.register(mutableMaterialLibrary().library)
  libraries.register({
    id: 'project-lib',
    label: '项目自建材料',
    kind: 'material',
    version: '1',
    list: () => [C30],
    get: (entryId) => (entryId === 'C30' ? C30 : undefined),
  })
  workbench.open(blankDocument())

  const fromGb = workbench.importMaterial('gb-cn', 'C30')
  const fromProject = workbench.importMaterial('project-lib', 'C30')

  assert.notEqual(fromProject, fromGb, '来源不同就是两条定义，不能合并')
  const materials = workbench.document().materials
  assert.equal(materials.length, 2)
  assert.deepEqual(
    materials.map((material) => (material.origin?.kind === 'library' ? material.origin.libraryId : undefined)),
    ['gb-cn', 'project-lib'],
  )
  assert.deepEqual(
    materials.map((material) => material.name),
    ['C30', 'C30（2）'],
    '同名不同来源也必须区分名字',
  )
})

/* ─────────────────────── 库升级语义（核心） ─────────────────────── */

test('库升级：版本与物理量都改了，再导入得到新定义，已导入的定义完全不变', () => {
  const { workbench, libraries } = harness()
  const stub = mutableMaterialLibrary()
  libraries.register(stub.library)
  workbench.open(blankDocument())

  const oldId = workbench.importMaterial('gb-cn', 'C30')
  const before = structuredClone(workbench.document().materials[0])

  stub.setVersion('B')
  stub.setEntries([{ ...C30, elastic: { ...C30.elastic, E: 3.2e7 } }])

  const newId = workbench.importMaterial('gb-cn', 'C30')

  assert.notEqual(newId, oldId, '物理量变了就是一条新定义')
  const materials = workbench.document().materials
  assert.equal(materials.length, 2)

  const oldMaterial = materials.find((material) => material.id === oldId)
  assert.deepEqual(oldMaterial, before, '历史计算用的那份定义必须逐字段不变')
  assert.equal(oldMaterial?.elastic.E, 3.0e7)
  assert.equal(libraryVersionOf(oldMaterial?.origin), 'A', 'origin 保留导入时的库版本')

  const newMaterial = materials.find((material) => material.id === newId)
  assert.equal(newMaterial?.elastic.E, 3.2e7)
  assert.equal(libraryVersionOf(newMaterial?.origin), 'B')
})

test('库升级但数值没变：再导入复用已有定义，不必因版本号变而多一条', () => {
  const { workbench, libraries } = harness()
  const stub = mutableMaterialLibrary()
  libraries.register(stub.library)
  workbench.open(blankDocument())

  const first = workbench.importMaterial('gb-cn', 'C30')
  stub.setVersion('B') // 只换版本，物理量不变

  const second = workbench.importMaterial('gb-cn', 'C30')

  assert.equal(second, first)
  assert.equal(workbench.document().materials.length, 1)
  const [onlyMaterial] = workbench.document().materials
  assert.equal(libraryVersionOf(onlyMaterial?.origin), 'A', '已有定义的 origin 不被升级后的版本改写')
})

/* ─────────────────────────── 截面导入 ─────────────────────────── */

test('importSection：v8 parts 全量复制、材料名解析成 materialId、写 origin；再导一次复用', () => {
  const { workbench, libraries } = harness()
  libraries.register(sectionLibrary())
  workbench.open(withQ355())

  const id = workbench.importSection('gb-cn', 'HW300x300')
  const section = workbench.document().frameSections[0]
  assert.equal(section?.id, id)
  assert.equal(section?.name, 'HW300x300', '截面实体名取 entryId')
  assert.equal(section?.family, 'frame')
  assert.equal(section?.kind, 'uniform')
  assert.equal(section?.parts.length, 1)
  assert.equal(section?.parts[0]?.['shape'], 'I')
  assert.equal(section?.parts[0]?.['materialId'], 'mat-1', 'Q355 解析成文档里的 mat-1')
  assert.deepEqual(section?.origin, {
    kind: 'library',
    libraryId: 'gb-cn',
    libraryVersion: '2024-11',
    entryId: 'HW300x300',
  })

  const again = workbench.importSection('gb-cn', 'HW300x300')
  assert.equal(again, id)
  assert.equal(workbench.document().frameSections.length, 1)
})

test('importSection：part 几何被手工改过 → 再导入新建一条并避开名称冲突，旧截面保留', () => {
  const { workbench, libraries } = harness()
  libraries.register(sectionLibrary())
  workbench.open(withQ355())

  const originalId = workbench.importSection('gb-cn', 'HW300x300')
  workbench.edit((store) => {
    const section = store.getFrameSection(originalId)
    if (section === undefined) throw new Error('夹具错误：刚导入的截面不存在')
    const part = section.parts[0]!
    store.updateFrameSection(originalId, {
      ...section,
      parts: [{ ...part, height: 0.31 } as typeof part],
    })
  })

  const newId = workbench.importSection('gb-cn', 'HW300x300')

  assert.notEqual(newId, originalId)
  const sections = workbench.document().frameSections
  assert.equal(sections.length, 2)
  const oldSection = sections.find((section) => section.id === originalId)
  const newSection = sections.find((section) => section.id === newId)
  assert.equal((oldSection?.parts[0] as { height?: number } | undefined)?.height, 0.31)
  assert.equal((newSection?.parts[0] as { height?: number } | undefined)?.height, 0.3)
  assert.deepEqual(
    sections.map((section) => section.name),
    ['HW300x300', 'HW300x300（2）'],
    '同名不同内容必须区分名字',
  )
})

test('importSection：快照 → 文档 → 再导出（sectionToLibraryEntry）逐字段一致', () => {
  const { workbench, libraries } = harness()
  libraries.register(sectionLibrary())
  workbench.open(withQ355())

  workbench.importSection('gb-cn', 'HW300x300')
  const document = workbench.document()
  const materials: readonly StructMaterial[] = document.materials
  const exported = sectionToLibraryEntry(document.frameSections[0]!, materials)

  // 显示名 `name` 不进文档（文档只存稳定标识 `entryId`），导出取实体名；
  // 其余字段必须逐字段一致（含 part 材料名）。
  assert.equal(exported.name, exported.entryId)
  assert.deepEqual({ ...exported, name: HW300.name }, HW300, '往返必须逐字段一致（含 part 材料名）')
})

/* ─────────────────────────── 显式失败 ─────────────────────────── */

test('importMaterial：未知库显式失败，并列出已登记的材料库', () => {
  const { workbench, libraries } = harness()
  libraries.register(mutableMaterialLibrary().library)
  workbench.open(blankDocument())

  assert.throws(
    () => workbench.importMaterial('gb-en', 'C30'),
    (error: unknown) =>
      error instanceof Error &&
      /材料库 "gb-en" 未登记/u.test(error.message) &&
      /已登记的材料库："gb-cn"（GB 常用材料 A）/u.test(error.message),
  )
})

test('importMaterial：把截面库 id 当材料库用时，提示改用 importSection', () => {
  const { workbench, libraries } = harness()
  libraries.register(sectionLibrary())
  workbench.open(blankDocument())

  assert.throws(
    () => workbench.importMaterial('gb-cn', 'HW300x300'),
    (error: unknown) =>
      error instanceof Error &&
      /材料库 "gb-cn" 未登记/u.test(error.message) &&
      /是截面库，请改用 importSection/u.test(error.message),
  )
})

test('importMaterial：未知条目显式失败，并列出可用条目', () => {
  const { workbench, libraries } = harness()
  libraries.register(mutableMaterialLibrary().library)
  workbench.open(blankDocument())

  assert.throws(
    () => workbench.importMaterial('gb-cn', 'C99'),
    (error: unknown) =>
      error instanceof Error &&
      /没有条目 "C99"/u.test(error.message) &&
      /可用条目：C30、Q355（共 2 个）/u.test(error.message),
  )
})

test('importSection：缺几何参数 / 缺材料 / 同名材料冲突都显式失败且不写文档', () => {
  const { workbench, libraries } = harness()
  const broken: SectionLibraryEntry = {
    entryId: 'HW200x200',
    name: 'HW200×200',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'steel',
        material: 'Q355',
        shape: 'I',
        height: 0.2,
        flangeWidth: 0.2,
        // 缺 webThickness / flangeThickness
      } as unknown as SectionLibraryEntry['parts'][number],
    ],
  }
  libraries.register(sectionLibrary([broken]))
  workbench.open(withQ355())

  assert.throws(
    () => workbench.importSection('gb-cn', 'HW200x200'),
    /webThickness/u,
  )
  assert.equal(workbench.document().frameSections.length, 0, '失败时不得留下半条定义')

  // 文档里没有 Q355 材料：截面导入不能偷偷新建材料。
  const noMaterial = harness()
  noMaterial.libraries.register(sectionLibrary())
  noMaterial.workbench.open(blankDocument())
  assert.throws(
    () => noMaterial.workbench.importSection('gb-cn', 'HW300x300'),
    (error: unknown) =>
      error instanceof Error &&
      /材料名 "Q355" 在文档里不存在/u.test(error.message) &&
      /不会自动新建材料/u.test(error.message),
  )

  // 同名材料冲突：显式失败，不随便取一条。
  const conflict = harness()
  conflict.libraries.register(sectionLibrary())
  conflict.workbench.open(
    withQ355({
      ...blankDocument(),
      materials: [
        ...withQ355().materials,
        {
          id: 'mat-9',
          name: 'Q355',
          kind: 'steel',
          grade: 'Q355',
          elastic: { E: 2.06e8, nu: 0.3, density: 78.5 },
        },
      ],
    }),
  )
  assert.throws(
    () => conflict.workbench.importSection('gb-cn', 'HW300x300'),
    /名称冲突/u,
  )
})

test('未打开文档时导入显式失败', () => {
  const { workbench, libraries } = harness()
  libraries.register(mutableMaterialLibrary().library)

  assert.throws(() => workbench.importMaterial('gb-cn', 'C30'), /还没有打开文档/u)
})

/* ─────────────────────────── 撤销 / 事件 ─────────────────────────── */

test('导入可撤销：撤销后定义消失', () => {
  const { workbench, libraries } = harness()
  libraries.register(mutableMaterialLibrary().library)
  workbench.open(blankDocument())

  let store: Parameters<Parameters<StructWorkbench['edit']>[0]>[0] | undefined
  workbench.edit((editable) => {
    store = editable
  })
  if (store === undefined) throw new Error('夹具错误：拿不到 store')

  workbench.importMaterial('gb-cn', 'C30')
  assert.equal(workbench.document().materials.length, 1)

  assert.equal(store.undo(), true)
  assert.equal(workbench.document().materials.length, 0, '导入是一次普通编辑，必须可撤销')
})

/* ─────────────────── 计算中拒绝（导入是文档编辑） ─────────────────── */

test('计算进行中拒绝导入：运行期间文档必须保持不变', async () => {
  const { workbench, libraries, solvers } = harness()
  libraries.register(mutableMaterialLibrary().library)
  workbench.open(blankDocument())

  let release: (() => void) | undefined
  solvers.register({
    solverId: 'slow',
    solverVersion: '0.0.0-test',
    supportedTypes: ['frame3d'],
    solve: () =>
      new Promise<SolveResult>((resolve) => {
        release = () => {
          resolve({
            cases: {},
            combinations: {},
            statuses: {},
            problems: {},
            provenance: {
              solverId: 'slow',
              solverVersion: '0.0.0-test',
              inputHash: 'slow',
              elementTypes: ['frame3d'],
              timestamp: new Date(0).toISOString(),
            },
          })
        }
      }),
  })

  const running = workbench.run()
  try {
    assert.throws(
      () => workbench.importMaterial('gb-cn', 'C30'),
      /从材料库导入被拒绝：正在计算/u,
      '运行期间文档必须保持不变，导入不能插队',
    )
  } finally {
    release?.()
    await running
  }
  assert.equal(workbench.document().materials.length, 0)
})
