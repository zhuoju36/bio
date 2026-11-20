import { CommandStack, DependencyGraph, newGuid } from '@zhuoju36/bio-core'
import { defineCommand } from '@zhuoju36/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  StructSpecializationRegistry,
  allocateEntityId,
  validateProjectDocument,
} from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisConfig,
  DocumentLoadCase,
  DocumentLoadCombination,
  Group,
  LoadFactor,
  LoadPattern,
  LoadPatternRef,
  MaterialDef,
  ProjectDocument,
  SectionDef,
} from '@zhuoju36/bio-struct-analysis'

import { DEFAULT_RULES, deriveAnalysisModel } from './derive.ts'
import type { DerivationResult, DerivationRules } from './derive.ts'
import { isProjectDocument } from './model.ts'
import type { StructMember, StructModel } from './model.ts'

/** 替换构件截面引用；`undefined` 表示清除该属性（而不是把键设为 undefined）。 */
function withSection(member: StructMember, sectionId: number | undefined): StructMember {
  const { sectionId: _omitted, ...rest } = member
  return sectionId === undefined ? rest : { ...rest, sectionId }
}

/** 替换构件材料引用；`undefined` 表示清除该属性。 */
function withMaterial(member: StructMember, materialId: number | undefined): StructMember {
  const { materialId: _omitted, ...rest } = member
  return materialId === undefined ? rest : { ...rest, materialId }
}

/** 依赖图中的结点名约定。 */
export const NODES = {
  /** 构件状态：`member:<id>` */
  member: (id: number): string => `member:${id}`,
  /** 派生的分析单元：`element:<id>` */
  element: (id: number): string => `element:${id}`,
  /** 求解结果 */
  result: 'result',
} as const

/**
 * 新建工程模型时的分析设置默认值。
 *
 * 这些默认值一旦随文档存盘就是**输入的一部分**（离散化直接进 `inputHash`），
 * 所以不能藏在派生/求解代码里；这里只给一个保守的起点，由界面或特化改写。
 */
const DEFAULT_ANALYSIS_CONFIG: AnalysisConfig = {
  type: 'linear',
  discretization: { segmentsPerMember: 1 },
  assumptions: {
    rigidDiaphragm: false,
    planeSection: true,
    slabInplaneStiffness: false,
  },
}

/** 顶层集合字段（F1 的最小可开性检查与 `maxEntityId` 共用）。 */
const DOCUMENT_COLLECTIONS = [
  'members',
  'sections',
  'materials',
  'groups',
  'supports',
  'patterns',
  'loadCases',
  'loadCombinations',
] as const

/** 安全地把未知值写成可读文本：`String`/`JSON.stringify` 对畸形对象都可能抛。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'string') return JSON.stringify(value)
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON：退回类型名。
  }
  return `<${typeof value}>`
}

/** 普通对象守卫（排除 `null` 与数组）——用于文档根。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 读取一个顶层集合；缺字段/类型不对时**抛可操作错误**。
 *
 * 这是 `maxEntityId` / `normalizeDocument` / 派生共同的前置守卫：
 * 对 `{ members: null }` 这类输入直接 `for...of` 会抛原生 TypeError，
 * 用户看不到"哪个字段坏了"。
 */
function requireCollection<T = unknown>(value: unknown, path: string): readonly T[] {
  if (!Array.isArray(value)) {
    throw new Error(
      `document-malformed: 文档字段 ${path} 必须是数组（实际 ${describeValue(value)}）；` +
        '请修正文档结构后再打开或派生。',
    )
  }
  return value as readonly T[]
}

/**
 * 打开文档前的**最小可开性**检查（不做业务校验）。
 *
 * 只回答"这份数据像不像我们支持的文档"：
 *  - 根必须是对象；
 *  - `formatVersion` 必须是本程序支持的版本（不支持就显式拒绝，不猜着读）；
 *  - `units` 必须是 SI（把 mm 文档按 SI 算会静默差 1000 倍）；
 *  - 八个顶层集合必须都是数组。
 *
 * 业务自洽（重复 id、悬空引用、`nextId` 水位）由 `validateProjectDocument` 负责，
 * 两者错误码/文案风格一致。**本函数只抛错，不返回报告**——打开路径需要"要么开、
 * 要么给出为什么"。
 */
export function assertOpenable(document: unknown): asserts document is ProjectDocument {
  if (!isRecord(document)) {
    throw new Error(
      `document-malformed: 文档根必须是对象（实际 ${describeValue(document)}）；` +
        '无法解释这份数据，已拒绝打开。',
    )
  }
  if (document['formatVersion'] !== FORMAT_VERSION) {
    throw new Error(
      `format-version-unsupported: 文档格式版本 ${describeValue(document['formatVersion'])} 不受支持` +
        `（本程序支持 ${FORMAT_VERSION}）；已拒绝打开，避免按错误结构读取数据后仍然算出结果。` +
        '请升级程序，或先用对应版本导出为受支持格式。',
    )
  }
  if (document['units'] !== 'SI') {
    throw new Error(
      `units-unsupported: 文档单位制为 ${describeValue(document['units'])}，文档层只接受 SI（米 / N / Pa）；` +
        '混用单位不会报错，只会让刚度与荷载差若干个数量级。已拒绝打开，请先换算或迁移。',
    )
  }
  for (const field of DOCUMENT_COLLECTIONS) {
    if (!Array.isArray(document[field])) {
      throw new Error(
        `document-malformed: 文档字段 ${field} 必须是数组（实际 ${describeValue(document[field])}）；` +
          '已拒绝打开，请修正文档结构。',
      )
    }
  }
}

/**
 * 打开前的**业务自洽**检查：任何 `error` 级问题都拒绝打开。
 *
 * `warning`（缺特化插件、旧约定版本）**不**阻止打开——ADR-0017 §五 要求缺插件时
 * 降级显示而不是打不开；`group-kind-unknown` 就是 warning。
 *
 * 将来"只读打开坏文档"走独立入口（见 `StructModelStore.from` 的 JSDoc），
 * 不要在这里放宽。
 */
function assertConsistent(document: ProjectDocument): void {
  const report = validateProjectDocument(document, {
    specializations: new StructSpecializationRegistry(),
  })
  const errors = report.issues.filter((issue) => issue.severity === 'error')
  if (errors.length === 0) return
  throw new Error(
    `文档不可自洽，拒绝打开（${errors.length} 项 error）：\n` +
      errors.map((issue) => `- ${issue.code}: ${issue.message}`).join('\n'),
  )
}

/** 文档中已发出的最大实体 id（跨全部实体类型；没有实体时为 0）。 */
function maxEntityId(model: StructModel): number {
  let max = 0
  const collections = [
    requireCollection(model.members, 'members'),
    model.sections === undefined
      ? []
      : requireCollection(model.sections, 'sections'),
    model.materials === undefined
      ? []
      : requireCollection(model.materials, 'materials'),
    model.groups === undefined ? [] : requireCollection(model.groups, 'groups'),
    model.supports === undefined ? [] : requireCollection(model.supports, 'supports'),
    model.patterns === undefined ? [] : requireCollection(model.patterns, 'patterns'),
    model.loadCases === undefined
      ? []
      : requireCollection(model.loadCases, 'loadCases'),
    model.loadCombinations === undefined
      ? []
      : requireCollection(model.loadCombinations, 'loadCombinations'),
  ] as readonly (readonly { readonly id: number }[])[]
  for (const collection of collections) {
    for (const entity of collection) {
      if (Number.isInteger(entity.id) && entity.id > max) max = entity.id
    }
  }
  return max
}

/**
 * 把"新建"用的最小模型补齐成完整文档。
 *
 * `from(doc)` 打开已有文档时**不走这里**：完整文档必须原样保留
 * （`nextId`、`guid`、约定版本都是它的一部分），否则往返就不再稳定。
 */
function normalizeDocument(model: StructModel): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: model.guid ?? newGuid(),
    name: model.name,
    units: 'SI',
    conventions: model.conventions ?? CONVENTIONS,
    specializations: model.specializations ?? [],
    codes: model.codes ?? [],
    // 新建时把高水位顶到"现有最大 id + 1"，避免第一次分配就撞上已有实体。
    nextId: model.nextId ?? maxEntityId(model) + 1,
    members: requireCollection(model.members, 'members'),
    sections: model.sections === undefined ? [] : requireCollection(model.sections, 'sections'),
    materials:
      model.materials === undefined ? [] : requireCollection(model.materials, 'materials'),
    groups: model.groups === undefined ? [] : requireCollection(model.groups, 'groups'),
    supports: model.supports === undefined ? [] : requireCollection(model.supports, 'supports'),
    patterns: model.patterns === undefined ? [] : requireCollection(model.patterns, 'patterns'),
    loadCases:
      model.loadCases === undefined ? [] : requireCollection(model.loadCases, 'loadCases'),
    loadCombinations:
      model.loadCombinations === undefined
        ? []
        : requireCollection(model.loadCombinations, 'loadCombinations'),
    analysisConfig: model.analysisConfig ?? DEFAULT_ANALYSIS_CONFIG,
  }
}

/** 按 id 替换数组里的一个实体；顺序保持不变。 */
function replaceById<T extends { readonly id: number }>(
  entities: readonly T[],
  entity: T,
): readonly T[] {
  return entities.map((candidate) => (candidate.id === entity.id ? entity : candidate))
}

/** 按 id 删除数组里的一个实体。 */
function removeById<T extends { readonly id: number }>(
  entities: readonly T[],
  id: number,
): readonly T[] {
  return entities.filter((candidate) => candidate.id !== id)
}

/** 按 id 查找实体。 */
function findBy<T extends { readonly id: number }>(
  entities: readonly T[],
  id: number,
): T | undefined {
  return entities.find((candidate) => candidate.id === id)
}

/**
 * 结构模型仓库。
 *
 * 持有三样东西：
 *  1. **工程模型**（完整 `ProjectDocument`）——资产，长期维护；
 *  2. **纵向依赖图**——"改什么会让什么失效"；
 *  3. **撤销栈**——操作可回滚。
 *
 * 后两者用核心提供的**通用机制**（`DependencyGraph` / `CommandStack`），
 * 而"什么依赖什么""命令是什么"由本包（结构专业）定义。
 * 这正是 [ADR-0006](../../../docs/adr/0006-vertical-recompute-horizontal-reconciliation.md)
 * 的"机制归核心、语义归专业"。
 *
 * ## 文档是唯一真相
 *
 * 仓库内部只保存一份 `ProjectDocument`；构件、截面、材料、分组、
 * 荷载样式/工况/组合、`nextId` 都从它读、往它写。派生结果（IR）与求解结果**不进文档**（ADR-0017 §一）：
 * 结果过期后仍然"看起来有效"是工程软件里最危险的一类静默错误。
 *
 * 注意依赖图是**纵向**的（同专业内部）：改一根梁的截面，
 * 只让这根梁派生的单元与整体结果失效，与别的专业无关。
 */
export class StructModelStore {
  readonly name: string
  readonly rules: DerivationRules
  /** 纵向依赖图。 */
  readonly graph = new DependencyGraph<string>()
  /** 撤销栈。 */
  readonly commands = new CommandStack()

  #doc: ProjectDocument
  #derived: DerivationResult | undefined
  /** 已登记的依赖图边，重建前要先按它解除（`DependencyGraph` 没有 clear-edges）。 */
  #graphEdges: (readonly [id: string, dependency: string])[] = []

  constructor(model: StructModel, rules: DerivationRules = DEFAULT_RULES) {
    // `StructModel` 是类型层的承诺；运行时的入口仍可能来自手改 JSON / 插件。
    // 先挡掉 `null` 与标量，避免在 `model.members` 上抛原生 TypeError。
    if (!isRecord(model)) {
      throw new Error(
        `document-malformed: 工程模型必须是对象（实际 ${describeValue(model)}）；` +
          '请传入 { name, members, … } 形式的文档或最小模型。',
      )
    }
    this.#doc = isProjectDocument(model) ? model : normalizeDocument(model)
    this.name = this.#doc.name
    this.rules = rules
    // 构造时尝试派生一次，让依赖图立刻可用。
    // 若文档当前不可派生（例如引用不完整），依赖图**保持零边**，但这不是永久状态：
    // `derive()` 成功后会先清边再重建（见 `#rebuildGraph`），
    // 所以修好引用后，下一次成功派生就会恢复 `member → element → result` 的失效链。
    try {
      this.derive()
    } catch {
      // 失败原因保留给显式调用 `derive()` 时的同一条错误；不要在构造器里吞掉提示。
    }
  }

  /**
   * 打开一份已有文档。
   *
   * 打开前做两道检查（错误码/文案与 `validateProjectDocument` 一致）：
   *  1. `assertOpenable`：对象根、`formatVersion`、`units: 'SI'`、顶层集合是数组；
   *  2. `validateProjectDocument`：**任何 `error` 级问题都拒绝打开**（重复 id、
   *     悬空引用、`nextId` 水位过小…）。`warning` 不挡——缺特化插件、旧约定版本
   *     仍应能只读查看（ADR-0017 §五）。
   *
   * 与构造函数不同：**不做任何补齐**。文档里的 `guid`、`conventions`、
   * `nextId` 原样保留，`from(snapshot(store))` 才能稳定往返。
   *
   * **拒绝不可自洽的文档**；将来需要展示降级文档时另开
   * `openReadOnly()`（ADR-0017 §五 的"只读打开"），不要放宽本入口。
   *
   * @throws 文档不可开或存在 error 级问题时抛出，消息列出全部 error 的 code + message。
   */
  static from(document: unknown, rules: DerivationRules = DEFAULT_RULES): StructModelStore {
    assertOpenable(document)
    assertConsistent(document)
    return new StructModelStore(document, rules)
  }

  /**
   * 当前文档的快照（**浅拷贝**）。
   *
   * **只含文档层**：没有 IR、没有求解结果、没有派生缓存。
   * 调用方可以把它直接存盘；再 `StructModelStore.from(snapshot)` 打开应得到等价模型。
   *
   * ⚠️ 返回的是新对象，但里面的数组与实体对象仍与仓库共享：
   * 调用方**不得修改**返回对象或其嵌套值（文档层按不可变数据处理）。
   * 需要独立副本时自行 `structuredClone` / JSON 往返。
   */
  snapshot(): ProjectDocument {
    return { ...this.#doc }
  }

  /** 全部构件。 */
  members(): readonly StructMember[] {
    return this.#doc.members
  }

  /** 按 id 取构件（`get` 是既有调用点的名字，保留）。 */
  get(id: number): StructMember | undefined {
    return findBy(this.#doc.members, id)
  }

  /** 全部截面定义。 */
  sections(): readonly SectionDef[] {
    return this.#doc.sections
  }

  /** 按 id 取截面定义。 */
  getSection(id: number): SectionDef | undefined {
    return findBy(this.#doc.sections, id)
  }

  /** 全部材料定义。 */
  materials(): readonly MaterialDef[] {
    return this.#doc.materials
  }

  /** 按 id 取材料定义。 */
  getMaterial(id: number): MaterialDef | undefined {
    return findBy(this.#doc.materials, id)
  }

  /** 全部分组。 */
  groups(): readonly Group[] {
    return this.#doc.groups
  }

  /** 按 id 取分组。 */
  getGroup(id: number): Group | undefined {
    return findBy(this.#doc.groups, id)
  }

  /** 全部荷载样式（`样式 → 工况 → 组合` 的第一级）。 */
  patterns(): readonly LoadPattern[] {
    return this.#doc.patterns
  }

  /** 按 id 取荷载样式。 */
  getPattern(id: number): LoadPattern | undefined {
    return findBy(this.#doc.patterns, id)
  }

  /** 全部荷载工况（只引用样式，不持有荷载）。 */
  cases(): readonly DocumentLoadCase[] {
    return this.#doc.loadCases
  }

  /** 按 id 取荷载工况。 */
  getCase(id: number): DocumentLoadCase | undefined {
    return findBy(this.#doc.loadCases, id)
  }

  /** 全部荷载组合。 */
  combinations(): readonly DocumentLoadCombination[] {
    return this.#doc.loadCombinations
  }

  /** 按 id 取荷载组合。 */
  getCombination(id: number): DocumentLoadCombination | undefined {
    return findBy(this.#doc.loadCombinations, id)
  }

  /**
   * 修改构件截面引用——**可撤销**。
   *
   * 修改后立即标记该构件失效；受影响集合由依赖图算出。
   * 引用悬空时显式失败：文档校验能查出来，不该等到派生才炸。
   */
  setSection(id: number, sectionId: number | undefined): void {
    const member = this.get(id)
    if (!member) throw new Error(`未知构件: ${id}`)
    if (sectionId !== undefined && this.getSection(sectionId) === undefined) {
      throw new Error(
        `构件 ${id} 不能引用不存在的截面 ${sectionId}：请先创建该截面定义，或改引用到已有截面。`,
      )
    }
    const previous = member.sectionId
    if (previous === sectionId) return

    this.commands.run(
      defineCommand(`改构件 ${id} 截面`, () => {
        this.#replaceMember(withSection(member, sectionId))
        this.invalidateMember(id)
        return () => {
          this.#replaceMember(withSection(member, previous))
          this.invalidateMember(id)
        }
      }),
    )
  }

  /** 修改构件材料引用——可撤销；引用悬空时显式失败。 */
  setMaterial(id: number, materialId: number | undefined): void {
    const member = this.get(id)
    if (!member) throw new Error(`未知构件: ${id}`)
    if (materialId !== undefined && this.getMaterial(materialId) === undefined) {
      throw new Error(
        `构件 ${id} 不能引用不存在的材料 ${materialId}：请先创建该材料定义，或改引用到已有材料。`,
      )
    }
    const previous = member.materialId
    if (previous === materialId) return

    this.commands.run(
      defineCommand(`改构件 ${id} 材料`, () => {
        this.#replaceMember(withMaterial(member, materialId))
        this.invalidateMember(id)
        return () => {
          this.#replaceMember(withMaterial(member, previous))
          this.invalidateMember(id)
        }
      }),
    )
  }

  /* ─────────────────────────── 截面定义 CRUD ─────────────────────────── */

  /**
   * 新建截面定义，返回分配到的 id。
   *
   * id 走契约包的 `allocateEntityId`（单一 `nextId` 高水位），删除不回退；
   * 一次调用 = 一个撤销步。
   */
  addSection(definition: Omit<SectionDef, 'id'>): number {
    this.#assertNextIdFresh()
    let createdId = 0
    this.commands.run(
      defineCommand(`新建截面 ${definition.name}`, () => {
        const before = this.#doc
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const section: SectionDef = { ...definition, id: allocation.id }
        this.#doc = {
          ...before,
          nextId: allocation.nextId,
          sections: [...before.sections, section],
        }
        return () => {
          // 撤销"新建"要把计数器也退回去：否则重做会换一个 id，
          // 而撤销栈里其它命令引用的仍是旧 id。注意这与"删除实体不回退"不同——
          // 那条说的是显式删除，撤销一次创建本身应当恢复创建前的状态。
          this.#doc = {
            ...this.#doc,
            nextId: before.nextId,
            sections: removeById(this.#doc.sections, allocation.id),
          }
        }
      }),
    )
    return createdId
  }

  /** 整体替换一个截面定义——可撤销；引用了它的构件会失效。 */
  updateSection(id: number, definition: Omit<SectionDef, 'id'>): void {
    const previous = this.getSection(id)
    if (!previous) throw new Error(`未知截面: ${id}`)
    const next: SectionDef = { ...definition, id }

    this.commands.run(
      defineCommand(`改截面 ${id}`, () => {
        this.#doc = { ...this.#doc, sections: replaceById(this.#doc.sections, next) }
        this.#invalidateSectionUsers(id)
        return () => {
          this.#doc = { ...this.#doc, sections: replaceById(this.#doc.sections, previous) }
          this.#invalidateSectionUsers(id)
        }
      }),
    )
  }

  /**
   * 删除截面定义——可撤销。
   *
   * **仍被构件引用时拒绝删除**，而不是级联清空引用：级联会让二十根梁悄悄
   * 变成"没有截面"，下一次显式派生才炸，而报告里看不出是谁删的。
   * 错误信息列出引用它的构件，用户先改引用再删。
   */
  removeSection(id: number): void {
    const section = this.getSection(id)
    if (!section) throw new Error(`未知截面: ${id}`)
    const references = this.#doc.members.filter((member) => member.sectionId === id)
    if (references.length > 0) {
      const names = references.map((member) => `${member.id}（${member.name ?? member.kind}）`).join('、')
      throw new Error(
        `截面 ${section.name}（id ${id}）仍被 ${references.length} 个构件引用：${names}。` +
          '请先把这些构件的 sectionId 改到别的截面或清除，再删除该截面定义。',
      )
    }
    const before = this.#doc.sections

    this.commands.run(
      defineCommand(`删截面 ${id}`, () => {
        this.#doc = { ...this.#doc, sections: removeById(this.#doc.sections, id) }
        return () => {
          this.#doc = { ...this.#doc, sections: before }
        }
      }),
    )
  }

  /* ─────────────────────────── 材料定义 CRUD ─────────────────────────── */

  /** 新建材料定义，返回分配到的 id。 */
  addMaterial(definition: Omit<MaterialDef, 'id'>): number {
    this.#assertNextIdFresh()
    let createdId = 0
    this.commands.run(
      defineCommand(`新建材料 ${definition.name}`, () => {
        const before = this.#doc
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const material: MaterialDef = { ...definition, id: allocation.id }
        this.#doc = {
          ...before,
          nextId: allocation.nextId,
          materials: [...before.materials, material],
        }
        return () => {
          this.#doc = {
            ...this.#doc,
            nextId: before.nextId,
            materials: removeById(this.#doc.materials, allocation.id),
          }
        }
      }),
    )
    return createdId
  }

  /** 整体替换一个材料定义——可撤销；引用了它的构件会失效。 */
  updateMaterial(id: number, definition: Omit<MaterialDef, 'id'>): void {
    const previous = this.getMaterial(id)
    if (!previous) throw new Error(`未知材料: ${id}`)
    const next: MaterialDef = { ...definition, id }

    this.commands.run(
      defineCommand(`改材料 ${id}`, () => {
        this.#doc = { ...this.#doc, materials: replaceById(this.#doc.materials, next) }
        this.#invalidateMaterialUsers(id)
        return () => {
          this.#doc = { ...this.#doc, materials: replaceById(this.#doc.materials, previous) }
          this.#invalidateMaterialUsers(id)
        }
      }),
    )
  }

  /** 删除材料定义——可撤销；仍被构件引用时拒绝删除（理由同 `removeSection`）。 */
  removeMaterial(id: number): void {
    const material = this.getMaterial(id)
    if (!material) throw new Error(`未知材料: ${id}`)
    const references = this.#doc.members.filter((member) => member.materialId === id)
    if (references.length > 0) {
      const names = references.map((member) => `${member.id}（${member.name ?? member.kind}）`).join('、')
      throw new Error(
        `材料 ${material.name}（id ${id}）仍被 ${references.length} 个构件引用：${names}。` +
          '请先把这些构件的 materialId 改到别的材料或清除，再删除该材料定义。',
      )
    }
    const before = this.#doc.materials

    this.commands.run(
      defineCommand(`删材料 ${id}`, () => {
        this.#doc = { ...this.#doc, materials: removeById(this.#doc.materials, id) }
        return () => {
          this.#doc = { ...this.#doc, materials: before }
        }
      }),
    )
  }

  /* ─────────────────────────── 分组 CRUD ─────────────────────────── */

  /** 新建分组，返回分配到的 id；父分组必须已存在。 */
  addGroup(definition: Omit<Group, 'id'>): number {
    this.#assertParentExists(definition.parentId)
    this.#assertNextIdFresh()
    let createdId = 0
    this.commands.run(
      defineCommand(`新建分组 ${definition.name}`, () => {
        const before = this.#doc
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const group: Group = { ...definition, id: allocation.id }
        this.#doc = {
          ...before,
          nextId: allocation.nextId,
          groups: [...before.groups, group],
        }
        return () => {
          this.#doc = {
            ...this.#doc,
            nextId: before.nextId,
            groups: removeById(this.#doc.groups, allocation.id),
          }
        }
      }),
    )
    return createdId
  }

  /** 整体替换一个分组——可撤销；父引用悬空或成环时显式失败。 */
  updateGroup(id: number, definition: Omit<Group, 'id'>): void {
    const previous = this.getGroup(id)
    if (!previous) throw new Error(`未知分组: ${id}`)
    this.#assertParentExists(definition.parentId)
    if (definition.parentId === id) {
      throw new Error(`分组 ${id}（${definition.name}）不能把自己设为父分组；模型树会成环。`)
    }
    this.#assertNoCycle(id, definition.parentId)
    const next: Group = { ...definition, id }

    this.commands.run(
      defineCommand(`改分组 ${id}`, () => {
        this.#doc = { ...this.#doc, groups: replaceById(this.#doc.groups, next) }
        return () => {
          this.#doc = { ...this.#doc, groups: replaceById(this.#doc.groups, previous) }
        }
      }),
    )
  }

  /**
   * 删除分组——可撤销。
   *
   * 仍有子分组时拒绝删除：级联删除会把一整棵子树悄悄从模型树里抹掉，
   * 用户只会看到"楼层少了"却查不到是谁删的。先移走或删掉子分组再删父级。
   */
  removeGroup(id: number): void {
    const group = this.getGroup(id)
    if (!group) throw new Error(`未知分组: ${id}`)
    const children = this.#doc.groups.filter((candidate) => candidate.parentId === id)
    if (children.length > 0) {
      const names = children.map((child) => `${child.id}（${child.name}）`).join('、')
      throw new Error(
        `分组 ${group.name}（id ${id}）仍有子分组：${names}。` +
          '请先删除或把子分组的 parentId 改到别处，再删除该分组。',
      )
    }
    const before = this.#doc.groups

    this.commands.run(
      defineCommand(`删分组 ${id}`, () => {
        this.#doc = { ...this.#doc, groups: removeById(this.#doc.groups, id) }
        return () => {
          this.#doc = { ...this.#doc, groups: before }
        }
      }),
    )
  }

  /* ─────────────────────────── 荷载样式 CRUD ─────────────────────────── */

  /**
   * 新建荷载样式，返回分配到的 id。
   *
   * 样式是**可复用**的：新建本身不改变任何工况；要让它参与计算，
   * 需要再用 `addCase` / `updateCase` 在某条工况里引用它。
   */
  addPattern(definition: Omit<LoadPattern, 'id'>): number {
    this.#assertPatternDefinition(definition)
    this.#assertNextIdFresh()
    let createdId = 0
    this.commands.run(
      defineCommand(`新建荷载样式 ${definition.name}`, () => {
        const before = this.#doc
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const pattern: LoadPattern = { ...definition, id: allocation.id }
        this.#doc = {
          ...before,
          nextId: allocation.nextId,
          patterns: [...before.patterns, pattern],
        }
        this.#invalidateResult()
        return () => {
          this.#doc = {
            ...this.#doc,
            nextId: before.nextId,
            patterns: removeById(this.#doc.patterns, allocation.id),
          }
          this.#invalidateResult()
        }
      }),
    )
    return createdId
  }

  /** 整体替换一个荷载样式——可撤销；引用它的工况会一起受到新的荷载。 */
  updatePattern(id: number, definition: Omit<LoadPattern, 'id'>): void {
    const previous = this.getPattern(id)
    if (!previous) throw new Error(`未知荷载样式: ${id}`)
    this.#assertPatternDefinition(definition)
    const next: LoadPattern = { ...definition, id }

    this.commands.run(
      defineCommand(`改荷载样式 ${id}`, () => {
        this.#doc = { ...this.#doc, patterns: replaceById(this.#doc.patterns, next) }
        this.#invalidateResult()
        return () => {
          this.#doc = { ...this.#doc, patterns: replaceById(this.#doc.patterns, previous) }
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 删除荷载样式——可撤销。
   *
   * **仍被工况引用时拒绝删除**并列出这些工况：级联删掉引用会让工况悄悄少一组
   * 荷载，算出来的结果偏小却没有任何提示；列出来由用户先改引用再删。
   */
  removePattern(id: number): void {
    const pattern = this.getPattern(id)
    if (!pattern) throw new Error(`未知荷载样式: ${id}`)
    const references = this.#doc.loadCases.filter((loadCase) =>
      loadCase.patterns.some((ref) => ref.patternId === id),
    )
    if (references.length > 0) {
      const names = references
        .map((loadCase) => `${loadCase.id}（${loadCase.name}）`)
        .join('、')
      throw new Error(
        `荷载样式 ${pattern.name}（id ${id}）仍被 ${references.length} 个荷载工况引用：${names}。` +
          '请先把这些工况的 patterns 改到别的样式或删除该引用，再删除这个样式。',
      )
    }
    const before = this.#doc.patterns

    this.commands.run(
      defineCommand(`删荷载样式 ${id}`, () => {
        this.#doc = { ...this.#doc, patterns: removeById(this.#doc.patterns, id) }
        this.#invalidateResult()
        return () => {
          this.#doc = { ...this.#doc, patterns: before }
          this.#invalidateResult()
        }
      }),
    )
  }

  /* ─────────────────────────── 荷载工况 CRUD ─────────────────────────── */

  /**
   * 新建荷载工况，返回分配到的 id。
   *
   * 工况**必须引用至少一个样式**，且同一样式只能出现一次（重复会被静默相加）：
   * 这两条与校验器同口径，在编辑入口就拦下，用户不必等"运行分析"才看到问题。
   */
  addCase(definition: Omit<DocumentLoadCase, 'id'>): number {
    this.#assertPatternRefs(definition.patterns)
    this.#assertNextIdFresh()
    let createdId = 0
    this.commands.run(
      defineCommand(`新建荷载工况 ${definition.name}`, () => {
        const before = this.#doc
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const loadCase: DocumentLoadCase = { ...definition, id: allocation.id }
        this.#doc = {
          ...before,
          nextId: allocation.nextId,
          loadCases: [...before.loadCases, loadCase],
        }
        this.#invalidateResult()
        return () => {
          this.#doc = {
            ...this.#doc,
            nextId: before.nextId,
            loadCases: removeById(this.#doc.loadCases, allocation.id),
          }
          this.#invalidateResult()
        }
      }),
    )
    return createdId
  }

  /** 整体替换一个荷载工况——可撤销；样式引用非法时显式失败。 */
  updateCase(id: number, definition: Omit<DocumentLoadCase, 'id'>): void {
    const previous = this.getCase(id)
    if (!previous) throw new Error(`未知荷载工况: ${id}`)
    this.#assertPatternRefs(definition.patterns)
    const next: DocumentLoadCase = { ...definition, id }

    this.commands.run(
      defineCommand(`改荷载工况 ${id}`, () => {
        this.#doc = { ...this.#doc, loadCases: replaceById(this.#doc.loadCases, next) }
        this.#invalidateResult()
        return () => {
          this.#doc = { ...this.#doc, loadCases: replaceById(this.#doc.loadCases, previous) }
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 删除荷载工况——可撤销。
   *
   * **仍被组合引用时拒绝删除**并列出这些组合：组合按 `caseId` 绑定工况，
   * 级联清理会让组合悄悄少一项分项，结果偏小却没有提示。
   */
  removeCase(id: number): void {
    const loadCase = this.getCase(id)
    if (!loadCase) throw new Error(`未知荷载工况: ${id}`)
    const references = this.#doc.loadCombinations.filter((combination) =>
      combination.factors.some((factor) => factor.caseId === id),
    )
    if (references.length > 0) {
      const names = references
        .map((combination) => `${combination.id}（${combination.name}）`)
        .join('、')
      throw new Error(
        `荷载工况 ${loadCase.name}（id ${id}）仍被 ${references.length} 个荷载组合引用：${names}。` +
          '请先把这些组合的 factors 改到别的工况或删除该项，再删除这个工况。',
      )
    }
    const before = this.#doc.loadCases

    this.commands.run(
      defineCommand(`删荷载工况 ${id}`, () => {
        this.#doc = { ...this.#doc, loadCases: removeById(this.#doc.loadCases, id) }
        this.#invalidateResult()
        return () => {
          this.#doc = { ...this.#doc, loadCases: before }
          this.#invalidateResult()
        }
      }),
    )
  }

  /* ─────────────────────────── 荷载组合 CRUD ─────────────────────────── */

  /** 新建荷载组合，返回分配到的 id；工况引用与系数先校验再入栈。 */
  addCombination(definition: Omit<DocumentLoadCombination, 'id'>): number {
    this.#assertCombinationFactors(definition.factors)
    this.#assertNextIdFresh()
    let createdId = 0
    this.commands.run(
      defineCommand(`新建荷载组合 ${definition.name}`, () => {
        const before = this.#doc
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const combination: DocumentLoadCombination = { ...definition, id: allocation.id }
        this.#doc = {
          ...before,
          nextId: allocation.nextId,
          loadCombinations: [...before.loadCombinations, combination],
        }
        this.#invalidateResult()
        return () => {
          this.#doc = {
            ...this.#doc,
            nextId: before.nextId,
            loadCombinations: removeById(this.#doc.loadCombinations, allocation.id),
          }
          this.#invalidateResult()
        }
      }),
    )
    return createdId
  }

  /** 整体替换一个荷载组合——可撤销；工况引用非法时显式失败。 */
  updateCombination(id: number, definition: Omit<DocumentLoadCombination, 'id'>): void {
    const previous = this.getCombination(id)
    if (!previous) throw new Error(`未知荷载组合: ${id}`)
    this.#assertCombinationFactors(definition.factors)
    const next: DocumentLoadCombination = { ...definition, id }

    this.commands.run(
      defineCommand(`改荷载组合 ${id}`, () => {
        this.#doc = {
          ...this.#doc,
          loadCombinations: replaceById(this.#doc.loadCombinations, next),
        }
        this.#invalidateResult()
        return () => {
          this.#doc = {
            ...this.#doc,
            loadCombinations: replaceById(this.#doc.loadCombinations, previous),
          }
          this.#invalidateResult()
        }
      }),
    )
  }

  /** 删除荷载组合——可撤销；没有别的实体引用组合，因此无删除守卫。 */
  removeCombination(id: number): void {
    const combination = this.getCombination(id)
    if (!combination) throw new Error(`未知荷载组合: ${id}`)
    const before = this.#doc.loadCombinations

    this.commands.run(
      defineCommand(`删荷载组合 ${id}`, () => {
        this.#doc = {
          ...this.#doc,
          loadCombinations: removeById(this.#doc.loadCombinations, id),
        }
        this.#invalidateResult()
        return () => {
          this.#doc = { ...this.#doc, loadCombinations: before }
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 派生分析模型。
   *
   * 派生是**纯计算**：不改文档状态，随时可重新生成。
   * 成功后**重建依赖图**（先清旧边再建新边）：这样"构造时派生失败 → 修好引用 →
   * 重新派生"也能恢复 `member → element → result` 的失效链，而不是永久零边。
   */
  derive(): DerivationResult {
    const result = deriveAnalysisModel(this.#doc, this.rules)
    this.#derived = result
    this.#rebuildGraph(result)
    return result
  }

  /** 上次派生的结果（未派生过则为 undefined）。**不进入文档快照。** */
  get derived(): DerivationResult | undefined {
    return this.#derived
  }

  /** 标记构件失效。 */
  invalidateMember(id: number): void {
    this.graph.invalidate(NODES.member(id))
  }

  /**
   * 受影响的量（拓扑序，依赖在前）。
   *
   * 改一根梁的截面 → `['member:5', 'element:3', 'result']`。
   */
  affected(): readonly string[] {
    return this.graph.affected()
  }

  /** 清除失效标记（重算完成后调用）。 */
  clearInvalidation(): void {
    this.graph.clearInvalidation()
  }

  /** 撤销最近一次操作。 */
  undo(): boolean {
    return this.commands.undo()
  }

  /** 重做最近一次被撤销的操作。 */
  redo(): boolean {
    return this.commands.redo()
  }

  /** 用新构件替换同 id 构件（保持数组顺序，便于快照 diff）。 */
  #replaceMember(member: StructMember): void {
    this.#doc = { ...this.#doc, members: replaceById(this.#doc.members, member) }
  }

  /** 引用了某截面的构件全部失效。 */
  #invalidateSectionUsers(sectionId: number): void {
    for (const member of this.#doc.members) {
      if (member.sectionId === sectionId) this.invalidateMember(member.id)
    }
  }

  /** 引用了某材料的构件全部失效。 */
  #invalidateMaterialUsers(materialId: number): void {
    for (const member of this.#doc.members) {
      if (member.materialId === materialId) this.invalidateMember(member.id)
    }
  }

  /**
   * 荷载层的编辑一律让**结果**失效。
   *
   * 分析对工况/样式/组合的依赖不经过 `member → element` 那条链（它们不是构件），
   * 所以不能靠 `invalidateMember` 传递到这里；显式标记结果失效，
   * 比"漏标一次、结果过期却仍显示有效"安全。
   */
  #invalidateResult(): void {
    this.graph.invalidate(NODES.result)
  }

  /**
   * 样式定义的入口守卫：与校验器同口径，在编辑入口就拦下非法定义。
   *
   * `name` 必须非空、`selfWeightMultiplier` 缺省或有限且 ≥ 0。`kind` 未知**不拦**：
   * 校验器对它只报 warning（不影响派生），新版本写入的枚举不该让编辑失败。
   * 放在这里是为了让用户在下一次 `from()` 之前就看到问题，与 `addCase` 一致。
   */
  #assertPatternDefinition(definition: Omit<LoadPattern, 'id'>): void {
    const name = definition.name
    if (typeof name !== 'string' || name.length === 0) {
      throw new Error(
        `荷载样式缺少名字（name 必须是非空字符串，实际 ${String(name)}）：` +
          '名字用于在工况引用与报告里指认样式，请补一个可区分的名字。',
      )
    }
    const multiplier = definition.selfWeightMultiplier
    if (multiplier !== undefined && (!Number.isFinite(multiplier) || multiplier < 0)) {
      throw new Error(
        `荷载样式 ${name} 的自重系数 selfWeightMultiplier=${String(multiplier)} ` +
          '必须是有限且 ≥ 0 的数值：负值会让自重反向，NaN / Infinity 会让整条工况失去意义。' +
          '不施加自重请删除该字段或置 0。',
      )
    }
  }

  /** 工况的样式引用：非空、正整数、存在、系数有限且非零、同一工况不重复。 */
  #assertPatternRefs(refs: readonly LoadPatternRef[]): void {
    if (!Array.isArray(refs) || refs.length === 0) {
      throw new Error(
        '荷载工况必须至少引用一个荷载样式（patterns 不能为空）：' +
          '空工况算出来是零，却会以"已求解"的身份出现在结果里。',
      )
    }
    const seen = new Set<number>()
    for (const ref of refs) {
      if (
        typeof ref.patternId !== 'number' ||
        !Number.isInteger(ref.patternId) ||
        ref.patternId <= 0
      ) {
        throw new Error(
          `样式引用 patternId=${String(ref.patternId)} 不是正整数；请改成已有荷载样式的编号。`,
        )
      }
      if (this.getPattern(ref.patternId) === undefined) {
        throw new Error(
          `工况不能引用不存在的荷载样式 ${ref.patternId}：请先创建该样式，或改引用到已有样式。`,
        )
      }
      const factor = ref.factor ?? 1
      if (!Number.isFinite(factor)) {
        throw new Error(
          `样式 ${ref.patternId} 的参与系数 ${String(ref.factor)} 不是有限数值；` +
            'NaN / Infinity 会污染整条工况。',
        )
      }
      if (factor === 0) {
        throw new Error(
          `样式 ${ref.patternId} 的参与系数是 0：系数 0 等于不引用该样式，` +
            '它会在结果里静默消失。要排除该样式请删除这条引用。',
        )
      }
      if (seen.has(ref.patternId)) {
        throw new Error(
          `工况重复引用样式 ${ref.patternId}：同一批荷载会被静默相加，` +
            '请合并成一条引用（系数相加）或删掉多余的一条。',
        )
      }
      seen.add(ref.patternId)
    }
  }

  /** 组合的工况系数：非空、工况存在、系数有限、同一工况不重复。 */
  #assertCombinationFactors(factors: readonly LoadFactor[]): void {
    if (!Array.isArray(factors) || factors.length === 0) {
      throw new Error(
        '荷载组合必须至少有一个工况分项（factors 不能为空）：' +
          '空组合在求解时不会产出结果、会从结果里静默消失。',
      )
    }
    const seen = new Set<number>()
    for (const factor of factors) {
      if (this.getCase(factor.caseId) === undefined) {
        throw new Error(
          `荷载组合引用了不存在的荷载工况 ${String(factor.caseId)}：` +
            '请先创建该工况，或改引用到已有工况。',
        )
      }
      if (!Number.isFinite(factor.factor)) {
        throw new Error(
          `荷载组合对工况 ${factor.caseId} 的系数 ${String(factor.factor)} 不是有限数值；` +
            'NaN 会让整条组合结果失效。',
        )
      }
      if (seen.has(factor.caseId)) {
        throw new Error(
          `荷载组合对工况 ${factor.caseId} 重复给出系数：IR 的组合按工况名索引，` +
            '后一条会静默覆盖前一条。请只保留一条。',
        )
      }
      seen.add(factor.caseId)
    }
  }

  /** 父分组必须已存在（`undefined` 表示根分组）。 */
  #assertParentExists(parentId: number | undefined): void {
    if (parentId === undefined) return
    if (this.getGroup(parentId) === undefined) {
      throw new Error(
        `父分组 ${parentId} 不存在：请先创建父分组，或改用根分组（不设 parentId）。`,
      )
    }
  }

  /** 把 `id` 的父分组改为 `parentId` 后不得成环。 */
  #assertNoCycle(id: number, parentId: number | undefined): void {
    let current = parentId
    const seen = new Set<number>()
    while (current !== undefined) {
      if (current === id) {
        throw new Error(
          `把分组 ${id} 的父分组设为 ${parentId} 会形成环（沿父链又回到自己）；` +
            '分组层级必须是一棵树，请改到其它父分组。',
        )
      }
      if (seen.has(current)) return // 文档里已有环：校验器会报，编辑不再叠一层噪音
      seen.add(current)
      current = this.getGroup(current)?.parentId
    }
  }

  /** 重建依赖图的边（构件 → 单元 → 结果）；先解除上一轮登记的边。 */
  #rebuildGraph(derived: DerivationResult): void {
    for (const [id, dependency] of this.#graphEdges) {
      this.graph.undepend(id, dependency)
    }
    this.#graphEdges = []

    for (const [memberId, elementId] of derived.memberToElement) {
      this.graph.dependOn(NODES.element(elementId), NODES.member(memberId))
      this.graph.dependOn(NODES.result, NODES.element(elementId))
      this.#graphEdges.push(
        [NODES.element(elementId), NODES.member(memberId)],
        [NODES.result, NODES.element(elementId)],
      )
    }
  }

  /**
   * 发号前检查 `nextId` 高水位。
   *
   * 文档里的 `nextId` 若不大于现有最大 id，`allocateEntityId` 会发出已被占用的编号，
   * 新实体会**不可达**（按 id 查找先命中旧实体）。这里显式拒绝，并告诉用户改到多少。
   *
   * `from()` 已由校验器挡住这种文档；构造函数（新建路径）仍可能被显式传入坏水位，
   * 所以每次 `add*` 都再查一次。
   */
  #assertNextIdFresh(): void {
    const max = maxEntityId(this.#doc)
    const nextId = this.#doc.nextId
    if (!Number.isInteger(nextId) || nextId <= max) {
      throw new Error(
        `文档的 id 计数器 nextId=${String(nextId)} 不大于现有最大实体 id ${max}；` +
          `据此分配会发出已占用的编号，新实体会不可达。请把 nextId 提到 ${max + 1} 以上` +
          '（删除实体时不要回退这个计数器）。',
      )
    }
  }
}
