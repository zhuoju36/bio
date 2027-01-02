import { createDisposable } from './disposable.ts'
import type { Disposable } from './disposable.ts'
import type { Guid } from './identity.ts'
import type { Discipline, DisciplineModel } from './model.ts'

/**
 * IFC 投影 profile。
 *
 * ⚠️ **与运行时的"配置（Profile）"不是同一件事。**
 * 本文件的 IFC profile 描述"这个专业用 IFC 的哪一部分"；
 * 运行时配置（`./profile.ts`）描述"这次装配哪些插件"。
 */

/** 平台支持的 IFC schema 版本。 */
export type IfcSchema = 'IFC4' | 'IFC4X3'

/**
 * 一个专业在 IFC 上的**投影描述**（profile）。
 *
 * profile 不是格式，而是"这个专业用 IFC 的哪一部分"的声明。
 * 它由三部分构成：
 *
 *  1. `ids`      —— IDS（Information Delivery Specification, ISO 21912-2），
 *                    声明该用途下必须有哪些类与属性；
 *  2. 投影规则   —— 专业模型 → IFC 的**有损**投影（见 `docs/ids-profile-guide.md`）；
 *  3. 校验器     —— 用 IDS 校验导出的 IFC，可进 CI。
 */
export interface IfcProfile {
  /** 全局唯一，如 `struct`。 */
  readonly id: string
  readonly discipline: Discipline
  /** IDS 文档引用（仓库相对路径或 URL）。 */
  readonly ids: string
  readonly ifcSchema: IfcSchema
  /** profile 自身的版本，独立于平台版本。 */
  readonly version: string
}

/** 导出选项。 */
export interface ExportOptions {
  /** 是否导出派生数据（如分析结果）。默认 `false`。 */
  readonly includeDerived?: boolean
  /** 限定楼层。 */
  readonly storeys?: readonly Guid[]
}

/** 导出结果。 */
export interface ExportResult {
  readonly ifc: Uint8Array
  readonly stats: {
    /** 成功投影的对象数。 */
    readonly exported: number
    /** **无法在 BIM 中表达而被丢弃**的对象数。 */
    readonly dropped: number
    readonly warnings: readonly string[]
  }
}

/** 专业模型 → IFC 的投影器。 */
export interface Exporter {
  readonly profile: IfcProfile
  export(model: DisciplineModel, options: ExportOptions): ExportResult
}

/** 导入结果。 */
export interface ImportResult {
  readonly model: DisciplineModel
  /** IDS 未声明而被丢弃的内容。 */
  readonly warnings: readonly string[]
}

/** IFC → 专业模型的导入器。 */
export interface Importer {
  readonly profile: IfcProfile
  import(ifc: Uint8Array): ImportResult
}

/** IDS 校验报告。 */
export interface ValidationReport {
  readonly profileId: string
  readonly ok: boolean
  readonly errors: readonly string[]
  readonly warnings: readonly string[]
}

/**
 * 校验器实现。
 *
 * 平台**不**内置 IDS 解析与校验算法——它需要外部工具链（IfcOpenShell 的
 * IfcTester，`python -m ifctester`，或等价物），由部署方注入。核心只定义契约。
 */
export type IfcProfileValidator = (
  ifc: Uint8Array,
  profile: IfcProfile,
) => ValidationReport

/** profile 注册表。 */
export interface IfcProfileRegistry {
  register(profile: IfcProfile, validator?: IfcProfileValidator): Disposable
  list(): readonly IfcProfile[]
  find(id: string): IfcProfile | undefined
  /** 用该 IFC profile 的 IDS 校验一个 IFC 文件。 */
  validate(ifc: Uint8Array, profileId: string): ValidationReport
}

/** profile 注册表的内存实现。 */
export class IfcIfcProfileRegistryImpl implements IfcProfileRegistry {
  readonly #profiles = new Map<string, IfcProfile>()
  readonly #validators = new Map<string, IfcProfileValidator>()

  register(profile: IfcProfile, validator?: IfcProfileValidator): Disposable {
    this.#profiles.set(profile.id, profile)
    if (validator) this.#validators.set(profile.id, validator)
    return createDisposable(() => {
      this.#profiles.delete(profile.id)
      this.#validators.delete(profile.id)
    })
  }

  list(): readonly IfcProfile[] {
    return [...this.#profiles.values()]
  }

  find(id: string): IfcProfile | undefined {
    return this.#profiles.get(id)
  }

  validate(ifc: Uint8Array, profileId: string): ValidationReport {
    const profile = this.#profiles.get(profileId)
    if (!profile) {
      return {
        profileId,
        ok: false,
        errors: [`未注册的 profile: ${profileId}`],
        warnings: [],
      }
    }
    const validator = this.#validators.get(profileId)
    if (!validator) {
      return {
        profileId,
        ok: false,
        errors: [`profile ${profileId} 未注册校验器`],
        warnings: ['无法执行 IDS 校验：请注入 IfcProfileValidator'],
      }
    }
    return validator(ifc, profile)
  }
}
