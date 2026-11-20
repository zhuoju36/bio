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
 *
 * ## 截面/材料只给引用，不给字面量
 *
 * 按 [ADR-0017](../../../docs/adr/0017-struct-core-and-specializations.md) §六，
 * 构件上的截面/材料是 `sectionId` / `materialId`（定义引用），
 * 不再是 `'300x600'` / `'C30'` 字面量。
 * 但**图纸本身不携带截面定义**——一张平面图里能读到的只有几何。
 * 因此本包的规则只能给出"引用哪个 id"，由调用方（结构插件）负责把
 * `SectionDef` / `MaterialDef` 一起放进文档；规则没给 id 时，
 * 提取结果如实留 `undefined` 并在 {@link ExtractionResult.notes} 里说明，
 * **不编一个尺寸**。
 */

/** 图层匹配：字符串为精确匹配，正则为模式匹配。 */
export type LayerMatcher = string | RegExp | readonly (string | RegExp)[]

/**
 * 提取规则。由专业决定，平台不知道。
 *
 * `sectionId` / `materialId` 指向**调用方文档里已有的定义**；
 * 缺省表示"这张图纸不足以定截面/材料"，构件会留成未指定。
 */
export interface ExtractionRules {
  /** 梁：图纸上的线（水平构件）。 */
  readonly beams: {
    readonly layer: LayerMatcher
    /** 梁所在标高（米）。 */
    readonly z: number
    /** 梁引用的截面定义 id；缺省表示未指定。 */
    readonly sectionId?: number
    /** 梁引用的材料定义 id；缺省表示未指定。 */
    readonly materialId?: number
  }
  /** 柱：图纸上的圆/点（竖向构件）。 */
  readonly columns: {
    readonly layer: LayerMatcher
    /** 柱底标高（米）。 */
    readonly baseZ: number
    /** 柱高（米）。 */
    readonly height: number
    /** 柱引用的截面定义 id；缺省表示未指定。 */
    readonly sectionId?: number
    /** 柱引用的材料定义 id；缺省表示未指定。 */
    readonly materialId?: number
  }
}

/**
 * 默认规则：贴合本项目的结构平面图夹具。
 *
 * **不设 `sectionId` / `materialId`**：默认上下文里没有任何截面/材料定义，
 * 编一个 id 会让构件引用到不存在的定义；调用方要显式给出它文档里的 id。
 */
export const DEFAULT_EXTRACTION_RULES: ExtractionRules = {
  beams: { layer: /梁/, z: 4 },
  columns: { layer: /柱/, baseZ: 0, height: 4 },
}

/** 提取选项。 */
export interface ExtractionOptions {
  /**
   * 第一个发出的构件 id（默认 1）。
   *
   * 文档用**单一计数器**给所有实体发号（ADR-0017 §一）。插件在同一个文档里
   * 先放截面/材料、再放构件时，用这个参数让构件 id 从定义之后开始，
   * 避免跨类重号（校验器不禁止，但重号会让调试与外部引用难以阅读）。
   */
  readonly firstId?: number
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
  /**
   * 关于提取产物完整性的说明（例如"图纸不足以定截面，构件未指定 sectionId"）。
   *
   * 与 `skipped` 分开：`skipped` 是"这些图元没有变成构件"，
   * `notes` 是"变成构件了，但某些属性没能确定"。
   */
  readonly notes: readonly string[]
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

/** 构件上只在规则给了引用时才写入 `sectionId` / `materialId`（不写 `undefined` 键）。 */
function references(
  sectionId: number | undefined,
  materialId: number | undefined,
): Pick<StructMember, 'sectionId' | 'materialId'> {
  return {
    ...(sectionId === undefined ? {} : { sectionId }),
    ...(materialId === undefined ? {} : { materialId }),
  }
}

/**
 * 从图纸提取结构构件。
 *
 * 规则很简单，而**这正是要点**：一张 2D 平面图里哪些线是梁、哪些圆是柱，
 * 是结构专业的判断。平台不替它做这个判断。
 *
 * @throws 当 `options.firstId` 不是正整数时抛出——它说明调用方配置错误，
 *         继续发号会制造重复 id。
 */
export function extractMembers(
  document: DraftDocument,
  rules: ExtractionRules = DEFAULT_EXTRACTION_RULES,
  options: ExtractionOptions = {},
): ExtractionResult {
  const firstId = options.firstId ?? 1
  if (!Number.isInteger(firstId) || firstId < 1) {
    throw new Error(`提取的起始构件 id 必须是正整数，实际 ${String(firstId)}`)
  }

  const members: StructMember[] = []
  const skipped: ExtractionSkipped[] = []
  const notes: string[] = []
  let used = 0
  let nextId = firstId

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
        ...references(rules.beams.sectionId, rules.beams.materialId),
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
        ...references(rules.columns.sectionId, rules.columns.materialId),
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

  // 图纸能给的只有几何；截面与材料定义必须由调用方在文档里建好再给 id。
  // 缺 id 时如实说明，并明确下一步——不替用户编尺寸。
  const missing: string[] = []
  if (members.some((member) => member.kind === 'beam') && rules.beams.sectionId === undefined) {
    missing.push('梁截面')
  }
  if (members.some((member) => member.kind === 'beam') && rules.beams.materialId === undefined) {
    missing.push('梁材料')
  }
  if (members.some((member) => member.kind === 'column') && rules.columns.sectionId === undefined) {
    missing.push('柱截面')
  }
  if (members.some((member) => member.kind === 'column') && rules.columns.materialId === undefined) {
    missing.push('柱材料')
  }
  if (missing.length > 0) {
    notes.push(
      `图纸不携带${missing.join(' / ')}定义：提取出的构件的对应引用为 undefined。` +
        '请在工程模型里创建 SectionDef / MaterialDef 并指派引用（或由结构插件在提取规则里给出 id），' +
        '否则派生会因缺少截面/材料而显式失败。',
    )
  }

  return { members, used, skipped, notes }
}
