/**
 * 铝合金结构设计插件的**领域类型**。
 *
 * 本插件的设计参数（首选项 / 设计组 / 构件覆盖项）按文档 guid 存在插件自有
 * sidecar，不写基础文档——与模板插件同一解耦契约。
 *
 * 规范：**GB 50429-2007《铝合金结构设计规范》**（现行）。
 */

/** 插件 id。 */
export const ALUMINUM_PLUGIN_ID = 'bio-plugin-aluminum-design'

/** 能力标签。 */
export const ALUMINUM_CAPABILITY = 'struct.aluminum-design'

/** sidecar 文件格式版本。 */
export const ALUMINUM_SIDECAR_VERSION = 1

/* ───────────────────────────── 规范与枚举 ───────────────────────────── */

/** 本插件实现的规范版本（只此一个）。 */
export const ALUMINUM_CODE_VERSION = 'GB 50429-2007' as const
export const ALUMINUM_CODE_VERSION_LABEL = 'GB 50429-2007《铝合金结构设计规范》'

/**
 * 铝合金牌号 + 状态。
 *
 * 规范表 4.3.4 直接给出 6061-T4/T6、6063-T5/T6 的强度设计值；6082-T4/T6
 * 不在表 4.3.4 内，按规范 4.3.4 条条文说明的公式（f = f0.2/1.2，取 5 的
 * 整数倍）由附录 A 表 A-2 的 f0.2 标准值导出，并在 `materials.ts` 中逐条
 * 注明来源。未列入的牌号/状态一律显式拒绝，不猜。
 */
export const ALUMINUM_GRADES = [
  '6061-T4',
  '6061-T6',
  '6063-T5',
  '6063-T6',
  '6082-T4',
  '6082-T6',
] as const
export type AluminumGrade = (typeof ALUMINUM_GRADES)[number]

/**
 * 硬化类别（GB 50429-2007 2.1.8 / 2.1.9）：T6 为弱硬化，其余状态为强硬化。
 *
 * 该分类影响稳定曲线（附录 B/C 的 α、λ0）、压弯公式的 η1，以及表 5.2.1-1
 * 的板件全截面有效限值。
 */
export const HARDENING_CLASSES = ['weak', 'strong'] as const
export type HardeningClass = (typeof HARDENING_CLASSES)[number]

/** 设计截面形状：只支持双轴对称的 H / 箱形(方管) / 圆管。 */
export const DESIGN_SECTION_SHAPES = ['h', 'box', 'ring'] as const
export type DesignSectionShape = (typeof DESIGN_SECTION_SHAPES)[number]

/* ───────────────────────────── 截面 ───────────────────────────── */

/** 设计截面覆盖项；`params` 单位为米。 */
export interface AluminumSectionSpec {
  readonly shape: DesignSectionShape
  readonly params: Readonly<Record<string, number>>
}

/* ───────────────────────────── 首选项 ───────────────────────────── */

/** 全局首选项；全部字段有可解释默认值。 */
export interface AluminumPreferences {
  readonly codeVersion: typeof ALUMINUM_CODE_VERSION
  /** 强轴（弯矩作用平面内）计算长度系数 Kx。 */
  readonly defaultKx: number
  /** 弱轴（弯矩作用平面外）计算长度系数 Ky。 */
  readonly defaultKy: number
  /** 强轴计算长度（m）；`null` = 构件几何长度。 */
  readonly defaultLx: number | null
  /** 弱轴计算长度（m）；`null` = 构件几何长度。 */
  readonly defaultLy: number | null
  /**
   * 梁整体稳定临界弯矩修正系数 β1（附录 C 表 C-2）。
   * 缺省 1.0（均匀弯曲、荷载作用于剪心，偏保守）。
   */
  readonly defaultBeta1: number
  /** 默认 βmx；`null` = 按端弯矩自动（8.2.1-2）。 */
  readonly defaultBetaMx: number | null
  /** 默认 βmy；`null` = 自动。 */
  readonly defaultBetaMy: number | null
  /** D/C 限值（0.5–1.0；可比规范更严，不能更松）。 */
  readonly dcLimit: number
}

/* ───────────────────────── 设计组 / 构件覆盖 ───────────────────────── */

/** 设计组与构件覆盖共用的字段形状；缺省 = 继承上一层。 */
export interface DesignFields {
  readonly Kx?: number
  readonly Ky?: number
  readonly Lx?: number | null
  readonly Ly?: number | null
  /** 梁整体稳定 β1（附录 C 表 C-2）；覆盖值优先。 */
  readonly beta1?: number
  /** 压弯平面内等效弯矩系数 βmx；null = 自动。 */
  readonly betaMx?: number | null
  /** 压弯平面内等效弯矩系数 βmy；null = 自动。 */
  readonly betaMy?: number | null
  readonly designSection?: AluminumSectionSpec | null
  readonly dcLimit?: number
}

/** 设计组。 */
export interface DesignGroup {
  readonly id: string
  readonly name: string
  readonly memberIds: readonly number[]
  readonly overrides: Readonly<Record<string, DesignFields>>
}

/** 构件覆盖项。 */
export type MemberOverrides = Readonly<Record<string, DesignFields>>

/* ───────────────────────────── sidecar ───────────────────────────── */

/** sidecar 内容。 */
export interface AluminumSidecar {
  readonly formatVersion: typeof ALUMINUM_SIDECAR_VERSION
  readonly documentGuid: string
  readonly preferences: AluminumPreferences
  readonly groups: readonly DesignGroup[]
  readonly memberOverrides: MemberOverrides
  readonly updatedAt: string
}

/* ───────────────────────── 解析后的构件参数 ───────────────────────── */

export type DesignFieldSource = 'preference' | 'group' | 'override'

export interface ResolvedField<T> {
  readonly field: string
  readonly label: string
  readonly defaultValue: T
  readonly groupValue: T | undefined
  readonly overrideValue: T | undefined
  readonly effectiveValue: T
  readonly source: DesignFieldSource
}

export interface ResolvedMemberDesign {
  readonly memberId: number
  readonly groupId?: string
  readonly groupName?: string
  readonly Kx: number
  readonly Ky: number
  readonly Lx: number
  readonly Ly: number
  readonly beta1: number
  readonly betaMx: number | null
  readonly betaMy: number | null
  readonly designSection: AluminumSectionSpec | null
  readonly dcLimit: number
  readonly sources: Readonly<Record<string, DesignFieldSource>>
  readonly fields: readonly ResolvedField<unknown>[]
}

/* ───────────────────────────── 验算结果 ───────────────────────────── */

export type CheckStatus = 'pass' | 'fail' | 'skipped'

/** 一条判据在一个站/组合上的结果。 */
export interface AluminumCheckResult {
  /** 判据 id，如 `gb50429-2007.7.2.1`。 */
  readonly id: string
  /**
   * 含反应谱包络组合里的来源分支（ADR-0075）：`min` / `max`。
   * 普通静力组合不写这个键；包络组合逐判据取两支中更不利的一支。
   */
  readonly envelopeBranch?: 'min' | 'max'
  readonly label: string
  readonly provision: string
  readonly mandatory: readonly string[]
  readonly status: CheckStatus
  readonly dc: number | null
  readonly demand?: number
  readonly capacity?: number
  readonly unit?: string
  readonly inputs: Readonly<Record<string, unknown>>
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
  readonly N: number
  readonly Mx: number
  readonly My: number
  readonly Vy: number
  readonly Vz: number
  readonly T: number
  readonly checks: readonly AluminumCheckResult[]
  readonly dc: number | null
  readonly governingCheckId: string | null
}

/** 一个站的验算结果。 */
export interface AluminumStationResult {
  readonly station: number
  readonly ratio: number
  readonly combinations: readonly StationCombinationResult[]
}

/** 一个构件的验算结果。 */
export interface AluminumMemberResult {
  readonly memberId: number
  readonly name: string
  readonly groupName?: string
  readonly points: readonly [readonly [number, number, number], readonly [number, number, number]]
  readonly shape: DesignSectionShape
  readonly sectionLabel: string
  readonly grade: AluminumGrade
  /** 硬化类别（由状态决定）。 */
  readonly hardening: HardeningClass
  readonly thicknessMm: number
  /** 规定非比例伸长应力 f0.2（Pa，附录 A 标准值）。 */
  readonly f02: number
  /** 抗拉、抗压和抗弯强度设计值 f（Pa）。 */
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
  /** 绕强轴截面塑性发展系数 γx（表 6.1.1）。 */
  readonly gammaX: number
  /** 绕弱轴截面塑性发展系数 γy。 */
  readonly gammaY: number
  readonly governing: GoverningCheck | null
  readonly stations: readonly AluminumStationResult[]
  readonly warnings: readonly string[]
}

/** 控制项。 */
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
}

/** 一次验算的汇总。 */
export interface AluminumDesignSummary {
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

/** 被整根跳过的构件。 */
export interface SkippedMember {
  readonly memberId: number
  readonly name: string
  readonly reason: string
}

/** 一次完整的设计结果。 */
export interface AluminumDesignResult {
  readonly documentGuid: string
  readonly inputHash: string
  readonly generatedAt: string
  readonly preferences: AluminumPreferences
  readonly members: readonly AluminumMemberResult[]
  readonly skippedMembers: readonly SkippedMember[]
  readonly summary: AluminumDesignSummary
  readonly combinations: readonly string[]
  readonly systemChecks: readonly AluminumCheckResult[]
  readonly notes: readonly string[]
}

/* ─────────────────────────── 状态快照（HTTP） ─────────────────────────── */

export interface AluminumStateSnapshot {
  readonly documentGuid: string
  readonly documentName: string
  readonly formatVersion: typeof ALUMINUM_SIDECAR_VERSION
  readonly preferences: AluminumPreferences
  readonly groups: readonly DesignGroup[]
  readonly memberOverrides: MemberOverrides
  readonly members: readonly AluminumMemberSummary[]
  /**
   * 当前**可用**的组合名（按文档顺序）：引用的工况都已有运行结果，才出现在
   * 「选择组合验算」对话框里；依赖工况未运行的组合不列。
   */
  readonly combinations: readonly string[]
  readonly analysisReady: boolean
  readonly result: AluminumDesignResult | null
  readonly resultStale: boolean
  readonly issues: readonly string[]
}

export interface AluminumMemberSummary {
  readonly id: number
  readonly name: string
  readonly kind: string
  readonly sectionName: string | null
  readonly materialName: string | null
  readonly length: number
  readonly groupId?: string
  readonly groupName?: string
}
