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
 * `bio-struct-model` 的 `section-props.ts` 是派生量的唯一权威，但 P1-B 尚未把它
 * 导出到包主出口。示例需要"给界面看的截面对拍数字"（`/api/state` 的截面摘要、
 * 导出器的截面特性），所以这里按同一套公式（同一份内置形状注册表 +
 * 平行轴定理 + 换算截面法）实现 {@link frameSectionDerived}，并在注释里钉住
 * "与 section-props 同式"。接口导出后这里应改为直接调用，删除本地公式。
 */

import { createBuiltinSectionShapeRegistry } from '@building-in-one/bio-struct-analysis'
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

/** 普通对象守卫（旧口径输入来自插件，运行时不可信）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 1 kPa = 1000 Pa（v8 的 E 用 kPa）。 */
export const PA_PER_KPA = 1000

/** kg/m³ → kN/m³ 的换算因子（与 `bio-struct-model` 的 `DENSITY_KN_PER_M3_TO_KG_PER_M3` 互逆）。 */
export const DENSITY_KN_PER_M3_TO_KG_PER_M3 = 1000 / 9.80665

/** Pa → kPa。 */
export function paToKPa(pascal: number): number {
  return pascal / PA_PER_KPA
}

/** kg/m³ → kN/m³（v8 的 density 用 kN/m³）。 */
export function kgPerM3ToKnPerM3(kilogramPerCubicMetre: number): number {
  return (kilogramPerCubicMetre * 9.80665) / 1000
}

/** 内置形状注册表：part 几何公式与派生层同一份实现。 */
const SECTION_SHAPES = createBuiltinSectionShapeRegistry()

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
    input.fcu === undefined
      ? {}
      : {
          design: {
            ...(input.fc === undefined ? {} : { fc: paToKPa(input.fc) }),
            ...(input.ft === undefined ? {} : { ft: paToKPa(input.ft) }),
            ...(input.fy === undefined ? {} : { fy: paToKPa(input.fy) }),
            ...(input.fu === undefined ? {} : { fu: paToKPa(input.fu) }),
            ...(input.fcu === undefined ? {} : { fcu: paToKPa(input.fcu) }),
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

/** 等翼缘 I 形框架截面（uniform 单 part）。 */
export function iFrameSection(
  id: string,
  name: string,
  materialId: string,
  dimensions: {
    readonly height: number
    readonly flangeWidth: number
    readonly webThickness: number
    readonly flangeThickness: number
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
      // v8 的 I part 只有一档翼缘宽 / 厚（上下翼缘对称）。v7 的 bb / tb 是
      // "下翼缘更宽 / 更厚"的旋钮，part 里没有对应字段——**显式拒绝**，绝不
      // 静默丢掉不等翼缘信息（"看起来导进去了、实际刚度是另一根梁"最危险）。
      const upperFlangeWidth = need('b')
      const upperFlangeThickness = need('tf')
      const lowerFlangeWidth = params['bb'] ?? upperFlangeWidth
      const lowerFlangeThickness = params['tb'] ?? upperFlangeThickness
      if (
        Math.abs(lowerFlangeWidth - upperFlangeWidth) > 1e-9 ||
        Math.abs(lowerFlangeThickness - upperFlangeThickness) > 1e-9
      ) {
        throw new Error(
          `截面「${name}」是不等翼缘 H（b=${upperFlangeWidth} / bb=${lowerFlangeWidth}、` +
            `tf=${upperFlangeThickness} / tb=${lowerFlangeThickness}）；` +
            'v8 的 I part 只表达等翼缘（上下同宽同厚），无法保真换算。' +
            '请改建成等翼缘 H，或直接用 SD / 等效特性表达。',
        )
      }
      return iFrameSection(
        id,
        name,
        materialId,
        {
          height: need('h'),
          flangeWidth: upperFlangeWidth,
          webThickness: need('tw'),
          flangeThickness: upperFlangeThickness,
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

/**
 * part → 内置形状公式的 `kind + params`（与 `bio-struct-model/src/section-props.ts`
 * 的 `partShapeParams` 逐项一致）。`rebar-layer` 没有对应形状，返回 `undefined`。
 */
export function partShapeParams(part: SectionPart):
  | { readonly shape: string; readonly params: Readonly<Record<string, number>> }
  | undefined {
  switch (part.shape) {
    case 'rect':
      return { shape: 'rect', params: { b: part.width, h: part.height } }
    case 'circle':
      return { shape: 'circle', params: { d: part.diameter } }
    case 'circle-tube':
      return { shape: 'ring', params: { d: part.outer, t: part.thickness } }
    case 'rect-tube':
      return {
        shape: 'box',
        params: { b: part.outer, h: part.height ?? part.outer, t: part.thickness },
      }
    case 'I':
      return {
        shape: 'h',
        params: {
          h: part.height,
          b: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
        },
      }
    case 'box':
      return { shape: 'box', params: { b: part.width, h: part.height, t: part.wallThickness } }
    case 'tee':
      return {
        shape: 'tee',
        params: {
          h: part.height,
          bf: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
        },
      }
    case 'channel':
      return {
        shape: 'channel',
        params: {
          h: part.height,
          b: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
        },
      }
    case 'angle':
      return { shape: 'angle', params: { a: part.legA, b: part.legB, t: part.thickness } }
    case 'zed':
      return {
        shape: 'zed',
        params: {
          h: part.height,
          b: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
        },
      }
    case 'rebar-layer':
      return undefined
  }
}

/** 单个 part 的自身几何（面积 / 惯性矩 / 扭转常数 / 剪切面积）与其形心。 */
export interface PartGeometry {
  readonly A: number
  readonly Iu: number
  readonly Iv: number
  readonly J: number
  readonly Asu: number
  readonly Asv: number
  readonly centroid: readonly [number, number]
}

/** `rebar-layer` 的几何：钢筋面积 / 平行轴惯性矩（与 section-props 同式）。 */
function rebarLayerGeometry(part: Extract<SectionPart, { readonly shape: 'rebar-layer' }>): PartGeometry {
  const barArea = (Math.PI * part.barDiameter ** 2) / 4
  const A = barArea * part.barCount
  if (!(A > 0)) return { A: 0, Iu: 0, Iv: 0, J: 0, Asu: 0, Asv: 0, centroid: [0, 0] }
  let sy = 0
  let sz = 0
  for (const position of part.positions) {
    sy += position[0]
    sz += position[1]
  }
  const yBar = sy / part.barCount
  const zBar = sz / part.barCount
  const ownI = (Math.PI * part.barDiameter ** 4) / 64
  const ownJ = (Math.PI * part.barDiameter ** 4) / 32
  let Iu = 0
  let Iv = 0
  let J = 0
  for (const position of part.positions) {
    const dy = position[0] - yBar
    const dz = position[1] - zBar
    Iu += ownI + barArea * dz ** 2
    Iv += ownI + barArea * dy ** 2
    J += ownJ + barArea * (dy ** 2 + dz ** 2)
  }
  return { A, Iu, Iv, J, Asu: A, Asv: A, centroid: [yBar, zBar] }
}

/** 单个 part 的自身几何 + 形心（含 `offset`）。 */
export function partGeometry(part: SectionPart): PartGeometry {
  const offset = part.offset ?? [0, 0]
  if (part.shape === 'rebar-layer') {
    const geometry = rebarLayerGeometry(part)
    return {
      ...geometry,
      centroid: [geometry.centroid[0] + offset[0], geometry.centroid[1] + offset[1]],
    }
  }
  const mapped = partShapeParams(part)
  if (mapped === undefined) {
    throw new Error(`part ${part.id} 的 shape 无法映射到内置形状公式。`)
  }
  const spec = SECTION_SHAPES.get(mapped.shape)
  if (spec === undefined) {
    throw new Error(`part ${part.id} 的形状 ${mapped.shape} 没有内置公式。`)
  }
  const computed = spec.compute(mapped.params)
  const centroid = computed.centroidOffset ?? [0, 0]
  return {
    A: computed.A,
    Iu: computed.Iu,
    Iv: computed.Iv,
    J: computed.J,
    Asu: computed.Asu ?? (5 / 6) * computed.A,
    Asv: computed.Asv ?? (5 / 6) * computed.A,
    centroid: [centroid[0] + offset[0], centroid[1] + offset[1]],
  }
}

/**
 * 框架截面 → 派生量（**换算截面法**，与 `bio-struct-model` 的
 * `frameSectionGeometry` 同一套公式；见文件头「派生量」）。
 *
 * `materialById` 里缺 part / 参考材料的 E 时抛错——派生不猜 E。
 */
export function frameSectionDerived(
  section: FrameSection,
  materials: readonly StructMaterial[],
): DerivedSectionProperties {
  const materialById = new Map(materials.map((material) => [material.id, material] as const))
  const referenceId =
    section.composite?.referenceMaterialId ?? section.parts[0]?.materialId
  if (referenceId === undefined) {
    throw new Error(`截面「${section.name}」没有 parts，无法派生截面特性。`)
  }
  const reference = materialById.get(referenceId)
  if (reference === undefined) {
    throw new Error(`截面「${section.name}」的参考材料 ${JSON.stringify(referenceId)} 不存在。`)
  }
  const eRef = reference.elastic.E
  if (!(Number.isFinite(eRef) && eRef > 0)) {
    throw new Error(`截面「${section.name}」的参考材料 E 非法（${String(eRef)} kPa）。`)
  }

  let sumNA = 0
  let sumNAy = 0
  let sumNAz = 0
  let sumNIu = 0
  let sumNIv = 0
  let sumNJ = 0
  let sumNAsu = 0
  let sumNAsv = 0
  let mass = 0
  for (const part of section.parts) {
    const material = materialById.get(part.materialId)
    if (material === undefined) {
      throw new Error(
        `截面「${section.name}」的 part ${part.id} 引用了不存在的材料 ${JSON.stringify(part.materialId)}。`,
      )
    }
    const n = material.elastic.E / eRef
    const geometry = partGeometry(part)
    const [y, z] = geometry.centroid
    sumNA += n * geometry.A
    sumNAy += n * geometry.A * y
    sumNAz += n * geometry.A * z
    sumNIu += n * geometry.Iu + n * geometry.A * z ** 2
    sumNIv += n * geometry.Iv + n * geometry.A * y ** 2
    sumNJ += n * geometry.J
    sumNAsu += n * geometry.Asu
    sumNAsv += n * geometry.Asv
    mass += material.elastic.density * geometry.A
  }
  if (!(sumNA > 0)) {
    throw new Error(`截面「${section.name}」的 parts 换算后面积为 0。`)
  }
  const yBar = sumNAy / sumNA
  const zBar = sumNAz / sumNA
  return {
    A: sumNA,
    centroid: [yBar, zBar],
    // 约定与 v6 / section-shapes 一致：Iy = ∫z²dA（绕 y 轴、对应高度方向）、
    // Iz = ∫y²dA。`sumNIu` 是 ∫z²dA 的换算值（section-props 的 u 轴），
    // `sumNIv` 是 ∫y²dA——名字不同但几何轴相同，这里换算回 Iy / Iz。
    Iy: sumNIu - sumNA * zBar ** 2,
    Iz: sumNIv - sumNA * yBar ** 2,
    J: sumNJ,
    EA: sumNA * eRef * 1000,
    EIy: (sumNIu - sumNA * zBar ** 2) * eRef * 1000,
    EIz: (sumNIv - sumNA * yBar ** 2) * eRef * 1000,
    GJ: sumNJ * (eRef * 1000) / (2 * (1 + (reference.elastic.nu ?? 0.2))),
    // 文档口径：density [kN/m³] × A [m²] = kN/m（**重量**线密度）。
    // `DerivedSectionProperties.massPerLength` 的契约就是 kN/m（与工作台
    // section-summary 的客户端实现同口径）。**不要**在这里按 kg/m 再换算一次：
    // v8 的 density 是重度，`mass` 已经是 kN/m；乘 1000/9.80665 得 kg/m，
    // 但把它写进这个字段会让同一字段在两处表示不同的物理量。
    massPerLength: mass,
    // 剪切面积：Asy 对应沿 y 方向剪切（弱向），Asz 沿 z（强向）；
    // section-props 的 Asu 是“绕 u 轴”的剪切面积（= 沿 v/z 方向），
    // 因此这里 Asz ← Asu、Asy ← Asv。
    Asy: sumNAsv,
    Asz: sumNAsu,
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
    material.kind === 'aluminum' || material.kind === 'other'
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
