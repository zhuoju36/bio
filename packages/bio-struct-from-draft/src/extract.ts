import type { DraftDocument, DraftEntity } from '@zhuoju36/bio-draft'
import type { StructMember } from '@zhuoju36/bio-struct-model'

/**
 * 结构专业：从图纸提取构件。
 *
 * 这是 [ADR-0011](../../../docs/adr/0011-cad-editing-as-base-profession.md) §7 的实现：
 *
 * ```
 * 图纸（bio-draft 持有）── 提取规则（本包）──▶ 结构模型（bio-struct-model 持有）
 * ```
 *
 * **提取规则属于专业**，平台只给"遍历、按图层查询"的机制。
 * 因此这个包是**结构专业插件的一部分**，不是平台核心。
 */

/** 图层匹配：字符串为精确匹配，正则为模式匹配。 */
export type LayerMatcher = string | RegExp | readonly (string | RegExp)[]

/** 提取规则。由专业决定，平台不知道。 */
export interface ExtractionRules {
  /** 梁：图纸上的线（水平构件）。 */
  readonly beams: {
    readonly layer: LayerMatcher
    /** 梁所在标高（米）。 */
    readonly z: number
    readonly section: string
    readonly material: string
  }
  /** 柱：图纸上的圆/点（竖向构件）。 */
  readonly columns: {
    readonly layer: LayerMatcher
    /** 柱底标高（米）。 */
    readonly baseZ: number
    /** 柱高（米）。 */
    readonly height: number
    readonly section: string
    readonly material: string
  }
}

/** 默认规则：贴合本项目的结构平面图夹具。 */
export const DEFAULT_EXTRACTION_RULES: ExtractionRules = {
  beams: { layer: /梁/, z: 4, section: '300x600', material: 'C30' },
  columns: { layer: /柱/, baseZ: 0, height: 4, section: '400x400', material: 'C30' },
}

/** 提取时被忽略的图元，以及原因。 */
export interface ExtractionSkipped {
  readonly entityKind: string
  readonly rawType: string
  readonly layer: string
  readonly reason: string
}

/** 提取结果。 */
export interface ExtractionResult {
  /** 提取出的构件（可直接喂给 `StructModelStore`）。 */
  readonly members: readonly StructMember[]
  /** 参与提取的图元数。 */
  readonly used: number
  /** 被忽略的图元及原因——**如实上报，不静默丢弃**。 */
  readonly skipped: readonly ExtractionSkipped[]
}

function matches(matcher: LayerMatcher, layer: string): boolean {
  if (typeof matcher === 'string') return matcher === layer
  // 用 instanceof 而不是 Array.isArray：后者无法把 readonly 数组
  // 从联合类型里排除，会让 RegExp 分支收窄失败
  if (matcher instanceof RegExp) return matcher.test(layer)
  return matcher.some((one) => matches(one, layer))
}

/** 取图元的二维端点（线段取两端；多段线取首尾）。 */
function endpoints(entity: DraftEntity): {
  from: [number, number]
  to: [number, number]
} | null {
  const p = entity.points
  if (entity.kind === 'line') {
    if (p.length < 4) return null
    return { from: [p[0]!, p[1]!], to: [p[2]!, p[3]!] }
  }
  if (entity.kind === 'polyline') {
    if (p.length < 4) return null
    return { from: [p[0]!, p[1]!], to: [p[p.length - 2]!, p[p.length - 1]!] }
  }
  return null
}

/**
 * 从图纸提取结构构件。
 *
 * 规则很简单，而**这正是要点**：一张 2D 平面图里哪些线是梁、哪些圆是柱，
 * 是结构专业的判断。平台不替它做这个判断。
 */
export function extractMembers(
  document: DraftDocument,
  rules: ExtractionRules = DEFAULT_EXTRACTION_RULES,
): ExtractionResult {
  const members: StructMember[] = []
  const skipped: ExtractionSkipped[] = []
  let used = 0
  let nextId = 1

  for (const entity of document.entities()) {
    // 轴网、标注等不参与结构提取——这不是"丢弃"，是"不适用"
    if (!matches(rules.beams.layer, entity.layer) && !matches(rules.columns.layer, entity.layer)) {
      skipped.push({
        entityKind: entity.kind,
        rawType: entity.rawType,
        layer: entity.layer,
        reason: '图层不属于构件图层（轴网/标注等）',
      })
      continue
    }

    if (matches(rules.beams.layer, entity.layer)) {
      const ends = endpoints(entity)
      if (!ends) {
        skipped.push({
          entityKind: entity.kind,
          rawType: entity.rawType,
          layer: entity.layer,
          reason: '梁图层上的图元不是线或多段线，无法作为梁',
        })
        continue
      }
      const [x1, y1] = ends.from
      const [x2, y2] = ends.to
      if (Math.hypot(x2 - x1, y2 - y1) < 1e-6) {
        skipped.push({
          entityKind: entity.kind,
          rawType: entity.rawType,
          layer: entity.layer,
          reason: '零长度的线，不构成构件',
        })
        continue
      }
      members.push({
        id: nextId++,
        kind: 'beam',
        name: `KL${members.length + 1}`,
        section: rules.beams.section,
        material: rules.beams.material,
        props: {},
        points: [
          [x1, y1, rules.beams.z],
          [x2, y2, rules.beams.z],
        ],
      })
      used++
      continue
    }

    // 柱：圆或点的圆心/插入点即柱位
    const p = entity.points
    if ((entity.kind === 'circle' || entity.kind === 'point') && p.length >= 2) {
      const x = p[0]!
      const y = p[1]!
      members.push({
        id: nextId++,
        kind: 'column',
        name: `KZ${members.filter((m) => m.kind === 'column').length + 1}`,
        section: rules.columns.section,
        material: rules.columns.material,
        props: {},
        points: [
          [x, y, rules.columns.baseZ],
          [x, y, rules.columns.baseZ + rules.columns.height],
        ],
      })
      used++
      continue
    }

    skipped.push({
      entityKind: entity.kind,
      rawType: entity.rawType,
      layer: entity.layer,
      reason: '柱图层上的图元不是圆或点，无法定位柱位',
    })
  }

  return { members, used, skipped }
}
