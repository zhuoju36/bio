/**
 * 混凝土设计插件的**领域类型**。
 *
 * 这一层只有数据形状，不含公式、不读文件、不碰 cordis：
 * 公式在 `codes.ts` / `flexure.ts` / `column.ts` / `shear.ts`，
 * 持久化在 `sidecar.ts`，编排在 `design.ts`，HTTP 在 `http.ts`。
 *
 * ## 为什么设计参数不写进基础文档
 *
 * 「首选项 + 设计组 + 构件覆盖项」是**设计工具的参数**，不是结构模型本身：
 * 同一份梁柱几何可以按不同抗震等级、不同混凝土/钢筋强度、不同保护层反复
 * 试算。把它们写进 `ProjectDocument` 会强迫基础文档升版，而且禁用本插件后
 * 这些字段会变成无人理解的死数据。因此本插件用**自有 sidecar**
 * （`<DATA_DIR>/concrete-design/<guid>.json`）按文档 guid 保存，基础文档
 * schema 与版本一律不动。
 */

/** 插件 id（与 profile 清单、客户端模块 id 一致）。 */
export const CONCRETE_PLUGIN_ID = 'bio-plugin-concrete-design'

/** 能力标签：声明「本插件提供混凝土设计能力」，给人看、可索引。 */
export const CONCRETE_CAPABILITY = 'struct.concrete-design'

/** sidecar 文件格式版本。格式变化必须换它，旧读取方显式拒绝而不是误读。 */
export const CONCRETE_SIDECAR_VERSION = 1

/* ───────────────────────────── 规范与枚举 ───────────────────────────── */

/** 正截面/斜截面计算主规范。 */
export const CONCRETE_CODE_VERSION = 'GB 50010-2010（2015年版）' as const

/** 本插件引用的规范版本全集（报告与工具说明原样展示）。 */
export const CONCRETE_CODE_VERSION_LABEL =
  'GB 50010-2010（2015年版）/ GB 55008-2021 / GB/T 50011-2010（2024年版）/ JGJ 3-2010'

/** 结构体系（轴压比限值按它分档；首版只区分框架类与其它）。 */
export const STRUCTURAL_SYSTEMS = ['框架', '框架-剪力墙', '其他'] as const
export type StructuralSystem = (typeof STRUCTURAL_SYSTEMS)[number]

/** 抗震设防类别（GB 55002-2021 第 2.0.1 条）。 */
export const SEISMIC_CATEGORIES = ['甲类', '乙类', '丙类', '丁类'] as const
export type SeismicCategory = (typeof SEISMIC_CATEGORIES)[number]

/** 抗震等级（GB/T 50011-2010 第 6 章构造限值按它分档）。 */
export const SEISMIC_GRADES = ['一级', '二级', '三级', '四级', '非抗震'] as const
export type SeismicGrade = (typeof SEISMIC_GRADES)[number]

/** 混凝土强度等级（GB 50010-2010 表 4.1.4-1/-2 收录 C20–C60）。 */
export const CONCRETE_GRADES = ['C20', 'C25', 'C30', 'C35', 'C40', 'C45', 'C50', 'C55', 'C60'] as const
export type ConcreteGrade = (typeof CONCRETE_GRADES)[number]

/** 普通钢筋牌号（首版只收录三种常用牌号；不猜 HRB335/HRB500E 等）。 */
export const REBAR_GRADES = ['HPB300', 'HRB400', 'HRB500'] as const
export type RebarGrade = (typeof REBAR_GRADES)[number]

/* ───────────────────────────── 截面 ───────────────────────────── */

/**
 * 设计截面（覆盖项里的「截面 b/h」）。
 *
 * 单位**米**，与 `bio-struct-analysis` 的 `FrameSectionDef.params` 一致。
 * 首版只做矩形；圆形/型钢混凝土等由入口显式拒绝。
 */
export interface ConcreteSectionSpec {
  readonly shape: 'rect'
  readonly b: number
  readonly h: number
}

/* ───────────────────────────── 首选项 ───────────────────────────── */

/**
 * 全局首选项。
 *
 * **所有字段都有默认值**（见 `defaultPreferences()`）：设计软件里「没填」
 * 不等于「零」，默认值必须可解释、可在报告里复现。
 */
export interface ConcretePreferences {
  readonly codeVersion: typeof CONCRETE_CODE_VERSION
  readonly structuralSystem: StructuralSystem
  readonly seismicCategory: SeismicCategory
  readonly seismicGrade: SeismicGrade
  /** 默认混凝土强度等级。 */
  readonly concreteGrade: ConcreteGrade
  /** 默认纵筋牌号。 */
  readonly longitudinalGrade: RebarGrade
  /** 默认箍筋牌号。 */
  readonly stirrupGrade: RebarGrade
  /** 默认混凝土保护层厚度（mm）。 */
  readonly coverMm: number
  /** 默认截面有效高度扣减 as（mm，受拉钢筋合力点至受拉边缘）。 */
  readonly defaultAsMm: number
  /** 默认纵筋配筋率（%，受弯按 b·h0、受压按 b·h 计）。 */
  readonly defaultLongitudinalRatio: number
  /** 默认箍筋面积配筋率（%，ρsv = Asv/(b·s)）。 */
  readonly defaultStirrupRatio: number
  /** D/C 限值（0.5–1.0；用户可比规范更严，不能更松）。 */
  readonly dcLimit: number
  /** 是否对含地震作用的组合乘 γRE（GB/T 50011-2010 表 5.4.2）。 */
  readonly considerSeismic: boolean
  /** 高层开关；打开后追加 JGJ 3-2010 的构造限值。 */
  readonly highRise: boolean
}

/* ───────────────────────── 设计组 / 构件覆盖 ───────────────────────── */

/**
 * 一组可覆盖字段。
 *
 * 设计组与构件覆盖**共用**这个形状：解析优先级是
 * `构件覆盖 > 设计组 > 首选项`，每个字段独立继承（不像整体替换）。
 * 字段缺省 = 继承上一层；`null` 只用于「显式恢复自动」的字段
 * （b/h 用文档截面、as/cover/等级用首选项），这样「覆盖为自动」与
 * 「没有覆盖」在 UI 上可区分。
 */
export interface DesignFields {
  /** 截面宽度（m）；null = 用文档矩形截面。 */
  readonly b?: number | null
  /** 截面高度（m）；null = 用文档矩形截面。 */
  readonly h?: number | null
  /** 受拉钢筋合力点至受拉边缘距离（mm）。 */
  readonly as?: number | null
  /** 保护层厚度（mm）。 */
  readonly coverMm?: number | null
  readonly concreteGrade?: ConcreteGrade | null
  readonly longitudinalGrade?: RebarGrade | null
  readonly stirrupGrade?: RebarGrade | null
  readonly seismicGrade?: SeismicGrade
  readonly dcLimit?: number
}

/** 设计组。`overrides` 的键是构件 id 的字符串形式（JSON 键只能是字符串）。 */
export interface DesignGroup {
  readonly id: string
  readonly name: string
  readonly memberIds: readonly number[]
  readonly overrides: Readonly<Record<string, DesignFields>>
}

/** 构件覆盖项：按构件 id 的字符串形式索引。 */
export type MemberOverrides = Readonly<Record<string, DesignFields>>

/* ───────────────────────────── sidecar ───────────────────────────── */

/** sidecar 文件的完整内容。 */
export interface ConcreteSidecar {
  readonly formatVersion: typeof CONCRETE_SIDECAR_VERSION
  /** 绑定的文档 guid。guid 变了就不复用（宁可丢参数，不把 A 项目的参数套到 B 项目）。 */
  readonly documentGuid: string
  readonly preferences: ConcretePreferences
  readonly groups: readonly DesignGroup[]
  readonly memberOverrides: MemberOverrides
  /** ISO-8601；只用于展示「上次保存」，不参与结果绑定。 */
  readonly updatedAt: string
}

/* ───────────────────────── 解析后的构件参数 ───────────────────────── */

/** 单个字段的来源：首选项 / 设计组 / 构件覆盖。 */
export type DesignFieldSource = 'preference' | 'group' | 'override'

/** 一个字段在三个层级上的取值，用于 UI 的「默认/组/覆盖/恢复继承」表格。 */
export interface ResolvedField<T> {
  readonly field: string
  readonly label: string
  readonly defaultValue: T
  readonly groupValue: T | undefined
  readonly overrideValue: T | undefined
  readonly effectiveValue: T
  readonly source: DesignFieldSource
}

/** 单个构件的完整解析结果（b/h 已按文档截面/覆盖项解析）。 */
export interface ResolvedMemberDesign {
  readonly memberId: number
  readonly groupId?: string
  readonly groupName?: string
  /** 截面宽度（m）；文档截面缺失且没有覆盖时为 null。 */
  readonly b: number | null
  /** 截面高度（m）。 */
  readonly h: number | null
  readonly asMm: number
  readonly coverMm: number
  readonly concreteGrade: ConcreteGrade
  readonly longitudinalGrade: RebarGrade
  readonly stirrupGrade: RebarGrade
  readonly seismicGrade: SeismicGrade
  readonly dcLimit: number
  /** 每个字段的来源（键与 {@link DesignFields} 同名）。 */
  readonly sources: Readonly<Record<string, DesignFieldSource>>
  /** UI 表格：三层取值与生效值。 */
  readonly fields: readonly ResolvedField<unknown>[]
}

/* ───────────────────────────── 验算结果 ───────────────────────────── */

/** 单条判据的三态。`skipped` 必须带可操作原因（不静默降级）。 */
export type CheckStatus = 'pass' | 'fail' | 'skipped'

/** 一条判据在一个站/组合上的结果。 */
export interface ConcreteCheckResult {
  /** 判据 id，如 `gb50010-2010.6.2.10`。 */
  readonly id: string
  /**
   * 含反应谱包络组合里的来源分支（ADR-0075）：`min` / `max`。
   * 普通静力组合不写这个键；包络组合逐判据取两支中更不利的一支。
   */
  readonly envelopeBranch?: 'min' | 'max'
  readonly label: string
  /** 规范条文号（写进结果表与报告）。 */
  readonly provision: string
  /** 强制规范底线（GB 55008-2021 条号）；空数组 = 该判据无直接强条对应。 */
  readonly mandatory: readonly string[]
  readonly status: CheckStatus
  /** 需求/能力比；`skipped` 时为 null（不补 0）。 */
  readonly dc: number | null
  /** 需求（面积/应力/比值等，单位见 unit）。 */
  readonly demand?: number
  /** 能力（面积/应力/限值等）；`skipped` 时缺省。 */
  readonly capacity?: number
  /** demand/capacity 的单位说明（如 `mm²`、`-`、`%`）。 */
  readonly unit?: string
  /** 写进计算书的输入快照（fc/fy/ξ/ξb/e/As 等）。 */
  readonly inputs: Readonly<Record<string, unknown>>
  /** 失败/跳过时的可操作说明。 */
  readonly reason?: string
}

/** 一个组合下的站结果。 */
export interface StationCombinationResult {
  readonly combination: string
  /**
   * 结果分支语义（ADR-0075）：`static` = 普通静力组合；`envelope` = 含反应谱的
   * 逐分量 min/max 包络。它不是文档组合的 kind（仍是 `linear-add`）。
   * 缺省按普通静力组合读取；新结果总会写出。
   */
  readonly combinationKind?: 'static' | 'envelope'
  /** 包络组合本行内力取自哪一支；普通组合不写。 */
  readonly envelopeBranch?: 'min' | 'max'
  /** 该组合是否含地震作用（自动识别；见 `seismic.ts`）。 */
  readonly seismic: boolean
  /** 本组合采用的 γRE（1 表示未调整）。 */
  readonly gammaRE: number
  /** 轴力（N，拉为正）。 */
  readonly N: number
  /** 强轴弯矩（N·m，取截面 My）。 */
  readonly Mx: number
  /** 弱轴弯矩（N·m，取截面 Mz）。 */
  readonly My: number
  /** 强轴剪力（N）。 */
  readonly Vz: number
  /** 弱轴剪力（N）。 */
  readonly Vy: number
  /**
   * 本组合需要的纵筋面积（梁为受拉侧，柱为对称单侧）。
   *
   * 柱双向偏压（6.2.21）按**承载力复核**口径，不反算所需 As，这里为 null；
   * 此时 D/C 见 `gb50010-2010.6.2.21` 判据（NDesign/Nu），不是 As 需求比。
   */
  readonly asRequired: number | null
  /**
   * 本组合需要的全部纵筋面积（梁=asRequired，柱=2×单侧）。
   * 柱双向偏压（6.2.21）承载力复核口径下为 null。
   */
  readonly asRequiredTotal: number | null
  /** 本组合需要的箍筋 Asv/s（mm²/mm）。 */
  readonly asvRequired: number | null
  /** 设计纵筋配筋率（%）。 */
  readonly rho: number | null
  readonly checks: readonly ConcreteCheckResult[]
  /** 本组合所有判据的最大 D/C；全 skipped 时为 null。 */
  readonly dc: number | null
  /** 控制判据 id；无可用判据时为 null。 */
  readonly governingCheckId: string | null
}

/** 一个站的验算结果（跨组合）。 */
export interface ConcreteStationResult {
  /** 距 i 端距离（m）。 */
  readonly station: number
  /** 0–1 的相对位置。 */
  readonly ratio: number
  readonly combinations: readonly StationCombinationResult[]
}

/** 纵筋建议（可选输出）。 */
export interface BarRecommendation {
  /** 根数。 */
  readonly count: number
  /** 直径（mm）。 */
  readonly diameterMm: number
  /** 实配面积（mm²）。 */
  readonly areaMm2: number
  /** 一层/周边布置的净间距（mm）；无法布置时为 null。 */
  readonly clearSpacingMm: number | null
  /** 布置说明/拒绝原因。 */
  readonly note: string
}

/** 箍筋建议（可选输出）。 */
export interface StirrupRecommendation {
  /** 直径（mm）。 */
  readonly diameterMm: number
  /** 肢数。 */
  readonly legs: number
  /** 间距（mm）。 */
  readonly spacingMm: number
  /** 实配 Asv/s（mm²/mm）。 */
  readonly asvPerS: number
  /** 布置说明/拒绝原因。 */
  readonly note: string
}

/** 一个构件的验算结果。 */
export interface ConcreteMemberResult {
  readonly memberId: number
  readonly name: string
  readonly groupName?: string
  readonly role: 'beam' | 'column'
  /** 构件两端点（米，全局坐标）；D/C 云图投影用。 */
  readonly points: readonly [readonly [number, number, number], readonly [number, number, number]]
  readonly sectionLabel: string
  /** 截面宽度/高度（m）。 */
  readonly b: number
  readonly h: number
  /** 有效高度（m）。 */
  readonly h0: number
  readonly asMm: number
  readonly coverMm: number
  readonly concreteGrade: ConcreteGrade
  /** 混凝土轴心抗压/抗拉强度设计值（Pa）。 */
  readonly fc: number
  readonly ft: number
  readonly longitudinalGrade: RebarGrade
  /** 纵筋抗拉强度设计值（Pa）。 */
  readonly fy: number
  readonly stirrupGrade: RebarGrade
  /** 箍筋抗拉强度设计值（Pa）。 */
  readonly fyv: number
  readonly seismicGrade: SeismicGrade
  /** 最小/最大纵筋配筋率（%）。 */
  readonly rhoMin: number
  readonly rhoMax: number
  /** 推荐纵筋/箍筋（首版可选输出；无法布置时为 null + note）。 */
  readonly longitudinalBars: BarRecommendation | null
  readonly stirrups: StirrupRecommendation | null
  /** 本构件全部站/组合里的控制项。 */
  readonly governing: GoverningCheck | null
  readonly stations: readonly ConcreteStationResult[]
  readonly warnings: readonly string[]
}

/** 控制项（结果表「控制」列 + 详情面板）。 */
export interface GoverningCheck {
  readonly memberId: number
  readonly station: number
  readonly ratio: number
  readonly combination: string
  /** 控制项来自普通静力组合还是含反应谱的包络组合（ADR-0075）。 */
  readonly combinationKind?: 'static' | 'envelope'
  /** 控制项来自包络的 min / max 哪一支；普通组合不写。 */
  readonly envelopeBranch?: 'min' | 'max'
  readonly checkId: string
  readonly checkLabel: string
  readonly provision: string
  readonly dc: number
  /** 需求/能力（单位见 check 的 unit，不在这里重复）。 */
  readonly demand: Readonly<Record<string, number>>
  readonly capacity: Readonly<Record<string, number>>
  readonly seismic: boolean
  readonly gammaRE: number
}

/** 一次验算的汇总。 */
export interface ConcreteDesignSummary {
  readonly memberCount: number
  readonly checkedMemberCount: number
  readonly stationCount: number
  readonly combinationCount: number
  readonly checkCount: number
  readonly passCount: number
  readonly failCount: number
  readonly skipCount: number
  readonly maxDc: number | null
  readonly maxDcMemberId: number | null
  readonly maxDcCombination: string | null
  /** 整根跳过（不适用/数据缺失）的构件数。 */
  readonly skippedMemberCount: number
  /**
   * 在 `members` 里、但没有任何可用控制判据（`governing === null`）的构件数。
   *
   * 这类构件不是"全部通过"：典型是全部站/组合都被梁双向受力等判据跳过。
   * 与整根跳过的 `skippedMemberCount` 相加才是"没有得到验算结果的构件"。
   */
  readonly noResultMemberCount: number
  /**
   * 无结果/跳过的主要原因分类（按受影响构件数降序）。
   *
   * 只收"影响得到结论"的原因（双向受力、二阶效应、轴力为拉等），
   * 不收"规范不适用"的判据级跳过（如非抗震截面无轴压比限值）；
   * 后者仍计入 `skipCount`。每条带一条代表性原因，完整原因查
   * `/api/concrete/detail` 或 `/api/concrete/query?view=system`。
   */
  readonly skipReasons: readonly ConcreteSkipReasonCount[]
}

/** 跳过/无结果原因分类（摘要用；直接可显示，不与具体判据 id 绑定）。 */
export type ConcreteSkipCategory =
  | 'biaxial'
  | 'second-order'
  | 'column-tension'
  | 'beam-axial-tension'
  | 'unsupported-section'
  | 'unsupported-material'
  | 'unsupported-member'
  | 'missing-elements'
  | 'no-forces'
  | 'check-error'
  | 'other'

/** 一类跳过/无结果原因的计数。 */
export interface ConcreteSkipReasonCount {
  readonly category: ConcreteSkipCategory
  readonly label: string
  /** 受影响构件数（同一构件多次命中只计一次）。 */
  readonly memberCount: number
  /** 判据级跳过次数；整根跳过（没有判据级记录）时缺省。 */
  readonly checkCount?: number
  /** 一条代表性原因，可直接显示；不是全部原因。 */
  readonly reason: string
}

/** 被整根跳过的构件（不适用 / 数据缺失），必须带原因。 */
export interface SkippedMember {
  readonly memberId: number
  readonly name: string
  readonly reason: string
}

/** 一次完整的设计结果（绑定求解结果的 inputHash）。 */
export interface ConcreteDesignResult {
  readonly documentGuid: string
  /** 绑定的求解结果 `AnalysisRun.inputHash`；文档/结果一变就失效。 */
  readonly inputHash: string
  readonly generatedAt: string
  readonly preferences: ConcretePreferences
  readonly members: readonly ConcreteMemberResult[]
  readonly skippedMembers: readonly SkippedMember[]
  readonly summary: ConcreteDesignSummary
  /** 本次实际参与包络的组合名（按文档顺序）。 */
  readonly combinations: readonly string[]
  /** 体系级/超范围项：不参与构件 D/C，但必须显示。 */
  readonly systemChecks: readonly ConcreteCheckResult[]
  /** 数据来源与限制（报告开头必须原样保留）。 */
  readonly notes: readonly string[]
}

/**
 * 摘要视图里的一根构件：保留 UI/云图需要的标识、几何与控制项，
 * **不含** `stations`（逐站/逐组合/逐判据明细）与逐组合 warnings。
 *
 * 明细按构件走 `GET /api/concrete/detail?memberId=`；
 * 结果行/统计/体系项走 `GET /api/concrete/query`。
 */
export interface ConcreteMemberOverview {
  readonly memberId: number
  readonly name: string
  readonly groupName?: string
  readonly role: 'beam' | 'column'
  /** 构件两端点（米，全局坐标）；D/C 云图投影用。 */
  readonly points: readonly [readonly [number, number, number], readonly [number, number, number]]
  readonly sectionLabel: string
  readonly concreteGrade: ConcreteGrade
  readonly longitudinalGrade: RebarGrade
  readonly stirrupGrade: RebarGrade
  readonly seismicGrade: SeismicGrade
  readonly rhoMin: number
  readonly rhoMax: number
  readonly longitudinalBars: BarRecommendation | null
  readonly stirrups: StirrupRecommendation | null
  readonly governing: GoverningCheck | null
}

/**
 * 验算结果的**摘要视图**：`/api/concrete/run` 默认响应与
 * `GET /api/concrete/state?view=summary` 里的 `result`。
 *
 * 结构与 {@link ConcreteDesignResult} 同形，但每根构件只有
 * {@link ConcreteMemberOverview}（没有 `stations`），所以响应大小与
 * 构件数线性相关，不随"构件 × 组合 × 站"爆炸。需要逐站/逐判据时
 * 按构件取 `/api/concrete/detail`，或用 `/api/concrete/query` 分页取行。
 * 旧的全量结构仍可通过 `GET /api/concrete/result`（或 run `{full:true}`）
 * 显式获取；那会重新带上 `stations`，大模型下可能很大。
 */
export interface ConcreteDesignResultOverview {
  /** 明确标记这是摘要视图，不是"没有站/组合结果"。 */
  readonly compact: true
  readonly documentGuid: string
  readonly inputHash: string
  readonly generatedAt: string
  readonly preferences: ConcretePreferences
  readonly members: readonly ConcreteMemberOverview[]
  readonly skippedMembers: readonly SkippedMember[]
  readonly summary: ConcreteDesignSummary
  readonly combinations: readonly string[]
  readonly systemChecks: readonly ConcreteCheckResult[]
  readonly notes: readonly string[]
}

/** 摘要响应的明细/分页入口（避免客户端自己猜路由与上限）。 */
export interface ConcreteResultDetailReference {
  /** 单构件完整明细；把 `{memberId}` 替换成构件 id。 */
  readonly member: string
  /** 分页结果行；把 `{view}`/`{offset}`/`{limit}` 替换成实际参数。 */
  readonly query: string
  /** 支持的查询视图。 */
  readonly views: readonly string[]
  readonly defaultLimit: number
  readonly maxLimit: number
  /** 旧的全量结果（显式按需；大模型下可能很大）。 */
  readonly fullResult: string
}

/* ─────────────────────────── 状态快照（HTTP） ─────────────────────────── */

/** `GET /api/concrete/state` 的载荷：参数 + 可选完整结果（`?view=summary` 见下）。 */
export interface ConcreteStateSnapshot {
  readonly documentGuid: string
  readonly documentName: string
  readonly formatVersion: typeof CONCRETE_SIDECAR_VERSION
  readonly preferences: ConcretePreferences
  readonly groups: readonly DesignGroup[]
  readonly memberOverrides: MemberOverrides
  /** 构件清单（id/名称/类型/文档截面），给设计组选择用。 */
  readonly members: readonly ConcreteMemberSummary[]
  /**
   * 当前**可用**的组合名（按文档顺序）：引用的工况都已有运行结果，才出现在
   * 「选择组合验算」对话框里；依赖工况未运行的组合不列。
   */
  readonly combinations: readonly string[]
  /**
   * 当前是否有**未过期**的结构求解结果（`analysis.result()` 存在）。
   *
   * 「运行验算」只读最近一次成功求解，不做求解；没有可用结果时入口应当
   * 禁用并提示先完成结构求解（P331），而不是让用户点了再看报错。
   */
  readonly analysisReady: boolean
  readonly result: ConcreteDesignResult | null
  /** 结果是否因文档/求解结果变化而失效（有旧结果时为 true）。 */
  readonly resultStale: boolean
  /** sidecar 校验问题（坏文件/字段缺失时仍返回可用默认值 + 问题清单）。 */
  readonly issues: readonly string[]
}

/** `GET /api/concrete/state?view=summary` 的载荷：`result` 换成摘要视图。 */
export type ConcreteStateSummarySnapshot = Omit<ConcreteStateSnapshot, 'result'> & {
  readonly result: ConcreteDesignResultOverview | null
}

/** 构件摘要（不含验算）。 */
export interface ConcreteMemberSummary {
  readonly id: number
  readonly name: string
  readonly kind: string
  /** 文档截面名（仅展示；设计截面可在覆盖项里另给 b/h）。 */
  readonly sectionName: string | null
  readonly materialName: string | null
  readonly length: number
  readonly groupId?: string
  readonly groupName?: string
}
