/**
 * SAP2000 `.s2k` 导出（P7.18，与 P7.17 的导入对称）的**纯函数层 + 请求处理**。
 *
 * ```
 * 当前文档 v7（SI）── documentToS2k（纯函数）──▶ TABLE 文本 + 统计 + 跳过清单
 *                                              └─▶ s2kExportRequest（HTTP 帧无依赖）
 * ```
 *
 * ## v7 的 joints 直接落成 SAP 的 JOINT 表
 *
 * v8 文档里 `joints` 是一等实体，构件只存 `joints: number[]`。SAP 的 S2K
 * 恰好也是"JOINT COORDINATES + 连通表引用 Joint 编号"——两者同构，所以导出
 * **不再按构件端点坐标去重、重新编号**（P23 之前先投影 v6 再合并坐标）：直接
 * 写文档的 joints 表，`Joint=<joint.id>`；`CONNECTIVITY - FRAME` 的
 * `JointI/JointJ`、`CONNECTIVITY - AREA` 的 `Joint1…4` 就是文档引用。
 * 支座（`joints[].support`，ADR-0057）与节点荷载（`NodalLoadV7.joint`）都写 joint
 * 编号，不需要再经过"最小构件 id / i 端优先"的锚点规范化——那段规则是 v6
 * 没有节点实体时的妥协。编组的 `jointIds` 写成 `GROUPS 2` 的
 * `ObjectType=Joint`。
 *
 * 文档里没有被任何构件引用的 joint（v6 的 `isolatedNodes`）也照常写出：
 * SAP 接受孤立节点，而它确实是文档的一部分。反过来，只有"被引用但坐标非法"
 * 的 joint 会跳过并计数。
 *
 * ## 为什么把导入器当唯一契约
 *
 * `.s2k` 的表名 / 列名在 SAP 各版本间并不完全一致（本仓库只对样例
 * `samples/shantou.s2k` 实测过）。导出的**核心验收**是"能被本仓库的导入器重新
 * 导入"，所以表名、键名一律以 `s2k-import.ts` 实际读取的键为准，而不是按
 * 某个 SAP 版本的文档猜列。表名用 SAP 的完整名（`MATERIAL PROPERTIES 01 -
 * GENERAL` 等），导入器的 `s2kTableOf` 会按 `名字 - 后缀` 前缀匹配读回。
 *
 * ## 单位：写文件单位的反算，不引入第二套换算
 *
 * 文档层固定 SI（m / N / Pa）。这里**复用导入器的 `unitScaleOf`**，把 SI 除以
 * 同一批换算因子，得到 `CurrUnits="N, m, C"` 或 `"N, mm, C"` 下的数值：
 * 导入器怎么乘回来，导出就怎么除过去——两处只有一份因子表，round-trip 不会
 * 因为"导出写错一位"而静默偏 1000 倍。
 *
 * ## 形状映射：原生形状只在列语义确定时使用
 *
 * 只对样例或 SAP 标准列语义**确定**的五个形状写原生 SAP Shape：
 *
 * | 文档 shape | SAP Shape | 列 |
 * |---|---|---|
 * | `ring` | `Pipe` | t3=d, tw=t |
 * | `box` | `Box/Tube` | t3=h, t2=b, tw=t, tf=t |
 * | `rect` | `Rectangular` | t3=h, t2=b |
 * | `circle` | `Circle` | t3=d |
 * | I（含不等翼缘） | `I/Wide Flange` | t3=h, t2=上翼缘宽, tf=上翼缘厚, tw, t2b=下翼缘宽, tfb=下翼缘厚 |
 *
 * 其余（`channel` / `tee` / `angle` / `zed` / `polygon` / `composite`、
 * 原生几何不成立的回退）全部写 `SD Section` + 完整截面特性
 * （`Area/TorsConst/I33/I22/...`）。SD 行的 **`Area/TorsConst/I33/I22` 四项
 * 必须齐全且为正**，否则导入器的 `propertiesFromRow` 会跳过整个截面——那会
 * 让 round-trip 丢截面，所以算不出特性时**跳过该截面并警告**，不写半截行。
 *
 * ## 荷载：按导入器的方向定义反解
 *
 * 导入器把 SAP 的局部 2/3 轴按 beta 旋转后投影到本仓库的几何 `local-v/w`
 * （ADR-0021 SAP2000 统一局部轴）。导出的线荷载因此是"反解"：一条文档线荷载可能拆成两条
 * `Dir=2` / `Dir=3` 的 SAP 行，重导入后按方向合并得到同一合力。
 *
 * **`gravity` 不再伪装成 `global-Z`**：文档层 `direction: 'gravity'` 直接写
 * `Dir=Gravity`（SAP 的 Gravity 正值向下，二者同口径），线荷载与面荷载都支持；
 * 竖杆 / 斜杆的 gravity 线荷载也能导出——重导入后轴向分量由派生层按等效端
 * 节点力处理。`global-Z` 仍写 `Dir=Gravity`（向下要写负 q，导出反解成正值），
 * 重导入后方向名变成 `gravity`，**物理荷载不变**。全局方向线荷载、含轴向
 * 分量的非 gravity 方向、部分长度都不写（警告/计数，不静默截断）。
 *
 * ## 排除项（逐类 warning + 计数）
 *
 * 体块、刚性连接、变截面（taper）、工况 / 组合不在本期导出；
 * 集中塑性铰 / 刚臂偏移 / 支座弹簧 / 沉降 / 局部轴也被跳过并说明。
 * **不写"看起来对、实际上丢刚度"的近似**：变截面整根跳过，而不是当常截面写。
 * 只导荷面按 SAP 的 `Section=None` 导出；其到框架的面荷载写
 * `AREA LOADS - UNIFORM TO FRAME`，到角点的面荷载仍不支持。
 *
 * ## Link（v10）
 *
 * `linkProperties` 写 `LINK PROPERTY DEFINITIONS 01 - GENERAL` 与对应分表
 * （02 LINEAR / 03 MULTILINEAR / 04 DAMPER / …）；Link 构件写
 * `CONNECTIVITY - LINK` + `LINK PROPERTY ASSIGNMENTS`。1-joint 落地 Link 写
 * `LinkJoints=SingleJoint`（真实 SAP 导出的口径；导入端兼容 OneJoint /
 * SingleJoint），2-joint 写 `TwoJoint`。只有 `stiffness`、没有
 * `linkPropertyId` 的旧 Link 会合成一条 linear 属性导出。`coupled-linear`
 * 的 6×6 矩阵写 `02 - LINEAR` 的 `U1U2` / `U1R1` 等耦合对行（与 SAP 导出同口径）。
 *
 * ## 行尾与时间戳
 *
 * 文本用 `\n`（`parseS2k` 按 `/\r?\n/` 切分）。文件头 `File … was saved on …`
 * **不写真实时间**：同一份文档两次导出应得到逐字节相同的文本（便于比对与
 * 缓存），时间戳对 SAP 打开文件没有作用。
 */

import {
  NODE_SNAP_TOLERANCE,
  frameAxes,
  nodeKey,
  supportPresetFixed,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentMemberV8,
  FrameSection,
  GroupV7,
  Joint,
  LinkDirectionalProps,
  LinkDof,
  LinkPropertyDef,
  LoadPatternV7,
  LoadV7,
  StructMaterial,
  Point3,
  ProjectDocumentV8,
  ReleaseDof,
  SectionProperties,
  JointSupport,
  SurfaceSection,
} from '@building-in-one/bio-struct-analysis'

import { safeFileName } from './export-csv.ts'
import { unitScaleOf } from './s2k-import.ts'
import type { S2kUnitScale } from './s2k-import.ts'
import { frameSectionDerived } from './struct-v8.ts'

/* ─────────────────────────── 常量与错误 ─────────────────────────── */

/** 端点路径（与其它结构端点同风格）。 */
export const S2K_EXPORT_ENDPOINT = '/api/struct/export-s2k'

/** 文件单位（与导入器支持的单位制同一集合）。 */
export const S2K_EXPORT_UNITS = Object.freeze(['m', 'mm'] as const)

export type S2kExportUnit = (typeof S2K_EXPORT_UNITS)[number]

/** 导出规划期错误（空模型 / 截面特性算不出等）→ HTTP 422。 */
export class S2kExportError extends Error {
  override readonly name = 'S2kExportError'
  readonly code: string
  readonly field: string
  /** 空模型时把"哪些东西没导出"一并带回，便于用户修模型。 */
  readonly skipped: readonly S2kExportSkipped[]

  constructor(
    code: string,
    message: string,
    field = 'document',
    skipped: readonly S2kExportSkipped[] = [],
  ) {
    super(message)
    this.code = code
    this.field = field
    this.skipped = skipped
  }
}

/* ───────────────────────────── 报告 ───────────────────────────── */

/** 一条可操作警告（与导入 `S2kWarning` 对齐；`subject` 是出问题的构件 / 截面名）。 */
export interface S2kExportWarning {
  readonly code: string
  readonly message: string
  readonly subject?: string
}

/** 一类被跳过的数据（计数 + 示例；与导入 `S2kSkipGroup` 同形）。 */
export interface S2kExportSkipped {
  readonly code: string
  readonly count: number
  readonly reason: string
  readonly examples: readonly string[]
}

/** 导出规模（表 / 行 / 构件 / 荷载）。 */
export interface S2kExportStats {
  /** 写入 `JOINT COORDINATES` 的行数 = 文档 v7 的 joints 数（未被构件引用的也写）。 */
  readonly joints: number
  readonly frames: number
  readonly areas: number
  /** 写出的 Link 行数（`CONNECTIVITY - LINK`，不含在 `members` 里）。 */
  readonly links: number
  /** 写出的 Link 属性定义数（`LINK PROPERTY DEFINITIONS 01 - GENERAL`）。 */
  readonly linkProperties: number
  /** 构件总数（框架 + 面；Link 单独计在 `links`）。 */
  readonly members: number
  readonly materials: number
  readonly frameSections: number
  readonly surfaceSections: number
  readonly supports: number
  readonly releases: number
  /** 写出的 `FRAME LOCAL AXES` 行数（beta ≠ 0 的构件）。 */
  readonly localAxes: number
  readonly patterns: number
  /** SAP 荷载行数（一条线荷载可能拆成 Dir=2 / Dir=3 两行）。 */
  readonly loads: number
  readonly groups: number
  /** TABLE 块数。 */
  readonly tables: number
  /** 数据行总数。 */
  readonly rows: number
}

/** 包围盒（米，与导入报告的 bbox 同口径）。 */
export interface S2kExportBBox {
  readonly min: Point3
  readonly max: Point3
}

export interface S2kExportOptions {
  /** 文件单位；缺省 `m`。 */
  readonly units?: S2kExportUnit
}

export interface S2kExportResult {
  readonly text: string
  readonly stats: S2kExportStats
  readonly bbox: S2kExportBBox
  readonly warnings: readonly S2kExportWarning[]
  readonly skipped: readonly S2kExportSkipped[]
  readonly notes: readonly string[]
}

/* ─────────────────────── 报告收集器（内部） ─────────────────────── */

const MAX_EXAMPLES = 5

class Collector {
  readonly warnings: S2kExportWarning[] = []
  readonly #skipped = new Map<string, { count: number; reason: string; examples: string[] }>()

  warn(code: string, message: string, subject?: string): void {
    this.warnings.push(subject === undefined ? { code, message } : { code, message, subject })
  }

  skip(code: string, reason: string, example?: string): void {
    const existing = this.#skipped.get(code)
    if (existing === undefined) {
      this.#skipped.set(code, {
        count: 1,
        reason,
        examples: example === undefined ? [] : [example],
      })
      return
    }
    existing.count += 1
    if (example !== undefined && existing.examples.length < MAX_EXAMPLES) {
      existing.examples.push(example)
    }
  }

  skipMany(code: string, count: number, reason: string, examples: readonly string[] = []): void {
    if (count <= 0) return
    this.#skipped.set(code, { count, reason, examples: examples.slice(0, MAX_EXAMPLES) })
  }

  skipped(): readonly S2kExportSkipped[] {
    return [...this.#skipped.entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([code, group]) => ({
        code,
        count: group.count,
        reason: group.reason,
        examples: group.examples,
      }))
  }
}

/* ─────────────────────── 数值 / 文本小工具 ─────────────────────── */

/** 正的有限数（导出前的数据健全性判断）。 */
function positive(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0
}

/** 有限数（可为零 / 负）。 */
function finite(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value)
}

/**
 * 数值 → 文本：12 位有效数字，去掉尾零。
 *
 * 12 位远高于 round-trip 要求的 6 位，又不会把 `0.1+0.2` 的尾差写成
 * 17 位无意义数字。`Number(...)` + `String(...)` 得到该 double 的最短
 * 可往返表示（SAP 与导入器都接受科学计数法，样例里就有 `2.5E-05`）。
 */
function numberText(value: number): string {
  if (!Number.isFinite(value)) {
    throw new S2kExportError(
      's2k-export-number-invalid',
      `导出数值不是有限数（${String(value)}）：文档里混进了 NaN / Infinity，请先修正模型。`,
    )
  }
  if (value === 0) return '0'
  return String(Number(value.toPrecision(12)))
}

/** 同一数值按文件单位反算（SI ÷ 导入器换算因子）。 */
function scaledText(value: number, factor: number): string {
  if (!positive(factor)) {
    throw new S2kExportError('s2k-export-scale-invalid', `单位换算因子不是正数（${String(factor)}）。`)
  }
  return numberText(value / factor)
}

/** 名称文本：去首尾空白、换行/制表压成空格、引号替换为单引号（否则会截断行）。 */
function nameText(value: string, fallback: string): string {
  const cleaned = value
    .replace(/[\r\n\t]+/gu, ' ')
    .replaceAll('"', "'")
    .trim()
  return cleaned === '' ? fallback : cleaned
}

/** 不含空格 / `=` / 引号的裸值可以直接写；其余加双引号。 */
const BARE_VALUE = /^[A-Za-z0-9_.+\-*/()#]+$/u

function valueText(value: string): string {
  return BARE_VALUE.test(value) ? value : `"${value}"`
}

/** 一行 `Key=Value   Key=Value`（行首缩进 3 个空格，与 SAP 一致）。 */
function row(pairs: readonly (readonly [string, string])[]): string {
  return pairs.map(([key, value]) => `${key}=${value}`).join('   ')
}

type SapAreaDistribution = 'One way' | 'Two way'

/**
 * 旧文档的 `auto` 在 SAP 里没有同名模式，按 BiO 的自动规则落到 SAP 的两种值：
 *
 * - 矩形且 `b/a >= 2`、面积局部 1 轴是短边 → `One way`（沿局部 1 轴，与
 *   BiO 的自动单向一致）；
 * - 其余（含非矩形、非细长矩形、三角形）→ `Two way`；
 * - 细长矩形但局部 1 轴是长边时，BiO 的自动荷载走向是长边，而 SAP 的
 *   `One way` 只沿局部 1 轴分配；两者无法同时满足，按 `Two way` 近似并
 *   在导出 warnings 里汇总提示。
 */
function autoSapDistribution(corners: readonly Point3[]): {
  readonly value: SapAreaDistribution
  readonly approximated: boolean
} {
  if (corners.length !== 4) return { value: 'Two way', approximated: false }
  const p0 = corners[0]
  const p1 = corners[1]
  const p2 = corners[2]
  const p3 = corners[3]
  if (p0 === undefined || p1 === undefined || p2 === undefined || p3 === undefined) {
    return { value: 'Two way', approximated: false }
  }
  const edge = (start: Point3, end: Point3): Point3 => [
    end[0] - start[0],
    end[1] - start[1],
    end[2] - start[2],
  ]
  const length = (vector: Point3): number => Math.hypot(vector[0], vector[1], vector[2])
  const e0 = edge(p0, p1)
  const e1 = edge(p1, p2)
  const e2 = edge(p2, p3)
  const e3 = edge(p3, p0)
  const l0 = length(e0)
  const l1 = length(e1)
  const l2 = length(e2)
  const l3 = length(e3)
  const tolerance = Math.max(l0, l1, l2, l3, 1) * 1e-9
  if (Math.abs(l0 - l2) > tolerance || Math.abs(l1 - l3) > tolerance) {
    return { value: 'Two way', approximated: false }
  }
  if (l0 === 0 || l1 === 0) return { value: 'Two way', approximated: false }
  const dot = e0[0] * e1[0] + e0[1] * e1[1] + e0[2] * e1[2]
  if (Math.abs(dot) > tolerance * Math.max(l0, l1)) {
    return { value: 'Two way', approximated: false }
  }
  const a = Math.min(l0, l1)
  const b = Math.max(l0, l1)
  if (b < 2 * a) return { value: 'Two way', approximated: false }
  return l0 <= l1
    ? { value: 'One way', approximated: false }
    : { value: 'Two way', approximated: true }
}

/* ─────────────────────────── TABLE 文本 ─────────────────────────── */

class S2kWriter {
  readonly #lines: string[] = []
  #tables = 0
  #rows = 0

  constructor(filename: string) {
    // 文件头与 SAP 同形但不写真实时间（见文件头说明：逐字节可复现）。
    this.#lines.push(`File ${filename} was saved on export by BiO (P7.18 s2k export)`)
    this.#lines.push('')
  }

  table(name: string, rows: readonly string[]): void {
    this.#tables += 1
    this.#lines.push(`TABLE:  "${name}"`)
    for (const text of rows) {
      this.#lines.push(`   ${text}`)
      this.#rows += 1
    }
    this.#lines.push('')
  }

  text(): string {
    return this.#lines.join('\n')
  }

  get tables(): number {
    return this.#tables
  }

  get rows(): number {
    return this.#rows
  }
}

/* ───────────────────────────── 单位 ───────────────────────────── */

/** 文件单位 → 导入器同一套换算因子（导出全部是"SI ÷ 因子"）。 */
function exportScaleOf(units: S2kExportUnit): S2kUnitScale {
  const length = units === 'mm' ? 'mm' : 'm'
  return unitScaleOf({
    raw: `N, ${length}, C`,
    force: 'N',
    length,
    temperature: 'C',
  })
}

/* ───────────────────────── 截面形状映射（v8 parts） ───────────────────────── */

/** v8 part shape → SAP 原生 Shape 名（只在列语义确定时登记）。 */
const NATIVE_PART_SAP_SHAPES: Readonly<Partial<Record<string, string>>> = {
  rect: 'Rectangular',
  circle: 'Circle',
  'circle-tube': 'Pipe',
  'rect-tube': 'Box/Tube',
  I: 'I/Wide Flange',
  box: 'Box/Tube',
}

interface NativeSectionFields {
  readonly sapShape: string
  readonly fields: readonly (readonly [string, string])[]
}

/**
 * uniform 单 part 截面 → SAP 原生形状 + 尺寸列；组合 / 钢筋层 / 几何不成立
 * 返回 `undefined`（调用方回退 SD 或跳过）。
 *
 * 几何判断与导入器同一口径：圆管 `2t < d`、箱形 `2t < min(b,h)`、
 * H 型钢腹板净高 `h − 2tf > 0`。写成非法原生行会让重导入直接跳过整个截面。
 */
function nativeSectionFields(
  section: FrameSection,
  scale: S2kUnitScale,
): NativeSectionFields | undefined {
  if (section.kind !== 'uniform' || section.parts.length !== 1) return undefined
  const part = section.parts[0]
  if (part === undefined || part.shape === 'rebar-layer') return undefined
  const sapShape = NATIVE_PART_SAP_SHAPES[part.shape]
  if (sapShape === undefined) return undefined
  const dim = (value: unknown): number | undefined =>
    typeof value === 'number' && positive(value) ? value : undefined
  if (part.shape === 'rect') {
    const b = dim(part.width)
    const h = dim(part.height)
    if (b === undefined || h === undefined) return undefined
    return { sapShape, fields: [['t3', scaledText(h, scale.lengthToM)], ['t2', scaledText(b, scale.lengthToM)]] }
  }
  if (part.shape === 'circle') {
    const d = dim(part.diameter)
    if (d === undefined) return undefined
    return { sapShape, fields: [['t3', scaledText(d, scale.lengthToM)]] }
  }
  if (part.shape === 'circle-tube') {
    const d = dim(part.outer)
    const t = dim(part.thickness)
    if (d === undefined || t === undefined || 2 * t >= d) return undefined
    return { sapShape, fields: [['t3', scaledText(d, scale.lengthToM)], ['tw', scaledText(t, scale.lengthToM)]] }
  }
  if (part.shape === 'rect-tube') {
    const outer = dim(part.outer)
    const t = dim(part.thickness)
    const height = dim(part.height ?? part.outer)
    if (outer === undefined || t === undefined || height === undefined) return undefined
    if (2 * t >= Math.min(outer, height)) return undefined
    return {
      sapShape,
      fields: [
        ['t3', scaledText(height, scale.lengthToM)],
        ['t2', scaledText(outer, scale.lengthToM)],
        ['tw', scaledText(t, scale.lengthToM)],
        ['tf', scaledText(t, scale.lengthToM)],
      ],
    }
  }
  if (part.shape === 'box') {
    const b = dim(part.width)
    const h = dim(part.height)
    const t = dim(part.wallThickness)
    if (b === undefined || h === undefined || t === undefined) return undefined
    if (2 * t >= Math.min(b, h)) return undefined
    return {
      sapShape,
      fields: [
        ['t3', scaledText(h, scale.lengthToM)],
        ['t2', scaledText(b, scale.lengthToM)],
        ['tw', scaledText(t, scale.lengthToM)],
        ['tf', scaledText(t, scale.lengthToM)],
      ],
    }
  }
  // I：v10 的 I 有独立上下翼缘；写出真实 t2/tf 与 t2b/tfb。
  if (part.shape !== 'I') return undefined
  const h = dim(part.height)
  const b = dim(part.flangeWidth)
  const tw = dim(part.webThickness)
  const tf = dim(part.flangeThickness)
  // 兼容旧内存对象：缺失下翼缘时按等翼缘（只可能是 v10 之前的构造器产出）。
  const b2 = dim(part.bottomFlangeWidth ?? part.flangeWidth)
  const tf2 = dim(part.bottomFlangeThickness ?? part.flangeThickness)
  if (
    h === undefined ||
    b === undefined ||
    tw === undefined ||
    tf === undefined ||
    b2 === undefined ||
    tf2 === undefined
  ) {
    return undefined
  }
  if (b < tw || b2 < tw || h - tf - tf2 <= 0) return undefined
  return {
    sapShape,
    fields: [
      ['t3', scaledText(h, scale.lengthToM)],
      ['t2', scaledText(b, scale.lengthToM)],
      ['tw', scaledText(tw, scale.lengthToM)],
      ['tf', scaledText(tf, scale.lengthToM)],
      ['t2b', scaledText(b2, scale.lengthToM)],
      ['tfb', scaledText(tf2, scale.lengthToM)],
    ],
  }
}

/** 截面特性是否可用于 SD 行（导入器要求 A/J/I33/I22 全为正）。 */
function usableProperties(properties: SectionProperties | undefined): properties is SectionProperties {
  if (properties === undefined) return false
  return (
    positive(properties.A) &&
    positive(properties.J) &&
    positive(properties.Iw) &&
    positive(properties.Iv)
  )
}

/**
 * 框架截面 → SD 行需要的特性（换算截面，与派生同一套公式）。
 *
 * `frameSectionDerived` 的 Iw / Iv 与 SAP `I33 / I22` 同轴（ADR-0021）：
 * `Iw = ∫v²dA`（绕第 3 轴 w，强轴）、`Iv = ∫w²dA`（绕第 2 轴 v，弱轴）。
 * 算不出（材料悬空 / 几何坏）返回 `undefined`，由调用方跳过并 warning。
 */
function sdPropertiesOf(
  section: FrameSection,
  materials: readonly StructMaterial[],
): SectionProperties | undefined {
  try {
    const derived = frameSectionDerived(section, materials)
    return {
      A: derived.A,
      J: derived.J,
      Iw: derived.Iw,
      Iv: derived.Iv,
      ...(positive(derived.Asv) ? { Asv: derived.Asv } : {}),
      ...(positive(derived.Asw) ? { Asw: derived.Asw } : {}),
    }
  } catch {
    return undefined
  }
}

/** 截面引用的材料 id（组合截面用参考材料；均匀 / 面截面用第一个 part）。 */
function sectionReferenceMaterialId(section: FrameSection | SurfaceSection): string | undefined {
  if (section.family === 'frame' && section.composite?.referenceMaterialId !== undefined) {
    return section.composite.referenceMaterialId
  }
  return section.parts[0]?.materialId
}

/* ─────────────────────────── 主函数 ─────────────────────────── */

interface ExportFrame {
  readonly member: DocumentMemberV8
  readonly id: number
  /** `CONNECTIVITY - FRAME` 的 `JointI` / `JointJ`（文档 joint id 的文本形式）。 */
  readonly joints: readonly [string, string]
  readonly point1: Point3
  readonly point2: Point3
  readonly section: FrameSection
  readonly materialLabel?: string
}

interface ExportSurfaceBase {
  readonly member: DocumentMemberV8
  readonly id: number
  /** `CONNECTIVITY - AREA` 的 `Joint1…4`（文档 joint id 的文本形式）。 */
  readonly joints: readonly string[]
  readonly corners: readonly Point3[]
}

interface ExportSurfaceShell extends ExportSurfaceBase {
  readonly loadOnly?: false
  readonly section: SurfaceSection
  readonly materialLabel?: string
}

interface ExportSurfaceLoadOnly extends ExportSurfaceBase {
  readonly loadOnly: true
  readonly section?: undefined
}

type ExportSurface = ExportSurfaceShell | ExportSurfaceLoadOnly

/** Link 属性定义写进哪张 SAP 分表。 */
type LinkPropertyTableKind =
  | 'linear'
  | 'multilinear'
  | 'damper'
  | 'gap'
  | 'hook'
  | 'rubber'
  | 'sliding'
  | 'tc-friction'
  | 'plastic-wen'
  | 'plastic-kinematic'

interface ExportLinkProperty {
  readonly def: LinkPropertyDef
  readonly label: string
  readonly sapType: string
  readonly tableKind: LinkPropertyTableKind
}

interface ExportLink {
  readonly member: DocumentMemberV8
  readonly id: number
  /** `CONNECTIVITY - LINK` 的 JointI / JointJ（1-joint 时只有 JointI）。 */
  readonly joints: readonly string[]
  readonly ground: boolean
  readonly property: ExportLinkProperty
  readonly beta?: number
}

const LINK_DOF_KEYS: readonly LinkDof[] = ['U1', 'U2', 'U3', 'R1', 'R2', 'R3']

function linkHasCurve(def: LinkPropertyDef): boolean {
  const directions = def.directions
  if (directions === null || typeof directions !== 'object') return false
  for (const dof of LINK_DOF_KEYS) {
    const direction = directions[dof]
    if (direction === undefined) continue
    if (Array.isArray(direction.curve) && direction.curve.length > 0) return true
  }
  return false
}

function linkPropertyTableKindOf(def: LinkPropertyDef): LinkPropertyTableKind | undefined {
  switch (def.type) {
    case 'linear':
    case 'coupled-linear':
      return 'linear'
    case 'multi-linear-elastic':
      return 'multilinear'
    case 'multi-linear-plastic':
      // 曲线型多线性塑性写 03 - MULTILINEAR（LinkType=MultiLinear Plastic）；
      // 无曲线的运动强化写 10 - PLASTIC (KINEMATIC)。
      return linkHasCurve(def) ? 'multilinear' : 'plastic-kinematic'
    case 'damper':
      return 'damper'
    case 'gap':
      return 'gap'
    case 'hook':
      return 'hook'
    case 'rubber-isolator':
    case 'high-damping-rubber-isolator':
      return 'rubber'
    case 'friction-isolator':
      return 'sliding'
    case 'tc-friction-isolator':
      return 'tc-friction'
    case 'plastic-wen':
      return 'plastic-wen'
    default:
      return undefined
  }
}

function sapLinkTypeOf(def: LinkPropertyDef): string | undefined {
  switch (def.type) {
    case 'linear':
    case 'coupled-linear':
      return 'Linear'
    case 'multi-linear-elastic':
      return 'MultiLinear Elastic'
    case 'multi-linear-plastic':
      return linkHasCurve(def) ? 'MultiLinear Plastic' : 'Plastic (Kinematic)'
    case 'damper':
      return 'Damper - Exponential'
    case 'gap':
      return 'Gap'
    case 'hook':
      return 'Hook'
    case 'rubber-isolator':
      return 'Rubber Isolator'
    case 'high-damping-rubber-isolator':
      return 'High-Damping Rubber Isolator'
    case 'friction-isolator':
      return 'Friction Isolator'
    case 'tc-friction-isolator':
      return 'T/C Friction Isolator'
    case 'plastic-wen':
      return 'Plastic (Wen)'
    default:
      return undefined
  }
}

function linkDirectionsOf(def: LinkPropertyDef): readonly (readonly [LinkDof, LinkDirectionalProps])[] {
  const directions = def.directions
  if (directions === null || typeof directions !== 'object') return []
  const entries: (readonly [LinkDof, LinkDirectionalProps])[] = []
  for (const dof of LINK_DOF_KEYS) {
    const direction = directions[dof]
    if (direction !== undefined && direction !== null && typeof direction === 'object') {
      entries.push([dof, direction])
    }
  }
  return entries
}

function isSixNonnegative(value: unknown): value is readonly number[] {
  return (
    Array.isArray(value) &&
    value.length === 6 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component) && component >= 0)
  )
}

/**
 * 文档 → `.s2k` 文本 + 统计（**只接受 v8**：joints 一等实体）。
 *
 * @throws {S2kExportError} 空模型（`s2k-nothing-to-export`）或文档里出现
 *        非有限数值等无法写成文本的情形。
 */
export function documentToS2k(document: ProjectDocumentV8, options: S2kExportOptions = {}): S2kExportResult {
  const units: S2kExportUnit = options.units ?? 'm'
  const scale = exportScaleOf(units)
  const collector = new Collector()

  const members: readonly DocumentMemberV8[] = Array.isArray(document.members) ? document.members : []
  const materials: readonly StructMaterial[] = Array.isArray(document.materials) ? document.materials : []
  const frameSectionsInput: readonly FrameSection[] = Array.isArray(document.frameSections)
    ? document.frameSections
    : []
  const surfaceSectionsInput: readonly SurfaceSection[] = Array.isArray(document.surfaceSections)
    ? document.surfaceSections
    : []
  const groups: readonly GroupV7[] = Array.isArray(document.groups) ? document.groups : []
  const patterns: readonly LoadPatternV7[] = Array.isArray(document.patterns) ? document.patterns : []
  /* ── 材料 ── */
  //
  // v8 的材料是独立对象（E kPa、density kN/m³），SAP 的 E1 / UnitMass 用 Pa /
  // kg/m³；换算只在这里做一次。材料名重复时加 #id 后缀，避免 SAP 里互相覆盖。
  const materialById = new Map<string, StructMaterial>()
  for (const material of materials) {
    if (!materialById.has(material.id)) materialById.set(material.id, material)
  }
  const materialLabels = new Map<string, string>()
  const usedMaterialLabels = new Set<string>()
  const materialGeneralRows: string[] = []
  const materialBasicRows: string[] = []
  for (const material of materialById.values()) {
    const E = material.elastic.E * 1000
    if (!positive(E)) {
      collector.skip(
        'material-not-exported',
        '材料缺少正的弹性模量 E（没有 E 的材料无法写进 SAP），整条材料不导出；引用它的构件按无材料处理。',
        material.name,
      )
      continue
    }
    const label = uniqueLabel(
      nameText(typeof material.name === 'string' ? material.name : '', `MAT-${material.id}`),
      material.id,
      usedMaterialLabels,
      (duplicate) =>
        collector.warn(
          'material-name-duplicate',
          `材料名「${duplicate}」重复；已给后出现的那条加「#id」后缀，避免 SAP 里两条材料互相覆盖。`,
          duplicate,
        ),
    )
    materialLabels.set(material.id, label)
    const nu = finite(material.elastic.nu) && material.elastic.nu > 0 && material.elastic.nu < 0.5
      ? material.elastic.nu
      : undefined
    const typeText = materialTypeText(material, collector)
    const alpha = positive(material.elastic.alpha) ? material.elastic.alpha : undefined
    // kN/m³ → kg/m³（SAP 的 UnitMass / UnitWeight 是质量 / 重量密度）。
    const densityKg = positive(material.elastic.density)
      ? (material.elastic.density * 1000) / GRAVITY
      : undefined
    materialGeneralRows.push(
      row([
        ['Material', valueText(label)],
        ['Type', valueText(typeText)],
        ['SymType', 'Isotropic'],
        ['TempDepend', 'No'],
      ]),
    )
    materialBasicRows.push(
      row([
        ['Material', valueText(label)],
        ['E1', scaledText(E, scale.modulusToPa)],
        // G = E / (2(1+ν))；ν 缺失时按 0 写（导入器不读 G12，SAP 需要它）。
        ['G12', scaledText(E / (2 * (1 + (nu ?? 0))), scale.modulusToPa)],
        ...(nu === undefined ? [] : [['U12', numberText(nu)] as const]),
        ...(alpha === undefined ? [] : [['A1', numberText(alpha)] as const]),
        ...(densityKg === undefined
          ? []
          : [
              ['UnitMass', scaledText(densityKg, scale.unitMassToKgM3)] as const,
              ['UnitWeight', scaledText(densityKg * GRAVITY, scale.unitWeightToNm3)] as const,
            ]),
      ]),
    )
  }
  const fallbackMaterialLabel = materialLabels.values().next().value
  const materialLabelForReference = (id: string | undefined): string | undefined => {
    if (id === undefined) return fallbackMaterialLabel
    return materialLabels.get(id) ?? fallbackMaterialLabel
  }

  /* ── 框架截面 ── */
  const frameSectionLabels = new Map<string, string>()
  const usedSectionLabels = new Set<string>()
  const frameSectionRows: string[] = []
  for (const section of frameSectionsInput) {
    if (frameSectionLabels.has(section.id)) continue
    const label = uniqueLabel(
      nameText(typeof section.name === 'string' ? section.name : '', `S-${section.id}`),
      section.id,
      usedSectionLabels,
      (duplicate) =>
        collector.warn(
          'section-name-duplicate',
          `截面名「${duplicate}」重复；已给后出现的那条加「#id」后缀，避免 SAP 里两条截面互相覆盖。`,
          duplicate,
        ),
    )
    const referenceMaterialId = sectionReferenceMaterialId(section)
    // v8 的截面没有显式 `properties`：特性一律从 parts 重算（换算截面）。
    // 原生形状行也带上它——SAP 的 FRAME SECTION 表读的就是这些列，缺列会让
    // 重导入把截面判成"特性缺失"而丢掉截面。
    const properties = sdPropertiesOf(section, materials)
    const native = nativeSectionFields(section, scale)
    if (native !== undefined) {
      frameSectionLabels.set(section.id, label)
      frameSectionRows.push(
        frameSectionRow(label, {
          materialLabel: materialLabelForReference(referenceMaterialId),
          shape: native.sapShape,
          fields: native.fields,
          properties: usableProperties(properties) ? properties : undefined,
          scale,
        }),
      )
      continue
    }
    // 组合截面 / 钢筋层 / 原生几何不成立：SD Section + 换算截面特性。
    if (!usableProperties(properties)) {
      collector.skip(
        'frame-section-not-exported',
        '截面不是可写的单 part 原生形状，也算不出完整的 A / TorsConst / I33 / I22（SD Section 需要它们），整条截面不导出；引用它的构件随之跳过。',
        section.name,
      )
      continue
    }
    collector.warn(
      'section-sd-fallback',
      section.kind === 'composite'
        ? `组合截面「${section.name}」（${section.composite?.type ?? '组合'}）的 SAP 原生列语义不存在；` +
          '已写成 SD Section 并带上换算截面特性——弹性刚度一致，但 SAP 里看到的是"' +
          'Section Designer 截面"而不是多材料分区，设计验算需在 SAP 里另建组合截面。'
        : `截面「${section.name}」的 SAP 原生列语义不确定或几何不成立；` +
          '已写成 SD Section 并带上完整截面特性——刚度不变，但 SAP 里显示的是"Section Designer 截面"而不是真实轮廓。',
      section.name,
    )
    frameSectionLabels.set(section.id, label)
    frameSectionRows.push(
      frameSectionRow(label, {
        materialLabel: materialLabelForReference(referenceMaterialId),
        shape: 'SD Section',
        fields: [],
        properties,
        scale,
      }),
    )
  }

  /* ── 面截面 ── */
  const surfaceSectionLabels = new Map<string, string>()
  const surfaceSectionRows: string[] = []
  for (const section of surfaceSectionsInput) {
    if (surfaceSectionLabels.has(section.id)) continue
    const thickness = positive(section.thickness) ? section.thickness : undefined
    if (thickness === undefined) {
      collector.skip(
        'surface-section-not-exported',
        '面截面缺少正的 thickness，无法写进 SAP；引用它的面随之跳过。',
        section.name,
      )
      continue
    }
    const label = uniqueLabel(
      nameText(typeof section.name === 'string' ? section.name : '', `SS-${section.id}`),
      section.id,
      usedSectionLabels,
      (duplicate) =>
        collector.warn(
          'section-name-duplicate',
          `截面名「${duplicate}」重复；已给后出现的那条加「#id」后缀，避免 SAP 里两条截面互相覆盖。`,
          duplicate,
        ),
    )
    const materialLabel = materialLabelForReference(sectionReferenceMaterialId(section))
    surfaceSectionLabels.set(section.id, label)
    surfaceSectionRows.push(
      row([
        ['Section', valueText(label)],
        ...(materialLabel === undefined ? [] : [['Material', valueText(materialLabel)] as const]),
        ['MatAngle', '0'],
        ['AreaType', 'Shell'],
        ['Type', 'Shell-Thin'],
        ['DrillDOF', 'Yes'],
        ['Thickness', scaledText(thickness, scale.lengthToM)],
        ['BendThick', scaledText(thickness, scale.lengthToM)],
      ]),
    )
  }

  /* ── Link 属性定义 ── */
  const linkPropertiesInput: readonly LinkPropertyDef[] = Array.isArray(document.linkProperties)
    ? document.linkProperties
    : []
  const exportLinkProperties: ExportLinkProperty[] = []
  const linkPropertyById = new Map<string, ExportLinkProperty>()
  const usedLinkPropertyLabels = new Set<string>()
  for (const definition of linkPropertiesInput) {
    if (definition === null || typeof definition !== 'object') continue
    const id: unknown = definition.id
    if (typeof id !== 'string' || id === '') continue
    if (linkPropertyById.has(id)) continue
    const tableKind = linkPropertyTableKindOf(definition)
    const sapType = sapLinkTypeOf(definition)
    if (tableKind === undefined || sapType === undefined) {
      collector.skip(
        'link-property-not-exported',
        `Link 属性类型 ${String(definition.type)} 没有 SAP 分表列语义（或运行时未知）；整条属性不导出，引用它的 Link 一并跳过。`,
        typeof definition.name === 'string' ? definition.name : id,
      )
      continue
    }
    const label = uniqueLabel(
      nameText(typeof definition.name === 'string' ? definition.name : '', `LP-${id}`),
      id,
      usedLinkPropertyLabels,
      (duplicate) =>
        collector.warn(
          'link-property-name-duplicate',
          `Link 属性名「${duplicate}」重复；已给后出现的那条加「#id」后缀，避免 SAP 里两条属性互相覆盖。`,
          duplicate,
        ),
    )
    const exportable: ExportLinkProperty = { def: definition, label, sapType, tableKind }
    exportLinkProperties.push(exportable)
    linkPropertyById.set(id, exportable)
  }

  /* ── JOINT 表：v7 joints 直出，不按构件端点重编号 ── */
  const jointLabels = new Map<number, string>()
  const jointPointById = new Map<number, Point3>()
  /** 同一坐标的多个 joint（v7 允许，但重导入会按 1 µm 吸附成一个）——显式警告。 */
  const seenJointCoords = new Set<string>()
  /** 写进 JOINT COORDINATES 的行（文档 joints 顺序 = 表顺序，逐字节可复现）。 */
  const jointEntries: { readonly label: string; readonly point: Point3 }[] = []
  const jointsInput: readonly Joint[] = Array.isArray(document.joints) ? document.joints : []
  for (const joint of jointsInput) {
    // 运行时防御：文档可能来自外部（坏文件），不能让一个畸形条目炸掉整次导出。
    if (joint === null || typeof joint !== 'object' || Array.isArray(joint)) {
      collector.warn(
        'joint-invalid',
        `JOINT 表里有一条不是对象的条目（${describeValue(joint)}），已跳过；请修好文档里的 joints。`,
      )
      continue
    }
    const id: unknown = joint.id
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
      collector.warn(
        'joint-id-invalid',
        `JOINT 表里有一个 joint 的 id=${describeValue(id)} 不是正整数，已跳过；` +
          '构件 / 支座 / 荷载都按 joint id 引用，发出去的编号必须在文档内唯一且为正。',
      )
      continue
    }
    if (jointLabels.has(id)) {
      collector.warn(
        'joint-id-duplicate',
        `joint id ${id} 在 joints 表里重复，后出现的条目已跳过；` +
          '重复编号会让构件 / 支座 / 荷载引用指向不确定的那个节点。',
      )
      continue
    }
    const point = pointOf(joint.coords)
    if (point === undefined) {
      collector.warn(
        'joint-coords-invalid',
        `joint ${id} 的 coords 不是 3 个有限数（${describeValue(joint.coords)}），已跳过；` +
          'NaN / Infinity 会污染整张刚度矩阵。',
      )
      continue
    }
    const coordKey = nodeKey(point)
    if (seenJointCoords.has(coordKey)) {
      collector.warn(
        'joint-coordinate-duplicate',
        `joint ${id} 与另一个 joint 坐标相同（1 µm 内）；SAP 里会是两个独立节点，` +
          '但本仓库重导入时会按容差吸附合并成一个（构件会因此相连）。需要保持分离请在 SAP 里微调坐标。',
      )
    }
    seenJointCoords.add(coordKey)
    jointLabels.set(id, String(id))
    jointPointById.set(id, point)
    jointEntries.push({ label: String(id), point })
  }

  const exportedFrames: ExportFrame[] = []
  const exportedSurfaces: ExportSurface[] = []
  const exportedLinks: ExportLink[] = []

  for (const member of members) {
    if (!isRecordMember(member)) continue
    if (member.kind === 'link') {
      let property =
        member.linkPropertyId === undefined ? undefined : linkPropertyById.get(member.linkPropertyId)
      if (member.linkPropertyId !== undefined && property === undefined) {
        collector.skip(
          'link-property-not-exported',
          'Link 引用的 linkPropertyId 不在可导出的 linkProperties 里（类型无 SAP 分表语义 / 属性被跳过）；该 Link 跳过。',
          `${memberLabel(member)} → ${member.linkPropertyId}`,
        )
        continue
      }
      if (property === undefined) {
        // v10 兼容简写：只有 stiffness、没有 linkPropertyId 的手写 / 旧输入。
        // 合成一条 linear 属性导出，保证重导入后仍有确定的本构。
        if (
          !isSixNonnegative(member.stiffness) ||
          !member.stiffness.some((component) => component > 0)
        ) {
          collector.skip(
            'link-property-missing',
            'Link 既没有可导出的 linkPropertyId，也没有合法的 6 分量非负刚度 stiffness（全 0 等于不连接）；无法写出 Link 属性，跳过该 Link。',
            memberLabel(member),
          )
          continue
        }
        const stiffness = member.stiffness
        let syntheticId = `linkprop-member-${member.id}`
        let suffix = 2
        while (linkPropertyById.has(syntheticId)) {
          syntheticId = `linkprop-member-${member.id}-${suffix}`
          suffix += 1
        }
        const directions: Partial<Record<LinkDof, LinkDirectionalProps>> = {}
        for (let index = 0; index < LINK_DOF_KEYS.length; index += 1) {
          const dof = LINK_DOF_KEYS[index]
          const value = stiffness[index]
          if (dof === undefined || value === undefined) continue
          directions[dof] = { effectiveStiffness: value }
        }
        const definition: LinkPropertyDef = {
          id: syntheticId,
          name: `Link ${member.id}`,
          type: 'linear',
          directions,
        }
        const label = uniqueLabel(
          `Link ${member.id}`,
          syntheticId,
          usedLinkPropertyLabels,
          (duplicate) =>
            collector.warn(
              'link-property-name-duplicate',
              `Link 属性名「${duplicate}」重复；已给后出现的那条加「#id」后缀，避免 SAP 里两条属性互相覆盖。`,
              duplicate,
            ),
        )
        property = { def: definition, label, sapType: 'Linear', tableKind: 'linear' }
        exportLinkProperties.push(property)
        linkPropertyById.set(syntheticId, property)
      }

      const refs = member.joints
      if (!Array.isArray(refs)) {
        collector.skip(
          'member-geometry-invalid',
          'Link 的 joints 引用不是数组，无法写进 CONNECTIVITY - LINK；跳过。',
          memberLabel(member),
        )
        continue
      }
      const ground = member.linkGround === true
      if (ground) {
        if (refs.length !== 1) {
          collector.skip(
            'member-geometry-invalid',
            '1-joint（落地）Link 的 joints 必须恰好 1 个；linkGround=true 与 joints 个数不一致，跳过。',
            memberLabel(member),
          )
          continue
        }
      } else if (refs.length !== 2) {
        collector.skip(
          'member-geometry-invalid',
          'Link 的 joints 必须是 1 个（linkGround=true）或 2 个，无法写进 CONNECTIVITY - LINK；跳过。',
          memberLabel(member),
        )
        continue
      }
      const linkJointLabels: string[] = []
      let missingJoint = false
      for (const jointId of refs) {
        const label = jointLabels.get(jointId)
        if (label === undefined) {
          missingJoint = true
          break
        }
        linkJointLabels.push(label)
      }
      if (missingJoint) {
        collector.skip(
          'link-unknown-joint',
          'Link 引用的 joint 不存在 / 坐标非法（见 JOINT 警告），无法写进 CONNECTIVITY - LINK；跳过该 Link。',
          memberLabel(member),
        )
        continue
      }
      if (member.linkAxes !== undefined) {
        collector.warn(
          'link-axes-not-exported',
          'Link 的显式局部轴 linkAxes（局部 x / y 向量）没有写入 s2k：SAP 的 LINK LOCAL AXES 高级表语义未在本导出器实现，重导入后只保留 beta / 默认局部轴。',
          memberLabel(member),
        )
      }
      const beta = finite(member.beta) ? member.beta : undefined
      exportedLinks.push({
        member,
        id: member.id,
        joints: linkJointLabels,
        ground,
        property,
        ...(beta === undefined ? {} : { beta }),
      })
      continue
    }
    if (member.kind === 'solid') {
      collector.skip(
        'member-solid-not-exported',
        '体块（solid）不在 s2k 导出范围（SAP 的实体单元表与命名空间不同），整块跳过；引用它的支座 / 荷载也跳过。',
        memberLabel(member),
      )
      continue
    }
    if (member.kind === 'frame') {
      if (member.taper !== undefined) {
        collector.skip(
          'frame-taper-not-exported',
          '变截面（taper / Nonprismatic）需要 FRAME SECTION PROPERTIES 05 的 StartSect/EndSect 与多段定义；本期不导出半截 Nonprismatic，整根框架跳过（不静默当常截面写）。',
          memberLabel(member),
        )
        continue
      }
      const refs = member.joints
      if (!Array.isArray(refs) || refs.length !== 2) {
        collector.skip(
          'member-geometry-invalid',
          '框架的 joints 引用不是恰好两个，无法写进 CONNECTIVITY - FRAME，跳过。',
          memberLabel(member),
        )
        continue
      }
      const jointI = refs[0]
      const jointJ = refs[1]
      const point1 = typeof jointI === 'number' ? jointPointById.get(jointI) : undefined
      const point2 = typeof jointJ === 'number' ? jointPointById.get(jointJ) : undefined
      const labelI = typeof jointI === 'number' ? jointLabels.get(jointI) : undefined
      const labelJ = typeof jointJ === 'number' ? jointLabels.get(jointJ) : undefined
      if (point1 === undefined || point2 === undefined || labelI === undefined || labelJ === undefined) {
        collector.skip(
          'member-joint-missing',
          '框架引用的 joint 不存在或坐标非法（见 JOINT 警告），无法写进 CONNECTIVITY - FRAME，跳过。',
          memberLabel(member),
        )
        continue
      }
      if (Math.hypot(point1[0] - point2[0], point1[1] - point2[1], point1[2] - point2[2]) <= NODE_SNAP_TOLERANCE) {
        collector.skip(
          'member-geometry-invalid',
          '框架两端点重合（零长度），SAP 无法建立单元，跳过。',
          memberLabel(member),
        )
        continue
      }
      const section = frameSectionsInput.find((candidate) => candidate.id === member.sectionId)
      const sectionLabel = member.sectionId === undefined ? undefined : frameSectionLabels.get(member.sectionId)
      if (section === undefined || sectionLabel === undefined) {
        collector.skip(
          'frame-section-missing',
          '框架引用的截面不存在或未导出（见截面警告），SAP 不接受没有截面的框架，跳过该构件。',
          memberLabel(member),
        )
        continue
      }
      const materialLabel = materialLabelOf(sectionReferenceMaterialId(section), materialLabels)
      const frame: ExportFrame = {
        member,
        id: member.id,
        joints: [labelI, labelJ],
        point1,
        point2,
        section,
        ...(materialLabel === undefined ? {} : { materialLabel }),
      }
      exportedFrames.push(frame)
      if (member.offsets !== undefined) {
        collector.warn(
          'member-offsets-not-exported',
          '刚臂偏移（offsets）不在 s2k 导出范围；已按控制点直接相连写出，端部偏移失效，刚度会与当前文档不同。需要偏移请在 SAP 里用 Insertion Point。',
          memberLabel(member),
        )
      }
      if (member.plasticHinge !== undefined) {
        collector.warn(
          'member-plastic-hinge-not-exported',
          '集中塑性铰（plasticHinge）不在 s2k 导出范围；SAP 侧需要重新定义 hinge。弹性刚度不受影响。',
          memberLabel(member),
        )
      }
      if (Array.isArray(member.interiorJoints) && member.interiorJoints.length > 0) {
        collector.warn(
          'member-interior-joints-not-exported',
          '框架的中段连接点（interiorJoints）不在 s2k 导出范围：SAP 需要把构件拆成多段才能在该处连接，' +
            '本期保留单根框架（几何相同），这些中段连接点在 SAP 里会表现为孤立节点、不与杆件相连。',
          memberLabel(member),
        )
      }
      continue
    }
    if (member.kind === 'surface') {
      const refs = member.joints
      if (!Array.isArray(refs) || (refs.length !== 3 && refs.length !== 4)) {
        collector.skip(
          'surface-corners-invalid',
          '面的 joints 引用数不是 3 或 4，SAP 的 AREA 连通表只接受三角 / 四角面，跳过。',
          memberLabel(member),
        )
        continue
      }
      const cornerPoints: Point3[] = []
      const cornerLabels: string[] = []
      let invalid = false
      for (const jointId of refs) {
        const point = typeof jointId === 'number' ? jointPointById.get(jointId) : undefined
        const label = typeof jointId === 'number' ? jointLabels.get(jointId) : undefined
        if (point === undefined || label === undefined) {
          invalid = true
          break
        }
        cornerPoints.push(point)
        cornerLabels.push(label)
      }
      if (invalid) {
        collector.skip(
          'surface-joint-missing',
          '面引用的 joint 不存在或坐标非法（见 JOINT 警告），无法写进 CONNECTIVITY - AREA，跳过。',
          memberLabel(member),
        )
        continue
      }
      if (degenerateCorners(cornerPoints)) {
        collector.skip(
          'surface-corners-invalid',
          '面的相邻角点重合（退化面），SAP 会拒绝该面积单元，跳过。',
          memberLabel(member),
        )
        continue
      }
      if (member.surface?.behavior === 'none') {
        // SAP 的 None 面积对象不参与刚度，但保留几何并可作为
        // Uniform to Frame 的导荷载体；这就是文档层的只导荷面。
        const loadOnlySurface: ExportSurface = {
          member,
          id: member.id,
          joints: cornerLabels,
          corners: cornerPoints,
          loadOnly: true,
        }
        exportedSurfaces.push(loadOnlySurface)
        continue
      }
      const section = surfaceSectionsInput.find((candidate) => candidate.id === member.sectionId)
      const sectionLabel = member.sectionId === undefined ? undefined : surfaceSectionLabels.get(member.sectionId)
      if (section === undefined || sectionLabel === undefined) {
        collector.skip(
          'surface-section-missing',
          '面引用的截面不存在或未导出（见截面警告），SAP 不接受没有面截面的 AREA，跳过该面。',
          memberLabel(member),
        )
        continue
      }
      const materialLabel = materialLabelOf(sectionReferenceMaterialId(section), materialLabels)
      const surface: ExportSurface = {
        member,
        id: member.id,
        joints: cornerLabels,
        corners: cornerPoints,
        section,
        ...(materialLabel === undefined ? {} : { materialLabel }),
      }
      exportedSurfaces.push(surface)
      continue
    }
    collector.skip(
      'member-kind-unknown',
      `未知构件种类（${String(member.kind)}）不在 s2k 导出范围，跳过。`,
      memberLabel(member),
    )
  }

  const exportedMembers = exportedFrames.length + exportedSurfaces.length
  if (exportedMembers === 0 && exportedLinks.length === 0 && exportLinkProperties.length === 0) {
    const skipped = collector.skipped()
    throw new S2kExportError(
      's2k-nothing-to-export',
      '当前模型没有可导出的框架 / 面 / Link 构件或 Link 属性：SAP2000 的 s2k 需要至少一个可写出的对象。' +
        '体块与变截面本期不导出（见 skipped 明细）。',
      'document',
      skipped,
    )
  }

  /* ── Link 表（v10 Link 属性 / 连接 / 赋值 / 局部轴 / 频变） ── */
  const linkRowsByKind: Record<LinkPropertyTableKind, string[]> = {
    linear: [],
    multilinear: [],
    damper: [],
    gap: [],
    hook: [],
    rubber: [],
    sliding: [],
    'tc-friction': [],
    'plastic-wen': [],
    'plastic-kinematic': [],
  }
  const linkGeneralRows: string[] = []
  const linkFrequencyGeneralRows: string[] = []
  const linkFrequencyDetailRows: string[] = []
  const linkFrequencyLabelByPropertyId = new Map<string, string>()
  for (const property of exportLinkProperties) {
    const def = property.def
    const generalPairs: (readonly [string, string])[] = [
      ['Link', valueText(property.label)],
      ['LinkType', valueText(property.sapType)],
    ]
    const mass = finite(def.mass) && def.mass >= 0 ? def.mass : 0
    const weight = finite(def.weight) && def.weight >= 0 ? def.weight : 0
    const inertia = def.rotInertia
    const inertiaValues =
      Array.isArray(inertia) && inertia.length === 3 && inertia.every((value) => finite(value))
        ? (inertia as readonly number[])
        : [0, 0, 0]
    generalPairs.push(
      ['Mass', scaledText(mass, scale.forceToN / scale.lengthToM)],
      ['Weight', scaledText(weight, scale.forceToN)],
      ['RotInert1', scaledText(inertiaValues[0] ?? 0, scale.forceToN * scale.lengthToM)],
      ['RotInert2', scaledText(inertiaValues[1] ?? 0, scale.forceToN * scale.lengthToM)],
      ['RotInert3', scaledText(inertiaValues[2] ?? 0, scale.forceToN * scale.lengthToM)],
    )
    if (finite(def.defLength) && def.defLength > 0) {
      generalPairs.push(['DefLength', scaledText(def.defLength, scale.lengthToM)])
    }
    if (finite(def.defArea) && def.defArea > 0) {
      generalPairs.push(['DefArea', scaledText(def.defArea, scale.areaToM2)])
    }
    const pDelta =
      Array.isArray(def.pDelta) && def.pDelta.length === 4 && def.pDelta.every((value) => finite(value))
        ? (def.pDelta as readonly number[])
        : [0, 0, 0, 0]
    generalPairs.push(
      ['PDM2I', numberText(pDelta[0] ?? 0)],
      ['PDM2J', numberText(pDelta[1] ?? 0)],
      ['PDM3I', numberText(pDelta[2] ?? 0)],
      ['PDM3J', numberText(pDelta[3] ?? 0)],
      ['StiffDFact', '1'],
    )
    linkGeneralRows.push(row(generalPairs))

    const propertyDirections = linkDirectionsOf(def)
    if (
      property.tableKind === 'linear' &&
      propertyDirections.some(
        ([, direction]) =>
          direction.nonlinear === true ||
          direction.stiffness !== undefined ||
          direction.damping !== undefined,
      )
    ) {
      collector.warn(
        'link-linear-nonlinear-not-exported',
        'Link 属性是 linear 类型但方向属性带非线性刚度 / 阻尼（nonlinear / stiffness / damping）；SAP 的 02 - LINEAR 只写有效刚度 / 阻尼，非线性参数未导出。',
        property.label,
      )
    }

    // 频变属性（若有）；无效结构显式警告后按无频变导出。
    const fd = def.frequencyDependent
    if (
      fd !== undefined &&
      !exportedLinks.some((link) => link.property.def.id === def.id)
    ) {
      collector.warn(
        'link-fd-unreferenced',
        'Link 属性定义了 frequencyDependent，但没有任何 Link 引用它；SAP 的 LINK PROPERTY ASSIGNMENTS 只能通过 LinkFDProp 关联频变属性，重导入后这条未被引用的频变数据会丢失。',
        property.label,
      )
    }
    if (fd !== undefined) {
      const frequencies = fd.frequencies
      const stiffnessRows = fd.stiffness
      const dampingRows = fd.damping
      const fdValid =
        Array.isArray(frequencies) &&
        frequencies.length > 0 &&
        Array.isArray(stiffnessRows) &&
        stiffnessRows.length === frequencies.length &&
        Array.isArray(dampingRows) &&
        dampingRows.length === frequencies.length &&
        frequencies.every(
          (value, index) =>
            finite(value) &&
            value >= 0 &&
            (index === 0 || (frequencies[index - 1] !== undefined && value > (frequencies[index - 1] as number))),
        ) &&
        stiffnessRows.every(
          (matrix) =>
            Array.isArray(matrix) &&
            matrix.length === 36 &&
            matrix.every((value) => finite(value)),
        ) &&
        dampingRows.every(
          (matrix) =>
            Array.isArray(matrix) &&
            matrix.length === 36 &&
            matrix.every((value) => finite(value)),
        )
      if (!fdValid) {
        collector.warn(
          'link-fd-invalid',
          'Link 属性的 frequencyDependent 不是"频率严格升序 + 每频率 36 项刚度 / 阻尼矩阵"的合法结构；已跳过频变导出（Link 本身仍按有效刚度 / 阻尼导出）。',
          property.label,
        )
      } else {
        const fdLabel = uniqueLabel(
          `${property.label}-FD`,
          def.id,
          usedLinkPropertyLabels,
          (duplicate) =>
            collector.warn(
              'link-fd-name-duplicate',
              `频变 Link 属性名「${duplicate}」已存在；已给后出现的那条加「#id」后缀。`,
              duplicate,
            ),
        )
        linkFrequencyLabelByPropertyId.set(def.id, fdLabel)
        linkFrequencyGeneralRows.push(row([['Link', valueText(fdLabel)]]))
        for (const [frequencyIndex, frequency] of frequencies.entries()) {
          const stiffness = stiffnessRows[frequencyIndex] ?? []
          const damping = dampingRows[frequencyIndex] ?? []
          for (let left = 0; left < 6; left += 1) {
            for (let right = left; right < 6; right += 1) {
              const leftDof = LINK_DOF_KEYS[left]
              const rightDof = LINK_DOF_KEYS[right]
              if (leftDof === undefined || rightDof === undefined) continue
              const token = left === right ? leftDof : `${leftDof}${rightDof}`
              const leftTrans = left < 3
              const rightTrans = right < 3
              const fieldKind =
                leftTrans && rightTrans ? 'trans' : !leftTrans && !rightTrans ? 'rot' : 'mixed'
              const stiffnessField =
                fieldKind === 'trans' ? 'TransK' : fieldKind === 'rot' ? 'RotK' : 'TransRotK'
              const dampingField =
                fieldKind === 'trans' ? 'TransC' : fieldKind === 'rot' ? 'RotC' : 'TransRotC'
              const factor =
                fieldKind === 'trans'
                  ? scale.forceToN / scale.lengthToM
                  : fieldKind === 'rot'
                    ? scale.forceToN * scale.lengthToM
                    : scale.forceToN
              linkFrequencyDetailRows.push(
                row([
                  ['Link', valueText(fdLabel)],
                  ['DOF', token],
                  ['Frequency', numberText(frequency)],
                  [stiffnessField, scaledText(stiffness[left * 6 + right] ?? 0, factor)],
                  [dampingField, scaledText(damping[left * 6 + right] ?? 0, factor)],
                ]),
              )
            }
          }
        }
      }
    }

    const targetRows = linkRowsByKind[property.tableKind]
    if (property.tableKind === 'linear' && def.type === 'coupled-linear') {
      const stiffnessMatrix =
        Array.isArray(def.coupledStiffness) &&
        def.coupledStiffness.length === 36 &&
        def.coupledStiffness.every((value) => finite(value))
          ? def.coupledStiffness
          : undefined
      const dampingMatrix =
        Array.isArray(def.coupledDamping) &&
        def.coupledDamping.length === 36 &&
        def.coupledDamping.every((value) => finite(value))
          ? def.coupledDamping
          : undefined
      if (stiffnessMatrix === undefined) {
        collector.warn(
          'link-coupled-matrix-invalid',
          'coupled-linear Link 属性的 coupledStiffness 不是 36 个有限数；仍按零矩阵写出，重导入后耦合刚度会丢失。',
          property.label,
        )
      }
      const K = stiffnessMatrix ?? Array.from({ length: 36 }, () => 0)
      const C = dampingMatrix ?? Array.from({ length: 36 }, () => 0)
      for (let index = 0; index < 6; index += 1) {
        const dof = LINK_DOF_KEYS[index]
        if (dof === undefined) continue
        const trans = index < 3
        const factor = trans
          ? scale.forceToN / scale.lengthToM
          : scale.forceToN * scale.lengthToM
        const direction = def.directions?.[dof]
        const pairs: (readonly [string, string])[] = [
          ['Link', valueText(property.label)],
          ['DOF', dof],
          ['Fixed', direction?.fixed === true ? 'Yes' : 'No'],
        ]
        if (direction?.fixed !== true) {
          pairs.push(
            [trans ? 'TransKE' : 'RotKE', scaledText(K[index * 6 + index] ?? 0, factor)],
            [trans ? 'TransCE' : 'RotCE', scaledText(C[index * 6 + index] ?? 0, factor)],
          )
        }
        targetRows.push(row(pairs))
      }
      for (let left = 0; left < 6; left += 1) {
        for (let right = left + 1; right < 6; right += 1) {
          const leftDof = LINK_DOF_KEYS[left]
          const rightDof = LINK_DOF_KEYS[right]
          if (leftDof === undefined || rightDof === undefined) continue
          const stiffness = K[left * 6 + right] ?? 0
          const damping = C[left * 6 + right] ?? 0
          const leftTrans = left < 3
          const rightTrans = right < 3
          const fieldKind =
            leftTrans && rightTrans ? 'trans' : !leftTrans && !rightTrans ? 'rot' : 'mixed'
          const factor =
            fieldKind === 'trans'
              ? scale.forceToN / scale.lengthToM
              : fieldKind === 'rot'
                ? scale.forceToN * scale.lengthToM
                : scale.forceToN
          targetRows.push(
            row([
              ['Link', valueText(property.label)],
              ['DOF', `${leftDof}${rightDof}`],
              ['Fixed', 'No'],
              [
                fieldKind === 'trans' ? 'TransKE' : fieldKind === 'rot' ? 'RotKE' : 'TransRotKE',
                scaledText(stiffness, factor),
              ],
              [
                fieldKind === 'trans' ? 'TransCE' : fieldKind === 'rot' ? 'RotCE' : 'TransRotCE',
                scaledText(damping, factor),
              ],
            ]),
          )
        }
      }
      continue
    }
    for (const [dof, direction] of linkDirectionsOf(def)) {
      if (direction === null || typeof direction !== 'object') continue
      const trans = dof.startsWith('U')
      const stiffnessFactor = trans
        ? scale.forceToN / scale.lengthToM
        : scale.forceToN * scale.lengthToM
      const forceFactor = trans ? scale.forceToN : scale.forceToN * scale.lengthToM
      const displacementFactor = trans ? scale.lengthToM : 1
      const effectiveStiffnessKey = trans ? 'TransKE' : 'RotKE'
      const effectiveDampingKey = trans ? 'TransCE' : 'RotCE'
      const stiffnessKey = trans ? 'TransK' : 'RotK'
      const dampingKey = trans ? 'TransC' : 'RotC'
      if (property.tableKind === 'linear') {
        const pairs: (readonly [string, string])[] = [
          ['Link', valueText(property.label)],
          ['DOF', dof],
          ['Fixed', direction.fixed === true ? 'Yes' : 'No'],
        ]
        if (direction.fixed !== true) {
          pairs.push(
            [
              effectiveStiffnessKey,
              scaledText(direction.effectiveStiffness ?? 0, stiffnessFactor),
            ],
            [
              effectiveDampingKey,
              scaledText(direction.effectiveDamping ?? 0, stiffnessFactor),
            ],
          )
        }
        targetRows.push(row(pairs))
        continue
      }

      const pairs: (readonly [string, string])[] = [
        ['Link', valueText(property.label)],
        ['DOF', dof],
        ['Fixed', direction.fixed === true ? 'Yes' : 'No'],
      ]
      if (direction.fixed !== true) {
        pairs.push(
          ['NonLinear', direction.nonlinear === true ? 'Yes' : 'No'],
          [effectiveStiffnessKey, scaledText(direction.effectiveStiffness ?? 0, stiffnessFactor)],
        )
        if (direction.effectiveDamping !== undefined) {
          pairs.push([effectiveDampingKey, scaledText(direction.effectiveDamping, stiffnessFactor)])
        }
        if (direction.stiffness !== undefined) {
          pairs.push([stiffnessKey, scaledText(direction.stiffness, stiffnessFactor)])
        }
        if (direction.damping !== undefined) {
          const dampingFactor = trans
            ? scale.forceToN / scale.lengthToM ** (direction.dampingExponent ?? 1)
            : stiffnessFactor
          pairs.push([dampingKey, scaledText(direction.damping, dampingFactor)])
        }
        if (direction.dampingExponent !== undefined) {
          pairs.push(['CExp', numberText(direction.dampingExponent)])
        }
        if (direction.opening !== undefined) {
          pairs.push([
            trans ? 'TransOpen' : 'RotOpen',
            scaledText(direction.opening, displacementFactor),
          ])
        }
        if (direction.yieldStrength !== undefined) {
          pairs.push([
            trans ? 'TransYield' : 'RotYield',
            scaledText(direction.yieldStrength, forceFactor),
          ])
        }
        if (direction.postYieldStiffnessRatio !== undefined) {
          pairs.push(['Ratio', numberText(direction.postYieldStiffnessRatio)])
        }
        if (direction.yieldExponent !== undefined) {
          pairs.push(['YieldExp', numberText(direction.yieldExponent)])
        }
        if (direction.radius !== undefined) {
          pairs.push(['Radius', scaledText(direction.radius, scale.lengthToM)])
        }
        if (direction.frictionCoefficientSlow !== undefined) {
          pairs.push(['Slow', numberText(direction.frictionCoefficientSlow)])
        }
        if (direction.frictionCoefficientFast !== undefined) {
          pairs.push(['Fast', numberText(direction.frictionCoefficientFast)])
        }
        if (direction.rateParameter !== undefined) {
          pairs.push(['Rate', scaledText(direction.rateParameter, 1 / scale.lengthToM)])
        }
        if (direction.uplift === true) {
          pairs.push([
            'GapTens',
            scaledText(direction.upliftClearance ?? 0, displacementFactor),
          ])
        }
        if (direction.tensionStiffness !== undefined) {
          pairs.push(['TransKTens', scaledText(direction.tensionStiffness, stiffnessFactor)])
        }
        if (direction.tensionYieldStrength !== undefined) {
          pairs.push([
            'TransYieldTens',
            scaledText(direction.tensionYieldStrength, forceFactor),
          ])
        }
        if (def.type === 'multi-linear-plastic' && direction.hysteresis !== undefined) {
          pairs.push([
            'HysType',
            valueText(
              direction.hysteresis === 'kinematic'
                ? 'Kinematic'
                : direction.hysteresis === 'takeda'
                  ? 'Takeda'
                  : 'Pivot',
            ),
          ])
        }
      }

      if (property.tableKind === 'multilinear') {
        const curve = direction.curve
        if (Array.isArray(curve) && curve.length > 0) {
          for (const [pointIndex, point] of curve.entries()) {
            targetRows.push(
              row([
                ...pairs,
                ['Point', numberText(pointIndex + 1)],
                [trans ? 'Force' : 'Moment', scaledText(point.force, forceFactor)],
                [
                  trans ? 'Displ' : 'Rotation',
                  scaledText(point.displacement, displacementFactor),
                ],
              ]),
            )
          }
        } else {
          targetRows.push(row(pairs))
        }
      } else {
        targetRows.push(row(pairs))
      }
    }
  }

  const linkConnectivityRows: string[] = []
  const linkAssignmentRows: string[] = []
  const linkLocalAxesRows: string[] = []
  for (const link of exportedLinks) {
    const label = String(link.id)
    const jointI = link.joints[0] ?? ''
    const jointJ = link.joints[1]
    const refs = link.member.joints
    const pointI = refs[0] === undefined ? undefined : jointPointById.get(refs[0])
    const pointJ = link.ground ? pointI : refs[1] === undefined ? undefined : jointPointById.get(refs[1])
    const length =
      pointI !== undefined && pointJ !== undefined
        ? Math.hypot(pointJ[0] - pointI[0], pointJ[1] - pointI[1], pointJ[2] - pointI[2])
        : 0
    const connectivityPairs: (readonly [string, string])[] = [
      ['Link', label],
      ['JointI', jointI],
    ]
    if (!link.ground && jointJ !== undefined) connectivityPairs.push(['JointJ', jointJ])
    connectivityPairs.push(['Length', scaledText(length, scale.lengthToM)])
    linkConnectivityRows.push(row(connectivityPairs))
    const fdLabel = linkFrequencyLabelByPropertyId.get(link.property.def.id)
    linkAssignmentRows.push(
      row([
        ['Link', label],
        ['LinkType', valueText(link.property.sapType)],
        // 真实 SAP 导出以 `TwoJoint` 为准；1-joint 在 SAP 里是 `SingleJoint`
        // （导入端同时识别 `OneJoint` / `SingleJoint`）。
        ['LinkJoints', link.ground ? 'SingleJoint' : 'TwoJoint'],
        ['LinkProp', valueText(link.property.label)],
        ['LinkFDProp', fdLabel === undefined ? 'None' : valueText(fdLabel)],
        ['PropMod', '1'],
      ]),
    )
    if (finite(link.beta) && link.beta !== 0) {
      linkLocalAxesRows.push(
        row([
          ['Link', label],
          ['Angle', numberText((link.beta * 180) / Math.PI)],
          ['AdvanceAxes', 'No'],
        ]),
      )
    }
  }

  const frameById = new Map<number, ExportFrame>()
  for (const frame of exportedFrames) frameById.set(frame.id, frame)
  const surfaceById = new Map<number, ExportSurface>()
  for (const surface of exportedSurfaces) surfaceById.set(surface.id, surface)

  /* ── 支座（ADR-0057：读 joints[].support；JOINT RESTRAINT 每节点一行） ── */
  const supportRows: string[] = []
  const supportBits: readonly (readonly [string, number])[] = [
    ['U1', 0b000001],
    ['U2', 0b000010],
    ['U3', 0b000100],
    ['R1', 0b001000],
    ['R2', 0b010000],
    ['R3', 0b100000],
  ]
  for (const joint of document.joints ?? []) {
    const support = joint.support
    if (support === undefined) continue
    const label = jointLabels.get(joint.id)
    if (label === undefined) {
      collector.skip(
        'support-not-exported',
        '支座挂在不存在 / 坐标非法的 joint 上（见 JOINT 警告），s2k 里找不到对应节点，跳过该支座。',
        jointRef(joint.id),
      )
      continue
    }
    const mask = supportMaskOf(support)
    const springs = support.springs
    if (springs !== undefined && springs.some((value) => finite(value) && value !== 0)) {
      collector.warn(
        'support-springs-not-exported',
        '支座的弹簧刚度（springs）不在 s2k 导出范围；该支座只写出 U1…R3 的固定掩码，弹簧在 SAP 里需要重新定义。',
        jointRef(joint.id),
      )
    }
    const settlement = support.settlement
    if (settlement !== undefined && settlement.some((value) => finite(value) && value !== 0)) {
      collector.warn(
        'support-settlement-not-exported',
        '支座的沉降（settlement）不在 s2k 导出范围；固定掩码照常写出，沉降需要再 SAP 里重新施加。',
        jointRef(joint.id),
      )
    }
    if (joint.csys !== undefined) {
      collector.warn(
        'joint-csys-not-exported',
        '节点局部坐标系（csys）不在 s2k 导出范围：s2k 的 JOINT RESTRAINT 只有全局 U1…R3，' +
          '斜向约束需要再 SAP 里重建（或改用框架局部轴）。',
        jointRef(joint.id),
      )
    }
    if (mask === 0) {
      collector.skip(
        'support-not-exported',
        '支座没有任何固定的 U1…R3 自由度（例如 preset=spring：固定掩码为空）；s2k 的 JOINT RESTRAINT 表达不了纯弹簧，跳过该支座。',
        jointRef(joint.id),
      )
      continue
    }
    supportRows.push(
      row([
        ['Joint', label],
        ...supportBits.map(([key, bit]) => [key, mask & bit ? 'Yes' : 'No'] as const),
      ]),
    )
  }

  /* ── 释放 / beta ── */
  const RELEASE_KEYS: readonly (readonly [string, ReleaseDof])[] = [
    ['PI', 'du'],
    ['V2I', 'dv'],
    ['V3I', 'dw'],
    ['TI', 'ru'],
    ['M2I', 'rv'],
    ['M3I', 'rw'],
    ['PJ', 'du'],
    ['V2J', 'dv'],
    ['V3J', 'dw'],
    ['TJ', 'ru'],
    ['M2J', 'rv'],
    ['M3J', 'rw'],
  ]
  const releaseRows: string[] = []
  const localAxesRows: string[] = []
  for (const frame of exportedFrames) {
    const releases = frame.member.releases
    const i = Array.isArray(releases?.i) ? releases.i : []
    const j = Array.isArray(releases?.j) ? releases.j : []
    if (i.length > 0 || j.length > 0) {
      const mechanism = i.some(
        (dof) => (dof === 'du' || dof === 'dv' || dof === 'dw' || dof === 'ru') && j.includes(dof),
      )
      if (mechanism) {
        collector.skip(
          'release-mechanism-not-exported',
          '两端同时释放同一平动 / 扭转自由度会形成机构（文档校验不允许）；s2k 会把这类组合读成机构，跳过该构件的释放、保留几何。',
          memberLabel(frame.member),
        )
      } else {
        // 键名本身带端点：`PI/V2I/V3I/TI/M2I/M3I` 是 i 端、`PJ/...` 是 j 端；
        // 不能把两端数组混在一起查（PI 与 PJ 都映射到 ux）。
        const released = (dofs: readonly ReleaseDof[], key: string): boolean => {
          const found = RELEASE_KEYS.find(([field]) => field === key)
          // 断言说明：RELEASE_KEYS 的键是编译期固定的 12 个；这里只按这 12 个键查。
          return found !== undefined && dofs.includes(found[1])
        }
        releaseRows.push(
          row([
            ['Frame', String(frame.id)],
            ...RELEASE_KEYS.map(
              ([key]) => [key, released(key.endsWith('J') ? j : i, key) ? 'Yes' : 'No'] as const,
            ),
            ['PartialFix', 'No'],
          ]),
        )
      }
    }
    const beta = frame.member.beta
    if (finite(beta) && beta !== 0) {
      localAxesRows.push(
        row([
          ['Frame', String(frame.id)],
          ['Angle', numberText((beta * 180) / Math.PI)],
          ['AdvanceAxes', 'No'],
        ]),
      )
    } else if (finite(beta) && beta === 0) {
      // 显式 0 与省略等价；不写行（导入器也会把 0 归一成"没有 beta"）。
    }
  }

  /* ── 荷载样式 / 荷载 ── */
  const patternLabels = new Map<number, string>()
  const usedPatternLabels = new Set<string>()
  const patternRows: string[] = []
  const unsupportedPatterns = new Set<number>()
  for (const pattern of patterns) {
    if (patternLabels.has(pattern.id) || unsupportedPatterns.has(pattern.id)) continue
    const designType = DESIGN_TYPE_OF[pattern.kind]
    if (designType === undefined) {
      unsupportedPatterns.add(pattern.id)
      collector.skip(
        'pattern-kind-not-exported',
        `荷载样式种类 ${String(pattern.kind)}（预应力 / 移动荷载）没有对应的 SAP DesignType，整条样式与它下面的荷载都不导出。`,
        pattern.name,
      )
      continue
    }
    const label = uniqueLabel(
      nameText(typeof pattern.name === 'string' ? pattern.name : '', `P-${pattern.id}`),
      pattern.id,
      usedPatternLabels,
      (duplicate) =>
        collector.warn(
          'pattern-name-duplicate',
          `荷载样式名「${duplicate}」重复；已给后出现的那条加「#id」后缀，避免 SAP 里两条样式互相覆盖。`,
          duplicate,
        ),
    )
    patternLabels.set(pattern.id, label)
    const selfWeight = positive(pattern.selfWeightMultiplier) ? pattern.selfWeightMultiplier : undefined
    patternRows.push(
      row([
        ['LoadPat', valueText(label)],
        ['DesignType', designType],
        ...(selfWeight === undefined ? [] : [['SelfWtMult', numberText(selfWeight)] as const]),
      ]),
    )
  }

  const jointLoadRows: string[] = []
  const frameLoadRows: string[] = []
  const areaLoadRows: string[] = []
  const areaLoadToFrameRows: string[] = []
  const autoDistributionExamples: string[] = []
  let autoDistributionApproximated = 0
  let loadRows = 0
  for (const pattern of patterns) {
    const patternLabel = patternLabels.get(pattern.id)
    const loads: readonly LoadV7[] = Array.isArray(pattern.loads) ? pattern.loads : []
    if (patternLabel === undefined) {
      if (loads.length > 0) {
        collector.skipMany(
          'load-not-exported',
          loads.length,
          '所属荷载样式未导出（种类不支持或名称无效），这些荷载无处安放。',
          [pattern.name],
        )
      }
      continue
    }
    for (const load of loads) {
      if (load.kind === 'nodal') {
        const jointId: unknown = load.joint
        const joint =
          typeof jointId === 'number' && Number.isInteger(jointId) && jointId > 0
            ? jointLabels.get(jointId)
            : undefined
        if (joint === undefined) {
          collector.skip(
            'nodal-load-not-exported',
            '节点力锚在不存在 / 坐标非法的 joint 上（见 JOINT 警告），找不到对应节点，跳过。',
            jointRef(load.joint),
          )
          continue
        }
        // 畸形文档（components 缺失）不能让请求 500：按"没有分量"处理并跳过。
        const components =
          load.components !== null && typeof load.components === 'object' ? load.components : {}
        const force = (value: number | undefined): number => (finite(value) ? value : 0)
        // gravity 形式：q > 0 向下 → F3 = −q（SAP 的节点力是全局分量）。
        const gravityQ =
          load.direction === 'gravity' && finite(load.q) ? load.q : undefined
        const values =
          gravityQ === undefined
            ? [
                force(components.fx),
                force(components.fy),
                force(components.fz),
                force(components.mx),
                force(components.my),
                force(components.mz),
              ]
            : [0, 0, -gravityQ, 0, 0, 0]
        if (values.every((value) => value === 0)) {
          collector.skip(
            'nodal-load-not-exported',
            '节点力的六个分量全为 0，没有物理意义，跳过。',
            jointRef(load.joint),
          )
          continue
        }
        jointLoadRows.push(
          row([
            ['Joint', joint],
            ['LoadPat', valueText(patternLabel)],
            ['CoordSys', 'GLOBAL'],
            ['F1', scaledText(values[0] ?? 0, scale.forceToN)],
            ['F2', scaledText(values[1] ?? 0, scale.forceToN)],
            ['F3', scaledText(values[2] ?? 0, scale.forceToN)],
            ['M1', scaledText(values[3] ?? 0, scale.momentToNm)],
            ['M2', scaledText(values[4] ?? 0, scale.momentToNm)],
            ['M3', scaledText(values[5] ?? 0, scale.momentToNm)],
          ]),
        )
        loadRows += 1
        continue
      }
      if (load.kind === 'line') {
        const frame = frameById.get(load.member)
        if (frame === undefined) {
          collector.skip(
            'line-load-not-exported',
            '线荷载作用在未导出的框架上（体块 / 变截面 / 截面缺失），跳过。',
            memberRef(load.member),
          )
          continue
        }
        const q = load.q
        const q2 = load.q2 ?? load.q
        if (!finite(q) || !finite(q2) || (q === 0 && q2 === 0)) {
          collector.skip(
            'line-load-not-exported',
            '线荷载的集度缺失 / 非有限 / 两端都为 0，跳过。',
            memberRef(load.member),
          )
          continue
        }
        if (load.direction === 'gravity') {
          // gravity 直接写 `Dir=Gravity`：SAP 的 Gravity 正值向下，与文档层
          // `direction: 'gravity'`（q > 0 向下）**同口径**，所以原样写 q / q2，
          // 不取负、也不伪装成 global-Z。竖杆 / 斜杆同样可以导出：轴向分量在
          // 导入后由派生层按等效端节点力处理，往返不丢。
          frameLoadRows.push(
            row([
              ['Frame', String(frame.id)],
              ['LoadPat', valueText(patternLabel)],
              ['CoordSys', 'GLOBAL'],
              ['Type', 'Force'],
              ['Dir', 'Gravity'],
              ['DistType', 'RelDist'],
              ['RelDistA', '0'],
              ['RelDistB', '1'],
              ['FOverLA', scaledText(q, scale.lineLoadToNm)],
              ['FOverLB', scaledText(q2, scale.lineLoadToNm)],
            ]),
          )
          loadRows += 1
          continue
        }
        if (load.direction !== 'local-v' && load.direction !== 'local-w') {
          collector.skip(
            'line-load-direction-not-exported',
            '线荷载只支持局部 v / w 与 gravity；全局方向与局部 u（轴向）本期不导出（不静默丢分量）。' +
              '可改用等效节点力，或把方向写成 gravity（世界重力方向）。',
            `${memberRef(load.member)}/${load.direction}`,
          )
          continue
        }
        const beta = finite(frame.member.beta) ? frame.member.beta : 0
        try {
          frameAxes(frame.point1, frame.point2)
        } catch {
          collector.skip(
            'line-load-not-exported',
            '框架几何无法建立局部轴（零长度 / 非有限坐标），线荷载跳过。',
            memberRef(load.member),
          )
          continue
        }
        // ADR-0021：BiO 默认 (u, v, w) 与 SAP (1, 2, 3) 重合；仅需把几何局部荷载绕 +u 反旋 beta。
        const cos = Math.cos(beta)
        const sin = Math.sin(beta)
        const qv = load.direction === 'local-v' ? q : 0
        const qw = load.direction === 'local-w' ? q : 0
        const qv2 = load.direction === 'local-v' ? q2 : 0
        const qw2 = load.direction === 'local-w' ? q2 : 0
        const d2Start = qv * cos + qw * sin
        const d2End = qv2 * cos + qw2 * sin
        const d3Start = -qv * sin + qw * cos
        const d3End = -qv2 * sin + qw2 * cos
        const magnitude = Math.max(
          Math.abs(d2Start),
          Math.abs(d2End),
          Math.abs(d3Start),
          Math.abs(d3End),
        )
        const epsilon = 1e-12 * magnitude
        const push = (dir: '2' | '3', start: number, end: number): void => {
          if (Math.abs(start) <= epsilon && Math.abs(end) <= epsilon) return
          frameLoadRows.push(
            row([
              ['Frame', String(frame.id)],
              ['LoadPat', valueText(patternLabel)],
              ['CoordSys', 'Local'],
              ['Type', 'Force'],
              ['Dir', dir],
              ['DistType', 'RelDist'],
              ['RelDistA', '0'],
              ['RelDistB', '1'],
              ['AbsDistA', '0'],
              ['AbsDistB', scaledText(Math.hypot(
                frame.point2[0] - frame.point1[0],
                frame.point2[1] - frame.point1[1],
                frame.point2[2] - frame.point1[2],
              ), scale.lengthToM)],
              ['FOverLA', scaledText(start, scale.lineLoadToNm)],
              ['FOverLB', scaledText(end, scale.lineLoadToNm)],
            ]),
          )
          loadRows += 1
        }
        push('2', d2Start, d2End)
        push('3', d3Start, d3End)
        continue
      }
      if (load.kind === 'surface') {
        const surface = surfaceById.get(load.member)
        if (surface === undefined) {
          collector.skip(
            'area-load-not-exported',
            '面荷载作用在未导出的面上（截面缺失 / 退化面），跳过。',
            memberRef(load.member),
          )
          continue
        }
        if (!finite(load.q) || load.q === 0) {
          collector.skip('area-load-not-exported', '面荷载集度缺失 / 非有限 / 为 0，跳过。', memberRef(load.member))
          continue
        }
        // ADR-0077：shell 目标写 AREA LOADS - UNIFORM；frames 目标写
        // AREA LOADS - UNIFORM TO FRAME；joints 目标（角点一致节点力）尚无
        // SAP 表对应，显式跳过，避免误当壳荷载。
        const rawTransfer: unknown = (load as unknown as Record<string, unknown>)['transfer']
        let target: 'shell' | 'frames' | 'joints'
        let rawDistribution: unknown
        if (rawTransfer === undefined) {
          // 文档缺省：只导荷面到框架 + auto，参与刚度的面到壳。
          target = surface.loadOnly === true ? 'frames' : 'shell'
        } else {
          if (typeof rawTransfer !== 'object' || rawTransfer === null || Array.isArray(rawTransfer)) {
            collector.skip(
              'area-load-transfer-not-exported',
              '面荷载 transfer 不是对象，无法判断导荷目标，跳过这条荷载。',
              memberRef(load.member),
            )
            continue
          }
          const record = rawTransfer as Record<string, unknown>
          const transferTarget = record['target']
          if (transferTarget !== 'shell' && transferTarget !== 'frames' && transferTarget !== 'joints') {
            collector.skip(
              'area-load-transfer-not-exported',
              `面荷载导荷目标 target='${String(transferTarget ?? '?')}' 无效；跳过这条荷载。`,
              memberRef(load.member),
            )
            continue
          }
          target = transferTarget
          rawDistribution = record['distribution']
        }
        if (target === 'joints') {
          collector.skip(
            'area-load-transfer-not-exported',
            "面荷载导荷目标 target='joints'（角点一致节点力）没有对应的 SAP 面积荷载表；跳过这条荷载，不按壳荷载误导出。",
            memberRef(load.member),
          )
          continue
        }
        if (target === 'shell' && surface.loadOnly === true) {
          collector.skip(
            'area-load-transfer-not-exported',
            "只导荷面（Section=None）上的面荷载不能以 target='shell' 导出；跳过这条荷载，避免把 None 面当成有刚度壳。",
            memberRef(load.member),
          )
          continue
        }
        if (target === 'shell' && rawDistribution !== undefined) {
          collector.skip(
            'area-load-transfer-not-exported',
            "target='shell' 的面荷载不接受 distribution；跳过这条荷载。",
            memberRef(load.member),
          )
          continue
        }
        let distribution: 'One way' | 'Two way' | undefined
        if (target === 'frames') {
          if (rawDistribution === undefined || rawDistribution === 'auto') {
            const mapped = autoSapDistribution(surface.corners)
            distribution = mapped.value
            if (mapped.approximated) {
              autoDistributionApproximated += 1
              if (autoDistributionExamples.length < 5) {
                autoDistributionExamples.push(`${memberRef(load.member)}/${pattern.name}`)
              }
            }
          } else if (rawDistribution === 'one-way') {
            distribution = 'One way'
          } else if (rawDistribution === 'two-way') {
            distribution = 'Two way'
          } else {
            collector.skip(
              'area-load-transfer-not-exported',
              `面荷载的 distribution='${String(rawDistribution)}' 无效；跳过这条荷载。`,
              memberRef(load.member),
            )
            continue
          }
        }
        let coordSys: 'GLOBAL' | 'Local'
        let dir: 'Gravity' | '3'
        let magnitude: number
        if (load.direction === 'gravity') {
          // gravity 直接写 `Dir=Gravity`：SAP 的 Gravity 正值向下，与文档层
          // `direction: 'gravity'`（q > 0 向下）同口径，所以原样写 q。
          // 竖墙上的 gravity 也这样导出——重力的面内分量在导入后由派生层
          // 完整投影成 q1/q2（膜荷载），不需要伪装成 global-Z。
          coordSys = 'GLOBAL'
          dir = 'Gravity'
          magnitude = load.q
        } else if (load.direction === 'global-Z') {
          // global-Z 的向下荷载（q 为负）写成 SAP Gravity 的正值；导入器现在把
          // Gravity 读回 `gravity`——物理荷载不变，方向名回到"世界重力"。
          coordSys = 'GLOBAL'
          dir = 'Gravity'
          magnitude = -load.q
        } else if (load.direction === 'local-w') {
          coordSys = 'Local'
          dir = '3'
          magnitude = load.q
        } else {
          collector.skip(
            'area-load-direction-not-exported',
            '面荷载只支持 gravity（Dir=Gravity）、global-Z（也写 Gravity，符号反解）与 local-w（Local 3）；其它方向本期不导出。',
            `${memberRef(load.member)}/${load.direction}`,
          )
          continue
        }
        const pairs: (readonly [string, string])[] = [
          ['Area', String(surface.id)],
          ['LoadPat', valueText(patternLabel)],
          ['CoordSys', coordSys],
          ['Dir', dir],
          ['UnifLoad', scaledText(magnitude, scale.surfaceLoadToNm2)],
        ]
        if (target === 'frames') {
          pairs.push(['DistType', valueText(distribution ?? 'Two way')])
          areaLoadToFrameRows.push(row(pairs))
        } else {
          areaLoadRows.push(row(pairs))
        }
        loadRows += 1
        continue
      }
      collector.skip(
        'load-kind-not-exported',
        `荷载种类 ${String(load.kind)}（温度 / 初应变 / 强制位移 / 面压力）不在本期 s2k 导出范围，跳过。`,
        pattern.name,
      )
    }
  }

  if (autoDistributionApproximated > 0) {
    collector.warn(
      'area-load-auto-distribution-approximated',
      `${autoDistributionApproximated} 条旧文档 auto 面荷载的细长矩形长边落在面积局部 1 轴：` +
        'BiO 的自动单向荷载走长边，而 SAP 的 One way 只能沿局部 1 轴分配；已按 Two way 近似导出。' +
        `示例：${autoDistributionExamples.join('、')}。`,
    )
  }

  /* ── 编组 ── */
  const groupLabels = new Map<number, string>()
  const usedGroupLabels = new Set<string>()
  const groupDefinitionRows: string[] = []
  for (const group of groups) {
    if (groupLabels.has(group.id) || typeof group.name !== 'string') continue
    const label = uniqueLabel(
      nameText(group.name, `G-${group.id}`),
      group.id,
      usedGroupLabels,
      (duplicate) =>
        collector.warn(
          'group-name-duplicate',
          `编组名「${duplicate}」重复；已给后出现的那条加「#id」后缀，避免 SAP 里两个编组互相覆盖。`,
          duplicate,
        ),
    )
    groupLabels.set(group.id, label)
    groupDefinitionRows.push(
      row([
        ['GroupName', valueText(label)],
        ['Selection', 'Yes'],
        ['SectionCut', 'Yes'],
        ['Steel', 'Yes'],
        ['Concrete', 'Yes'],
        ['Aluminum', 'Yes'],
        ['ColdFormed', 'Yes'],
        ['Stage', 'Yes'],
        ['Bridge', 'Yes'],
        ['AutoSeismic', 'No'],
        ['AutoWind', 'No'],
        ['SelDesSteel', 'Yes'],
        ['SelDesAlum', 'No'],
        ['SelDesCold', 'No'],
        ['MassWeight', 'Yes'],
      ]),
    )
  }
  const groupAssignmentRows: string[] = []
  const labelById = new Map<number, string>()
  for (const frame of exportedFrames) labelById.set(frame.id, 'Frame')
  for (const surface of exportedSurfaces) labelById.set(surface.id, 'Area')
  for (const group of groups) {
    const groupLabel = groupLabels.get(group.id)
    if (groupLabel === undefined) continue
    for (const frame of exportedFrames) {
      if (!Array.isArray(frame.member.groupIds) || !frame.member.groupIds.includes(group.id)) continue
      groupAssignmentRows.push(
        row([
          ['GroupName', valueText(groupLabel)],
          ['ObjectType', 'Frame'],
          ['ObjectLabel', String(frame.id)],
        ]),
      )
    }
    for (const surface of exportedSurfaces) {
      if (!Array.isArray(surface.member.groupIds) || !surface.member.groupIds.includes(group.id)) continue
      groupAssignmentRows.push(
        row([
          ['GroupName', valueText(groupLabel)],
          ['ObjectType', 'Area'],
          ['ObjectLabel', String(surface.id)],
        ]),
      )
    }
    // v7 编组的 `jointIds` 与 SAP 的 GROUPS 2 `ObjectType=Joint` 同构，直接写。
    if (Array.isArray(group.jointIds)) {
      const seen = new Set<number>()
      for (const jointId of group.jointIds) {
        if (typeof jointId !== 'number' || !Number.isInteger(jointId) || jointId <= 0) continue
        if (seen.has(jointId)) continue
        seen.add(jointId)
        const jointLabel = jointLabels.get(jointId)
        if (jointLabel === undefined) {
          collector.skip(
            'group-joint-not-exported',
            '编组的 joint 成员指向不存在 / 坐标非法的 joint（见 JOINT 警告），该归属不会出现在 GROUPS 2 里。',
            `${group.name} / joint ${jointId}`,
          )
          continue
        }
        groupAssignmentRows.push(
          row([
            ['GroupName', valueText(groupLabel)],
            ['ObjectType', 'Joint'],
            ['ObjectLabel', jointLabel],
          ]),
        )
      }
    }
  }
  for (const member of members) {
    if (!Array.isArray(member.groupIds)) continue
    if (labelById.has(member.id)) continue
    if (member.groupIds.length > 0) {
      collector.skip(
        'group-member-not-exported',
        '构件的编组归属随着构件一起未导出（构件被跳过），这些归属不会出现在 GROUPS 2 里。',
        memberLabel(member),
      )
    }
  }

  /* ── 文档级排除项（整表不导出） ── */
  countTableSkip(collector, 'load-case-not-exported', document.loadCases, '工况（LOAD CASE）')
  countTableSkip(collector, 'load-combination-not-exported', document.loadCombinations, '荷载组合（COMBINATION）')
  countTableSkip(collector, 'rigid-link-not-exported', document.rigidLinks, '刚性连接（MPC）')

  /* ── 写文本（表顺序与设计文档一致） ── */
  const base = safeFileName(typeof document.name === 'string' ? document.name : '', 'model')
  const filename = base.toLowerCase().endsWith('.s2k') ? base : `${base}.s2k`
  const writer = new S2kWriter(filename)
  const length = (meters: number): string => scaledText(meters, scale.lengthToM)

  writer.table('PROGRAM CONTROL', [
    row([
      ['ProgramName', 'SAP2000'],
      ['Version', '23.0.0'],
      ['CurrUnits', `"N, ${units}, C"`],
    ]),
  ])

  writer.table(
    'JOINT COORDINATES',
    jointEntries.map(({ label, point }) =>
      row([
        ['Joint', label],
        ['CoordSys', 'GLOBAL'],
        ['CoordType', 'Cartesian'],
        ['XorR', length(point[0])],
        ['Y', length(point[1])],
        ['Z', length(point[2])],
        ['SpecialJt', 'No'],
        ['GlobalX', length(point[0])],
        ['GlobalY', length(point[1])],
        ['GlobalZ', length(point[2])],
      ]),
    ),
  )

  writer.table(
    'CONNECTIVITY - FRAME',
    exportedFrames.map((frame) =>
      row([
        ['Frame', String(frame.id)],
        ['JointI', frame.joints[0]],
        ['JointJ', frame.joints[1]],
        ['IsCurved', 'No'],
        ['Length', length(
          Math.hypot(
            frame.point2[0] - frame.point1[0],
            frame.point2[1] - frame.point1[1],
            frame.point2[2] - frame.point1[2],
          ),
        )],
      ]),
    ),
  )

  writer.table(
    'CONNECTIVITY - AREA',
    exportedSurfaces.map((surface) =>
      row([
        ['Area', String(surface.id)],
        ['NumJoints', String(surface.corners.length)],
        ...surface.corners.map((_, index) => [`Joint${index + 1}`, surface.joints[index] ?? ''] as const),
      ]),
    ),
  )

  const hasLinkData = linkGeneralRows.length > 0 || linkConnectivityRows.length > 0
  if (hasLinkData) {
    writer.table('CONNECTIVITY - LINK', linkConnectivityRows)
    writer.table('LINK PROPERTY DEFINITIONS 01 - GENERAL', linkGeneralRows)
    const linkTableNames: readonly (readonly [LinkPropertyTableKind, string])[] = [
      ['linear', 'LINK PROPERTY DEFINITIONS 02 - LINEAR'],
      ['multilinear', 'LINK PROPERTY DEFINITIONS 03 - MULTILINEAR'],
      ['damper', 'LINK PROPERTY DEFINITIONS 04 - DAMPER'],
      ['gap', 'LINK PROPERTY DEFINITIONS 05 - GAP'],
      ['hook', 'LINK PROPERTY DEFINITIONS 06 - HOOK'],
      ['rubber', 'LINK PROPERTY DEFINITIONS 07 - RUBBER ISOLATOR'],
      ['sliding', 'LINK PROPERTY DEFINITIONS 08 - SLIDING ISOLATOR'],
      ['plastic-wen', 'LINK PROPERTY DEFINITIONS 09 - PLASTIC (WEN)'],
      ['plastic-kinematic', 'LINK PROPERTY DEFINITIONS 10 - PLASTIC (KINEMATIC)'],
      ['tc-friction', 'LINK PROPERTY DEFINITIONS 11 - TC SLIDING ISOLATOR'],
    ]
    for (const [kind, name] of linkTableNames) {
      const rows = linkRowsByKind[kind]
      if (rows.length > 0) writer.table(name, rows)
    }
    if (linkFrequencyGeneralRows.length > 0 || linkFrequencyDetailRows.length > 0) {
      writer.table(
        'LINK FREQUENCY DEPENDENT PROPERTIES 01 - GENERAL',
        linkFrequencyGeneralRows,
      )
      writer.table(
        'LINK FREQUENCY DEPENDENT PROPERTIES 02 - DETAILS',
        linkFrequencyDetailRows,
      )
    }
    writer.table('LINK PROPERTY ASSIGNMENTS', linkAssignmentRows)
    if (linkLocalAxesRows.length > 0) {
      writer.table('LINK LOCAL AXES ASSIGNMENTS 1 - TYPICAL', linkLocalAxesRows)
    }
  }

  writer.table('MATERIAL PROPERTIES 01 - GENERAL', materialGeneralRows)
  writer.table('MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES', materialBasicRows)

  writer.table('FRAME SECTION PROPERTIES 01 - GENERAL', frameSectionRows)
  writer.table('AREA SECTION PROPERTIES', surfaceSectionRows)

  writer.table(
    'FRAME SECTION ASSIGNMENTS',
    exportedFrames.map((frame) => {
      const shape = nativeSectionFields(frame.section, scale)?.sapShape ?? 'SD Section'
      const sectionLabel = frameSectionLabels.get(frame.section.id) ?? frame.section.name
      return row([
        ['Frame', String(frame.id)],
        ['SectionType', valueText(shape)],
        ['AutoSelect', 'N.A.'],
        ['AnalSect', valueText(sectionLabel)],
        ['DesignSect', valueText(sectionLabel)],
        ['MatProp', frame.materialLabel === undefined ? 'Default' : valueText(frame.materialLabel)],
      ])
    }),
  )

  writer.table(
    'AREA SECTION ASSIGNMENTS',
    exportedSurfaces.map((surface) => {
      if (surface.loadOnly === true) {
        return row([
          ['Area', String(surface.id)],
          ['Section', 'None'],
          ['MatProp', 'Default'],
        ])
      }
      const sectionLabel = surfaceSectionLabels.get(surface.section.id)
      return row([
        ['Area', String(surface.id)],
        ...(sectionLabel === undefined ? [] : [['Section', valueText(sectionLabel)] as const]),
        ['MatProp', surface.materialLabel === undefined ? 'Default' : valueText(surface.materialLabel)],
      ])
    }),
  )

  writer.table('JOINT RESTRAINT ASSIGNMENTS', supportRows)
  writer.table('FRAME RELEASE ASSIGNMENTS 1 - GENERAL', releaseRows)
  writer.table('FRAME LOCAL AXES ASSIGNMENTS 1 - TYPICAL', localAxesRows)
  writer.table('LOAD PATTERN DEFINITIONS', patternRows)
  writer.table('JOINT LOADS - FORCE', jointLoadRows)
  writer.table('FRAME LOADS - DISTRIBUTED', frameLoadRows)
  writer.table('AREA LOADS - UNIFORM', areaLoadRows)
  writer.table('AREA LOADS - UNIFORM TO FRAME', areaLoadToFrameRows)
  writer.table('GROUPS 1 - DEFINITIONS', groupDefinitionRows)
  writer.table('GROUPS 2 - ASSIGNMENTS', groupAssignmentRows)

  const bbox = bboxOf(jointEntries.map((entry) => entry.point))
  const notes: string[] = [
    `文件单位 ${units === 'mm' ? 'N, mm, C' : 'N, m, C'}；数值由文档 SI（m / N / Pa）反算，导入器可按同一套因子读回。`,
    '表名 / 列名以本仓库导入器（P7.17，ADR-0053）实际读取的键为准；表名用 SAP 完整名（带 ` - 后缀`），导入器按前缀匹配。',
    'JOINT COORDINATES 直接写文档 v7 的 joints（`Joint` = joint id），构件 / 支座 / 节点荷载 / 编组都按同一个 joint 编号引用；重导入后 joint id 保持不变。',
    'channel / tee / angle / zed / polygon / composite 与原生几何不成立的回退写成 SD Section：刚度由 Area/TorsConst/I33/I22 保证，重导入后显示形状降级为等效圆（P7.17 的既有行为）。I/Wide Flange 的上下翼缘写 t2/tf 与 t2b/tfb（不再临时复制上翼缘）。',
    '一条文档线荷载在 beta ≠ 0 时可能拆成 Dir=2 / Dir=3 两条 SAP 行；重导入按方向合并后合力与文档一致（单条荷载可能变成两条分量荷载）。',
    '支座直接写 `Joint=<joint id>`；约束掩码不变，重导入后仍锚在同一个 joint 上（不再规范到"最小构件 id / i 端"）。',
    '编组写 GROUPS 2 的 Frame / Area / Joint 成员（v7 的 `groupIds` 与 `jointIds`）；空组与只含未导出构件的归属不写。',
    '只导荷面写 `Section=None`；到框架的面荷载写 `AREA LOADS - UNIFORM TO FRAME`（DistType=One way / Two way），重导入恢复 `surface.behavior=none` 与 `transfer.target=frames`。到角点的面荷载不在导出范围。',
    '旧文档的 `auto` 面荷载没有 SAP 同名模式：细长矩形且局部 1 轴为短边时写 One way，其余自动分配写 Two way；局部 1 轴为长边的细长矩形按 Two way 近似，并在 warnings 中汇总。',
    'Link 属性写 LINK PROPERTY DEFINITIONS 01 - GENERAL 与对应 02/03/04… 分表，Link 构件写 CONNECTIVITY - LINK + LINK PROPERTY ASSIGNMENTS；1-joint 写 LinkJoints=SingleJoint（真实 SAP 导出以 TwoJoint / SingleJoint 为准，导入端兼容 OneJoint / SingleJoint）。coupled-linear 写 02 - LINEAR 的耦合对行；Link 的显式局部轴 linkAxes（高级轴表）没有导出，见 warnings。',
    '工况 / 组合 / 体块 / 刚性连接 / 变截面 / 结构内部连接点不在导出范围（见 skipped / warnings 明细）。',
  ]

  return {
    text: writer.text(),
    stats: {
      joints: jointEntries.length,
      frames: exportedFrames.length,
      areas: exportedSurfaces.length,
      links: exportedLinks.length,
      linkProperties: linkGeneralRows.length,
      members: exportedMembers,
      materials: materialGeneralRows.length,
      frameSections: frameSectionRows.length,
      surfaceSections: surfaceSectionRows.length,
      supports: supportRows.length,
      releases: releaseRows.length,
      localAxes: localAxesRows.length,
      patterns: patternRows.length,
      loads: loadRows,
      groups: groupDefinitionRows.length,
      tables: writer.tables,
      rows: writer.rows,
    },
    bbox,
    warnings: collector.warnings,
    skipped: collector.skipped(),
    notes,
  }
}

/* ───────────────────────── 主函数辅助 ───────────────────────── */

const GRAVITY = 9.80665

/** SAP `DesignType` ← 文档 `LoadCaseKind`；没有对应机制的种类不在表里。 */
const DESIGN_TYPE_OF: Readonly<Record<string, string>> = {
  dead: 'Dead',
  live: 'Live',
  wind: 'Wind',
  snow: 'Snow',
  seismic: 'Quake',
  temperature: 'Temperature',
}

/** 材料种类 → SAP Type 文本。 */
function materialTypeText(material: StructMaterial, collector: Collector): string {
  switch (material.kind) {
    case 'steel':
      return 'Steel'
    case 'concrete':
      return 'Concrete'
    case 'rebar':
      return 'Rebar'
    case 'aluminum':
      return 'Aluminum'
    case 'timber':
      // SAP 的材料类型里没有木材：写成 Other，并明确告诉用户重导入后会变成 other。
      collector.warn(
        'material-kind-timber-unsupported',
        `材料「${material.name}」的 kind=timber 在 SAP 的 Type 里没有对应值；已写成 Other。` +
          '重导入时 kind 会变成 other（只影响验算语义，E / ν / 密度 / α 不变）。',
        material.name,
      )
      return 'Other'
    default:
      // v8 的 other（以及运行时未知种类）SAP 只能表达为 Other；不冒充 composite。
      return 'Other'
  }
}

/** 标签去重：重名时追加 `#id`（并警告）。 */
function uniqueLabel(
  base: string,
  id: number | string,
  used: Set<string>,
  onDuplicate: (duplicate: string) => void,
): string {
  if (!used.has(base)) {
    used.add(base)
    return base
  }
  onDuplicate(base)
  let candidate = `${base} #${id}`
  let suffix = 2
  while (used.has(candidate)) {
    candidate = `${base} #${id}-${suffix}`
    suffix += 1
  }
  used.add(candidate)
  return candidate
}

function frameSectionRow(
  label: string,
  options: {
    readonly materialLabel: string | undefined
    readonly shape: string
    readonly fields: readonly (readonly [string, string])[]
    readonly properties: SectionProperties | undefined
    /** 文件单位换算（特性列必须按目标单位反算，否则 mm 导出会差 10⁶ / 10¹² 倍）。 */
    readonly scale: S2kUnitScale
  },
): string {
  const pairs: (readonly [string, string])[] = [
    ['SectionName', valueText(label)],
    ...(options.materialLabel === undefined ? [] : [['Material', valueText(options.materialLabel)] as const]),
    ['Shape', valueText(options.shape)],
    ...options.fields,
  ]
  const properties = options.properties
  const scale = options.scale
  if (properties !== undefined) {
    pairs.push(
      ['Area', scaledText(properties.A, scale.areaToM2)],
      ['TorsConst', scaledText(properties.J, scale.inertiaToM4)],
      // SAP 3 轴 ↔ 本仓库 w 轴；2 轴 ↔ v 轴（ADR-0021）。
      ['I33', scaledText(properties.Iw, scale.inertiaToM4)],
      ['I22', scaledText(properties.Iv, scale.inertiaToM4)],
      ['I23', '0'],
      ...(positive(properties.Asv) ? [['AS2', scaledText(properties.Asv, scale.areaToM2)] as const] : []),
      ...(positive(properties.Asw) ? [['AS3', scaledText(properties.Asw, scale.areaToM2)] as const] : []),
      ...(positive(properties.Ww) ? [['S33', scaledText(properties.Ww, scale.sectionModulusToM3)] as const] : []),
      ...(positive(properties.Wv) ? [['S22', scaledText(properties.Wv, scale.sectionModulusToM3)] as const] : []),
      ...(positive(properties.WplW) ? [['Z33', scaledText(properties.WplW, scale.sectionModulusToM3)] as const] : []),
      ...(positive(properties.WplV) ? [['Z22', scaledText(properties.WplV, scale.sectionModulusToM3)] as const] : []),
    )
  }
  return row(pairs)
}

function isRecordMember(value: unknown): value is DocumentMemberV8 {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && 'kind' in value
}

function memberLabel(member: DocumentMemberV8): string {
  const name = typeof member.name === 'string' && member.name.trim() !== '' ? member.name.trim() : ''
  return name === '' ? `#${String(member.id)}` : `${name}（#${String(member.id)}）`
}

function memberRef(id: number): string {
  return `构件 #${String(id)}`
}

function jointRef(id: number): string {
  return `joint #${String(id)}`
}

function pointOf(value: unknown): Point3 | undefined {
  if (!Array.isArray(value) || value.length !== 3) return undefined
  const [x, y, z] = value
  if (typeof x !== 'number' || !Number.isFinite(x)) return undefined
  if (typeof y !== 'number' || !Number.isFinite(y)) return undefined
  if (typeof z !== 'number' || !Number.isFinite(z)) return undefined
  return [x, y, z]
}

/** 面相邻角点重合 → 退化（与导入器同一容差）。 */
function degenerateCorners(corners: readonly Point3[]): boolean {
  for (let index = 0; index < corners.length; index += 1) {
    const current = corners[index]
    const next = corners[(index + 1) % corners.length]
    if (current === undefined || next === undefined) return true
    if (
      Math.hypot(current[0] - next[0], current[1] - next[1], current[2] - next[2]) <=
      NODE_SNAP_TOLERANCE
    ) {
      return true
    }
  }
  return false
}

/** 支座固定掩码：显式 `fixed` 优先，否则按 preset 的唯一映射。 */
function supportMaskOf(support: JointSupport): number {
  if (support.fixed !== undefined && Number.isInteger(support.fixed) && support.fixed >= 0) {
    return support.fixed & 0b111111
  }
  const preset = supportPresetFixed(support.preset)
  return preset === undefined ? 0 : preset & 0b111111
}

/** 构件材料 id → 标签（无效 / 缺失返回 `undefined`）。 */
function materialLabelOf(
  materialId: string | undefined,
  labels: ReadonlyMap<string, string>,
): string | undefined {
  return materialId === undefined ? undefined : labels.get(materialId)
}

/**
 * 整表不导出的计数（表里没有数据时不写 skipped）。
 *
 * `code` 由调用点显式给出（`load-case-not-exported` 等）：不要按字段名猜代码——
 * 猜出来的字符串会在报告里变成没人认识的分类。
 */
function countTableSkip(
  collector: Collector,
  code: string,
  list: readonly unknown[] | undefined,
  what: string,
): void {
  if (!Array.isArray(list) || list.length === 0) return
  collector.skipMany(code, list.length, `${what}不在本期 s2k 导出范围（SAP 的表结构与文档语义不同），整类不导出。`)
}

/** 节点集合的包围盒（米）。 */
function bboxOf(points: readonly Point3[]): S2kExportBBox {
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (const point of points) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = point[axis] ?? 0
      if (value < (min[axis] ?? Infinity)) min[axis] = value
      if (value > (max[axis] ?? -Infinity)) max[axis] = value
    }
  }
  return { min, max }
}

/* ───────────────────────────── 请求处理 ───────────────────────────── */

/** 本模块真正用到的服务面（`ctx.structAnalysis` 与测试替身都满足）。 */
export interface S2kExportService {
  /**
   * 当前 **v7** 文档（joints 一等实体，深副本）。未打开时抛可操作错误。
   *
   * 导出只接受 v8：v6 投影会丢掉 joint 身份 / 中段连接点，而 S2K 的 JOINT 表
   * 恰好就是 v7 joints 的原生形状。工作台的 `document()` 就是内部真相，
   * 不再为导出做一次 `toV6View`。
   */
  document(): ProjectDocumentV8
}

export interface S2kExportFailureBody {
  readonly ok: false
  readonly error: {
    readonly code: string
    readonly message: string
    readonly field: string
  }
  /** 空模型时带回"哪些东西没导出"（诊断用）。 */
  readonly skipped?: readonly S2kExportSkipped[]
}

export interface S2kExportSuccessBody {
  readonly ok: true
  readonly format: 's2k'
  readonly filename: string
  /** `.s2k` 文本（UTF-8；浏览器按 text/plain 下载）。 */
  readonly text: string
  /** UTF-8 字节数（界面显示 / 日志用）。 */
  readonly bytes: number
  readonly stats: S2kExportStats
  readonly bbox: S2kExportBBox
  readonly warnings: readonly S2kExportWarning[]
  readonly skipped: readonly S2kExportSkipped[]
  readonly notes: readonly string[]
}

export type S2kExportStatus = 200 | 400 | 409 | 422 | 500 | 503

export interface S2kExportResponse {
  readonly status: S2kExportStatus
  readonly body: S2kExportSuccessBody | S2kExportFailureBody
}

export interface S2kExportRequestOptions {
  /** 请求体（`JSON.parse` 的结果，运行时不可信）。 */
  readonly payload: unknown
  /** 结构工作台服务面；未装配时 503。 */
  readonly service?: S2kExportService | undefined
  /**
   * 服务端模型锁。**导出是只读命令，锁定不影响它**；参数只用于把这条决策
   * 显式化（单测会传 true 并断言仍然成功）。
   */
  readonly locked?: boolean
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json.length > 80 ? `${json.slice(0, 77)}…` : json
  } catch {
    // 循环引用 / BigInt。
  }
  return `<${typeof value}>`
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function failureResponse(
  status: S2kExportStatus,
  code: string,
  message: string,
  field: string,
  skipped?: readonly S2kExportSkipped[],
): S2kExportResponse {
  return {
    status,
    body: {
      ok: false,
      error: { code, message, field },
      ...(skipped === undefined || skipped.length === 0 ? {} : { skipped }),
    },
  }
}

/**
 * 处理一次导出请求（纯异步函数，无 HTTP 依赖）。
 *
 * @returns 状态码 + 响应体；**不抛异常**（异常一律折成可读失败）。
 */
export async function s2kExportRequest(options: S2kExportRequestOptions): Promise<S2kExportResponse> {
  const payload = options.payload
  if (!isRecordValue(payload)) {
    return failureResponse(400, 'request-invalid', '请求体必须是 JSON 对象。', 'body')
  }
  const rawUnits = payload['units']
  if (rawUnits !== undefined && rawUnits !== 'm' && rawUnits !== 'mm') {
    return failureResponse(
      400,
      's2k-export-units-invalid',
      `units=${describeValue(rawUnits)} 不受支持；可用值：m（默认，米 / N）/ mm（毫米 / N）。`,
      'units',
    )
  }
  const units: S2kExportUnit = rawUnits === 'mm' ? 'mm' : 'm'

  const service = options.service
  if (service === undefined) {
    return failureResponse(
      503,
      'capability-missing',
      '当前 profile 没有装配结构工作台（bio-plugin-struct-workbench），无法导出 SAP2000 .s2k。',
      'document',
    )
  }

  let document: ProjectDocumentV8
  try {
    document = service.document()
  } catch (error) {
    return failureResponse(
      409,
      'document-missing',
      `还没有打开项目文档，无法导出 S2K：${messageOf(error)}。` +
        '请先在演示页打开一个工作区（或调用 POST /api/struct/open）。',
      'document',
    )
  }

  let result: S2kExportResult
  try {
    result = documentToS2k(document, { units })
  } catch (error) {
    if (error instanceof S2kExportError) {
      return failureResponse(422, error.code, error.message, error.field, error.skipped)
    }
    return failureResponse(
      500,
      's2k-export-failed',
      `S2K 导出计划计算失败：${messageOf(error)}。这是程序缺陷，请把当前文档与选项一并报告。`,
      'document',
    )
  }

  const base = safeFileName(typeof document.name === 'string' ? document.name : '', 'model')
  const filename = base.toLowerCase().endsWith('.s2k') ? base : `${base}.s2k`
  const bytes = new TextEncoder().encode(result.text).byteLength
  return {
    status: 200,
    body: {
      ok: true,
      format: 's2k',
      filename,
      text: result.text,
      bytes,
      stats: result.stats,
      bbox: result.bbox,
      warnings: result.warnings,
      skipped: result.skipped,
      notes: result.notes,
    },
  }
}
