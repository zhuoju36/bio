import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  CheckRegistry,
  CONVENTIONS,
  FORMAT_VERSION,
  documentV7FromV6Shape,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
} from '@building-in-one/bio-struct-analysis'
import type {
  DefinitionOrigin,
  LibrarySpec,
  MaterialLibraryEntry,
  ProjectDocument,
  SectionLibraryEntry,
  SolveResult,
  ProjectDocumentV7,
} from '@building-in-one/bio-struct-analysis'

import type { StructDocumentChangedPayload } from './services.ts'
import { StructWorkbench } from './workbench.ts'

/**
 * "从库导入"的编排语义（ADR-0019 §三）：
 *
 *  - 导入即快照：条目物理量完整写进文档并带 `origin`；
 *  - 去重：同来源 + 物理量相同 → 复用 id；否则**新建**，不覆盖不合并；
 *  - 库升级：再导入拿到的是新值，但**已导入的旧定义完全不变**，
 *    `origin.libraryVersion` 仍是导入时那一版；
 *  - 未知库/条目、命名空间传错时显式失败（消息可操作）；
 *  - 导入是一次可撤销的文档编辑。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

/** 空白文档：只验证导入语义，不依赖几何。 */
function blankDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocumentV7 {
  return documentV7FromV6Shape(blankDocumentV6(overrides)).document
}

function blankDocumentV6(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '库导入测试',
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

const C30: MaterialLibraryEntry = {
  entryId: 'C30',
  name: 'C30 混凝土',
  kind: 'concrete',
  E: 3.0e10,
  nu: 0.2,
  density: 2500,
  alphaT: 1.0e-5,
}

const Q355: MaterialLibraryEntry = {
  entryId: 'Q355',
  name: 'Q355 钢材',
  kind: 'steel',
  E: 2.06e11,
  nu: 0.3,
  density: 7850,
  alphaT: 1.2e-5,
}

const HW300: SectionLibraryEntry = {
  entryId: 'HW300x300',
  name: 'HW300×300 H 型钢',
  shape: 'h',
  params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 },
  properties: { A: 0.0117, Iu: 1.9933e-4, Iv: 6.752e-5, J: 7.65e-7 },
}

interface MutableMaterialLibrary {
  readonly library: LibrarySpec<'material'>
  setVersion(version: string): void
  setEntries(entries: readonly MaterialLibraryEntry[]): void
}

/**
 * 可"升级"的材料库替身：版本与条目都能换，用来验证导入即快照。
 *
 * 真实库插件重载时会换一个实例；这里用闭包模拟同一 id 的库内容变化，
 * 对"文档里的旧定义是否跟着变"而言两者等价。
 */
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

/** 从 origin 里取库版本，避免在断言里连续两次下标访问（noUncheckedIndexedAccess）。 */
function libraryVersionOf(origin: DefinitionOrigin | undefined): string | undefined {
  return origin?.kind === 'library' ? origin.libraryVersion : undefined
}

/** 记录事件的最小装配。 */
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

test('importMaterial：返回实体 id，物理量全量复制并写 origin', () => {
  const { workbench, libraries, documentChanged } = harness()
  libraries.register(mutableMaterialLibrary().library)
  workbench.open(blankDocument())

  const eventsAfterOpen = documentChanged.length
  const id = workbench.importMaterial('gb-cn', 'C30')

  const document = workbench.document()
  assert.equal(document.materials.length, 1)
  const material = document.materials[0]
  assert.equal(material?.id, id)
  assert.equal(material?.name, 'C30', '文档实体名取 entryId，不是库显示名')
  assert.equal(material?.kind, 'concrete')
  assert.equal(material?.E, 3.0e10)
  assert.equal(material?.nu, 0.2)
  assert.equal(material?.density, 2500)
  assert.equal(material?.alphaT, 1.0e-5)
  assert.deepEqual(material?.origin, {
    kind: 'library',
    libraryId: 'gb-cn',
    libraryVersion: 'A',
    entryId: 'C30',
  })
  assert.equal(document.nextId, 2, 'id 走文档高水位，删除不复用')
  assert.equal(
    documentChanged.length,
    eventsAfterOpen + 1,
    '导入必须发 document-changed（可订阅、可审计）',
  )
  assert.deepEqual(
    documentChanged.at(-1)?.issues,
    [],
    '导入走的是同一个编辑入口，事件载荷同样带编辑后的校验结果（这份定义合法 → 空）',
  )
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
  assert.equal(
    documentChanged.length,
    eventsAfterFirstImport,
    '复用不写文档，因此不该再发一次编辑事件',
  )
})

test('importMaterial：来源相同但物理量被手工改过 → 新建一条，不覆盖已有定义', () => {
  const { workbench, libraries } = harness()
  libraries.register(mutableMaterialLibrary().library)
  workbench.open(blankDocument())

  const originalId = workbench.importMaterial('gb-cn', 'C30')
  workbench.edit((store) => {
    const material = store.getMaterial(originalId)
    if (material === undefined) throw new Error('夹具错误：刚导入的材料不存在')
    store.updateMaterial(originalId, { ...material, E: 2.5e10 })
  })

  const newId = workbench.importMaterial('gb-cn', 'C30')

  assert.notEqual(newId, originalId, '手工改过的定义不是"同一条"，必须新建')
  const materials = workbench.document().materials
  assert.equal(materials.length, 2)
  assert.equal(materials.find((material) => material.id === originalId)?.E, 2.5e10)
  assert.equal(materials.find((material) => material.id === newId)?.E, 3.0e10)
})

test('importMaterial：物理量相同但来源不同（另一个库 id / 条目）→ 新建一条', () => {
  const { workbench, libraries } = harness()
  libraries.register(mutableMaterialLibrary().library)
  // 另一个库：同物理量、不同 id。用同一条条目对象也没关系，来源才是判据。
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
})

/* ─────────────────────── 库升级语义（核心） ─────────────────────── */

test('库升级：版本与物理量都改了，再导入得到新定义，已导入的定义完全不变', () => {
  const { workbench, libraries } = harness()
  const stub = mutableMaterialLibrary()
  libraries.register(stub.library)
  workbench.open(blankDocument())

  const oldId = workbench.importMaterial('gb-cn', 'C30')
  const before = structuredClone(workbench.document().materials[0])

  // 库升级：同一 id 的库换了版本，且 C30 的 E 被修正。
  stub.setVersion('B')
  stub.setEntries([{ ...C30, E: 3.2e10 }])

  const newId = workbench.importMaterial('gb-cn', 'C30')

  assert.notEqual(newId, oldId, '物理量变了就是一条新定义')
  const materials = workbench.document().materials
  assert.equal(materials.length, 2)

  const oldMaterial = materials.find((material) => material.id === oldId)
  assert.deepEqual(oldMaterial, before, '历史计算用的那份定义必须逐字段不变')
  assert.equal(oldMaterial?.E, 3.0e10)
  assert.equal(
    libraryVersionOf(oldMaterial?.origin),
    'A',
    'origin 必须保留导入时的库版本，而不是被升级后的版本覆盖',
  )

  const newMaterial = materials.find((material) => material.id === newId)
  assert.equal(newMaterial?.E, 3.2e10)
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
  assert.equal(
    libraryVersionOf(onlyMaterial?.origin),
    'A',
    '已有定义的 origin 不被升级后的版本改写',
  )
})

/* ─────────────────────────── 截面导入 ─────────────────────────── */

test('importSection：返回 id，shape/params/properties 全量复制并写 origin；再导一次复用', () => {
  const { workbench, libraries } = harness()
  libraries.register(sectionLibrary())
  workbench.open(blankDocument())

  const id = workbench.importSection('gb-cn', 'HW300x300')
  const section = workbench.document().frameSections[0]
  assert.equal(section?.id, id)
  assert.equal(section?.name, 'HW300x300', '截面实体名同样取 entryId')
  assert.equal(section?.shape, 'h')
  assert.deepEqual(section?.params, { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 })
  assert.deepEqual(section?.properties, HW300.properties)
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

test('importSection：参数被手工改过 → 再导入新建一条，旧截面保留', () => {
  const { workbench, libraries } = harness()
  libraries.register(sectionLibrary())
  workbench.open(blankDocument())

  const originalId = workbench.importSection('gb-cn', 'HW300x300')
  workbench.edit((store) => {
    const section = store.getFrameSection(originalId)
    if (section === undefined) throw new Error('夹具错误：刚导入的截面不存在')
    store.updateFrameSection(originalId, { ...section, params: { ...section.params, h: 0.31 } })
  })

  const newId = workbench.importSection('gb-cn', 'HW300x300')

  assert.notEqual(newId, originalId)
  const sections = workbench.document().frameSections
  assert.equal(sections.length, 2)
  assert.equal(sections.find((section) => section.id === originalId)?.params['h'], 0.31)
  assert.equal(sections.find((section) => section.id === newId)?.params['h'], 0.3)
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

test('importSection：库条目参数不全导致算不出来的截面，导入时显式失败', () => {
  const { workbench, libraries } = harness()
  // 形状 h 缺 tw / tf：截面特性由形状公式算，缺尺寸就导入一条派生不出来的截面。
  const broken: SectionLibraryEntry = {
    entryId: 'HW200x200',
    name: 'HW200×200',
    shape: 'h',
    params: { h: 0.2, b: 0.2 },
  }
  libraries.register(sectionLibrary([broken]))
  workbench.open(blankDocument())

  assert.throws(() => workbench.importSection('gb-cn', 'HW200x200'), /必需参数缺失/u)
  assert.equal(workbench.document().frameSections.length, 0, '失败时不得留下半条定义')
})

test('未打开文档时导入显式失败', () => {
  const { workbench, libraries } = harness()
  libraries.register(mutableMaterialLibrary().library)

  assert.throws(() => workbench.importMaterial('gb-cn', 'C30'), /还没有打开文档/u)
})

/* ─────────────────────────── 撤销 / 事件 ─────────────────────────── */

test('导入可撤销：撤销后定义消失、id 计数器回到导入前', () => {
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
  assert.equal(workbench.document().nextId, 2)

  assert.equal(store.undo(), true)
  assert.equal(workbench.document().materials.length, 0, '导入是一次普通编辑，必须可撤销')
  assert.equal(workbench.document().nextId, 1, '撤销新建要把 id 计数器退回去')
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

  // 不 await：run() 同步跑到求解器返回 Promise，`#pending` 已置位。
  const running = workbench.run()
  try {
    assert.throws(
      () => workbench.importMaterial('gb-cn', 'C30'),
      /从材料库导入被拒绝：正在计算/u,
      '运行期间文档必须保持不变，导入不能插队',
    )
  } finally {
    if (release === undefined) throw new Error('夹具错误：求解器没有被调用')
    release()
  }
  await running
})
