/**
 * 材料 / 截面库契约 —— 库是**数据插件**，"从库导入"是一次**文档编辑**。
 *
 * 设计见 [ADR-0019](../../../docs/adr/0019-material-and-section-libraries.md)：
 * 库只回答"有什么"（`LibrarySpec`），"选哪个并写进文档"由编排层（workbench）
 * 执行、经撤销栈、可审计。库插件因此**不持有编辑栈、不写文档**，
 * 也就不会因为库而把插件边界捅破。
 *
 * 本文件只定义四件事，不含任何具体牌号/规格表数值：
 *
 *  - {@link MaterialLibraryEntry} / {@link SectionLibraryEntry}：库条目（只有物理量/几何）；
 *  - {@link LibrarySpec}：一个库（id + 版本 + 查询）；
 *  - {@link LibraryRegistry}：库的登记表（材料库与截面库**各自命名空间**）；
 *  - {@link materialFromLibrary} / {@link sectionFromLibrary}：把条目**复制**成文档实体。
 *
 * ## 三条必须保持的决定
 *
 * ### 一、导入即快照，不是引用
 *
 * 从库选一条 → 物理量**完整写入** `MaterialDef` / `FrameSectionDef`，并用 `origin`
 * 记下来源。文档里不存"指向库条目"的指针。
 *
 * 为什么必须复制：
 *
 *  - 项目要能**独立存盘**，几年后打开还是同样的数；引用式会让项目变成
 *    "离开特定版本的库插件就打不开"；
 *  - 库升级（修正某个牌号的 E、换一版型钢表）不得静默改变已完成的计算——
 *    计算书的可复现性建立在"文档冻结了输入"之上；
 *  - 缺库插件时项目照常打开、照常计算（物理量已在文档里，ADR-0019 §五），
 *    只失去"从库选择"的便利。
 *
 * 所以这两个转换函数是**纯复制**：返回新对象，不与库条目共享任何可变结构
 * （`params` / `properties` 都做一层复制）。库之后怎么改自己的数据，都影响不到
 * 已经导入的文档实体。
 *
 * ### 二、库条目里**没有**规范强度
 *
 * 材料条目只有 `E / ν / ρ / αT` 这类**物理量**，没有 `fck/fcd/ftk/ftd/fy/fyd`。
 * 强度是**规范对材料的解读**，不是材料的属性：同一个 `C30` 在 GB 与 EN 下
 * 强度不同，钢材 `fy` 还随板厚分组变。强度由规范验算插件在验算时提供，
 * 并连同所用数值写进 `CheckResult.inputs`（[ADR-0018](../../../docs/adr/0018-norm-checks-as-plugins.md) §六）。
 *
 * 条目里若混进这些强度字段，{@link materialFromLibrary} 会**显式拒绝**
 * （不是悄悄丢弃）：静默丢字段会让库作者以为强度已经进了文档。
 *
 * ### 三、`origin` 只用于溯源与去重，**不驱动计算**
 *
 * 派生、求解、验算都不得读 `origin`；删掉它结果也必须一模一样。它只回答两个问题：
 * "这份数据从哪版库、哪条条目来"（计算书溯源）与"是不是已经导入过"（去重）。
 * 任何按 `origin` 分支的计算逻辑都会让"缺库插件时不可算"，
 * 与"导入即快照"直接冲突。
 *
 * ## 库 id 的命名空间
 *
 * 材料库与截面库是两类插件，`id` 各自命名空间：同一个 `id`（如 `gb-cn`）
 * 可以同时是材料库与截面库。注册表内部按 `kind + id` 区分，
 * 所以 {@link LibraryRegistry.get} 在不指定 `kind` 而两个命名空间都登记了同一 id 时
 * **显式失败**——随便返回一个会让"导入材料"读错库，而且错得很难发现。
 */

import { createDisposable } from '@building-in-one/bio-core'
import type { Disposable } from '@building-in-one/bio-core'

import { MATERIAL_KINDS } from './document.ts'
import {
  PRINCIPAL_ANGLE_RANGE,
  SECTION_SHAPE_KINDS,
  createBuiltinSectionShapeRegistry,
  isValidPrincipalAngle,
} from './section-shapes.ts'
import type {
  DefinitionOrigin,
  MaterialDef,
  MaterialKind,
  FrameSectionDef,
  SectionProperties,
  SectionShape,
} from './document.ts'

/** 库的种类：材料库 / 截面库。两者是并列的两类插件（ADR-0019 §一）。 */
export const LIBRARY_KINDS = ['material', 'section'] as const

export type LibraryKind = (typeof LIBRARY_KINDS)[number]

/**
 * 截面形状的运行时清单。
 *
 * **单一来源**是 `section-shapes.ts` 的内置形状表（{@link SECTION_SHAPE_KINDS}）：
 * 类型在运行时不存在，而库条目来自插件（可能是 JS 写的），
 * 导入时必须能拦住拼错的形状；两处各手写一份清单迟早会漂移成
 * "类型里有、运行时清单没有"——那种缺口只在导入时才暴露。
 */
export const SECTION_SHAPES: readonly SectionShape[] = SECTION_SHAPE_KINDS

/**
 * 内置形状注册表：库条目校验与报错用（纯数据 + 纯函数，创建成本可忽略）。
 *
 * 库条目不再自带 `properties`，其 `params` 必须能被某个形状公式算出来，
 * 所以"导入即快照"的前置检查必须落在这里：导入一条派生层算不出来的截面，
 * 价值是零，还不如当场说清楚。
 */
const BUILTIN_SHAPES = createBuiltinSectionShapeRegistry()

/**
 * 一条材料库条目：**只有物理量**，没有任何规范强度（见文件头决定二）。
 *
 * `entryId` 是稳定标识（`'C30'`、`'Q235'`），会原样写进 `origin.entryId`，
 * **同时成为文档里的 `MaterialDef.name`**（导入即快照，见 {@link materialFromLibrary}）。
 * `name` 只是给**库选择列表**的显示名（例如 `'C30 混凝土'`），不进文档。
 */
export interface MaterialLibraryEntry {
  /** 库内唯一、稳定的标识，如 `'C30'`；写进 `origin.entryId`，也是文档实体名。 */
  readonly entryId: string
  /** 显示名（**只用于库选择列表**），允许与 `entryId` 不同；不写进文档实体。 */
  readonly name: string
  /** 材料种类。 */
  readonly kind: MaterialKind
  /** 弹性模量（Pa）。必填：没有 E 的材料没有意义。 */
  readonly E: number
  /** 泊松比，给出时必须在 (0, 0.5) 内。 */
  readonly nu?: number
  /** 质量密度（kg/m³），给出时必须为正。 */
  readonly density?: number
  /** 线膨胀系数（1/K），给出时必须为正。 */
  readonly alphaT?: number
}

/**
 * 一条截面库条目：几何与特性，**不含材料、不含强度**。
 *
 * `entryId` 是稳定标识（`'HW300x300'`），会原样写进 `origin.entryId`，
 * **同时成为文档里的 `FrameSectionDef.name`**；`name` 只是库选择列表的显示名。
 * `params` 与 `FrameSectionDef.params` 同形（单位**米**，界面显示 mm 是 UI 的事）；
 * `properties` 给出时 `A/Iu/Iv/J` 必须齐全且为正。
 */
export interface SectionLibraryEntry {
  /** 库内唯一、稳定的标识，如 `'HW300x300'`；写进 `origin.entryId`，也是文档实体名。 */
  readonly entryId: string
  /** 显示名（**只用于库选择列表**）；不写进文档实体。 */
  readonly name: string
  readonly shape: SectionShape
  /** 形状参数（米）；键名由 `shape` 决定（见 `section-shapes.ts` 的参数表）。 */
  readonly params: Readonly<Record<string, number>>
  /**
   * 截面特性。给出时 `A/Iu/Iv/J` 必须齐全且为正（刚度矩阵的输入）。
   *
   * **可以不给**：`params` 齐全时由内置形状公式（`section-shapes.ts`）计算，
   * 所以库条目通常只给 `params`——写死一份特性等于把公式结果冻结进库数据，
   * 公式修正后库里的旧值就成了第二套真相。
   *
   * 保留该字段是为了表达"公式覆盖不了的规格表精确值"（例如含圆角的型钢表值、
   * 带卷边的冷弯截面）：给出时它是**权威值**，派生不再按参数重算。
   */
  readonly properties?: SectionProperties
  /**
   * 主轴转角（弧度）；符号约定见 `section-shapes.ts` 文件头。
   *
   * 一般由形状公式给出（`angle`/`zed`/`polygon`）；库条目显式给出时以它为准，
   * 用于"规格表给的主轴角与理想几何略有差异"的情况。
   */
  readonly principalAngle?: number
  /** 轮廓点列（米，逆时针）；只对 `shape: 'polygon'` 有意义。 */
  readonly outline?: readonly (readonly [number, number])[]
}

/**
 * 一个库（材料或截面）。
 *
 * 由 `bio-plugin-library-*` 实现并登记进 `ctx.structLibraries`；
 * 库只提供**数据与查询**，不写文档、不碰编辑栈（ADR-0019 §三）。
 *
 * `version` 是"库内容"的版本（如 `'2024-11'`），导入时写进 `origin.libraryVersion`。
 * 它随库数据一起走，用于回答"这份数据从哪版库来"；**不用它做兼容判断**——
 * 导入即快照，旧文档不需要新库。
 */
export interface LibrarySpec<K extends LibraryKind = LibraryKind> {
  /** 库标识，如 `'gb-cn'`；材料库与截面库**各自命名空间**（见文件头）。 */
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

/**
 * 库注册表（`ctx.structLibraries` 的服务面）。
 *
 * 与 `CheckRegistry` / `MetricRegistry` 同构：库插件登记，编排层按 id 取。
 * 注册表本身不认识任何库的内容，只做：
 *
 *  - **按 `kind + id` 去重**：同一命名空间下重复登记直接抛错（两份"gb-cn"
 *    会让导入取到不确定的那一份）；
 *  - 按登记顺序 `list()`；
 *  - 注销（`register` 返回的 `Disposable`）：热重载/改配置时旧库必须真的消失。
 *
 * `get` / `list` / `has` 都接受可选的 `kind`：材料库与截面库**各自命名空间**，
 * 同一个 id 可以两边都存在，所以"只按 id 取"在那种情况下有歧义
 * （见 {@link LibraryRegistry.get} 的说明）。
 */
export interface LibraryRegistry {
  /**
   * 登记一个库。
   *
   * @throws 同一 `kind + id` 已登记时抛出；库的形状不合法（缺 `id`/`version`、
   *         `list`/`get` 不是函数）时也抛出——那是插件实现错误，
   *         装配期就该失败，而不是等到"从库导入"时才发现。
   */
  register(library: LibrarySpec): Disposable
  /** 全部已登记库，**按登记顺序**；给了 `kind` 只列该命名空间。 */
  list(kind?: LibraryKind): readonly LibrarySpec[]
  /**
   * 按 id 取库。
   *
   * @throws 未指定 `kind`、而材料库与截面库两边都有这个 id 时抛出：
   *         返回任意一个都会让调用方读到另一个命名空间的库（导入材料却查了截面库），
   *         这种错误不会在别处报警，只能在这里显式拒绝。
   */
  get(id: string, kind?: LibraryKind): LibrarySpec | undefined
  /** 是否存在该库；给了 `kind` 只查该命名空间。 */
  has(id: string, kind?: LibraryKind): boolean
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
 * 库注册表实现（`ctx.structLibraries` 的实例）。
 *
 * 用普通类而不是 `Service`：cordis 的服务代理对原生私有字段（`#`）不友好，
 * 而注册表实例是**通过 `ctx.provide` 提供的真实对象**，方法都在真实实例上执行
 * （与 `StructSpecializationRegistry` / `MetricRegistry` 同一做法）。
 */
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

/** 材料定义里可以被库提供的那部分（不含 id/origin）。 */
export type MaterialSnapshot = Omit<MaterialDef, 'id' | 'origin'>

/** 截面定义里可以被库提供的那部分（不含 id/origin）。 */
export type SectionSnapshot = Omit<FrameSectionDef, 'id' | 'origin'>

/** 材料定义参与"物理量是否相同"比较的字段（与文档校验器同一口径）。 */
export type MaterialPhysics = Pick<MaterialDef, 'E' | 'nu' | 'density' | 'alphaT'>

/** 截面定义参与"是否同一条定义"比较的字段（与文档校验器同一口径）。 */
export type SectionGeometry = Pick<
  FrameSectionDef,
  'shape' | 'params' | 'properties' | 'principalAngle' | 'outline'
>

/**
 * 把材料库条目**复制**成 `MaterialDef`（不含 `id`，由文档发号）并写 `origin`。
 *
 * 物理量全量复制、不做引用：库之后再改自己的条目，已导入的文档实体**不受影响**。
 * 这是 ADR-0019 §二 的核心语义——库升级不得静默改变历史计算。
 *
 * 条目里**不允许**出现规范强度（`fck/fcd/ftk/ftd/fy/fyd`）：强度归规范插件
 * （ADR-0019 §四）。出现即显式失败，而不是悄悄丢掉——静默丢弃会让库作者
 * 以为强度已经进了文档。
 *
 * `name` 取 `entry.entryId`（牌号本身就是工程师对材料的称呼，如 `'C30'`）：
 * 文档实体名必须是**稳定标识**，而不是可被库作者随手改的显示字符串——
 * 规范插件短期按 `MaterialDef.name` 认牌号、计算书与材料表也按它列项。
 * 条目的显示名 `entry.name`（`'C30 混凝土'`）只留给库选择列表。
 * 若将来需要"显示名 ≠ 牌号"，加 `grade` 字段，而不是把两者揉进 `name`。
 * `origin` 只用于溯源与去重，**不驱动任何计算**。
 *
 * @throws 库不是材料库、条目缺字段/数值非正/泊松比越界/带强度字段时抛出，
 *         消息列出全部问题与来源库，便于库作者一次改完。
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
  const problems = materialEntryProblems(entry)
  if (problems.length > 0) {
    throw entryError(library, entry, problems)
  }

  return {
    name: entry.entryId,
    kind: entry.kind,
    E: entry.E,
    // 逐字段条件展开：`exactOptionalPropertyTypes` 下不能把 `undefined` 写进可选字段，
    // 而且"没给"与"给了 undefined"在文档里必须是同一个形状。
    ...(entry.nu === undefined ? {} : { nu: entry.nu }),
    ...(entry.density === undefined ? {} : { density: entry.density }),
    ...(entry.alphaT === undefined ? {} : { alphaT: entry.alphaT }),
    origin: libraryOriginOf(library, entry.entryId),
  }
}

/**
 * 把截面库条目**复制**成 `FrameSectionDef`（不含 `id`）并写 `origin`。
 *
 * `params`、`properties` 与 `outline` 做一层复制：库的条目对象通常被多个调用方共享，
 * 不复制的话，任何一处改动库数据都会改到已导入的文档实体，
 * 等于绕过撤销栈修改历史输入。数值本身是原始类型，浅复制已经足够
 * （`outline` 的每个点也要复制，否则外部改数组仍会串到文档）。
 *
 * `name` 同样取 `entry.entryId`（`'HW300x300'` 就是工程上的型号写法）：
 * 文档实体名是稳定标识，显示名 `entry.name`（`'HW300×300 H 型钢'`）只给选择列表。
 *
 * 条目允许**只给 `params`**：截面特性由 `section-shapes.ts` 的形状公式算。
 * 因此导入前的检查是"这个形状的参数齐不齐、能不能算"，而不是"有没有写死特性"；
 * 算不出来的条目仍然显式失败（导入一个派生不出来的截面没有意义）。
 *
 * @throws 库不是截面库、条目缺字段/形状未知/参数缺失或非正/特性不全/
 *         `principalAngle` 越界/多边形缺轮廓、或形状是 `composite`（组合截面
 *         需要 `parts`，库条目表达不了，导入会是空壳）时抛出。
 */
export function sectionFromLibrary(
  library: LibrarySpec<'section'>,
  entry: SectionLibraryEntry,
): SectionSnapshot & { readonly origin: DefinitionOrigin } {
  if (library.kind !== 'section') {
    throw new Error(
      `sectionFromLibrary 只能转换截面库，收到的是${library.kind === 'material' ? '材料' : '未知'}库 ` +
        `${JSON.stringify(library.id)}；请用 materialFromLibrary 转换材料库条目。`,
    )
  }
  const problems = sectionEntryProblems(entry)
  if (problems.length > 0) {
    throw entryError(library, entry, problems)
  }

  return {
    name: entry.entryId,
    shape: entry.shape,
    params: { ...entry.params },
    ...(entry.properties === undefined ? {} : { properties: { ...entry.properties } }),
    ...(entry.principalAngle === undefined ? {} : { principalAngle: entry.principalAngle }),
    ...(entry.outline === undefined
      ? {}
      : { outline: entry.outline.map(([x, y]) => [x, y] as const) }),
    origin: libraryOriginOf(library, entry.entryId),
  }
}

/**
 * 两条材料定义的**物理量**是否完全相同（`E / ν / ρ / αT`）。
 *
 * **唯一实现**：`validate-document.ts` 的"该材料来自库，但已被手工修改"判定
 * 直接 import 本函数，不再有第二份副本——两边漂移会让"校验器说没改、导入却认为
 * 改过"分裂出两条定义，排查成本极高。
 * 不比较 `name`（名字被用户改过不算改物理量）与 `id`（同一实体的不同代号）。
 */
export function sameMaterialPhysics(a: MaterialPhysics, b: MaterialPhysics): boolean {
  return a.E === b.E && a.nu === b.nu && a.density === b.density && a.alphaT === b.alphaT
}

/**
 * 两条截面定义的**形状/参数/特性/主轴方向**是否完全相同。
 *
 * **唯一实现**（理由同上）：`validate-document.ts` 直接 import 本函数。
 * 参数按"键集合 + 逐值"比较，特性按 `SectionProperties` 的已知键比较，
 * 轮廓按点列逐个比较。
 *
 * `principalAngle` 与 `outline` 必须参与比较：它们**影响求解结果**
 * （主轴方向决定弯曲刚度分配到哪个方向、轮廓决定多边形截面），
 * 漏比会把"手工改过主轴角/轮廓"误判成"没改过"，导入去重就失效了。
 */
export function sameSectionDefinition(a: SectionGeometry, b: SectionGeometry): boolean {
  return (
    a.shape === b.shape &&
    sameNumberRecord(a.params, b.params) &&
    sameSectionProperties(a.properties, b.properties) &&
    a.principalAngle === b.principalAngle &&
    sameOutline(a.outline, b.outline)
  )
}

/* ─────────────────────────── 内部工具 ─────────────────────────── */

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

/** 条目里出现这些字段说明库把"规范强度"塞进了材料库（ADR-0019 §二/§四）。 */
const FORBIDDEN_STRENGTH_FIELDS = ['fck', 'fcd', 'ftk', 'ftd', 'fy', 'fyd'] as const

function materialEntryProblems(entry: MaterialLibraryEntry): readonly string[] {
  if (!isRecord(entry)) return ['条目必须是对象']
  const problems: string[] = []

  if (!isNonEmptyString(entry['entryId'])) problems.push('entryId 必须是非空字符串（写进 origin，用于溯源）')
  if (!isNonEmptyString(entry['name'])) problems.push('name 必须是非空字符串（显示名）')
  if (!includesValue(MATERIAL_KINDS, entry['kind'])) {
    problems.push(`kind 必须是 ${MATERIAL_KINDS.join(' / ')}（实际 ${describeValue(entry['kind'])}）`)
  }
  if (!isPositiveNumber(entry['E'])) {
    problems.push(`E 必须是正的有限数值（Pa），实际 ${describeValue(entry['E'])}；没有 E 的材料无法参与刚度计算`)
  }
  if (entry['nu'] !== undefined && !(isPositiveNumber(entry['nu']) && entry['nu'] < 0.5)) {
    problems.push(`nu 给出时必须在 (0, 0.5) 内，实际 ${describeValue(entry['nu'])}`)
  }
  if (entry['density'] !== undefined && !isPositiveNumber(entry['density'])) {
    problems.push(`density 给出时必须是正的有限数值（kg/m³），实际 ${describeValue(entry['density'])}`)
  }
  if (entry['alphaT'] !== undefined && !isPositiveNumber(entry['alphaT'])) {
    problems.push(`alphaT 给出时必须是正的有限数值（1/K），实际 ${describeValue(entry['alphaT'])}`)
  }

  const strengths = FORBIDDEN_STRENGTH_FIELDS.filter((key) => Object.hasOwn(entry, key))
  if (strengths.length > 0) {
    problems.push(
      `材料库条目不得携带规范强度字段（${strengths.join(' / ')}）：强度归规范插件，` +
        '同一个牌号在 GB/EN 下强度不同（ADR-0019 §二、§四）；请从库数据中删除这些字段',
    )
  }

  return problems
}

/**
 * 截面库条目自检。
 *
 * 检查口径与文档校验器一致：**形状必须能被内置公式解释**，`params` 按形状的
 * 参数表校验（必需项齐全、数值为正、没有拼错的键）；`properties` 给出时
 * `A/Iu/Iv/J` 必须齐全；`principalAngle` 必须落在合法区间；多边形必须有轮廓。
 *
 * 与文档校验器的级别不同：这里是**导入前**的质量门，拼错的参数键直接算错误
 * （导入一条算不出来的截面没有意义）；文档校验器对"未知参数键"只报 warning，
 * 因为已存在文档不能因为多了个字段就打不开。
 *
 * `composite` 一律拒绝：组合截面是"几何构成（parts） + 材料"的组合，不是一种
 * 可复用的标准型号；库条目没有 `parts`，导入只会得到一张空壳。
 */
function sectionEntryProblems(entry: SectionLibraryEntry): readonly string[] {
  if (!isRecord(entry)) return ['条目必须是对象']
  const problems: string[] = []

  if (!isNonEmptyString(entry['entryId'])) problems.push('entryId 必须是非空字符串（写进 origin，用于溯源）')
  if (!isNonEmptyString(entry['name'])) problems.push('name 必须是非空字符串（显示名）')

  const shape = entry['shape']
  const spec = includesValue(SECTION_SHAPES, shape) ? BUILTIN_SHAPES.get(shape) : undefined
  if (shape === 'composite') {
    // 组合截面需要 `parts`，而库条目（`SectionLibraryEntry`）没有这个字段：
    // 导入后只会得到一张没有分区的空壳，派生时才发现"算不出来"。
    // 这里**显式拒绝**，并指向正确的构造方式（直接在文档里建 FrameSectionDef）。
    problems.push(
      '组合截面不能来自截面库：库条目没有 parts 字段，导入只会得到没有分区的空壳；' +
        '请直接在文档里创建 shape = composite 的 FrameSectionDef 并给出 parts' +
        '（复合截面是"几何构成 + 材料"的组合，不是一种可复用的标准型号）',
    )
  } else if (!includesValue(SECTION_SHAPES, shape)) {
    problems.push(`shape 必须是 ${SECTION_SHAPES.join(' / ')}（实际 ${describeValue(shape)}）`)
  } else if (spec === undefined) {
    problems.push(`形状 ${describeValue(shape)} 在运行时清单里，但没有登记计算公式（内置形状表缺项）`)
  }

  const params = entry['params']
  if (!isRecord(params)) {
    problems.push('params 必须是对象（键名由 shape 决定，单位米）')
  } else {
    const bad = Object.entries(params).filter(([, value]) => !isPositiveNumber(value))
    if (bad.length > 0) {
      problems.push(
        `params 的每个值都必须是正的有限数值（米），这些不合法：` +
          bad.map(([key, value]) => `${key}=${describeValue(value)}`).join(' / ') +
          '；尺寸为 0/负/NaN 会让刚度矩阵失去物理意义',
      )
    }
    if (spec !== undefined) {
      const missing = Object.entries(spec.params)
        .filter(([key, meta]) => meta.required && !isPositiveNumber(params[key]))
        .map(([key, meta]) => `${key}（${meta.label}）`)
      if (missing.length > 0) {
        problems.push(
          `形状 ${shape} 的必需参数缺失或不是正数：${missing.join(' / ')}；` +
            '缺尺寸就算不出 A/Iu/Iv/J，请补上这些参数（米），或改为直接给出 properties',
        )
      }
      const unknown = Object.keys(params).filter((key) => !Object.hasOwn(spec.params, key))
      if (unknown.length > 0) {
        problems.push(
          `形状 ${shape} 不认识这些参数键：${unknown.join(' / ')}；` +
            `可用参数：${Object.keys(spec.params).join(' / ')}。` +
            '拼错的键会被公式忽略，然后以"缺必填参数"的形式报出来——不如在这里直接点名',
        )
      }
    }
  }

  if (spec?.kind === 'polygon') {
    const outline = entry['outline']
    if (!Array.isArray(outline) || outline.length < 3) {
      problems.push(
        '多边形截面必须给出至少 3 个轮廓点：轮廓点写在条目顶层 outline 字段' +
          '（米、逆时针的 [x, y] 数组），而不是塞进 params——参数表是"名字 → 数值"，放不下点列',
      )
    } else {
      const bad = outline.findIndex(
        (point) =>
          !Array.isArray(point) ||
          point.length !== 2 ||
          !point.every((value) => typeof value === 'number' && Number.isFinite(value)),
      )
      if (bad >= 0) {
        problems.push(`outline 第 ${bad + 1} 个点必须是 2 个有限数值（米）`)
      }
    }
  }

  if (entry['principalAngle'] !== undefined && !isValidPrincipalAngle(entry['principalAngle'])) {
    problems.push(
      `principalAngle=${describeValue(entry['principalAngle'])} 必须是有限数且在 ${PRINCIPAL_ANGLE_RANGE} 内` +
        '（弧度，主轴转角）；单位写成角度或超出半圈都会让弯曲刚度分配到错误方向',
    )
  }

  const properties = entry['properties']
  if (properties !== undefined) {
    if (!isRecord(properties)) {
      problems.push('properties 给出时必须是对象')
    } else {
      const required = ['A', 'Iu', 'Iv', 'J'] as const
      const missing = required.filter((key) => !isPositiveNumber(properties[key]))
      if (missing.length > 0) {
        problems.push(
          `properties 中 ${missing.join(' / ')} 缺失或不是正数：` +
            '给出 properties 时 A/Iu/Iv/J 必须齐全且 > 0，否则刚度矩阵无据可依',
        )
      }
      // `h`（截面高度，温度梯度用）与其它可选项不同：它**不进刚度矩阵**，只服务
      // `κ = −α·ΔT/h`。但库条目是导入前的数据，0 / 负数 / NaN 会让热曲率发散或
      // 反向，所以同样按"正的有限数"拦在这里，而不是等派生层去发现。
      const optional = ['Wu', 'Wv', 'WplU', 'WplV', 'Asu', 'Asv', 'gammaU', 'gammaV', 'h'] as const
      const badOptional = optional.filter(
        (key) => properties[key] !== undefined && !isPositiveNumber(properties[key]),
      )
      if (badOptional.length > 0) {
        problems.push(`properties 中 ${badOptional.join(' / ')} 给出时必须为正的有限数值`)
      }
    }
  }

  return problems
}

function isPositiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function sameNumberRecord(a: unknown, b: unknown): boolean {
  if (!isRecord(a) || !isRecord(b)) return a === b
  const aKeys = Object.keys(a)
  if (aKeys.length !== Object.keys(b).length) return false
  return aKeys.every((key) => Object.hasOwn(b, key) && a[key] === b[key])
}

/**
 * 与 `SectionProperties` 的字段一一对应；新增字段时必须同步这里（否则去重会漏判）。
 *
 * `h`（截面高度）必须参与比较，哪怕它不进刚度矩阵：它决定温度梯度产生的
 * 自由曲率 `κ = −α·ΔT/h`，两条只有 `h` 不同的截面算出来的热内力不同。
 * 漏掉它会把"高 300 mm 与高 600 mm 的截面"判成重复，去重时静默丢掉其中一条。
 */
const SECTION_PROPERTY_KEYS = [
  'A',
  'Iu',
  'Iv',
  'J',
  'Wu',
  'Wv',
  'WplU',
  'WplV',
  'Asu',
  'Asv',
  'gammaU',
  'gammaV',
  'h',
] as const

function sameSectionProperties(a: unknown, b: unknown): boolean {
  if (!isRecord(a) || !isRecord(b)) return a === b
  return SECTION_PROPERTY_KEYS.every((key) => a[key] === b[key])
}

/**
 * 两条截面轮廓是否**逐点**相同（含"都没给"与"只有一个给了"两种情形）。
 *
 * 必须逐点比：轮廓决定多边形截面的 A/Iu/Iv/J，改一个点就换了一个截面。
 * 比较前先做形状守卫——运行时数据可能是 `null`/标量，`JSON.stringify` 比较
 * 在键序上不稳，而这里数组顺序本身就是语义。
 */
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
