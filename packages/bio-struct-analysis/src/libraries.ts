/**
 * 材料 / 截面库契约（v8）—— 库是**数据插件**，"从库导入"是一次**文档编辑**。
 *
 * 设计见 [ADR-0019](../../../docs/adr/0019-material-and-section-libraries.md)，
 * v8 口径见 [ADR-0059](../../../docs/adr/0059-section-material-composition-v8.md)
 * 与 ADR-0019 的"导入即快照"：
 *
 *  - 库只回答"有什么"（`LibrarySpec`），"选哪个并写进文档"由编排层（workbench）
 *    执行、经撤销栈、可审计。库插件因此**不持有编辑栈、不写文档**；
 *  - 库条目是 **v8 快照模板**：材料条目给 `grade / elastic / design /
 *    constitutive`，截面条目给 `parts / composite`；
 *  - 导入时把快照**完整复制**进 `StructMaterial` / `FrameSection` 并写 `origin`，
 *    文档里不存"指向库条目"的指针。
 *
 * ## 三条必须保持的决定
 *
 * ### 一、导入即快照，不是引用
 *
 * 从库选一条 → 物理量与几何**完整写入**文档定义，并用 `origin` 记下来源。
 * 项目要能独立存盘；库升级（修正 E、换一版型钢表）不得静默改变已完成的计算。
 * 因此 {@link materialFromLibrary} / {@link sectionFromLibrary} 是**纯复制**：
 * 返回新对象，不与库条目共享 `elastic / design / parts / composite`。
 *
 * ### 二、库条目里**没有**规范强度（v8 例外见下）
 *
 * 材料条目的核心是 `E / ν / ρ / α` 这类**物理量**；规范强度由规范验算插件
 * 在验算时按牌号提供（ADR-0019 §四），同一个 `C30` 在 GB / EN 下强度不同。
 *
 * v8 材料对象新增了可选的 `design`（显式设计强度覆盖，kPa）与 `constitutive`
 * （本构参数）。库条目**允许**携带它们——那是材料对象的一部分，导入时原样
 * 快照；但 v6 的**顶层**强度字段（`fck/fcd/ftk/ftd/fy/fyd`）仍显式拒绝：
 * 把它们留在顶层会让"强度到底进没进文档"变成靠字段位置猜。
 *
 * ### 三、`origin` 只用于溯源与去重，**不驱动计算**
 *
 * 派生、求解、验算都不得读 `origin`；删掉它结果也必须一模一样。
 *
 * ## 截面库条目为什么用 `parts` + 材料**名**
 *
 * v8 的 `SectionPart.materialId` 指向文档里的材料 id，而库是文档无关的静态
 * 数据：库条目不可能预知项目的 `mat-N`。所以截面库 part 用 `material` 字段
 * 写**材料名**（如 `Q355` / `C30`），导入时由 {@link sectionFromLibrary} 按
 * 文档材料的 `name` 解析成 `materialId`：
 *
 *  - 名字找不到 → 显式失败，列出文档里可用的材料名（不猜、不自动建材料）；
 *  - 文档里有**多条同名材料** → 显式失败（名称冲突），要求先改名/去重；
 *  - `role` 与解析到的材料 `kind` 必须兼容（`concrete`→concrete 等）。
 *
 * 这套解析只在导入的一刻发生；写成文档后就是普通 v8 截面，不再依赖库。
 *
 * ## 库 id 的命名空间
 *
 * 材料库与截面库是两类插件，`id` 各自命名空间：同一个 `id`（如 `gb-cn`）
 * 可以同时是材料库与截面库。注册表内部按 `kind + id` 区分。
 */

import { createDisposable } from '@building-in-one/bio-core'
import type { Disposable } from '@building-in-one/bio-core'

import {
  SECTION_PART_SHAPES,
  SECTION_ROLES,
  STRUCT_MATERIAL_KINDS,
} from './document.ts'
import { SECTION_SHAPE_KINDS } from './section-shapes.ts'
import type {
  DefinitionOrigin,
  FrameSection,
  MaterialConstitutive,
  SectionCompositeMeta,
  SectionPart,
  SectionShape,
  StructMaterial,
  StructMaterialKind,
} from './document.ts'
import type { FrameSectionDef, MaterialDef } from './document.ts'

/** 库的种类：材料库 / 截面库。两者是并列的两类插件（ADR-0019 §一）。 */
export const LIBRARY_KINDS = ['material', 'section'] as const

export type LibraryKind = (typeof LIBRARY_KINDS)[number]

/**
 * **v7 形状清单**（`section-shapes.ts` 的内置形状表）。
 *
 * v8 的库截面条目已经改成 `parts`（见 {@link SectionLibraryEntry}），本清单
 * 只保留给形状公式 / 历史代码使用；v8 part 的可用形状是 `SECTION_PART_SHAPES`
 * （不含 `polygon`：v8 阶段显式不支持自定义轮廓 part）。
 */
export const SECTION_SHAPES: readonly SectionShape[] = SECTION_SHAPE_KINDS

/* ───────────────────────────── 材料库 ───────────────────────────── */

/**
 * 一条材料库条目（v8 材料对象的快照模板）。
 *
 * 单位与 `StructMaterial` 一致：`E` **kPa**、`density` **kN/m³**、
 * `design` 强度 **kPa**。界面显示 MPa / kN/m³ 是 UI 的换算，不进库契约。
 *
 * `entryId` 是稳定标识（`'C30'`、`'Q355'`），会原样写进 `origin.entryId`，
 * **同时成为文档里的 `StructMaterial.name`**；`name` 只是库选择列表的显示名。
 */
export interface MaterialLibraryEntry {
  /** 库内唯一、稳定的标识，如 `'C30'`；写进 `origin.entryId`，也是文档实体名。 */
  readonly entryId: string
  /** 显示名（**只用于库选择列表**），允许与 `entryId` 不同；不写进文档实体。 */
  readonly name: string
  /** 材料种类（v8：concrete / steel / rebar / aluminum / timber / other）。 */
  readonly kind: StructMaterialKind
  /** 规范牌号（C30 / Q355 / HRB400）；只作标注与设计映射，不参与弹性刚度。 */
  readonly grade?: string
  /** 弹性常数。`E` kPa、`density` kN/m³、`alpha` 1/℃。 */
  readonly elastic: {
    readonly E: number
    readonly nu: number
    readonly density: number
    readonly alpha?: number
  }
  /** 显式设计强度（kPa）；省略时规范插件按牌号查表。 */
  readonly design?: StructMaterial['design']
  /** 本构参数；Phase 1 只有 elastic。 */
  readonly constitutive?: MaterialConstitutive
  /** 显示颜色（只影响界面）。 */
  readonly color?: string
}

/* ───────────────────────────── 截面库 ───────────────────────────── */

/**
 * 截面库 part：v8 `SectionPart` 去掉 `materialId`，换成材料**名**。
 *
 * 分布式 `Omit`：直接写 `Omit<SectionPart, 'materialId'>` 会把判别联合压成
 * 公共字段（`shape` 丢失后各形状的几何字段就不可达）。
 */
export type SectionLibraryPart = SectionPart extends infer P
  ? P extends SectionPart
    ? Omit<P, 'materialId'> & {
        /** 材料名（如 `Q355` / `C30`）；导入时按文档材料 `name` 解析成 materialId。 */
        readonly material: string
      }
    : never
  : never

/**
 * 截面库的组合元信息：与 v8 `SectionCompositeMeta` 同构，但参考材料写**名字**。
 *
 * `type` 与 parts 的 `role` 构成必须一致（SRC：concrete+steel；CFST：tube+concrete）。
 */
export interface SectionLibraryCompositeMeta {
  readonly type: 'SRC' | 'CFST'
  /** 参考材料的**名字**；缺省 = parts[0] 的材料。 */
  readonly referenceMaterial?: string
  readonly code?: string
  readonly confinement?: string
  readonly slip?: string
}

/**
 * 一条截面库条目（v8 截面快照模板）。
 *
 * `parts` 是该截面的几何构成；`kind: 'uniform'` 恰好 1 个 part，
 * `kind: 'composite'` ≥2 个 part 且必须给 `composite`。导入后由
 * {@link sectionFromLibrary} 按材料名解析成 materialId，写进 `FrameSection`。
 */
export interface SectionLibraryEntry {
  /** 库内唯一、稳定的标识，如 `'HW300x300'`；写进 `origin.entryId`，也是文档实体名。 */
  readonly entryId: string
  /** 显示名（**只用于库选择列表**）；不写进文档实体。 */
  readonly name: string
  readonly kind: 'uniform' | 'composite'
  readonly parts: readonly SectionLibraryPart[]
  readonly composite?: SectionLibraryCompositeMeta
}

/**
 * 一个库（材料或截面）。
 *
 * 由 `bio-plugin-library-*` 实现并登记进 `ctx.structLibraries`；
 * 库只提供**数据与查询**，不写文档、不碰编辑栈（ADR-0019 §三）。
 *
 * `version` 是"库内容"的版本（如 `'2024-11'`），导入时写进 `origin.libraryVersion`。
 * 它随库数据一起走，用于回答"这份数据从哪版库来"；**不用它做兼容判断**。
 */
export interface LibrarySpec<K extends LibraryKind = LibraryKind> {
  /** 库标识，如 `'gb-cn'`；材料库与截面库**各自命名空间**。 */
  readonly id: string
  /** 界面显示名，如 `'GB 常用材料'`。 */
  readonly label: string
  readonly kind: K
  /** 库版本，如 `'2024-11'`；导入时写进 `origin.libraryVersion`。 */
  readonly version: string
  /** 全部条目，**顺序稳定**（也是选择器的展示顺序）。 */
  list(): readonly (K extends 'material' ? MaterialLibraryEntry : SectionLibraryEntry)[]
  /** 按 `entryId` 取条目；不存在返回 `undefined`（不抛：查询不是断言）。 */
  get(entryId: string): (K extends 'material' ? MaterialLibraryEntry : SectionLibraryEntry) | undefined
}

/* ─────────────────────────── 注册表实现 ─────────────────────────── */

/** 注册表的键：`kind` 与 `id` 之间用 NUL 分隔，避免拼串歧义。 */
function libraryKey(kind: LibraryKind, id: string): string {
  return `${kind}\u0000${id}`
}

/** 普通对象守卫（插件数据来自运行时，类型只约束正确输入）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function includesValue<T extends string>(allowed: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && allowed.some((candidate) => candidate === value)
}

/** 取值用于错误消息；`String` 对畸形对象可能抛，这里一律兜住。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON：退回类型名。
  }
  return `<${typeof value}>`
}

/**
 * 库注册表（`ctx.structLibraries` 的服务面）。
 *
 * 与 `CheckRegistry` / `MetricRegistry` 同构：库插件登记，编排层按 id 取。
 * 注册表本身不认识任何库的内容，只做按 `kind + id` 去重、按登记顺序 `list()`、
 * 注销（`register` 返回的 `Disposable`）。
 *
 * 材料库与截面库**各自命名空间**，同一个 id 可以两边都存在，所以
 * {@link LibraryRegistry.get} 在未指定 `kind` 且两边都有时**显式失败**。
 */
export interface LibraryRegistry {
  /**
   * 登记一个库。
   *
   * @throws 同一 `kind + id` 已登记时抛出；库的形状不合法（缺 `id`/`version`、
   *         `list`/`get` 不是函数）时也抛出。
   */
  register(library: LibrarySpec): Disposable
  /** 全部已登记库，**按登记顺序**；给了 `kind` 只列该命名空间。 */
  list(kind?: LibraryKind): readonly LibrarySpec[]
  /**
   * 按 id 取库。
   *
   * @throws 未指定 `kind`、而材料库与截面库两边都有这个 id 时抛出。
   */
  get(id: string, kind?: LibraryKind): LibrarySpec | undefined
  /** 是否存在该库；给了 `kind` 只查该命名空间。 */
  has(id: string, kind?: LibraryKind): boolean
}

export class LibraryRegistryImpl implements LibraryRegistry {
  readonly #libraries = new Map<string, LibrarySpec>()

  register(library: LibrarySpec): Disposable {
    assertLibrarySpec(library)
    const key = libraryKey(library.kind, library.id)
    if (this.#libraries.has(key)) {
      throw new Error(
        `库已登记：${library.kind === 'material' ? '材料' : '截面'}库 ` +
          `${JSON.stringify(library.id)}。同一命名空间内 id 必须唯一：` +
          '两份同 id 的库会让"从库导入"取到不确定的那一份，计算书来源也无法核对。' +
          '热重载时请先注销旧库（沿用 register 返回的 Disposable），或改一个 id。',
      )
    }
    this.#libraries.set(key, library)
    return createDisposable(() => {
      // 幂等：`createDisposable` 已保证只执行一次，这里再判一次防止
      // "注销后同 id 重新登记、旧句柄又释放"把新库删掉。
      if (this.#libraries.get(key) === library) this.#libraries.delete(key)
    })
  }

  list(kind?: LibraryKind): readonly LibrarySpec[] {
    const libraries = [...this.#libraries.values()]
    return kind === undefined ? libraries : libraries.filter((library) => library.kind === kind)
  }

  get(id: string, kind?: LibraryKind): LibrarySpec | undefined {
    if (kind !== undefined) return this.#libraries.get(libraryKey(kind, id))

    const matches = [...this.#libraries.values()].filter((library) => library.id === id)
    if (matches.length === 0) return undefined
    if (matches.length > 1) {
      throw new Error(
        `库 id ${JSON.stringify(id)} 在多个命名空间下都有登记` +
          `（${matches.map((library) => library.kind).join(' / ')}）：` +
          '请显式指定 kind（材料库与截面库各自命名空间，见 ADR-0019 §一）。' +
          '不指定就返回其中一个，会让"导入材料"读到截面库这种错误静默发生。',
      )
    }
    return matches[0]
  }

  has(id: string, kind?: LibraryKind): boolean {
    if (kind !== undefined) return this.#libraries.has(libraryKey(kind, id))
    return [...this.#libraries.values()].some((library) => library.id === id)
  }
}

/** 库的形状守卫：缺什么一次说清，而不是等导入时才 `lib.list is not a function`。 */
function assertLibrarySpec(library: unknown): asserts library is LibrarySpec {
  if (!isRecord(library)) {
    throw new Error(`库必须是对象（实际 ${describeValue(library)}）；请检查库插件的登记代码。`)
  }
  const problems: string[] = []
  if (!isNonEmptyString(library['id'])) problems.push('id 必须是非空字符串')
  if (!isNonEmptyString(library['label'])) problems.push('label 必须是非空字符串')
  if (!isNonEmptyString(library['version'])) {
    problems.push('version 必须是非空字符串（导入时写进 origin，用于溯源）')
  }
  if (!includesValue(LIBRARY_KINDS, library['kind'])) {
    problems.push(`kind 必须是 ${LIBRARY_KINDS.join(' / ')}（实际 ${describeValue(library['kind'])}）`)
  }
  if (typeof library['list'] !== 'function') problems.push('list() 必须是函数')
  if (typeof library['get'] !== 'function') problems.push('get(entryId) 必须是函数')
  if (problems.length > 0) {
    throw new Error(
      `库 ${describeValue(library['id'])} 不符合 LibrarySpec 契约：\n` +
        problems.map((problem) => `- ${problem}`).join('\n'),
    )
  }
}

/* ─────────────────────── 条目 → 文档实体（导入即快照） ─────────────────────── */

/** 材料定义里可以被库提供的那部分（不含 id）。 */
export type MaterialSnapshot = Omit<StructMaterial, 'id'>

/** 截面定义里可以被库提供的那部分（不含 id）。 */
export type SectionSnapshot = Omit<FrameSection, 'id'>

/**
 * 把材料库条目**复制**成 v8 `StructMaterial`（不含 `id`，由文档发号）并写 `origin`。
 *
 * 物理量全量复制、不做引用：库之后再改自己的条目，已导入的文档实体**不受影响**。
 *
 * `name` 取 `entry.entryId`（牌号本身就是工程师对材料的称呼，如 `'C30'`）：
 * 文档实体名必须是**稳定标识**；条目的显示名 `entry.name`（`'C30 混凝土'`）
 * 只留给库选择列表。
 *
 * @throws 库不是材料库、条目缺字段/数值非法/带 v6 顶层强度字段时抛出，
 *         消息列出全部问题与来源库。
 */
export function materialFromLibrary(
  library: LibrarySpec<'material'>,
  entry: MaterialLibraryEntry,
): MaterialSnapshot & { readonly origin: DefinitionOrigin } {
  if (library.kind !== 'material') {
    throw new Error(
      `materialFromLibrary 只能转换材料库，收到的是${library.kind === 'section' ? '截面' : '未知'}库 ` +
        `${JSON.stringify(library.id)}；请用 sectionFromLibrary 转换截面库条目。`,
    )
  }
  const problems = materialLibraryEntryProblems(entry)
  if (problems.length > 0) throw entryError(library, entry, problems)

  const constitutive = entry.constitutive
  return {
    name: entry.entryId,
    kind: entry.kind,
    ...(entry.grade === undefined ? {} : { grade: entry.grade }),
    elastic: {
      E: entry.elastic.E,
      nu: entry.elastic.nu,
      density: entry.elastic.density,
      ...(entry.elastic.alpha === undefined ? {} : { alpha: entry.elastic.alpha }),
    },
    ...(entry.design === undefined
      ? {}
      : {
          design: {
            ...(entry.design.fc === undefined ? {} : { fc: entry.design.fc }),
            ...(entry.design.ft === undefined ? {} : { ft: entry.design.ft }),
            ...(entry.design.fy === undefined ? {} : { fy: entry.design.fy }),
            ...(entry.design.fu === undefined ? {} : { fu: entry.design.fu }),
            ...(entry.design.fcu === undefined ? {} : { fcu: entry.design.fcu }),
            ...(entry.design.ft0 === undefined ? {} : { ft0: entry.design.ft0 }),
            ...(entry.design.fc0 === undefined ? {} : { fc0: entry.design.fc0 }),
            ...(entry.design.fm === undefined ? {} : { fm: entry.design.fm }),
            ...(entry.design.fv === undefined ? {} : { fv: entry.design.fv }),
          },
        }),
    ...(constitutive === undefined
      ? {}
      : {
          constitutive: {
            kind: constitutive.kind,
            ...(constitutive.params === undefined ? {} : { params: { ...constitutive.params } }),
          },
        }),
    ...(entry.color === undefined ? {} : { color: entry.color }),
    origin: libraryOriginOf(library, entry.entryId),
  }
}

/**
 * 把 v8 `StructMaterial` 反向导出成库条目（去重 / 往返测试用）。
 *
 * 显示名 `name` 取材料名（文档里只存稳定标识，显示名不回写）。`origin` 不进
 * 条目——它是"文档实体来自哪个库"的属性，不是库数据本身。
 */
export function materialToLibraryEntry(material: StructMaterial): MaterialLibraryEntry {
  return {
    entryId: material.name,
    name: material.name,
    kind: material.kind,
    ...(material.grade === undefined ? {} : { grade: material.grade }),
    elastic: {
      E: material.elastic.E,
      nu: material.elastic.nu,
      density: material.elastic.density,
      ...(material.elastic.alpha === undefined ? {} : { alpha: material.elastic.alpha }),
    },
    ...(material.design === undefined
      ? {}
      : {
          design: {
            ...(material.design.fc === undefined ? {} : { fc: material.design.fc }),
            ...(material.design.ft === undefined ? {} : { ft: material.design.ft }),
            ...(material.design.fy === undefined ? {} : { fy: material.design.fy }),
            ...(material.design.fu === undefined ? {} : { fu: material.design.fu }),
            ...(material.design.fcu === undefined ? {} : { fcu: material.design.fcu }),
            ...(material.design.ft0 === undefined ? {} : { ft0: material.design.ft0 }),
            ...(material.design.fc0 === undefined ? {} : { fc0: material.design.fc0 }),
            ...(material.design.fm === undefined ? {} : { fm: material.design.fm }),
            ...(material.design.fv === undefined ? {} : { fv: material.design.fv }),
          },
        }),
    ...(material.constitutive === undefined
      ? {}
      : {
          constitutive: {
            kind: material.constitutive.kind,
            ...(material.constitutive.params === undefined
              ? {}
              : { params: { ...material.constitutive.params } }),
          },
        }),
    ...(material.color === undefined ? {} : { color: material.color }),
  }
}

/**
 * 把截面库条目**复制**成 v8 `FrameSection`（不含 `id`）并写 `origin`。
 *
 * 条目里的 part 用材料**名**引用材料；本函数按**文档里已有的材料**解析成
 * `materialId`（`materials` 参数）。解析规则：
 *
 *  - 名字不存在 → 失败并列出文档里的材料名（不自动新建材料：材料参数应由
 *    用户/材料库决定，截面导入不能偷偷引入一条来源不明的材料）；
 *  - 同名材料多条 → 失败（名称冲突），要求先改名 / 去重；
 *  - `role` 与材料 `kind` 不兼容 → 失败。
 *
 * `parts / composite` 做逐层复制：库之后改自己的数据碰不到已导入的定义。
 *
 * @throws 库不是截面库、条目缺字段/形状未知/多边形/几何非法/材料名冲突或缺失。
 */
export function sectionFromLibrary(
  library: LibrarySpec<'section'>,
  entry: SectionLibraryEntry,
  materials: readonly StructMaterial[] = [],
): SectionSnapshot & { readonly origin: DefinitionOrigin } {
  if (library.kind !== 'section') {
    throw new Error(
      `sectionFromLibrary 只能转换截面库，收到的是${library.kind === 'material' ? '材料' : '未知'}库 ` +
        `${JSON.stringify(library.id)}；请用 materialFromLibrary 转换材料库条目。`,
    )
  }
  const problems: string[] = [...sectionLibraryEntryProblems(entry)]
  if (problems.length > 0) throw entryError(library, entry, problems)

  const byName = new Map<string, StructMaterial[]>()
  for (const material of materials) {
    const bucket = byName.get(material.name)
    if (bucket === undefined) byName.set(material.name, [material])
    else bucket.push(material)
  }
  const resolveMaterial = (name: string, subject: string): StructMaterial | undefined => {
    const matches = byName.get(name) ?? []
    if (matches.length === 0) {
      problems.push(
        `${subject} 引用的材料名 ${JSON.stringify(name)} 在文档里不存在；` +
          `可用材料名：${[...byName.keys()].join(' / ') || '（空）'}。` +
          '请先从材料库导入该材料（或手工新建），再导入截面；不会自动新建材料。',
      )
      return undefined
    }
    if (matches.length > 1) {
      problems.push(
        `${subject} 引用的材料名 ${JSON.stringify(name)} 在文档里有 ${matches.length} 条同名材料` +
          `（id：${matches.map((material) => material.id).join(' / ')}）：名称冲突，无法确定用哪条。` +
          '请先把材料改名或删掉重复项，再导入截面。',
      )
      return undefined
    }
    return matches[0]
  }

  const parts: SectionPart[] = []
  for (const [index, part] of entry.parts.entries()) {
    const subject = `parts[${index}]（part id=${JSON.stringify(part.id)}）`
    const material = resolveMaterial(part.material, subject)
    if (material === undefined) continue
    const allowed = ROLE_ALLOWED_MATERIAL_KINDS[part.role]
    if (allowed !== undefined && !allowed.includes(material.kind)) {
      problems.push(
        `${subject} 的 role=${part.role} 只能引用 ${allowed.join(' / ')} 材料；` +
          `材料 ${JSON.stringify(part.material)} 的 kind=${material.kind}。` +
          'SRC / CFST 的验算按 role 取材料强度，角色与材料错配会让验算取错强度。',
      )
      continue
    }
    const { material: _ignored, ...geometry } = part as SectionLibraryPart & { readonly material: string }
    void _ignored
    parts.push({ ...(geometry as Omit<SectionPart, 'materialId'>), materialId: material.id } as SectionPart)
  }

  let composite: SectionCompositeMeta | undefined
  if (entry.composite !== undefined) {
    const referenceName = entry.composite.referenceMaterial
    let referenceMaterialId: string | undefined
    if (referenceName !== undefined) {
      const reference = resolveMaterial(referenceName, 'composite.referenceMaterial')
      referenceMaterialId = reference?.id
    }
    composite = {
      type: entry.composite.type,
      ...(referenceMaterialId === undefined ? {} : { referenceMaterialId }),
      ...(entry.composite.code === undefined ? {} : { code: entry.composite.code }),
      ...(entry.composite.confinement === undefined ? {} : { confinement: entry.composite.confinement }),
      ...(entry.composite.slip === undefined ? {} : { slip: entry.composite.slip }),
    }
  }

  if (problems.length > 0) throw entryError(library, entry, problems)

  return {
    name: entry.entryId,
    family: 'frame',
    kind: entry.kind,
    parts,
    ...(composite === undefined ? {} : { composite }),
    origin: libraryOriginOf(library, entry.entryId),
  }
}

/**
 * 把 v8 `FrameSection` 反向导出成库条目（往返 / 去重用）。
 *
 * part 的 `materialId` 换成 `material` 名；材料 id 在 `materials` 里找不到时
 * 抛错（导出不猜名字）。`entryId` / 显示名都取截面名：文档只存稳定标识。
 */
export function sectionToLibraryEntry(
  section: FrameSection,
  materials: readonly StructMaterial[],
): SectionLibraryEntry {
  const nameById = new Map(materials.map((material) => [material.id, material.name]))
  const parts: SectionLibraryPart[] = section.parts.map((part) => {
    const materialName = nameById.get(part.materialId)
    if (materialName === undefined) {
      throw new Error(
        `截面「${section.name}」的 part ${part.id} 引用了不存在的材料 ${JSON.stringify(part.materialId)}，` +
          '无法导出成库条目；请先补上材料定义。',
      )
    }
    const { materialId: _ignored, ...geometry } = part as SectionPart & { readonly materialId: string }
    void _ignored
    return { ...(geometry as Omit<SectionPart, 'materialId'>), material: materialName } as SectionLibraryPart
  })
  const composite = section.composite
  const referenceName =
    composite?.referenceMaterialId === undefined
      ? undefined
      : nameById.get(composite.referenceMaterialId)
  if (composite?.referenceMaterialId !== undefined && referenceName === undefined) {
    throw new Error(
      `截面「${section.name}」的 composite.referenceMaterialId=${JSON.stringify(
        composite.referenceMaterialId,
      )} 指向不存在的材料，无法导出成库条目；请先补上材料定义。`,
    )
  }
  return {
    entryId: section.name,
    name: section.name,
    kind: section.kind,
    parts,
    ...(composite === undefined
      ? {}
      : {
          composite: {
            type: composite.type,
            ...(referenceName === undefined ? {} : { referenceMaterial: referenceName }),
            ...(composite.code === undefined ? {} : { code: composite.code }),
            ...(composite.confinement === undefined ? {} : { confinement: composite.confinement }),
            ...(composite.slip === undefined ? {} : { slip: composite.slip }),
          },
        }),
  }
}

/* ─────────────────────────── 去重比较 ─────────────────────────── */

/** 材料定义参与"物理量是否相同"比较的字段（与文档校验器同一口径）。 */
export type MaterialPhysics = Pick<
  StructMaterial,
  'kind' | 'grade' | 'elastic' | 'design' | 'constitutive'
>

/** 截面定义参与"是否同一条定义"比较的字段（与文档校验器同一口径）。 */
export type SectionGeometry = Pick<FrameSection, 'kind' | 'parts' | 'composite'>

/**
 * 两条材料的**物理量**是否完全相同（`kind / grade / elastic / design /
 * constitutive`）。**不是**比较 `name`（改名不算改物理量）与 `id`。
 *
 * 用规范化 JSON 比较：对象键顺序不影响结果，数组顺序保留（`positions` 的
 * 顺序不影响力学但保留"同一份数据"的严格口径）。
 */
export function sameMaterialPhysics(a: MaterialPhysics, b: MaterialPhysics): boolean {
  const physicsOf = (material: MaterialPhysics): unknown => ({
    kind: material.kind,
    grade: material.grade,
    elastic: material.elastic,
    design: material.design,
    constitutive: material.constitutive,
  })
  return canonicalJson(physicsOf(a)) === canonicalJson(physicsOf(b))
}

/**
 * 两条截面定义的**构成**是否完全相同（`kind / parts / composite`）。
 *
 * `parts` 顺序参与比较：缺省参考材料取 `parts[0]`，顺序本身有语义。
 */
export function sameSectionDefinition(a: SectionGeometry, b: SectionGeometry): boolean {
  const geometryOf = (section: SectionGeometry): unknown => ({
    kind: section.kind,
    parts: section.parts,
    composite: section.composite,
  })
  return canonicalJson(geometryOf(a)) === canonicalJson(geometryOf(b))
}

/** 规范化 JSON：对象键排序、数组保序、`undefined` 键省略。 */
function canonicalJson(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`
  if (isRecord(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  if (typeof value === 'number') {
    // NaN / Infinity 不是合法文档值；写成稳定标记以便比较而不是抛错。
    return Number.isFinite(value) ? JSON.stringify(value) : `"${String(value)}"`
  }
  return JSON.stringify(value) ?? 'undefined'
}

/* ───────────────────── 条目校验（导入前的质量门） ───────────────────── */

/** role → 允许的材料 kind（ADR-0059「校验」）；`other` 不限制。 */
const ROLE_ALLOWED_MATERIAL_KINDS: Readonly<Record<string, readonly string[]>> = {
  concrete: ['concrete'],
  steel: ['steel'],
  tube: ['steel'],
  rebar: ['rebar'],
}

/** 条目级错误的统一消息：一次列全问题，并指明来源库，免得库作者反复试。 */
function entryError(
  library: LibrarySpec,
  entry: { readonly entryId?: unknown },
  problems: readonly string[],
): Error {
  const entryId = typeof entry.entryId === 'string' ? entry.entryId : describeValue(entry.entryId)
  return new Error(
    `库 ${JSON.stringify(library.id)}（${library.label} ${library.version}）的条目 ` +
      `${JSON.stringify(entryId)} 不能导入：\n` +
      problems.map((problem) => `- ${problem}`).join('\n') +
      '\n请修正库数据（这是库作者的质量问题，不是用户操作错误）。',
  )
}

/** v6 的**顶层**强度字段；v8 的强度在 `design` 里，顶层出现这些键仍是错误。 */
const FORBIDDEN_STRENGTH_FIELDS = ['fck', 'fcd', 'ftk', 'ftd', 'fy', 'fyd'] as const

/**
 * 材料库条目自检：返回全部问题（空数组 = 可用）。
 *
 * 单位按 v8：`E` kPa、`density` kN/m³、`design` kPa。`design` 是材料对象的
 * 一部分，允许出现在条目里；v6 的**顶层**强度字段仍拒绝（见文件头决定二）。
 */
export function materialLibraryEntryProblems(entry: MaterialLibraryEntry): readonly string[] {
  if (!isRecord(entry)) return ['条目必须是对象']
  const problems: string[] = []

  if (!isNonEmptyString(entry['entryId'])) problems.push('entryId 必须是非空字符串（写进 origin，用于溯源）')
  if (!isNonEmptyString(entry['name'])) problems.push('name 必须是非空字符串（显示名）')
  if (!includesValue(STRUCT_MATERIAL_KINDS, entry['kind'])) {
    problems.push(
      `kind 必须是 ${STRUCT_MATERIAL_KINDS.join(' / ')}（实际 ${describeValue(entry['kind'])}）`,
    )
  }
  if (entry['grade'] !== undefined && !isNonEmptyString(entry['grade'])) {
    problems.push(`grade 给出时必须是非空字符串（如 C30 / Q355 / HRB400），实际 ${describeValue(entry['grade'])}`)
  }

  const elastic: unknown = entry['elastic']
  if (!isRecord(elastic)) {
    problems.push(
      'elastic 必须是对象 { E, nu?, density, alpha? }（E kPa、density kN/m³）；' +
        '没有弹性常数就无法派生刚度与自重',
    )
  } else {
    if (!isPositiveNumber(elastic['E'])) {
      problems.push(`elastic.E 必须是正的有限数值（kPa），实际 ${describeValue(elastic['E'])}`)
    }
    if (!isPositiveNumber(elastic['density'])) {
      problems.push(`elastic.density 必须是正的有限数值（kN/m³），实际 ${describeValue(elastic['density'])}`)
    }
    const nu = elastic['nu']
    if (!(isPositiveNumber(nu) && nu < 0.5)) {
      problems.push(`elastic.nu 必须是 (0, 0.5) 内的有限数（必填），实际 ${describeValue(nu)}`)
    }
    const alpha = elastic['alpha']
    if (alpha !== undefined && !isPositiveNumber(alpha)) {
      problems.push(`elastic.alpha 给出时必须是正的有限数值（1/℃），实际 ${describeValue(alpha)}`)
    }
  }

  const design: unknown = entry['design']
  if (design !== undefined) {
    if (!isRecord(design)) {
      problems.push(
        'design 给出时必须是对象（fc / ft / fy / fu / fcu / ft0 / fc0 / fm / fv，单位 kPa）',
      )
    } else {
      for (const key of ['fc', 'ft', 'fy', 'fu', 'fcu', 'ft0', 'fc0', 'fm', 'fv'] as const) {
        const value: unknown = design[key]
        if (value !== undefined && !(isFiniteNumber(value) && value >= 0)) {
          problems.push(`design.${key} 给出时必须是有限非负数（kPa），实际 ${describeValue(value)}`)
        }
      }
    }
  }

  const constitutive: unknown = entry['constitutive']
  if (constitutive !== undefined) {
    if (!isRecord(constitutive)) {
      problems.push('constitutive 给出时必须是对象（kind + params）')
    } else {
      const kind = constitutive['kind']
      if (kind !== 'elastic' && kind !== 'plastic' && kind !== 'damage' && kind !== 'confined-concrete') {
        problems.push(
          `constitutive.kind 必须是 elastic / plastic / damage / confined-concrete，实际 ${describeValue(kind)}`,
        )
      }
      const params: unknown = constitutive['params']
      if (params !== undefined) {
        if (!isRecord(params)) {
          problems.push('constitutive.params 给出时必须是数值对象')
        } else {
          for (const [key, value] of Object.entries(params)) {
            if (!isFiniteNumber(value)) {
              problems.push(`constitutive.params.${key} 必须是有限数，实际 ${describeValue(value)}`)
            }
          }
        }
      }
    }
  }

  if (entry['color'] !== undefined && typeof entry['color'] !== 'string') {
    problems.push('color 给出时必须是字符串')
  }

  const strengths = FORBIDDEN_STRENGTH_FIELDS.filter((key) => Object.hasOwn(entry, key))
    if (strengths.length > 0) {
    problems.push(
      `材料库条目不得在顶层携带 v6 规范强度字段（${strengths.join(' / ')}）：` +
        'v8 的强度只能放在 material.design（kPa）里，且规范插件仍可按牌号查表覆盖（ADR-0019 §二、§四）',
    )
  }

  return problems
}

/**
 * 截面库条目自检：返回全部问题（空数组 = 可用）。
 *
 * 检查口径与 v8 文档校验器一致：形状必须在 `SECTION_PART_SHAPES` 里、
 * 几何为正且壁厚不交叠、part id 截面内唯一、uniform / composite 的 parts
 * 个数与 `composite` 元信息自洽。`polygon` 显式拒绝（v8 阶段不支持）。
 */
export function sectionLibraryEntryProblems(entry: SectionLibraryEntry): readonly string[] {
  if (!isRecord(entry)) return ['条目必须是对象']
  const problems: string[] = []

  if (!isNonEmptyString(entry['entryId'])) problems.push('entryId 必须是非空字符串（写进 origin，用于溯源）')
  if (!isNonEmptyString(entry['name'])) problems.push('name 必须是非空字符串（显示名）')

  const kind = entry['kind']
  if (kind !== 'uniform' && kind !== 'composite') {
    problems.push(`kind 必须是 uniform / composite（实际 ${describeValue(kind)}）`)
  }

  const rawParts: unknown = entry['parts']
  if (!Array.isArray(rawParts) || rawParts.length === 0) {
    return [
      ...problems,
      'parts 必须是非空数组：v8 截面由 parts 组成（几何即 part）；空截面没有 A/Iu/Iv/J',
    ]
  }

  const partIds = new Set<string>()
  for (const [index, part] of rawParts.entries()) {
    if (!isRecord(part)) {
      problems.push(`parts[${index}] 必须是对象（id / role / material / shape / 几何）`)
      continue
    }
    const label = `parts[${index}]`
    const id: unknown = part['id']
    if (!isNonEmptyString(id)) {
      problems.push(`${label}.id 必须是非空字符串（截面内唯一，如 part-1）`)
    } else if (partIds.has(id)) {
      problems.push(`${label}.id=${JSON.stringify(id)} 重复；part id 必须在截面内唯一`)
    } else {
      partIds.add(id)
    }
    if (!includesValue(SECTION_ROLES, part['role'])) {
      problems.push(`${label}.role 必须是 ${SECTION_ROLES.join(' / ')}（实际 ${describeValue(part['role'])}）`)
    }
    if (!isNonEmptyString(part['material'])) {
      problems.push(
        `${label}.material 必须是非空字符串（材料名，如 Q355 / C30）；` +
          '导入时按文档材料的 name 解析成 materialId',
      )
    }
    problems.push(...libraryPartGeometryProblems(part, label))
  }

  if (kind === 'uniform' && rawParts.length !== 1) {
    problems.push(`uniform 截面必须恰好 1 个 part，实际 ${rawParts.length} 个`)
  }
  if (kind === 'composite') {
    if (rawParts.length < 2) {
      problems.push(`composite 截面必须 ≥2 个 part，实际 ${rawParts.length} 个`)
    }
    const composite: unknown = entry['composite']
    if (!isRecord(composite)) {
      problems.push('composite 截面必须给出 composite 元信息（type = SRC / CFST）')
    } else {
      const type = composite['type']
      if (type !== 'SRC' && type !== 'CFST') {
        problems.push(`composite.type 必须是 SRC / CFST（实际 ${describeValue(type)}）`)
      } else {
        const roles = new Set(
          rawParts.filter(isRecord).map((part) => (typeof part['role'] === 'string' ? part['role'] : '')),
        )
        const required: readonly string[] = type === 'SRC' ? ['concrete', 'steel'] : ['tube', 'concrete']
        for (const role of required) {
          if (!roles.has(role)) {
            problems.push(
              `composite.type=${type} 要求至少一个 role=${role} 的 part；` +
                `实际 roles：${[...roles].filter(Boolean).join(' / ') || '（空）'}`,
            )
          }
        }
      }
      if (
        composite['referenceMaterial'] !== undefined &&
        !isNonEmptyString(composite['referenceMaterial'])
      ) {
        problems.push('composite.referenceMaterial 给出时必须是非空字符串（材料名）')
      }
    }
  } else if (entry['composite'] !== undefined) {
    problems.push('uniform 截面不应给 composite 元信息；请删除它或把 kind 改成 composite')
  }

  return problems
}

/** part 几何自检（材料名与 id/role 由调用方检查）。 */
function libraryPartGeometryProblems(part: Record<string, unknown>, label: string): readonly string[] {
  const problems: string[] = []
  const shape = part['shape']
  if (!includesValue(SECTION_PART_SHAPES, shape)) {
    if (shape === 'polygon') {
      problems.push(
        `${label}.shape 是 'polygon'（v7 自定义轮廓）：v8 当前不支持 polygon part，` +
          '不会静默按矩形 / 箱形处理；请改用已注册的 part 形状',
      )
    } else {
      problems.push(`${label}.shape 必须是 ${SECTION_PART_SHAPES.join(' / ')}（实际 ${describeValue(shape)}）`)
    }
    return problems
  }
  const positive = (key: string): number | undefined => {
    const value = part[key]
    if (isPositiveNumber(value)) return value
    problems.push(`${label}.${key} 必须是正的有限数（米），实际 ${describeValue(value)}`)
    return undefined
  }
  switch (shape) {
    case 'rect':
      positive('width')
      positive('height')
      break
    case 'circle':
      positive('diameter')
      break
    case 'circle-tube':
    case 'rect-tube': {
      const outer = positive('outer')
      const thickness = positive('thickness')
      if (shape === 'rect-tube' && part['height'] !== undefined) positive('height')
      if (outer !== undefined && thickness !== undefined && !(thickness < outer / 2)) {
        problems.push(`${label}.thickness 必须小于 outer/2（否则管壁相交），实际 ${thickness}`)
      }
      break
    }
    case 'I': {
      // v10 不等翼缘：六个尺寸全部必填 / 有限正数；与校验器同一组约束
      // （上翼缘 flangeWidth / flangeThickness，下翼缘 bottomFlangeWidth /
      // bottomFlangeThickness）。
      const height = positive('height')
      const flangeWidth = positive('flangeWidth')
      const webThickness = positive('webThickness')
      const flangeThickness = positive('flangeThickness')
      const bottomFlangeWidth = positive('bottomFlangeWidth')
      const bottomFlangeThickness = positive('bottomFlangeThickness')
      if (
        height !== undefined &&
        flangeThickness !== undefined &&
        bottomFlangeThickness !== undefined &&
        !(height - flangeThickness - bottomFlangeThickness > 0)
      ) {
        problems.push(
          `${label} 的 h − tf − tfb 必须大于 0（上下翼缘厚之和达到 / 超过截面高，腹板净高为 0 / 负）`,
        )
      }
      if (
        flangeWidth !== undefined &&
        webThickness !== undefined &&
        !(flangeWidth >= webThickness)
      ) {
        problems.push(`${label}.flangeWidth 必须不小于 webThickness（上翼缘伸不出腹板）`)
      }
      if (
        bottomFlangeWidth !== undefined &&
        webThickness !== undefined &&
        !(bottomFlangeWidth >= webThickness)
      ) {
        problems.push(`${label}.bottomFlangeWidth 必须不小于 webThickness（下翼缘伸不出腹板）`)
      }
      break
    }
    case 'tee':
    case 'channel':
    case 'zed': {
      const height = positive('height')
      const flangeWidth = positive('flangeWidth')
      const webThickness = positive('webThickness')
      const flangeThickness = positive('flangeThickness')
      if (height !== undefined && flangeThickness !== undefined) {
        const webNet = shape === 'tee' ? height - flangeThickness : height - 2 * flangeThickness
        if (!(webNet > 0)) {
          problems.push(
            `${label} 的 ${shape === 'tee' ? 'h − tf' : 'h − 2·tf'} 必须大于 0（翼缘厚超过截面高，腹板净高为 0 / 负）`,
          )
        }
      }
      if (flangeWidth !== undefined && webThickness !== undefined && !(flangeWidth >= webThickness)) {
        problems.push(`${label}.flangeWidth 必须不小于 webThickness（翼缘伸不出腹板）`)
      }
      break
    }
    case 'angle': {
      const legA = positive('legA')
      const legB = positive('legB')
      const thickness = positive('thickness')
      if (
        legA !== undefined &&
        legB !== undefined &&
        thickness !== undefined &&
        !(thickness <= legA && thickness <= legB)
      ) {
        problems.push(`${label}.thickness 必须不大于两条肢长（否则两肢交叠）`)
      }
      break
    }
    case 'box': {
      const width = positive('width')
      const height = positive('height')
      const wall = positive('wallThickness')
      if (width !== undefined && height !== undefined && wall !== undefined && !(wall < Math.min(width, height) / 2)) {
        problems.push(`${label}.wallThickness 必须小于 min(width, height)/2（否则壁板相交）`)
      }
      break
    }
    case 'general': {
      // 通用截面：显式特性是唯一几何来源，必需项不能缺。
      for (const key of ['A', 'Iv', 'Iw', 'J'] as const) positive(key)
      for (const key of ['Asv', 'Asw', 'Wv', 'Ww', 'WplV', 'WplW', 'gammaV', 'gammaW', 'h'] as const) {
        if (part[key] !== undefined) positive(key)
      }
      break
    }
    case 'rebar-layer': {
      positive('barDiameter')
      const barCount = part['barCount']
      const barCountOk =
        typeof barCount === 'number' && Number.isInteger(barCount) && barCount > 0
      if (!barCountOk) problems.push(`${label}.barCount 必须是正整数（实际 ${describeValue(barCount)}）`)
      const positions = part['positions']
      if (!Array.isArray(positions)) {
        problems.push(`${label}.positions 必须是坐标数组（每根钢筋一个 [y, z]）`)
      } else {
        for (const [index, position] of positions.entries()) {
          if (
            !Array.isArray(position) ||
            position.length !== 2 ||
            !isFiniteNumber(position[0]) ||
            !isFiniteNumber(position[1])
          ) {
            problems.push(`${label}.positions[${index}] 必须是两个有限数 [y, z]（米）`)
          }
        }
        if (barCountOk && positions.length !== barCount) {
          problems.push(`${label}.positions.length=${positions.length} 必须等于 barCount=${String(barCount)}`)
        }
      }
      break
    }
  }
  const offset = part['offset']
  if (offset !== undefined) {
    if (
      !Array.isArray(offset) ||
      offset.length !== 2 ||
      !isFiniteNumber(offset[0]) ||
      !isFiniteNumber(offset[1])
    ) {
      problems.push(`${label}.offset 必须是两个有限数 [y, z]（米）`)
    }
  }
  return problems
}

function isPositiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/* ───────────────────── v6 只读兼容（v6 文档校验器使用） ───────────────────── */

/**
 * v6 `MaterialDef` 的物理量比较。
 *
 * 只服务 **v6 只读校验**（`validateProjectDocument` 的"库导入被手工修改"提示）；
 * v8 用 {@link sameMaterialPhysics}。v6 类型是历史投影形状，保留独立实现，
 * 避免把两代单位（Pa / kPa）混进同一个函数。
 */
export function sameLegacyMaterialPhysics(
  a: Pick<MaterialDef, 'E' | 'nu' | 'density' | 'alphaT'>,
  b: Pick<MaterialDef, 'E' | 'nu' | 'density' | 'alphaT'>,
): boolean {
  return a.E === b.E && a.nu === b.nu && a.density === b.density && a.alphaT === b.alphaT
}

/** v6 `FrameSectionDef` 的几何比较；只服务 v6 只读校验（理由同上）。 */
export function sameLegacySectionDefinition(
  a: Pick<FrameSectionDef, 'shape' | 'params' | 'properties' | 'principalAngle' | 'outline'>,
  b: Pick<FrameSectionDef, 'shape' | 'params' | 'properties' | 'principalAngle' | 'outline'>,
): boolean {
  return (
    a.shape === b.shape &&
    sameNumberRecord(a.params, b.params) &&
    sameSectionProperties(a.properties, b.properties) &&
    a.principalAngle === b.principalAngle &&
    sameOutline(a.outline, b.outline)
  )
}

/** 条件展开共用的来源对象；`origin` 的 `kind` 是字面量，便于调用方判别。 */
function libraryOriginOf(
  library: LibrarySpec,
  entryId: string,
): Extract<DefinitionOrigin, { kind: 'library' }> {
  return {
    kind: 'library',
    libraryId: library.id,
    libraryVersion: library.version,
    entryId,
  }
}

function sameNumberRecord(a: unknown, b: unknown): boolean {
  if (!isRecord(a) || !isRecord(b)) return a === b
  const aKeys = Object.keys(a)
  if (aKeys.length !== Object.keys(b).length) return false
  return aKeys.every((key) => Object.hasOwn(b, key) && a[key] === b[key])
}

/**
 * 与 `SectionProperties` 的字段一一对应；新增字段时必须同步这里（否则去重会漏判）。
 */
const SECTION_PROPERTY_KEYS = [
  'A',
  'Iv',
  'Iw',
  'J',
  'Wv',
  'Ww',
  'WplV',
  'WplW',
  'Asv',
  'Asw',
  'gammaV',
  'gammaW',
  'h',
] as const

function sameSectionProperties(a: unknown, b: unknown): boolean {
  if (!isRecord(a) || !isRecord(b)) return a === b
  return SECTION_PROPERTY_KEYS.every((key) => a[key] === b[key])
}

function sameOutline(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return a === b
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  return a.every((point, index) => {
    const other = b[index]
    return (
      Array.isArray(point) &&
      Array.isArray(other) &&
      point.length === 2 &&
      other.length === 2 &&
      point[0] === other[0] &&
      point[1] === other[1]
    )
  })
}
