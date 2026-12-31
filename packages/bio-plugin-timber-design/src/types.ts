/**
 * 木结构设计插件的**领域类型**。
 *
 * 这一层只有数据形状，不含公式、不读文件、不碰 cordis：
 * 公式在 `materials.ts` / `stability.ts` / `checks.ts`，持久化在 `sidecar.ts`，
 * 编排在 `design.ts`，HTTP 在 `http.ts`。
 *
 * ## 为什么设计参数不写进基础文档
 *
 * 木结构的「首选项 + 设计组 + 构件覆盖项」是**设计工具的参数**，不是结构模型
 * 本身。因此本插件用自有 sidecar（`<DATA_DIR>/timber-design/<guid>.json`）
 * 按文档 guid 保存，基础文档 schema 与版本一律不动。
 *
 * ## 首版口径（必须原样进入报告）
 *
 *  - 框架构件（`kind === 'frame'`）、矩形实木（方木）单 part 截面；
 *  - 等效各向同性弹性用于分析/挠度，不是正交各向异性木材模型；
 *  - 强度设计值取 GB 50005-2017 表 4.3.1-3（TC17/TC15/TC13/TC11，A/B 组），
 *    材料 `design.ft0/fc0/fm/fv` 显式给出时按字段覆盖；
 *  - 强度/弹性模量按 4.3.2、4.3.9-1、4.3.9-2 调整并记录；
 *  - 只实现第 5 章受弯、拉压、拉弯、压弯的矩形构件条文；连接、防火、振动、
 *    蠕变、胶合木/CLT、非矩形截面、二阶分析显式不适用（见 `systemChecks`）。
 */

/** 插件 id（与 profile 清单、客户端模块 id 一致）。 */
export const TIMBER_PLUGIN_ID = 'bio-plugin-timber-design'

/** 能力标签：声明「本插件提供木结构验算能力」，给人看、可索引。 */
export const TIMBER_CAPABILITY = 'struct.timber-design'

/** sidecar 文件格式版本。格式变化必须换它，旧读取方显式拒绝而不是误读。 */
export const TIMBER_SIDECAR_VERSION = 1

/* ───────────────────────────── 规范与枚举 ───────────────────────────── */

/** 本插件实现的规范版本（只此一个；别的版本不猜）。 */
export const TIMBER_CODE_VERSION = 'GB 50005-2017' as const
export const TIMBER_CODE_VERSION_LABEL = 'GB 50005-2017《木结构设计标准》'

/** 木材强度等级（表 4.3.1-3、4.3.1-1，针叶树种）。 */
export const TIMBER_GRADES = ['TC17', 'TC15', 'TC13', 'TC11'] as const
export type TimberGrade = (typeof TIMBER_GRADES)[number]

/** 强度等级组别（表 4.3.1-1/4.3.1-3：同强度等级 A/B 组的设计值不同）。 */
export const TIMBER_GROUPS = ['A', 'B'] as const
export type TimberGroup = (typeof TIMBER_GROUPS)[number]

/** 使用条件（表 4.3.9-1）。`indoor` 表示正常室内条件（系数 1.0/1.0）。 */
export const SERVICE_CONDITIONS = [
  'indoor',
  'outdoor',
  'high-temperature',
  'permanent-load',
  'timber-structure',
  'construction-short-term',
] as const
export type ServiceCondition = (typeof SERVICE_CONDITIONS)[number]

/** 设计使用年限档位（表 4.3.9-2）。 */
export const WORKING_LIVES = ['5', '25', '50', '100'] as const
export type WorkingLife = (typeof WORKING_LIVES)[number]

/** 含水率条件（4.3.2-3：湿材的 E 及横纹承压强度降低 10%）。 */
export const MOISTURE_CONDITIONS = ['air-dry', 'wet'] as const
export type MoistureCondition = (typeof MOISTURE_CONDITIONS)[number]

/** 受压构件类别（表 4.3.17 长细比限值）。 */
export const MEMBER_CATEGORIES = ['main', 'general', 'bracing'] as const
export type MemberCategory = (typeof MEMBER_CATEGORIES)[number]

/** 受弯构件侧向支承条件（5.2.3 的五种情形）。 */
export const LATERAL_BRACING = [
  'none',
  'purlins',
  'sheathing',
  'sheathing-diaphragm',
  'edges-fixed',
] as const
export type LateralBracing = (typeof LATERAL_BRACING)[number]

/** 挠度限值类别（表 4.3.15；檩条按跨度自动取 L/200 或 L/250）。 */
export const DEFLECTION_CATEGORIES = [
  'purlin',
  'rafter',
  'ceiling-beam',
  'floor-joist',
  'wall-stud-rigid',
  'wall-stud-flexible',
  'roof-girder-industrial',
  'roof-girder-civil-no-plaster',
  'roof-girder-civil-plaster',
] as const
export type DeflectionCategory = (typeof DEFLECTION_CATEGORIES)[number]

/** 支持的截面形状：首版仅矩形实木。 */
export const DESIGN_SECTION_SHAPES = ['rect'] as const
export type DesignSectionShape = (typeof DESIGN_SECTION_SHAPES)[number]

/* ───────────────────────────── 截面 ───────────────────────────── */

/**
 * 设计截面覆盖（施工图改截面而不改模型时使用）。
 *
 * `params` 单位**米**：矩形 `{ b, h }`（`b` 宽度、`h` 高度，与
 * `bio-struct-analysis` 的 rect part 同口径）。只支持矩形实木。
 */
export interface TimberSectionSpec {
  readonly shape: DesignSectionShape
  readonly params: Readonly<Record<string, number>>
}

/* ───────────────────────────── 首选项 ───────────────────────────── */

/**
 * 全局首选项。
 *
 * **所有字段都有默认值**：默认值可解释、可在报告里复现。
 *  - `gradeGroup='A'`：与材料库 TC17/TC15/TC13/TC11 的 E 取值（表 4.3.1-3 A 组）一致；
 *  - `serviceCondition='indoor'`：正常室内条件（表 4.3.9-1 的基准，系数 1.0）；
 *  - `workingLife='50'`：设计基准期 50 年（表 4.3.9-2 系数 1.0）；
 *  - `moisture='air-dry'`：气干材（4.3.2-3 的湿材折减不启用）；
 *  - `applySizeAdjustment=true`：短边 ≥150 mm 时按 4.3.2-2 提高 10%（规范允许值）；
 *  - `defaultKx=defaultKy=1.0`：两端铰接基准长度系数；
 *  - `defaultLeFactor=1.0`：受弯侧向计算长度 `le=1.00·lu`（表 5.2.2-2 最不利的简支等弯情形）；
 *  - `defaultLateralBracing='none'`：仅在 h/b ≤ 4 时按 5.2.3-1 取 φl=1，否则按 5.2.2 计算；
 *  - `defaultInitialEccentricityRatio=0.05`：5.3.2 不能确定 e0 时的规范默认 0.05h；
 *  - `dcLimit=1.0`：规范承载力极限；用户可比规范更严（0.5–1.0），不能更松；
 *  - `considerSeismic=true`：地震组合按表 4.2.10 的 γRE 折减。
 */
export interface TimberPreferences {
  readonly codeVersion: typeof TIMBER_CODE_VERSION
  readonly gradeGroup: TimberGroup
  readonly serviceCondition: ServiceCondition
  readonly workingLife: WorkingLife
  readonly moisture: MoistureCondition
  readonly applySizeAdjustment: boolean
  readonly memberCategory: MemberCategory
  readonly deflectionCategory: DeflectionCategory
  /** 默认强轴（绕宽轴 w）计算长度系数 Kx。 */
  readonly defaultKx: number
  /** 默认弱轴（绕高轴 v）计算长度系数 Ky。 */
  readonly defaultKy: number
  /** 默认强轴计算长度（m）；`null` = 取构件几何长度。 */
  readonly defaultLx: number | null
  /** 默认弱轴计算长度（m）；`null` = 取构件几何长度。 */
  readonly defaultLy: number | null
  /** 默认受弯侧向计算长度系数（le = factor·lu）。 */
  readonly defaultLeFactor: number
  /** 默认受弯侧向支承条件（5.2.3）。 */
  readonly defaultLateralBracing: LateralBracing
  /** 默认压弯初始偏心距系数 e0/h（5.3.2，缺省 0.05）。 */
  readonly defaultInitialEccentricityRatio: number
  /** D/C 限值（0.5–1.0；用户可比规范更严，不能更松）。 */
  readonly dcLimit: number
  /** 是否对含地震作用的组合按表 4.2.10 乘 γRE。 */
  readonly considerSeismic: boolean
}

/* ───────────────────────── 设计组 / 构件覆盖 ───────────────────────── */

/**
 * 一组可覆盖字段。
 *
 * 设计组与构件覆盖**共用**这个形状：解析优先级是
 * `构件覆盖 > 设计组 > 首选项`，每个字段独立继承。
 * 服务条件/设计使用年限/含水率/尺寸调整是项目级假设，不在此覆盖。
 */
export interface DesignFields {
  readonly Kx?: number
  readonly Ky?: number
  readonly Lx?: number | null
  readonly Ly?: number | null
  readonly leFactor?: number
  readonly lateralBracing?: LateralBracing
  readonly gradeGroup?: TimberGroup
  readonly memberCategory?: MemberCategory
  readonly deflectionCategory?: DeflectionCategory
  readonly initialEccentricityRatio?: number
  readonly designSection?: TimberSectionSpec | null
  readonly dcLimit?: number
}

/** 设计组。`overrides` 的键是构件 id 的字符串形式。 */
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
export interface TimberSidecar {
  readonly formatVersion: typeof TIMBER_SIDECAR_VERSION
  /** 绑定的文档 guid。guid 变了就不复用。 */
  readonly documentGuid: string
  readonly preferences: TimberPreferences
  readonly groups: readonly DesignGroup[]
  readonly memberOverrides: MemberOverrides
  /** ISO-8601；只用于展示「上次保存」。 */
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
  readonly Lx: number
  readonly Ly: number
  readonly leFactor: number
  readonly lateralBracing: LateralBracing
  readonly gradeGroup: TimberGroup
  readonly memberCategory: MemberCategory
  readonly deflectionCategory: DeflectionCategory
  readonly initialEccentricityRatio: number
  readonly designSection: TimberSectionSpec | null
  readonly dcLimit: number
  readonly sources: Readonly<Record<string, DesignFieldSource>>
  readonly fields: readonly ResolvedField<unknown>[]
}

/* ───────────────────────────── 验算结果 ───────────────────────────── */

/** 单条判据的三态。`skipped` 必须带可操作原因（不静默降级）。 */
export type CheckStatus = 'pass' | 'fail' | 'skipped'

/** 一条判据在一个站/组合上的结果。 */
export interface TimberCheckResult {
  /** 判据 id，如 `gb50005-2017.5.1.1`。 */
  readonly id: string
  /**
   * 含反应谱包络组合里的来源分支（ADR-0075）：`min` / `max`。
   * 普通静力组合不写这个键；包络组合逐判据取两支中更不利的一支。
   */
  readonly envelopeBranch?: 'min' | 'max'
  readonly label: string
  /** 规范条文号（写进结果表与报告）。 */
  readonly provision: string
  /** 强制规范条文（本插件首版只在适用处列 GB 50005-2017 的强条；空数组 = 无直接强条对应）。 */
  readonly mandatory: readonly string[]
  readonly status: CheckStatus
  /** 需求/能力比；`skipped` 时为 null（不补 0）。 */
  readonly dc: number | null
  readonly demand?: number
  readonly capacity?: number
  /** 需求/能力单位（规范化符号：`Pa` = 应力、`m` = 位移、`1` = 无量纲）。 */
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
   * 逐分量 min/max 包络。它不是文档组合的 kind（仍是 `linear-add`）。
   * 缺省按普通静力组合读取；新结果总会写出。
   */
  readonly combinationKind?: 'static' | 'envelope'
  /** 包络组合本行内力取自哪一支；普通组合不写。 */
  readonly envelopeBranch?: 'min' | 'max'
  readonly seismic: boolean
  /** 本组合采用的 γRE；1 表示未调整。 */
  readonly gammaRE: number
  readonly N: number
  readonly Mx: number
  readonly My: number
  readonly Vy: number
  readonly Vz: number
  readonly T: number
  readonly checks: readonly TimberCheckResult[]
  readonly dc: number | null
  readonly governingCheckId: string | null
}

/** 一个站的验算结果（跨组合）。 */
export interface TimberStationResult {
  readonly station: number
  readonly ratio: number
  readonly combinations: readonly StationCombinationResult[]
}

/** 强度来源：表 4.3.1-3 按等级查表，或材料 design 显式覆盖。 */
export interface TimberStrengthSource {
  readonly ft0: 'grade' | 'material'
  readonly fc0: 'grade' | 'material'
  readonly fm: 'grade' | 'material'
  readonly fv: 'grade' | 'material'
}

/** 强度/弹性模量调整系数汇总（4.3.2 / 4.3.9-1 / 4.3.9-2）。 */
export interface TimberAdjustments {
  /** 4.3.2-2 矩形短边 ≥150mm 的强度提高系数（未启用 = 1）。 */
  readonly sizeFactor: number
  /** 表 4.3.9-1 使用条件强度系数。 */
  readonly serviceStrengthFactor: number
  /** 表 4.3.9-1 使用条件弹性模量系数。 */
  readonly serviceModulusFactor: number
  /** 表 4.3.9-2 设计使用年限强度系数。 */
  readonly lifeStrengthFactor: number
  /** 表 4.3.9-2 设计使用年限弹性模量系数。 */
  readonly lifeModulusFactor: number
  /** 4.3.2-3 湿材弹性模量系数。 */
  readonly moistureModulusFactor: number
  /** 输入说明（原样进入报告）。 */
  readonly details: readonly string[]
}

/** 构件级判据（不随站位置变化，如标准组合挠度）：一个组合一条。 */
export interface TimberMemberCombinationCheck {
  readonly combination: string
  /** 结果分支语义（ADR-0075）；缺省按普通静力组合读取。 */
  readonly combinationKind?: 'static' | 'envelope'
  /** 包络组合里构件级判据（挠度）取自哪一支；普通组合不写。 */
  readonly envelopeBranch?: 'min' | 'max'
  readonly seismic: boolean
  readonly gammaRE: number
  readonly checks: readonly TimberCheckResult[]
  readonly dc: number | null
  readonly governingCheckId: string | null
}

/** 一个构件的验算结果。 */
export interface TimberMemberResult {
  readonly memberId: number
  readonly name: string
  readonly groupName?: string
  /** 构件两端点（米，全局坐标）；D/C 云图投影用。 */
  readonly points: readonly [readonly [number, number, number], readonly [number, number, number]]
  readonly shape: DesignSectionShape
  readonly sectionLabel: string
  readonly grade: TimberGrade
  readonly gradeGroup: TimberGroup
  readonly b: number
  readonly h: number
  readonly A: number
  readonly Wx: number
  readonly Wy: number
  readonly Ix: number
  readonly Iy: number
  readonly ix: number
  readonly iy: number
  readonly length: number
  readonly lambdaX: number
  readonly lambdaY: number
  /** 轴心受压稳定系数（强轴/弱轴，5.1.4）。 */
  readonly phiX: number
  readonly phiY: number
  readonly l0x: number
  readonly l0y: number
  /** 受弯侧向计算长度 le（m）。 */
  readonly le: number
  /** 受弯长细比 λB。 */
  readonly lambdaB: number
  /** 受弯侧向稳定系数 φl（5.2.2/5.2.3）。 */
  readonly phiL: number
  /** 采用的侧向支承条件（5.2.3）。 */
  readonly lateralBracing: import('./types.ts').LateralBracing
  /** 是否按 5.2.3 取 φl=1。 */
  readonly lateralSupportSatisfies5_2_3: boolean
  /** 分析用的等效各向同性 E（Pa，来自材料 elastic.E）。 */
  readonly elasticModulus: number
  /** 挠度验算采用的调整后 E（Pa）。 */
  readonly designElasticModulus: number
  /** 采用的设计强度（Pa，已按 4.3.2/4.3.9 调整）与基准值。 */
  readonly ft0: number
  readonly fc0: number
  readonly fm: number
  readonly fv: number
  readonly strengthBase: {
    readonly ft0: number
    readonly fc0: number
    readonly fm: number
    readonly fv: number
  }
  readonly strengthSource: TimberStrengthSource
  readonly strengthBasis: string
  readonly adjustments: TimberAdjustments
  /** 本构件全部站/组合里的控制项。 */
  readonly governing: GoverningCheck | null
  readonly stations: readonly TimberStationResult[]
  /** 构件级判据（如标准组合挠度）：不随站位置变化。 */
  readonly memberChecks: readonly TimberMemberCombinationCheck[]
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
  readonly demand: Readonly<Record<string, number>>
  readonly capacity: Readonly<Record<string, number>>
  readonly seismic: boolean
  readonly gammaRE: number
}

/** 一次验算的汇总。 */
export interface TimberDesignSummary {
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
}

/** 被整根跳过的构件（不适用 / 数据缺失），必须带原因。 */
export interface SkippedMember {
  readonly memberId: number
  readonly name: string
  readonly reason: string
}

/** 一次完整的设计结果（绑定求解结果的 inputHash）。 */
export interface TimberDesignResult {
  readonly documentGuid: string
  /** 绑定的求解结果 `AnalysisRun.inputHash`；文档/结果一变就失效。 */
  readonly inputHash: string
  readonly generatedAt: string
  readonly preferences: TimberPreferences
  readonly members: readonly TimberMemberResult[]
  readonly skippedMembers: readonly SkippedMember[]
  readonly summary: TimberDesignSummary
  /** 本次实际参与包络的组合名（按文档顺序）。 */
  readonly combinations: readonly string[]
  /** 体系级 / 超范围项：不参与构件 D/C，但必须显示。 */
  readonly systemChecks: readonly TimberCheckResult[]
  /** 数据来源与限制（报告开头必须原样保留）。 */
  readonly notes: readonly string[]
}

/* ─────────────────────────── 状态快照（HTTP） ─────────────────────────── */

/** `GET /api/timber/state` 的载荷：参数 + 可选结果摘要。 */
export interface TimberStateSnapshot {
  readonly documentGuid: string
  readonly documentName: string
  readonly formatVersion: typeof TIMBER_SIDECAR_VERSION
  readonly preferences: TimberPreferences
  readonly groups: readonly DesignGroup[]
  readonly memberOverrides: MemberOverrides
  /** 构件清单（id/名称/类型/文档截面），给设计组选择用。 */
  readonly members: readonly TimberMemberSummary[]
  /**
   * 当前**可用**的组合名（按文档顺序）：引用的工况都已有运行结果，才出现在
   * 「选择组合验算」对话框里；依赖工况未运行的组合不列。
   */
  readonly combinations: readonly string[]
  /** 当前是否有未过期的结构求解结果。 */
  readonly analysisReady: boolean
  readonly result: TimberDesignResult | null
  /** 结果是否因文档/求解结果变化而失效（有旧结果时为 true）。 */
  readonly resultStale: boolean
  /** sidecar 校验问题（坏文件/字段缺失时仍返回可用默认值 + 问题清单）。 */
  readonly issues: readonly string[]
}

/** 构件摘要（不含验算）。 */
export interface TimberMemberSummary {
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
