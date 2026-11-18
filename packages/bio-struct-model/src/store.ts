import { CommandStack, DependencyGraph } from '@zhuoju36/bio-core'
import { defineCommand } from '@zhuoju36/bio-core'

import { DEFAULT_RULES, deriveAnalysisModel } from './derive.ts'
import type { DerivationResult, DerivationRules } from './derive.ts'
import type { StructMember, StructModel } from './model.ts'

/** 替换构件截面；`undefined` 表示清除该属性（而不是把键设为 undefined）。 */
function withSection(member: StructMember, section: string | undefined): StructMember {
  const { section: _omitted, ...rest } = member
  return section === undefined ? rest : { ...rest, section }
}

/** 替换构件材料；`undefined` 表示清除该属性。 */
function withMaterial(member: StructMember, material: string | undefined): StructMember {
  const { material: _omitted, ...rest } = member
  return material === undefined ? rest : { ...rest, material }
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
 * 结构模型仓库。
 *
 * 持有三样东西：
 *  1. **工程模型**（构件）——资产，长期维护；
 *  2. **纵向依赖图**——"改什么会让什么失效"；
 *  3. **撤销栈**——操作可回滚。
 *
 * 后两者用核心提供的**通用机制**（`DependencyGraph` / `CommandStack`），
 * 而"什么依赖什么""命令是什么"由本包（结构专业）定义。
 * 这正是 [ADR-0006](../../../docs/adr/0006-vertical-recompute-horizontal-reconciliation.md)
 * 的"机制归核心、语义归专业"。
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

  readonly #members = new Map<number, StructMember>()
  #derived: DerivationResult | undefined

  constructor(model: StructModel, rules: DerivationRules = DEFAULT_RULES) {
    this.name = model.name
    this.rules = rules
    for (const member of model.members) {
      this.#members.set(member.id, member)
    }
    this.#rebuildGraph()
  }

  /** 全部构件。 */
  members(): readonly StructMember[] {
    return [...this.#members.values()]
  }

  /** 按 id 取构件。 */
  get(id: number): StructMember | undefined {
    return this.#members.get(id)
  }

  /**
   * 修改构件截面——**可撤销**。
   *
   * 修改后立即标记该构件失效；受影响集合由依赖图算出。
   */
  setSection(id: number, section: string | undefined): void {
    const member = this.#members.get(id)
    if (!member) throw new Error(`未知构件: ${id}`)
    const previous = member.section
    if (previous === section) return

    this.commands.run(
      defineCommand(`改构件 ${id} 截面`, () => {
        this.#members.set(id, withSection(member, section))
        this.invalidateMember(id)
        return () => {
          this.#members.set(id, withSection(member, previous))
          this.invalidateMember(id)
        }
      }),
    )
  }

  /** 修改构件材料——可撤销。 */
  setMaterial(id: number, material: string | undefined): void {
    const member = this.#members.get(id)
    if (!member) throw new Error(`未知构件: ${id}`)
    const previous = member.material
    if (previous === material) return

    this.commands.run(
      defineCommand(`改构件 ${id} 材料`, () => {
        this.#members.set(id, withMaterial(member, material))
        this.invalidateMember(id)
        return () => {
          this.#members.set(id, withMaterial(member, previous))
          this.invalidateMember(id)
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
    const result = deriveAnalysisModel(
      { name: this.name, members: this.members() },
      this.rules,
    )
    this.#derived = result
    return result
  }

  /** 上次派生的结果（未派生过则为 undefined）。 */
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

  /** 重建依赖图的边（构件 → 单元 → 结果）。 */
  #rebuildGraph(): void {
    let derived: DerivationResult
    try {
      derived = this.derive()
    } catch {
      // 派生失败（例如含尚未支持的构件类型）时先不建边；
      // 真正的失败会在调用 derive() 时显式抛出。
      return
    }

    for (const [memberId, elementId] of derived.memberToElement) {
      this.graph.dependOn(NODES.element(elementId), NODES.member(memberId))
      this.graph.dependOn(NODES.result, NODES.element(elementId))
    }
  }
}
