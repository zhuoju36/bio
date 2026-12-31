/**
 * **v8 文档（材料对象 + 截面 parts）的示例侧构造 / 摘要助手**。
 *
 * 演示应用里所有"造材料 / 造截面"的地方（内置工作区模板、定义端点、S2K / DXF
 * 导入、测试夹具）都经这里，而不是各写一份 `parts` 字面量。理由与 ADR-0059 的
 * 派生口径一致：材料单位（kPa / kN/m³）、part 与材料的角色对应、组合截面的
 * 构成规则只该有一份实现；散在十几处必然出现"某处 E 还是 Pa"的静默错误。
 *
 * ## 单位
 *
 * 输入沿用工程习惯（**Pa / kg/m³**，与 v7 夹具逐字一致，便于对拍），产出 v8
 * 文档口径（**kPa / kN/m³**，ADR-0059 §1）。换算只发生在
 * {@link materialOf} 里；`StructMaterial` 之后的任何消费者都只看 kPa。
 *
 * ## 派生量
 *
 * 派生量直接复用 `@building-in-one/bio-struct-model` 的 `section-props.ts`
 * （`partShapeParams` / `partGeometry` / `frameSectionGeometry` / `resolveStructMaterial`），
 * 不在示例层复制截面公式。
 */

import { isRecord } from '@building-in-one/bio-core'
import {
  DENSITY_KN_PER_M3_TO_KG_PER_M3 as MODEL_DENSITY_FACTOR,
  frameSectionGeometry,
  partGeometry as modelPartGeometry,
  partShapeParams,
  resolveStructMaterial,
} from '@building-in-one/bio-struct-model'
import type { ResolvedMaterial } from '@building-in-one/bio-struct-model'
import type {
  DerivedSectionProperties,
  FrameSection,
  ProjectDocumentV8,
  SectionCompositeMeta,
  SectionPart,
  SectionRole,
  SolidSection,
  CableSection,
  StructMaterial,
  StructMaterialKind,
  SurfaceSection,
} from '@building-in-one/bio-struct-analysis'

export { partShapeParams }

/** 1 kPa = 1000 Pa（v8 的 E 用 kPa）。 */
export const PA_PER_KPA = 1000

/** kg/m³ → kN/m³ 的换算因子（与 `bio-struct-model` 的 `DENSITY_KN_PER_M3_TO_KG_PER_M3` 互逆）。 */
export const DENSITY_KN_PER_M3_TO_KG_PER_M3 = MODEL_DENSITY_FACTOR

/** Pa → kPa。 */
export function paToKPa(pascal: number): number {
  return pascal / PA_PER_KPA
}

/** kg/m³ → kN/m³（v8 的 density 用 kN/m³）。 */
export function kgPerM3ToKnPerM3(kilogramPerCubicMetre: number): number {
  return (kilogramPerCubicMetre * 9.80665) / 1000
}

/* ─────────────────────────── 材料 ─────────────────────────── */

/** 造一条 v8 材料的输入（工程单位：E 用 Pa、density 用 kg/m³）。 */
export interface MaterialInput {
  readonly id: string
  readonly name: string
  readonly kind: StructMaterialKind
  /** 规范牌号（C30 / Q355 / HRB400）；只作标注。 */
  readonly grade?: string
  /** 弹性模量（Pa）。 */
  readonly E: number
  /** 泊松比；缺省 0.2（与既有演示夹具一致）。 */
  readonly nu?: number
  /** 质量密度（kg/m³）；缺省 2500（混凝土）。 */
  readonly density?: number
  /** 线膨胀系数（1/℃）。 */
  readonly alphaT?: number
  /** 屈服强度（Pa）；写进 `design.fy`。 */
  readonly fy?: number
  /** 抗拉极限（Pa）；写进 `design.fu`。 */
  readonly fu?: number
  /** 混凝土轴心抗压（Pa）；写进 `design.fc`。 */
  readonly fc?: number
  /** 混凝土轴心抗拉（Pa）；写进 `design.ft`。 */
  readonly ft?: number
  /** 混凝土立方体抗压（Pa）；写进 `design.fcu`。 */
  readonly fcu?: number
  /** 木材顺纹抗拉（Pa）；写进 `design.ft0`。 */
  readonly ft0?: number
  /** 木材顺纹抗压（Pa）；写进 `design.fc0`。 */
  readonly fc0?: number
  /** 木材抗弯（Pa）；写进 `design.fm`。 */
  readonly fm?: number
  /** 木材顺纹抗剪（Pa）；写进 `design.fv`。 */
  readonly fv?: number
}

/**
 * 工程单位材料 → v8 材料对象。
 *
 * `E`/`density` 是**必填**（v8 的刚度与自重都从材料取，缺一个就没法算）；
 * 其余字段缺省即不写键——"没给"和"给了 0"在文档里必须可区分。
 */
export function materialOf(input: MaterialInput): StructMaterial {
  return {
    id: input.id,
    name: input.name,
    kind: input.kind,
    ...(input.grade === undefined ? {} : { grade: input.grade }),
    elastic: {
      E: paToKPa(input.E),
      nu: input.nu ?? 0.2,
      density: kgPerM3ToKnPerM3(input.density ?? 2500),
      ...(input.alphaT === undefined ? {} : { alpha: input.alphaT }),
    },
    ...(input.fy === undefined &&
    input.fu === undefined &&
    input.fc === undefined &&
    input.ft === undefined &&
    input.fcu === undefined &&
    input.ft0 === undefined &&
    input.fc0 === undefined &&
    input.fm === undefined &&
    input.fv === undefined
      ? {}
      : {
          design: {
            ...(input.fc === undefined ? {} : { fc: paToKPa(input.fc) }),
            ...(input.ft === undefined ? {} : { ft: paToKPa(input.ft) }),
            ...(input.fy === undefined ? {} : { fy: paToKPa(input.fy) }),
            ...(input.fu === undefined ? {} : { fu: paToKPa(input.fu) }),
            ...(input.fcu === undefined ? {} : { fcu: paToKPa(input.fcu) }),
            ...(input.ft0 === undefined ? {} : { ft0: paToKPa(input.ft0) }),
            ...(input.fc0 === undefined ? {} : { fc0: paToKPa(input.fc0) }),
            ...(input.fm === undefined ? {} : { fm: paToKPa(input.fm) }),
            ...(input.fv === undefined ? {} : { fv: paToKPa(input.fv) }),
          },
        }),
  }
}

/** 材料种类 → 默认 part 角色（role 与 kind 的兼容表见 ADR-0059「校验」）。 */
export function defaultRoleOfKind(kind: StructMaterialKind): SectionRole {
  switch (kind) {
    case 'concrete':
      return 'concrete'
    case 'steel':
      return 'steel'
    case 'rebar':
      return 'rebar'
    case 'aluminum':
    case 'timber':
    case 'other':
      return 'other'
  }
}

/* ─────────────────────────── 截面 ─────────────────────────── */

/** 矩形框架截面（uniform 单 part）。 */
export function rectFrameSection(
  id: string,
  name: string,
  materialId: string,
  width: number,
  height: number,
  role: SectionRole = 'concrete',
): FrameSection {
  return {
    id,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role, materialId, shape: 'rect', width, height }],
  }
}

/** 圆形框架截面（uniform 单 part）。 */
export function circleFrameSection(
  id: string,
  name: string,
  materialId: string,
  diameter: number,
  role: SectionRole = 'concrete',
): FrameSection {
  return {
    id,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role, materialId, shape: 'circle', diameter }],
  }
}

/** 圆管框架截面（uniform 单 part；`role` 缺省 steel，CFST 用 tube）。 */
export function ringFrameSection(
  id: string,
  name: string,
  materialId: string,
  outer: number,
  thickness: number,
  role: SectionRole = 'steel',
): FrameSection {
  return {
    id,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role, materialId, shape: 'circle-tube', outer, thickness }],
  }
}

/** 方管 / 箱形框架截面（uniform 单 part）。 */
export function boxFrameSection(
  id: string,
  name: string,
  materialId: string,
  width: number,
  height: number,
  wallThickness: number,
  role: SectionRole = 'steel',
): FrameSection {
  return {
    id,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [
      { id: 'part-1', role, materialId, shape: 'box', width, height, wallThickness },
    ],
  }
}

/** I 形框架截面（uniform 单 part）；下翼缘缺省 = 上翼缘（等翼缘）。 */
export function iFrameSection(
  id: string,
  name: string,
  materialId: string,
  dimensions: {
    readonly height: number
    readonly flangeWidth: number
    readonly webThickness: number
    readonly flangeThickness: number
    readonly bottomFlangeWidth?: number
    readonly bottomFlangeThickness?: number
  },
  role: SectionRole = 'steel',
): FrameSection {
  return {
    id,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role,
        materialId,
        shape: 'I',
        height: dimensions.height,
        flangeWidth: dimensions.flangeWidth,
        webThickness: dimensions.webThickness,
        flangeThickness: dimensions.flangeThickness,
        bottomFlangeWidth: dimensions.bottomFlangeWidth ?? dimensions.flangeWidth,
        bottomFlangeThickness: dimensions.bottomFlangeThickness ?? dimensions.flangeThickness,
      },
    ],
  }
}

/** 面截面（恰好 1 个 rect part；`width = height = thickness`）。 */
export function surfaceSectionOf(
  id: string,
  name: string,
  materialId: string,
  thickness: number,
  role: SectionRole = 'concrete',
): SurfaceSection {
  return {
    id,
    name,
    family: 'surface',
    kind: 'uniform',
    parts: [
      { id: 'part-1', role, materialId, shape: 'rect', width: thickness, height: thickness },
    ],
    thickness,
  }
}

/** 体块截面（只有材料引用）。 */
export function solidSectionOf(
  id: string,
  name: string,
  materialId: string,
): SolidSection {
  return { id, name, family: 'solid', materialId }
}

/** 索截面（材料 + 面积，不存 I / J）。 */
export function cableSectionOf(
  id: string,
  name: string,
  materialId: string,
  area: number,
): CableSection {
  return { id, name, family: 'cable', materialId, area }
}

/**
 * CFST 圆管混凝土柱截面（组合）：外钢管（`role: 'tube'`）+ 核心混凝土。
 *
 * 这是 ADR-0059 P2 设计验算的标准模板：钢管外径 `outer`、壁厚 `thickness`，
 * 核心混凝土取**内径**圆（`outer − 2·thickness`），两者同形心。参考材料取
 * 混凝土（换算截面以混凝土 E 为基准，是 CFST 规范验算的常用口径）。
 */
export function cfstCircularSection(options: {
  readonly id: string
  readonly name: string
  readonly steelMaterialId: string
  readonly concreteMaterialId: string
  readonly outerDiameter: number
  readonly steelThickness: number
  readonly composite?: Omit<SectionCompositeMeta, 'type' | 'referenceMaterialId'>
}): FrameSection {
  const coreDiameter = options.outerDiameter - 2 * options.steelThickness
  if (!(coreDiameter > 0)) {
    throw new Error(
      `CFST 截面「${options.name}」的钢管壁厚 ${options.steelThickness} 不小于外径 ${options.outerDiameter} 的一半；` +
        '核心混凝土直径 ≤ 0，几何不成立。',
    )
  }
  return {
    id: options.id,
    name: options.name,
    family: 'frame',
    kind: 'composite',
    parts: [
      {
        id: 'part-1',
        role: 'tube',
        materialId: options.steelMaterialId,
        shape: 'circle-tube',
        outer: options.outerDiameter,
        thickness: options.steelThickness,
      },
      {
        id: 'part-2',
        role: 'concrete',
        materialId: options.concreteMaterialId,
        shape: 'circle',
        diameter: coreDiameter,
      },
    ],
    composite: {
      type: 'CFST',
      referenceMaterialId: options.concreteMaterialId,
      ...(options.composite ?? {}),
    },
  }
}

/**
 * SRC（型钢混凝土）矩形截面（组合）：混凝土外包（`role: 'concrete'`）+
 * 居中 H 型钢（`role: 'steel'`）+ 纵筋层（`role: 'rebar'`，可选）。
 *
 * 参考材料取**混凝土**（换算截面以混凝土 E 为基准）。三块同形心、无 offset，
 * 因此组合形心就是截面几何中心；纵筋位置按 `rebar.positions` 的截面局部坐标
 * （米，y 横向 / z 竖向）给出，由调用方决定保护层与排布。
 *
 * 与 {@link cfstCircularSection} 一样，这里只表达几何 + 材料分区；承载力 /
 * 配筋率 / 套箍等规范验算不在本层（归 P3 / norm-cn）。
 */
export function srcFrameSection(options: {
  readonly id: string
  readonly name: string
  readonly concreteMaterialId: string
  readonly steelMaterialId: string
  readonly rebarMaterialId: string
  readonly width: number
  readonly height: number
  readonly steelHeight: number
  readonly steelFlangeWidth: number
  readonly steelWebThickness: number
  readonly steelFlangeThickness: number
  /** 纵筋（rebar-layer part）；省略 = 纯型钢混凝土（无纵筋）。 */
  readonly rebar?: {
    readonly barDiameter: number
    readonly positions: readonly (readonly [number, number])[]
  }
  readonly composite?: Omit<SectionCompositeMeta, 'type' | 'referenceMaterialId'>
}): FrameSection {
  if (!(options.width > 0) || !(options.height > 0)) {
    throw new Error(`SRC 截面「${options.name}」的宽 / 高必须为正（实际 ${options.width} / ${options.height} m）。`)
  }
  const parts: SectionPart[] = [
    {
      id: 'part-1',
      role: 'concrete',
      materialId: options.concreteMaterialId,
      shape: 'rect',
      width: options.width,
      height: options.height,
    },
    {
      id: 'part-2',
      role: 'steel',
      materialId: options.steelMaterialId,
      shape: 'I',
      height: options.steelHeight,
      flangeWidth: options.steelFlangeWidth,
      webThickness: options.steelWebThickness,
      flangeThickness: options.steelFlangeThickness,
      // SRC 的钢骨按等翼缘 I（下翼缘 = 上翼缘）：v10 I part 的两个下翼缘字段必填。
      bottomFlangeWidth: options.steelFlangeWidth,
      bottomFlangeThickness: options.steelFlangeThickness,
    },
  ]
  if (options.rebar !== undefined) {
    if (options.rebar.positions.length === 0) {
      throw new Error(`SRC 截面「${options.name}」的 rebar.positions 为空：纵筋层至少要一根钢筋。`)
    }
    parts.push({
      id: 'part-3',
      role: 'rebar',
      materialId: options.rebarMaterialId,
      shape: 'rebar-layer',
      barDiameter: options.rebar.barDiameter,
      barCount: options.rebar.positions.length,
      positions: options.rebar.positions,
    })
  }
  return {
    id: options.id,
    name: options.name,
    family: 'frame',
    kind: 'composite',
    parts,
    composite: {
      type: 'SRC',
      referenceMaterialId: options.concreteMaterialId,
      ...(options.composite ?? {}),
    },
  }
}

/**
 * v7 的「形状 + 参数」→ v8 单 part 截面（**仅供导入器 / 旧夹具迁移**）。
 *
 * 映射是 ADR-0059 的 P1 表格：`rect` / `circle` / `ring` / `h` / `box`。v8 已
 * 不存在 `channel` / `tee` / `angle` / `zed` / `polygon` / `composite` 形状；
 * 遇到它们抛错，由调用方显式 warning / 跳过，**绝不静默当成矩形**。
 *
 * @throws 形状不受 v8 parts 支持、或必填尺寸缺失 / 非正时抛出。
 */
export function frameSectionFromShape(options: {
  readonly id: string
  readonly name: string
  readonly materialId: string
  readonly shape: string
  readonly params: Readonly<Record<string, number>>
  readonly role?: SectionRole
}): FrameSection {
  const { id, name, materialId, shape, params } = options
  const role = options.role ?? 'steel'
  const need = (key: string): number => {
    const value = params[key]
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw new Error(
        `截面「${name}」的形状 ${shape} 缺少有效参数 ${key}=${String(value)}（米）；` +
          'v8 的 part 几何必须为正。',
      )
    }
    return value
  }
  switch (shape) {
    case 'rect':
      return rectFrameSection(id, name, materialId, need('b'), need('h'), role)
    case 'circle':
      return circleFrameSection(id, name, materialId, need('d'), role)
    case 'ring':
      return ringFrameSection(id, name, materialId, need('d'), need('t'), role)
    case 'box':
      return boxFrameSection(id, name, materialId, need('b'), need('h'), need('t'), role)
    case 'h': {
      // v7 的 bb / tb 是下翼缘宽 / 厚；v10 的 I part 有独立的
      // bottomFlangeWidth / bottomFlangeThickness。缺省时按等翼缘（下 = 上），
      // 不再拒绝不等翼缘。
      const upperFlangeWidth = need('b')
      const upperFlangeThickness = need('tf')
      const lowerFlangeWidth = params['bb'] === undefined ? upperFlangeWidth : need('bb')
      const lowerFlangeThickness = params['tb'] === undefined ? upperFlangeThickness : need('tb')
      const height = need('h')
      const webThickness = need('tw')
      if (upperFlangeWidth < webThickness || lowerFlangeWidth < webThickness) {
        throw new Error(
          `截面「${name}」是不等翼缘 I（b=${upperFlangeWidth} / bb=${lowerFlangeWidth}、` +
            `tw=${webThickness}）；翼缘宽必须不小于腹板厚。`,
        )
      }
      if (height - upperFlangeThickness - lowerFlangeThickness <= 0) {
        throw new Error(
          `截面「${name}」的腹板净高 h − tf − tb = ` +
            `${height - upperFlangeThickness - lowerFlangeThickness} ≤ 0（翼缘厚超过截面高）。`,
        )
      }
      return iFrameSection(
        id,
        name,
        materialId,
        {
          height,
          flangeWidth: upperFlangeWidth,
          webThickness,
          flangeThickness: upperFlangeThickness,
          bottomFlangeWidth: lowerFlangeWidth,
          bottomFlangeThickness: lowerFlangeThickness,
        },
        role,
      )
    }
    case 'tee':
      return {
        id,
        name,
        family: 'frame',
        kind: 'uniform',
        parts: [
          {
            id: 'part-1',
            role,
            materialId,
            shape: 'tee',
            height: need('h'),
            flangeWidth: need('bf'),
            webThickness: need('tw'),
            flangeThickness: need('tf'),
          },
        ],
      }
    case 'channel':
      return {
        id,
        name,
        family: 'frame',
        kind: 'uniform',
        parts: [
          {
            id: 'part-1',
            role,
            materialId,
            shape: 'channel',
            height: need('h'),
            flangeWidth: need('b'),
            webThickness: need('tw'),
            flangeThickness: need('tf'),
          },
        ],
      }
    case 'angle':
      return {
        id,
        name,
        family: 'frame',
        kind: 'uniform',
        parts: [
          {
            id: 'part-1',
            role,
            materialId,
            shape: 'angle',
            legA: need('a'),
            legB: need('b'),
            thickness: need('t'),
          },
        ],
      }
    case 'zed':
      return {
        id,
        name,
        family: 'frame',
        kind: 'uniform',
        parts: [
          {
            id: 'part-1',
            role,
            materialId,
            shape: 'zed',
            height: need('h'),
            flangeWidth: need('b'),
            webThickness: need('tw'),
            flangeThickness: need('tf'),
          },
        ],
      }
    default:
      throw new Error(
        `截面形状 ${JSON.stringify(shape)} 无法用 v8 的 part 表达（可用：rect / circle / ring / box / h / tee / channel / angle / zed）；` +
          '多边形（polygon）与 v7 composite 形状需要另外的 part 组合，暂不支持。',
      )
  }
}

/* ─────────────────────── part 几何 → 形状公式 ─────────────────────── */

/** 单个 part 的自身几何（面积 / 惯性矩 / 扭转常数 / 剪切面积）与其形心。 */
export interface PartGeometry {
  readonly A: number
  readonly Iv: number
  readonly Iw: number
  readonly J: number
  readonly Asv: number
  readonly Asw: number
  readonly centroid: readonly [number, number]
}

/** 单个 part 的自身几何 + 形心（含 `offset`），直接复用 `bio-struct-model::partGeometry`。 */
export function partGeometry(part: SectionPart): PartGeometry {
  const offset = part.offset ?? [0, 0]
  const { geometry, centroid } = modelPartGeometry(part)
  return {
    ...geometry,
    centroid: [centroid[0] + offset[0], centroid[1] + offset[1]],
  }
}

/**
 * 框架截面 → 派生量（直接复用 `bio-struct-model::frameSectionGeometry`）。
 *
 * `materialById` 里缺 part / 参考材料的 E 时抛错——派生不猜 E。
 */
export function frameSectionDerived(
  section: FrameSection,
  materials: readonly StructMaterial[],
): DerivedSectionProperties {
  const resolvedById = new Map<string, ResolvedMaterial>()
  for (const material of materials) {
    resolvedById.set(material.id, resolveStructMaterial(material))
  }
  const referenceId =
    section.composite?.referenceMaterialId ?? section.parts[0]?.materialId
  const reference = referenceId === undefined ? undefined : resolvedById.get(referenceId)
  const geometry = frameSectionGeometry(section, resolvedById)
  if (reference === undefined) {
    throw new Error(`截面「${section.name}」缺少有效参考材料。`)
  }
  const eRefPa = reference.E
  return {
    A: geometry.A,
    centroid: geometry.centroidOffset ?? [0, 0],
    Iv: geometry.Iv,
    Iw: geometry.Iw,
    J: geometry.J,
    EA: geometry.A * eRefPa,
    EIv: geometry.Iv * eRefPa,
    EIw: geometry.Iw * eRefPa,
    GJ: (geometry.J * eRefPa) / (2 * (1 + (reference?.nu ?? 0.2))),
    massPerLength: geometry.massPerLength / MODEL_DENSITY_FACTOR,
    Asv: geometry.Asv,
    Asw: geometry.Asw,
  }
}

/* ─────────────────────────── 摘要（给前端） ─────────────────────────── */

/** 一条 part 的显示摘要（角色 / 材料 / 形状 / 面积）。 */
export interface SectionPartSummary {
  readonly id: string
  readonly role: SectionRole
  readonly materialId: string
  /** 材料名；材料悬空时为空串（摘要不掩盖悬空，原 id 仍给出）。 */
  readonly materialName: string
  readonly shape: string
  /** 人读的几何描述（米）。 */
  readonly label: string
  /** 自身面积（m²）；钢筋层为总钢筋面积。 */
  readonly area: number
}

/** 一条截面的显示摘要（三族共用；`derived` 只对框架截面给出）。 */
export interface SectionSummary {
  readonly id: string
  readonly name: string
  readonly family: 'frame' | 'surface' | 'solid' | 'cable'
  readonly kind: 'uniform' | 'composite'
  readonly parts: readonly SectionPartSummary[]
  /** 面截面的厚度（米）。 */
  readonly thickness?: number
  /** 组合截面元信息。 */
  readonly composite?: SectionCompositeMeta
  /** 引用的材料 id（去重、按 parts 顺序）。 */
  readonly materialIds: readonly string[]
  /** 索截面面积（m²）；只对 family='cable' 出现。 */
  readonly area?: number
  /** 框架截面的派生量（换算截面）；面 / 体块截面没有。 */
  readonly derived?: DerivedSectionProperties
}

/** 一条材料的显示摘要（工程单位：E MPa、density kN/m³、强度 MPa）。 */
export interface MaterialSummary {
  readonly id: string
  readonly name: string
  readonly kind: StructMaterialKind
  readonly grade?: string
  /** 弹性模量（MPa；存储是 kPa）。 */
  readonly E: number
  readonly nu: number
  /** 质量密度（kN/m³，与存储同口径）。 */
  readonly density: number
  /** 线膨胀系数（1/℃）。 */
  readonly alpha?: number
  /** 设计强度（MPa）。 */
  readonly design?: Readonly<Record<string, number>>
}

/** part 的几何描述（人读；单位米）。 */
function partLabel(part: SectionPart): string {
  switch (part.shape) {
    case 'rect':
      return `矩形 ${formatLength(part.width)}×${formatLength(part.height)}`
    case 'circle':
      return `圆 Φ${formatLength(part.diameter)}`
    case 'circle-tube':
      return `圆管 Φ${formatLength(part.outer)}×${formatLength(part.thickness)}`
    case 'rect-tube':
      return `方管 ${formatLength(part.outer)}×${formatLength(part.height ?? part.outer)}×${formatLength(part.thickness)}`
    case 'I':
      return `I ${formatLength(part.height)}×${formatLength(part.flangeWidth)}×${formatLength(part.webThickness)}×${formatLength(part.flangeThickness)}`
    case 'box':
      return `箱形 ${formatLength(part.width)}×${formatLength(part.height)}×${formatLength(part.wallThickness)}`
    case 'tee':
      return `T 形 ${formatLength(part.height)}×${formatLength(part.flangeWidth)}×${formatLength(part.webThickness)}×${formatLength(part.flangeThickness)}`
    case 'channel':
      return `槽钢 ${formatLength(part.height)}×${formatLength(part.flangeWidth)}×${formatLength(part.webThickness)}×${formatLength(part.flangeThickness)}`
    case 'angle':
      return `角钢 ${formatLength(part.legA)}×${formatLength(part.legB)}×${formatLength(part.thickness)}`
    case 'zed':
      return `Z 形 ${formatLength(part.height)}×${formatLength(part.flangeWidth)}×${formatLength(part.webThickness)}×${formatLength(part.flangeThickness)}`
    case 'general':
      return `通用截面 A=${Number(part.A.toPrecision(6))} m²`
    case 'rebar-layer':
      return `${String(part.barCount)}Φ${formatLength(part.barDiameter)} 钢筋层`
  }
}

/** 米 → 显示文本（去掉无意义的尾零）。 */
function formatLength(metres: number): string {
  return String(Number(metres.toFixed(6)))
}

/** 一条截面的摘要；`derived` 算不出来时不带该键（不伪造数字）。 */
export function sectionSummary(
  section: FrameSection | SurfaceSection | SolidSection | CableSection,
  materials: readonly StructMaterial[],
): SectionSummary {
  const materialById = new Map(materials.map((material) => [material.id, material] as const))
  if (section.family === 'cable') {
    return {
      id: section.id,
      name: section.name,
      family: 'cable',
      kind: 'uniform',
      parts: [],
      materialIds: [section.materialId],
      area: section.area,
    }
  }
  if (section.family === 'solid') {
    return {
      id: section.id,
      name: section.name,
      family: 'solid',
      kind: 'uniform',
      parts: [],
      materialIds: [section.materialId],
    }
  }
  const parts: SectionPartSummary[] = section.parts.map((part) => {
    const geometry = partGeometry(part)
    return {
      id: part.id,
      role: part.role,
      materialId: part.materialId,
      materialName: materialById.get(part.materialId)?.name ?? '',
      shape: part.shape,
      label: partLabel(part),
      area: geometry.A,
    }
  })
  const materialIds: string[] = []
  for (const part of section.parts) {
    if (!materialIds.includes(part.materialId)) materialIds.push(part.materialId)
  }
  const base = {
    id: section.id,
    name: section.name,
    family: section.family,
    kind: section.kind,
    parts,
    materialIds,
  }
  if (section.family === 'surface') {
    return { ...base, thickness: section.thickness }
  }
  let derived: DerivedSectionProperties | undefined
  try {
    derived = frameSectionDerived(section, materials)
  } catch {
    // 截面的材料 / 几何尚未补齐（编辑中）：摘要不带派生量，界面显示"—"。
    derived = undefined
  }
  return {
    ...base,
    ...(section.composite === undefined ? {} : { composite: section.composite }),
    ...(derived === undefined ? {} : { derived }),
  }
}

/**
 * 文档里的三族截面 + 材料 → 显示摘要。
 *
 * `/api/state` 与 `/api/struct/state` 共用这一份：工作台数据源（`/api/struct/state`）
 * 也带 `sectionSummaries`，P1-D 客户端可直接消费而不必再按零件算一遍。
 */
export function definitionSummariesOf(document: ProjectDocumentV8): {
  readonly sectionSummaries: readonly SectionSummary[]
  readonly materialSummaries: readonly MaterialSummary[]
} {
  const sections: SectionSummary[] = []
  for (const section of document.frameSections) {
    sections.push(sectionSummary(section, document.materials))
  }
  for (const section of document.surfaceSections) {
    sections.push(sectionSummary(section, document.materials))
  }
  for (const section of document.solidSections) {
    sections.push(sectionSummary(section, document.materials))
  }
  for (const section of document.cableSections ?? []) {
    sections.push(sectionSummary(section, document.materials))
  }
  return {
    sectionSummaries: sections,
    materialSummaries: document.materials.map(materialSummary),
  }
}

/** 一条材料的摘要（工程单位）。 */
export function materialSummary(material: StructMaterial): MaterialSummary {
  const design = material.design
  const designInMpa: Record<string, number> = {}
  if (design !== undefined) {
    for (const [key, value] of Object.entries(design)) {
      if (typeof value === 'number' && Number.isFinite(value)) designInMpa[key] = value / 1000
    }
  }
  return {
    id: material.id,
    name: material.name,
    kind: material.kind,
    ...(material.grade === undefined ? {} : { grade: material.grade }),
    E: material.elastic.E / 1000,
    nu: material.elastic.nu,
    density: material.elastic.density,
    ...(material.elastic.alpha === undefined ? {} : { alpha: material.elastic.alpha }),
    ...(Object.keys(designInMpa).length === 0 ? {} : { design: designInMpa }),
  }
}

/**
 * 截面引用的**参考材料名**（构件属性面板的"材料"列）。
 *
 * 组合截面用 `composite.referenceMaterialId`，均匀截面用 `parts[0]`；体块用
 * `materialId`。取不到时返回空串（界面显示 `—`），不编一个名字。
 */
export function sectionMaterialName(
  section: FrameSection | SurfaceSection | SolidSection | undefined,
  materials: readonly StructMaterial[],
): string {
  if (section === undefined) return ''
  const materialById = new Map(materials.map((material) => [material.id, material] as const))
  if (section.family === 'solid') {
    return materialById.get(section.materialId)?.name ?? ''
  }
  const referenceId =
    (section.family === 'frame' ? section.composite?.referenceMaterialId : undefined) ??
    section.parts[0]?.materialId
  return referenceId === undefined ? '' : (materialById.get(referenceId)?.name ?? '')
}

/** 构件的截面族（v8 三族）；link 没有截面族。 */
export function sectionFamilyOfMemberKind(
  kind: string,
): 'frame' | 'surface' | 'solid' | undefined {
  if (kind === 'frame') return 'frame'
  if (kind === 'surface') return 'surface'
  if (kind === 'solid') return 'solid'
  return undefined
}

/* ─────────────── 旧口径（v6 形状）→ v8：**临时互操作适配** ─────────────── */

/**
 * 依赖包（`bio-plugin-struct` / `bio-struct-from-draft`）目前仍产出 v6 口径的
 * 定义（数字 id、`shape + params`、材料 `E` 用 Pa）与构件（`materialId`）。
 * 它们迁移前，演示服务端在这条边界上做一次显式换算：
 *
 *  - 材料：`E: Pa → kPa`、`density: kg/m³ → kN/m³`、`alphaT → elastic.alpha`；
 *  - 截面：`shape + params → parts 单 part`，材料取**引用该截面的第一根构件的
 *    材料**（v7 里材料本来就在构件上）；
 *  - 构件：`materialId` 删除（材料已进 part），`sectionId` 数字 → `sec-N`；
 *    体块按材质建 `solidSections`。
 *
 * 这是**迁移期的桥**，不是可打开的文件格式：`formatVersion` 仍必须是 8，v6 / v7
 * 文件依旧显式拒绝。依赖包迁完后本段应删除（任务报告里列为剩余红点）。
 */
export interface LegacyMaterialShape {
  readonly id: number
  readonly name: string
  readonly kind: string
  readonly E: number
  readonly nu?: number
  readonly density?: number
  readonly alphaT?: number
  readonly fy?: number
  readonly hardening?: number
}

/** 旧口径框架截面（`shape + params`）。 */
export interface LegacyFrameSectionShape {
  readonly id: number
  readonly name: string
  readonly shape: string
  readonly params: Readonly<Record<string, number>>
}

/** 旧口径面截面（只有 `params.thickness`）。 */
export interface LegacySurfaceSectionShape {
  readonly id: number
  readonly name: string
  readonly params: Readonly<Record<string, number>>
}

/** 旧口径定义集合。 */
export interface LegacyDefinitions {
  readonly materials: readonly LegacyMaterialShape[]
  readonly frameSections: readonly LegacyFrameSectionShape[]
  readonly surfaceSections: readonly LegacySurfaceSectionShape[]
}

/** 旧口径构件（几何已按坐标 / joint 给出；`sectionId` / `materialId` 是数字）。 */
export interface LegacyMemberShape {
  readonly kind: string
  readonly name?: string
  readonly sectionId?: number
  readonly materialId?: number
  readonly joints?: readonly number[]
  readonly points?: readonly [number, number, number][]
  readonly corners?: readonly (readonly [number, number, number])[]
  readonly vertices?: readonly (readonly [number, number, number])[]
  readonly [key: string]: unknown
}

/** 换算结果：v8 三族截面 + 材料 + 构件。 */
export interface LegacyAdaptation {
  readonly materials: readonly StructMaterial[]
  readonly frameSections: readonly FrameSection[]
  readonly surfaceSections: readonly SurfaceSection[]
  readonly solidSections: readonly SolidSection[]
  /** 索截面（P4-A）；旧式夹具不生成索，恒为空。 */
  readonly cableSections: readonly CableSection[]
  readonly members: readonly LegacyMemberShape[]
  /** 无法换算的截面 / 构件（显式警告，不静默丢弃）。 */
  readonly warnings: readonly string[]
}

/** 旧材料 → v8 材料（`mat-<旧 id>`）。 */
function adaptLegacyMaterial(material: LegacyMaterialShape): StructMaterial {
  const kind: StructMaterialKind =
    material.kind === 'concrete' || material.kind === 'steel' || material.kind === 'rebar' ||
    material.kind === 'aluminum' || material.kind === 'timber' || material.kind === 'other'
      ? material.kind
      : 'steel'
  return materialOf({
    id: `mat-${String(material.id)}`,
    name: material.name,
    kind,
    E: material.E,
    ...(material.nu === undefined ? {} : { nu: material.nu }),
    ...(material.density === undefined ? {} : { density: material.density }),
    ...(material.alphaT === undefined ? {} : { alphaT: material.alphaT }),
    ...(material.fy === undefined ? {} : { fy: material.fy }),
  })
}

/**
 * 旧口径定义 + 构件 → v8 定义 + 构件。
 *
 * 截面材料按"引用它的第一根构件的 materialId"定；没有构件引用时退回第一条材料。
 * 形状不受 v8 part 支持（channel / tee / angle / zed / polygon / composite）时
 * 该截面**跳过并警告**，引用它的构件失去 sectionId（打开会报 `member-section-missing`，
 * 比伪造一个矩形安全）。
 */
export function adaptLegacyDefinitions(
  definitions: LegacyDefinitions,
  members: readonly LegacyMemberShape[],
): LegacyAdaptation {
  const warnings: string[] = []
  const materials = definitions.materials.map(adaptLegacyMaterial)
  const materialIdByLegacy = new Map<number, string>()
  for (const material of definitions.materials) {
    materialIdByLegacy.set(material.id, `mat-${String(material.id)}`)
  }
  const fallbackMaterialId = materials[0]?.id
  /** 截面 id → 引用它的构件材料（旧 id）。 */
  const materialHintBySection = new Map<number, number>()
  for (const member of members) {
    if (typeof member.sectionId !== 'number' || typeof member.materialId !== 'number') continue
    if (!materialHintBySection.has(member.sectionId)) {
      materialHintBySection.set(member.sectionId, member.materialId)
    }
  }
  const materialForSection = (sectionId: number): string | undefined => {
    const hint = materialHintBySection.get(sectionId)
    if (hint !== undefined) {
      const materialId = materialIdByLegacy.get(hint)
      if (materialId !== undefined) return materialId
    }
    return fallbackMaterialId
  }

  const frameSections: FrameSection[] = []
  const sectionIdByLegacy = new Map<number, string>()
  for (const section of definitions.frameSections) {
    const materialId = materialForSection(section.id)
    if (materialId === undefined) {
      warnings.push(
        `框架截面「${section.name}」没有可用的材料定义（旧文档里材料挂在构件上，而没有任何构件引用它）；已跳过。`,
      )
      continue
    }
    const role = defaultRoleOfKind(
      definitions.materials.find((material) => `mat-${String(material.id)}` === materialId)?.kind === 'concrete'
        ? 'concrete'
        : 'steel',
    )
    try {
      const adapted = frameSectionFromShape({
        id: `sec-${String(section.id)}`,
        name: section.name,
        materialId,
        shape: section.shape,
        params: section.params,
        role,
      })
      frameSections.push(adapted)
      sectionIdByLegacy.set(section.id, adapted.id)
    } catch (error) {
      warnings.push(
        `框架截面「${section.name}」无法换算成 v8 parts：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  const surfaceSections: SurfaceSection[] = []
  for (const section of definitions.surfaceSections) {
    const materialId = materialForSection(section.id)
    if (materialId === undefined) {
      warnings.push(`面截面「${section.name}」没有可用的材料定义；已跳过。`)
      continue
    }
    const thickness = section.params['thickness']
    if (typeof thickness !== 'number' || !Number.isFinite(thickness) || thickness <= 0) {
      warnings.push(`面截面「${section.name}」缺少正的 thickness；已跳过。`)
      continue
    }
    const adapted = surfaceSectionOf(
      `sec-${String(section.id)}`,
      section.name,
      materialId,
      thickness,
    )
    surfaceSections.push(adapted)
    sectionIdByLegacy.set(section.id, adapted.id)
  }

  const solidSections: SolidSection[] = []
  const solidSectionIdByMaterial = new Map<number, string>()
  for (const member of members) {
    if (member.kind !== 'solid' || typeof member.materialId !== 'number') continue
    const materialId = materialIdByLegacy.get(member.materialId)
    if (materialId === undefined) continue
    if (solidSectionIdByMaterial.has(member.materialId)) continue
    const section = solidSectionOf(
      `sec-${String(member.materialId)}`,
      `体块 ${materialId}`,
      materialId,
    )
    solidSections.push(section)
    solidSectionIdByMaterial.set(member.materialId, section.id)
  }

  const adaptedMembers: LegacyMemberShape[] = []
  for (const member of members) {
    const next: Record<string, unknown> = { ...member }
    delete next['materialId']
    if (typeof member.sectionId === 'number') {
      const sectionId = sectionIdByLegacy.get(member.sectionId)
      if (sectionId === undefined) {
        delete next['sectionId']
        warnings.push(`构件「${String(member.name ?? member.kind)}」引用的截面 ${String(member.sectionId)} 未能换算；已清空 sectionId。`)
      } else {
        next['sectionId'] = sectionId
      }
    } else if (member.kind === 'solid' && typeof member.materialId === 'number') {
      const sectionId = solidSectionIdByMaterial.get(member.materialId)
      if (sectionId !== undefined) next['sectionId'] = sectionId
    }
    // 变截面的桩号也引用（数字）截面 id：同样要换成 `sec-N`，否则 v8 校验会
    // 把整根构件判成 `member-taper-station-section-invalid`。
    const taper = next['taper']
    if (isRecord(taper) && Array.isArray(taper['stations'])) {
      next['taper'] = {
        ...taper,
        stations: taper['stations'].map((station: unknown) => {
          if (!isRecord(station) || typeof station['sectionId'] !== 'number') return station
          const mapped = sectionIdByLegacy.get(station['sectionId'])
          if (mapped === undefined) return station
          return { ...station, sectionId: mapped }
        }),
      }
    }
    adaptedMembers.push(next as LegacyMemberShape)
  }

  return {
    materials,
    frameSections,
    surfaceSections,
    solidSections,
    cableSections: [],
    members: adaptedMembers,
    warnings,
  }
}
