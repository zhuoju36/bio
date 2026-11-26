import type { DraftDocument, DraftEntity } from '@zhuoju36/bio-draft'

import { entityLineSegments } from './segments.ts'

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
 * ## 范围（P6.1，严格）
 *
 * 只做**线 → 框架 / 连接**：
 *
 *  - `LINE` → 1 根框架；
 *  - `LWPOLYLINE` → **逐段**成框架（含闭合段：闭合多段线按 DXF 惯例以重复
 *    首顶点表达，相邻顶点 `(末, 首)` 自然就是闭合段）；
 *  - `ARC` / `CIRCLE` → 按 `arcSegments` 离散成首尾相接的框架，并报告最大
 *    弦高误差（米）；
 *  - `POINT` / `TEXT` / 其它（HATCH / SPLINE / 3DFACE / POLYLINE3D / 块…）
 *    → `skipped`（带图层、原始类型、原因），**不静默丢弃**。
 *
 * 面（含 HATCH / REGION / 3DFACE）、真实 Z、块、3D 多段线归 P6.2 / P6.3，
 * 见 `docs/adr/0031-dxf-import.md`。
 *
 * ## 不猜属性
 *
 * 图纸只携带几何。截面 / 材料只能通过图层规则给出**定义引用 id**；没给就
 * 留空并在 `notes` 里说明（派生会显式失败，而不是用编出来的截面算出"看起来
 * 正常"的结果）。连接（Link）没有刚度就**明确报错**——把 6 个 0 当成"默认
 * 刚度"会建出一条什么都不连的连接，用户完全看不出来。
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

/** 吸附容差默认值（模型单位 m）= 1 mm（SAP2000 的 Auto Merge Tolerance 默认值）。 */
export const DEFAULT_DXF_SNAP_TOLERANCE = 0.001

/** 整圆离散段数默认值（SAP2000 的弧线逼近口径）。 */
export const DEFAULT_DXF_ARC_SEGMENTS = 16

/** 段数上限：防止一次导入被一个离谱参数拆出百万根构件。 */
export const MAX_DXF_ARC_SEGMENTS = 1024

/** 零长度判定（模型单位 m）。 */
export const DXF_ZERO_LENGTH = 1e-9

/** 图层目标：框架 / 连接 / 忽略。 */
export type DxfTarget = 'frame' | 'link' | 'ignore'

/** 一个图层的映射规则。 */
export interface DxfLayerRule {
  /** 该图层的图元变成什么。未列出的图层默认 `ignore`。 */
  readonly target: DxfTarget
  /** 该图层构件的标高（米）。P6.1 不含真实 Z，标高由这里给。 */
  readonly z: number
  /** 框架 / 连接引用的截面定义 id（**不猜**：不给就留空）。 */
  readonly sectionId?: number
  /** 框架 / 连接引用的材料定义 id（**不猜**：不给就留空）。 */
  readonly materialId?: number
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
  readonly sectionId?: number
  readonly materialId?: number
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
  readonly sectionId?: number
  readonly materialId?: number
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
  readonly skipped: number
  /** 端点吸附合并的对数（= 合并次数 = 端点数 − 聚类数）。 */
  readonly snapPairs: number
  /** 完全重复被去重的段数。 */
  readonly duplicates: number
  /** 圆弧 / 圆离散的最大弦高误差（米；没有弧时为 0）。 */
  readonly maxChordHeight: number
  /** 按图层统计（按图层名排序）。 */
  readonly layers: readonly DxfLayerReport[]
}

/** 导入计划：驱动预览、写入与报告的唯一数据。 */
export interface DxfImportPlan {
  readonly frames: readonly DxfPlannedFrame[]
  readonly links: readonly DxfPlannedLink[]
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
  readonly z: number
  readonly sectionId?: number
  readonly materialId?: number
  readonly stiffness?: DxfStiffness
}

interface ResolvedRules {
  readonly scale: number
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
function resolveRules(rules: unknown): ResolvedRules {
  if (!isRecord(rules)) {
    throw new DxfRulesError(
      'dxf-rules-invalid',
      'rules',
      `缺少导入规则（实际 ${describe(rules)}）：至少需要形如 ` +
        '{"units":"mm","snapTolerance":0.001,"arcSegments":16,"layers":{"梁":{"target":"frame","z":0}}} 的对象。',
    )
  }

  const rawUnits: unknown = rules.units
  let units: DxfUnit = 'mm'
  if (rawUnits !== undefined && rawUnits !== null) {
    if (typeof rawUnits !== 'string' || !Object.hasOwn(DXF_UNIT_SCALE, rawUnits)) {
      throw new DxfRulesError(
        'dxf-units-invalid',
        'rules.units',
        `图纸单位 ${describe(rawUnits)} 不受支持；可用值：mm / cm / m / in / ft（缩放到米）。`,
      )
    }
    units = rawUnits as DxfUnit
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
    const rule = resolveLayerRule(raw, key)
    const existing = merged.get(normalized)
    if (existing === undefined) {
      merged.set(normalized, rule)
      continue
    }
    // 同层冲突（大小写不同的同名图层）：框架优先于连接（SAP2000 规则）。
    const bothConcrete = existing.target !== 'ignore' && rule.target !== 'ignore'
    const target: DxfTarget =
      existing.target === 'frame' || rule.target === 'frame'
        ? 'frame'
        : existing.target === 'link' || rule.target === 'link'
          ? 'link'
          : 'ignore'
    if (bothConcrete && existing.target !== rule.target) {
      notes.push(
        `图层「${key}」与同名的另一条规则（DXF 图层名不区分大小写）给出了不同目标；` +
          `按 SAP2000 规则以 ${target === 'frame' ? '框架（frame）' : '连接（link）'} 为准。` +
          '请只保留一条规则，或把两个图层名改成不同名字。',
      )
    }
    // 属性取自"胜出目标"的那一条；同为胜出目标时保留先声明（排序在前）的。
    const winner = existing.target === target ? existing : rule.target === target ? rule : existing
    merged.set(normalized, winner)
  }

  return {
    scale: DXF_UNIT_SCALE[units],
    snapTolerance,
    arcSegments,
    layers: merged,
    notes,
  }
}

function resolveLayerRule(raw: unknown, layerKey: string): ResolvedLayerRule {
  if (!isRecord(raw)) {
    throw new DxfRulesError(
      'dxf-layer-rule-invalid',
      `rules.layers.${layerKey}`,
      `图层「${layerKey}」的规则必须是对象（target / z / sectionId / materialId / stiffness），` +
        `实际 ${describe(raw)}。`,
    )
  }
  const target: unknown = raw.target
  if (target !== 'frame' && target !== 'link' && target !== 'ignore') {
    throw new DxfRulesError(
      'dxf-layer-target-invalid',
      `rules.layers.${layerKey}.target`,
      `图层「${layerKey}」的目标必须是 frame / link / ignore，实际 ${describe(target)}。`,
    )
  }

  const rawZ: unknown = raw.z
  let z = 0
  if (target !== 'ignore') {
    if (typeof rawZ !== 'number' || !Number.isFinite(rawZ)) {
      throw new DxfRulesError(
        'dxf-layer-z-invalid',
        `rules.layers.${layerKey}.z`,
        `图层「${layerKey}」映射为${target === 'frame' ? '框架' : '连接'}时必须给标高 z（米，有限数），` +
          `实际 ${describe(rawZ)}。P6.1 不含真实 Z，标高只能由图层规则给——` +
          '不给就猜一个 0 会让构件跑到错误的楼层。',
      )
    }
    z = rawZ
  } else if (typeof rawZ === 'number' && Number.isFinite(rawZ)) {
    z = rawZ
  }

  const sectionId = optionalId(raw.sectionId, `rules.layers.${layerKey}.sectionId`, layerKey, '截面')
  const materialId = optionalId(
    raw.materialId,
    `rules.layers.${layerKey}.materialId`,
    layerKey,
    '材料',
  )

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
    z,
    ...(sectionId === undefined ? {} : { sectionId }),
    ...(materialId === undefined ? {} : { materialId }),
    ...(stiffness === undefined ? {} : { stiffness }),
  }
}

function optionalId(
  raw: unknown,
  field: string,
  layerKey: string,
  kind: '截面' | '材料',
): number | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!isPositiveId(raw)) {
    throw new DxfRulesError(
      `dxf-${kind === '截面' ? 'section' : 'material'}-id-invalid`,
      field,
      `图层「${layerKey}」的${kind} id 必须是正整数（文档里已有定义的 id），实际 ${describe(raw)}。`,
    )
  }
  return raw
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
  readonly sectionId?: number
  readonly materialId?: number
  readonly stiffness?: DxfStiffness
}

/**
 * 一个图元 → 若干"图纸单位"的直线段。
 *
 * 返回 `undefined` 表示"该图元不产生段"（已给出跳过原因）；`null` 表示这个
 * 图元种类不归本函数处理（不可能出现，防御性保留）。
 */
function entityToSegments(
  entity: DraftEntity,
  arcSegments: number,
): { segments: readonly { from: readonly [number, number]; to: readonly [number, number] }[] } | { skip: DxfSkipCode; reason: string } | null {
  const lineSegments = entityLineSegments(entity)
  if (lineSegments !== null) {
    if (lineSegments.length === 0) {
      return {
        skip: 'geometry-invalid',
        reason: `图元坐标不足（${entity.rawType} 需要至少两个二维点），无法确定端点。`,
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
      let delta = end - start
      // DXF 的 ARC 角度按逆时针从 start 到 end；差值 ≤ 0 时补一整圈
      // （跨 0/2π 的弧在数值上就是这种形状）。
      while (delta <= 0) delta += Math.PI * 2
      sweep = delta % (Math.PI * 2) === 0 ? Math.PI * 2 : delta
    }

    const steps = Math.max(1, Math.ceil((arcSegments * sweep) / (Math.PI * 2)))
    const segments: { from: readonly [number, number]; to: readonly [number, number] }[] = []
    let previous: readonly [number, number] = [
      cx + radius * Math.cos(startAngle),
      cy + radius * Math.sin(startAngle),
    ]
    const first = previous
    for (let step = 1; step <= steps; step += 1) {
      // 整圆最后一点直接复用首点：cos(2π) 的 2.4e-16 残差会让"闭合圆"
      // 多出一个几乎重合的端点，白占一次吸附合并。
      const closed = entity.kind === 'circle' && step === steps
      const angle = startAngle + (sweep * step) / steps
      const next: readonly [number, number] = closed
        ? first
        : [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)]
      segments.push({ from: previous, to: next })
      previous = next
    }
    return { segments }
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
  const cellKey = (x: number, y: number, z: number): string =>
    `${Math.floor(x / cellSize)}|${Math.floor(y / cellSize)}|${Math.floor(z / cellSize)}`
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
 *         标高 / 截面材料 id / 连接刚度）。
 */
export function planDxfImport(drawing: DraftDocument, rules: DxfImportRules): DxfImportPlan {
  if (drawing === null || typeof drawing !== 'object' || typeof drawing.entities !== 'function') {
    throw new Error(
      'planDxfImport 需要 bio-draft 的 DraftDocument（含 entities()）；' +
        '请先用 createDraftService(...).open(bytes) 解析 DXF。',
    )
  }
  const resolved = resolveRules(rules)
  const entities = drawing.entities()
  const notes: string[] = [...resolved.notes]

  /** 图层统计的累积表（键 = 原样图层名；输出时排序）。 */
  interface LayerAccumulator {
    entities: number
    kinds: Record<string, number>
    target: DxfTarget
    frames: number
    links: number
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

    const built = entityToSegments(entity, resolved.arcSegments)
    if (built === null) {
      if (entity.kind === 'other') unsupportedTypes.add(entity.rawType)
      pushSkip(
        'kind-unsupported',
        index,
        entity,
        `图层「${entity.layer}」的目标是${rule.target === 'frame' ? '框架' : '连接'}，` +
          `但 ${entity.rawType} 图元不产生构件：P6.1 只把 LINE / LWPOLYLINE / ARC / CIRCLE ` +
          '转成框架（或连接），POINT / TEXT 及其它图元不参与。',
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
        z: rule.z,
      }
      const to: PlanPoint = {
        x: segment.to[0] * resolved.scale,
        y: segment.to[1] * resolved.scale,
        z: rule.z,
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
        ...(rule.materialId === undefined ? {} : { materialId: rule.materialId }),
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

  const nextName = (layer: string, target: 'frame' | 'link'): string => {
    const key = `${layer}\u0000${target}`
    const next = (nameCounters.get(key) ?? 0) + 1
    nameCounters.set(key, next)
    return `${layer}-${target === 'frame' ? 'F' : 'L'}${next}`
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
        ...(segment.materialId === undefined ? {} : { materialId: segment.materialId }),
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
        ...(segment.materialId === undefined ? {} : { materialId: segment.materialId }),
      })
    }
  }

  // ── notes：把"没给的东西"与范围边界说清楚 ─────────────────────
  const framesMissingSection = new Set<string>()
  const framesMissingMaterial = new Set<string>()
  for (const frame of frames) {
    if (frame.sectionId === undefined) framesMissingSection.add(frame.layer)
    if (frame.materialId === undefined) framesMissingMaterial.add(frame.layer)
  }
  const missingParts: string[] = []
  if (framesMissingSection.size > 0) {
    missingParts.push(`截面（图层 ${[...framesMissingSection].sort(compareName).join('、')}）`)
  }
  if (framesMissingMaterial.size > 0) {
    missingParts.push(`材料（图层 ${[...framesMissingMaterial].sort(compareName).join('、')}）`)
  }
  if (missingParts.length > 0) {
    notes.push(
      `图纸不携带${missingParts.join('与 ')}定义：导入只建几何，这些构件没有 sectionId / materialId，` +
        '派生会显式失败。请在「图层映射」里给出文档已有定义的 id，或导入后到属性面板指派。',
    )
  }

  const allZ = [...frames, ...links].map((item) =>
    'points' in item ? item.points[0][2] : item.positions[0][2],
  )
  if (allZ.length > 0 && allZ.every((z) => z === 0)) {
    notes.push(
      'P6.1 不含真实 Z：所有构件标高来自图层映射，当前全部为 0 m。' +
        '需要多层时，请给不同图层映射不同的 z（真实 Z / 3D 多段线归 P6.2）。',
    )
  }

  if (unsupportedTypes.size > 0) {
    notes.push(
      `图纸含 P6.1 不处理的图元：${[...unsupportedTypes].sort(compareName).join('、')}。` +
        '面（3DFACE / HATCH / REGION）、样条、块、3D 多段线归 P6.2 / P6.3；它们不会产生构件，' +
        '本次导入不读取它们的几何。',
    )
  }

  if (frames.length === 0 && links.length === 0) {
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
      skipped: accumulator.skipped,
      duplicates: accumulator.duplicates,
    }))

  return {
    frames,
    links,
    skipped,
    notes,
    stats: {
      entities: entities.length,
      frames: frames.length,
      links: links.length,
      skipped: skipped.length,
      snapPairs: clustered.pairs,
      duplicates: duplicateCount,
      maxChordHeight,
      layers: layerReports,
    },
    snapPairs: clustered.pairs,
    duplicates: duplicateCount,
  }
}

/** ARC 的圆心角（与离散段数用同一口径；畸形输入按整圈兜底）。 */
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
  let delta = end - start
  while (delta <= 0) delta += Math.PI * 2
  return delta % (Math.PI * 2) === 0 ? Math.PI * 2 : delta
}
