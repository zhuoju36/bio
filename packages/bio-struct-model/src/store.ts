import { CommandStack, DependencyGraph, newGuid } from '@zhuoju36/bio-core'
import { defineCommand } from '@zhuoju36/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  allocateEntityId,
} from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisConfig,
  Group,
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

/** 文档中已发出的最大实体 id（跨全部实体类型；没有实体时为 0）。 */
function maxEntityId(model: StructModel): number {
  let max = 0
  const collections: readonly (readonly { readonly id: number }[])[] = [
    model.members,
    model.sections ?? [],
    model.materials ?? [],
    model.groups ?? [],
    model.supports ?? [],
    model.loadCases ?? [],
    model.loadCombinations ?? [],
  ]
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
    members: model.members,
    sections: model.sections ?? [],
    materials: model.materials ?? [],
    groups: model.groups ?? [],
    supports: model.supports ?? [],
    loadCases: model.loadCases ?? [],
    loadCombinations: model.loadCombinations ?? [],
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
 * 仓库内部只保存一份 `ProjectDocument`；构件、截面、材料、分组、`nextId`
 * 都从它读、往它写。派生结果（IR）与求解结果**不进文档**（ADR-0017 §一）：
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

  constructor(model: StructModel, rules: DerivationRules = DEFAULT_RULES) {
    this.#doc = isProjectDocument(model) ? model : normalizeDocument(model)
    this.name = this.#doc.name
    this.rules = rules
    this.#rebuildGraph()
  }

  /**
   * 打开一份已有文档。
   *
   * 与构造函数不同：**不做任何补齐**。文档里的 `guid`、`conventions`、
   * `nextId` 原样保留，`from(snapshot(store))` 才能稳定往返。
   */
  static from(doc: ProjectDocument, rules: DerivationRules = DEFAULT_RULES): StructModelStore {
    return new StructModelStore(doc, rules)
  }

  /**
   * 当前文档的快照。
   *
   * **只含文档层**：没有 IR、没有求解结果、没有派生缓存。
   * 调用方可以把它直接存盘；再 `StructModelStore.from(snapshot)` 打开应得到等价模型。
   */
  snapshot(): ProjectDocument {
    return this.#doc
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

  /**
   * 派生分析模型。
   *
   * 派生是**纯计算**：不改状态，随时可重新生成。
   */
  derive(): DerivationResult {
    const result = deriveAnalysisModel(this.#doc, this.rules)
    this.#derived = result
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

  /** 重建依赖图的边（构件 → 单元 → 结果）。 */
  #rebuildGraph(): void {
    let derived: DerivationResult
    try {
      derived = this.derive()
    } catch {
      // 派生失败（例如含尚未支持的构件类型、或截面/材料引用不完整）时先不建边；
      // 真正的失败会在调用 derive() 时显式抛出。
      return
    }

    for (const [memberId, elementId] of derived.memberToElement) {
      this.graph.dependOn(NODES.element(elementId), NODES.member(memberId))
      this.graph.dependOn(NODES.result, NODES.element(elementId))
    }
  }
}
