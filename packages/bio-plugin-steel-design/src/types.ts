/**
 * 钢结构设计插件的**领域类型**。
 *
 * 这一层只有数据形状，不含公式、不读文件、不碰 cordis：
 * 公式在 `stability.ts` / `checks.ts`，持久化在 `sidecar.ts`，
 * 编排在 `design.ts`，HTTP 在 `http.ts`。
 *
 * ## 为什么设计参数不写进基础文档
 *
 * 钢结构的「首选项 + 设计组 + 构件覆盖项」是**设计工具的参数**，不是
 * 结构模型本身：同一份梁柱几何可以按不同规范版本、不同抗震等级、不同
 * 计算长度反复试算。把它们写进 `ProjectDocument` 会强迫基础文档升版，
 * 而且禁用本插件后这些字段会变成无人理解的死数据（任务书硬约束）。
 * 因此本插件用**自有 sidecar**（`<DATA_DIR>/steel-design/<guid>.json`）
 * 按文档 guid 保存，基础文档 schema 与版本一律不动。
 */

/** 插件 id（与 profile 清单、客户端模块 id 一致）。 */
export const STEEL_PLUGIN_ID = 'bio-plugin-steel-design'

/** 能力标签：声明「本插件提供钢结构验算能力」，给人看、可索引。 */
export const STEEL_CAPABILITY = 'struct.steel-design'

/** sidecar 文件格式版本。格式变化必须换它，旧读取方显式拒绝而不是误读。 */
export const STEEL_SIDECAR_VERSION = 1

/* ───────────────────────────── 规范与枚举 ───────────────────────────── */

/** 本插件实现的规范版本（只此一个；别的版本不猜）。 */
export const STEEL_CODE_VERSION = 'GB 50017-2017' as const
export const STEEL_CODE_VERSION_LABEL = 'GB 50017-2017（含 2019-07 勘误）'

/** 结构体系。首版只按「框架」与「框架-支撑」区分默认值，不做体系层验算。 */
export const STRUCTURAL_SYSTEMS = ['框架', '框架-支撑', '其他'] as const
export type StructuralSystem = (typeof STRUCTURAL_SYSTEMS)[number]

/** 抗震设防类别（GB 55002-2021 第 2.0.1 条）。 */
export const SEISMIC_CATEGORIES = ['甲类', '乙类', '丙类', '丁类'] as const
export type SeismicCategory = (typeof SEISMIC_CATEGORIES)[number]

/** 抗震等级（JGJ 99-2015 的构造限值按它分档）。 */
export const SEISMIC_GRADES = ['一级', '二级', '三级', '四级', '非抗震'] as const
export type SeismicGrade = (typeof SEISMIC_GRADES)[number]

/** 钢材牌号。首版只收录任务书要求的四种（Q460 不在首版范围）。 */
export const STEEL_GRADES = ['Q235', 'Q355', 'Q390', 'Q420'] as const
export type SteelGrade = (typeof STEEL_GRADES)[number]

/** 截面板件宽厚比等级（GB 50017-2017 表 3.5.1）。 */
export const SECTION_CLASSES = ['S1', 'S2', 'S3', 'S4', 'S5'] as const
export type SectionClass = (typeof SECTION_CLASSES)[number]

/** 轴心受压构件稳定曲线类别（GB 50017-2017 表 7.2.1）。 */
export const STABILITY_CURVES = ['a', 'b', 'c', 'd'] as const
export type StabilityCurve = (typeof STABILITY_CURVES)[number]

/**
 * 设计截面形状：H 型钢 / 箱形（含方管）/ 圆管 + T / 槽钢 / 角钢 / Z 形。
 *
 * 后四种是 v8 `SectionPart` 新增的 part 形状（ADR-0059 P1-F）。它们能进入
 * `sectionSpecOfDocument` 并算出几何特性，但 GB 50017 首版的**整体稳定 /
 * 截面分类 / 抗震构造**条文只对双轴对称截面（H / 箱形 / 圆管）实现；
 * 设计入口遇到单轴对称 / 斜主轴截面会显式跳过并给出原因，不按 H 形凑公式。
 */
export const DESIGN_SECTION_SHAPES = ['h', 'box', 'ring', 'tee', 'channel', 'angle', 'zed'] as const
export type DesignSectionShape = (typeof DESIGN_SECTION_SHAPES)[number]

/**
 * 构件的**受力角色**（B-14）。
 *
 * `column` / `beam` 走 GB 50017 第 8 章压弯/拉弯；`chord` / `brace` 是
 * 桁架弦杆/支撑，按轴心受力构件（7.1.1 / 7.2.1）验算，不能拿 `dz/L≥0.9`
 * 把它们误判为梁。`auto` 只用于覆盖字段的默认值：几何竖向判柱、其余判梁，
 * 再由设计站按实际轴力/弯矩占比识别明显的轴心构件。
 */
export const MEMBER_ROLES = ['column', 'beam', 'chord', 'brace'] as const
export type MemberRole = (typeof MEMBER_ROLES)[number]
/** 覆盖字段取值：`auto` = 由设计站判定。 */
export type MemberRoleChoice = MemberRole | 'auto'

/* ───────────────────────────── 截面 ───────────────────────────── */

/**
 * 设计截面（覆盖项里的「设计截面」）。
 *
 * `params` 单位**米**，键名与 `bio-struct-analysis` 的形状注册表一致：
 *  - `h`：`{ h, b, tw, tf }`，可选 `bb`（下翼缘宽，缺省 = `b`）、`tb`
 *    （下翼缘厚，缺省 = `tf`）；不等翼缘 H 的几何特性按真实上下翼缘计算，
 *    但整体稳定 / 截面分类 / 抗震构造仍属单轴对称，设计流程会显式跳过；
 *  - `box`：`{ b, h, t }`（方管 = `b === h`）；
 *  - `ring`：`{ d, t }`（圆管）；
 *  - `tee`：`{ h, bf, tw, tf }`（T 形，`bf` 是翼缘宽）；
 *  - `channel` / `zed`：`{ h, b, tw, tf }`（槽钢 / Z 形）；
 *  - `angle`：`{ a, b, t }`（角钢两肢长与肢厚）。
 *
 * 为什么不直接引用文档里的 `FrameSectionDef`：设计截面允许与建模截面不同
 * （施工图常按计算改截面而不改模型），这是 SAP2000 式「覆盖项」的核心用途。
 * 引用文档定义会让「改设计截面」变成「改模型」，进而让分析结果过期。
 */
export interface SteelSectionSpec {
  readonly shape: DesignSectionShape
  readonly params: Readonly<Record<string, number>>
}

/* ───────────────────────────── 首选项 ───────────────────────────── */

/**
 * 全局首选项。
 *
 * **所有字段都有默认值**（见 `defaultPreferences()`）：设计软件里「没填」
 * 不等于「零」，默认值必须可解释、可在报告里复现。
 */
export interface SteelPreferences {
  readonly codeVersion: typeof STEEL_CODE_VERSION
  readonly structuralSystem: StructuralSystem
  readonly seismicCategory: SeismicCategory
  readonly seismicGrade: SeismicGrade
  /** 默认强轴（弯矩作用平面内）计算长度系数 Kx。 */
  readonly defaultKx: number
  /** 默认弱轴（弯矩作用平面外）计算长度系数 Ky。 */
  readonly defaultKy: number
  /** 默认扭转计算长度系数 Kz（首版只记录、不参与验算）。 */
  readonly defaultKz: number
  /** 默认强轴计算长度（m）；`null` = 取构件几何长度。 */
  readonly defaultLx: number | null
  /** 默认弱轴计算长度（m）；`null` = 取构件几何长度。 */
  readonly defaultLy: number | null
  /** 默认扭转计算长度（m）；`null` = 取构件几何长度。 */
  readonly defaultLz: number | null
  /** 默认等效弯矩放大系数 Cb（乘在 φb 上；GB 50017 附录 C 的均匀弯曲假定之外的修正）。 */
  readonly defaultCb: number
  /** 默认 βmx；`null` = 按端弯矩自动计算（GB 50017-2017 式 8.2.1-5）。 */
  readonly defaultBetaMx: number | null
  /** 默认 βmy；`null` = 自动。 */
  readonly defaultBetaMy: number | null
  /** 默认 βtx（平面外等效弯矩系数）；`null` = 自动（式 8.2.1-12）。 */
  readonly defaultBetaT: number | null
  /** 默认截面分类；`auto` = 由宽厚比自动判定。 */
  readonly sectionClass: SectionClass | 'auto'
  /** 默认强轴稳定曲线；`auto` = 按截面形式给保守默认。 */
  readonly stabilityCurveX: StabilityCurve | 'auto'
  /** 默认弱轴稳定曲线；`auto` = 按截面形式给保守默认。 */
  readonly stabilityCurveY: StabilityCurve | 'auto'
  /** D/C 限值（0.5–1.0；用户可比规范更严，不能更松）。 */
  readonly dcLimit: number
  /** 是否对含地震作用的组合乘 γRE（GB 55002-2021 表 4.0.7）。 */
  readonly considerSeismic: boolean
  /** 高层开关；打开后追加 JGJ 99-2015 构件限值/层间位移提示。 */
  readonly highRise: boolean
}

/* ───────────────────────── 设计组 / 构件覆盖 ───────────────────────── */

/**
 * 一组可覆盖字段。
 *
 * 设计组与构件覆盖**共用**这个形状：解析优先级是
 * `构件覆盖 > 设计组 > 首选项`，每个字段独立继承（不像整体替换）。
 * 字段缺省 = 继承上一层；`null` 只用于「显式恢复自动」的数值字段，
 * 这样「覆盖为自动」与「没有覆盖」在 UI 上可区分。
 */
export interface DesignFields {
  readonly Kx?: number
  readonly Ky?: number
  readonly Kz?: number
  readonly Lx?: number | null
  readonly Ly?: number | null
  readonly Lz?: number | null
  readonly Cb?: number
  readonly Cm?: number | null
  readonly betaMx?: number | null
  readonly betaMy?: number | null
  readonly betaT?: number | null
  readonly sectionClass?: SectionClass | 'auto'
  readonly stabilityCurveX?: StabilityCurve | 'auto'
  readonly stabilityCurveY?: StabilityCurve | 'auto'
  readonly designSection?: SteelSectionSpec | null
  readonly seismicGrade?: SeismicGrade
  readonly dcLimit?: number
  /** 受力角色覆盖；缺省 = auto（几何 + 轴力/弯矩占比判定）。 */
  readonly memberRole?: MemberRoleChoice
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
export interface SteelSidecar {
  readonly formatVersion: typeof STEEL_SIDECAR_VERSION
  /** 绑定的文档 guid。guid 变了就不复用（宁可丢参数，不把 A 项目的参数套到 B 项目）。 */
  readonly documentGuid: string
  readonly preferences: SteelPreferences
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

/** 单个构件的完整解析结果。 */
export interface ResolvedMemberDesign {
  readonly memberId: number
  readonly groupId?: string
  readonly groupName?: string
  readonly Kx: number
  readonly Ky: number
  readonly Kz: number
  readonly Lx: number
  readonly Ly: number
  readonly Lz: number
  readonly Cb: number
  readonly Cm: number | null
  readonly betaMx: number | null
  readonly betaMy: number | null
  readonly betaT: number | null
  readonly sectionClass: SectionClass | 'auto'
  readonly stabilityCurveX: StabilityCurve | 'auto'
  readonly stabilityCurveY: StabilityCurve | 'auto'
  readonly designSection: SteelSectionSpec | null
  readonly seismicGrade: SeismicGrade
  readonly dcLimit: number
  readonly memberRole: MemberRoleChoice
  /** 每个字段的来源（键与 {@link DesignFields} 同名）。 */
  readonly sources: Readonly<Record<string, DesignFieldSource>>
  /** UI 表格：三层取值与生效值。 */
  readonly fields: readonly ResolvedField<unknown>[]
}

/* ───────────────────────────── 验算结果 ───────────────────────────── */

/** 单条判据的三态。`skipped` 必须带可操作原因（不静默降级）。 */
export type CheckStatus = 'pass' | 'fail' | 'skipped'

/** 一条判据在一个站/组合上的结果。 */
export interface SteelCheckResult {
  /** 判据 id，如 `gb50017-2017.8.2.1-1`。 */
  readonly id: string
  /**
   * 含反应谱包络组合里的来源分支（ADR-0075）：`min` / `max`。
   *
   * 普通静力组合不写这个键（不是写成空串/undefined）。包络组合的每条判据
   * 取两支中更不利的一支，这里标明是哪一支；完整两支状态见 `inputs.envelope`。
   */
  readonly envelopeBranch?: 'min' | 'max'
  readonly label: string
  /** 规范条文号（写进结果表与报告）。 */
  readonly provision: string
  /** 强制规范底线（GB 55006-2021 条号）；空数组 = 该判据无直接强条对应。 */
  readonly mandatory: readonly string[]
  readonly status: CheckStatus
  /** 需求/能力比；`skipped` 时为 null（不补 0）。 */
  readonly dc: number | null
  /**
   * 该判据超出规范公式适用域（B-14）。
   *
   * `dc` 仍可能是历史哨兵 `Number.MAX_VALUE`（有限大数，用于让"明确不满足"
   * 不因 JSON 把 Infinity 变 null 而退化）；汇总 `maxDc` 必须排除它，
   * 另记 `summary.outOfDomainCount`。界面格式化见 `formatDc`。
   */
  readonly outOfDomain?: boolean
  /** 需求（应力/宽厚比等，单位见 inputs）；skipped 时缺省。 */
  readonly demand?: number
  /** 能力（应力/限值等）；skipped 时缺省。 */
  readonly capacity?: number
  /**
   * 需求/能力单位（规范化符号：`Pa` = 应力、`1` = 无量纲比值）。
   *
   * P340：判据明细表要按单位系统写清表头并换算数值。`undefined` 表示这项
   * 判据没有可展示的需求/能力（或后端尚不认识其量纲）——界面必须显示 `—`，
   * 不能拿别的判据的单位顶上。
   */
  readonly unit?: string
  /** 写进计算书的输入快照（φ、λ、γ、β、f 等）。 */
  readonly inputs: Readonly<Record<string, unknown>>
  /** 失败/跳过时的可操作说明。 */
  readonly reason?: string
}

/** 一个组合下的站结果。 */
export interface StationCombinationResult {
  readonly combination: string
  /**
   * 结果分支语义（ADR-0075）：`static` = 普通静力组合；`envelope` = 含反应谱的
   * 逐分量 min/max 包络组合。它不是文档组合的 kind（文档组合仍是 `linear-add`）。
   *
   * 兼容旧结果：本字段缺省时按普通静力组合读取；新结果总会写出它。
   */
  readonly combinationKind?: 'static' | 'envelope'
  /**
   * 包络组合里本行内力取自哪一支（该组合控制 D/C 的那一支）；
   * 普通组合不写。`min/max` 两支的判据都算过，逐判据取更不利者。
   */
  readonly envelopeBranch?: 'min' | 'max'
  /** 该组合是否含地震作用（自动识别；见 `seismic.ts`）。 */
  readonly seismic: boolean
  /** 本组合采用的 γRE；1 表示未调整。 */
  readonly gammaRE: number
  readonly N: number
  readonly Mx: number
  readonly My: number
  readonly Vy: number
  readonly Vz: number
  /** 扭矩（N·m；首版无分布扭矩，两端线性插值）。 */
  readonly T: number
  readonly checks: readonly SteelCheckResult[]
  /** 本组合所有判据的最大 D/C；全 skipped 时为 null。 */
  readonly dc: number | null
  /** 控制判据 id；无可用判据时为 null。 */
  readonly governingCheckId: string | null
  /**
   * 紧凑结果里的控制判据摘要（B-13）。
   *
   * 服务端常驻结果不再保留全部 `checks[].inputs`（完整结果里仍保留）；
   * 查询/报告需要控制判据的 id/label/provision/status 时从这里取。
   * 完整结果不写该字段，`checks` 齐全。
   */
  readonly governingCheck?: CombinationGoverningCheck
}

/** 紧凑结果里的控制判据摘要。 */
export interface CombinationGoverningCheck {
  readonly id: string
  readonly label: string
  readonly provision: string
  readonly status: CheckStatus
  readonly dc: number | null
}

/** 一个站的验算结果（跨组合）。 */
export interface SteelStationResult {
  /** 距 i 端距离（m）。 */
  readonly station: number
  /** 0–1 的相对位置。 */
  readonly ratio: number
  readonly combinations: readonly StationCombinationResult[]
}

/** 一个构件的验算结果。 */
export interface SteelMemberResult {
  readonly memberId: number
  readonly name: string
  readonly groupName?: string
  /** 构件两端点（米，全局坐标）；D/C 云图投影用。 */
  readonly points: readonly [readonly [number, number, number], readonly [number, number, number]]
  readonly shape: DesignSectionShape
  readonly sectionLabel: string
  /** 实际采用（或自动判定）的受力角色（B-14）。 */
  readonly role: MemberRole
  readonly grade: SteelGrade
  readonly thicknessMm: number
  /** 屈服强度（Pa，规范表值）。 */
  readonly fy: number
  /** 抗拉/抗压/抗弯强度设计值（Pa，规范表值）。 */
  readonly f: number
  readonly A: number
  readonly Wx: number
  readonly Wy: number
  readonly ix: number
  readonly iy: number
  readonly length: number
  readonly lambdaX: number
  readonly lambdaY: number
  readonly l0x: number
  readonly l0y: number
  readonly sectionClass: SectionClass
  readonly curveX: StabilityCurve
  readonly curveY: StabilityCurve
  /** 本构件全部站/组合里的控制项。 */
  readonly governing: GoverningCheck | null
  readonly stations: readonly SteelStationResult[]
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
  /** 控制判据的三态结论（B-14：构件级失败/通过口径与判据条目对齐）。 */
  readonly status?: CheckStatus
  readonly dc: number
  readonly demand: Readonly<Record<string, number>>
  readonly capacity: Readonly<Record<string, number>>
  readonly seismic: boolean
  readonly gammaRE: number
}

/** 一次验算的汇总。 */
export interface SteelDesignSummary {
  readonly memberCount: number
  readonly checkedMemberCount: number
  /** 构件级通过数（有可用判据且没有任何失败判据的构件）。 */
  readonly passedMemberCount: number
  /** 构件级失败数（至少一条判据 fail 的构件）——不把判据条数冒充构件数（B-14）。 */
  readonly failedMemberCount: number
  /** 判据条目级失败数（= 旧 `failCount`，保留兼容与明细口径）。 */
  readonly failedCheckEntryCount: number
  readonly stationCount: number
  readonly combinationCount: number
  readonly checkCount: number
  /** 判据条目级通过/失败/跳过（旧字段；统计的是条目，不是构件）。 */
  readonly passCount: number
  readonly failCount: number
  readonly skipCount: number
  /** 超出规范公式适用域、不参与 `maxDc` 的判据条数（B-14）。 */
  readonly outOfDomainCount: number
  readonly maxDc: number | null
  readonly maxDcMemberId: number | null
  readonly maxDcCombination: string | null
}

/** 被整根跳过的构件（不适用 / 数据缺失），必须带原因。 */
export interface SkippedMember {
  readonly memberId: number
  readonly name: string
  readonly reason: string
}

/** 一次完整的设计结果（绑定求解结果的 inputHash）。 */
export interface SteelDesignResult {
  readonly documentGuid: string
  /** 绑定的求解结果 `AnalysisRun.inputHash`；文档/结果一变就失效。 */
  readonly inputHash: string
  readonly generatedAt: string
  readonly preferences: SteelPreferences
  readonly members: readonly SteelMemberResult[]
  readonly skippedMembers: readonly SkippedMember[]
  readonly summary: SteelDesignSummary
  /** 本次实际参与包络的组合名（按文档顺序）。 */
  readonly combinations: readonly string[]
  /** 体系级/超范围项（层间位移等）：不参与构件 D/C，但必须显示。 */
  readonly systemChecks: readonly SteelCheckResult[]
  /** 数据来源与限制（报告开头必须原样保留）。 */
  readonly notes: readonly string[]
}

/* ─────────────────────────── 轻量结果（HTTP） ─────────────────────────── */

/** 轻量结果里的一根构件：只带云图/列表需要的控制项，不含站×组合明细。 */
export interface SteelResultMemberOverview {
  readonly memberId: number
  readonly name: string
  readonly groupName?: string
  readonly role: MemberRole
  readonly sectionLabel: string
  readonly grade: SteelGrade
  readonly sectionClass: SectionClass
  readonly lambdaX: number
  readonly lambdaY: number
  readonly points: readonly [readonly [number, number, number], readonly [number, number, number]]
  readonly governing: GoverningCheck | null
  /** 该构件的警告（角色自动判定说明、组合采样失败等）；AI 工具会展示。 */
  readonly warnings: readonly string[]
}

/**
 * 轻量结果（B-13）：`GET /api/steel/state`、`/run`、`/result` 的 `result`。
 *
 * 不再内嵌每构件×每站×每组合的判据与 `inputs`——那是数 GB 的根源。
 * 需要完整站/组合/判据时走 `/api/steel/query` 分页或 `/api/steel/detail`
 * 单构件按需重算；需要全量文本走 `/api/steel/report`。
 */
export interface SteelDesignResultOverview {
  readonly documentGuid: string
  readonly inputHash: string
  readonly generatedAt: string
  readonly preferences: SteelPreferences
  readonly summary: SteelDesignSummary
  readonly combinations: readonly string[]
  readonly systemChecks: readonly SteelCheckResult[]
  readonly skippedMembers: readonly SkippedMember[]
  readonly notes: readonly string[]
  readonly members: readonly SteelResultMemberOverview[]
}

/* ─────────────────────────── 状态快照（HTTP） ─────────────────────────── */

/** `GET /api/steel/state` 的载荷：参数 + 可选结果摘要。 */
export interface SteelStateSnapshot {
  readonly documentGuid: string
  readonly documentName: string
  readonly formatVersion: typeof STEEL_SIDECAR_VERSION
  readonly preferences: SteelPreferences
  readonly groups: readonly DesignGroup[]
  readonly memberOverrides: MemberOverrides
  /** 构件清单（id/名称/类型/文档截面），给设计组选择用。 */
  readonly members: readonly SteelMemberSummary[]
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
  /**
   * 未过期的验算结果**轻量摘要**（B-13）：不再携带整份逐站明细。
   * 需要明细走 `/api/steel/query` / `/api/steel/detail`。
   */
  readonly result: SteelDesignResultOverview | null
  /** 结果是否因文档/求解结果变化而失效（有旧结果时为 true）。 */
  readonly resultStale: boolean
  /** sidecar 校验问题（坏文件/字段缺失时仍返回可用默认值 + 问题清单）。 */
  readonly issues: readonly string[]
}

/** 构件摘要（不含验算）。 */
export interface SteelMemberSummary {
  readonly id: number
  readonly name: string
  readonly kind: string
  /** 文档截面名（仅展示；设计截面可在覆盖项里另给）。 */
  readonly sectionName: string | null
  readonly materialName: string | null
  readonly length: number
  readonly groupId?: string
  readonly groupName?: string
}
