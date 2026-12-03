/**
 * 特化插件契约 —— 通用核之外的"结构类型"能力。
 *
 * 各结构类型（多高层、桥梁、塔架、光伏……）**互相并列**：核心不定义任何
 * 具体组织轴，只认识"分组"这个不透明容器，`kind` 与 `attributes` 的解释权
 * 归特化插件
 * （[ADR-0017](../../../docs/adr/0017-struct-core-and-specializations.md) §三、§四、
 * [ADR-0033](../../../docs/adr/0033-generic-groups-vs-specialization-axes.md)）。
 *
 * 这套"模型声明需要什么、插件声明懂什么、两者一比"的模式与
 * `ElementTypeRegistry` 完全同构——复用已验证的模式，不发明新的。
 *
 * ⚠️ 本契约有意**不含** `extractor` 与 `loadGenerators`：
 * 前者的输入输出类型（图纸文档、提取结果）属于 `bio-draft` 一侧，
 * 后者的荷载生成契约尚未定义；两者都不在本契约包能自洽表达的类型范围内。
 * 等相应契约落地后作为**可选字段**追加，不影响现有实现。
 */

import { createDisposable } from '@building-in-one/bio-core'
import type { Disposable, ValueSpec } from '@building-in-one/bio-core'

import type { GroupV7, ProjectDocumentV7 } from './document.ts'

/**
 * 一种分组种类的描述。
 *
 * 特化插件登记它，核心（与通用界面）就能显示这棵树；
 * 没装插件时分组仍然存在，只是无法解析成员——这是刻意的降级
 * （ADR-0017 §五），而不是让整块数据消失。
 */
export interface GroupKindSpec {
  /** 种类标识：跨特化全局唯一；核心不解释其语义。 */
  readonly kind: string
  /** 界面显示名（由该特化提供的本地化名称，通用层不内置任何种类名）。 */
  readonly label: string
  /**
   * `Group.attributes` 的字段描述。
   *
   * 用平台既有的 `ValueSpec`（与工具参数同一套 DSL），
   * 这样属性表既能被界面渲染，也能被工具表复用。
   */
  readonly attributes: Readonly<Record<string, ValueSpec>>
  /**
   * 成员解析：给定分组与文档，算出属于它的构件 id。
   *
   * 归属**不存**在文档里，因为它由该种类的规则派生（例如按几何带归属）；
   * 模型一改，存储就过期。查询时现算才是唯一不会撒谎的形态。
   */
  resolve(group: GroupV7, doc: ProjectDocumentV7): readonly number[]
  /**
   * 新建分组时的自动取值（由该种类按自己的规则给出建议，例如按几何生成一组候选）。
   *
   * 返回的分组由调用方负责分配 id 与写入文档；这里只给建议值。
   */
  propose?(doc: ProjectDocumentV7): readonly GroupV7[]
}

/**
 * 一个特化插件。
 *
 * 能力全部可选：只提供分组种类的插件也是合法的。
 * 规范验算**不在**这里（ADR-0018 修订了 ADR-0017 §四）：
 * 特化是"结构类型"，规范是"设计依据"，两者正交，绑在一起会变成 N×M 个插件。
 * 特化提供"体系指标"（层间位移角、跨中挠度…），通过 `MetricRegistry` 注册。
 */
export interface StructSpecialization {
  /** 特化标识，如 `multistory`、`bridge`；同时也是项目声明依赖时写的 id。 */
  readonly id: string
  /** 界面显示名，如 `多高层`。 */
  readonly label: string
  /** 本特化认识的分组种类。 */
  readonly groupKinds?: readonly GroupKindSpec[]
}

/**
 * 特化注册表。
 *
 * 装配由 profile 决定（ADR-0012），同一份文档在不同 profile 下看到的能力不同，
 * 所以"装了什么"必须是**可查询的事实**，而不是散落在各处的布尔判断。
 */
export class StructSpecializationRegistry {
  readonly #specializations = new Map<string, StructSpecialization>()
  readonly #groupKinds = new Map<string, GroupKindSpec>()

  /**
   * 登记一个特化。
   *
   * @throws 当同一 id 或同一分组种类已被登记时抛出。
   *         两个插件声明同一种 `kind` 时，`resolve()` 该用谁没有答案，
   *         静默取其一会让"这根梁在几层"随插件加载顺序变化。
   */
  register(spec: StructSpecialization): Disposable {
    if (this.#specializations.has(spec.id)) {
      throw new Error(`特化已登记: ${spec.id}`)
    }

    // 先把冲突全部查完再写，避免一次失败留下"登记了一半"的注册表。
    const ownKinds = new Set<string>()
    for (const groupKind of spec.groupKinds ?? []) {
      if (ownKinds.has(groupKind.kind)) {
        throw new Error(`特化 ${spec.id} 内重复声明分组种类: ${groupKind.kind}`)
      }
      ownKinds.add(groupKind.kind)
      if (this.#groupKinds.has(groupKind.kind)) {
        throw new Error(`分组种类已登记: ${groupKind.kind}`)
      }
    }

    this.#specializations.set(spec.id, spec)
    for (const groupKind of spec.groupKinds ?? []) {
      this.#groupKinds.set(groupKind.kind, groupKind)
    }

    return createDisposable(() => {
      this.#specializations.delete(spec.id)
      for (const groupKind of spec.groupKinds ?? []) {
        // 只有仍指向本特化的条目才删除，避免注销旧实例时误删重新登记的新实例。
        if (this.#groupKinds.get(groupKind.kind) === groupKind) {
          this.#groupKinds.delete(groupKind.kind)
        }
      }
    })
  }

  get(id: string): StructSpecialization | undefined {
    return this.#specializations.get(id)
  }

  has(id: string): boolean {
    return this.#specializations.has(id)
  }

  list(): readonly StructSpecialization[] {
    return [...this.#specializations.values()]
  }

  /**
   * 按种类查分组规格；未登记时返回 `undefined`。
   *
   * **不抛错**：未装配某个特化是正常的装配状态，不是程序错误。
   * 调用方（文档校验、模型树）应把它报告成"降级 + 需要装哪个插件"，
   * 而不是让项目打不开（ADR-0017 §五）。
   */
  findGroupKind(kind: string): GroupKindSpec | undefined {
    return this.#groupKinds.get(kind)
  }

  /** 已登记的全部分组种类（跨特化，登记顺序）。 */
  groupKinds(): readonly GroupKindSpec[] {
    return [...this.#groupKinds.values()]
  }
}
