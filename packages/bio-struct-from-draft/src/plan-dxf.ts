import type { DraftDocument, DraftEntity } from '@building-in-one/bio-draft'

import { entityLineSegments3d, entityPolygonVertices } from './segments.ts'
import { triangulatePolygon, validatePlanarPolygon } from './triangulate.ts'

/**
 * 结构专业：**DXF 导入计划**（P6.1，按 SAP2000 的两步范式）。
 *
 * ```
 * 图纸（bio-draft 持有）── 导入规则（本文件，纯函数）──▶ 框架 / 连接计划
 *                                                     └─▶ 服务端校验后写入文档
 * ```
 *
 * ## 为什么是"计划"而不是直接写文档
 *
 * 导入对话框要先给用户看"会建多少根构件、哪些图元被跳过、端点吸附合并了
 * 几对、哪些段是重复的"。这些数字必须来自**将要写入的那次计算**，不能由
 * 预览与写入各算一遍——两份实现迟早漂移，用户按"预览 26 根"确认，实际却
 * 写进去 25 根。所以本文件只产出**纯数据计划**：同样的输入两次调用逐位相同
 * （单测钉住），应用端在写入前用**同一份 payload 重算**一次。
 *
 * ## 范围（P6.1 + P6.2）
 *
 * ```
 * 线 → 框架 / 连接（P6.1）：
 *  - `LINE` → 1 根框架；
 *  - `LWPOLYLINE` / `POLYLINE3D` → **逐段**成框架（相邻顶点就是一段）；
 *  - `ARC` / `CIRCLE` → 按 `arcSegments` 离散成首尾相接的框架，并报告最大
 *    弦高误差（米）；
 *
 * 面 → 三角面 / 四角面（P6.2，ADR-0038）：
 *  - **闭合多段线**（`closed` 或首尾重合）→ 3 点三角面 / 4 点四角面 /
 *    n>4 点**三角化**（耳切，`triangulate.ts`）；
 *  - `3DFACE` / `face3d` → 3 点三角面 / 4 点四角面；
 *  - `HATCH` → **只取第一环（外环）**：3/4 点直接建面，n>4 三角化；
 *    多环（还有 islands）→ 整图元 skipped，原因写"带洞区域归 P6.3"
 *    （契约不判定外环 / 岛，只按文件顺序）；
 *
 * 其它（POINT / TEXT / SPLINE / REGION / 块…）→ `skipped`（带图层、原始类型、
 * 原因），**不静默丢弃**。
 * ```
 *
 * ## 真实 Z 与标高偏移（P6.2）
 *
 * 图元带 `points3d` 时用它逐点的 z；没有时 z = 0。两个来源都再叠加图层规则的
 * **`zOffset`**（米，缺省 0）：二维图纸里它就是构件 / 面的标高，三维图纸里
 * 它是"整体抬升"。
 *
 * ## 单位：`insunits` 只做预填，不猜
 *
 * `rules.units` 缺省时按图纸的 `$INSUNITS` 映射（mm / cm / m / in / ft）；
 * 图纸没写单位（0 / 未知枚举）或映射不到这五种时**显式要求用户选**——
 * 猜错单位会让整张图差 1000 倍，而且不会有任何报错。
 *
 * 面（含 HATCH / REGION / 3DFACE）、真实 Z、3D 多段线、带洞区域与网格编辑器
 * 见 `docs/adr/0031-dxf-import.md` / `docs/adr/0038-surface-triangulation.md`。
 *
 * ## 不猜属性
 *
 * 图纸只携带几何。图层规则只能给出**截面引用**（v8 字符串 id `sec-N`）；
 * 没给就留空并在 `notes` 里说明（派生会显式失败，而不是用编出来的截面算出
 * "看起来正常"的结果）。v8 的构件没有材料字段：材料由截面 parts 承载，
 * 规则里的 `materialId` 会被**显式拒绝**（不静默忽略）。连接（Link）没有
 * 刚度就**明确报错**——把 6 个 0 当成"默认刚度"会建出一条什么都不连的连接。
 *
 * ## 确定性
 *
 * - 图层规则按键名**排序**后合并，先声明的目标优先；
 * - 端点聚类按 (x, y, z) 排序 + 网格邻域扫描 + 并查集，代表点取**排序最前**
 *   的那个端点，所有端点写成同一坐标（保证派生 `nodeKey` 合并）；
 * - 去重保留**源顺序第一条**；构件命名按图层 + 源顺序编号。
 *
 * 全程没有随机数、没有 `Set`/`Map` 迭代顺序参与决策。
 */

/* ───────────────────────────── 规则 ───────────────────────────── */

/** 图纸单位（缩放到米）。 */
export type DxfUnit = 'mm' | 'cm' | 'm' | 'in' | 'ft'

/** 图纸单位 → 米 的比例。 */
export const DXF_UNIT_SCALE: Readonly<Record<DxfUnit, number>> = {
  mm: 0.001,
  cm: 0.01,
  m: 1,
  in: 0.0254,
  ft: 0.3048,
}

/**
 * DXF `$INSUNITS` → 本契约的五种单位。
 *
 * 只映射**恰好能无损表达**的枚举（`INSUNITS` 的官方表）：
 * 1 = 英寸、2 = 英尺、4 = 毫米、5 = 厘米、6 = 米。
 * 其余（0 = 无单位、3 = 英里、7 = 千米、8 = 微英寸、9 = 密尔、10 = 码、
 * 14 = 分米、15–20、21 = 美制测量英尺……）**不在表里**——它们的换算不是"乘一个
 * 常数到米"这么简单（测量英尺与英尺不同），也不在本契约承诺的五种里。
 *
 * 缺省时为何不猜：图纸单位错一次，整张图差 1000 倍（mm ↔ m），而且不会有任何
 * 报错——几何看起来完全正常。所以"没写单位"必须由用户显式选（ADR-0038）。
 */
export const DXF_INSUNITS_UNIT: Readonly<Record<number, DxfUnit>> = {
  1: 'in',
  2: 'ft',
  4: 'mm',
  5: 'cm',
  6: 'm',
}

/** 吸附容差默认值（模型单位 m）= 1 mm（SAP2000 的 Auto Merge Tolerance 默认值）。 */
export const DEFAULT_DXF_SNAP_TOLERANCE = 0.001

/** 整圆离散段数默认值（SAP2000 的弧线逼近口径）。 */
export const DEFAULT_DXF_ARC_SEGMENTS = 16

/** 段数上限：防止一次导入被一个离谱参数拆出百万根构件。 */
export const MAX_DXF_ARC_SEGMENTS = 1024

/** 零长度判定（模型单位 m）。 */
export const DXF_ZERO_LENGTH = 1e-9

/**
 * 图层目标：框架 / 连接 / **面** / 忽略。
 *
 * `surface` 是 P6.2 新增（ADR-0038）：闭合多段线 / 3DFACE / HATCH → 三角面或
 * 四角面。它与 `frame` / `link` **互斥**（同一图层只能有一种目标）：一条线既
 * 当梁又当面会让同一批几何进两次刚度（或一次导荷），而用户看不出来。
 */
export type DxfTarget = 'frame' | 'link' | 'surface' | 'ignore'

/** 一个图层的映射规则。 */
export interface DxfLayerRule {
  /** 该图层的图元变成什么。未列出的图层默认 `ignore`。 */
  readonly target: DxfTarget
  /**
   * 标高**偏移**（米），缺省 0（P6.2 起取代 P6.1 的绝对标高 `z`）。
   *
   * 最终坐标 = 图元真实 z（`points3d`；没有就是 0）× 单位比例 + `zOffset`。
   * 二维图纸没有真实 Z，于是 `zOffset` 就是"这一层在几米"；三维图纸里它是
   * 整体抬升。这样同一条规则在两类图纸上语义一致，不必记两套口径。
   */
  readonly zOffset?: number
  /**
   * 框架 / 面引用的 **v8 截面 id**（`sec-N` 字符串，**不猜**：不给就留空）。
   *
   * v8 的构件没有材料字段：材料由截面 parts（或体块截面的 materialId）承载，
   * 所以图层规则只给截面引用，不再有 `materialId`。
   */
  readonly sectionId?: string
  /**
   * 连接刚度（全局坐标 6 个分量：k1..k3 平动 N/m、k4..k6 转动 N·m/rad）。
   *
   * **只对 `target: 'link'` 有效且必填**：缺刚度不静默取 0——六个 0 表示
   * "六个分量都不连接"，是一条什么也不连的连接。
   */
  readonly stiffness?: readonly number[]
}

/** 导入规则（`layers` 是唯一的必填项）。 */
export interface DxfImportRules {
  /** 图纸单位，默认 `mm`（国内结构图纸的惯例）。 */
  readonly units?: DxfUnit
  /** 端点吸附容差（**模型单位 m**），默认 0.001（= 1 mm）。 */
  readonly snapTolerance?: number
  /** 整圆离散段数，默认 16。 */
  readonly arcSegments?: number
  /** 图层名 → 规则。DXF 图层名**不区分大小写**，这里按小写归并。 */
  readonly layers: Readonly<Record<string, DxfLayerRule>>
}

/**
 * 规则本身不可处理时抛它（HTTP 层映射成 422）。
 *
 * 与 `validate*` 的约定不同：导入计划的输入是**调用方配置**，配置错就应当
 * 在写入前失败，而不是猜一个默认值继续——猜出来的标高 / 刚度没有地方能查。
 */
export class DxfRulesError extends Error {
  override readonly name = 'DxfRulesError'
  /** 稳定的机器可读码（HTTP `error.code`）。 */
  readonly code: string
  /** 请求体里的字段路径（`rules.layers.X.z`）。 */
  readonly field: string

  constructor(code: string, field: string, message: string) {
    super(message)
    this.code = code
    this.field = field
  }
}

/* ───────────────────────────── 计划 ───────────────────────────── */

/** 三维点（米）。 */
export type DxfPoint = readonly [number, number, number]

/** 连接刚度的 6 个分量（N/m / N·m/rad）。 */
export type DxfStiffness = readonly [number, number, number, number, number, number]

/** 计划里的一根框架。 */
export interface DxfPlannedFrame {
  /** 源图层名（原样，不改大小写）。 */
  readonly layer: string
  /** 构件名（`图层-F1`；只用于显示与溯源，不参与计算）。 */
  readonly name: string
  /** 源图元在图纸里的序号（0 起，便于对着 DXF 排查）。 */
  readonly sourceIndex: number
  /** 源图元种类（`line` / `polyline` / `arc` / `circle`）。 */
  readonly sourceKind: string
  /** 源图元原始 DXF 类型（`LINE` / `LWPOLYLINE` / `ARC` / `CIRCLE`）。 */
  readonly rawType: string
  /** 两端点（米；z 已按图层规则抬起，端点已吸附对齐）。 */
  readonly points: readonly [DxfPoint, DxfPoint]
  /** v8 截面引用（`sec-N` 字符串）；缺省 = 未指定。 */
  readonly sectionId?: string
}

/** 计划里的一条连接。 */
export interface DxfPlannedLink {
  readonly layer: string
  readonly name: string
  readonly sourceIndex: number
  readonly sourceKind: string
  readonly rawType: string
  /** 两个端点坐标（米）。 */
  readonly positions: readonly [DxfPoint, DxfPoint]
  /** 6 个刚度分量（N/m / N·m/rad）。 */
  readonly stiffness: DxfStiffness
  /** v8 截面引用（`sec-N` 字符串）；缺省 = 未指定。 */
  readonly sectionId?: string
}

/**
 * 计划里的一个**面**（三角面 3 角点 / 四角面 4 角点；P6.2）。
 *
 * `triangulated` 为 true 表示它来自一条 **n>4 的闭合轮廓**经耳切拆出的三角形
 * ——报告里"三角化数"统计的就是这类面，用户据此判断"这块区域被拆成了几片"。
 */
export interface DxfPlannedFace {
  /** 源图层名（原样，不改大小写）。 */
  readonly layer: string
  /** 构件名（`图层-S1`；只用于显示与溯源，不参与计算）。 */
  readonly name: string
  readonly sourceIndex: number
  readonly sourceKind: string
  readonly rawType: string
  /** 3 或 4 个角点（米；z 已含真实 Z 与 `zOffset`，角点已吸附对齐）。 */
  readonly corners: readonly [DxfPoint, DxfPoint, DxfPoint] | readonly [DxfPoint, DxfPoint, DxfPoint, DxfPoint]
  /** 是否由 n>4 的闭合轮廓三角化而来（报告分类用）。 */
  readonly triangulated: boolean
  /** v8 截面引用（`sec-N` 字符串）；缺省 = 未指定。 */
  readonly sectionId?: string
}

/** 跳过原因码（报告按它分类，界面据此折叠明细）。 */
export type DxfSkipCode =
  | 'layer-not-mapped'
  | 'layer-ignored'
  | 'kind-unsupported'
  | 'geometry-invalid'
  | 'arc-degenerate'
  | 'polyline-too-short'
  | 'zero-length'
  | 'zero-length-after-snap'
  // ── P6.2 面导入 ──
  /** HATCH 有多个环（外环 + islands）：带洞区域归 P6.3。 */
  | 'hatch-holes-unsupported'
  /** 轮廓自交（"8" 字形）：三角化结果会重叠，不是一块合法的面。 */
  | 'polygon-not-simple'
  /** 轮廓顶点不共面：不是一块平面面片。 */
  | 'polygon-non-planar'
  /** 轮廓面积为零 / 相邻顶点重合。 */
  | 'polygon-degenerate'
  /** 轮廓顶点少于 3 个（或三角化算法在极限内没收敛）。 */
  | 'polygon-triangulation-failed'
  /** 3DFACE 的顶点数不是 3 / 4。 */
  | 'face-vertex-count-invalid'

/** 一个被跳过的图元（或图元的一段）。 */
export interface DxfSkippedEntity {
  readonly code: DxfSkipCode
  readonly index: number
  readonly layer: string
  readonly rawType: string
  readonly sourceKind: string
  /** 可操作的中文原因。 */
  readonly reason: string
}

/** 单图层的统计。 */
export interface DxfLayerReport {
  readonly name: string
  /** 该图层上的图元数。 */
  readonly entities: number
  /** 图元种类 → 个数（键按字典序，保证序列化稳定）。 */
  readonly kinds: Readonly<Record<string, number>>
  /** 解析后的映射目标（未列出 → `ignore`）。 */
  readonly target: DxfTarget
  /** 该图层产出的框架数。 */
  readonly frames: number
  /** 该图层产出的连接数。 */
  readonly links: number
  /** 该图层产出的面数（三角面 + 四角面 + 三角化出来的三角形）。 */
  readonly faces: number
  /** 其中**三角面**数（3 个角点；含三角化出来的三角形）。 */
  readonly triangles: number
  /** 其中**四角面**数（4 个角点）。 */
  readonly quads: number
  /** 其中由 n>4 轮廓三角化出来的面数。 */
  readonly triangulated: number
  /** 该图层被跳过的图元 / 段数（多段线的一段坏掉只多一条，不是整个图元）。 */
  readonly skipped: number
  /** 该图层被去重掉的段数。 */
  readonly duplicates: number
}

/** 汇总统计。 */
export interface DxfImportStats {
  /** 图纸图元总数。 */
  readonly entities: number
  readonly frames: number
  readonly links: number
  /** 面总数（三角面 + 四角面）。 */
  readonly faces: number
  /** 三角面数（含三角化出来的三角形）。 */
  readonly triangles: number
  /** 四角面数。 */
  readonly quads: number
  /** 由 n>4 轮廓三角化出来的面数（"三角化数"）。 */
  readonly triangulated: number
  readonly skipped: number
  /** 端点吸附合并的对数（= 合并次数 = 端点数 − 聚类数）。 */
  readonly snapPairs: number
  /** 完全重复被去重的段数。 */
  readonly duplicates: number
  /** 圆弧 / 圆离散的最大弦高误差（米；没有弧时为 0）。 */
  readonly maxChordHeight: number
  /** 图纸的 `$INSUNITS`（原始枚举值；缺失时不写）。 */
  readonly insunits?: number
  /** 本次实际使用的单位（显式给出或由 `$INSUNITS` 预填）。 */
  readonly units: DxfUnit
  /** 按图层统计（按图层名排序）。 */
  readonly layers: readonly DxfLayerReport[]
}

/** 导入计划：驱动预览、写入与报告的唯一数据。 */
export interface DxfImportPlan {
  readonly frames: readonly DxfPlannedFrame[]
  readonly links: readonly DxfPlannedLink[]
  /** 面（3 / 4 角点；n>4 轮廓已三角化成多个三角形）。 */
  readonly faces: readonly DxfPlannedFace[]
  readonly skipped: readonly DxfSkippedEntity[]
  readonly notes: readonly string[]
  readonly stats: DxfImportStats
  /** 吸附合并对数（与 `stats.snapPairs` 同值，报告顶层便于脚本读取）。 */
  readonly snapPairs: number
  /** 去重段数（与 `stats.duplicates` 同值）。 */
  readonly duplicates: number
}

/* ───────────────────────────── 规则解析 ───────────────────────────── */

interface ResolvedLayerRule {
  readonly target: DxfTarget
  readonly zOffset: number
  readonly sectionId?: string
  readonly stiffness?: DxfStiffness
}

interface ResolvedRules {
  readonly scale: number
  readonly units: DxfUnit
  readonly snapTolerance: number
  readonly arcSegments: number
  /** 小写图层名 → 规则。 */
  readonly layers: ReadonlyMap<string, ResolvedLayerRule>
  readonly notes: readonly string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function describe(value: unknown): string {
  if (value === undefined) return 'undefined'
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用：退回类型名。
  }
  return `<${typeof value}>`
}

function isPositiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

/** 排序用比较（码位序，不受语言环境影响）。 */
function compareName(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

/**
 * 校验并归并图层规则。
 *
 * 归并键是**小写图层名**：DXF 图层名不区分大小写（AutoCAD 的约定），同一图层
 * 在规则里写成 `BEAM` 与 `beam` 必须落到同一条规则上，否则"同层冲突"根本无法
 * 表达。两个条目给出不同目标时按 SAP2000 的规则处理：**框架优先于连接**
 * （并记 note），`ignore` 不参与冲突（它只是"不导入"）。
 */
function resolveRules(rules: unknown, drawingInsunits: number | undefined): ResolvedRules {
  if (!isRecord(rules)) {
    throw new DxfRulesError(
      'dxf-rules-invalid',
      'rules',
      `缺少导入规则（实际 ${describe(rules)}）：至少需要形如 ` +
        '{"units":"mm","snapTolerance":0.001,"arcSegments":16,"layers":{"梁":{"target":"frame","zOffset":0}}} 的对象。',
    )
  }

  const rawUnits: unknown = rules.units
  let units: DxfUnit
  if (rawUnits !== undefined && rawUnits !== null) {
    if (typeof rawUnits !== 'string' || !Object.hasOwn(DXF_UNIT_SCALE, rawUnits)) {
      throw new DxfRulesError(
        'dxf-units-invalid',
        'rules.units',
        `图纸单位 ${describe(rawUnits)} 不受支持；可用值：mm / cm / m / in / ft（缩放到米）。`,
      )
    }
    units = rawUnits as DxfUnit
  } else {
    // P6.2：缺省按图纸 `$INSUNITS` 预填（ADR-0038）。0 / 未知枚举 / 不在五种里
    // → **不猜**，显式要求用户选：单位错一次整张图差 1000 倍且不报错。
    const mapped = drawingInsunits === undefined ? undefined : DXF_INSUNITS_UNIT[drawingInsunits]
    if (mapped === undefined) {
      throw new DxfRulesError(
        'dxf-units-required',
        'rules.units',
        drawingInsunits === undefined
          ? '图纸没有写 $INSUNITS（或写的是 0 = 无单位），导入无法确定图纸单位。' +
            '请显式给出 rules.units：mm / cm / m / in / ft。' +
            '不猜单位——猜错会让整张图差 1000 倍，而且几何看起来完全正常。'
          : `图纸的 $INSUNITS=${drawingInsunits}，本契约只支持 mm / cm / m / in / ft 五种` +
            '（对应 $INSUNITS 4 / 5 / 6 / 1 / 2）。请显式给出 rules.units。' +
            '不把测量英尺 / 分米等近似成这五种之一——换算系数不同，结果会静默错。',
      )
    }
    units = mapped
  }

  const rawTolerance: unknown = rules.snapTolerance
  let snapTolerance = DEFAULT_DXF_SNAP_TOLERANCE
  if (rawTolerance !== undefined && rawTolerance !== null) {
    if (typeof rawTolerance !== 'number' || !Number.isFinite(rawTolerance) || rawTolerance < 0) {
      throw new DxfRulesError(
        'dxf-snap-invalid',
        'rules.snapTolerance',
        `吸附容差必须是 ≥ 0 的有限数（模型单位 m，默认 0.001 = 1 mm），实际 ${describe(rawTolerance)}。`,
      )
    }
    snapTolerance = rawTolerance
  }

  const rawSegments: unknown = rules.arcSegments
  let arcSegments = DEFAULT_DXF_ARC_SEGMENTS
  if (rawSegments !== undefined && rawSegments !== null) {
    if (
      typeof rawSegments !== 'number' ||
      !Number.isInteger(rawSegments) ||
      rawSegments < 1 ||
      rawSegments > MAX_DXF_ARC_SEGMENTS
    ) {
      throw new DxfRulesError(
        'dxf-arc-segments-invalid',
        'rules.arcSegments',
        `整圆离散段数必须是 1…${MAX_DXF_ARC_SEGMENTS} 的整数（默认 ${DEFAULT_DXF_ARC_SEGMENTS}），` +
          `实际 ${describe(rawSegments)}。`,
      )
    }
    arcSegments = rawSegments
  }

  const rawLayers: unknown = rules.layers
  if (!isRecord(rawLayers)) {
    throw new DxfRulesError(
      'dxf-layers-invalid',
      'rules.layers',
      `缺少图层映射表（实际 ${describe(rawLayers)}）：未列出的图层默认忽略。` +
        '形如 {"梁":{"target":"frame","z":0},"柱":{"target":"frame","z":0}}。',
    )
  }

  const notes: string[] = []
  const merged = new Map<string, ResolvedLayerRule>()
  for (const key of Object.keys(rawLayers).sort(compareName)) {
    const normalized = key.trim().toLowerCase()
    if (normalized === '') {
      throw new DxfRulesError(
        'dxf-layer-name-invalid',
        'rules.layers',
        '图层名不能是空字符串（空白图层名在 DXF 里没有意义）。',
      )
    }
    const raw: unknown = rawLayers[key]
    const rule = resolveLayerRule(raw, key, notes)
    const existing = merged.get(normalized)
    if (existing === undefined) {
      merged.set(normalized, rule)
      continue
    }
    // 同层冲突（大小写不同的同名图层）：框架优先于连接（SAP2000 规则）。
    const bothConcrete = existing.target !== 'ignore' && rule.target !== 'ignore'
    // 同层冲突的优先序：框架 > 连接 > 面 > 忽略。
    // 为什么面排在连接之后：P6.1 的两条目标已有既定优先序（SAP2000 的框架优先），
    // 把面插在中间会改变旧规则的行为；面是新目标，排在已知目标之后不改变任何旧结果。
    const target: DxfTarget =
      existing.target === 'frame' || rule.target === 'frame'
        ? 'frame'
        : existing.target === 'link' || rule.target === 'link'
          ? 'link'
          : existing.target === 'surface' || rule.target === 'surface'
            ? 'surface'
            : 'ignore'
    if (bothConcrete && existing.target !== rule.target) {
      notes.push(
        `图层「${key}」与同名的另一条规则（DXF 图层名不区分大小写）给出了不同目标；` +
          `按 SAP2000 规则以 ${target === 'frame' ? '框架（frame）' : target === 'link' ? '连接（link）' : '面（surface）'} 为准。` +
          '请只保留一条规则，或把两个图层名改成不同名字。',
      )
    }
    // 属性取自"胜出目标"的那一条；同为胜出目标时保留先声明（排序在前）的。
    const winner = existing.target === target ? existing : rule.target === target ? rule : existing
    merged.set(normalized, winner)
  }

  return {
    scale: DXF_UNIT_SCALE[units],
    units,
    snapTolerance,
    arcSegments,
    layers: merged,
    notes,
  }
}

function resolveLayerRule(
  raw: unknown,
  layerKey: string,
  notes: string[],
): ResolvedLayerRule {
  if (!isRecord(raw)) {
    throw new DxfRulesError(
      'dxf-layer-rule-invalid',
      `rules.layers.${layerKey}`,
      `图层「${layerKey}」的规则必须是对象（target / zOffset / sectionId / stiffness），` +
        `实际 ${describe(raw)}。`,
    )
  }
  const target: unknown = raw.target
  if (target !== 'frame' && target !== 'link' && target !== 'surface' && target !== 'ignore') {
    throw new DxfRulesError(
      'dxf-layer-target-invalid',
      `rules.layers.${layerKey}.target`,
      `图层「${layerKey}」的目标必须是 frame / link / surface / ignore，实际 ${describe(target)}。`,
    )
  }

  // P6.1 的绝对标高 `z` 在 P6.2 改名为 `zOffset`（可选偏移，缺省 0）。
  // 旧字段**不静默忽略**：`z: 0` 与 `zOffset: 0` 恰好同值，但 `z: 4` 会被当成
  // 偏移 4 还是绝对标高 4 已经说不清——用户必须显式迁移一次。
  if (Object.hasOwn(raw, 'z')) {
    throw new DxfRulesError(
      'dxf-layer-z-renamed',
      `rules.layers.${layerKey}.z`,
      `图层「${layerKey}」用了 P6.1 的 z=${describe(raw['z'])}；P6.2 起该字段改名为 ` +
        '`zOffset`（**可选偏移**，米，缺省 0）：最终标高 = 图元真实 z（有 points3d 时）× 单位比例 + zOffset。' +
        '请把 z 改成 zOffset（声明式迁移，不做静默兼容）。',
    )
  }
  const rawOffset: unknown = raw.zOffset
  let zOffset = 0
  if (rawOffset !== undefined && rawOffset !== null) {
    if (typeof rawOffset !== 'number' || !Number.isFinite(rawOffset)) {
      throw new DxfRulesError(
        'dxf-layer-z-invalid',
        `rules.layers.${layerKey}.zOffset`,
        `图层「${layerKey}」的 zOffset 必须是有限数（米），实际 ${describe(rawOffset)}；` +
          '非有限值会让整层构件落到 NaN 坐标上。',
      )
    }
    zOffset = rawOffset
  }

  // v8（ADR-0059）：材料由截面 parts 承载，构件 / 图层规则不再有 materialId。
  // 旧字段**不静默忽略**：静默丢掉会让用户以为"按这个材料导进去了"，实际材料
  // 来自截面 parts，另一条完全不同的来源。
  if (Object.hasOwn(raw, 'materialId')) {
    throw new DxfRulesError(
      'dxf-material-id-removed',
      `rules.layers.${layerKey}.materialId`,
      `图层「${layerKey}」给了 materialId=${describe(raw['materialId'])}；v8 已删除构件 / 图层级材料 ` +
        '（ADR-0059：材料由截面 parts 承载）。请删除 materialId，改为给 sectionId；' +
        '需要换材料时复制一条截面、改它的 parts.materialId。',
    )
  }
  const sectionId = optionalSectionId(raw.sectionId, `rules.layers.${layerKey}.sectionId`, layerKey, notes)

  let stiffness: DxfStiffness | undefined
  if (target === 'link') {
    stiffness = parseStiffness(raw.stiffness, layerKey)
  } else if (raw.stiffness !== undefined && raw.stiffness !== null) {
    throw new DxfRulesError(
      'dxf-stiffness-unexpected',
      `rules.layers.${layerKey}.stiffness`,
      `图层「${layerKey}」的目标是 ${target}，但给了连接刚度；刚度只对 target="link" 有效。` +
        '请把该图层改成 link，或删掉 stiffness——静默忽略一个用户给了的值，' +
        '会让人以为那条连接按这个刚度建好了。',
    )
  }

  return {
    target,
    zOffset,
    ...(sectionId === undefined ? {} : { sectionId }),
    ...(stiffness === undefined ? {} : { stiffness }),
  }
}

/** v8 截面 id 的稳定形态：`sec-<正整数>`（与 `StructModelStore` 的发号口径一致）。 */
const SECTION_ID_PATTERN = /^sec-[1-9]\d*$/

/**
 * 解析图层的截面引用（v8 字符串 id）。
 *
 * - 字符串：必须是 `sec-N`（v8 截面 id 的唯一形态），原样带出；
 * - 数字：v6 的 `sectionId` 是数字。这里按 **ADR-0059 的映射规则** `数字 N →
 *   sec-N` 换一次，并在计划 `notes` 里**显式说明**（不静默兼容）；`0` / 负数 /
 *   非整数无法映射，直接报可读错误；
 * - 其它类型：报错，不猜。
 *
 * 为什么保留这条数字映射：DXF 图层规则是**用户手写的配置**，不是可打开的文件，
 * 迁移期里旧配置仍会带数字 id；映射是确定性的（`sec-N` 由 store 按同一规则发号），
 * 不会伪造出指向另一条截面的引用。映射只发生在输入边界，计划输出**永远是字符串**。
 */
function optionalSectionId(
  raw: unknown,
  field: string,
  layerKey: string,
  notes: string[],
): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === 'number') {
    if (!isPositiveId(raw)) {
      throw new DxfRulesError(
        'dxf-section-id-invalid',
        field,
        `图层「${layerKey}」的截面 id 是 v6 数字 ${describe(raw)}，无法映射成 v8 的 sec-N：` +
          '数字 id 必须是正整数。请改成 sec-N 字符串（例如 "sec-1"）。',
      )
    }
    const mapped = `sec-${String(raw)}`
    notes.push(
      `图层「${layerKey}」的截面引用仍是 v6 数字 id ${String(raw)}；已按 ADR-0059 映射为 ${mapped}。` +
        '建议直接在规则里写 v8 的字符串 id（sec-N）。',
    )
    return mapped
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!SECTION_ID_PATTERN.test(trimmed)) {
      throw new DxfRulesError(
        'dxf-section-id-invalid',
        field,
        `图层「${layerKey}」的截面 id ${describe(raw)} 不是 v8 的字符串形态；` +
          'v8 截面 id 形如 "sec-1"（sec- + 正整数）。数字 id 会被映射成 sec-N，' +
          '其它字符串一律拒绝——猜一个 id 会让构件悄悄指向另一条截面。',
      )
    }
    return trimmed
  }
  throw new DxfRulesError(
    'dxf-section-id-invalid',
    field,
    `图层「${layerKey}」的截面 id 必须是 v8 字符串（sec-N），实际 ${describe(raw)}。`,
  )
}

/** 连接刚度：6 个有限非负数，且不能全 0（与文档层 `DocumentLink.stiffness` 同口径）。 */
function parseStiffness(raw: unknown, layerKey: string): DxfStiffness {
  if (raw === undefined || raw === null) {
    throw new DxfRulesError(
      'dxf-stiffness-missing',
      `rules.layers.${layerKey}.stiffness`,
      `图层「${layerKey}」映射为连接（link），但没有给刚度：连接必须有 6 个分量 ` +
        '（k1..k3 平动 N/m、k4..k6 转动 N·m/rad，0 = 该分量不连接）。' +
        '不静默取 0——六个 0 等于建了一条什么都不连的连接。',
    )
  }
  if (!Array.isArray(raw) || raw.length !== 6) {
    throw new DxfRulesError(
      'dxf-stiffness-invalid',
      `rules.layers.${layerKey}.stiffness`,
      `图层「${layerKey}」的连接刚度必须恰好是 6 个数，实际 ${describe(raw)}。`,
    )
  }
  const values: number[] = []
  for (const [index, value] of raw.entries()) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new DxfRulesError(
        'dxf-stiffness-invalid',
        `rules.layers.${layerKey}.stiffness[${index}]`,
        `图层「${layerKey}」的刚度第 ${index + 1} 个分量必须是有限非负数，实际 ${describe(value)}。`,
      )
    }
    values.push(value)
  }
  const [k1, k2, k3, k4, k5, k6] = values
  if (
    k1 === undefined ||
    k2 === undefined ||
    k3 === undefined ||
    k4 === undefined ||
    k5 === undefined ||
    k6 === undefined
  ) {
    throw new DxfRulesError(
      'dxf-stiffness-invalid',
      `rules.layers.${layerKey}.stiffness`,
      `图层「${layerKey}」的连接刚度读不出 6 个分量。`,
    )
  }
  if (values.every((value) => value === 0)) {
    throw new DxfRulesError(
      'dxf-stiffness-all-zero',
      `rules.layers.${layerKey}.stiffness`,
      `图层「${layerKey}」的六个刚度全为 0：0 表示该分量**不连接**（不是无穷大刚度），` +
        '六个都 0 的连接对刚度矩阵没有任何贡献。请至少给一个非零分量。',
    )
  }
  return [k1, k2, k3, k4, k5, k6]
}

/* ───────────────────────────── 几何 ───────────────────────────── */

/** 端点（米）。 */
interface PlanPoint {
  readonly x: number
  readonly y: number
  readonly z: number
}

/** 待吸附 / 待去重的一段（端点用索引指向 `points`）。 */
interface RawSegment {
  readonly layer: string
  readonly index: number
  readonly sourceKind: string
  readonly rawType: string
  readonly target: 'frame' | 'link'
  a: number
  b: number
  readonly sectionId?: string
  readonly stiffness?: DxfStiffness
}

/** 待建面的原始角点（指向 `points` 的下标；n ≥ 3）。 */
interface RawFace {
  readonly layer: string
  readonly index: number
  readonly sourceKind: string
  readonly rawType: string
  readonly corners: readonly number[]
  readonly sectionId?: string
}

/**
 * ARC 从 `start` 逆时针到 `end` 扫过的圆心角（弧度，落在 `(0, 2π]`）。
 *
 * DXF 的 ARC 角度按逆时针从 start 到 end 度量；差值 ≤ 0 时表示跨过 0 / 2π，
 * 补一整圈（`start = end` 与差值是 2π 的整数倍都按整圆）。
 *
 * **为什么用取模而不是 `while (delta <= 0) delta += 2π`**：
 * 循环次数由差值的量级决定——`delta = -1e308` 要循环约 1e307 次（等同卡死），
 * 而 `end - start` 溢出成 `-Infinity` 时加上多少个 2π 都还是 `-Infinity`，
 * 会**真正的死循环**。一次取模就能把任意有限差值归一到 `(-2π, 2π)`；
 * 非有限差值按整圈兜底（防御性：`entityToSegments` 已先对溢出差值显式跳过，
 * 这里保证统计函数在任何调用顺序下都不返回 `NaN`）。
 *
 * 这也是 `entityToSegments`（离散用）与 `sweepOfArc`（弦高统计用）的**唯一**
 * 圆心角口径：两处各写一份归一化，预览段数与弦高迟早会漂移。
 */
function arcSweep(start: number, end: number): number {
  const twoPi = Math.PI * 2
  const delta = end - start
  if (!Number.isFinite(delta)) return twoPi
  const wrapped = delta % twoPi
  // `%` 保留被除数符号：负数 / −0 补一圈落在 (0, 2π]。
  return wrapped > 0 ? wrapped : wrapped + twoPi
}

/**
 * 一个图元 → 若干"图纸单位"的直线段（含真实 Z）。
 *
 * 返回 `undefined` 表示"该图元不产生段"（已给出跳过原因）；`null` 表示这个
 * 图元种类不归本函数处理（`face3d` / `hatch` 归面分支；`ellipse` / `spline`
 * 是 P326 的曲线 kind，目前只在轴线导入支持，图纸→框架路径按不支持跳过）。
 */
function entityToSegments(
  entity: DraftEntity,
  arcSegments: number,
):
  | { segments: readonly { from: readonly [number, number, number]; to: readonly [number, number, number] }[] }
  | { skip: DxfSkipCode; reason: string }
  | null {
  const lineSegments = entityLineSegments3d(entity)
  if (lineSegments !== null) {
    if (lineSegments.length === 0) {
      return {
        skip: 'geometry-invalid',
        reason: `图元坐标不足（${entity.rawType} 需要至少两个点），无法确定端点。`,
      }
    }
    return { segments: lineSegments }
  }

  if (entity.kind === 'arc' || entity.kind === 'circle') {
    const points = entity.points
    const cx = points[0]
    const cy = points[1]
    const radius = points[2]
    if (
      typeof cx !== 'number' ||
      typeof cy !== 'number' ||
      typeof radius !== 'number' ||
      !Number.isFinite(cx) ||
      !Number.isFinite(cy) ||
      !Number.isFinite(radius) ||
      radius <= 0
    ) {
      return {
        skip: 'arc-degenerate',
        reason: `圆弧 / 圆的圆心或半径无效（半径必须 > 0 且有限），无法离散成框架。`,
      }
    }

    let startAngle = 0
    let sweep = Math.PI * 2
    if (entity.kind === 'arc') {
      const start = points[3]
      const end = points[4]
      if (
        typeof start !== 'number' ||
        typeof end !== 'number' ||
        !Number.isFinite(start) ||
        !Number.isFinite(end)
      ) {
        return {
          skip: 'arc-degenerate',
          reason: `圆弧缺少起止角（ARC 需要 [cx, cy, r, startAngle, endAngle]，弧度），无法离散。`,
        }
      }
      startAngle = start
      // 差值溢出成 ±Infinity（例如 ±Number.MAX_VALUE 相减）：角度已经大到
      // 失去几何意义，既归不出一圈也画不出点（1e308 弧度附近相邻 0.8 弧度的
      // 余弦值在 double 里完全相同），显式跳过而不是猜。
      if (!Number.isFinite(end - start)) {
        return {
          skip: 'arc-degenerate',
          reason:
            `圆弧起止角（${start} rad → ${end} rad）的差值溢出为 ±Infinity：` +
            '角度超出可表示的差值范围，无法确定扫过的圆心角，按畸形圆弧跳过。',
        }
      }
      // DXF 的 ARC 角度按逆时针从 start 到 end；跨 0 / 2π 的弧由 arcSweep
      // 有界归一化（不在这里用可能不终止的 while 累加）。
      sweep = arcSweep(start, end)
    }

    // 圆 / 弧的圆心 z：`elevation`（P6.2 起契约透出）缺省 0。
    // 非缺省法向的 OCS→WCS 变换**没做**（ADR-0038 明确不做）：
    // 这里用 OCS 坐标，法向信息只留在图纸契约里，不静默当成 WCS。
    const elevation =
      typeof entity.elevation === 'number' && Number.isFinite(entity.elevation)
        ? entity.elevation
        : 0
    const steps = Math.max(1, Math.ceil((arcSegments * sweep) / (Math.PI * 2)))
    const segments: {
      from: readonly [number, number, number]
      to: readonly [number, number, number]
    }[] = []
    let previous: readonly [number, number, number] = [
      cx + radius * Math.cos(startAngle),
      cy + radius * Math.sin(startAngle),
      elevation,
    ]
    const first = previous
    for (let step = 1; step <= steps; step += 1) {
      // 整圆最后一点直接复用首点：cos(2π) 的 2.4e-16 残差会让"闭合圆"
      // 多出一个几乎重合的端点，白占一次吸附合并。
      const closed = entity.kind === 'circle' && step === steps
      const angle = startAngle + (sweep * step) / steps
      const next: readonly [number, number, number] = closed
        ? first
        : [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle), elevation]
      segments.push({ from: previous, to: next })
      previous = next
    }
    return { segments }
  }

  return null
}

/**
 * 面类图元 → 一圈轮廓顶点（图纸单位，含真实 Z）。
 *
 * | kind | 轮廓 |
 * |---|---|
 * | `polyline` / `polyline3d` | 闭合（`closed` 或首尾重合）时取顶点；不闭合 → 跳过 |
 * | `face3d` | `points3d` 的 3 / 4 个顶点（顺序即 DXF 的角点顺序） |
 * | `hatch` | **只取第一环**；多环（islands）→ 整图元跳过（带洞区域归 P6.3） |
 *
 * 返回 `null` 表示"该图元不是面来源"（调用方按 `kind-unsupported` 报告）。
 */
function entityToPolygon(
  entity: DraftEntity,
):
  | { corners: readonly (readonly [number, number, number])[] }
  | { skip: DxfSkipCode; reason: string }
  | null {
  if (entity.kind === 'polyline' || entity.kind === 'polyline3d') {
    const vertices = entityPolygonVertices(entity)
    if (vertices === null) {
      return {
        skip: 'polyline-too-short',
        reason:
          `图层目标是面，但 ${entity.rawType} 不是闭合轮廓（没有 closed 标志，首尾也不重合，` +
          `或顶点不足 3 个）：不闭合的线不能围成一块面。` +
          '要建面请把多段线闭合（或首尾顶点重合），或把该图层改成框架 / 连接。',
      }
    }
    if (vertices.length < 3) {
      return {
        skip: 'polygon-degenerate',
        reason: `闭合轮廓只有 ${vertices.length} 个顶点：面至少需要 3 个角点。`,
      }
    }
    return { corners: vertices }
  }

  if (entity.kind === 'face3d') {
    const flat = entity.points3d
    if (flat === undefined || flat.length % 3 !== 0) {
      return {
        skip: 'geometry-invalid',
        reason:
          '3DFACE 缺少 points3d（或长度不是 3 的倍数）：它的几何只能来自三维顶点，' +
          '没有二维 points 可用。请确认 DXF 内核版本支持 3DFACE（P6.2 前置）。',
      }
    }
    const count = flat.length / 3
    const corners: (readonly [number, number, number])[] = []
    for (let index = 0; index < count; index += 1) {
      const x = flat[index * 3]
      const y = flat[index * 3 + 1]
      const z = flat[index * 3 + 2]
      if (
        typeof x !== 'number' ||
        typeof y !== 'number' ||
        typeof z !== 'number' ||
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(z)
      ) {
        return {
          skip: 'geometry-invalid',
          reason: `3DFACE 的第 ${index + 1} 个顶点不是有限数，无法建面。`,
        }
      }
      corners.push([x, y, z])
    }
    // 3DFACE 允许 3 或 4 个顶点；5 个及以上既不是三角面也不是四角面。
    if (corners.length !== 3 && corners.length !== 4) {
      return {
        skip: 'face-vertex-count-invalid',
        reason:
          `3DFACE 有 ${corners.length} 个顶点：面只接受 3 个（三角面）或 4 个（四角面）。` +
          '多于 4 个顶点的填充边界请用 HATCH（P6.2 会按 n>4 三角化），不要把 3DFACE 当多边形用。',
      }
    }
    return { corners }
  }

  if (entity.kind === 'hatch') {
    const loops = entity.loops
    if (loops === undefined || loops.length === 0) {
      return {
        skip: 'geometry-invalid',
        reason: 'HATCH 没有可用的边界环（loops 缺失或为空）：无法确定区域轮廓。',
      }
    }
    if (loops.length > 1) {
      return {
        skip: 'hatch-holes-unsupported',
        reason:
          `HATCH 有 ${loops.length} 个边界环（外环 + islands）：P6.2 **只支持无洞区域**，` +
          '带洞区域归 P6.3（需要按环做布尔运算 / 多面剖分，不能把外环直接当整块面）。' +
          '本图元整块跳过，不会只建外环而丢掉洞——那会让面积偏大且不报错。' +
          `另外图纸契约不判定外环 / 岛，只按文件顺序给出环（本次第 1 环被当作外环的候选）。`,
      }
    }
    const loop = loops[0]!
    if (loop.length < 3) {
      return {
        skip: 'polygon-degenerate',
        reason: `HATCH 的外环只有 ${loop.length} 个顶点：面至少需要 3 个角点。`,
      }
    }
    const corners: (readonly [number, number, number])[] = []
    for (const point of loop) {
      corners.push([point[0], point[1], point[2]])
    }
    return { corners }
  }

  return null
}

/** 弦高误差（米）：半径 × (1 − cos(半段圆心角))。 */
function chordHeight(radiusMetres: number, sweep: number, steps: number): number {
  if (radiusMetres <= 0 || steps <= 0) return 0
  return radiusMetres * (1 - Math.cos(sweep / steps / 2))
}

/* ───────────────────────────── 吸附 ───────────────────────────── */

interface ClusterResult {
  /** 每个原始端点 → 代表端点索引（代表 = 该簇里**源顺序最靠前**的端点）。 */
  readonly representative: readonly number[]
  /**
   * **被吸附移动**的端点数：最终坐标与原始坐标不同的端点个数。
   *
   * 已经严格重合的端点（多段线相邻线段共享的顶点、圆弧离散的接缝、两根梁
   * 共用一个结点）**不计数**：它们本来就在同一坐标，吸附没有改变任何东西。
   * 报告的用途是"容差帮你合并了多少偏差"；把严格重合也算进来，会让 1 mm
   * 容差看起来合并了上百个端点，用户无法判断图纸到底偏得厉害不厉害。
   *
   * 一个簇只挪动"非代表端点"：两段端点差 0.5 mm 时计数 1（不是 2）。
   */
  readonly pairs: number
}

/**
 * 端点聚类（确定性）。
 *
 * 为什么不用哈希/`Map` 迭代：同一份图纸两次导入必须给出逐位相同的计划
 * （撤销后重导、预览与应用对比都依赖它）。所以先按 (x, y, z) **排序**，
 * 再在边长 = 容差的网格里做并查集合并；代表点取该簇里**端点索引最小**的那个
 * （= 源顺序最靠前的端点，与扫描顺序无关）。
 *
 * 网格键是整数坐标（`floor(x / tolerance)`），遍历顺序写死为 −1…1 的
 * dx/dy/dz 三重循环，不依赖任何容器的迭代序。
 */
function clusterEndpoints(points: readonly PlanPoint[], tolerance: number): ClusterResult {
  const count = points.length
  if (count === 0) return { representative: [], pairs: 0 }

  const order = Array.from({ length: count }, (_, index) => index).sort((left, right) => {
    const a = points[left]!
    const b = points[right]!
    if (a.x !== b.x) return a.x - b.x
    if (a.y !== b.y) return a.y - b.y
    if (a.z !== b.z) return a.z - b.z
    return left - right
  })

  if (!(tolerance > 0)) {
    return { representative: Array.from({ length: count }, (_, index) => index), pairs: 0 }
  }

  const parent = Array.from({ length: count }, (_, index) => index)
  const find = (index: number): number => {
    let root = index
    while (parent[root] !== root) {
      const next = parent[root]!
      parent[root] = parent[next] ?? next
      root = next
    }
    return root
  }

  const cellSize = tolerance
  /** 网格桶按排序后的处理顺序追加 → 桶内天然有序。 */
  const buckets = new Map<string, number[]>()

  for (const index of order) {
    const point = points[index]!
    const bx = Math.floor(point.x / cellSize)
    const by = Math.floor(point.y / cellSize)
    const bz = Math.floor(point.z / cellSize)
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const bucket = buckets.get(`${bx + dx}|${by + dy}|${bz + dz}`)
          if (bucket === undefined) continue
          for (const other of bucket) {
            const candidate = points[other]!
            const deltaX = point.x - candidate.x
            const deltaY = point.y - candidate.y
            const deltaZ = point.z - candidate.z
            const distanceSq = deltaX * deltaX + deltaY * deltaY + deltaZ * deltaZ
            if (distanceSq > tolerance * tolerance) continue
            const leftRoot = find(index)
            const rightRoot = find(other)
            if (leftRoot === rightRoot) continue
            // 小索引当根：代表点自然是簇里源顺序最靠前的端点（与网格扫描顺序无关）。
            if (leftRoot < rightRoot) parent[rightRoot] = leftRoot
            else parent[leftRoot] = rightRoot
          }
        }
      }
    }
    const key = `${bx}|${by}|${bz}`
    const bucket = buckets.get(key)
    if (bucket === undefined) buckets.set(key, [index])
    else bucket.push(index)
  }

  const representative = parent.map((_, index) => find(index))
  // "被吸附"= 最终坐标确实变了（与代表端点不同）。严格重合的端点不计数，
  // 但它们在簇里仍共享同一代表（派生 `nodeKey` 因此只产生一个结点）。
  let pairs = 0
  for (let index = 0; index < count; index += 1) {
    const representativeIndex = representative[index]
    if (representativeIndex === undefined || representativeIndex === index) continue
    const moved = points[index]!
    const target = points[representativeIndex]!
    if (moved.x !== target.x || moved.y !== target.y || moved.z !== target.z) pairs += 1
  }
  return { representative, pairs }
}

/* ───────────────────────────── 主函数 ───────────────────────────── */

/**
 * 图纸 + 规则 → 导入计划（纯函数）。
 *
 * @throws {DxfRulesError} 规则不可处理时（单位 / 段数 / 容差 / 图层目标 /
 *         标高 / 截面 id / 连接刚度）。
 */
export function planDxfImport(drawing: DraftDocument, rules: DxfImportRules): DxfImportPlan {
  if (drawing === null || typeof drawing !== 'object' || typeof drawing.entities !== 'function') {
    throw new Error(
      'planDxfImport 需要 bio-draft 的 DraftDocument（含 entities()）；' +
        '请先用 createDraftService(...).open(bytes) 解析 DXF。',
    )
  }
  const insunits = typeof drawing.insunits === 'number' ? drawing.insunits : undefined
  const unitsExplicit =
    rules !== null && typeof rules === 'object' && Object.hasOwn(rules, 'units') &&
    (rules as { readonly units?: unknown }).units !== undefined &&
    (rules as { readonly units?: unknown }).units !== null
  const resolved = resolveRules(rules, insunits)
  const entities = drawing.entities()
  const notes: string[] = [...resolved.notes]

  /** 图层统计的累积表（键 = 原样图层名；输出时排序）。 */
  interface LayerAccumulator {
    entities: number
    kinds: Record<string, number>
    target: DxfTarget
    frames: number
    links: number
    faces: number
    triangles: number
    quads: number
    triangulated: number
    skipped: number
    duplicates: number
  }
  const layerStats = new Map<string, LayerAccumulator>()
  const ensureLayer = (name: string): LayerAccumulator => {
    const existing = layerStats.get(name)
    if (existing !== undefined) return existing
    const rule = resolved.layers.get(name.trim().toLowerCase())
    const created: LayerAccumulator = {
      entities: 0,
      kinds: {},
      target: rule?.target ?? 'ignore',
      frames: 0,
      links: 0,
      faces: 0,
      triangles: 0,
      quads: 0,
      triangulated: 0,
      skipped: 0,
      duplicates: 0,
    }
    layerStats.set(name, created)
    return created
  }
  // 图纸声明的图层即使没有图元也出现在报告里：用户要能选"这个空图层"。
  // `layers` 来自运行时数据：不是数组时按"没有图层表"处理（图元仍会建层）。
  for (const name of Array.isArray(drawing.layers) ? drawing.layers : []) ensureLayer(name)

  const points: PlanPoint[] = []
  const rawSegments: RawSegment[] = []
  const rawFaces: RawFace[] = []
  const skipped: DxfSkippedEntity[] = []
  const unsupportedTypes = new Set<string>()
  let maxChordHeight = 0

  const pushSkip = (
    code: DxfSkipCode,
    index: number,
    entity: DraftEntity,
    reason: string,
  ): void => {
    skipped.push({
      code,
      index,
      layer: entity.layer,
      rawType: entity.rawType,
      sourceKind: entity.kind,
      reason,
    })
    ensureLayer(entity.layer).skipped += 1
  }

  for (const [index, entity] of entities.entries()) {
    const accumulator = ensureLayer(entity.layer)
    accumulator.entities += 1
    accumulator.kinds[entity.kind] = (accumulator.kinds[entity.kind] ?? 0) + 1

    const rule = resolved.layers.get(entity.layer.trim().toLowerCase())
    if (rule === undefined) {
      pushSkip(
        'layer-not-mapped',
        index,
        entity,
        `图层「${entity.layer}」不在映射表中（未列出的图层默认忽略）；` +
          '若它是构件图层，请在「图层映射」里把它设成框架或连接。',
      )
      continue
    }
    if (rule.target === 'ignore') {
      pushSkip('layer-ignored', index, entity, `图层「${entity.layer}」的映射目标是忽略。`)
      continue
    }

    // ── 面图层：闭合多段线 / 3DFACE / HATCH → 面（P6.2）──────────
    if (rule.target === 'surface') {
      const polygon = entityToPolygon(entity)
      if (polygon === null) {
        if (entity.kind === 'other') unsupportedTypes.add(entity.rawType)
        pushSkip(
          'kind-unsupported',
          index,
          entity,
          `图层「${entity.layer}」的目标是面，但 ${entity.rawType} 图元不产生面：` +
            (entity.kind === 'ellipse' || entity.kind === 'spline'
              ? 'ELLIPSE / SPLINE 是 P326 新增的**曲线** kind，目前只支持轴线导入，图纸→面仍不支持；'
              : '') +
            'P6.2 只把**闭合多段线**（closed 或首尾重合）、3DFACE 与 HATCH（单环）转成面。' +
            'LINE / ARC / CIRCLE / POINT / TEXT 都不是面来源；要把它们变成梁 / 连接请改图层目标。',
        )
        continue
      }
      if ('skip' in polygon) {
        if (entity.kind === 'other') unsupportedTypes.add(entity.rawType)
        pushSkip(polygon.skip, index, entity, polygon.reason)
        continue
      }
      const cornerIndices: number[] = []
      for (const corner of polygon.corners) {
        cornerIndices.push(points.length)
        points.push({
          x: corner[0] * resolved.scale,
          y: corner[1] * resolved.scale,
          // 真实 Z（face3d / hatch 的 z、多段线的 elevation）× 单位比例 + 图层偏移。
          z: corner[2] * resolved.scale + (rule.zOffset ?? 0),
        })
      }
      rawFaces.push({
        layer: entity.layer,
        index,
        sourceKind: entity.kind,
        rawType: entity.rawType,
        corners: cornerIndices,
        ...(rule.sectionId === undefined ? {} : { sectionId: rule.sectionId }),
      })
      continue
    }

    const built = entityToSegments(entity, resolved.arcSegments)
    if (built === null) {
      if (entity.kind === 'other') unsupportedTypes.add(entity.rawType)
      pushSkip(
        'kind-unsupported',
        index,
        entity,
        `图层「${entity.layer}」的目标是${rule.target === 'frame' ? '框架' : '连接'}，` +
          `但 ${entity.rawType} 图元不产生构件：只有 LINE / LWPOLYLINE / POLYLINE3D / ARC / CIRCLE ` +
          '能转成框架（或连接），POINT / TEXT / 3DFACE / HATCH 及其它图元不参与。' +
          (entity.kind === 'ellipse' || entity.kind === 'spline'
            ? 'ELLIPSE / SPLINE 是 P326 新增的**曲线** kind，目前只支持轴线导入，图纸→框架仍不支持；'
            : '') +
          '要把 3DFACE / HATCH / 闭合多段线导成面，请把图层目标改成「面」。',
      )
      continue
    }
    if ('skip' in built) {
      if (entity.kind === 'other') unsupportedTypes.add(entity.rawType)
      pushSkip(built.skip, index, entity, built.reason)
      continue
    }

    // 弦高误差：只统计真的要导入的弧 / 圆。
    if (entity.kind === 'arc' || entity.kind === 'circle') {
      const radius = (entity.points[2] ?? 0) * resolved.scale
      const sweep = entity.kind === 'circle' ? Math.PI * 2 : sweepOfArc(entity)
      const steps = Math.max(
        1,
        Math.ceil((resolved.arcSegments * sweep) / (Math.PI * 2)),
      )
      const chord = chordHeight(radius, sweep, steps)
      if (chord > maxChordHeight) maxChordHeight = chord
    }

    for (const segment of built.segments) {
      const from: PlanPoint = {
        x: segment.from[0] * resolved.scale,
        y: segment.from[1] * resolved.scale,
        z: segment.from[2] * resolved.scale + (rule.zOffset ?? 0),
      }
      const to: PlanPoint = {
        x: segment.to[0] * resolved.scale,
        y: segment.to[1] * resolved.scale,
        z: segment.to[2] * resolved.scale + (rule.zOffset ?? 0),
      }
      const dx = to.x - from.x
      const dy = to.y - from.y
      const dz = to.z - from.z
      if (Math.hypot(dx, dy, dz) < DXF_ZERO_LENGTH) {
        pushSkip(
          'zero-length',
          index,
          entity,
          `零长度段（< ${DXF_ZERO_LENGTH} m）：两端点重合，不构成构件` +
            '（常见于多段线里重复的顶点）。',
        )
        continue
      }
      const fromIndex = points.length
      points.push(from, to)
      rawSegments.push({
        layer: entity.layer,
        index,
        sourceKind: entity.kind,
        rawType: entity.rawType,
        target: rule.target,
        a: fromIndex,
        b: fromIndex + 1,
        ...(rule.sectionId === undefined ? {} : { sectionId: rule.sectionId }),
        ...(rule.stiffness === undefined ? {} : { stiffness: rule.stiffness }),
      })
    }
  }

  // ── 端点吸附（确定性聚类，全部端点写成同一坐标）──────────────
  const clustered = clusterEndpoints(points, resolved.snapTolerance)
  const snapped = (index: number): PlanPoint => points[clustered.representative[index]!]!

  // ── 去重 + 收尾（零长、重复、命名）────────────────────────────
  const frames: DxfPlannedFrame[] = []
  const links: DxfPlannedLink[] = []
  const seen = new Set<string>()
  const nameCounters = new Map<string, number>()
  let duplicateCount = 0

  const nextName = (layer: string, target: 'frame' | 'link' | 'surface'): string => {
    const key = `${layer}\u0000${target}`
    const next = (nameCounters.get(key) ?? 0) + 1
    nameCounters.set(key, next)
    return `${layer}-${target === 'frame' ? 'F' : target === 'link' ? 'L' : 'S'}${next}`
  }

  for (const segment of rawSegments) {
    const from = snapped(segment.a)
    const to = snapped(segment.b)
    const dx = to.x - from.x
    const dy = to.y - from.y
    const dz = to.z - from.z
    if (Math.hypot(dx, dy, dz) < DXF_ZERO_LENGTH) {
      // 吸附后两端重合：这是吸附容差过大的典型症状，必须说清楚怎么调。
      ensureLayer(segment.layer).skipped += 1
      skipped.push({
        code: 'zero-length-after-snap',
        index: segment.index,
        layer: segment.layer,
        rawType: segment.rawType,
        sourceKind: segment.sourceKind,
        reason:
          `吸附后两端点落在同一坐标（长度 < ${DXF_ZERO_LENGTH} m）。` +
          '说明 snapTolerance 大于这段的真实长度：请把吸附容差调小（默认 1 mm），' +
          '或检查图纸里这一段是否本来就是一个点。',
      })
      continue
    }

    const pointText = (point: PlanPoint): string => `${point.x},${point.y},${point.z}`
    const left = pointText(from)
    const right = pointText(to)
    const key = `${segment.layer}\u0000${segment.target}\u0000${left < right ? left : right}\u0000${left < right ? right : left}`
    if (seen.has(key)) {
      duplicateCount += 1
      ensureLayer(segment.layer).duplicates += 1
      continue
    }
    seen.add(key)

    const pointA: DxfPoint = [from.x, from.y, from.z]
    const pointB: DxfPoint = [to.x, to.y, to.z]
    if (segment.target === 'frame') {
      ensureLayer(segment.layer).frames += 1
      frames.push({
        layer: segment.layer,
        name: nextName(segment.layer, 'frame'),
        sourceIndex: segment.index,
        sourceKind: segment.sourceKind,
        rawType: segment.rawType,
        points: [pointA, pointB],
        ...(segment.sectionId === undefined ? {} : { sectionId: segment.sectionId }),
      })
    } else {
      const stiffness = segment.stiffness
      /* c8 ignore start -- 规则解析已保证 link 一定有刚度，这里只是类型收窄。 */
      if (stiffness === undefined) {
        throw new DxfRulesError(
          'dxf-stiffness-missing',
          `rules.layers.${segment.layer}.stiffness`,
          `图层「${segment.layer}」映射为连接，但没有刚度。`,
        )
      }
      /* c8 ignore stop */
      ensureLayer(segment.layer).links += 1
      links.push({
        layer: segment.layer,
        name: nextName(segment.layer, 'link'),
        sourceIndex: segment.index,
        sourceKind: segment.sourceKind,
        rawType: segment.rawType,
        positions: [pointA, pointB],
        stiffness,
        ...(segment.sectionId === undefined ? {} : { sectionId: segment.sectionId }),
      })
    }
  }

  // ── 面：角点吸附 → 3/4 点直接建面，n>4 三角化（P6.2）──────────
  const faces: DxfPlannedFace[] = []
  const faceSeen = new Set<string>()
  const pointTextOf = (point: PlanPoint): string => `${point.x},${point.y},${point.z}`

  const pushFaceSkip = (face: RawFace, code: DxfSkipCode, reason: string): void => {
    skipped.push({
      code,
      index: face.index,
      layer: face.layer,
      rawType: face.rawType,
      sourceKind: face.sourceKind,
      reason,
    })
    ensureLayer(face.layer).skipped += 1
  }

  for (const rawFace of rawFaces) {
    // 吸附后的角点（同一坐标的端点被并入代表点）：面的角点必须与梁端 / 柱端
    // 共用同一结点，否则"面搭在梁上"只是看起来搭上。
    const ring: PlanPoint[] = []
    for (const cornerIndex of rawFace.corners) {
      const point = snapped(cornerIndex)
      const previous = ring[ring.length - 1]
      // 吸附后相邻角点重合 → 这条边消失了，直接去掉（等价于用户画重了一个点）。
      if (
        previous !== undefined &&
        previous.x === point.x &&
        previous.y === point.y &&
        previous.z === point.z
      ) {
        continue
      }
      ring.push(point)
    }
    // 首尾重合是 DXF 的闭合写法，面契约首尾不重复。
    while (
      ring.length > 1 &&
      ring[0]!.x === ring[ring.length - 1]!.x &&
      ring[0]!.y === ring[ring.length - 1]!.y &&
      ring[0]!.z === ring[ring.length - 1]!.z
    ) {
      ring.pop()
    }
    if (ring.length < 3) {
      pushFaceSkip(
        rawFace,
        'polygon-degenerate',
        `吸附后轮廓只剩 ${ring.length} 个不同角点（容差 ${resolved.snapTolerance} m 把顶点并掉了）：` +
          '面至少需要 3 个角点。请把吸附容差调小（默认 1 mm），或检查图纸里轮廓的顶点是否本来就重合。',
      )
      continue
    }

    const cornerPoints = ring.map(
      (point) => [point.x, point.y, point.z] as DxfPoint,
    )
    const emit = (corners: readonly DxfPoint[], triangulated: boolean): void => {
      // 去重：完全相同的面（同层、同一组角点）保留源顺序第一条，
      // 与线段去重同一口径（真实图纸里同一块区域常被重复填充 / 重复描边）。
      const key = `${rawFace.layer}\u0000${corners
        .map((corner) => pointTextOf({ x: corner[0], y: corner[1], z: corner[2] }))
        .slice()
        .sort()
        .join('|')}`
      if (faceSeen.has(key)) {
        duplicateCount += 1
        ensureLayer(rawFace.layer).duplicates += 1
        return
      }
      faceSeen.add(key)
      const accumulator = ensureLayer(rawFace.layer)
      accumulator.faces += 1
      if (corners.length === 3) accumulator.triangles += 1
      else accumulator.quads += 1
      if (triangulated) accumulator.triangulated += 1
      faces.push({
        layer: rawFace.layer,
        name: nextName(rawFace.layer, 'surface'),
        sourceIndex: rawFace.index,
        sourceKind: rawFace.sourceKind,
        rawType: rawFace.rawType,
        corners: corners as DxfPlannedFace['corners'],
        triangulated,
        ...(rawFace.sectionId === undefined ? {} : { sectionId: rawFace.sectionId }),
      })
    }

    if (ring.length <= 4) {
      // 3 / 4 个角点不需要三角化，但**几何前提一样**：自交四边形（"8" 字形）、
      // 共线、不共面都必须在这里判掉——到了派生层只能报"面积为零/退化"，
      // 而自交四边形面积可能非零、派生会安静地建出一块扭曲的壳。
      const checked = validatePlanarPolygon(
        cornerPoints.map((corner) => [corner[0], corner[1], corner[2]] as const),
      )
      if (!checked.ok) {
        const code: DxfSkipCode =
          checked.code === 'polygon-not-simple'
            ? 'polygon-not-simple'
            : checked.code === 'polygon-non-planar'
              ? 'polygon-non-planar'
              : checked.code === 'polygon-degenerate' || checked.code === 'polygon-too-short'
                ? 'polygon-degenerate'
                : 'polygon-triangulation-failed'
        pushFaceSkip(rawFace, code, checked.reason)
        continue
      }
      emit(cornerPoints, false)
      continue
    }

    // n>4：耳切三角化（非简单多边形 / 不共面 / 退化 → skipped，说明原因）。
    const result = triangulatePolygon(
      cornerPoints.map((corner) => [corner[0], corner[1], corner[2]] as const),
    )
    if (!result.ok) {
      const code: DxfSkipCode =
        result.code === 'polygon-not-simple'
          ? 'polygon-not-simple'
          : result.code === 'polygon-non-planar'
            ? 'polygon-non-planar'
            : result.code === 'polygon-degenerate' || result.code === 'polygon-too-short'
              ? 'polygon-degenerate'
              : 'polygon-triangulation-failed'
      pushFaceSkip(rawFace, code, result.reason)
      continue
    }
    for (const triangle of result.triangles) {
      emit(
        triangle.map((point) => [point[0], point[1], point[2]] as DxfPoint),
        true,
      )
    }
  }


  // v8：构件只缺截面引用（材料在截面 parts 里，不再单独检查）。
  const framesMissingSection = new Set<string>()
  for (const frame of frames) {
    if (frame.sectionId === undefined) framesMissingSection.add(frame.layer)
  }
  if (framesMissingSection.size > 0) {
    notes.push(
      `图纸不携带截面定义：导入只建几何，这些构件没有 sectionId（图层 ` +
        `${[...framesMissingSection].sort(compareName).join('、')}），派生会显式失败。` +
        '请在「图层映射」里给出文档已有截面 id（sec-N），或导入后到属性面板指派。',
    )
  }

  const facesMissingSection = new Set<string>()
  for (const face of faces) {
    if (face.sectionId === undefined) facesMissingSection.add(face.layer)
  }
  if (facesMissingSection.size > 0) {
    notes.push(
      `面图层缺少截面定义：这些面没有 sectionId（图层 ` +
        `${[...facesMissingSection].sort(compareName).join('、')}），` +
        '派生会因为取不到壳厚与 E 而显式失败。请把导入的面指向一个面截面（sec-N），或在属性面板指派。',
    )
  }

  const allZ = [
    ...frames.map((frame) => frame.points[0][2]),
    ...links.map((link) => link.positions[0][2]),
    ...faces.map((face) => face.corners[0][2]),
  ]
  if (allZ.length > 0 && allZ.every((z) => z === 0)) {
    notes.push(
      '所有构件 / 面的标高都是 0 m：图元没有真实 Z（`points3d`），图层规则也没给 zOffset。' +
        '需要多层时，给不同图层映射不同的 zOffset（米），或用带真实 Z 的三维图纸。',
    )
  } else {
    notes.push(
      '标高取自图元真实 Z（`points3d`，没有时为 0）叠加图层规则的 zOffset（米）。' +
        '注意 OCS→WCS 变换没有做：$NORMAL 不是 (0,0,1) 的图元按原 OCS 坐标导入。',
    )
  }

  if (insunits !== undefined) {
    // `unitsExplicit` 来自规则解析（`resolveRules` 真的读了请求里的 units 字段）。
    notes.push(
      `图纸 $INSUNITS=${insunits}：本次按 **${resolved.units}** 解释长度` +
        (unitsExplicit
          ? '（规则显式给出的 units 优先于图纸变量）。'
          : '（由图纸变量**预填**；如需其它单位请显式给出 rules.units）。'),
    )
  }

  if (unsupportedTypes.size > 0) {
    notes.push(
      `图纸含本导入不处理的图元：${[...unsupportedTypes].sort(compareName).join('、')}。` +
        '样条 / 块 / REGION / 带洞 HATCH 归 P6.3；它们不会产生构件或面，本次不读取它们的几何。' +
        '若其中有闭合多段线 / 3DFACE / 单环 HATCH，请把对应图层目标设成「面」。',
    )
  }

  if (frames.length === 0 && links.length === 0 && faces.length === 0) {
    notes.push(
      '这一次没有任何图元被导入：请检查「图层映射」——未列出的图层默认忽略，' +
        '图层名必须与 DXF 里一致（不区分大小写）。',
    )
  }

  // ── 汇总结论（按图层名排序，序列化稳定）──────────────────────
  const layerReports: DxfLayerReport[] = [...layerStats.entries()]
    .sort(([left], [right]) => compareName(left, right))
    .map(([name, accumulator]) => ({
      name,
      entities: accumulator.entities,
      kinds: Object.fromEntries(
        Object.keys(accumulator.kinds)
          .sort(compareName)
          .map((kind) => [kind, accumulator.kinds[kind] ?? 0]),
      ),
      target: accumulator.target,
      frames: accumulator.frames,
      links: accumulator.links,
      faces: accumulator.faces,
      triangles: accumulator.triangles,
      quads: accumulator.quads,
      triangulated: accumulator.triangulated,
      skipped: accumulator.skipped,
      duplicates: accumulator.duplicates,
    }))

  return {
    frames,
    links,
    faces,
    skipped,
    notes,
    stats: {
      entities: entities.length,
      frames: frames.length,
      links: links.length,
      faces: faces.length,
      triangles: faces.filter((face) => face.corners.length === 3).length,
      quads: faces.filter((face) => face.corners.length === 4).length,
      triangulated: faces.filter((face) => face.triangulated).length,
      skipped: skipped.length,
      snapPairs: clustered.pairs,
      duplicates: duplicateCount,
      maxChordHeight,
      ...(insunits === undefined ? {} : { insunits }),
      units: resolved.units,
      layers: layerReports,
    },
    snapPairs: clustered.pairs,
    duplicates: duplicateCount,
  }
}

/** ARC 的圆心角（与离散段数用同一 `arcSweep` 口径；畸形输入按整圈兜底）。 */
function sweepOfArc(entity: DraftEntity): number {
  const start = entity.points[3]
  const end = entity.points[4]
  if (
    typeof start !== 'number' ||
    typeof end !== 'number' ||
    !Number.isFinite(start) ||
    !Number.isFinite(end)
  ) {
    return Math.PI * 2
  }
  return arcSweep(start, end)
}
