import {
  CABLE_ELEMENT_TYPE,
  DISPLACEMENT_COMPONENT_KEYS,
  FRAME3D_COROTATIONAL_ELEMENT_TYPE,
  FRAME3D_ELEMENT_TYPE,
  FRAME3D_LOAD_COMPONENTS,
  FRAME3D_PLASTIC_ELEMENT_TYPE,
  GRAVITY_VECTOR,
  HEX8_ELEMENT_TYPE,
  HEX8_J2_ELEMENT_TYPE,
  HEX8_TL_ELEMENT_TYPE,
  LINK_ELEMENT_TYPE,
  LINK_DOFS,
  LINK_PROPERTY_TYPES,
  LOAD_DIRECTIONS,
  LOCAL_AXES_TOLERANCE,
  MAX_TIME_SERIES_POINTS,
  MEMBER_SEGMENTS_MAX,
  MEMBER_SEGMENTS_MIN,
  NOT_IMPLEMENTED_PATTERN_KINDS,
  MEMBRANE3_COROTATIONAL_ELEMENT_TYPE,
  MEMBRANE3_ELEMENT_TYPE,
  MEMBRANE4_COROTATIONAL_ELEMENT_TYPE,
  MEMBRANE4_ELEMENT_TYPE,
  PLATE3_COROTATIONAL_ELEMENT_TYPE,
  PLATE3_ELEMENT_TYPE,
  PLATE4_COROTATIONAL_ELEMENT_TYPE,
  PLATE4_ELEMENT_TYPE,
  SHELL3_ELEMENT_TYPE,
  SHELL3_COROTATIONAL_ELEMENT_TYPE,
  SHELL4_COROTATIONAL_ELEMENT_TYPE,
  SHELL4_ELEMENT_TYPE,
  SHELL4_LOAD_COMPONENTS,
  SHELL4_MEMBRANE_Q1_COMPONENT,
  SHELL4_MEMBRANE_Q2_COMPONENT,
  SHELL4_PRESSURE_COMPONENT,
  SOLID_VERTEX_COUNTS,
  TET4_ELEMENT_TYPE,
  SUPPORT_PRESETS,
  supportPresetFixed,
  TAPER_DEFAULT_SEGMENTS,
  TAPER_MAX_SEGMENTS,
  TAPER_MIN_SEGMENTS,
  TAPER_STATION_MAX,
  TAPER_TOTAL_SEGMENTS_MAX,
  TRUSS_COROTATIONAL_ELEMENT_TYPE,
  TENSION_MEMBRANE4_ELEMENT_TYPE,
  TENSION_MEMBRANE_SURFACE_BEHAVIOR,
  caseAnalysisType,
  describeSurfacePlanarity,
  inspectSurface,
  areaAxes,
  frameAxes,
  groupMembershipOf,
  hashStagedAnalysis,
  isCaseType,
  isCombinationCategory,
  isCombinationKind,
  isCombinationResponseSpectrumRule,
  isGroundMotionDof,
  isCableKind,
  isCableElementType,
  isFrameKind,
  isCorotationalPlateMembraneElementType,
  isPlateElementType,
  isMembraneElementType,
  isPlateMembraneElementType,
  isInitialStrain2DElementType,
  isSurfaceElementType,
  isSolidElementType,
  isAnySolidElementType,
  isHex8TlElementType,
  isSolidKind,
  isFrameSection,
  isSurfaceSection,
  isSolidSection,
  isCableSection,
  isSurfaceBehavior,
  isSurfaceKind,
  isLocalAxesShape,
  isTaperKind,
  defaultRigidLinkDofs,
  memberAnchorKindAt,
  rigidLinkDofList,
  isTimeSeriesKind,
  indexTimeFunctionsByName,
  massSourceLoadIssue,
  normalizeTimeFunctionWaveform,
  memberAnchorPoints,
  nodeKey,
  parseReleaseEnd,
  releaseMechanismIssues,
  resolveCaseSpectrumSpec,
  solidFaceCountOf,
  solidElementTypeForVertexCount,
  solidVolumeIssue,
  surfaceCornerCount,
  SURFACE_SOLVER_PLANARITY_TOLERANCE,
  surfacePlanarity,
  surfacePlanarityExceedsSolverTolerance,
  STANDARD_GRAVITY,
  validateProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import { computeU2fFaceLoad } from '@building-in-one/bio-load-transfer-u2f'
import type { U2fPoint3 } from '@building-in-one/bio-load-transfer-u2f'
import type {
  AnalysisCase,
  AnalysisElement,
  AnalysisModel,
  AnalysisNode,
  AnalysisMpc,
  DocumentIssue,
  AnalysisType,
  CaseMassSource,
  CaseLoadRef,
  CaseType,
  DocumentLoadCase,
  DocumentLoadCombination,
  DocumentMember,
  DocumentMemberV8,
  DocumentLink,
  DocumentRigidLink,
  DocumentRigidLinkV7,
  DisplacementLoad,
  DisplacementLoadV7,
  ElementFacePressure,
  ElementInitialStrain,
  ElementInitialStrain2D,
  ElementLoad,
  ElementReleases,
  ElementTemperature,
  EquivalentNodalLoad,
  FrameAxes,
  GroundMotionLoad,
  Group,
  Joint,
  JointSupport,
  LineLoad,
  Load,
  LoadCase,
  LoadEntry,
  LoadPattern,
  LoadPatternV7,
  LoadV7,
  LocalAxes,
  LinkDirectionalProps,
  LinkLocalAxes,
  LinkPropertyDef,
  MassSourceDef,
  ResponseSpectrumDef,
  MemberEnd,
  NodalLoad,
  NodalLoadV7,
  NodalLoadComponents,
  NodeLocalAxes,
  NonlinearityMode,
  NotImplementedPatternKind,
  FacePressureLoad,
  StrainLoad,
  SurfaceStrainLoad,
  PrescribedDisplacement,
  Point3,
  ProjectDocumentV8,
  ReleaseDof,
  SurfaceBehavior,
  Restraint,
  FrameSection,
  SurfaceSection,
  SolidSection,
  CableSection,
  SixDof,
  StructMaterial,
  Support,
  SolidElementTypeId,
  SupportPreset,
  SurfaceLoad,
  TaperKind,
  TemperatureLoad,
  TimeFunction,
  TimeFunctionWaveform,
  TimeHistoryPatternLoad,
  GroundMotionFunctionRef,
  TimeSeriesLoad,
  TimeSeriesPoint,
} from '@building-in-one/bio-struct-analysis'

import {
  equivalentDensity,
  frameSectionGeometry,
  frameSectionHeight,
  isCompositeSection,
  resolveStructMaterial,
} from './section-props.ts'
import type { ResolvedMaterial, SectionGeometryProps } from './section-props.ts'
import type { MemberKind, StructMember, StructModel } from './model.ts'

/**
 * 派生入口接受的模型形状。
 *
 * 结构上就是 {@link StructModel}。Link 是文档层实体：v7 文档里它并入
 * `members[kind:'link']`，而 v6 派生入口（{@link deriveAnalysisModel} 仍接受
 * `StructModel`）按 `links` 读连接，所以 `links` 声明在 `model.ts` 的
 * {@link StructModel} 上；`StructModelStore` 的 v7 派生直接读 `members`。
 *
 * 完整的 `ProjectDocument` 结构上满足本类型；没有 `links` 的旧文档与既有测试的
 * 最小模型也照常派生（缺省 = 没有 Link，派生结果与引入 Link 之前逐位一致）。
 */
export type DerivationSource = StructModel

/**
 * 派生规则：工程模型 → 分析模型 IR 的映射。
 *
 * 派生**不是**机械映射，而是工程判断：
 * 一根深梁该用 frame 还是 shell、结点该合并还是分开、
 * 网格怎么划——这些都有多种合理选择，平台不替工程师默认一种。
 *
 * 因此规则：
 *  - **可替换**（换一套规则就换一种离散化策略）；
 *  - **带指纹**（`fingerprint`），规则变了结果就过期，写进 provenance；
 *  - **不成立时显式失败**（不静默降级到别的单元类型）。
 */
export interface DerivationRules {
  /**
   * 构件种类 → 分析单元类型。
   *
   * `analysisType` 是**本次派生声明的分析类型**（文档没写时缺省 `'linear'`）。
   * 它必须参与选型：同一根梁在线性静力与几何非线性静力下是不同的单元类型
   * （`frame3d` vs `frame3d-corotational`）。忽略它会让 nonlinear-static 的文档
   * 静默派生出线性单元——非线性分析"算完了"、实际没有几何非线性，是最危险的一类静默降级。
   *
   * 自定义规则可以忽略该参数（只按构件种类选型），但那样就等于声明
   * "我的规则不支持按分析类型切换单元"，非线性文档需要换用支持它的规则。
   *
   * `nonlinearity`（P5.2b）是本次派生的**非线性类型**：缺省 `'geometric'`。
   * 它只在 `analysisType` 是 `nonlinear-static` / `arc-length` 时有意义——
   * 体块据此在 `hex8-tl`（几何）与 `hex8-j2`（材料）之间选型。忽略它会让
   * 材料非线性文档派生出几何非线性单元，结果看起来正常却算了另一种物理。
   */
  readonly elementTypeFor: (
    member: StructMember,
    analysisType: AnalysisType,
    nonlinearity?: NonlinearityMode,
  ) => string
  /**
   * 单元属性构造（截面尺寸、方向等）。
   *
   * 截面与材料已由派生**解析成定义对象**再传进来：规则不需要、也拿不到
   * 构件上的字面量（ADR-0017 §六把字面量改成了引用）。
   */
  readonly propsFor: (
    member: StructMember,
    definitions: ResolvedDefinitions,
  ) => Readonly<Record<string, unknown>>
  /** 结点合并容差（米）：坐标相差在容差内的点视为同一结点。 */
  readonly nodeTolerance: number
  /**
   * 每结点自由度数（1–6），缺省 6。
   *
   * 6 = 三维刚架（3 平动 + 3 转动，`frame3d`）；3 = 只含平动的桁架。
   * 结点荷载的分量按自由度序号映射（`fx/fy/fz/mx/my/mz` → `0..5`）：
   * **超出 `dofs` 的非零分量会显式失败**，不做"悄悄丢掉"的截断——少施加一个
   * 转动荷载的结果会看起来正常却偏小。
   */
  readonly dofs?: number
  /** 规则指纹。 */
  readonly fingerprint: string
}

/** 派生解析出的定义；规则与属性构造都从它取值，而不是从构件上的原始字段猜。 */
export interface ResolvedDefinitions {
  /**
   * 构件引用的截面。
   *
   * **体块（solid）没有 `section`**：三维实体的刚度只由材料 `E/ν` 与 `vertices`
   * 几何决定，没有"截面特性"可解释。把它做成可选而不是伪造一个空截面，
   * 是为了让自定义 `propsFor` 在体块分支里必须显式处理"没有截面"这件事——
   * 读 `definitions.section.name` 会在体块上崩，而不是静默拿到一个假截面。
   */
  readonly section?: FrameSection | SurfaceSection | SolidSection | CableSection
  /** 构件引用截面解析出的**参考材料**（SI 视图：E Pa、density kg/m³）。 */
  readonly material: ResolvedMaterial
  /**
   * 文档里的材料表（id → {@link ResolvedMaterial}）。
   *
   * 组合截面的分区各自引用一种材料，换算截面按 `n_i = E_i / E_ref` 折算；
   * `material` 是**参考材料**（`composite.referenceMaterialId ?? parts[0].materialId`），
   * `materials` 用来查各分区的 E。
   */
  readonly materials: ReadonlyMap<string, ResolvedMaterial>
  /**
   * 已算好的截面特性（仅变截面细分给出）。
   *
   * 变截面段中点截面可能是"两端截面的插值"，不一定是文档里的某一条
   * `FrameSection`；派生已按插值算好 A/Iu/Iv/J，这里直接带过来，避免
   * `propsFor` 再按一条不存在的截面定义重算。缺省 = 由 `section` 现算。
   */
  readonly sectionGeometry?: SectionGeometryProps
  /**
   * 本次派生的**分析类型**（文档没写时缺省 `'linear'`）。
   *
   * `propsFor` 需要它才能与 `elementTypeFor` **成对**：塑性铰只在
   * `nonlinear-static` 下写进 `props.plastic`。若不看分析类型就写，
   * 线性文档的 `frame3d` 会带着一个没有任何单元解释的 `plastic` 对象——
   * 既不改变结果，又白白改变 `inputHash`（旧结果被无谓地判成过期）。
   */
  readonly analysisType: AnalysisType
  /**
   * 本次派生的**非线性类型**（P5.2b）：缺省 `'geometric'`。
   *
   * 与 {@link analysisType} 一样，`propsFor` 需要它与 `elementTypeFor` **成对**：
   * 材料非线性时体块派生 `hex8-j2`，props 必须带 `fy` / `hardening`；几何非线性
   * 时体块是 `hex8-tl`，多写这两个键会白白改变 `inputHash` 并把旧结果判成过期。
   */
  readonly nonlinearity: NonlinearityMode
}

/** 分析模型结点自由度：frame3d 为 3 平动 + 3 转动。 */
const FRAME3D_DOFS = 6

/** 普通对象守卫：外部文档的 `params` / `properties` 可能是 `null` 甚至标量。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 安全地写出未知值，供错误消息使用（不依赖可能抛错的 ToPrimitive）。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'string') return JSON.stringify(value)
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON。
  }
  return `<${typeof value}>`
}

/** 顶层集合守卫：`members: null` 这类输入要报"哪个字段坏了"，而不是原生 TypeError。 */
function requireCollection<T>(value: unknown, path: string): readonly T[] {
  if (!Array.isArray(value)) {
    throw new Error(
      `document-malformed: 文档字段 ${path} 必须是数组（实际 ${describeValue(value)}）；` +
        '无法派生，请先修正文档结构。',
    )
  }
  return value as readonly T[]
}

/** 三维点守卫：3 个有限数值（米）。 */
function isPoint3(value: unknown): value is Point3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

/**
 * 构件的控制点（v8 构造输入里 `points` 是可选字段：solid 可以只给 vertices）。
 *
 * 几何 / 导荷 / 长度计算都要求它有值；缺失时显式失败而不是让 `undefined[0]`
 * 抛原生 TypeError。
 */
function memberPointsOrThrow(member: StructMember): readonly Point3[] {
  const points = member.points
  if (!Array.isArray(points) || points.length === 0) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）缺少控制点 points：坐标形状构造输入必须给出几何；` +
        '体块请给 vertices，面请给 corners，框架请给 points。',
    )
  }
  return points
}

/**
 * 一个构件的控制点校验。
 *
 *  - 每点必须是 3 个有限数值：`NaN` 会一路污染刚度矩阵，必须在这里挡住；
 *  - 默认规则产出的两结点杆单元（`frame3d` 与共旋 `frame3d-corotational`）**恰好两个结点**：
 *    3/4 个控制点会被切成 3/4 结点，IR 校验发现不了，到求解器才拒绝——错误离原因太远；
 *  - `shell4` 的 `points` 是**两个对角角点**（壳的 4 个结点在 `corners` 上，
 *    见 {@link surfaceCorners}）：多于/少于两个都意味着"用户以为 points 就是壳结点"，
 *    必须显式说清。
 */
function assertPoints(member: StructMember, type: string): void {
  const points = memberAnchorPoints(member)
  if (points === undefined) {
    if (isSolidKind(member.kind)) {
      // 体块的 points 可省略，但缺 vertices 时 `solidTypeFor` 已先报
      // member-vertices-required；走到这里说明 vertices 也不是合法数组。
      throw new Error(
        `构件 ${member.id}（solid）没有可用的控制点（points 可省略，但必须给出合法的 vertices）；` +
          '请先修正体块几何。',
      )
    }
    throw new Error(
      `构件 ${member.id}（${member.kind}）的 points 必须是数组（实际 ${describeValue(member.points)}）；` +
        '请先修正控制点。',
    )
  }
  if (points.length < 2) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）至少需要两个控制点，实际 ${points.length}`,
    )
  }
  if (
    (type === 'frame3d' || type === FRAME3D_COROTATIONAL_ELEMENT_TYPE.id) &&
    points.length !== 2
  ) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）派生为 ${type} 需要恰好 2 个控制点，实际 ${points.length}；` +
        '多控制点请拆成多根构件，或改用能表达多结点的单元类型（自定义 DerivationRules.elementTypeFor）。',
    )
  }
  if (isSurfaceElementType(type) && points.length !== 2) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）派生为 ${type} 时 points 表示两个**锚点角点**，必须恰好 2 个，` +
        `实际 ${points.length}；面单元（三角壳 / 壳 / 纯板 / 纯膜）的 3/4 个结点请写在 corners 上` +
        '（沿周边顺序），不要把它们塞进 points——那会让"构件端点"锚点与单元结点各说各话。',
    )
  }
  for (const [index, point] of points.entries()) {
    if (!isPoint3(point)) {
      throw new Error(
        `构件 ${member.id}（${member.kind}）的第 ${index + 1} 个控制点必须是 3 个有限数值（米），` +
          `实际 ${describeValue(point)}；NaN / Infinity 会污染整张刚度矩阵。`,
      )
    }
  }
}

/** 6 个刚度必须是有限非负数（`k = 0` 合法，表示该分量不连接）。 */
function isLinkStiffness(value: unknown): value is SixDof {
  return (
    Array.isArray(value) &&
    value.length === 6 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component) && component >= 0)
  )
}

/** v10 Link 属性类型集合；`linear` / `coupled-linear` 之外都是非线性本构。 */
const LINK_PROPERTY_TYPE_SET: ReadonlySet<string> = new Set(LINK_PROPERTY_TYPES)
const NONLINEAR_LINK_PROPERTY_TYPES: ReadonlySet<string> = new Set(
  LINK_PROPERTY_TYPES.filter((type) => type !== 'linear' && type !== 'coupled-linear'),
)

/** Link 显式局部轴校验（与文档校验器同一判据，派生不依赖它先跑）。 */
function assertLinkLocalAxes(raw: unknown, label: string): void {
  if (raw === undefined) return
  if (!isRecord(raw)) {
    throw new Error(
      `member-link-axes-invalid: ${label} 必须是 { x: [x,y,z], y: [x,y,z] } 对象` +
        `（实际 ${describeValue(raw)}）；无法确定局部轴。`,
    )
  }
  const x: unknown = raw['x']
  const y: unknown = raw['y']
  if (!isPoint3(x) || !isPoint3(y)) {
    throw new Error(
      `member-link-axes-invalid: ${label} 的 x / y 必须是 3 个有限数（方向向量）；` +
        `实际 x=${describeValue(x)}、y=${describeValue(y)}。`,
    )
  }
  const normX = Math.hypot(x[0], x[1], x[2])
  const normY = Math.hypot(y[0], y[1], y[2])
  if (!(normX > 0) || !(normY > 0)) {
    throw new Error(
      `member-link-axes-invalid: ${label} 的 x / y 必须是非零方向向量；` +
        `实际 |x|=${formatNumber(normX)}、|y|=${formatNumber(normY)}。`,
    )
  }
  const crossNorm = Math.hypot(
    x[1] * y[2] - x[2] * y[1],
    x[2] * y[0] - x[0] * y[2],
    x[0] * y[1] - x[1] * y[0],
  )
  if (!(crossNorm > LOCAL_AXES_TOLERANCE * normX * normY)) {
    throw new Error(
      `member-link-axes-invalid: ${label} 的 x 与 y 平行（无法确定局部 z = x×y 的方向）；` +
        '请给出两个不共线的方向向量。',
    )
  }
}

/** Link 显式局部轴 → 右手正交归一 3×3（行 = 局部 x/y/z）。 */
function linkAxesFrame(axes: LinkLocalAxes): readonly (readonly [number, number, number])[] {
  const x = axes.x
  const y = axes.y
  const normX = Math.hypot(x[0], x[1], x[2])
  const ax: [number, number, number] = [x[0] / normX, x[1] / normX, x[2] / normX]
  const projection = y[0] * ax[0] + y[1] * ax[1] + y[2] * ax[2]
  const orthY: [number, number, number] = [
    y[0] - projection * ax[0],
    y[1] - projection * ax[1],
    y[2] - projection * ax[2],
  ]
  const normY = Math.hypot(orthY[0], orthY[1], orthY[2])
  const ay: [number, number, number] = [orthY[0] / normY, orthY[1] / normY, orthY[2] / normY]
  const az: [number, number, number] = [
    ax[1] * ay[2] - ax[2] * ay[1],
    ax[2] * ay[0] - ax[0] * ay[2],
    ax[0] * ay[1] - ax[1] * ay[0],
  ]
  return [ax, ay, az]
}

/** 6×6 行主序矩阵校验（长度 / 有限 / 对称；与文档校验器同口径）。 */
function assertLinkMatrixValue(raw: unknown, label: string): void {
  if (!Array.isArray(raw) || raw.length !== 36) {
    throw new Error(
      `link-property-matrix-invalid: ${label} 必须是 6×6 行主序的 36 个数（实际 ${describeValue(raw)}）。`,
    )
  }
  if (!raw.every((value) => isFiniteNumber(value))) {
    throw new Error(
      `link-property-matrix-nonfinite: ${label} 含非有限数；NaN / Infinity 会污染整体刚度。`,
    )
  }
  const matrix = raw as readonly number[]
  for (let row = 0; row < 6; row += 1) {
    for (let column = row + 1; column < 6; column += 1) {
      const a = matrix[row * 6 + column] ?? 0
      const b = matrix[column * 6 + row] ?? 0
      if (Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))) {
        throw new Error(
          `link-property-matrix-asymmetric: ${label} 不对称（第 (${row + 1},${column + 1}) 项 ` +
            `${a} ≠ ${b}）；6×6 耦合矩阵必须对称。`,
        )
      }
    }
  }
}

/** 非线性曲线：至少 2 点、每点有限、位移严格升序。 */
function assertLinkCurveValue(raw: unknown, label: string): void {
  if (!Array.isArray(raw) || raw.length < 2) {
    throw new Error(
      `link-property-curve-invalid: ${label} 必须至少 2 个 { displacement, force } 点` +
        `（实际 ${describeValue(raw)}）；位移必须严格升序。`,
    )
  }
  let previous: number | undefined
  for (const [index, point] of raw.entries()) {
    if (!isRecord(point)) {
      throw new Error(
        `link-property-curve-invalid: ${label}[${index}]=${describeValue(point)} 必须是 ` +
          '{ displacement, force } 对象。',
      )
    }
    const displacement: unknown = point['displacement']
    const force: unknown = point['force']
    if (!isFiniteNumber(displacement) || !isFiniteNumber(force)) {
      throw new Error(
        `link-property-curve-invalid: ${label}[${index}] 的 displacement / force 必须都是有限数` +
          `（实际 displacement=${describeValue(displacement)}、force=${describeValue(force)}）。`,
      )
    }
    if (previous !== undefined && !(displacement > previous)) {
      throw new Error(
        `link-property-curve-invalid: ${label}[${index}].displacement=${displacement} 没有严格` +
          `大于前一点 ${previous}；位移必须严格升序。`,
      )
    }
    previous = displacement
  }
}

/**
 * Link 属性定义校验（派生是公开入口，可能不经文档校验器直接调用）。
 *
 * 与 `validate-document.ts` 的 `checkLinkPropertyDefinitions` 同一口径：非法
 * 属性在派生时显式失败并点名 Link / 属性 / 字段，绝不按缺省 0 或"取第一个"
 * 静默继续。校验通过后 {@link linkPropertyComponents} 才能安全读数。
 */
function assertLinkPropertyDefinition(property: LinkPropertyDef, linkId: number): void {
  const raw = property as unknown as Record<string, unknown>
  const propertyId = typeof raw['id'] === 'string' ? raw['id'] : '<未知 id>'
  const label = `Link ${linkId} 引用的 Link 属性 ${JSON.stringify(propertyId)}`
  const type: unknown = raw['type']
  if (typeof type !== 'string' || !LINK_PROPERTY_TYPE_SET.has(type)) {
    throw new Error(
      `link-property-type-invalid: ${label} 的 type=${describeValue(type)} 不是 ` +
        `${LINK_PROPERTY_TYPES.join(' / ')} 之一；无法判断用哪种本构。`,
    )
  }
  const readNonnegative = (object: Record<string, unknown>, key: string, where: string): void => {
    const value: unknown = object[key]
    if (value === undefined) return
    if (!isFiniteNumber(value) || value < 0) {
      throw new Error(
        `link-property-value-invalid: ${where}.${key}=${describeValue(value)} 必须是非负有限数。`,
      )
    }
  }
  const readPositive = (object: Record<string, unknown>, key: string, where: string): void => {
    const value: unknown = object[key]
    if (value === undefined) return
    if (!isFiniteNumber(value) || !(value > 0)) {
      throw new Error(
        `link-property-value-invalid: ${where}.${key}=${describeValue(value)} 必须是正的有限数。`,
      )
    }
  }
  readNonnegative(raw, 'mass', label)
  readNonnegative(raw, 'weight', label)
  readPositive(raw, 'defLength', label)
  readPositive(raw, 'defArea', label)
  const rotInertia: unknown = raw['rotInertia']
  if (
    rotInertia !== undefined &&
    (!Array.isArray(rotInertia) ||
      rotInertia.length !== 3 ||
      !rotInertia.every((component) => isFiniteNumber(component)))
  ) {
    throw new Error(
      `link-property-value-invalid: ${label} 的 rotInertia=${describeValue(rotInertia)} ` +
        '必须是 3 个有限数 [rx, ry, rz]。',
    )
  }
  const pDelta: unknown = raw['pDelta']
  if (
    pDelta !== undefined &&
    (!Array.isArray(pDelta) ||
      pDelta.length !== 4 ||
      !pDelta.every((component) => isFiniteNumber(component)))
  ) {
    throw new Error(
      `link-property-value-invalid: ${label} 的 pDelta=${describeValue(pDelta)} ` +
        '必须是 4 个有限数 [PDM2I, PDM2J, PDM3I, PDM3J]。',
    )
  }
  if (raw['coupledStiffness'] !== undefined) {
    if (type !== 'coupled-linear') {
      throw new Error(
        `link-property-field-not-applicable: ${label} 的类型是 ${type}，不应提供 coupledStiffness：` +
          '6×6 耦合刚度矩阵仅适用于 coupled-linear。',
      )
    }
    assertLinkMatrixValue(raw['coupledStiffness'], `${label} 的 coupledStiffness`)
  }
  if (raw['coupledDamping'] !== undefined) {
    if (type !== 'coupled-linear') {
      throw new Error(
        `link-property-field-not-applicable: ${label} 的类型是 ${type}，不应提供 coupledDamping：` +
          '6×6 耦合阻尼矩阵仅适用于 coupled-linear。',
      )
    }
    assertLinkMatrixValue(raw['coupledDamping'], `${label} 的 coupledDamping`)
  }
  if (type === 'coupled-linear' && raw['coupledStiffness'] === undefined) {
    throw new Error(
      `link-property-type-field-missing: ${label} 缺少 coupledStiffness：coupled-linear ` +
        '需要 6×6 对称刚度矩阵（36 个数）。',
    )
  }
  const directions: unknown = raw['directions']
  if (!isRecord(directions)) {
    throw new Error(
      `link-property-direction-invalid: ${label} 的 directions=${describeValue(directions)} ` +
        `必须是按 ${LINK_DOFS.join(' / ')} 索引的对象。`,
    )
  }
  for (const key of Object.keys(directions)) {
    if (!(LINK_DOFS as readonly string[]).includes(key)) {
      throw new Error(
        `link-property-direction-invalid: ${label} 的 directions 含未知自由度 ` +
          `${JSON.stringify(key)}；只能是 ${LINK_DOFS.join(' / ')}。`,
      )
    }
  }
  let directionCount = 0
  let anyConnected = false
  for (const dof of LINK_DOFS) {
    const direction: unknown = directions[dof]
    if (direction === undefined) continue
    directionCount += 1
    const directionLabel = `${label} 的 directions.${dof}`
    if (!isRecord(direction)) {
      throw new Error(
        `link-property-direction-invalid: ${directionLabel}=${describeValue(direction)} 必须是对象。`,
      )
    }
    const effectiveStiffness: unknown = direction['effectiveStiffness']
    if (!isFiniteNumber(effectiveStiffness) || effectiveStiffness < 0) {
      throw new Error(
        `link-property-direction-invalid: ${directionLabel}.effectiveStiffness=` +
          `${describeValue(effectiveStiffness)} 必填且必须是非负有限数。`,
      )
    }
    readNonnegative(direction, 'effectiveDamping', directionLabel)
    readNonnegative(direction, 'stiffness', directionLabel)
    readPositive(direction, 'dampingExponent', directionLabel)
    readPositive(direction, 'yieldStrength', directionLabel)
    readNonnegative(direction, 'postYieldStiffnessRatio', directionLabel)
    readPositive(direction, 'yieldExponent', directionLabel)
    readNonnegative(direction, 'stiffnessDegradation', directionLabel)
    readNonnegative(direction, 'strengthDegradation', directionLabel)
    readNonnegative(direction, 'damping', directionLabel)
    readPositive(direction, 'radius', directionLabel)
    readNonnegative(direction, 'frictionCoefficientSlow', directionLabel)
    readNonnegative(direction, 'frictionCoefficientFast', directionLabel)
    readNonnegative(direction, 'rateParameter', directionLabel)
    readNonnegative(direction, 'upliftClearance', directionLabel)
    readNonnegative(direction, 'tensionStiffness', directionLabel)
    readPositive(direction, 'tensionYieldStrength', directionLabel)
    for (const field of ['fixed', 'nonlinear', 'uplift'] as const) {
      const flag: unknown = direction[field]
      if (flag !== undefined && typeof flag !== 'boolean') {
        throw new Error(
          `link-property-value-invalid: ${directionLabel}.${field}=${describeValue(flag)} 必须是布尔值。`,
        )
      }
    }
    const opening: unknown = direction['opening']
    if (opening !== undefined && !isFiniteNumber(opening)) {
      throw new Error(
        `link-property-value-invalid: ${directionLabel}.opening=${describeValue(opening)} 必须是有限数。`,
      )
    }
    if (direction['hysteresis'] !== undefined) {
      const hysteresis: unknown = direction['hysteresis']
      if (
        typeof hysteresis !== 'string' ||
        !['kinematic', 'takeda', 'pivot'].includes(hysteresis)
      ) {
        throw new Error(
          `link-property-value-invalid: ${directionLabel}.hysteresis=${describeValue(hysteresis)} ` +
            '必须是 kinematic / takeda / pivot 之一。',
        )
      }
    }
    const curve: unknown = direction['curve']
    if (curve !== undefined) assertLinkCurveValue(curve, `${directionLabel}.curve`)
    const requireField = (field: string, reason: string): unknown => {
      const value: unknown = direction[field]
      if (value === undefined) {
        throw new Error(`link-property-type-field-missing: ${directionLabel} 缺少 ${field}：${reason}。`)
      }
      return value
    }
    const hasExplicitNonlinearDirection = Object.values(directions).some(
      (entry) =>
        isRecord(entry) &&
        entry['fixed'] !== true &&
        entry['nonlinear'] === true,
    )
    const requiresTypeFields =
      direction['fixed'] !== true &&
      direction['nonlinear'] !== false &&
      (direction['nonlinear'] === true || !hasExplicitNonlinearDirection)
    if (requiresTypeFields) {
      switch (type) {
        case 'multi-linear-elastic':
        case 'multi-linear-plastic':
          requireField('curve', `${type} 需要至少 2 个点的位移-力曲线`)
          break
        case 'gap':
        case 'hook':
          requireField('stiffness', `${type} 需要非线性刚度 stiffness（初始/弹性刚度 k）`)
          requireField('opening', `${type} 需要初始开口 opening（U: m；R: rad）`)
          break
        case 'damper':
          requireField('damping', 'damper 需要黏滞系数 damping')
          break
        case 'plastic-wen':
          requireField('yieldStrength', 'plastic-wen 需要屈服强度 yieldStrength（>0）')
          break
        case 'rubber-isolator':
        case 'high-damping-rubber-isolator':
          if (direction['nonlinear'] === true) {
            requireField('yieldStrength', `${type} 非线性方向需要屈服强度 yieldStrength（>0）`)
          }
          break
        case 'friction-isolator':
        case 'tc-friction-isolator':
          if (dof !== 'U1' || !hasExplicitNonlinearDirection) {
            requireField('radius', `${type} 需要摩擦摆半径 radius（>0）`)
            if (
              direction['frictionCoefficientSlow'] === undefined &&
              direction['frictionCoefficientFast'] === undefined
            ) {
              throw new Error(
                `link-property-type-field-missing: ${directionLabel} 缺少 ` +
                  'frictionCoefficientSlow / frictionCoefficientFast：至少需要一个摩擦系数。',
              )
            }
          }
          break
        default:
          break
      }
    }
    const effectiveDamping: unknown = direction['effectiveDamping']
    if (
      effectiveStiffness > 0 ||
      (isFiniteNumber(effectiveDamping) && effectiveDamping > 0) ||
      direction['fixed'] === true
    ) {
      anyConnected = true
    }
  }
  if (directionCount === 0 && type !== 'coupled-linear') {
    throw new Error(
      `link-property-direction-invalid: ${label} 的 directions 为空：除 coupled-linear ` +
        '（用耦合矩阵）外，Link 属性至少需要在一个自由度上给出方向属性。',
    )
  }
  if (type === 'linear' && !anyConnected) {
    throw new Error(
      `link-property-stiffness-all-zero: ${label} 是 linear 类型但六个方向的有效刚度与有效阻尼全为 0` +
        '（也没有 fixed 方向）：等于建了一条什么都不连接的 Link。请至少给一个方向非零刚度或阻尼。',
    )
  }
}

/** 从已校验的属性里取线性有效刚度 / 阻尼 / fixed（按 LINK_DOFS 顺序）。 */
function linkPropertyComponents(property: LinkPropertyDef): {
  readonly k: readonly [number, number, number, number, number, number]
  readonly c: readonly [number, number, number, number, number, number]
  readonly fixed: readonly [boolean, boolean, boolean, boolean, boolean, boolean]
} {
  const directions = property.directions as Record<string, LinkDirectionalProps | undefined>
  const k: number[] = []
  const c: number[] = []
  const fixed: boolean[] = []
  for (const dof of LINK_DOFS) {
    const direction = directions[dof]
    k.push(direction?.effectiveStiffness ?? 0)
    c.push(direction?.effectiveDamping ?? 0)
    fixed.push(direction?.fixed === true)
  }
  return {
    k: k as [number, number, number, number, number, number],
    c: c as [number, number, number, number, number, number],
    fixed: fixed as [boolean, boolean, boolean, boolean, boolean, boolean],
  }
}

/**
 * Link 的形状校验（派生是公开入口，可能不经文档校验器直接调用）。
 *
 * 与 `validate-document.ts` 的 `checkLinks` 是**同一套判定**（这里抛异常、
 * 那里报问题清单）：两边各写一份会让"校验通过、派生却抛 TypeError"或
 * "派生接受、校验拒绝"分裂。派生不能依赖校验器先跑过——`deriveAnalysisModel`
 * 是导出函数，调用方可以只给它一个最小对象。
 *
 * v10：有 `linkPropertyId` 时按属性库解析（`stiffness` 被忽略，但由调用方
 * 发 warning）；没有属性引用时仍接受 6 分量 `stiffness` 兼容简写。
 * 六向全 0 在这里也显式拒绝：那不是"一个很软的连接"，而是**什么也没连**。
 */
function assertDocumentLink(
  link: DocumentLink | DocumentMemberV8,
  isV8 = false,
  linkPropertyById?: ReadonlyMap<string, LinkPropertyDef>,
): void {
  const raw: unknown = link
  if (!isRecord(raw)) {
    throw new Error(
      `link-malformed: Link 条目必须是对象（实际 ${describeValue(raw)}）；无法读取 id / positions / stiffness。`,
    )
  }
  const id: unknown = raw['id']
  if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
    throw new Error(
      `link-id-invalid: Link id 必须是正整数（实际 ${describeValue(id)}）；` +
        '非正/非整数 id 会让结果标注与外部引用无法稳定指向同一个 Link。',
    )
  }
  if (!isV8) {
    const positions: unknown = raw['positions']
    if (!Array.isArray(positions) || positions.length !== 2) {
      throw new Error(
        `link-positions-invalid: Link ${id} 的 positions 必须是两个坐标 [p1, p2]（米），` +
          `实际 ${describeValue(positions)}。`,
      )
    }
    for (const [index, point] of positions.entries()) {
      if (!isPoint3(point)) {
        throw new Error(
          `link-positions-invalid: Link ${id} 的第 ${index + 1} 个坐标必须是 3 个有限数值（米），` +
            `实际 ${describeValue(point)}；NaN / Infinity 会让结点合并键失真。`,
        )
      }
    }
  }
  if (isV8) {
    const beta: unknown = raw['beta']
    if (beta !== undefined && !isFiniteNumber(beta)) {
      throw new Error(
        `link-beta-invalid: Link ${id} 的 beta=${describeValue(beta)} 必须是有限数（弧度）；` +
          'NaN / Infinity 会让局部轴旋转失去意义。',
      )
    }
    assertLinkLocalAxes(raw['linkAxes'], `Link ${id} 的 linkAxes`)
    const linkGround: unknown = raw['linkGround']
    if (linkGround !== undefined && typeof linkGround !== 'boolean') {
      throw new Error(
        `link-ground-invalid: Link ${id} 的 linkGround=${describeValue(linkGround)} 必须是布尔值。`,
      )
    }
    const propertyIdRaw: unknown = raw['linkPropertyId']
    if (propertyIdRaw !== undefined) {
      if (typeof propertyIdRaw !== 'string' || propertyIdRaw.length === 0) {
        throw new Error(
          `link-property-invalid: Link ${id} 的 linkPropertyId=${describeValue(propertyIdRaw)} ` +
            '必须是非空字符串（linkProperties[].id）。',
        )
      }
      const property = linkPropertyById?.get(propertyIdRaw)
      if (linkPropertyById !== undefined && property === undefined) {
        throw new Error(
          `link-property-missing: Link ${id} 引用了不存在的 Link 属性 ` +
            `${JSON.stringify(propertyIdRaw)}；可用属性：` +
            `${[...linkPropertyById.keys()].join(' / ') || '（空）'}。` +
            '请先在 linkProperties 里补上它，或改引用到已有属性。',
        )
      }
      if (property !== undefined) assertLinkPropertyDefinition(property, id)
      // 契约 §1：linkPropertyId 与旧 stiffness 并存时以属性为准，忽略 stiffness。
      return
    }
  }
  const stiffness: unknown = raw['stiffness']
  if (!isLinkStiffness(stiffness)) {
    throw new Error(
      `link-stiffness-invalid: Link ${id} 的 stiffness 必须是 6 个有限非负数 ` +
        '（k1..k3 平动 N/m、k4..k6 转动 N·m/rad；0 = 该分量不连接）；' +
        `实际 ${describeValue(stiffness)}。`,
    )
  }
  if (stiffness.every((component) => component === 0)) {
    throw new Error(
      `link-stiffness-all-zero: Link ${id} 的 6 个刚度全是 0，它不连接任何自由度（等于没建）；` +
        '请至少给一个非零刚度，或删除这个 Link。',
    )
  }
}

/**
 * 面构件的角点 —— 三角面（3 个，`shell3`）/ 四角面（4 个，`shell4` / `plate4` / `membrane4`）。
 *
 * ## 为什么这里是"硬要求"而不是回退到 `points`
 *
 * `points` 契约只有两个角点，而面单元需要 3 / 4 个结点。用两个角点 + 宽度方向推导
 * 其余点会**隐含矩形假设**并引入新的方向字段（见 `DocumentMember.corners` 的完整取舍）；
 * 这里选择显式角点：缺 `corners` 就报错，绝不按"大概是个矩形"猜。
 *
 * ## 校验内容
 *
 *  - **恰好 3 或 4 个**合法三维点（米）；5 个及以上既不是三角面也不是四角面；
面单元结点来自 `corners`，而构件端点锚点（支座 / 结点荷载）
 *    按 `points` 落结点——两者不一致时锚点会落在不存在的坐标上，
 *    或（更糟）被当成另一根构件的结点。必须在派生阶段显式失败。
 *  - 任意两点在结点容差内不重合、面积非零、四边形不自交：否则 `nodeOf` 会把
 *    两个角点合并成同一结点，或内核收到退化 / 自交单元才报错（错误离原因太远）。
 *    判定来自 `surface-quality.ts` 的单一实现（编辑入口、文档、IR 校验共用）。
 *
 * 共面性**不**在这里按 shell 阻断：内核 `Shell4` 用对角线叉积定法向，会把翘曲
 * 四边形投影到自己的局部平面（近似）；文档校验对壳的超 1e-9 给 warning。
 * **纯板 / 纯膜**由 `assertPlanarSurface` 按 1e-9 阻断（`surface-warped-unsupported`），
 * 因为方向约束只对平面有定义、内核不做投影。
 * 三角面三点自然共面，没有这条检查。
 */
export type SurfaceCornerSet =
  | readonly [Point3, Point3, Point3]
  | readonly [Point3, Point3, Point3, Point3]

function surfaceCorners(member: StructMember, tolerance: number): SurfaceCornerSet {
  const raw: unknown = member.corners
  if (!Array.isArray(raw) || (raw.length !== 3 && raw.length !== 4)) {
    throw new Error(
      `shell-corners-missing: 构件 ${member.id}（${member.kind}）派生为面单元需要 3 或 4 个角点 corners，` +
        `实际 ${describeValue(raw)}。points 只有两个角点，不能靠"宽度方向"推出其余角点——` +
        '那会隐含面必为矩形（或三角形）的假设，形状不对时算出来的角点是错的且不会报错。' +
        '请显式给出 corners（沿周边顺序，米）：3 个 → shell3 / plate3 / membrane3（三角面），' +
        '4 个 → shell4 / plate4 / membrane4（四角面）。',
    )
  }
  const items: readonly unknown[] = raw
  for (const [index, point] of items.entries()) {
    if (!isPoint3(point)) {
      throw new Error(
        `构件 ${member.id}（${member.kind}）的 corners 第 ${index + 1} 个角点必须是 3 个有限数值（米），` +
          `实际 ${describeValue(point)}；NaN / Infinity 会污染整张刚度矩阵。`,
      )
    }
  }
  // 断言说明：长度已确认是 3 或 4、且逐点用 isPoint3 校验过；顺序就是文档给出的顺序。
  const corners = items as unknown as SurfaceCornerSet

  const memberPoints = memberPointsOrThrow(member)
  const first = memberPoints[0]
  const last = memberPoints[memberPoints.length - 1]
  if (first === undefined || last === undefined) {
    // assertPoints 已保证 ≥2 个合法控制点；这里只是把类型收窄到可比较的值。
    throw new Error(
      `构件 ${member.id}（${member.kind}）缺少可用的控制点，无法核对 points 与 corners 是否一致。`,
    )
  }
  const sameNode = (a: Point3, b: Point3): boolean => nodeKey(a, tolerance) === nodeKey(b, tolerance)
  // 锚点是 corners[0] 与 corners[2]（四角面的"对角角点"，P1 起的既有口径）。
  // 三角面的 corners[2] 恰好是最后一个角点——同一条公式，不需要新增规则，
  // 旧四角面文档因此逐位不变。
  if (!sameNode(first, corners[0]) || !sameNode(last, corners[2])) {
    throw new Error(
      `shell-corners-inconsistent: 构件 ${member.id}（${member.kind}）的 points 与 corners 不一致：` +
        `points 首点 (${first.join(', ')}) 应等于 corners[0] (${corners[0].join(', ')})，` +
        `points 末点 (${last.join(', ')}) 应等于 corners[2] (${corners[2].join(', ')})` +
        `（结点容差 ${tolerance} m）。面单元结点来自 corners，而构件端点锚点按 points 找结点；` +
        '两份几何各说各话时，支座/荷载会锚到不存在的结点上。请把 points 改成首角点 / 对角角点。',
    )
  }

  // 病态几何（重复点 / 零面积 / 自交）与平面度都由 `surface-quality.ts` 的
  // 同一份判定给出；派生只把 error 级问题翻成自己的错误码与文案。
  // 不在这里另写阈值：编辑入口、文档校验、IR 校验、femrs 内核看到的必须是同一标准。
  const quality = inspectSurface(corners, { nodeTolerance: tolerance })
  for (const pathology of quality.pathologies) {
    if (pathology.severity !== 'error') continue
    const code =
      pathology.code === 'self-intersecting'
        ? 'member-corners-self-intersecting'
        : 'member-corners-degenerate'
    throw new Error(
      `${code}: 构件 ${member.id}（${member.kind}）的 ${pathology.message}`,
    )
  }
  return corners
}

/** 有限正数守卫（刚度/几何量都必须是正数）。 */
function isPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/**
 * 面的刚度行为（派生侧的强类型读取）；缺省 `shell`。
 *
 * 派生**不依赖校验器一定跑过**：外部文档可以直接进派生。所以未知
 * `surface.behavior` 在这里显式失败，而不是静默按 `shell` 处理——后者会让
 * 一块本该只导荷（或本该 fail-closed 的板/膜）静默参与刚度。
 */
function memberSurfaceBehavior(member: StructMember): SurfaceBehavior {
  const raw: unknown = member.surface
  if (raw === undefined) return 'shell'
  if (!isRecord(raw)) {
    throw new Error(
      `member-surface-invalid: 构件 ${member.id}（${member.kind}）的 surface=` +
        `${describeValue(raw)} 非法：必须是对象 ` +
        "`{ behavior?: 'shell' | 'plate' | 'membrane' | 'none' }`（省略 = shell）。",
    )
  }
  const behavior: unknown = raw['behavior']
  if (behavior === undefined) return 'shell'
  if (!isSurfaceBehavior(behavior)) {
    throw new Error(
      `surface-behavior-unknown: 构件 ${member.id}（${member.kind}）的 surface.behavior=` +
        `${describeValue(behavior)} 不被派生识别；可用值：shell / plate / membrane / ` +
        `tension-membrane / none（省略 = shell）。` +
        'behavior 决定面派生什么单元（或只导荷），未知值不能被静默当成默认值。',
    )
  }
  return behavior
}

/**
 * 构件上"只配某种维度"的字段是否用对（派生侧的第一道闸）。
 *
 * 文档校验器会报同样的错，但 `deriveAnalysisModel` 是公开入口，演示 / 工具 /
 * 测试都会绕过校验器。两个必须在这里挡：
 *  - `surface` 只允许出现在 `kind === 'surface'` 上：框架 / 体块静默忽略它会让
 *    用户以为"这块体块按壳算了"；
 *  - v4 的 `DocumentMember.behavior` 已删除：迁移是唯一入口（`load-only` 并入
 *    `surface.behavior = 'none'`）。运行时仍带该字段说明文档没迁移，静默丢弃
 *    会丢掉"只导荷"的意图。
 */
function assertMemberKindFields(member: StructMember): void {
  if (member.surface !== undefined && !isSurfaceKind(member.kind)) {
    throw new Error(
      `member-surface-behavior-not-applicable: 构件 ${member.id} 的种类是 ${member.kind}，` +
        '却给出了 surface（面的刚度行为）；surface 只对 kind=surface 有意义。' +
        '静默忽略会让用户以为壳/板/膜/只导荷已经生效。请删除 surface，或把 kind 改成 surface。',
    )
  }
  // 构件级细分段数只对框架有"沿杆长"的语义。派生是公开入口，必须在这里
  // 显式失败——静默忽略会让用户以为板 / 体块已经细分。
  const rawSegments: unknown = member.segments
  if (rawSegments !== undefined && !isFrameKind(member.kind)) {
    throw new Error(
      `member-segments-not-applicable: 构件 ${member.id} 的种类是 ${member.kind}，` +
        '却给出了 segments（构件级细分段数）；沿杆长等分只对框架（kind=frame）有意义——' +
        '面派生 shell4 或只导荷、体块是常刚度单元（几何由 vertices 决定）。请删除 segments，或把 kind 改成 frame。',
    )
  }
  const legacyBehavior = (member as unknown as Readonly<Record<string, unknown>>)['behavior']
  if (legacyBehavior !== undefined) {
    throw new Error(
      `member-behavior-removed: 构件 ${member.id}（${member.kind}）仍带 v4 的 behavior=` +
        `${describeValue(legacyBehavior)}；v5 删除了该字段（` +
        "load-only 并入 surface.behavior = 'none'）。v4 文档已不再支持打开——" +
        '请把手写旧字段改成 surface.behavior，静默丢弃会丢掉"只导荷"的意图。',
    )
  }
}

/**
 * 读取并校验构件级细分段数（派生侧的强类型入口）。
 *
 * 缺省 / 1 = 不细分。非法值（非整数 / 越界 / NaN）必须**显式失败**：
 * 静默按 1 处理会让用户以为细分生效、实际整根构件仍是一个单元，结果
 * "看起来正常"却少了中间结点与跨内内力。
 *
 * @throws `segments-invalid` / `segments-too-large` 错误（可操作消息）
 */
function memberSegments(member: StructMember): number {
  const raw: unknown = member.segments
  if (raw === undefined) return 1
  if (
    typeof raw !== 'number' ||
    !Number.isInteger(raw) ||
    raw < MEMBER_SEGMENTS_MIN ||
    raw > MEMBER_SEGMENTS_MAX
  ) {
    throw new Error(
      `segments-invalid: 构件 ${member.id}（${member.kind}）的 segments=${describeValue(raw)} 非法：` +
        `必须是 ${String(MEMBER_SEGMENTS_MIN)}–${String(MEMBER_SEGMENTS_MAX)} 的整数（沿杆长等分的段数）。` +
        '0 / 负数 / 小数 / NaN 会让派生出的结点与单元数失去意义；不需要细分时请删除该字段（缺省 = 1）。',
    )
  }
  return raw
}

/**
 * 构件是否声明为"只导荷的面"（`surface.behavior = 'none'`：不参与刚度，只做导荷）。
 *
 * 对标 v4 的 `behavior: 'load-only'`（字段已删除）。只导荷的面不派生单元，
 * 面荷载按导荷规则折成周边框架线荷载；导荷路径不成立时派生显式失败，
 * 不会静默丢荷载。
 */
function isLoadOnlyMember(member: StructMember): boolean {
  return isSurfaceKind(member.kind) && memberSurfaceBehavior(member) === 'none'
}

type ResolvedSurfaceTarget = 'shell' | 'frames' | 'joints'
type ResolvedSurfaceDistribution = 'one-way' | 'two-way' | 'auto'

interface ResolvedSurfaceTransfer {
  readonly target: ResolvedSurfaceTarget
  /** 仅 `target='frames'` 有值。 */
  readonly distribution?: ResolvedSurfaceDistribution
  /** ADR-0098：缺省/`'perimeter'` 为 ADR-0077 包边导荷；`'u2f'` 为节点等效导荷。 */
  readonly method?: 'perimeter' | 'u2f'
}

/**
 * 解析一条面荷载的导荷目标 / 分布（ADR-0077）。
 *
 * 旧文档没有 `transfer`：`behavior='none'` 的面仍缺省到框架 + `auto`，
 * 参与刚度的面仍缺省到壳。显式 `transfer` 优先；同一条面的不同荷载样式可以
 * 走不同路径。
 */
function resolveSurfaceTransfer(
  member: StructMember,
  load: SurfaceLoad,
  label: string,
): ResolvedSurfaceTransfer {
  const raw: unknown = (load as unknown as Record<string, unknown>)['transfer']
  if (raw === undefined) {
    return isLoadOnlyMember(member)
      ? { target: 'frames', distribution: 'auto' }
      : { target: 'shell' }
  }
  if (!isRecord(raw)) {
    throw new Error(
      `surface-load-transfer-invalid: ${label} 的 transfer=${describeValue(raw)} 不是对象；` +
        "应为 { target: 'shell' | 'frames' | 'joints', distribution?: 'one-way' | 'two-way' | 'auto' }。",
    )
  }
  const target: unknown = raw['target']
  if (target !== 'shell' && target !== 'frames' && target !== 'joints') {
    throw new Error(
      `surface-load-transfer-invalid: ${label} 的 transfer.target=${describeValue(target)} 无效；` +
        "可用值：'shell' / 'frames' / 'joints'。",
    )
  }
  const rawDistribution: unknown = raw['distribution']
  if (
    rawDistribution !== undefined &&
    rawDistribution !== 'one-way' &&
    rawDistribution !== 'two-way' &&
    rawDistribution !== 'auto'
  ) {
    throw new Error(
      `surface-load-transfer-invalid: ${label} 的 transfer.distribution=${describeValue(rawDistribution)} 无效；` +
        "可用值：'one-way' / 'two-way' / 'auto'。",
    )
  }
  if (target !== 'frames' && rawDistribution !== undefined) {
    throw new Error(
      `surface-load-transfer-invalid: ${label} 的 transfer.target='${target}' 不接受 distribution；` +
        '只有到框架的导荷才按单向 / 双向板分配。请删除 distribution。',
    )
  }
  const rawMethod: unknown = raw['method']
  if (rawMethod !== undefined && rawMethod !== 'perimeter' && rawMethod !== 'u2f') {
    throw new Error(
      `surface-load-transfer-invalid: ${label} 的 transfer.method=${describeValue(rawMethod)} 无效；` +
        "可用值：'perimeter' / 'u2f'。",
    )
  }
  if (rawMethod === 'u2f' && target !== 'frames') {
    throw new Error(
      `surface-load-transfer-invalid: ${label} 的 transfer.method='u2f' 要求 target='frames'` +
        `（当前 target='${target}'）：U2F 把面压力折算为结构节点力/力偶传给框架体系。`,
    )
  }
  if (target === 'shell' && isLoadOnlyMember(member)) {
    throw new Error(
      `surface-load-transfer-invalid: ${label} 选择了 target='shell'，但构件 ${member.id}（${member.kind}）` +
        "是只导荷虚面（surface.behavior='none'）：它没有壳 / 板 / 膜单元，面荷载无处施加。" +
        '请改成 target=frames / joints，或先把面改成参与刚度的行为。',
    )
  }
  if (!isSurfaceKind(member.kind)) {
    throw new Error(
      `surface-load-transfer-invalid: ${label} 的面荷载作用在构件 ${member.id}（${member.kind}）上；` +
        '面荷载只能作用在面构件（kind=surface）。',
    )
  }
  return target === 'frames'
    ? {
        target,
        distribution: (rawDistribution as ResolvedSurfaceDistribution | undefined) ?? 'auto',
        ...(rawMethod === 'u2f' ? { method: 'u2f' as const } : {}),
      }
    : { target }
}

/**
 * 纯板 / 纯膜的**平面性**校验（派生层，P4.2 起不再要求轴对齐）。
 *
 * ## P4.2 的变更
 *
 * P4.1 要求面法向沿 ±X/±Y/±Z；P4.2 的内核为倾斜纯板 / 纯膜的结点自动生成局部基
 * （用户无需输入、结果里透出 `autoLocalAxes`），因此**倾斜 / 竖直平面现在允许**。
 * 这里只保留内核仍然拒绝的**翘曲（非平面）四边形**：方向约束按面法向定义，
 * 而翘曲面没有单一法向（内核报 `INCLINED_SURFACE_NOT_SUPPORTED`）。
 *
 * 判据与阈值来自 `surface-quality.ts`（`|e1·e3| > 1e-9`，方向余弦），与内核
 * `shell4.rs` 的 `AXIS_ALIGN_TOL` 同式同值；**建模**层的 5e-10 更严，所以派生
 * 不会比建模更容易放行。为什么派生层也拦：内核只报单元 id；派生层知道**构件
 * id、行为、角点顺序**，错误文案能直接告诉用户"哪块面、为什么、改成 shell 还是
 * 细分网格"。
 */
function assertPlanarSurface(
  member: StructMember,
  type: string,
  corners: readonly [Point3, Point3, Point3, Point3],
): void {
  const planarity = surfacePlanarity(corners)
  if (planarity === undefined) {
    throw new Error(
      `surface-orientation-degenerate: 构件 ${member.id} 是面（${member.kind}），派生为 ${type} 时` +
        '四个角点共线 / 重合 / 坐标非有限，无法确定面法向与局部 e1。' +
        '请修正 corners 的坐标或顺序。',
    )
  }
  if (surfacePlanarityExceedsSolverTolerance(planarity)) {
    throw new Error(
      `surface-warped-unsupported: 构件 ${member.id} 是面（${member.kind}），派生为 ${type} 时` +
        `不是平面四边形：${describeSurfacePlanarity(planarity)} > ` +
        `${SURFACE_SOLVER_PLANARITY_TOLERANCE.toExponential(0)}（[INCLINED_SURFACE_NOT_SUPPORTED]）。` +
        'P4.2 的自动结点局部基按**面法向**定义，翘曲面没有单一法向；' +
        '请改用 shell（完整壳会做翘曲理想化）或细分网格。' +
        '倾斜 / 竖直**平面**已支持（不再要求轴对齐）。',
    )
  }
}

/**
 * 面行为 `plate` / `membrane` 的**单元类型选型**（P4.1 / P4.2 / P4.2b，ADR-0029 /
 * ADR-0041 / ADR-0046）。
 *
 * 纯板 / 纯膜是独立的 IR 单元类型（不是 shell4 上的布尔开关），因为
 * "支持哪些荷载分量 / 温度 / 分析路径"必须能从类型声明读出来。
 *
 * ## 选型规则（能力边界，不是"顺手换个类型"）
 *
 * | 分析类型 | 三角面（3 角点） | 四角面（4 角点） | 原因 |
 * |---|---|---|---|
 * | `linear` / `modal` | `plate3` / `membrane3` | `plate4` / `membrane4` | 线性刚度 + 线性/模态入口；**倾斜面允许**（P4.2 自动局部基） |
 * | `nonlinear-static` / `arc-length` | `plate3-corotational` / `membrane3-corotational` | `plate4-corotational` / `membrane4-corotational` | 共旋版是唯一接入 Newton / 弧长装配的纯板膜类型 |
 * | `p-delta` / `pushover` / 其它 | 显式失败 | 显式失败 | 内核没有纯板膜的几何刚度 / 位移控制路径 |
 *
 * 屈曲 / 时程 / 反应谱 / 施工阶段在派生层被收敛成 `linear`（`declaredAnalysisType`
 * 只区分共旋类），它们对纯板膜的拒绝由**原始工况类型**在文档/IR 校验与适配层
 * 完成——选型函数看不到它们。这不是遗漏：同一份 IR 的单元表要服务多种工况，
 * "哪种工况能用"必须逐工况判。
 *
 * 三角形与四边形只差**结点数**（内核入口 `addPlate3` / `addPlate4`）：
 * 荷载分量、温度分量、路径边界、自动局部基规则完全相同，所以两条分支共用
 * 同一套判断，只有类型名按角点数选择。
 */
function plateMembraneTypeFor(
  member: StructMember,
  behavior: 'plate' | 'membrane',
  analysisType: AnalysisType,
  cornerCount: 3 | 4,
): string {
  const triangle = cornerCount === 3
  const linearType =
    behavior === 'plate'
      ? triangle
        ? PLATE3_ELEMENT_TYPE.id
        : PLATE4_ELEMENT_TYPE.id
      : triangle
        ? MEMBRANE3_ELEMENT_TYPE.id
        : MEMBRANE4_ELEMENT_TYPE.id
  const corotationalType =
    behavior === 'plate'
      ? triangle
        ? PLATE3_COROTATIONAL_ELEMENT_TYPE.id
        : PLATE4_COROTATIONAL_ELEMENT_TYPE.id
      : triangle
        ? MEMBRANE3_COROTATIONAL_ELEMENT_TYPE.id
        : MEMBRANE4_COROTATIONAL_ELEMENT_TYPE.id
  const label = behavior === 'plate' ? '纯板' : '纯膜'
  if (analysisType === 'linear' || analysisType === 'modal') return linearType
  if (analysisType === 'nonlinear-static' || analysisType === 'arc-length') {
    return corotationalType
  }
  throw new Error(
    `surface-behavior-${behavior}-analysis-unsupported: 构件 ${member.id} 是面，刚度行为 ` +
      `${behavior}（${label}），但本次派生声明的分析类型是 ${analysisType}：` +
      `纯板 / 纯膜只支持 **linear / modal**（${linearType}）与 **nonlinear-static / arc-length**` +
      `（共旋版 ${corotationalType}）。` +
      'P-Δ / 位移控制（pushover）需要纯板膜的几何刚度 K_g，内核没有该装配路径；' +
      '屈曲 / 时程 / 反应谱 / 施工阶段也没有纯板膜的对应入口。' +
      '按线性单元凑合求解会得到看起来正常、物理错误的结果。' +
      '请把分析类型改为 linear / modal / nonlinear-static / arc-length，' +
      '或把该面的行为改回 shell（完整壳在这些路径上的支持范围更宽）。',
  )
}
/**
 * 面行为 `tension-membrane`（P4-B 张拉膜）的**单元类型选型与分析路径门禁**。
 *
 * 张拉膜只有一个单元类型 `tension-membrane4`（4 结点、3 平动 / 结点），
 * 且**只允许 nonlinear-static**：
 *
 * | 分析类型 | 结果 |
 * |---|---|
 * | `nonlinear-static` | `tension-membrane4`（几何非线性 Newton + 只拉主动集） |
 * | 其它（linear / modal / p-delta / buckling / time-history / arc-length …） | 显式失败 |
 *
 * 为什么**弧长法也不行**：内核张拉膜只接在 `solve_static_nonlinear` 的力控制
 * Newton 路径上（`Model::ensure_no_tension_membrane` 对弧长入口也返回
 * NOT_IMPLEMENTED）；把弧长工况派生成张拉膜只会在求解时崩，不如在派生期点名。
 *
 * 三角面（3 角点）显式拒绝：内核只有四边形 TL 膜（`tension_membrane4`），
 * 三角张拉膜尚未实现。静默改成四边形会改变几何与质量分布。
 */
function tensionMembraneTypeFor(
  member: StructMember,
  analysisType: AnalysisType,
  cornerCount: 3 | 4,
): string {
  if (cornerCount === 3) {
    throw new Error(
      `surface-behavior-tension-membrane-triangle-unsupported: 构件 ${member.id} 是三角面` +
        '（3 个角点），但张拉膜只实现了**四边形** TL 膜（内核 tension-membrane4，4 结点）。' +
        '三角张拉膜尚未实现——把 3 个角点改成 4 个（或把该面细分成四边形网格）后再用张拉膜；' +
        '不要把它当成 membrane / shell（那会按双向线弹算，丢掉只拉与预张力语义）。',
    )
  }
  if (analysisType !== 'nonlinear-static') {
    throw new Error(
      `surface-behavior-tension-membrane-analysis-unsupported: 构件 ${member.id} 是面，刚度行为 ` +
        `tension-membrane（张拉膜），但本次派生声明的分析类型是 ${analysisType}：` +
        '张拉膜的"张紧 ⇄ 松弛"切换与预张力释放只在**几何非线性静力**（nonlinear-static）' +
        '的 Newton 路径上追踪；线性 / 模态 / 屈曲 / P-Δ / 时程 / 弧长要么把它当成不追踪' +
        '松弛的线弹膜，要么根本没有只拉状态量。请把该工况改成 nonlinear-static；' +
        '需要线性小变形膜请把行为改成 membrane（membrane4 / membrane4-corotational）。',
    )
  }
  return TENSION_MEMBRANE4_ELEMENT_TYPE.id
}

/** 只导荷的面不该走到单元选型（派生入口已跳过）；被直接调用时显式失败。 */
function surfaceNoneHasNoElement(member: StructMember): Error {
  return new Error(
    `surface-behavior-none-no-element: 构件 ${member.id} 的面刚度行为是 none（只导荷）：` +
      '它不派生任何单元，不应该走到单元选型 / 属性构造。' +
      '默认派生死会跳过它并把面荷载折算成周边框架的线荷载；' +
      '若你看到本错误，说明自定义 DerivationRules 绕过了派生入口的只导荷判定。',
  )
}

/**
 * 体块（solid）在 P5.2 下**仍然不接受**的分析类型（ADR-0040 §2）。
 *
 * 几何非线性（nonlinear-static standard / arc-length）走 `hex8-tl`，由
 * {@link solidTypeFor} 单独选择；本函数负责 P-Δ / pushover 等**没有**实体装配
 * 路径的分析类型。模态在 `declaredAnalysisType` 里映射成 `linear`（只区分共旋类），
 * 所以这里不会看到 modal。
 */
function solidAnalysisUnsupported(member: StructMember, analysisType: AnalysisType): Error {
  return new Error(
    `solid-analysis-unsupported: 构件 ${member.id} 是体块（solid），本次派生的分析类型是 ` +
      `${analysisType}；P5.2 的实体支持**线性静力 / 几何非线性静力 / 弧长 / 模态（仅线性实体）**，` +
      '但没有 P-Δ / pushover 的实体装配路径（内核没有实体的几何刚度 K_g / 位移控制入口）。' +
      '按线性单元凑合求解会得到看起来正常、物理错误的结果。' +
      '请把分析类型改回 linear / nonlinear-static（standard 或 arc-length）/ modal，' +
      '或把该体块改用面 / 框架近似。',
  )
}

/**
 * `tet4` 没有几何非线性版本（ADR-0040 §2）：8 顶点六面体才能派生 `hex8-tl`。
 *
 * 这是**能力边界**而不是数据错误：四面体几何本身合法，只是内核没有 TL 四面体。
 * 报错必须给可执行替代（补成六面体 / 改线性静力），而不是让用户去"改派 hex8_tl"
 * （那需要 8 个顶点，改不出来）。
 */
function solidTet4NonlinearUnsupported(member: StructMember, analysisType: AnalysisType): Error {
  return new Error(
    `solid-tet4-nonlinear-unsupported: 构件 ${member.id} 是 4 顶点体块（派生 tet4），` +
      `但本次派生的分析类型是 ${analysisType}：几何非线性实体只有**六面体**版本 ` +
      `（${HEX8_TL_ELEMENT_TYPE.id}），四面体没有 TL 单元。` +
      '请把该体块改成 8 顶点六面体（hex8 → hex8-tl），或把分析类型改成 linear。',
  )
}

/**
 * `tet4` 没有材料非线性版本（P5.2b）：8 顶点六面体才能派生 `hex8-j2`。
 *
 * 与 {@link solidTet4NonlinearUnsupported} 同一个立场：这是能力边界而不是数据
 * 错误，报错给出可执行替代（补成六面体 / 改几何非线性 / 改线性静力），
 * 而不是让用户去"改派 hex8-j2"（那需要 8 个顶点，改不出来）。
 */
function solidTet4MaterialUnsupported(member: StructMember): Error {
  return new Error(
    `solid-tet4-material-nonlinear-unsupported: 构件 ${member.id} 是 4 顶点体块（派生 tet4），` +
      `但本次派生声明了材料非线性（spec.nonlinearity = 'material'）：材料非线性实体只有` +
      `**六面体**版本（${HEX8_J2_ELEMENT_TYPE.id}），四面体没有 J2 单元。` +
      '请把该体块改成 8 顶点六面体，或把该工况改成几何非线性 / 线性静力。',
  )
}

/**
 * 材料非线性**只支持实体**（P5.2b / ADR-0049）。
 *
 * 框架的分布塑性 / 纤维截面与面的材料非线性都没有交付；静默按弹性（或悄悄改回
 * 几何非线性）会让"选了材料非线性"与"实际算了弹性"无法区分。错误给替代方案：
 * 几何非线性（共旋单元）或线性静力。
 */
function materialNonlinearityMemberKindUnsupported(
  member: StructMember,
  kinds: ReadonlySet<string>,
): Error {
  return new Error(
    `solid-material-nonlinear-member-kind-unsupported: 模型里有${
      kinds.has('frame') ? '框架' : ''
    }${kinds.has('frame') && kinds.has('surface') ? '与' : ''}${
      kinds.has('surface') ? '面' : ''
    }构件（如构件 ${member.id}，kind=${member.kind}），同时工况声明了材料非线性` +
      "（spec.nonlinearity = 'material'）：本期材料非线性**只有实体 J2**（" +
      `${HEX8_J2_ELEMENT_TYPE.id}），框架 / 面没有分布塑性 / 纤维截面。` +
      "请把这些构件移出模型，或把非线性类型改回 'geometric'（共旋梁柱 / 壳），或改用线性静力。",
  )
}

/** 体块在错误字段 / 错误几何下的可操作错误（顶点相关）。 */
function solidVerticesRequired(member: StructMember): Error {
  return new Error(
    `member-vertices-required: 构件 ${member.id}（solid）缺少 vertices（体块顶点，米）：` +
      'solid 必须给出 **4 个**顶点（tetra → tet4）或 **8 个**顶点（hexa → hex8），' +
      '顺序即内核结点顺序（' +
      `${HEX8_ELEMENT_TYPE.id}: 底面 1-2-3-4 自外法向看逆时针、顶面 5-6-7-8 与底面一一对应；` +
      `${TET4_ELEMENT_TYPE.id}: 基面 1-2-3 自顶点 4 看逆时针）。` +
      'points 只有两个锚点、推不出体积几何（那是面的口径）。请补上 vertices，或改用框架 / 面。',
  )
}

/**
 * 体块的单元类型选型：顶点数 4 → `tet4`、8 → `hex8`（ADR-0030 D2）。
 *
 * 与 `solidVertices` 分成两步：`elementTypeFor` 只需要点数（选型），几何 / 体积 /
 * 锚点由派生主循环再校验。但两者都必须在**派生入口**失败——`elementTypeFor`
 * 是公开规则的一部分，调用方可以只调它。
 *
 * 非线性路径（P5.2b / ADR-0049）：
 *  - `nonlinearity = 'geometric'`（缺省）：8 顶点 → `hex8-tl`（既有行为）；
 *  - `nonlinearity = 'material'`：8 顶点 → `hex8-j2`（J2 材料非线性）；
 *  - 4 顶点（tet4）两种非线性都没有版本 → 显式失败并给替代。
 */
function solidTypeFor(
  member: StructMember,
  analysisType: AnalysisType,
  nonlinearity: NonlinearityMode,
): string {
  // 几何非线性 / 弧长：8 顶点 → hex8-tl；材料非线性 → hex8-j2。
  // 4 顶点两种都没有非线性版本 → 显式失败。
  // P-Δ / pushover 没有任何实体路径（模态在 declaredAnalysisType 里是 linear）。
  const nonlinearPath = analysisType === 'nonlinear-static' || analysisType === 'arc-length'
  if (!nonlinearPath && analysisType !== 'linear') {
    throw solidAnalysisUnsupported(member, analysisType)
  }
  // 材料非线性没有线性入口：只有 nonlinear-static / arc-length 能选它。
  if (!nonlinearPath && nonlinearity === 'material') {
    throw new Error(
      `solid-material-nonlinear-path-unsupported: 构件 ${member.id}（solid）在 ` +
        `${analysisType} 分析下被要求派生材料非线性实体（${HEX8_J2_ELEMENT_TYPE.id}）：` +
        'J2 单元只有非线性静力 / 弧长入口（内核 solveStatic 对 hex8_j2 报 NOT_IMPLEMENTED）。' +
        "请把该工况改成 nonlinear-static / arc-length，或把 nonlinearity 改回 'geometric'。",
    )
  }
  const raw: unknown = member.vertices
  if (raw === undefined) throw solidVerticesRequired(member)
  if (!Array.isArray(raw)) {
    throw new Error(
      `member-vertices-count-invalid: 构件 ${member.id}（solid）的 vertices 必须是数组` +
        `（实际 ${describeValue(raw)}）：4 个顶点 → ${TET4_ELEMENT_TYPE.id}，` +
        `8 个顶点 → ${HEX8_ELEMENT_TYPE.id}，每个顶点是 3 个有限数值（米）。`,
    )
  }
  const typeId = solidElementTypeForVertexCount(raw.length)
  if (typeId === undefined) {
    throw new Error(
      `member-vertices-count-invalid: 构件 ${member.id}（solid）的顶点个数是 ${raw.length}，` +
        `但实体单元只接受 ${SOLID_VERTEX_COUNTS.join(' 或 ')} 个：4 个 → ${TET4_ELEMENT_TYPE.id}，` +
        `8 个 → ${HEX8_ELEMENT_TYPE.id} / ${HEX8_TL_ELEMENT_TYPE.id}（几何非线性）/ ` +
        `${HEX8_J2_ELEMENT_TYPE.id}（材料非线性）。` +
        '楔形（6 结点）与二次单元（hex20 / tet10）不在 P5.2，' +
        '不要按最近的点数硬塞；请补齐 / 删减顶点。',
    )
  }
  if (nonlinearPath) {
    if (typeId !== HEX8_ELEMENT_TYPE.id) {
      throw nonlinearity === 'material'
        ? solidTet4MaterialUnsupported(member)
        : solidTet4NonlinearUnsupported(member, analysisType)
    }
    return nonlinearity === 'material'
      ? HEX8_J2_ELEMENT_TYPE.id
      : HEX8_TL_ELEMENT_TYPE.id
  }
  return typeId
}

/** 三维点守卫：3 个有限数值（米）。 */
function isFinitePoint3(value: unknown): value is Point3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

/**
 * 体块顶点：读取、校验并返回**与单元类型对应的顶点顺序**（派生侧，ADR-0030 D2）。
 *
 * 与文档校验器 `checkMemberVertices` 同一套判据（这里抛异常、那里报问题清单）：
 *  - 点数 4 / 8；
 *  - 每点 3 个有限数；
 *  - 两两不重合（结点合并容差内，派生会合并成同一结点）；
 *  - 有符号体积非零且为正（负 = 顺序反了；femrs 对 Jacobian 取绝对值、不会报错）。
 *
 * 另外核对显式 `points`：体块超过 2 个锚点、或与首末顶点不一致都显式失败——
 * 支座 / 结点荷载按锚点找结点，两份几何各说各话时锚点会落空。
 */
function solidVertices(
  member: StructMember,
  tolerance: number,
): { readonly vertices: readonly Point3[]; readonly type: SolidElementTypeId } {
  const raw: unknown = member.vertices
  if (raw === undefined) throw solidVerticesRequired(member)
  if (!Array.isArray(raw)) {
    throw new Error(
      `member-vertices-count-invalid: 构件 ${member.id}（solid）的 vertices 必须是数组` +
        `（实际 ${describeValue(raw)}）。请按 4 / 8 个三维点（米）给出。`,
    )
  }
  const typeId = solidElementTypeForVertexCount(raw.length)
  if (typeId === undefined) {
    throw new Error(
      `member-vertices-count-invalid: 构件 ${member.id}（solid）的顶点个数是 ${raw.length}，` +
        `但实体单元只接受 ${SOLID_VERTEX_COUNTS.join(' 或 ')} 个（4 → tet4、8 → hex8）。`,
    )
  }
  const badIndex = raw.findIndex((point) => !isFinitePoint3(point))
  if (badIndex >= 0) {
    throw new Error(
      `member-vertices-invalid: 构件 ${member.id}（solid）的第 ${badIndex + 1} 个顶点必须是 3 个有限数值（米），` +
        `实际 ${describeValue(raw[badIndex])}；NaN / Infinity 会污染整张刚度矩阵。`,
    )
  }
  const vertices = raw as readonly Point3[]

  for (let i = 0; i < vertices.length; i += 1) {
    for (let j = i + 1; j < vertices.length; j += 1) {
      const a = vertices[i]
      const b = vertices[j]
      if (a !== undefined && b !== undefined && nodeKey(a, tolerance) === nodeKey(b, tolerance)) {
        throw new Error(
          `member-vertices-duplicate: 构件 ${member.id}（solid）的第 ${i + 1} 个与第 ${j + 1} 个顶点` +
            `在结点容差（${tolerance} m）内重合；派生会把它们合并成同一结点、单元退化。` +
            '请检查坐标与顺序：同一个结点不能在单元里出现两次。',
        )
      }
    }
  }

  const volumeIssue = solidVolumeIssue(vertices)
  if (volumeIssue !== undefined) {
    const ordered =
      typeId === HEX8_ELEMENT_TYPE.id
        ? 'hex8：底面 1-2-3-4 自外法向看逆时针，顶面 5-6-7-8 与底面同名结点沿厚度方向一一对应'
        : 'tet4：基面 1-2-3 自顶点 4 看逆时针（基面外法向背离顶点 4）'
    throw new Error(
      `member-vertices-degenerate: 构件 ${member.id}（solid，${vertices.length} 点）的顶点几何退化` +
        (volumeIssue === 'inverted' ? '（有符号体积为负：结点顺序反了 / 左手系）' : '（体积为零或近零：共面 / 共线 / 重合）') +
        `。femrs 对 Jacobian 取绝对值、不会报错，但结果不可解释。请按右手法则重排：${ordered}。`,
    )
  }

  // 体块的锚点：显式 points 必须恰好 2 个且等于首末顶点；省略时由 vertices 推出。
  const points: unknown = member.points
  if (points !== undefined) {
    if (!Array.isArray(points) || points.length !== 2) {
      throw new Error(
        `member-points-invalid: 构件 ${member.id}（solid）显式给出 points 时必须是**恰好 2 个**锚点` +
          `（i = vertices[0]、j = vertices[last]），实际 ${describeValue(points)}；` +
          '体块的几何来源是 vertices，points 只是支座 / 结点荷载的锚点。' +
          '请删到 2 个，或省略 points（锚点自动取首末顶点）。',
      )
    }
    const first = points[0]
    const last = points[1]
    const anchorFirst = vertices[0]
    const anchorLast = vertices[vertices.length - 1]
    if (
      isFinitePoint3(first) &&
      isFinitePoint3(last) &&
      anchorFirst !== undefined &&
      anchorLast !== undefined &&
      (nodeKey(first, tolerance) !== nodeKey(anchorFirst, tolerance) ||
        nodeKey(last, tolerance) !== nodeKey(anchorLast, tolerance))
    ) {
      throw new Error(
        `member-points-vertices-mismatch: 构件 ${member.id}（solid）的 points 与 vertices 不一致：` +
          `points 首点 ${formatPoint(first)} 应等于 vertices[0] ${formatPoint(anchorFirst)}，` +
          `points 末点 ${formatPoint(last)} 应等于 vertices[last] ${formatPoint(anchorLast)}` +
          `（结点容差 ${tolerance} m）。体块单元结点来自 vertices，而支座 / 结点荷载按 points 找结点；` +
          '两份几何各说各话时锚点会落空。请把 points 改成首末顶点，或直接省略 points。',
      )
    }
  }

  return { vertices, type: typeId }
}

/**
 * 材料没给泊松比时，**体块**使用的默认 ν。
 *
 * 与壳同一个理由（见 {@link SHELL_DEFAULT_POISSON}）：`addHex8` / `addTet4` 的
 * `nu` 是必填 f64，内核没有缺省；派生不写就只能由适配层编一个值，那样
 * "材料没给 ν"与"材料给了 0.2"在结果里再也分不开。显式写进 props 让它进
 * `inputHash` 与计算书，至少可追溯。
 */
const SOLID_DEFAULT_POISSON = 0.2

/**
 * 体块 → `hex8` / `tet4` / `hex8-tl` / `hex8-j2` 的单元属性。
 *
 * `E` / `density` 由 `elementPropsFor` 统一补；这里给 ν 与（材料非线性时）
 * J2 的 `fy` / `hardening`。
 *
 * `hardening` **总是写成数值**（缺省 0 = 理想塑性）：不写与写 0 在物理上等价，
 * 若一个省略、一个显式 0 会得到两个 `inputHash`，无谓地让旧结果过期。
 * `fy` 只有材料非线性才写——几何非线性文档多一个键会改变 `inputHash`，
 * 所以旧文档（无 nonlinearity）的 IR 必须逐位不变。
 */
function solidProps(
  material: ResolvedMaterial,
  nonlinearity: NonlinearityMode,
): Readonly<Record<string, unknown>> {
  return {
    nu: material.nu ?? SOLID_DEFAULT_POISSON,
    ...(nonlinearity === 'material'
      ? {
          fy: material.fy,
          hardening: material.hardening ?? 0,
        }
      : {}),
  }
}

/**
 * 体块不允许"绕自身轴转角 / 端部刚臂"这类框架字段（派生侧最后一道闸）。
 *
 * 文档校验器对 `beta` / `offsets` 只按"非框架"报通用错误；派生是公开入口，
 * 这里给出体块专属说明——静默忽略会让用户以为朝向或刚臂已经生效。
 */
function assertNoSolidOrientation(member: StructMember): void {
  if (member.beta !== undefined) {
    throw new Error(
      `member-beta-not-applicable: 构件 ${member.id}（solid）给出了 beta（绕自身轴转角）；` +
        '体块的朝向由 vertices 的结点顺序表达，没有"绕自身轴转"的截面自由度。' +
        '请删除 beta，或按右手法则重排 vertices。',
    )
  }
  if (member.offsets !== undefined) {
    throw new Error(
      `member-offsets-not-applicable: 构件 ${member.id}（solid）给出了 offsets（端部刚臂偏移）；` +
        '体块没有"构件端面相对节点"的语义（单元结点就是 vertices）。请删除 offsets。',
    )
  }
}

/**
 * 框架截面 → 单元 props 的**唯一**解释路径（v8：parts 组合，ADR-0059 §4）。
 *
 * 几何特性由 {@link frameSectionGeometry} 按 parts 换算得到（均匀截面就是
 * v7 形状公式的结果，组合截面是换算截面 `n_i = E_i/E_ref`）。本函数只负责
 * 把特性搬进 IR props 并做截面朝向换算：
 *
 *  - `A/Iu/Iv/J` + `Asu/Asv`：刚度与剪切；
 *  - `Wu/Wv/WplU/WplV`：验算用（组合截面没有单一定义的塑性中性轴，不给）；
 *  - `principalAngle` → 与 `beta` 合成 `sectionAngle`，换算成局部 `Iy/Iz/Iyz`；
 *  - `composite`：换算明细（只进 props 供追溯，求解器不读）。
 *
 * E / ν / density 不在本函数里——它们由 `elementPropsFor` 从**参考材料**统一补，
 * 保证"截面只描述几何、材料只描述物理量"这条边界不破。
 *
 * `geometry` 由调用方传入时（变截面段中点截面）直接使用，避免按一条"插值出来的
 * 截面"重新现算。
 */
function sectionProps(
  section: FrameSection,
  materials: ReadonlyMap<string, ResolvedMaterial>,
  beta = 0,
  geometry?: SectionGeometryProps,
): Readonly<Record<string, unknown>> {
  if (!Number.isFinite(beta)) {
    throw new Error(
      `派生内部不一致：构件截面朝向 beta=${describeValue(beta)} 不是有限数；` +
        '调用方必须在进入 sectionProps 前挡住 NaN / Infinity。请报告这个缺陷。',
    )
  }
  const resolved = geometry ?? frameSectionGeometry(section, materials)
  const props: Record<string, unknown> = {
    A: resolved.A,
    Iv: resolved.Iv,
    Iw: resolved.Iw,
    J: resolved.J,
    // 剪切面积：形状公式给出就写（矩形 κ·A、H 取翼缘 / 腹板、圆管 A/2…），
    // 写进 IR 让"结果用了哪种剪切假定"可查。
    Asv: resolved.Asv,
    Asw: resolved.Asw,
  }
  // 弹性 / 塑性截面模量：形状公式给出才写键（组合截面不给 Wpl，理由见
  // section-shapes.ts）。它们不影响刚度，但决定验算能取到什么。
  for (const key of ['Wv', 'Ww', 'WplV', 'WplW'] as const) {
    const value = resolved[key]
    if (value !== undefined) props[key] = value
  }
  props['principalAngle'] = resolved.principalAngle
  if (resolved.centroidOffset !== undefined) {
    props['centroidOffset'] = [resolved.centroidOffset[0], resolved.centroidOffset[1]]
  }
  // 组合截面的换算明细：只进 props 供追溯（求解器不读它）。逐项复制成普通对象，
  // 不让 props 引用内部结构——IR 要能被规范化哈希。
  if (resolved.composite !== undefined) {
    props['composite'] = {
      eRef: resolved.composite.eRef,
      jApproximation: resolved.composite.jApproximation,
      parts: resolved.composite.parts.map((part) => ({
        materialId: part.materialId,
        role: part.role,
        n: part.n,
        A: part.A,
        Iv: part.Iv,
        Iw: part.Iw,
        w: part.w,
        v: part.v,
      })),
    }
  }
  applySectionOrientation(props, beta, resolved.principalAngle)
  return props
}

/**
 * 把 `(Iu, Iv, sectionAngle)` 按旋转公式换算成局部 y/z 系的 `Iy/Iz/Iyz`，
 * 并写下可追溯的 `sectionAngle`。
 *
 * ## 公式与符号依据（改这里之前必须读）
 *
 * ```text
 *   Iy  = Iu·cos²θ + Iv·sin²θ
 *   Iz  = Iu·sin²θ + Iv·cos²θ
 *   Iyz = (Iu − Iv)·sinθ·cosθ        （内核约定 Iyz = +∫y·z dA）
 * ```
 *
 * 这正是 femrs 内核 `Frame3D::rotated_rect` 的代数（`frame3d.rs` 测试
 * `rotated_rect_iyz_from_numerical_integration_matches_rotation_formula`）：
 * 它用**坐标轴旋转** `y = y0·c + z0·s`、`z = −y0·s + z0·c` 把主惯性矩
 * `I_y0 = ∫z0² = Iu`、`I_z0 = ∫y0² = Iv` 换到局部轴，得到
 * `Iyz = s·c·(I_y0 − I_z0)`。内核测试的 β=30°、矩形 0.40×0.20 给出
 * `Iyz = −3.464101615e-4`，本函数在同一个输入下必须得到同一个符号与量级
 * （由 `derive.test.ts` 的纤维积分对拍与真机测试钉住）。
 *
 * ## 为什么是 `sectionAngle = beta + principalAngle`
 *
 * 两者的正方向定义必须一致才谈得上相加：
 *
 *  - `principalAngle`：`section-shapes.ts` 文件头定义为**把坐标轴从轮廓 b 轴
 *    逆时针转到主 u 轴**的角（`principalAngle = 0.5·atan2(−2Iuv, Iu−Iv)`；
 *    转轴后 `Iuv = 0`）。是"坐标轴旋转"，不是"截面点旋转"。
 *  - `beta`：按同一套坐标轴旋转理解——femrs 的 β 就是 y–z 平面内的轴旋转
 *    （见上式）；派生把默认截面基 `u/v` 绕 `ex` 转 +β（右手定则，正方向 i→j），
 *    与内核同一符号。
 *
 * 两个同轴、同向的坐标轴旋转复合就是**相加**。若改成相减，在
 * `beta = −principalAngle` 时会把总转角算成 `−2·principalAngle` 而不是 0，
 * 得到镜像的耦合方向（`derive.test.ts` 的符号用例覆盖这一判别点）。
 *
 * ## `u/v` 前提（ADR-0021 §5.3，改斜杆截面基之前必须读）
 *
 * 本函数只做"截面内转角"的代数换算，**不读** `u/v` 向量；但 `Iy/Iz` 的含义依赖
 * `bDir/hDir` 是截面平面内的单位右手正交基。`geometricSectionFrame` 委托共享的
 * `geometry.frameAxes`（与内核 `frame3d` 的 `transform` 同式），对**所有**杆件给出
 * `u = e2`、`v = e3`（竖直杆为 `x/y`；向下杆件的高方向随 `e1 × e2` 取 `−y`，
 * 与内核局部 z 一致），因此斜杆的 `v` **不再是全局 Z**，而是与内核局部 z
 * 重合的倾斜向量；这样 `Iy/Iz` 才真正是内核局部 y/z 系下的惯性矩。
 *
 * `beta` 的叠加在 {@link defaultSectionFrame} 里用 `rotateVector(u/v, ex, beta)`：
 * 旋转轴就是杆轴 `ex` 本身，**与 `v` 取哪个方向无关**——把 v 从全局 Z 改成
 * `ex × u` 不改变 beta 的旋转结果（只改变旋转前的基准）。`principalAngle` 是
 * 主轴相对**轮廓轴 u** 的转角，同样以 `sectionAngle = beta + principalAngle`
 * 进入下面的旋转公式，与 `v` 的构造无关。
 *
 * ## 为什么 default 路径不写这些键
 *
 * `beta === 0 && principalAngle === 0` 时完全走改造前的 props：IR 逐位不变，
 * `inputHash` 才能与 `4781d40` 的基准一致（有真机回归测试钉住）。
 * `beta ≠ 0` 时即使 `sectionAngle` 恰好为 0（与 principalAngle 抵消）也必须写：
 * 此时 `bDir/hDir` 已被 beta 旋转，适配层不能再按几何轴投影 `Iu/Iv`。
 */
function applySectionOrientation(
  props: Record<string, unknown>,
  beta: number,
  principalAngle: number,
): void {
  if (beta === 0 && principalAngle === 0) return
  const iv0 = props['Iv']
  const iw0 = props['Iw']
  if (typeof iv0 !== 'number' || typeof iw0 !== 'number') {
    throw new Error(
      '派生内部不一致：截面特性 Iv/Iw 缺失或不是数值，无法按截面朝向换算 Iv/Iw/Ivw；' +
        '请报告这个缺陷。',
    )
  }
  const sectionAngle = beta + principalAngle
  const cos = Math.cos(sectionAngle)
  const sin = Math.sin(sectionAngle)
  props['IvStar'] = iv0
  props['IwStar'] = iw0
  props['Iv'] = iv0 * cos * cos + iw0 * sin * sin
  props['Iw'] = iw0 * cos * cos + iv0 * sin * sin
  props['Ivw'] = (iw0 - iv0) * sin * cos
  // 可追溯的总转角：beta 与 principalAngle 各自在文档/截面定义里，
  // 这里给出派生实际用的合成值，计算书与审计不必自己再算一遍。
  props['sectionAngle'] = sectionAngle
}

/**
 * 材料没给泊松比时，**壳单元**使用的默认 ν。
 *
 * ## 为什么壳必须给一个值，而梁可以不给
 *
 * 梁的缺省链是"派生不写 `nu`，由 wasm 绑定层的兼容缺省 0.3 兜底"
 * （见 {@link DEFAULT_RULES} 的 `propsFor`）。壳不行：`addShell4` 的 `nu` 是必填参数，
 * 内核 `Shell4::new` 没有缺省，适配层若也不给就只能自己编一个——那样"材料没给 ν"
 * 与"材料给了 0.2"在结果里再也分不开。所以派生**显式写进 props**，让它进
 * `inputHash` 与计算书，至少可追溯。
 *
 * 取 0.2 的理由：板/墙绝大多数是混凝土（ν ≈ 0.2），这是最接近常见情形的值；
 * 且与 0.3 的差异是**有界**的——`D = E·t³/(12(1−ν²))` 只差
 * `(1−0.09)/(1−0.04) ≈ 0.948`（约 5%），不会改变量级。
 * 钢材板壳请显式在材料里给 `nu: 0.3`：派生不做"按材料种类猜 ν"的事
 * （那会把规范习惯钉进派生规则）。
 */
const SHELL_DEFAULT_POISSON = 0.2

/**
 * 板 / 墙截面的**壳厚度**（米）。
 *
 * 唯一来源是 `FrameSectionDef.params.thickness`（见 `document.ts` 的 `SHELL_THICKNESS_PARAM`）。
 * 缺失或非法一律显式失败——**不**按形状尺寸猜：
 * "取矩形截面的较小尺寸当厚度"隐含"板/墙是矩形、且薄的一边就是厚度"的假设，
 * 对梯形墙、带洞口的板、以及竖向墙（b/h 与厚度无关）都是错的，而且不会报错。
 *
 * 错误码 `shell-section-thickness-missing` / `shell-section-thickness-invalid`
 * 稳定可检索，消息直接告诉用户该补哪个键。
 */
function shellThickness(member: StructMember, section: SurfaceSection): number {
  const raw: unknown = section.thickness
  if (raw === undefined) {
    throw new Error(
      `shell-section-thickness-missing: 构件 ${member.id}（${member.kind}）引用的截面 ` +
        `${section.name}（id ${section.id}）缺少 thickness；` +
        '板/墙截面需要显式给出壳厚度（米）。派生不按 part 的 b/h 猜厚度。',
    )
  }
  if (!isPositive(raw)) {
    throw new Error(
      `shell-section-thickness-invalid: 构件 ${member.id}（${member.kind}）引用的截面 ` +
        `${section.name}（id ${section.id}）的 thickness=${describeValue(raw)} 非法：` +
        '壳厚度必须是正的有限数（米）；零/负/NaN 会让膜刚度与弯曲刚度退化或变号，内核不会报错。',
    )
  }
  return raw
}

/**
 * 板 / 墙 → `shell4` 的单元属性。
 *
 * 只给壳需要的东西：`E`（由 `deriveAnalysisModel` 统一补）、`nu`、`thickness`。
 * **不**输出 `A/Iu/Iv/J`、`bDir/hDir`：壳的刚度只由 `E/ν/t` 与几何决定，
 * 塞进去的截面特性不会被任何地方使用，只会让"这条结果用了什么"更难判断。
 */
function shellProps(
  member: StructMember,
  section: SurfaceSection,
  material: ResolvedMaterial,
): Readonly<Record<string, unknown>> {
  return {
    // 人读的截面名 + 引用 id，保留下来便于结果与计算书追溯。
    section: section.name,
    sectionId: section.id,
    thickness: shellThickness(member, section),
    // 见 SHELL_DEFAULT_POISSON：壳必须有一个 ν，材料没给时写 0.2 并留痕。
    nu: material.nu ?? SHELL_DEFAULT_POISSON,
  }
}

/**
 * 张拉膜的面内**预张力**（`SurfaceSection.prestrainX/Y`）读取 + 校验。
 *
 * 口径见 `SurfaceSection` 的接口文档：无量纲**无应力应变**、**负值 = 预张**、
 * 沿面截面局部 x / y。派生只做"存在性 / 有限性 / > −1"的机械校验；换算成
 * 单位宽度预张力是材料与厚度的事，留给说明/报告，不写回 IR（IR 只带应变）。
 *
 * 派生是公开入口（文档校验器不一定在每个路径上跑），所以这里再挡一次：
 * 非有限 / ≤ −1 直接失败，绝不把 NaN 写进单元属性。
 */
function tensionMembranePrestrain(
  member: StructMember,
  section: SurfaceSection,
): readonly [number, number] {
  const raw: readonly unknown[] = [section.prestrainX, section.prestrainY]
  const names = ['prestrainX', 'prestrainY'] as const
  const out: [number, number] = [0, 0]
  for (let i = 0; i < 2; i += 1) {
    const value = raw[i]
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(
        `surface-tension-membrane-prestrain-invalid: 构件 ${member.id} 引用的面截面 ` +
          `${section.name}（id ${section.id}）的 ${names[i]}=${describeValue(value)} 非法：` +
          '张拉膜预张力是面内**无应力应变**（无量纲有限数，负值 = 预张）。',
      )
    }
    if (value <= -1) {
      throw new Error(
        `surface-tension-membrane-prestrain-invalid: 构件 ${member.id} 引用的面截面 ` +
          `${section.name}（id ${section.id}）的 ${names[i]}=${value} 必须 > −1：` +
          '初始应变 −1 对应零尺寸的无应力构形，张拉膜无法定义。',
      )
    }
    out[i] = value
  }
  return out
}

/**
 * 非张拉膜行为引用**带预张力**的面截面 → 显式失败。
 *
 * 预张力只对张拉膜有语义：壳 / 板 / 普通膜读不到它，静默忽略会让用户以为
 * "设了预张力"、实际按零预张的线弹单元算。文档校验器会报同类 error；派生是
 * 公开入口，所以这里再挡一次。
 */
function assertNoSurfacePrestrain(member: StructMember, section: SurfaceSection): void {
  const has =
    (section.prestrainX !== undefined && section.prestrainX !== 0) ||
    (section.prestrainY !== undefined && section.prestrainY !== 0)
  if (!has) return
  throw new Error(
    `surface-prestrain-requires-tension-membrane: 构件 ${member.id}（${member.kind}）的面刚度行为是 ` +
      `${memberSurfaceBehavior(member)}，但它引用的面截面 ${section.name}（id ${section.id}）` +
      '带 prestrainX / prestrainY（张拉膜预张力）。预张力只对 behavior=tension-membrane 生效；' +
      '壳 / 板 / 普通膜读不到它，静默忽略会让"设了预张力"与"实际零预张"同时成立。' +
      '请把该面的行为改成 tension-membrane，或清掉该截面的预张力字段。',
  )
}

/* ─────────────── 变截面：桩号 → 分段截面（阶梯化）─────────────── */

/** 一个已解析的桩号：归一化位置 + 截面定义 + 已算好的换算特性 + 参考材料。 */
interface ResolvedTaperStation {
  readonly at: number
  readonly section: FrameSection
  readonly geometry: SectionGeometryProps
  readonly material: ResolvedMaterial
}

/**
 * 段中点截面：可能是"两端截面插值"出来的，不一定是文档里的某一条定义。
 *
 * `section` 只用于追溯（`props.section` / `props.sectionId`）与自定义
 * `propsFor`；真正的刚度特性由 `geometry` 给出（尺寸插值路径下与按 `section`
 * 现算一致）。
 */
interface PlannedFrameSection {
  readonly id: string
  readonly name: string
  readonly section: FrameSection
  readonly geometry: SectionGeometryProps
}

/** 一个计划好的分段：参数区间与**段中点**处的截面。 */
interface TaperSegmentPlan {
  readonly startAt: number
  readonly endAt: number
  readonly section: PlannedFrameSection
}

/** 一个变截面构件的离散计划。 */
interface TaperPlan {
  /** 沿杆长从 i 端到 j 端的结点参数（长度 = 段数 + 1，首 0 末 1）。 */
  readonly ats: readonly number[]
  readonly segments: readonly TaperSegmentPlan[]
  /** 整根构件共用的参考材料（v8：E / ρ 来自截面的材料，不来自构件）。 */
  readonly material: ResolvedMaterial
}

/**
 * 校验并解析变截面桩号（v8：截面 id 是字符串，材料由截面承载）。
 *
 * 派生是公开入口（文档校验器不一定在每个路径上跑），所以这里把校验器的口径
 * **再挡一次**并给出与派生相关的可操作文案：缺桩号、乱序、端部缺失、截面悬空
 * 都会让细分失去依据，必须显式失败而不是猜一种外推。
 */
function resolveTaperStations(
  member: StructMember,
  taper: unknown,
  sections: readonly FrameSection[],
  materialById: ReadonlyMap<string, ResolvedMaterial>,
): { readonly kind: TaperKind; readonly stations: readonly ResolvedTaperStation[] } {
  const label = `构件 ${member.id}（${member.kind}）的 taper`
  // 面派生 shell4 / 只导荷，体块按顶点常刚度：它们都没有"沿杆长变截面"
  // 的细分语义，硬按框架切开会让用户以为变截面生效。
  if (!isFrameKind(member.kind)) {
    throw new Error(
      `taper-member-kind-unsupported: ${label}：变截面只对框架（kind=frame）有意义；` +
        '面派生 shell4（没有沿杆长），体块按顶点常刚度（没有变截面语义）。' +
        '请把 kind 改成 frame，或删除 taper。',
    )
  }
  if (!isRecord(taper)) {
    throw new Error(
      `document-malformed: ${label} 必须是对象（实际 ${describeValue(taper)}）；` +
        '请按 `{ kind, stations }` 给出变截面定义。',
    )
  }
  const kind: unknown = taper['kind']
  if (!isTaperKind(kind)) {
    throw new Error(
      `taper-kind-unknown: ${label} 的 kind=${describeValue(kind)} 不被识别；` +
        '可用值：linear（桩号间线性插值截面参数）/ stepped（取下侧桩号的截面）。',
    )
  }

  const rawStations: unknown = taper['stations']
  if (!Array.isArray(rawStations) || rawStations.length < 2) {
    throw new Error(
      `taper-stations-invalid: ${label}.stations 必须是至少 2 个桩号的数组（实际 ${describeValue(rawStations)}）；` +
        '变截面至少需要两端（at=0 与 at=1）的截面。',
    )
  }
  // 派生不依赖文档校验器：桩号数上限必须在这里**独立**再挡一次。只限
  // `taperSegments`（每两桩号份数）挡不住总段数——桩号数本身无上限时，
  // "64 份"的帽子可以被"很多桩号 × 64 份"绕过。
  if (rawStations.length > TAPER_STATION_MAX) {
    throw new Error(
      `taper-stations-too-many: ${label}.stations 有 ${String(rawStations.length)} 个桩号，` +
        `超过上限 ${String(TAPER_STATION_MAX)} 个；总段数 =（桩号数 − 1）× 每两桩号份数，` +
        '桩号过多会让单元数与自由度失去工程意义。' +
        '变截面只需要在截面变化处给桩号，桩号之间本来就是线性插值 / 阶梯化。',
    )
  }

  const stations: ResolvedTaperStation[] = []
  let previousAt: number | undefined
  for (const [index, entry] of rawStations.entries()) {
    const stationLabel = `${label}.stations[${index}]`
    if (!isRecord(entry)) {
      throw new Error(
        `document-malformed: ${stationLabel} 必须是桩号对象（实际 ${describeValue(entry)}）；` +
          '请按 `{ at, sectionId }` 给出。',
      )
    }
    const at: unknown = entry['at']
    if (typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at > 1) {
      throw new Error(
        `taper-station-at-invalid: ${stationLabel} 的 at=${describeValue(at)} 非法：` +
          '必须是 [0, 1] 内的有限数（0 = i 端，1 = j 端）。',
      )
    }
    if (previousAt !== undefined && !(at > previousAt)) {
      throw new Error(
        `taper-stations-order: ${stationLabel} 的 at=${formatNumber(at)} 未严格大于前一个桩号 ` +
          `at=${formatNumber(previousAt)}；桩号必须按 at 严格升序（重复或倒序会让分段重叠/倒序）。`,
      )
    }
    const sectionId: unknown = entry['sectionId']
    if (typeof sectionId !== 'string' || sectionId.length === 0) {
      throw new Error(
        `taper-station-section-invalid: ${stationLabel} 的 sectionId=${describeValue(sectionId)} ` +
          '必须是非空字符串（如 sec-1）；v8 的截面 id 是字符串。',
      )
    }
    const section = sections.find((candidate) => candidate.id === sectionId)
    if (section === undefined) {
      throw new Error(
        `taper-section-missing: ${stationLabel} 引用了不存在的框架截面 ${JSON.stringify(sectionId)}；` +
          '请先补上截面定义，或把该桩号改引用到已有截面（变截面桩号只引用框架截面）。',
      )
    }
    // 组合截面不能做变截面。原因不是"还没实现"，而是**没有唯一正确的插值**：
    // A_eq/I_eq 是 n_i = E_i/E_ref 加权的换算量，沿杆长插值特性会把换算关系
    // 与几何关系一起抹平；而插值"几何尺寸"又会改变各分区的相对位置 / 材料比。
    // P3 的组合截面模块（塑性 / 非线性 / 变截面）再定义这个能力。
    if (isCompositeSection(section)) {
      throw new Error(
        `taper-composite-unsupported: ${stationLabel} 引用了组合截面「${section.name}」（id ${section.id}）；` +
          '变截面（taper）当前**不支持组合截面**：A_eq/I_eq 是 n_i = E_i/E_ref 的换算量，' +
          '沿杆长既不能安全地插值尺寸（会改变各分区材料比与形心），也不能插值特性' +
          '（会把换算关系抹平）。请把该构件改成两端各一段常截面构件（每段单独设截面），' +
          '或先用单一材料截面做变截面分析。',
      )
    }
    const material = materialOfFrameSection(section, materialById)
    stations.push({
      at,
      section,
      geometry: frameSectionGeometry(section, materialById),
      material,
    })
    previousAt = at
  }

  // 端点必须精确是 0 / 1：允许近似会派生出长度 ~1e-9·L 的退化单元，刚度矩阵病态
  // 而结果"看起来正常"。
  const firstStation = stations[0]
  const lastStation = stations[stations.length - 1]
  // 上面的长度检查保证至少 2 个桩号，首末元素一定存在。
  if (firstStation === undefined || lastStation === undefined) {
    throw new Error(`派生内部不一致：${label} 解析后不足 2 个桩号；请报告这个缺陷。`)
  }
  if (firstStation.at !== 0 || lastStation.at !== 1) {
    throw new Error(
      `taper-stations-endpoints: ${label}.stations 必须包含 at=0 与 at=1（实际首 ${formatNumber(firstStation.at)}、` +
        `末 ${formatNumber(lastStation.at)}）；缺端部桩号时端部截面只能靠外推猜，派生不替用户选外推规则。`,
    )
  }

  return { kind, stations }
}

/** 每两个桩号之间的细分份数（缺省 4；必须是 1–64 的整数）。 */
function resolveTaperSegments(member: StructMember, rawSegments: unknown): number {
  if (rawSegments === undefined) return TAPER_DEFAULT_SEGMENTS
  if (
    typeof rawSegments !== 'number' ||
    !Number.isInteger(rawSegments) ||
    rawSegments < TAPER_MIN_SEGMENTS ||
    rawSegments > TAPER_MAX_SEGMENTS
  ) {
    throw new Error(
      `taper-segments-invalid: 构件 ${member.id} 的 taperSegments=${describeValue(rawSegments)} 非法：` +
        `必须是 ${TAPER_MIN_SEGMENTS}–${TAPER_MAX_SEGMENTS} 的整数（每两个桩号之间的细分份数）。`,
    )
  }
  return rawSegments
}

/** 两端截面能否走"插值尺寸参数"这条路（同形状、各 1 个 part、无 offset、同材料）。 */
function canInterpolateParams(a: FrameSection, b: FrameSection): boolean {
  if (a.kind !== 'uniform' || b.kind !== 'uniform') return false
  const partA = a.parts[0]
  const partB = b.parts[0]
  if (partA === undefined || partB === undefined) return false
  if (a.parts.length !== 1 || b.parts.length !== 1) return false
  if (partA.shape !== partB.shape) return false
  // `rebar-layer` 的几何由"根数 + 位置表"表达，线性插值位置表没有工程含义。
  if (partA.shape === 'rebar-layer') return false
  if (partA.materialId !== partB.materialId) return false
  if (partA.offset !== undefined || partB.offset !== undefined) return false
  // 只有 `interpolatePart` 的 switch 真正实现了尺寸插值的形状才能走尺寸插值路径。
  // 此前这里对所有非 `rebar-layer` 的同形状 part 都返回 true，导致 `general`（显式
  // A/I/J）、`tee`、`channel`、`angle`、`zed` 的同形状变截面掉进 `interpolatePart`
  // 的 `default: throw`（`taper-section-params-mismatch`），连下方已有的
  // `interpolateSectionProperties` 特性线性插值兜底都走不到。这些形状返回 false，
  // 由 `taperSectionAtMidpoint` 转特性插值并给出近似 warning。
  if (
    partA.shape !== 'rect' &&
    partA.shape !== 'circle' &&
    partA.shape !== 'circle-tube' &&
    partA.shape !== 'rect-tube' &&
    partA.shape !== 'I' &&
    partA.shape !== 'box'
  ) {
    return false
  }
  return true
}

/** 逐键线性插值两端同形状 part 的几何尺寸。 */
function interpolatePart(
  a: FrameSection,
  b: FrameSection,
  t: number,
  memberId: number,
): FrameSection {
  const partA = a.parts[0]
  const partB = b.parts[0]
  if (partA === undefined || partB === undefined) {
    throw new Error(`派生内部不一致：构件 ${memberId} 的变截面插值缺少 part；请报告这个缺陷。`)
  }
  const lerp = (start: number, end: number): number => start + (end - start) * t
  const shape = partA.shape
  let part: typeof partA
  switch (shape) {
    case 'rect': {
      const other = partB as typeof partA
      part = { ...partA, width: lerp(partA.width, other.width), height: lerp(partA.height, other.height) }
      break
    }
    case 'circle': {
      const other = partB as typeof partA
      part = { ...partA, diameter: lerp(partA.diameter, other.diameter) }
      break
    }
    case 'circle-tube': {
      const other = partB as typeof partA
      part = {
        ...partA,
        outer: lerp(partA.outer, other.outer),
        thickness: lerp(partA.thickness, other.thickness),
      }
      break
    }
    case 'rect-tube': {
      const other = partB as typeof partA
      part = {
        ...partA,
        outer: lerp(partA.outer, other.outer),
        thickness: lerp(partA.thickness, other.thickness),
        height: lerp(partA.height ?? partA.outer, other.height ?? other.outer),
      }
      break
    }
    case 'I': {
      const other = partB as typeof partA
      part = {
        ...partA,
        height: lerp(partA.height, other.height),
        flangeWidth: lerp(partA.flangeWidth, other.flangeWidth),
        webThickness: lerp(partA.webThickness, other.webThickness),
        flangeThickness: lerp(partA.flangeThickness, other.flangeThickness),
        // v10：下翼缘宽/厚同样参与插值（不能只插值上翼缘）。
        bottomFlangeWidth: lerp(partA.bottomFlangeWidth, other.bottomFlangeWidth),
        bottomFlangeThickness: lerp(
          partA.bottomFlangeThickness,
          other.bottomFlangeThickness,
        ),
      }
      break
    }
    case 'box': {
      const other = partB as typeof partA
      part = {
        ...partA,
        width: lerp(partA.width, other.width),
        height: lerp(partA.height, other.height),
        wallThickness: lerp(partA.wallThickness, other.wallThickness),
      }
      break
    }
    default:
      throw new Error(
        `taper-section-params-mismatch: 构件 ${memberId} 的截面 part 形状 ${String(shape)} 不支持尺寸插值；` +
          '请改用 stepped，或让两端截面同形状。',
      )
  }
  return { ...a, parts: [part] }
}

/**
 * 两端截面**形状不同**（或含组合 / rebar）时，改为线性插值截面特性 A/Iu/Iv/J。
 *
 * 这是**近似**：截面特性对尺寸是非线性的，两端形状不同又没有共同的尺寸参数可比，
 * 线性插值特性是唯一可行的做法。调用方必须同时产生一条 warning（见
 * {@link planTaperedMember}），让"这段构件的截面是插值近似"留在结果里。
 */
function interpolateSectionProperties(
  a: ResolvedTaperStation,
  b: ResolvedTaperStation,
  t: number,
  label: string,
): SectionGeometryProps {
  const lerp = (start: number, end: number): number => start + (end - start) * t
  if (a.geometry.principalAngle !== b.geometry.principalAngle) {
    throw new Error(
      `taper-principal-angle-mismatch: ${label}：截面「${a.section.name}」的主轴转角 ` +
        `${formatNumber(a.geometry.principalAngle)} 与「${b.section.name}」的 ` +
        `${formatNumber(b.geometry.principalAngle)} 不同；变截面不支持主轴转角沿杆长插值` +
        '（跨 ±π/2 的插值没有唯一含义）。请统一两端截面。',
    )
  }
  return {
    A: lerp(a.geometry.A, b.geometry.A),
    Iv: lerp(a.geometry.Iv, b.geometry.Iv),
    Iw: lerp(a.geometry.Iw, b.geometry.Iw),
    J: lerp(a.geometry.J, b.geometry.J),
    Asv: lerp(a.geometry.Asv, b.geometry.Asv),
    Asw: lerp(a.geometry.Asw, b.geometry.Asw),
    // 插值截面没有"唯一"的壁厚 / 纤维距离，截面模量不写（不猜）。
    Wv: undefined,
    Ww: undefined,
    WplV: undefined,
    WplW: undefined,
    principalAngle: a.geometry.principalAngle,
    centroidOffset: a.geometry.centroidOffset,
    massPerLength: lerp(a.geometry.massPerLength, b.geometry.massPerLength),
    composite: undefined,
  }
}

/**
 * 段中点处的截面。
 *
 * - `stepped`：取下侧桩号的截面（阶梯化）；
 * - `linear`：同形状走尺寸插值 + 形状公式；否则走特性插值并记一条 warning。
 */
function taperSectionAtMidpoint(
  member: StructMember,
  kind: TaperKind,
  a: ResolvedTaperStation,
  b: ResolvedTaperStation,
  localT: number,
  materialById: ReadonlyMap<string, ResolvedMaterial>,
  warnings: DerivationWarning[],
  warnedPairs: Set<string>,
): PlannedFrameSection {
  if (kind === 'stepped') {
    return { id: a.section.id, name: a.section.name, section: a.section, geometry: a.geometry }
  }
  const label = `构件 ${member.id} 的变截面桩号区间（截面「${a.section.name}」→「${b.section.name}」）`
  if (canInterpolateParams(a.section, b.section)) {
    // 名字写明是插值得到的截面：结果与计算书里能一眼看出"这一段不是文档里的某个截面"。
    const section: FrameSection = {
      ...interpolatePart(a.section, b.section, localT, member.id),
      name: `${a.section.name} → ${b.section.name}`,
    }
    return {
      id: a.section.id,
      name: section.name,
      section,
      geometry: frameSectionGeometry(section, materialById),
    }
  }
  const geometry = interpolateSectionProperties(a, b, localT, label)
  const code = 'taper-section-property-interpolation'
  const pairKey = `${a.section.kind}→${b.section.kind}`
  if (!warnedPairs.has(pairKey)) {
    warnedPairs.add(pairKey)
    warnings.push({
      code,
      member: member.id,
      message:
        `${label}：两端截面不支持尺寸参数插值（零件形状 ` +
        `${a.section.parts.map((part) => part.shape).join('+')} → ${b.section.parts.map((part) => part.shape).join('+')}），` +
        '派生改为**线性插值截面特性**（A/Iu/Iv/J）。这是近似：截面特性对尺寸是非线性的，' +
        '插值特性在两端之间会与"真实变截面"有偏差；' +
        '若两端截面形状支持尺寸插值，请补齐对应尺寸参数以走上尺寸插值路径。',
    })
  }
  return {
    id: a.section.id,
    name: `${a.section.name} → ${b.section.name}`,
    section: a.section,
    geometry,
  }
}

/**
 * 变截面构件的离散计划：沿杆长切段、每段取段中点截面。
 *
 * ## 分段方式
 *
 * 相邻桩号之间切 `taperSegments` 段（总段数 =（桩号数−1）× `taperSegments`），
 * 段中点的截面决定该段刚度。结点参数在桩号处**精确取桩号值**（而不是浮点累加），
 * 相邻桩号两侧不会出现差 1e-16 的两个近重合结点。
 *
 * ## 材料口径（v8）
 *
 * v8 的构件没有 `materialId`，E / ρ 来自截面的 parts。变截面构件的各桩号
 * 截面**必须指向同一个参考材料**：整根构件在 IR 里只有一个 `E` 与 `density`，
 * 两端不同材料时"取哪一端"都会静默改变刚度 / 自重。需要沿杆长变材料时，
 * 请把它拆成多根构件（每根一个材料）。
 *
 * ## 为什么取段中点
 *
 * 阶梯化后每段是常截面：取段中点截面让该段刚度在"中点误差为零"，两端各偏
 * 半个段长且符号相反——这是二阶精度的近似（中心取点），比取段首/段末（一阶）
 * 收敛更快，也是"同一份文档两次派生逐位一致"的确定性来源。
 */
function planTaperedMember(
  member: StructMember,
  taper: unknown,
  rawSegments: unknown,
  sections: readonly FrameSection[],
  materialById: ReadonlyMap<string, ResolvedMaterial>,
  warnings: DerivationWarning[],
): TaperPlan {
  const { kind, stations } = resolveTaperStations(member, taper, sections, materialById)
  const material = stations[0]?.material
  if (material === undefined) {
    throw new Error(`派生内部不一致：构件 ${member.id} 的变截面没有桩号；请报告这个缺陷。`)
  }
  for (const station of stations) {
    if (station.material.id !== material.id) {
      throw new Error(
        `taper-material-mismatch: 构件 ${member.id} 的变截面桩号截面 «${station.section.name}» ` +
          `引用了材料 ${JSON.stringify(station.material.id)}，与首桩号的 ${JSON.stringify(material.id)} 不同；` +
          'v8 的 E / ρ 来自截面材料，整根构件只有一个 E 与 density。' +
          '请让所有桩号截面引用同一材料，或把变截面拆成多根构件（每根一个材料）。',
      )
    }
  }
  const segmentsPerInterval = resolveTaperSegments(member, rawSegments)
  // 总段数上限：桩号数与份数各自都在上限内时，乘积仍可把一根构件推到数千单元
  // （64 × 64 = 4096），所以总段数单独再挡一次。与文档校验器各自独立——
  // 派生是公开入口，文档校验不一定在每条路径上都跑过。
  const totalSegments = (stations.length - 1) * segmentsPerInterval
  if (totalSegments > TAPER_TOTAL_SEGMENTS_MAX) {
    throw new Error(
      `taper-total-segments-exceeded: 构件 ${member.id} 的变截面细分总段数 ${String(totalSegments)}` +
        `（（${String(stations.length)} 桩号 − 1）× ${String(segmentsPerInterval)} 份）` +
        `超过上限 ${String(TAPER_TOTAL_SEGMENTS_MAX)} 段；每段都会派生一个单元与结点，` +
        '总段数失控会把"能不能算"退化成内存问题。' +
        '请在截面变化处给桩号并降低 taperSegments，而不是靠堆桩号 / 份数提高精度。',
    )
  }

  const first = stations[0]
  const last = stations[stations.length - 1]
  if (first === undefined || last === undefined) {
    throw new Error(`派生内部不一致：构件 ${member.id} 的桩号解析结果为空；请报告这个缺陷。`)
  }
  // 结点参数从 i 端（at=0）开始，每段追加它自己的末端参数；桩号处精确取桩号值。
  const ats: number[] = [first.at]
  const segments: TaperSegmentPlan[] = []
  // 同一形状对在整根构件上只报一次警告（不随段数刷屏）。
  const warnedPairs = new Set<string>()

  for (let index = 0; index + 1 < stations.length; index += 1) {
    const a = stations[index]
    const b = stations[index + 1]
    if (a === undefined || b === undefined) {
      throw new Error(`派生内部不一致：构件 ${member.id} 的桩号列表有空洞；请报告这个缺陷。`)
    }
    const span = b.at - a.at
    for (let step = 0; step < segmentsPerInterval; step += 1) {
      // 桩号处精确取端点值：`a.at + span` 的浮点结果可能不是 `b.at`，直接用 `b.at`
      // 保证相邻桩号两侧共享同一个参数、同一个结点。
      const startAt = step === 0 ? a.at : a.at + (span * step) / segmentsPerInterval
      const endAt =
        step === segmentsPerInterval - 1 ? b.at : a.at + (span * (step + 1)) / segmentsPerInterval
      const midAt = (startAt + endAt) / 2
      const localT = span === 0 ? 0 : (midAt - a.at) / span
      const section = taperSectionAtMidpoint(
        member,
        kind,
        a,
        b,
        localT,
        materialById,
        warnings,
        warnedPairs,
      )
      segments.push({ startAt, endAt, section })
      ats.push(endAt)
    }
  }

  return { ats, segments, material }
}

/** 构件轴线（i → j 直线）上归一化参数 `at` 处的坐标。 */
function pointAtRatio(member: StructMember, at: number): Point3 {
  const memberPoints = memberPointsOrThrow(member)
  const first = memberPoints[0]
  const last = memberPoints[memberPoints.length - 1]
  if (first === undefined || last === undefined) {
    throw new Error(`派生内部不一致：构件 ${member.id} 缺少端点坐标；请报告这个缺陷。`)
  }
  return [
    first[0] + (last[0] - first[0]) * at,
    first[1] + (last[1] - first[1]) * at,
    first[2] + (last[2] - first[2]) * at,
  ]
}

/**
 * 默认派生规则。
 *
 *  - **梁 / 柱 → `frame3d`**（两结点空间刚架，Timoshenko 默认）；
 *    分析类型是 `nonlinear-static` **或 `arc-length`** 时改用
 *    **`frame3d-corotational`**（共旋单元，几何非线性：平衡在变形后构形上迭代）。
 *    两条路径共用共旋单元：弧长法只是把 λ 当未知量，单元与切线是同一套；
 *    **`p-delta` 仍用线性 `frame3d`**：二阶效应由求解器按轴力迭代几何刚度
 *    `K_g` 得到，派生不应该换成共旋单元——共旋单元的切线是给 Newton 大位移
 *    路径用的，拿去跑 P-Δ 会得到另一条分析路径的结果（内核也会明确拒绝）；
 *  - **板 / 墙 → `shell4`**（femrs 内核有 4 结点平壳：Q4 膜 + MITC4 板弯曲，
 *    每结点 6 自由度）；分析类型是 `nonlinear-static` **或 `arc-length`** 时改用
 *    **`shell4-corotational`**（共旋 MITC4 壳，几何非线性：平衡在变形后构形上迭代）。
 *    与梁柱同一个立场——"大位移分析"不能只让梁柱大位移、板墙仍是小位移；
 *    两条路径共用共旋壳，弧长法只是把 λ 当未知量。
 *    **`p-delta` 仍用线性 `shell4`**：二阶效应由求解器按轴力迭代几何刚度 `K_g`
 *    得到，共旋壳的切线只对 Newton 大位移路径有意义；
 *    `p-delta` / `linear` / `modal` / `buckling` / `time-history` / `response-spectrum`
 *    下板墙一律是线性 `shell4`。壳需要 4 个结点，所以板/墙构件必须给 `corners`
 *    角点（见 {@link surfaceCorners}）与带 `params.thickness` 的截面；
 *  - **其余种类显式失败**：支撑 / 桁架杆需要只受轴力的单元（femrs 有 `truss`，
 *    本适配层尚未接通），基础需要弹簧/实体；按 `frame3d` 算会多出不存在弯矩，
 *    "看起来能算、实际错了"，所以不猜。
 *
 * ## `nonlinear-static` / `arc-length` 下换共旋版本的单元（一份清单）
 *
 * | 构件种类 | 其它分析类型 | `nonlinear-static` / `arc-length` |
 * |---|---|---|
 * | 梁 / 柱（无塑性铰） | `frame3d` | **`frame3d-corotational`** |
 * | 梁 / 柱（`plasticHinge`） | `frame3d` | `frame3d-plastic`（仅 `nonlinear-static`；`arc-length` 仍是共旋 + warning） |
 * | 板 / 墙 | `shell4` | **`shell4-corotational`** |
 * | Link / 支座 | `link` / — | 不变 |
 * | 体块（solid） | `hex8`（8 点）/ `tet4`（4 点） | 几何：`hex8-tl`；材料：`hex8-j2`（8 点，tet4 拒绝） |
 * | load-only 虚面 | 不派生单元 | 不派生单元 |
 *
 * 不在这张表里的种类（支撑 / 桁架杆 / 基础）默认规则一律显式失败：它们需要只受轴力
 * 或弹簧/实体单元，按梁柱或壳偷算会多出/错配刚度。`p-delta` 不换共旋单元（二阶效应
 * 由求解器按轴力迭代 `K_g`）；派生层当前也不会把任何构件派生成 `truss-corotational`。
 *
 * ⚠️ `elementTypeFor` 与 `propsFor` 是**一对**：默认规则按构件种类（梁柱再叠加分析类型）
 * 决定单元类型，`propsFor` 也按构件种类决定属性分支。自定义规则只改其中一个，
 * 会得到"单元类型要 shell4 / shell4-corotational、属性却按梁算"的模型——适配层会在
 * 缺 `thickness` 时显式失败。共旋梁柱与线性 frame3d 共用梁属性分支
 * （`E/A/Iu/Iv/J/bDir/hDir/nu`）、共旋壳与线性 shell4 共用壳属性分支
 * （`E/nu/thickness/density`），因此"换分析类型只换类型"不会改变 props 形状。
 */
export const DEFAULT_RULES: DerivationRules = {
  elementTypeFor: (member, analysisType, nonlinearity = 'geometric') => {
    // 索：**永远**是 cable 单元（只受拉 + 几何非线性）。不按分析类型换型——
    // 线性 / 模态等路径在悬链线预加载参考平衡上线性化（内核 solve_preload_equilibrium），
    // 尚未接通的路径由 IR 校验报 `cable-requires-nonlinear`；派生层不静默退回
    // frame/truss（那会把"不追踪松弛"的结果伪装成索的结果）。
    if (isCableKind(member.kind)) return CABLE_ELEMENT_TYPE.id
    if (isFrameKind(member.kind)) {
      // 大位移必须用共旋单元：线性 frame3d 的切线在零构形上取一次就固定，
      // 用它跑非线性求解等价于一根线性 Euler–Bernoulli 梁，大位移下结果无意义。
      // 两种单元共用同一套 props（E/A/Iu/Iv/J/bDir/hDir/nu），所以只换类型即可。
      //
      // 塑性铰是**材料**非线性（小位移），与共旋单元互斥：同一根构件不能既大位移
      // 又按集中铰屈服（内核没有同时具备两者的单元）。声明了 plasticHinge 的构件
      // 优先走 frame3d-plastic——它的推导前提是"几何变形足够小，二阶效应可忽略"；
      // 需要 P-Δ / 大位移时不要设塑性铰（或改用纤维截面）。
      if (analysisType === 'nonlinear-static' && member.plasticHinge !== undefined) {
        return FRAME3D_PLASTIC_ELEMENT_TYPE.id
      }
      // 弧长法**不**走塑性铰：集中塑性铰是小位移材料非线性，内核只把它接在
      // solveNonlinear 的 Newton 路径上；弧长入口没有对应的塑性状态量。
      // 设了铰的构件在 arc-length 下派生普通共旋单元，并由派生/文档校验给 warning
      // ——不静默忽略，也不擅自换分析路径。
      return analysisType === 'nonlinear-static' || analysisType === 'arc-length'
        ? FRAME3D_COROTATIONAL_ELEMENT_TYPE.id
        : 'frame3d'
    }
    if (isSurfaceKind(member.kind)) {
      // 三角面（3 个 corners）按行为与角点数选单元：shell → shell3、plate →
      // plate3、membrane → membrane3（非线性 / 弧长时板 / 膜派共旋三角版，P4.2b）。
      // `none`（只导荷）不派生单元，正常派生入口会在选型前跳过它；被直接
      // 调用时由 `case 'none'` 显式拒绝，不伪装成任何刚度单元。
      //
      // 缺 / 畸形 corners（`undefined`）按 4 处理：选型只是给出类型名，
      // `surfaceCorners` 随后会给出可操作错误，不在这里重复裁决。
      const cornerCount = surfaceCornerCount(member.corners) ?? 4
      const behavior = memberSurfaceBehavior(member)
      switch (behavior) {
        case 'shell':
          // 三角面（3 结点）与四角面同一套分析类型选型：linear / modal / 屈曲 /
          // P-Δ / 时程 / 反应谱用线性 shell3；nonlinear-static / arc-length 用
          // 共旋 shell3-corotational。
          if (cornerCount === 3) {
            return analysisType === 'nonlinear-static' || analysisType === 'arc-length'
              ? SHELL3_COROTATIONAL_ELEMENT_TYPE.id
              : SHELL3_ELEMENT_TYPE.id
          }
          // 与框架同一个立场：几何非线性分析里"只让框架大位移、面仍是小位移"
          // 会让"面大位移"名不副实。内核自 `addShell4Corotational` 起有了共旋
          // MITC4 壳，两条非线性路径（力控制的 nonlinear-static 与 λ 未知量的
          // arc-length）都换它。
          //
          // p-delta **不**换：它的二阶效应来自线性刚度 + 几何刚度 K_g 迭代，
          // 共旋壳的切线只对 Newton 大位移路径有意义（内核 P-Δ 也不接受共旋单元）。
          // 两种壳共用同一套 props（E/ν/t/density）与同一套面荷载分量语义，
          // 所以"换分析类型只换单元类型"不会改变 props 形状。
          return analysisType === 'nonlinear-static' || analysisType === 'arc-length'
            ? SHELL4_COROTATIONAL_ELEMENT_TYPE.id
            : SHELL4_ELEMENT_TYPE.id
        case 'none':
          throw surfaceNoneHasNoElement(member)
        case 'plate':
          return plateMembraneTypeFor(member, 'plate', analysisType, cornerCount)
        case 'membrane':
          return plateMembraneTypeFor(member, 'membrane', analysisType, cornerCount)
        case 'tension-membrane':
          return tensionMembraneTypeFor(member, analysisType, cornerCount)
      }
    }
    if (isSolidKind(member.kind)) {
      // 4 点 → tet4、8 点 → hex8；非线性路径按 nonlinearity 选 hex8-tl / hex8-j2
      // （modal 映射为 linear，走线性实体）。
      return solidTypeFor(member, analysisType, nonlinearity)
    }
    throw new Error(
      `默认派生规则不支持构件种类 ${String(member.kind)}（构件 ${member.id}）：` +
        '通用层的构件种类只有 frame / surface / solid（ADR-0028）。' +
        '请升级程序，或自定义 DerivationRules。',
    )
  },
  propsFor: (
    member,
    { section, material, materials, analysisType, nonlinearity, sectionGeometry },
  ) => {
    // 索：只有 A 与 ε0（E / density 由 elementPropsFor 统一补）。
    // 索截面不是 FrameSection，不能走下面的 sectionProps / 形状注册表。
    if (isCableKind(member.kind)) {
      // 派生是公开入口，不能假设文档校验器已跑过；cable 专属字段在这里再挡一次。
      assertNoCableForbiddenFields(member)
      if (section === undefined || !isCableSection(section)) {
        throw new Error(
          `cable-section-category-mismatch: 构件 ${member.id}（cable）必须引用索截面` +
            `（cableSections：材料 + 面积），实际拿到 ` +
            (section === undefined ? 'undefined' : `family=${String(section.family)}`) +
            '；索没有 I / J，不能借用框架截面。',
        )
      }
      const prestrain = memberPrestrain(member)
      return {
        section: section.name,
        sectionId: section.id,
        A: section.area,
        // 预应变只写非零值：缺省 / 0 的索 IR 逐位不变（与"不写键"同义）。
        ...(prestrain === 0 ? {} : { prestrain }),
      }
    }
    // 体块：刚度只由 E / ν 与 vertices 决定，没有截面、没有 bDir/hDir/厚度。
    // 先走体块分支再检查 section，避免把"体块没有截面"误报成缺少截面。
    if (isSolidKind(member.kind)) {
      assertNoSolidOrientation(member)
      assertNoPlasticHinge(member)
      return solidProps(material, nonlinearity)
    }
    if (section === undefined) {
      throw new Error(
        `派生内部不一致：构件 ${member.id}（${member.kind}）不是体块，却没有解析到截面；` +
          '请报告这个缺陷。',
      )
    }
    // 面走壳分支：只给 E/ν/t，不碰截面特性（面用不上 A/Iu/Iv/J）。
    if (isSurfaceKind(member.kind)) {
      const behavior = memberSurfaceBehavior(member)
      if (behavior === 'none') throw surfaceNoneHasNoElement(member)
      // 纯板 / 纯膜与壳共用同一套 props（E / ν / thickness / density）：
      // 刚度构成由单元类型决定，属性形状不随行为变。这里不把"行为"写进 props，
      // 否则"同一个面改行为"会改变 props 形状而不仅是单元类型。
      // 校验器已对面的 beta/offsets 报 error；派生是公开入口（见 AGENTS §3），
      // 不得不经校验器直接调用，所以这里再拦一次，绝不静默忽略。
      assertNoSectionOrientation(member)
      // 塑性铰同理：面没有集中铰，直接调 propsFor 也不能静默吞掉这个字段。
      assertNoPlasticHinge(member)
      if (!isSurfaceSection(section)) {
        throw new Error(
          `surface-section-category-mismatch: 构件 ${member.id}（${member.kind}）拿到了框架 / 体块截面 ` +
            `${section.name}（id ${section.id}）；面构件必须引用面截面（surfaceSections）。`,
        )
      }
      // 张拉膜（P4-B）：同一套壳 props（E / ν / thickness / density），另加
      // 面内**预张力**（来自面截面的 prestrainX/Y，无量纲、负值 = 预张）。
      // 只对 tension-membrane 读：其它行为引用带预张力的截面由文档校验报 error，
      // 这里再挡一次（派生是公开入口）。
      if (memberSurfaceBehavior(member) === TENSION_MEMBRANE_SURFACE_BEHAVIOR) {
        const [prestrainX, prestrainY] = tensionMembranePrestrain(member, section)
        return {
          ...shellProps(member, section, material),
          // 零预张不写键：缺省 / 0 的张拉膜 IR 逐位不变。
          ...(prestrainX === 0 ? {} : { prestrainX }),
          ...(prestrainY === 0 ? {} : { prestrainY }),
        }
      }
      // 非张拉膜行为引用带预张力的面截面：显式失败（不静默忽略预张力）。
      assertNoSurfacePrestrain(member, section)
      return shellProps(member, section, material)
    }
    if (!isFrameKind(member.kind)) {
      throw new Error(
        `默认派生规则不支持构件种类 ${String(member.kind)}（构件 ${member.id}）：` +
          '通用层的构件种类只有 frame / surface / solid（ADR-0028）。',
      )
    }
    // 框架构件拿到面 / 体块截面：类型上不该发生（调用方按 member.kind 选集合），
    // 但 DerivationRules 是公开扩展点，自定义规则可能把几集合搞混。派生
    // fail-closed 并点名"哪一类截面"，而不是按厚度猜 A/Iu/Iv/J（ADR-0059）。
    if (!isFrameSection(section)) {
      throw new Error(
        `frame-section-category-mismatch: 构件 ${member.id}（${member.kind}）拿到了` +
          `${isSolidSection(section) ? '体块截面' : '面截面'} ${section.name}（id ${section.id}）；` +
          '面 / 体块截面派生不出框架需要的 A/Iu/Iv/J。请给该构件引用 frameSections 里的框架截面。',
      )
    }
    // 组合截面 + 非线性 / 塑性：**显式拒绝**（P3 再做）。
    //
    // 换算截面法只对线弹性成立：`EA = E_ref·A_eq`、`EI = E_ref·I_eq` 是把
    // 各材料的本构"折算"到参考材料上；一旦进入材料非线性（塑性铰 / J2）或
    // 大位移迭代，各分区的真实应力状态不同，单一换算刚度不再是切线刚度。
    // 共旋单元 / 塑性铰单元的参数表也只接受单材料 A/I/J，静默按月折算会把
    // 组合截面的塑性发展与内力重分布算错。等 P3 的截面模块（纤维 / 分层）
    // 接通后再放开。p-delta 仍是线弹性几何二阶（刚度用同一套换算值），不受影响。
    if (
      isCompositeSection(section) &&
      (analysisType === 'nonlinear-static' ||
        analysisType === 'arc-length' ||
        analysisType === 'pushover')
    ) {
      throw new Error(
        `composite-section-nonlinear-unsupported: 构件 ${member.id}（${member.kind}）的组合截面 ` +
          `「${section.name}」（id ${section.id}）不能用于 ${analysisType} 分析。` +
          '换算截面（EA = E_ref·A_eq、EI = E_ref·I_eq）只对**线弹性**成立：' +
          '材料非线性（塑性铰 / J2）与大位移迭代需要按分区跟踪真实应力 / 切线刚度，' +
          '本期的组合截面还没有纤维 / 分层模型。请把该工况改回线性静力 / 模态 / 屈曲 / ' +
          'p-delta（弹性二阶），或把截面换成单一材料截面；组合截面的塑性 / 非线性在 P3 接通。',
      )
    }
    const beta = memberBeta(member)
    const offsets = memberOffsets(member)
    // 截面方向（相对模型坐标系）：宽沿 u、高沿 v，并已叠加 `beta`。
    // 局部轴是求解器相关的，所以这里给的是**全局方向**，
    // 由求解器适配层投影到它自己的局部轴上。
    //
    // `sectionProps` 同时把 `Iy/Iz/Iyz`（局部 y/z 系）写进 props：适配层有这组
    // 键时直接使用，不再按 bDir/hDir 投影（见 `bio-struct-solver-femrs`）。
    const frame = defaultSectionFrame(member)
    return {
      // 人读的截面名 + 引用 id，保留下来便于结果与计算书追溯。
      section: section.name,
      sectionId: section.id,
      // 参考材料是截面 parts 的材料（`material`）：组合截面按它折算，均匀截面也用它——
      // 两条路径共用同一个 E 来源，不会出现"截面说钢、构件是混凝土"。
      ...sectionProps(section, materials, beta, sectionGeometry),
      bDir: frame.w,
      hDir: frame.v,
      // 塑性铰只在 nonlinear-static 下生效：其它分析类型下 elementTypeFor 返回
      // 普通单元，`plastic` 写进 props 会变成一个没人解释的键（还会白改哈希）。
      ...(analysisType === 'nonlinear-static' && member.plasticHinge !== undefined
        ? plasticHingeProps(member)
        : {}),
      // 端部刚臂偏移（全局坐标）：**零偏移不写键**，让缺省文档的 IR 逐位不变。
      ...(offsets.i === undefined || isZeroVector(offsets.i)
        ? {}
        : { offI: offsets.i }),
      ...(offsets.j === undefined || isZeroVector(offsets.j)
        ? {}
        : { offJ: offsets.j }),
      // 泊松比 ν 决定剪切模量 `G = E/(2(1+ν))`，同时用于剪切变形与扭转刚度 `GJ`。
      //
      // ⚠️ 缺省链（**材料没给就不写这个键**，不是派生替它编一个值）：
      //   材料没给 ν → props 里没有 `nu` → femrs 的 `addFrame3D` 用它自己的
      //   兼容缺省 0.3（`nu.unwrap_or(0.3)`，仅 wasm 绑定层有）→ `G = E/(2·1.3)`。
      //   内核 `Frame3D::new` 本身要求调用方必填 ν，它没有缺省。
      //   派生不写 0.3 是为了让"这条结果用了缺省 ν"留在分析模型之外——
      //   一旦写进 IR，就再也分不清它是材料给的还是派生猜的。
      ...(material.nu === undefined ? {} : { nu: material.nu }),
    }
  },
  nodeTolerance: 1e-6,
  dofs: FRAME3D_DOFS,
  // 指纹按"派生规则集"递增：任何改变 IR 形状或数值的规则变更都必须升一版，
  // 否则旧缓存会被当作"同一套规则算出来的"（结果按 inputHash 绑定输入，
  // 规则变了旧结果必须过期）。**只保留单一时间线**，每条只出现一次：
  //
  //  v1 → v2：截面 / 材料从字面量改为定义引用。
  //  v2 → v3：派生从"只有结点/单元"扩到约束、工况与组合。
  //  v3 → v4：荷载层引入样式 + 参与系数（样式展开、系数缩放、自重累加）。
  //  v4 → v5：单元 props 改按形状注册表算 A/Iu/Iv/J/W/As（Timoshenko 缺省，
  //           新增 ν 与主方向剪切面积 Asu/Asv，矩形 J 换 Saint-Venant 公式）。
  //  v5 → v6：截面 props 形状再变（不再有 b/h，多了 Wu/principalAngle/centroidOffset）。
  //  v6 → v7：复合截面按分区材料折算，新增 props.composite = { eRef, parts }。
  //  v7 → v8：板/墙开始派生成 shell4（单元类型集合、props 形状与面荷载口径都变了）。
  //  v8 → v9：面荷载接通壳单元（为板/墙派生 elementLoads 的局部 z 分量）。
  //  v9 → v10：分析类型进入 IR（linear 仍是缺省语义，不写进 IR）。
  //  v10 → v11：load-only 虚面不派生单元（面荷载改折成周边梁线荷载）；
  //             同版并入时程分析写进 IR（analysisOptions.timeHistory）。
  //  v11 → v12：变截面构件按桩号 + taperSegments 细分派生（elements /
  //             结点 / elementLoads / props 全变）。
  //  v12 → v13：analysisConfig.type = nonlinear-static 时梁/柱派生共旋单元
  //             （frame3d-corotational），单元类型集合与 inputHash 都变了。
  //  v13 → v14：上述三条合并后的规则集（v11 虚面/时程 + v12 变截面 + v13 共旋单元）。
  //  v14 → v15：文档层时程输入进入 IR（DocumentLoadCase.timeSeries 原样转写）
  //             + 非线性分析含板/墙时给出"板/墙仍是线性壳"的警告。
  //  v15 → v16：**截面朝向与端部刚臂进入派生语义**。`DocumentMember.beta`
  //             （绕自身轴转角，与 principalAngle 合成 `sectionAngle`）与
  //             `offsets` 现在会写进 props（`Iy/Iz/Iyz/sectionAngle`、`offI/offJ`）；
  //             同一份文档能派生出与 v15（对 principalAngle≠0 直接拒绝求解）
  //             完全不同的 IR。`beta=0` 且无偏移时 props 逐位不变，默认路径不受影响。
  //  v16 → v17：文档层 **Link**（两结点线性连接）进入派生：新增 `link` 单元类型、
  //             按坐标继续合并结点、`k1..k6` 写进 props。没有 Link 的文档 IR 逐位
  //             不变（旧文档的 inputHash 不受影响）；有 Link 的文档单元集合与
  //             输入哈希都变了，旧结果必须过期。
  //  v17 → v18：文档层 **P-Δ 迭代参数**（`analysisConfig.pDelta`）转写进 IR 的
  //             `analysisOptions.pDelta`；p-delta 文档的 IR 多出这一字段（只在
  //             用户真的给了参数时写），输入哈希随之改变。梁/柱在 p-delta 下仍是
  //             **线性 `frame3d`**（几何刚度由求解器按轴力迭代），没有 Link/参数
  //             的旧文档 IR 逐位不变。
  //  v18 → v19：文档层 **塑性铰**（`DocumentMember.plasticHinge`）进入派生：
  //             nonlinear-static 下梁/柱派生 `frame3d-plastic`（材料非线性、小位移），
  //             props 多出 `plastic = { myI, mzI, myJ, mzJ, alpha }`（省略的一端写
  //             `Infinity` = 不屈服）。其它分析类型下塑性铰被忽略并给 warning，
  //             IR 逐位不变（不写 `plastic` 键，不许白改哈希）。有塑性铰的文档
  //             单元类型与输入哈希都变了，旧结果必须过期。
  //  v19 → v20：**塑性截面模量** `WplU/WplV` 进入 props：形状公式算出的写、
  //             `properties` 显式给出的原样转写（`properties` 权威）。截面验算
  //             从此有消费路径（`M_p = W_pl·f_y` 的几何因子由派生提供）。
  //             按形状计算的截面 props 都多出这两个键，inputHash 必然改变；
  //             不提供 Wpl 的复合截面 props 不变。
  //  v20 → v21：**P-Δ 参数归一化**：等于 `DEFAULT_PDELTA`（20 / 1e-6）的项不再
  //             写进 IR，"省略"与"显式抄一遍缺省值"得到同一份 IR 与同一个
  //             inputHash（此前会得到两个，与 JSDoc 的承诺相反）。显式抄了缺省值
  //             的文档 IR 形状改变，旧结果必须过期；真正改过参数的文档 IR 不变。
  //  v21 → v22：**虚面导荷改为真实折线**。双向板（b/a < 2）在 45° 屈服线的折点处
  //             把周边梁细分为 2–3 段（两侧虚面取折点并集，最多 8 段），线荷载用
  //             `ElementLoad.ramp`（两端集度）表达三角形 / 梯形，不再折算成等效均布；
  //             单向板（b/a ≥ 2）仍是均布、单元不切分，IR 逐位不变。有双向虚面
  //             导荷的文档，单元 / 结点集合与 elementLoads 都变了，旧结果必须过期。
  //  v22 → v23：**斜杆截面轴修正**。此前非竖直杆的 `hDir` 直接取全局 Z，
  //             与杆轴不垂直 ⇒ 主惯性矩/剪切面积投影漏乘 `(ez·v)²`（3-4-5 斜杆只剩
  //             0.36·Iv，刚度静默偏软）。现在 `v = ex × u`（水平杆逐位不变），
  //             同时"是否竖直"的判据改为与内核同口径的绝对长度 `1e-12`。
  //             斜杆 IR 数值确实改变，旧缓存必须失效；水平/竖直杆哈希不变。
  //  v23 → v24：**弧长法分析类型**。`analysisConfig.type = arc-length` 时梁/柱派生
  //             **共旋单元**（与 nonlinear-static 同一套单元与切线），文档层
  //             `analysisConfig.arcLength` 转写进 IR 的 `analysisOptions.arcLength`
  //             （等于缺省值的项归一化掉）；IR 的 `analysisType` = `arc-length`。
  //             弧长法文档的单元集合与哈希都变了，旧结果必须过期；其它分析类型的
  //             IR 逐位不变（没有 arc-length 文档时新字段根本不出现）。
  //  v24 → v25：**温度荷载进入 IR**。`TemperatureLoad` 派生成 `LoadCase.temperatureLoads`
  //             （`{ element, dtUniform, dtGradient?, alpha, sectionDepth? }`），
  //             温差乘样式系数，α 走"荷载 → 材料 alphaT"缺省链，frame3d 的梯度
  //             带上截面高度。它**不进** `elementLoads.components`（温度是约束应变，
  //             不是 N/m）。没有温度荷载的文档 IR 逐位不变（新字段根本不出现）。
  //  反应谱（response-spectrum）**不单独提升版本**：此前派生虽然照写
  //             `analysisType`，但 IR 校验把它判成"未实现"、求解器也未声明支持，
  //             因此不可能存在可用的旧结果；其它分析类型的 IR 逐位不变。
  //             为一个不存在的旧结果提升指纹，只会让所有既有缓存无谓失效。
  //  v25 → v26：**板 / 墙在几何非线性下改用共旋壳**。`analysisType` =
  //             `nonlinear-static` / `arc-length` 时板 / 墙从线性 `shell4` 换成
  //             `shell4-corotational`（共旋 MITC4 壳），IR 的单元类型集合与
  //             inputHash 都变了——旧结果按"线性壳"算出来，必须过期。
  //             同时删掉不再成立的 `shell-linear-in-nonlinear-static` warning
  //             （文案说"板墙仍是线性壳、需内核新增共旋壳"，与 IR 相反）。
  //             共旋壳**不支持温度**：这两类分析带温度荷载时改为显式失败
  //             （原本也失败——非线性路径没有温度状态量——只是文案点名共旋壳）。
  //             其它分析类型（linear / p-delta / modal / buckling / time-history /
  //             response-spectrum）的板墙仍是线性 shell4，IR 逐位不变。
  //  v26 → v27：**施工阶段子模型进入派生结果**（ADR-0022 §二，T1）。文档带
  //             `documentStages` 时，派生除完整模型外再产出每阶段一份完整子 IR
  //             （全局稳定的结点 / 单元 id、全活动集、每阶段一个增量工况、
  //             阶段自重的 `gravityElements`），并提供 `hashStagedAnalysis`。
  //             **没有阶段的文档 IR 逐位不变**（`stages` 字段根本不出现，
  //             `inputHash` 与 v26 相同）；只有阶段化文档的派生结果形状变了，
  //             所以提升指纹。本版**不接求解器**：阶段子模型只产出 IR 与哈希。
  //  v28 → v29：**三角面进入派生（P6.2，ADR-0038）**。面构件的 `corners` 放宽为
  //             3 或 4 个：3 个派生 **`shell3`**（新的单元类型，props 为
  //             E / ν / thickness，**不带 density**），4 个仍走既有 shell4 /
  //             plate4 / membrane4（IR 逐位不变）。三角面的面荷载 / 温度 / 自重 /
  //             非线*** 分析路径在派生阶段显式拒绝。没有三角面的文档 IR 逐位不变，
  //             所以只有含三角面的文档需要让旧结果过期。
  //  v27 → v28：**工况即分析（ADR-0024）**。文档 → IR 的映射整体改了形状：
  //             `analysisType` + `loadCases: LoadCase[]` 变成
  //             `cases: AnalysisCase[]`（每条工况自带 `type` 与 `spec`）；
  //             组合从 `factors` 数组变成 `Record<工况名, 系数>` 并带 `kind` /
  //             `category`；时程荷载从派生结点号改为**构件端点锚定**后在派生期解析；
  //             `isolatedNodes` 只服务画布/吸附，**不进 IR**。
  //             这些都是"同一份文档派生出不同 IR"的变化——旧结果不能复用，
  //             否则会拿 v3 形状的结果去配 v4 的模型。
  //  v29 → v30：**实体材料非线性（P5.2b，ADR-0049）**。`nonlinear-static` 的
  //             spec 新增可选 `nonlinearity: 'geometric' | 'material'`（缺省
  //             geometric = 旧行为）。`'material'` 时 8 顶点体块派生 **`hex8-j2`**
  //             （J2 等向硬化弹塑性，props 带 `fy` / `hardening`），材料 `fy` 缺失
  //             在派生期显式失败；框架 / 面、tet4、与几何非线性 / 线性工况混用
  //             一律拒绝。**省略 nonlinearity 的旧文档 IR 逐位不变**（不写
  //             fy/hardening），所以只有材料非线性文档需要让旧结果过期。
  //  v30 → v31：**组合截面（SRC / CFST）的静力 / 模态链路（P2-B）**。
  //             ① 质量与换算刚度分道：IR props 的 `density` 改为等效密度
  //                `ρ_eq = Σρ_iA_i / A_eq`，新增 `massPerLength`（kg/m）与
  //                `densityBasis` 标记——此前 `density` 是参考材料密度，
  //                求解器按 `ρ_ref·A_eq·L` 装配质量 / 自重，结果偏大数倍。
  //             ② 温度：组合截面的等效 α 按分区 `ΣE_iA_iα_i`（均匀）与
  //                `ΣE_iI_iα_i`（梯度）计算，不再直接用参考材料 α；两个等效
  //                α 不同且同工况同时有均匀 + 梯度时显式失败。
  //             ③ 边界：组合截面 taper / nonlinear-static / arc-length /
  //                pushover 显式拒绝。
  //             均匀单材料截面的 IR 逐位不变（不写 massPerLength / 不覆写
  //             density、α 仍走材料缺省链）；只有组合截面文档的 IR 与哈希改变。
  //  v31 → v32：**ADR-0021 SAP2000 `(u, v, w)` 局部轴全面对齐**。
  //             文档升级为 v9 / `conventions='bio/v2'`；截面props统一为
  //             `Iv/Iw/Ivw/IvStar/IwStar/Wv/Ww/WplV/WplW/Asv/Asw`；
  //             `frameAxes` / `areaAxes` 对齐 SAP2000 右手 `(u, v, w)`；
  //             线/面荷载与释放自由度对齐 `local-u/v/w`、`qu/qv/qw`、`du..rw`。
  //  v32 → v33：**三角壳（shell3）荷载能力与 shell4 对齐**。内核 `addShell3`
  //             接受 density / pressure，`setShellMembraneLoad` 也支持完整三角壳；
  //             派生给 `shell3` props 写入 `density`（自重 / 质量），并保留三角面的
  //             面荷载。只有含三角壳的文档 IR 与哈希改变。
  //  v33 → v34：**三角壳（shell3）与 shell4 全能力对齐**。非线性的三角面派生
  //             `shell3-corotational`（与 shell4-corotational 同口径），线性三角壳
  //             放开模态 / 屈曲 / P-Δ / 时程 / 反应谱 / 温度 / 面内初应变。
  fingerprint: 'default/v34',
}

/** 派生结果。 */
export interface DerivationResult {
  readonly model: AnalysisModel
  /**
   * 构件 id → 它派生出的单元 id 列表（**按沿杆长顺序**，从 i 端到 j 端）。
   *
   * 常截面构件只有一个单元；变截面构件（`taper`）按桩号细分、被双向虚面导荷
   * 加载的梁 / 柱按荷载折点细分后，每一段一个 `frame3d` 单元，数组长度为段数。
   * 板 / 墙派生 `shell4` 时同样是单元素数组；只有 `load-only` 虚面（不派生单元）
   * 没有这个键。
   *
   * 为什么是列表而不是单值：变截面构件必须切成多根常截面单元，才能让自重（体积）、
   * 端力、应力与模态质量同时正确（派生细分 + 阶梯化截面的既定架构决策，
   * 不做原生非棱柱单元），单值映射会逼调用方静默只取第一段。
   */
  readonly memberToElements: ReadonlyMap<number, readonly number[]>
  /**
   * 构件 id → 其分析结点 id。
   *
   * 梁 / 柱是两端；板 / 墙是 `corners` 的周边顺序；`load-only` 虚面同样记录角点，
   * 但只属于它、不被任何单元使用的孤立结点会在派生末尾剔除，因此虚面的数组
   * 可能少于 4 个。变截面构件是沿杆长从 i 端到 j 端的全部结点（段数 + 1 个）。
   */
  readonly memberToNodes: ReadonlyMap<number, readonly number[]>
  /**
   * 单元 id → 所属构件 id（{@link memberToElements} 的逆映射）。
   *
   * 与 `memberToElements` 严格互逆：一个单元只属于一个构件。Link 单元不在
   * `memberToElements` 里（v6 的 Link 不是构件，v7 的 link 构件也保持这一口径），
   * 因此也不出现在本表。
   *
   * v6 派生入口（`deriveAnalysisModel`）没有 joint 身份，但这张表只依赖
   * `memberToElements`，两条入口都能给出同一份结果。
   */
  readonly elementToMember: ReadonlyMap<number, number>
  /**
   * 文档 joint id → 它派生出的分析结点（含权重）。
   *
   * 分析结点编号**就是 joint id**（除非该 joint 没有派生任何单元，见
   * {@link memberToAnalysisNodes} 与未被任何单元使用的 joint）。
   * 荷载 / 支座将来要按这一层摊派到分析结点（计划 §4）。
   *
   * 只有 v7 派生入口有 joint 身份；v6 入口（`deriveAnalysisModel`）输入里根本
   * 没有 joint，因此返回**空表**——不伪造编号，也不改变 v6 的结点编号结果。
   */
  readonly jointToAnalysisNodes: ReadonlyMap<number, readonly AnalysisNodeWeight[]>
  /**
   * 构件 id → 该构件派生出的分析结点 id（沿杆长顺序）。
   *
   * 与 {@link memberToNodes} 同值；单独给一张表是为了让"joint → 分析结点"与
   * "构件 → 分析结点"两个视角都有稳定入口，调用方不必关心 `memberToNodes` 的
   * 历史语义（v6 的 Link 不是构件，v7 的 link 构件在本表补齐）。
   */
  readonly memberToAnalysisNodes: ReadonlyMap<number, readonly number[]>
  /**
   * 派生过程中产生的**非阻断**警告。
   *
   * 这些问题不改变"能不能算"，但会改变"结果是不是用户以为的那一份"——典型是
   * 变截面两端形状不同、只能退而插值截面特性（近似）。放在结果里而不是打日志：
   * 调用方（工作台、计算书、审计）才能展示或记录它，也不会因为日志被忽略而
   * 把近似当成精确。
   */
  readonly warnings: readonly DerivationWarning[]
  /**
   * 派生过程中产生的**信息**（既不是错误也不是警告，但会改变"结果是不是
   * 用户以为的那一份"）。
   *
   * 目前只有时程荷载的施加点映射：
   *  - `timeseries-node-remapped`：`target` 解析出的结点号与文档里记录的
   *    `node`（上一次派生得到的编号）不同——提示"我改了构件，这条荷载的
   *    作用点跟着变了"。派生**不报错**（这是正常且必然的），只是让变化可见；
   *  - `timeseries-node-legacy`：旧文档只有 `node`，派生按它回退；校验器会
   *    报 error 要求改成构件端点，但派生仍如实说明"这次用了哪个结点号"。
   *
   * 为什么单独一档而不是塞进 `warnings`：warning 的语义是"结果可能不可靠"，
   * 而这条映射变化是**正确**的派生结果。混在一起会让"时程荷载映射变了"与
   * "变截面只能插值"看起来同等严重。
   */
  readonly infos: readonly DerivationInfo[]
  /** 本次使用的规则指纹。 */
  readonly fingerprint: string
  /**
   * 施工阶段子模型，**按施工顺序**排列；文档没有阶段时**缺省**。
   *
   * 每个 `model` 都是一份完整、自洽、可独立求解的 IR（ADR-0022 §二）：
   *  - 包含第 1..k 阶段的**全部活动单元**与结点，用于刚度（不是只含新增单元——
   *    只有新构件自己的模型解出来是错的）；
   *  - 结点 / 单元 id 取自**完整模型**的同一套编号（不逐阶段重新 1..n 编号），
   *    这样"同一根柱在第 1/2/3 阶段的轴力"可以直接按 id 对齐；
   *  - `dofs` 取完整模型的值（全模型统一自由度），阶段之间的 id 空间一致；
   *  - `loadCases` 只有**本阶段的一个增量工况**（名字 = 阶段名），阶段自重的
   *    `gravityElements` 只含本阶段新增单元；没有阶段荷载时**不生成工况**；
   *  - **不含组合**（ADR-0022 §五：阶段结果分属不同刚度状态，组合没有物理意义）。
   *
   * **不改 `AnalysisModel`：不给 IR 加阶段表**（ADR-0022 §二"被否"）——
   * 每个阶段仍是普通 IR，任何求解器都能独立求解或显式拒绝。
   */
  readonly stages?: readonly DerivedStage[]
}

/**
 * 一个文档结点（joint）摊派到的分析结点与权重。
 *
 * v7 派生的分析结点与 joint **一一对应**，所以 `weight` 恒为 1；保留权重字段
 * 是给后续"细分结点 / 网格结点摊派"预留（计划 §4 `jointToAnalysisNodes`）。
 * 加权摊派（一条结点荷载分到多个分析结点）启用时，权重之和必须是 1，否则
 * 荷载总量会在派生期悄悄变多或变少。
 */
export interface AnalysisNodeWeight {
  /** 分析结点编号。 */
  readonly nodeId: number
  /** 该 joint 分给这个分析结点的权重（当前恒 1）。 */
  readonly weight: number
}

/**
 * 派生**核心**：对外的 `DerivationResult` 去掉三张映射表。
 *
 * 内部实现只算 IR 与两侧的结点 / 单元映射；三张表由入口补齐：
 *  - v7 入口用真实的 joint 身份表，与派生同时构建；
 *  - v6 入口（`deriveAnalysisModel`）没有 joint，只补能由核心直接得到的两张表，
 *    `jointToAnalysisNodes` 为空。
 *
 * 保留这个内部别名是为了让"核心"与"对外结果"的差异只有一处定义，不会在
 * 几十个 return 点各写一份三张表的空值。
 */
type DerivationCore = Omit<
  DerivationResult,
  'elementToMember' | 'jointToAnalysisNodes' | 'memberToAnalysisNodes'
>

/**
 * v7 派生入口的选项。
 *
 * 默认**校验文档**：`deriveAnalysisModelV8` 是对外的公开入口，不能假设调用方
 * 已经跑过 {@link validateProjectDocumentV8}（AGENTS §3：公开入口要能挡住坏数据）。
 * `StructModelStore` 在自己的写入 / 打开守卫里已经校验过 v7，再逐次全量校验只会
 * 让每次编辑多付一份 O(M)，所以它可以显式跳过。
 */
export interface V8DerivationOptions {
  /**
   * 跳过 {@link validateProjectDocumentV8}（调用方已校验）。
   *
   * 只用于**已由更严格的写入守卫校验过**的内部路径；派生自身的几何 / 荷载
   * 能力检查不受此开关影响，仍然逐条执行并显式失败。
   */
  readonly skipValidation?: boolean
}

/**
 * 单个施工阶段的派生结果（ADR-0022 §二）。
 *
 * `stage` 保留文档层的阶段定义（`activates` / `loads` / id），供界面与报告
 * 回溯"这一步是文档里的哪条计划"；`name` / `members` / `elements` 是 ADR
 * 约定的三个派生字段；`model` 是该阶段的完整子 IR。
 */
export interface DerivedStage {
  /** 文档层的阶段计划（按值引用，不复制构件 / 荷载）。 */
  readonly stage: StagedPlanStep
  /** 阶段名；**同时是**子 IR 的增量工况名，并进 `hashStagedAnalysis`。 */
  readonly name: string
  /** 本阶段**新增激活**的构件 id（文档 id，供界面与报告使用）。 */
  readonly members: readonly number[]
  /** 本阶段**新增激活**的单元 id（派生后，与最终模型同一套 id）。 */
  readonly elements: readonly number[]
  /**
   * 本阶段新增激活集合里**来自哪些显式编组**（ADR-0036；缺省 = 全部手写 id）。
   *
   * 文档里阶段只写组 id，派生后成员已经展开进 `members` / `elements` / `model`；
   * 本字段保留"这一步来自哪些组"的溯源，供界面与报告显示。它**不进哈希**：
   * 改这些组本身会改变展开后的成员，阶段子模型哈希自然会变；组 id 只是来源标签。
   */
  readonly activatedByGroups?: readonly number[]
  /** 该阶段的完整子 IR（活动集全量、全局稳定 id、一个增量工况）。 */
  readonly model: AnalysisModel
}

/**
 * 阶段派生 + 阶段哈希的**只读入口**（ADR-0022 §九 T1）。
 *
 * 不调用任何求解器：只产出每阶段的完整 IR 与 {@link hashStagedAnalysis} 的
 * 哈希。需要**完整一次性模型**时直接用 {@link deriveAnalysisModel}
 * （它的结果里已经带 `stages`，不必派生两遍）。
 *
 * 文档**没有**施工阶段（`documentStages` 缺失或空数组）时**显式失败**：
 * "没有阶段的阶段哈希"没有语义，静默返回空数组只会让调用方把一个从不存在的
 * 阶段化运行当成"0 个阶段"去缓存。一次性分析请走 `deriveAnalysisModel`。
 */
export interface StagedDerivation {
  /** 按施工顺序排列的阶段子模型。 */
  readonly stages: readonly DerivedStage[]
  /**
   * 阶段输入哈希；与一次性分析的 `hashAnalysisModel(完整模型)` **不同槽**
   * （ADR-0022 §五"结果缓存"：两种运行模式不能互相顶替）。
   */
  readonly hash: string
}

/**
 * 派生施工阶段子模型与阶段哈希（T1 入口，不接求解器）。
 *
 * 与 {@link deriveAnalysisModel} 的关系：后者已经产出 `stages`；本函数是
 * "我只要阶段 + 哈希"时的便捷入口，**多派生一次**（若同时要完整模型，
 * 请直接用 `deriveAnalysisModel` 并读它的 `stages`）。
 *
 * @throws 文档没有施工阶段、阶段引用悬空 / 重复 / 漏分配、阶段荷载作用在
 *         尚未激活的构件上、非线性分析类型 + 阶段、阶段孤岛等——与派生的
 *         显式失败同一规则（不静默丢阶段）。
 */
export function deriveStages(
  model: DerivationSource,
  rules: DerivationRules = DEFAULT_RULES,
): StagedDerivation {
  const derivation = deriveAnalysisModel(model, rules)
  const stages = derivation.stages
  if (stages === undefined) {
    throw new Error(
      'documentStages-missing: 文档没有施工阶段（documentStages 缺失或为空数组），' +
        '不存在"阶段化派生"。一次性分析请直接用 deriveAnalysisModel；' +
        '要做阶段化请先在文档里补上 stages。',
    )
  }
  // `hashStagedAnalysis` 会丢掉 name / model 之外的字段（见其 JSDoc）：
  // DerivedStage 额外带的 stage / members / elements 不进哈希，改它们不会让
  // 结果失效——阶段 id 因此天然不进哈希（ADR-0022 §五）。
  return { stages, hash: hashStagedAnalysis(stages) }
}

/**
 * 派生警告。
 *
 * `code` 稳定、可分派；`message` 必须可操作（说清哪根构件、为什么、下一步）。
 * 警告绝不替代显式失败：能用结果但不可靠才叫警告，算不出来一律抛错。
 */
export interface DerivationWarning {
  /** 稳定问题码；调用方按它分派，不要解析 message。 */
  readonly code: string
  /** 可操作说明：哪根构件、为什么有这个警告、可以怎么消除。 */
  readonly message: string
  /** 相关构件 id（若警告来自某个构件的派生）。 */
  readonly member?: number
}

/**
 * 派生**信息**（见 {@link DerivationResult.infos}）。
 *
 * 与 warning 同一套字段：`code` 稳定可分派，`message` 必须可操作。
 */
export interface DerivationInfo {
  /** 稳定问题码；调用方按它分派，不要解析 message。 */
  readonly code: string
  /** 可操作说明：哪条荷载、哪个构件端点、编号从多少变成多少。 */
  readonly message: string
  /** 相关构件 id（若信息来自某个构件）。 */
  readonly member?: number
}

/**
 * 单段构件的**唯一**单元 id。
 *
 * 供外部调用方从旧的"构件 → 单个单元"语义平滑迁移：常截面构件（包括板 / 墙的
 * `shell4`）恰好派生一个单元，返回它。
 *
 * 变截面构件会派生多个单元，这时这里**显式抛错**而不是返回第一段——
 * 静默取第一段会让调用方（结果标注、计算书、可视化）把整根变截面构件的内力
 * 或位移都标到一段上，而且不会有任何提示。多段情形请直接用
 * {@link DerivationResult.memberToElements}。
 */
export function soleElementOf(result: DerivationResult, memberId: number): number {
  const elements = result.memberToElements.get(memberId)
  if (elements === undefined) {
    throw new Error(
      `构件 ${memberId} 没有派生任何单元：它是 load-only 虚面（不参与刚度、只做荷载传递）。` +
        '请改查 memberToNodes / 虚面导荷结果，或确认该构件是否应有刚度。',
    )
  }
  if (elements.length !== 1) {
    const first = elements[0]
    throw new Error(
      `构件 ${memberId} 派生为 ${elements.length} 个单元（变截面按桩号细分，` +
        '或被双向虚面导荷的折点切分），' +
        `不存在"唯一单元"${first === undefined ? '' : `（第一段是单元 ${first}）`}；` +
        '请改用 DerivationResult.memberToElements 逐段取用，不要静默只取第一段。',
    )
  }
  // 上面的长度检查保证下标 0 存在；noUncheckedIndexedAccess 下仍需断言。
  return elements[0]!
}

/** 截面参考轴方向（模型坐标系下的单位向量，SAP2000 v=高、w=宽）。 */
export interface SectionFrame {
  /** 高 h 方向（SAP 第 2 轴 v） */
  readonly v: readonly [number, number, number]
  /** 宽 b 方向（SAP 第 3 轴 w） */
  readonly w: readonly [number, number, number]
}

/**
 * 索构件上的**框架专属字段**必须显式失败（文档校验 / 派生 / propsFor 共用一份）。
 *
 * 索只受拉：没有 I / J、没有端部释放 / 刚臂 / 变截面 / 塑性铰 / 分段 / 转角 /
 * 内部连接点。静默忽略会让用户以为这些字段生效（例如"给了释放所以两端铰接"、
 * "给了 I 所以能抗弯"），而求解器只会算一根只受拉的二力杆。
 */
function assertNoCableForbiddenFields(member: StructMember): void {
  for (const key of [
    'releases',
    'offsets',
    'taper',
    'taperSegments',
    'segments',
    'beta',
    'plasticHinge',
    'surface',
    'interiorJoints',
    'stiffness',
  ] as const) {
    if (!Object.hasOwn(member as unknown as object, key)) continue
    throw new Error(
      `cable-field-not-applicable: 构件 ${member.id}（cable）带了 ${key}：索只受拉、` +
        '不传递弯矩 / 扭矩 / 剪力，也没有端部释放、刚臂、变截面、塑性铰这些语义。' +
        '请删除该字段，或把构件改成 frame（按梁柱算）。',
    )
  }
}

/**
 * 索的均匀初始（无应力）应变 `ε0`（无量纲）；缺省 0。
 *
 * 符号与内核 `Cable::eps0` 一致：**负 = 预张**、正 = 预压（会立即松弛）。
 * 派生是公开入口（AGENTS §3），不能假设文档校验器已跑过，所以这里再挡一次：
 *  - 非有限值会让轴力 / 刚度变成 NaN；
 *  - `ε0 ≤ −1` 时无应力长度 `L0·(1+ε0) ≤ 0`，索无法定义（内核 validate 也会报）。
 *
 * 只写非零值进 props：缺省与 `0` 的 IR 必须逐位相同。
 */
function memberPrestrain(member: StructMember): number {
  const raw: unknown = member.prestrain
  if (raw === undefined || raw === null) return 0
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new Error(
      `cable-prestrain-invalid: 构件 ${member.id}（cable）的 prestrain=${describeValue(raw)} 非法：` +
        '必须是有限数（无应力应变 ε0，无量纲）；负值 = 预张。',
    )
  }
  if (!(raw > -1)) {
    throw new Error(
      `cable-prestrain-out-of-range: 构件 ${member.id}（cable）的 prestrain=${String(raw)} 必须 > −1：` +
        '无应力长度 L0·(1+ε0) 在 ε0 ≤ −1 时为 0 或负，索无法定义。',
    )
  }
  return raw
}

/**
 * 构件绕自身轴的转角 `beta`（弧度）；缺省 0。
 *
 * 显式给出时必须是有限数：NaN / Infinity 会让旋转矩阵变成 NaN，进而污染整张
 * 刚度矩阵，而内核不会因此报错。
 */
function memberBeta(member: StructMember): number {
  const beta = member.beta
  if (beta === undefined) return 0
  if (!Number.isFinite(beta)) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）的 beta=${String(beta)} 非法：` +
        '必须是有限数（弧度，绕构件自身轴、右手定则、正方向 i→j）；' +
        '常见错法是把角度当弧度填。',
    )
  }
  return beta
}

/**
 * 构件端部刚臂偏移（派生用的强类型视图）。
 *
 * 缺省 / 省略某端 = 该端没有偏移。运行时值来自文档（可能被手改），
 * 所以这里对形状与每个分量都做判断并显式失败——刚臂变换里出现 NaN
 * 会让节点力与端力都变成 NaN，而且没有任何下游能定位到是哪个分量。
 */
interface MemberOffsets {
  readonly i?: Point3
  readonly j?: Point3
}

function memberOffsets(member: StructMember): MemberOffsets {
  const raw: unknown = member.offsets
  if (raw === undefined) return {}
  if (!isRecord(raw)) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）的 offsets=${describeValue(raw)} 非法：` +
        '必须是 `{ i?: [x,y,z], j?: [x,y,z] }`（米，全局坐标）。',
    )
  }
  const read = (end: 'i' | 'j'): Point3 | undefined => {
    const value: unknown = raw[end]
    if (value === undefined) return undefined
    if (
      !Array.isArray(value) ||
      value.length !== 3 ||
      value.some((component) => typeof component !== 'number' || !Number.isFinite(component))
    ) {
      throw new Error(
        `构件 ${member.id}（${member.kind}）的 offsets.${end}=${describeValue(value)} 非法：` +
          '必须是 3 个有限数值（米，全局坐标）；NaN / 缺分量的刚臂偏移会污染刚度矩阵。',
      )
    }
    // 数组三项都通过了有限数检查；断言只为把 unknown 收窄到三维向量。
    return [value[0] as number, value[1] as number, value[2] as number]
  }
  const offsets: { i?: Point3; j?: Point3 } = {}
  const i = read('i')
  const j = read('j')
  if (i !== undefined) offsets.i = i
  if (j !== undefined) offsets.j = j
  return offsets
}

/** 三维零向量判定（零偏移 = 无刚臂；写出 0 与省略必须逐位等价）。 */
function isZeroVector(vector: Point3): boolean {
  return vector[0] === 0 && vector[1] === 0 && vector[2] === 0
}

/**
 * 集中塑性铰的 IR 表示：`props.plastic = { myI, mzI, myJ, mzJ, alpha }`。
 *
 * ## 键名与 wasm 参数逐位同名
 *
 * 内核 wasm 入口是 `addFrame3DPlastic(id, n1, n2, e, a, iy, iz, j, nu,
 * myI, mzI, myJ, mzJ, alpha)`。注意内核内部把容量存成 `[mz_i, my_i, mz_j, my_j]`
 * （铰自由度顺序 `[rz_i, ry_i, rz_j, ry_j]`），**wasm 参数顺序不是内部顺序**；
 * 适配层必须按 wasm 签名的 `myI, mzI, myJ, mzJ` 传，本对象的键就是那份顺序。
 *
 * ## 省略的一端 = 该端不设铰 = 容量 `Infinity`
 *
 * 这是本项目的语义选择（只在一端设铰是常见做法：柱底铰、梁端铰）。内核的屈服
 * 判据是 `capacities[a] > 0 && |M| > capacities[a]·(1+tol)`，`Infinity` 让后半
 * 永远为假——语义与"没有铰"完全一致，且比写一个"足够大的数"诚实：不会在某次
 * 加固/超载中意外屈服，也不会因为数字大小引起"多大算无穷"的争议。femrs 内核
 * 明确把"非有限容量"当不屈服（见 `frame3d_plastic.rs` 的 `capacities` 文档）。
 *
 * ## alpha：缺省写 0
 *
 * wasm 把 `alpha ≤ 0` 解释为缺省 0.02。写 0 让"没写 alpha"与"显式写 0"
 * 派生出**同一个 IR**（同一输入哈希），行为也相同；不在这里替用户补 0.02
 * （那会让"我用了默认值"与"我显式要 0.02"在哈希上分不开）。
 */
function plasticHingeProps(
  member: StructMember,
): { plastic: Readonly<Record<string, number>> } {
  const raw: unknown = member.plasticHinge
  if (!isRecord(raw)) {
    throw new Error(
      `plastic-hinge-invalid: 构件 ${member.id}（${member.kind}）的 plasticHinge=` +
        `${describeValue(raw)} 非法：必须是对象 { i?: { my, mz }, j?: { my, mz }, alpha? }。`,
    )
  }
  const endCapacity = (end: 'i' | 'j'): { my: number; mz: number } => {
    const value: unknown = raw[end]
    // 省略该端 = 该端不设铰；写成 Infinity 让内核的屈服判断恒为假。
    if (value === undefined) {
      return { my: Number.POSITIVE_INFINITY, mz: Number.POSITIVE_INFINITY }
    }
    if (!isRecord(value)) {
      throw new Error(
        `plastic-hinge-invalid: 构件 ${member.id}（${member.kind}）的 plasticHinge.${end}=` +
          `${describeValue(value)} 非法：必须是 { my, mz }（N·m，正的有限数），或省略该端。`,
      )
    }
    const axisCapacity = (axis: 'my' | 'mz'): number => {
      const capacity: unknown = value[axis]
      if (!isPositive(capacity)) {
        throw new Error(
          `plastic-hinge-capacity-invalid: 构件 ${member.id}（${member.kind}）的 ` +
            `plasticHinge.${end}.${axis}=${describeValue(capacity)} 非法：` +
            '塑性弯矩容量必须是正的有限数（N·m，M_y = W_pl·f_y）。' +
            '不设铰请**省略该端**（派生会写成容量无穷大 = 永不屈服），不要写 0。',
        )
      }
      return capacity
    }
    return { my: axisCapacity('my'), mz: axisCapacity('mz') }
  }
  const alpha: unknown = raw['alpha']
  if (
    alpha !== undefined &&
    (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha < 0 || alpha >= 0.5)
  ) {
    throw new Error(
      `plastic-hinge-alpha-invalid: 构件 ${member.id}（${member.kind}）的 ` +
        `plasticHinge.alpha=${describeValue(alpha)} 非法：硬化比必须在 [0, 0.5) 内` +
        '（屈服后刚度 H = α·K_e；≥ 0.5 意味着屈服后比弹性还刚，物理上不成立）。',
    )
  }
  const i = endCapacity('i')
  const j = endCapacity('j')
  return {
    plastic: {
      myI: i.my,
      mzI: i.mz,
      myJ: j.my,
      mzJ: j.mz,
      alpha: alpha === undefined ? 0 : alpha,
    },
  }
}

/**
 * 面 / 体块不允许 `beta` / `offsets`（派生侧的最后一道闸）。
 *
 * 文档校验器已报 error，但 `deriveAnalysisModel` 是公开入口，演示与测试会绕过
 * 校验器。面的朝向由四角点顺序决定、也没有"构件端面相对节点"的刚臂，
 * 静默忽略这两个字段会让用户以为它们生效了。
 */
function assertNoSectionOrientation(member: StructMember): void {
  if (member.beta !== undefined) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）给出了 beta（绕自身轴转角），但面没有这个自由度：` +
        '面的朝向由 corners 的角点顺序表达。请改用 corners，或删除 beta。',
    )
  }
  if (member.offsets !== undefined) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）给出了 offsets（端部刚臂偏移），但面没有"构件端面相对节点"的语义：` +
        '请删除 offsets（面的几何由 corners 表达）。',
    )
  }
}

/**
 * 塑性铰只对框架有意义（派生侧的最后一道闸）。
 *
 * 文档校验器已报 error，但 `deriveAnalysisModel` 是公开入口，演示与测试会绕过
 * 校验器。面派生 `shell4` 或只导荷（没有集中塑性铰），体块派生 hex8 / tet4（不读 plasticHinge）。
 * 静默忽略会让用户以为那根构件设了铰。
 */
function assertNoPlasticHinge(member: StructMember): void {
  if (member.plasticHinge === undefined) return
  if (isFrameKind(member.kind)) return
  throw new Error(
    `plastic-hinge-not-applicable: 构件 ${member.id}（${member.kind}）声明了 plasticHinge，` +
      '但塑性铰只对框架（kind=frame）有意义（面派生 shell4 或只导荷、体块派生 hex8 / tet4 且不读 plasticHinge，' +
      '都没有集中塑性铰）。请删除 plasticHinge，或把构件改成 frame。',
  )
}

/**
 * 默认截面方向（SAP2000 右手 `(u, v, w)`：`v` = 高 hDir，`w` = 宽 bDir）。
 *
 * - **非竖直杆件**：`v` 指向高方向（水平杆为 `+Z`），`w = u × v` 指向宽方向；
 * - **竖直杆件（`u ∥ ±Z`）**：`v = +X`，`w = u × v`。
 * - **叠加 `beta`**：绕杆轴 `+u` 按右手定则转 `beta` 弧度。
 */
export function defaultSectionFrame(member: StructMember): SectionFrame {
  return geometricSectionFrame(member, memberBeta(member))
}

/** 把 `-0` 归成 `+0`，避免逐位比较/快照产生符号零伪差异。 */
function canonicalZero(value: number): number {
  return value === 0 ? 0 : value
}

/** 截面默认方向（委托共享 `frameAxes(p1, p2, beta)`，与内核同式）。 */
function geometricSectionFrame(member: StructMember, beta = 0): SectionFrame {
  const memberPoints = memberPointsOrThrow(member)
  const p1 = memberPoints[0]!
  const p2 = memberPoints[1]!
  let axes: FrameAxes
  try {
    axes = frameAxes(p1, p2, beta)
  } catch (error) {
    throw new Error(
      `构件 ${member.id} 的两个控制点重合或坐标非有限，无法确定截面方向：` +
        (error instanceof Error ? error.message : String(error)),
    )
  }
  return {
    v: [canonicalZero(axes.v[0]), canonicalZero(axes.v[1]), canonicalZero(axes.v[2])],
    w: [canonicalZero(axes.w[0]), canonicalZero(axes.w[1]), canonicalZero(axes.w[2])],
  }
}

/**
 * 解析框架构件的截面定义（v8：`sectionId` 字符串）。
 *
 * 缺 `sectionId`、引用悬空、引用了另一族截面都**显式失败**：缺截面时用
 * "默认截面"会让不同构件悄悄共用同一种刚度，而那正是 ADR-0017 §六要消灭的
 * "字面量语义"。
 */
function resolveFrameSection(
  member: StructMember,
  sections: readonly FrameSection[],
): FrameSection {
  if (member.sectionId === undefined) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）没有 sectionId：派生需要截面属性（A / Iu / Iv / J）。` +
        'v8 的构件没有 materialId，E 也来自截面 parts 的材料。' +
        '请先创建框架截面（frameSections）并在构件上引用它；缺截面时不按"默认截面"静默处理。',
    )
  }
  const section = sections.find((candidate) => candidate.id === member.sectionId)
  if (section === undefined) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）引用了不存在的框架截面 ${JSON.stringify(member.sectionId)}：` +
        'frameSections 里没有这个 id 的定义（v8 的截面 id 是字符串，如 sec-1）。' +
        '请补上框架截面定义，或把构件改引用到已有截面（批量改截面正是引用化的目的）。' +
        '若该 id 其实是一条面 / 体块截面，请创建对应的框架截面——三族截面不能互换（ADR-0059）。',
    )
  }
  return section
}

/**
 * 解析**面**构件的截面定义（面截面集合）。
 *
 * 面构件只认 `surfaceSections`：面截面只有厚度，派生 shell/plate/membrane 时
 * 只读 `section.thickness`。引用悬空（包括引用了框架截面 id）一律显式失败。
 */
function resolveSurfaceSection(
  member: StructMember,
  sections: readonly SurfaceSection[],
): SurfaceSection {
  if (member.sectionId === undefined) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）没有 sectionId：派生需要壳厚度（section.thickness）。` +
        '请先创建面截面（surfaceSections）并在构件上引用它。',
    )
  }
  const section = sections.find((candidate) => candidate.id === member.sectionId)
  if (section === undefined) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）引用了不存在的面截面 ${JSON.stringify(member.sectionId)}：` +
        'surfaceSections 里没有这个 id 的定义。' +
        '请创建一条面截面（只有厚度）并改引用它；框架 / 体块截面不能当面子用（ADR-0059）。',
    )
  }
  return section
}

/**
 * 解析**索**构件的截面定义（`cableSections`）。
 *
 * 索截面只有材料 + 面积（无 I / J）。缺 `sectionId`、引用悬空、或引用了
 * 另一族截面都**显式失败**：借用框架截面会让"填了 I 却不能抗弯"变成
 * 无声的误算，而派生层静默按面积算又让人以为 I 生效了。
 */
function resolveCableSection(
  member: StructMember,
  sections: readonly CableSection[],
): CableSection {
  if (member.sectionId === undefined) {
    throw new Error(
      `构件 ${member.id}（cable）没有 sectionId：索的轴向刚度 EA 需要面积 A，` +
        'E 来自 cableSections 的 materialId。请先创建索截面并指定给该构件。',
    )
  }
  const section = sections.find((candidate) => candidate.id === member.sectionId)
  if (section === undefined) {
    throw new Error(
      `构件 ${member.id}（cable）引用了不存在的索截面 ${JSON.stringify(member.sectionId)}：` +
        'cableSections 里没有这个 id 的定义（v8 的截面 id 是字符串，如 sec-1）。' +
        '请创建一条索截面（材料 + 面积）并改引用它；框架 / 面 / 体块截面不能当索截面用（P4-A）。',
    )
  }
  return section
}

/**
 * 解析**体块**构件的截面定义（`solidSections`）。
 *
 * 体块没有 A/Iu/Iv/J，但需要材料来源（E / ν / ρ）；v8 删掉了 `member.materialId`
 * 之后，`SolidSection.materialId` 是唯一入口（ADR-0059 的 P1-B 契约缺口）。
 */
function resolveSolidSection(
  member: StructMember,
  sections: readonly SolidSection[],
): SolidSection {
  if (member.sectionId === undefined) {
    throw new Error(
      `构件 ${member.id}（solid）没有 sectionId：体块没有截面特性，但 E / ν / ρ 来自 ` +
        '体块截面（solidSections）的 materialId。请先创建一条体块截面并指定给该构件。',
    )
  }
  const section = sections.find((candidate) => candidate.id === member.sectionId)
  if (section === undefined) {
    throw new Error(
      `构件 ${member.id}（solid）引用了不存在的体块截面 ${JSON.stringify(member.sectionId)}：` +
        'solidSections 里没有这个 id 的定义。请创建一条体块截面（只有 materialId）并改引用它；' +
        '框架 / 面截面不服务体块（ADR-0059）。',
    )
  }
  return section
}

/** 材料表里按 id 取材料；缺失或 E 非法都**显式失败**。 */
function requireMaterial(
  materialById: ReadonlyMap<string, ResolvedMaterial>,
  materialId: string,
  where: string,
): ResolvedMaterial {
  const material = materialById.get(materialId)
  if (material === undefined) {
    throw new Error(
      `${where} 引用了不存在的材料 ${JSON.stringify(materialId)}：文档里没有这个材料定义。` +
        '请补上材料定义或改引用，否则派生拿不到 E。',
    )
  }
  if (!isPositive(material.E)) {
    throw new Error(
      `材料 ${material.name}（id ${JSON.stringify(material.id)}）缺少有效的弹性模量 E（Pa），` +
        `实际 ${String(material.E)}：没有 E 的材料无法参与刚度计算。请补上 E；绝不猜一个值。`,
    )
  }
  // ν 决定 G = E/(2(1+ν))，同时进入剪切刚度与扭转刚度 GJ。只在给出时检查：
  // 没给时派生**不写这个键**，由 wasm 绑定层用兼容缺省 0.3（见 DEFAULT_RULES.propsFor）。
  // 数学上稳定的前提是 ν > −1（否则 G ≤ 0，刚度矩阵退化）；契约建议的取值范围是 (0, 0.5)，
  // 但这里不把 0 也判死——那是工程判断，不是"能不能算"的问题。
  if (
    material.nu !== undefined &&
    !(typeof material.nu === 'number' && Number.isFinite(material.nu) && material.nu > -1)
  ) {
    throw new Error(
      `材料 ${material.name}（id ${JSON.stringify(material.id)}）的泊松比 nu=${describeValue(material.nu)} 非法：` +
        '必须是有限数且 > -1（G = E/(2(1+ν)) 必须为正）。' +
        '契约建议取值范围 (0, 0.5)。要使用 wasm 的兼容缺省 0.3，请删除该字段。',
    )
  }
  return material
}

/**
 * 构件的**参考材料**：frame / surface 取截面 parts 的参考材料
 * （`composite.referenceMaterialId ?? parts[0].materialId`），solid 取
 * `SolidSection.materialId`。缺 parts / 悬空 / E 非法都显式失败。
 */
function materialOfSection(
  member: StructMember,
  section: FrameSection | SurfaceSection | SolidSection | CableSection,
  materialById: ReadonlyMap<string, ResolvedMaterial>,
): ResolvedMaterial {
  if (isSolidSection(section)) {
    return requireMaterial(materialById, section.materialId, `构件 ${member.id}（solid）的体块截面`)
  }
  if (isCableSection(section)) {
    return requireMaterial(materialById, section.materialId, `构件 ${member.id}（cable）的索截面`)
  }
  const part = section.parts[0]
  if (part === undefined) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）引用的截面「${section.name}」（id ${section.id}）没有 part：` +
        'v8 的材料由 part 承载，没有 part 就取不到 E。',
    )
  }
  const referenceId =
    isFrameSection(section) && section.composite?.referenceMaterialId !== undefined
      ? section.composite.referenceMaterialId
      : part.materialId
  return requireMaterial(materialById, referenceId, `截面「${section.name}」（id ${section.id}）`)
}

/** 框架截面的参考材料（变截面桩号解析用）。 */
function materialOfFrameSection(
  section: FrameSection,
  materialById: ReadonlyMap<string, ResolvedMaterial>,
): ResolvedMaterial {
  const part = section.parts[0]
  if (part === undefined) {
    throw new Error(
      `框架截面「${section.name}」（id ${section.id}）没有 part：v8 的材料由 part 承载，` +
        '没有 part 就取不到 E。',
    )
  }
  const referenceId = section.composite?.referenceMaterialId ?? part.materialId
  return requireMaterial(materialById, referenceId, `框架截面「${section.name}」（id ${section.id}）`)
}

/**
 * 材料密度校验（只影响自重；非法值会在 gravity ≠ 0 时污染结果）。
 *
 * `0` 是合法的"显式无质量"：SAP 的 UnitMass/UnitWeight=0 按原值导入时保留
 * 该语义，不生造密度；导入器会单独 warning。负值仍显式失败。
 */
function resolveDensity(material: ResolvedMaterial): number | undefined {
  const density = material.density
  if (density !== undefined && !(Number.isFinite(density) && density >= 0)) {
    throw new Error(
      `材料 ${material.name}（id ${JSON.stringify(material.id)}）的密度 density=${String(density)} ` +
        '不是非负有限数（kg/m³）；负值会让自重反向，必须修正该材料定义。',
    )
  }
  return density
}

/**
 * 单元 props：截面特性 + E + 密度 + 材料名。
 *
 * 常截面单元与变截面的每一段共用这条路径：分段只是"换一个截面定义"，
 * bDir/hDir、材料、密度都不该在两处各拼一次（迟早漂移成"分段少了 density"）。
 *
 * ## 组合截面的 `density` 是**等效密度**，不是参考材料密度
 *
 * 组合截面的 props `A` 是换算面积 `A_eq = Σn_iA_i`。求解器只认
 * `(density, A)` 一对数，质量按 `density·A·L`、自重按 `density·A·g` 装配；
 * 若 `density` 仍写参考材料密度，质量就变成 `ρ_ref·A_eq`（错，见
 * `section-props.ts` 的「质量与刚度的两条独立链路」）。
 *
 * 所以这里对组合截面把 `density` 换成 `ρ_eq = Σρ_iA_i / A_eq`，使
 * `ρ_eq·A_eq = Σρ_iA_i` 恰好成立；真实线质量另写 `props.massPerLength`
 * （kg/m，供计算书 / 审计直接核对）。均匀截面（单 part）不覆写，IR 逐位不变。
 */
function elementPropsFor(
  member: StructMember,
  section: FrameSection | SurfaceSection | undefined,
  material: ResolvedMaterial,
  materials: ReadonlyMap<string, ResolvedMaterial>,
  density: number | undefined,
  rules: DerivationRules,
  analysisType: AnalysisType,
  nonlinearity: NonlinearityMode,
  sectionGeometry?: SectionGeometryProps,
): Record<string, unknown> {
  const props: Record<string, unknown> = {
    ...rules.propsFor(member, {
      // `section` 只在体块上缺省；`exactOptionalPropertyTypes` 下不能把
      // `undefined` 显式塞进可选属性，所以条件展开。
      ...(section === undefined ? {} : { section }),
      material,
      materials,
      analysisType,
      nonlinearity,
      ...(sectionGeometry === undefined ? {} : { sectionGeometry }),
    }),
    E: material.E,
    // 质量密度进 props：自重由求解器按 density × A × L × g 施加，
    // 只写 gravity 系数而没有 density 会让内核把自重当 0（静默偏小）。
    ...(density === undefined ? {} : { density }),
    // 保留材料名：IR 的 `element.material` 已是材料标识，但界面与计算书
    // 直接读 props 时也需要人读的名字（求解器不解释这个键）。
    material: material.name,
  }
  if (section !== undefined && isFrameSection(section) && isCompositeSection(section)) {
    const geometry = sectionGeometry ?? frameSectionGeometry(section, materials)
    // 分母取**实际进 IR 的 A**（自定义规则可能覆写它）：这样"质量 = ρ_eq·A"
    // 与求解器装配时用的是同一个 A，不会因为两处 A 不同而静默失配。
    const propsArea = props['A']
    const area = typeof propsArea === 'number' ? propsArea : geometry.A
    props['density'] = equivalentDensity({ A: area, massPerLength: geometry.massPerLength })
    props['massPerLength'] = geometry.massPerLength
    // 可追溯标记：读 IR 的人一眼能看出 `density` 是换算出来的等效值，
    // 不是任何一个材料的密度（求解器不解释这个键）。
    props['densityBasis'] = 'composite-mass-equivalent'
  }
  return props
}

/**
 * 共旋单元不支持**惯性积耦合**与**端部刚臂**（femrs 内核显式 NOT_IMPLEMENTED）。
 *
 * 文档校验器已按分析类型对 `beta` / `offsets` 报 error；但派生是公开入口，
 * 且**形状公式算出的 `principalAngle`**（`angle` / `zed`）不走文档字段，
 * 校验器不重新计算它。所以这里按**派生出的 props** 再挡一次：
 * 只要出现 `sectionAngle ≠ 0`（含形状主轴倾角）或非零 `Iyz` / `offI` / `offJ`，
 * 就不把模型交给共旋单元——否则内核会在求解中途报 NOT_IMPLEMENTED，
 * 错误信息定位不到是哪个文档字段造成的。
 */
function assertCorotationalCompatible(
  member: StructMember,
  type: string,
  props: Readonly<Record<string, unknown>>,
): void {
  if (type !== FRAME3D_COROTATIONAL_ELEMENT_TYPE.id) return
  const beta = member.beta
  if (beta !== undefined && beta !== 0) {
    throw new Error(
      `corotational-beta-unsupported: 构件 ${member.id}（${member.kind}）在几何非线性分析下给出了 beta=${beta}；` +
        '共旋单元没有惯性积耦合（内核报 NOT_IMPLEMENTED）。请改用 linear 分析，或把 beta 取 0。',
    )
  }
  const sectionAngle = props['sectionAngle']
  if (typeof sectionAngle === 'number' && sectionAngle !== 0) {
    throw new Error(
      `corotational-section-angle-unsupported: 构件 ${member.id}（${member.kind}）的截面总转角 ` +
        `sectionAngle=${sectionAngle} rad（来自 beta + principalAngle）≠ 0；` +
        '共旋单元没有惯性积耦合（内核报 NOT_IMPLEMENTED）。' +
        '请改用 linear 分析，或把截面换成主轴与轮廓轴重合的截面（principalAngle=0）。',
    )
  }
  const ivw = props['Ivw']
  if (typeof ivw === 'number' && ivw !== 0) {
    throw new Error(
      `corotational-iyz-unsupported: 构件 ${member.id}（${member.kind}）派生出的惯性积 Ivw=${ivw} ≠ 0；` +
        '共旋单元不支持 Ivw 耦合（内核报 NOT_IMPLEMENTED）。请改用 linear 分析。',
    )
  }
  if (props['offI'] !== undefined || props['offJ'] !== undefined) {
    throw new Error(
      `corotational-offset-unsupported: 构件 ${member.id}（${member.kind}）给出了端部刚臂偏移；` +
        '共旋构形下刚臂运动学没有定义（内核报 NOT_IMPLEMENTED）。' +
        '请在偏移点建节点（偏移为 0，模型完全精确），或改用 linear 分析。',
    )
  }
}

/**
 * 集中塑性铰不支持**惯性积耦合**与**端部刚臂**（femrs `frame3d_plastic` 的
 * `check_supported` 对非零 `Iyz` / 偏移报 `NOT_IMPLEMENTED`）。
 *
 * 与 {@link assertCorotationalCompatible} 同一个理由：文档校验器只能看到
 * `beta` / `offsets` 字段，**形状公式算出的主轴倾角**（`angle` / `zed` 截面的
 * `principalAngle`）它看不到。这里按派生出的 props 再挡一次，否则内核会在
 * 求解中途报错，错误信息定位不到是哪根构件 / 哪个截面字段造成的。
 *
 * beta ≠ 0 时 `sectionAngle` 与 `Iyz` 都会被写出，因此无需单独重复判断。
 */
function assertPlasticHingeCompatible(
  member: StructMember,
  type: string,
  props: Readonly<Record<string, unknown>>,
): void {
  if (type !== FRAME3D_PLASTIC_ELEMENT_TYPE.id) return
  const sectionAngle = props['sectionAngle']
  if (typeof sectionAngle === 'number' && sectionAngle !== 0) {
    throw new Error(
      `plastic-hinge-section-angle-unsupported: 构件 ${member.id}（${member.kind}）的截面总转角 ` +
        `sectionAngle=${sectionAngle} rad（来自 beta + principalAngle）≠ 0：` +
        '集中塑性铰只做主轴弯曲，非零 Ivw（内核 `frame3d_plastic` 报 NOT_IMPLEMENTED）' +
        '无法表达。请把 beta 取 0、换成主轴与轮廓轴重合的截面，或改用 linear 分析。',
    )
  }
  const ivw = props['Ivw']
  if (typeof ivw === 'number' && ivw !== 0) {
    throw new Error(
      `plastic-hinge-iyz-unsupported: 构件 ${member.id}（${member.kind}）派生出的惯性积 ` +
        `Ivw=${ivw} ≠ 0：内核集中塑性铰只支持主轴弯曲（报 NOT_IMPLEMENTED）。` +
        '请改用 linear 分析，或换用主轴与几何轴重合的截面。',
    )
  }
  if (props['offI'] !== undefined || props['offJ'] !== undefined) {
    throw new Error(
      `plastic-hinge-offset-unsupported: 构件 ${member.id}（${member.kind}）给出了端部刚臂偏移：` +
        '内核集中塑性铰没有刚臂运动学（报 NOT_IMPLEMENTED）。' +
        '请在偏移点建节点（偏移为 0，模型完全精确），或删除 plasticHinge。',
    )
  }
}

/**
 * 构件端部释放 → 分析单元端部释放（**整根构件级**，还没落到具体分段）。
 *
 * ## 为什么派生层要再校验一遍
 *
 * 文档校验器已经查过（`member-release-*`），但 `deriveAnalysisModel` 是公开入口：
 * 直接调用的调用方（工具、测试、将来的 CLI）不保证先跑文档校验。写法坏、
 * 未知分量、两端机构如果在派生层被静默丢掉，用户会拿到"看起来算完了"的刚接结果，
 * 而文档里写着铰接——这是本项目最不能接受的一类静默错误。所以这里用与 IR 校验
 * **同一份** `releases.ts` 规则再判一次，并且抛错（派生失败）而不是返回 warning。
 *
 * ## i / j 顺序
 *
 * `member.points[0]` 是 i 端、`points[last]` 是 j 端；单段 frame3d 的
 * `element.nodes` 也按 `points[0] → points[last]` 落结点（见下方 `nodeIds`）。
 * 所以 `{ i, j }` 可以**原样**映射，不需要交换。
 *
 * ## 分段（变截面 / 虚面导荷）归属
 *
 * 释放是**构件端**的语义：i 端只属于第一段、j 端只属于最后一段，中间段两端刚接。
 * 由 {@link elementReleasesForSegment} 按段落到 `element.releases`，与 `offsets`
 * 的"刚臂只作用于整根构件两端"同一口径。
 */
function memberReleases(
  member: StructMember,
  elementType: string,
  dofs: number,
): ElementReleases | undefined {
  const raw: unknown = member.releases
  if (raw === undefined) return undefined
  const subject = {
    codePrefix: 'member-release',
    subject: `构件 ${member.id}（${member.kind}）`,
  }
  if (!isRecord(raw)) {
    throw new Error(
      `member-release-invalid: ${subject.subject} 的 releases 必须是对象 ` +
        '`{ i?: [...], j?: [...] }`（每端 6 个可用分量 ux/uy/uz/rx/ry/rz）；' +
        `实际 ${describeValue(raw)}。请修正该字段，或删除它（缺省 = 两端刚接）。`,
    )
  }

  const issues: string[] = []
  const releasedByEnd = new Map<'i' | 'j', readonly ReleaseDof[]>()
  let hasAnyRelease = false
  for (const end of ['i', 'j'] as const) {
    const parsed = parseReleaseEnd(raw[end], end, { ...subject, dofs })
    for (const issue of parsed.issues) issues.push(`${issue.code}: ${issue.message}`)
    releasedByEnd.set(end, parsed.dofs)
    hasAnyRelease = hasAnyRelease || parsed.present
  }
  if (issues.length > 0) throw new Error(issues.join('\n'))
  if (!hasAnyRelease) return undefined

  if (elementType !== FRAME3D_ELEMENT_TYPE.id) {
    const nonlinearPath =
      elementType === FRAME3D_COROTATIONAL_ELEMENT_TYPE.id ||
      elementType === FRAME3D_PLASTIC_ELEMENT_TYPE.id
    throw new Error(
      `member-release-type-unsupported: ${subject.subject} 带了端部释放，` +
        `但派生规则把它派生为 ${elementType}；` +
        (nonlinearPath
          ? '该分析类型派生的是共旋 / 集中塑性铰单元，它们没有释放参数（非线性 / 阶段的释放 fail-closed）。' +
            '请改用 linear 分析（释放可用），或把铰接处拆成两个**坐标错开大于结点容差**的结点、' +
            '用 Link 单元连接（同坐标的两个结点会被派生合并，不能表达铰）。'
          : '端部释放只支持 frame3d（两结点空间梁柱）；' +
            '请把该构件派生为 frame3d，或删除 releases。'),
    )
  }

  const mechanism = releaseMechanismIssues(
    releasedByEnd.get('i') ?? [],
    releasedByEnd.get('j') ?? [],
    subject,
  )
  if (mechanism.length > 0) {
    throw new Error(mechanism.map((issue) => `${issue.code}: ${issue.message}`).join('\n'))
  }

  const iDofs = releasedByEnd.get('i') ?? []
  const jDofs = releasedByEnd.get('j') ?? []
  // 空端不写键：`{ i: [] }` 与 `{}` 是同一语义（刚接），让 IR 里不出现
  // "有 releases 但两个端都空" 这种等价却不同形的对象（inputHash 才能稳定）。
  return {
    ...(iDofs.length === 0 ? {} : { i: iDofs }),
    ...(jDofs.length === 0 ? {} : { j: jDofs }),
  }
}

/**
 * 把整根构件的释放落到**某一个分段单元**上。
 *
 * @param releases 构件级释放；`undefined` = 两端刚接
 * @param keepsI 该段是否包含构件 i 端（变截面第一段 / 虚面导荷第一段）
 * @param keepsJ 该段是否包含构件 j 端（最后一段）
 */
function elementReleasesForSegment(
  releases: ElementReleases | undefined,
  keepsI: boolean,
  keepsJ: boolean,
): ElementReleases | undefined {
  if (releases === undefined) return undefined
  const iDofs = keepsI ? releases.i : undefined
  const jDofs = keepsJ ? releases.j : undefined
  if (iDofs === undefined && jDofs === undefined) return undefined
  return {
    ...(iDofs === undefined ? {} : { i: iDofs }),
    ...(jDofs === undefined ? {} : { j: jDofs }),
  }
}

/** 虚面 / 非 frame 构件上的释放：派生入口的显式拒绝（不静默丢）。 */
function assertNoReleases(member: StructMember, why: string): void {
  const raw: unknown = member.releases
  if (raw === undefined) return
  if (!isRecord(raw)) {
    throw new Error(
      `member-release-invalid: 构件 ${member.id}（${member.kind}）的 releases 必须是对象 ` +
        `\`{ i?: [...], j?: [...] }\`（实际 ${describeValue(raw)}）；请修正或删除该字段。`,
    )
  }
  const present = (['i', 'j'] as const).some((end) => {
    const released: unknown = raw[end]
    // 非数组（含 null / 字符串）同样算"写了释放"：静默当成没写会把坏字段
    // 藏到求解阶段，甚至按刚接算完。
    return Array.isArray(released) ? released.length > 0 : released !== undefined
  })
  if (!present) return
  throw new Error(
    `member-release-type-unsupported: 构件 ${member.id}（${member.kind}）带了端部释放，` +
      `但${why}；端部释放只支持派生为 frame3d 的杆系构件。` +
      '请删除 releases，或改用梁 / 柱构件。',
  )
}

/** 登记材料使用（自重缺密度检查用）；同一材料被多根构件引用时追加构件 id。 */
function registerMaterialUse(
  use: Map<string, MaterialUsage>,
  material: ResolvedMaterial,
  memberId: number,
): void {
  const usage = use.get(material.id)
  if (usage === undefined) {
    use.set(material.id, { material, members: [memberId] })
  } else {
    usage.members.push(memberId)
  }
}

/** 派生过程中某个材料被哪些构件引用（自重缺密度检查用）。 */
interface MaterialUsage {
  readonly material: ResolvedMaterial
  readonly members: number[]
}

/**
 * 自重工况要求所有被构件引用的材料都有 `density`。
 *
 * 为什么在派生层检查、而不是只靠文档校验器：`deriveAnalysisModel` 是公开入口，
 * 文档校验器并不一定在每个调用路径上跑（演示就是直接 `new StructModelStore`）。
 * 而 "gravity ≠ 0 但 density 缺失" 在 femrs 内核里会静默按 0 算自重——
 * 结果看起来正常却整体偏小，是典型的静默错误。这里必须在派生阶段拦下。
 *
 * 只检查**被派生构件引用的材料**：未被引用的材料定义不参与自重，缺密度不影响结果。
 */
function assertSelfWeightMaterials(
  usage: ReadonlyMap<string, MaterialUsage>,
  loadCases: readonly LoadCase[],
  gravityPatternsByCase: ReadonlyMap<string, readonly string[]>,
): void {
  const gravityCases = loadCases.filter((loadCase) => (loadCase.gravity ?? 0) !== 0)
  if (gravityCases.length === 0) return

  const missing = [...usage.values()].filter((entry) => entry.material.density === undefined)
  if (missing.length === 0) return

  // 消息必须指出**是哪个样式**贡献了自重：v1 时自重系数在工况上，用户看工况名
  // 就知道去哪改；v2 里系数在样式上，只说工况名会让人找不到真正该补 density 的地方。
  const caseNames = gravityCases
    .map((loadCase) => {
      const sources = gravityPatternsByCase.get(loadCase.name) ?? []
      return sources.length > 0
        ? `${loadCase.name}（自重来自 ${sources.join('、')}）`
        : loadCase.name
    })
    .join('、')
  const detail = missing
    .map(
      (entry) =>
        `材料 ${entry.material.name}（id ${entry.material.id}，用于构件 ${entry.members.join('、')}）`,
    )
    .join('；')
  throw new Error(
    `工况 ${caseNames} 要算自重（Σ 样式的 selfWeightMultiplier × 工况系数 ≠ 0），` +
      `但 ${detail} 没有 density（kg/m³）。` +
      'femrs 内核在 density 缺失时把自重当 0，结果会看起来正常却整体偏小。' +
      '请在材料定义里补上质量密度，或把不施加自重的样式的 selfWeightMultiplier 置 0。',
  )
}

/* ───────────────────────── 文档层锚点 → IR 结点 ───────────────────────── */

/**
 * 锚点定位上下文。
 *
 * 支座与结点荷载在文档层都锚在**构件端点**（ADR-0017 §七），派生时按端点坐标的
 * `nodeKey` 落到已派生出的结点上；**落不到就失败，不新建结点**——
 * 新建一个只有约束/荷载的孤立结点会让求解器报奇异，而原因早已离开现场。
 */
/**
 * v7 的**精确坐标键**：不做任何容差量化。
 *
 * 用 NUL 分隔三个分量而不是逗号：数字字符串本身不会含 NUL，避免
 * `(1, 23)` 与 `(12, 3)` 这类拼接歧义。
 */
function exactNodeKey(point: Point3): string {
  return `${String(point[0])}\u0000${String(point[1])}\u0000${String(point[2])}`
}

interface AnchorContext {
  readonly nodeIndex: ReadonlyMap<string, number>
  readonly tolerance: number
  /**
   * v7：**精确坐标键 → 分析结点**（不按容差合并）。
   *
   * 质量源把面荷载按角点均分质量，只拿得到坐标（`massSurfacePolygon`），
   * 需要按坐标反查结点。v7 的结点身份来自 joint，`nodeIndex` 用精确坐标键
   * （见 `exactNodeKey`）；`locateNode` 必须用同一套键，否则"结点明明存在、
   * 却按容差键查不到"。v6 没有这张表（缺省 = 按容差键查 `nodeIndex`）。
   */
  readonly exactNodeIndex?: ReadonlyMap<string, number>
  /**
   * v7：构件 id → 与 `points / corners / vertices` **同序**的 joint id。
   *
   * 有了它，`(构件, 端)` 锚点可以**按身份**落到 joint，而不是按坐标容差找结点：
   * v7 允许两个坐标重合、身份不同的 joint（`splitJoint` 的铰接拆分），按坐标
   * 反查会把荷载 / 支座绑到错误的那一个。v6 没有 joint，缺省。
   */
  readonly memberJointIds?: ReadonlyMap<number, readonly number[]>
  /** v7：joint id → 分析结点 id（已被单元使用、且未在孤立结点剔除中被删）。 */
  readonly jointNodes?: ReadonlyMap<number, number>
  /** v8 原生荷载解析上下文：存在时直接按 joint id 解析节点荷载 / 强制位移，不再构造 `{member, end}` 假锚点。 */
  readonly v8?: {
    readonly axesById: ReadonlyMap<number, LocalAxes>
    readonly solidOnlyJoints: ReadonlySet<number>
    readonly frameJoints: ReadonlySet<number>
    readonly warnedSkipped: Set<string>
    readonly skippedWarnings: DerivationWarning[]
  }
}

interface ResolvedV8LoadJoint {
  readonly node: number
  readonly joint: number
  readonly axes: LocalAxes | undefined
  readonly isSolidOnly: boolean
  readonly isFrame: boolean
}

/** v8 荷载节点解析：直接按 joint id 查已派生分析结点；孤立节点发出一次警告并跳过。 */
function resolveV8LoadJoint(
  context: AnchorContext,
  rawJoint: unknown,
  patternId: number,
  loadIndex: number,
  loadKind: string,
  label: string,
): ResolvedV8LoadJoint | undefined {
  const v8 = context.v8
  if (v8 === undefined) {
    throw new Error(`派生内部不一致：${label} 在缺少 v8 上下文时收到 joint 引用。`)
  }
  if (typeof rawJoint !== 'number' || !Number.isInteger(rawJoint) || rawJoint <= 0) {
    throw new Error(
      `${label}：结点引用 ${describeValue(rawJoint)} 不是正整数 joint id。`,
    )
  }
  const node = context.jointNodes?.get(rawJoint)
  if (node === undefined) {
    const key = `${patternId}:${loadIndex}`
    if (!v8.warnedSkipped.has(key)) {
      v8.warnedSkipped.add(key)
      v8.skippedWarnings.push({
        code: 'anchor-not-on-member-endpoint',
        message:
          `荷载样式 ${patternId} 的 loads[${loadIndex}]（${loadKind}）被跳过：` +
          `锚定的结点 ${rawJoint} 不属于任何已派生构件（孤立 joint），` +
          '不进分析 IR。给该结点接一根构件后这条荷载自动生效；文档里的荷载行没有被删除。',
      })
    }
    return undefined
  }
  return {
    node,
    joint: rawJoint,
    axes: v8.axesById.get(rawJoint),
    isSolidOnly: v8.solidOnlyJoints.has(rawJoint),
    isFrame: v8.frameJoints.has(rawJoint),
  }
}

/** 按 id 找构件；找不到时给出可操作说明（锚点不能悬空）。 */
function requireMember(
  members: ReadonlyMap<number, StructMember>,
  memberId: unknown,
  label: string,
): StructMember {
  if (typeof memberId !== 'number' || !Number.isInteger(memberId) || memberId <= 0) {
    throw new Error(
      `${label}：构件引用 ${describeValue(memberId)} 不是正整数 id；` +
        '支座与荷载都锚在构件端点上，请改成已有构件的编号。',
    )
  }
  const member = members.get(memberId)
  if (member === undefined) {
    throw new Error(
      `${label}：锚定在不存在的构件 ${memberId} 上；` +
        '支座与荷载锚在构件端点上（ADR-0017 §七），请先补上该构件或修正引用。',
    )
  }
  return member
}

/** 构件端点坐标：`i` = 第一个控制点，`j` = 最后一个控制点。 */
function endpointPoint(member: StructMember, end: unknown, label: string): Point3 {
  if (end !== 'i' && end !== 'j') {
    throw new Error(
      `${label}：构件 ${member.id} 的端部 ${describeValue(end)} 不被识别；` +
        '可用值：i（第一个控制点）/ j（最后一个控制点）。',
    )
  }
  // 体块的 points 可以省略：锚点回退到 vertices[0] / vertices[last]（ADR-0030 D2）。
  // 与文档校验器共用 `memberAnchorPoints`，避免"校验按 points、派生按 vertices"分裂。
  const points = memberAnchorPoints(member)
  if (points === undefined) {
    throw new Error(
      `${label}：构件 ${member.id} 没有控制点（块体的 points 可省略，但必须给出 vertices），` +
        `无法定位 ${end} 端；请先修正构件几何。`,
    )
  }
  const point = end === 'i' ? points[0] : points[points.length - 1]
  if (point === undefined) {
    throw new Error(
      `${label}：构件 ${member.id} 的 ${end} 端没有控制点坐标；请先修正构件几何。`,
    )
  }
  return point
}

/**
 * 按坐标找已派生出的结点；落不到就显式失败（绝不新建孤立结点）。
 *
 * v6 用 1 µm 容差键（"同坐标视为同一结点"）；v7 用**精确坐标键**——结点身份
 * 由 joint 给出，两个坐标相近但身份不同的 joint 不能被容差键合并，而同一个
 * joint 的坐标是同一份数值（投影 / 插值都取自它），精确匹配即可。
 */
function locateNode(point: Point3, context: AnchorContext, label: string): number {
  const node =
    context.exactNodeIndex === undefined
      ? context.nodeIndex.get(nodeKey(point, context.tolerance))
      : context.exactNodeIndex.get(exactNodeKey(point))
  if (node === undefined) {
    throw new Error(
      `${label}：端点坐标 (${point.join(', ')}) 在派生出的结点中找不到` +
        `（合并容差 ${context.tolerance} m）；锚点必须落在已派生的构件端点上，派生不猜结点。`,
    )
  }
  return node
}

/**
 * v7：把 `(构件, 端)` 按 joint 身份解析成分析结点；v6 返回 `undefined`。
 *
 * 面的 `j` 端是 `corners[2]`（不是最后一个角点）：这与 `memberAnchorPoints` /
 * `endpointPoint` / `toV6View` 的锚点口径一致，四角面 `j` 端不能用 `joints[3]`。
 */
function memberEndJointNode(
  member: StructMember,
  end: MemberEnd,
  context: AnchorContext,
): number | undefined {
  if (context.memberJointIds === undefined) return undefined
  const joints = context.memberJointIds.get(member.id)
  if (joints === undefined || joints.length === 0) return undefined
  const index = end === 'i' ? 0 : member.kind === 'surface' ? 2 : joints.length - 1
  const joint = joints[index]
  if (joint === undefined) return undefined
  return context.jointNodes?.get(joint)
}

/** 解析一个 `(构件 id, 端)` → `(构件, 端点坐标, 结点 id)`。 */
function resolveAnchor(
  members: ReadonlyMap<number, StructMember>,
  context: AnchorContext,
  memberId: unknown,
  end: unknown,
  label: string,
): {
  readonly member: StructMember
  readonly point: Point3
  readonly end: MemberEnd
  readonly node: number
} {
  const member = requireMember(members, memberId, label)
  const point = endpointPoint(member, end, label)
  // endpointPoint 已校验 end 只能是 'i' / 'j'，这里的断言只是把结论带给调用方。
  const resolvedEnd = end as MemberEnd
  // v7 优先按 joint 身份定位；落不到（该 joint 没派生单元）再按坐标找，
  // 后者会给出"锚点必须落在已派生的构件端点上"的原生消息。
  const node = memberEndJointNode(member, resolvedEnd, context) ?? locateNode(point, context, label)
  return { member, point, end: resolvedEnd, node }
}

/* ───────────────────────── 自由度与数值工具 ───────────────────────── */

/** 规则声明的每结点自由度；缺省 6（`frame3d`）。 */
function resolveDofs(rules: DerivationRules): number {
  const dofs = rules.dofs ?? FRAME3D_DOFS
  if (!Number.isInteger(dofs) || dofs < 1 || dofs > FRAME3D_DOFS) {
    throw new Error(
      `派生规则的每结点自由度 dofs=${String(dofs)} 非法：必须是 1–${FRAME3D_DOFS} 的整数` +
        `（${FRAME3D_DOFS} = 三维刚架含转动，3 = 只含平动）。dofs 决定荷载分量与约束掩码的位宽。`,
    )
  }
  return dofs
}

/** 掩码的有效位宽（`0b111` → 3）。 */
function maskWidth(mask: number): number {
  let width = 0
  let value = mask >>> 0
  while (value !== 0) {
    width += 1
    value >>>= 1
  }
  return width
}

/** 非负有限数（弹簧刚度、荷载集度都要过这一关）。 */
function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** 有限数（沉降可正可负，只要求有限）。 */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 数值的紧凑显示，用于错误消息（消除浮点尾差）。 */
function formatNumber(value: number): string {
  return String(Number(value.toPrecision(6)))
}

/** 三分量的紧凑显示。 */
function formatTriple(x: number, y: number, z: number): string {
  return `(${formatNumber(x)}, ${formatNumber(y)}, ${formatNumber(z)})`
}

/** 预设名是否是 `SUPPORT_PRESETS` 里已登记的值（运行时可能是任意字符串）。 */
function isSupportPreset(value: unknown): value is SupportPreset {
  return typeof value === 'string' && (SUPPORT_PRESETS as readonly string[]).includes(value)
}

/** 两套局部轴基是否逐位相同（轴基是离散输入，不做容差；容差只用于几何校验）。 */
function sameLocalAxes(left: LocalAxes, right: LocalAxes): boolean {
  for (const axis of ['x', 'y', 'z'] as const) {
    for (let index = 0; index < 3; index += 1) {
      if (left[axis][index] !== right[axis][index]) return false
    }
  }
  return true
}

/** 复制轴基：IR 是独立数据，不能让下游继续引用文档里的数组。 */
function copyLocalAxes(axes: LocalAxes): LocalAxes {
  return { x: [...axes.x], y: [...axes.y], z: [...axes.z] }
}

/**
 * 局部系分量 → 全局分量（ADR-0057 §2）：
 * `v_global = c_x·x + c_y·y + c_z·z`，即 `Rᵀ·v_local`。
 *
 * 力与力矩都是向量；右手单位基（det = +1）下两者用同一变换，不引入伪向量
 * 的额外符号——内核的结点力入口本来就只认全局分量。
 */
function localVectorToGlobal(
  axes: LocalAxes,
  local: readonly [number, number, number],
): [number, number, number] {
  const [cx, cy, cz] = local
  return [
    cx * axes.x[0] + cy * axes.y[0] + cz * axes.z[0],
    cx * axes.x[1] + cy * axes.y[1] + cz * axes.z[1],
    cx * axes.x[2] + cy * axes.y[2] + cz * axes.z[2],
  ]
}

/* ───────────────────────── 支座 → restraints ───────────────────────── */

/**
 * 支座 → IR 约束，并把 v6 `Support.axes` 汇总成结点局部坐标轴（ADR-0057 §4）。
 *
 * 映射规则（与契约包 `Support` / `Restraint` 的注释一致）：
 *  - `fixed` 给出时以它为准；否则由 `SUPPORT_PRESET_FIXED[preset]` 解析。
 *    **两者不一致时校验器会报 `support-mask-preset-mismatch`**，派生不重新裁决，
 *    否则"读到哪一边"会决定结果。
 *  - `springs` 原样转进 `Restraint.springs`（长度必须等于模型自由度）。
 *    弹簧是**机械量**，派生是求解器无关的：适配层能把 6 个分量逐分量交给内核
 *    `addSpring`（0 = 不连接），换求解器也能复用同一份 IR。
 *  - `settlement` 原样转进 `Restraint.settlement`（长度必须等于模型自由度）。
 *    **符号不翻转**：结点在 `nodeAxes` 中时分量沿对应**局部轴的正方向**，否则
 *    沿全局正方向；向下沉降 δ（全局 Z 向上、无局部轴）由用户写成 `-δ`。派生
 *    替用户翻转会让同一份文档在"改过派生规则"前后得到相反方向的沉降，且不报错。
 *  - `axes` **不再进 `Restraint`**（IR 已删除 `Restraint.axes`）：v6 支座上的
 *    局部轴改由调用方汇总成 `AnalysisModel.nodeAxes`。一个结点只有一套轴——它是
 *    结点属性，不属于某条支座；同一结点出现两套不一致的轴时显式失败，因为内核
 *    `setNodeAxes` 是"最后写生效"，静默取一套会让约束方向取决于遍历顺序。
 *
 * 派生只拒绝轴基**形状**不对（三个三分量有限向量）；单位性 / 正交性 / 右手性
 * 是文档校验器的职责（`support-axes-*`），派生不重复裁决——否则"校验说通过、
 * 派生说不过"会让用户不知道该信哪一层。
 *
 * 同一物理结点上的第二个支座（不论预设是否相同）一律失败：ADR-0017 §七 要求
 * 冲突必须报告、不能静默取其一。
 *
 * `settlement` 非零分量本身就是约束（等价于带值的固定），因此
 * 即使 `fixed === 0` 也不构成"空支座"——见下面的 `support-empty` 判断。
 */
/** 校验单条支座的力学约束字段并产出 `Restraint` 核心（v6 Support 与 v8 JointSupport 共用）。 */
function validateRestraintFields(args: {
  readonly node: number
  readonly label: string
  readonly rawPreset: unknown
  readonly rawFixed: unknown
  readonly springs: unknown
  readonly settlement: unknown
  readonly isSolidSettlementTarget: boolean
  readonly solidAnchorLabel?: string
  readonly dofs: number
}): Restraint {
  const { node, label, rawPreset, rawFixed, springs, settlement, isSolidSettlementTarget, dofs } = args
  if (!isSupportPreset(rawPreset)) {
    throw new Error(
      `${label} 的预设 ${describeValue(rawPreset)} 不被派生识别；` +
        `可用值：${SUPPORT_PRESETS.join(' / ')}。请改正该值或升级程序。`,
    )
  }

  // 给了 fixed 就以 fixed 为准：它是 IR 层面的机械量。
  // 与 preset 是否一致属于文档校验（support-mask-preset-mismatch），这里不重复裁决。
  // `custom` 是唯一没有默认掩码的预设：缺 fixed 时派生无法猜用户要约束什么，
  // 必须报错而不是静默按 0 处理（0 会被当成"空支座"）。
  const defaultFixed = supportPresetFixed(rawPreset)
  if (rawFixed === undefined && defaultFixed === undefined) {
    throw new Error(
      `${label} 的预设是自定义（custom），但没有给出 fixed 掩码：` +
        '自定义预设没有默认映射，必须显式给出 6 个自由度里哪些被固定（0–63 整数）。' +
        '只加弹簧请写 fixed: 0 并给非零弹簧；只固定部分自由度请按 ' +
        '[uX,uY,uZ,rX,rY,rZ] 位序给掩码。',
    )
  }
  const fixed = rawFixed ?? defaultFixed ?? 0
  if (typeof fixed !== 'number' || !Number.isInteger(fixed) || fixed < 0 || fixed > 0b111111) {
    throw new Error(
      `${label} 的固定掩码 fixed=${describeValue(fixed)} 非法：必须是 0–63 的整数` +
        '（6 个自由度之外没有位可固定，越界掩码会被当作别的自由度解释）。',
    )
  }
  if (maskWidth(fixed) > dofs) {
    throw new Error(
      `${label} 的固定掩码 0b${fixed.toString(2).padStart(6, '0')} 位宽超出模型自由度 dofs=${dofs}：` +
        `该模型没有第 ${dofs} 个之后的自由度。请把规则 dofs 设为 ${FRAME3D_DOFS}，或改用只约束可用自由度的预设（如 pinned）。`,
    )
  }

  if (springs !== undefined) {
    const valid =
      Array.isArray(springs) &&
      springs.length === dofs &&
      springs.every(isNonNegativeFinite)
    if (!valid) {
      throw new Error(
        `${label} 的弹簧刚度必须是 ${dofs} 个非负有限数值（N/m、N·m/rad），` +
          `实际 ${describeValue(springs)}；长度必须与模型自由度一致，非法值会污染刚度矩阵。`,
      )
    }
  } else if (rawPreset === 'spring') {
    throw new Error(
      `${label} 的预设是 spring，但没有给出 springs：弹性支座不固定任何自由度，` +
        '缺刚度等于一个什么都不约束的空支座。请补 6 个分量，或把预设改为不带刚度的形式。',
    )
  }

  // 同一自由度既被固定掩码约束、又挂了非零弹簧 → 物理矛盾（内核 INVALID_MODEL）。
  if (springs !== undefined) {
    const typedSprings = springs as readonly number[]
    const conflicts: string[] = []
    for (let dof = 0; dof < 6 && dof < typedSprings.length; dof++) {
      const stiffness = typedSprings[dof] ?? 0
      if (stiffness === 0) continue
      if (((fixed >> dof) & 1) !== 1) continue
      conflicts.push(`自由度 ${dof}（固定掩码位=1，弹簧 k=${formatNumber(stiffness)}）`)
    }
    if (conflicts.length > 0) {
      throw new Error(
        `${label} 在${conflicts.join('、')}上既固定又加弹簧：` +
          '被强制的自由度再挂弹簧在物理上矛盾，内核会报 INVALID_MODEL。' +
          '请二选一；同一结点的不同自由度可以分别固定 / 加弹簧。',
      )
    }
  }

  if (settlement !== undefined) {
    const valid =
      Array.isArray(settlement) && settlement.length === dofs && settlement.every(isFiniteNumber)
    if (!valid) {
      throw new Error(
        `${label} 的沉降 settlement 必须是 ${dofs} 个有限数值（平动 m、转动 rad），` +
          `实际 ${describeValue(settlement)}；长度必须与模型自由度一致，` +
          'NaN / Infinity 会让整条位移向量变成 NaN。' +
          '注意符号约定：缺省（无 axes）时值沿该分量的**全局正方向**，给了 axes 时沿对应' +
          '**局部轴的正方向**；向下沉降 δ（全局 Z 向上、无 axes）请写 -δ——' +
          '派生不会替你翻转符号。',
      )
    }
    const typedSettlement = settlement as readonly number[]
    const typedSprings = springs as readonly number[] | undefined
    for (let dof = 0; dof < typedSettlement.length; dof++) {
      const value = typedSettlement[dof]
      const spring = typedSprings?.[dof]
      if (value !== undefined && value !== 0 && spring !== undefined && spring !== 0) {
        throw new Error(
          `${label} 的第 ${dof} 个自由度同时给出了非零沉降（${formatNumber(value)}）与` +
            `弹簧刚度（${formatNumber(spring)}）：被强制的自由度再挂弹簧在物理上矛盾，` +
            '内核会报 INVALID_MODEL。请二选一（同一结点的其它自由度可以分别处理）。',
        )
      }
    }
  }

  if (
    isSolidSettlementTarget &&
    Array.isArray(settlement) &&
    (settlement as readonly number[]).some((value) => value !== 0)
  ) {
    throw new Error(
      `solid-settlement-unsupported: ${label} ${args.solidAnchorLabel ?? '所在结点属于体块构件'}，` +
        '并给出了非零沉降 / 指定位移：P5.1 不支持对实体施加指定位移' +
        '（实体结点只有平动自由度，纯实体结点的转动分量由内核自动约束，' +
        '平动指定位移与自动约束语义冲突）。' +
        '请改用支座固定（fixed 掩码）或弹簧约束该结点，或把指定位移折算成结点力；' +
        '体块的指定位移归 P5.2。',
    )
  }

  const typedSprings = springs as readonly number[] | undefined
  const typedSettlement = settlement as readonly number[] | undefined
  const noEffectiveSpring =
    typedSprings === undefined || typedSprings.every((value) => value === 0)
  const hasEffectiveSettlement =
    typedSettlement !== undefined && typedSettlement.some((value) => value !== 0)
  if (fixed === 0 && noEffectiveSpring && !hasEffectiveSettlement) {
    throw new Error(
      `support-empty: ${label} 的固定掩码 fixed=0 且没有有效的 springs（缺省或全为 0）或 settlement，` +
        '不约束任何自由度；派生后它是一个"空支座"，求解时会被当成没有约束（模型可能奇异）。' +
        '请给出 fixed > 0 的预设（fixed/pinned/roller），或补上非零弹簧刚度 / 沉降；' +
        '自定义（custom）预设请显式勾选至少一个自由度。',
    )
  }

  return {
    node,
    fixed,
    ...(typedSprings === undefined ? {} : { springs: [...typedSprings] }),
    ...(typedSettlement === undefined ? {} : { settlement: [...typedSettlement] }),
  }
}

/** v8 原生结点支座 → `Restraint`（直接读 `Joint.support`，不构造假 `Support`）。 */
function deriveJointRestraints(
  joints: readonly Joint[],
  jointNodes: ReadonlyMap<number, number>,
  solidOnlyJoints: ReadonlySet<number>,
  dofs: number,
  warnings: DerivationWarning[],
): readonly Restraint[] {
  const restraints: Restraint[] = []
  for (const joint of joints) {
    const support: JointSupport | undefined = joint.support
    if (support === undefined) continue
    const node = jointNodes.get(joint.id)
    if (node === undefined) {
      warnings.push({
        code: 'anchor-not-on-member-endpoint',
        message:
          `结点 ${joint.id} 的支座被跳过：该结点不属于任何已派生构件（孤立 joint），` +
          '不进分析 IR，支座没有自由度可约束。给该结点接一根构件后支座自动生效；' +
          '这条只是跳过，文档里的支座没有被删除。',
      })
      continue
    }
    restraints.push(
      validateRestraintFields({
        node,
        label: `支座 ${describeValue(joint.id)}`,
        rawPreset: support.preset,
        rawFixed: support.fixed,
        springs: support.springs,
        settlement: support.settlement,
        isSolidSettlementTarget: solidOnlyJoints.has(joint.id),
        solidAnchorLabel: `锚在体块结点 ${joint.id} 上`,
        dofs,
      }),
    )
  }
  return restraints
}

function deriveRestraints(
  supports: readonly Support[],
  members: ReadonlyMap<number, StructMember>,
  context: AnchorContext,
  dofs: number,
): { readonly restraints: readonly Restraint[]; readonly nodeAxes: readonly NodeLocalAxes[] } {
  const restraints: Restraint[] = []
  const byNode = new Map<
    number,
    { readonly id: number; readonly member: number; readonly end: MemberEnd }
  >()
  /** 结点 → 局部轴基（v6 `Support.axes` 的汇总表；一个结点只能有一套）。 */
  const nodeAxesByNode = new Map<number, LocalAxes>()

  for (const [index, support] of supports.entries()) {
    if (!isRecord(support)) {
      throw new Error(
        `document-malformed: supports[${index}] 必须是支座对象（实际 ${describeValue(support)}）；` +
          '请检查文档结构后再派生。',
      )
    }
    const label = `支座 ${describeValue(support.id)}`
    const target: unknown = support.target
    if (!isRecord(target)) {
      throw new Error(
        `${label} 缺少 target（或不是对象）；请补上 { kind: 'member-end', member, end }。`,
      )
    }
    if (target['kind'] !== 'member-end') {
      throw new Error(
        `${label} 的锚定目标种类 ${describeValue(target['kind'])} 不被派生识别；` +
          '当前只支持 member-end（构件端点）。joint 锚定需要先把结点提升为文档层实体，' +
          '属于契约的 major 演进（ADR-0017 §七），派生不猜它约束的是哪个结点。',
      )
    }
    const anchor = resolveAnchor(
      members,
      context,
      target['member'],
      target['end'],
      label,
    )

    const restraint = validateRestraintFields({
      node: anchor.node,
      label,
      rawPreset: support.preset,
      rawFixed: support.fixed,
      springs: support.springs,
      settlement: support.settlement,
      isSolidSettlementTarget: isSolidKind(anchor.member.kind),
      solidAnchorLabel: `锚在体块构件 ${anchor.member.id} 的 ${anchor.end} 端`,
      dofs,
    })

    const axes = support.axes
    if (axes !== undefined && !isLocalAxesShape(axes)) {
      throw new Error(
        `${label} 的局部坐标轴 axes 必须是 { x, y, z } 三个长度为 3 的有限数值向量` +
          `（局部 x/y/z 轴在全局中的方向余弦），实际 ${describeValue(axes)}；` +
          '形状不对无法确定约束方向，请补齐或删掉 axes（缺省 = 全局轴）。',
      )
    }

    const previous = byNode.get(anchor.node)
    if (previous !== undefined) {
      throw new Error(
        `support-target-duplicate: 结点 ${anchor.node} 上有多个支座声明：` +
          `支座 ${previous.id}（构件 ${previous.member}, ${previous.end} 端）与 ` +
          `支座 ${support.id}（构件 ${anchor.member.id}, ${anchor.end} 端）；` +
          '派生后它们约束同一结点，必须报冲突，不能静默取其一（ADR-0017 §七）。' +
          '请删掉多余支座，或把它们的预设合并成一个。',
      )
    }
    byNode.set(anchor.node, { id: support.id, member: anchor.member.id, end: anchor.end })

    if (axes !== undefined) {
      const previousAxes = nodeAxesByNode.get(anchor.node)
      if (previousAxes !== undefined && !sameLocalAxes(previousAxes, axes)) {
        throw new Error(
          `node-axes-conflict: 结点 ${anchor.node} 汇总出两套不同的局部坐标轴（axes）：` +
            '同一结点只能有一套坐标基。v6 文档把轴挂在支座上，两条支座落在同一结点时' +
            '无法回答"约束方向按哪一套"，内核 `setNodeAxes` 又是最后写生效——' +
            '静默取一套会让结果取决于遍历顺序。请把两套轴改成一致，或合并这两条支座。',
        )
      }
      if (previousAxes === undefined) nodeAxesByNode.set(anchor.node, copyLocalAxes(axes))
    }

    restraints.push(restraint)
  }

  // 按结点升序输出：同一输入的 IR 遍历顺序 / 哈希稳定，不依赖支座声明顺序。
  const nodeAxes: NodeLocalAxes[] = [...nodeAxesByNode.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([node, axes]) => ({ node, axes }))
  return { restraints, nodeAxes }
}

/**
 * 结点局部坐标轴与"内核自动结点基"互斥的派生期守卫。
 *
 *  - **实体单元**（ADR-0030 D3 / P5.1）：实体结点的转动分量靠内核"零刚度自动
 *    约束"隐式固定，而自动约束按**全局分量**判定；结点局部轴会改变自由度基，
 *    内核在装配阶段直接拒绝（且文案是纯板 / 纯膜的，会误导实体用户）。
 *  - **纯板 / 纯膜**（P4.2）：倾斜纯板 / 纯膜的结点局部基由内核按面法向**自动
 *    生成**；用户 `nodeAxes` 也在改变同一批结点的自由度基。两套基会互相覆盖，
 *    内核显式报 NOT_IMPLEMENTED、绝不静默选择一套。
 *
 * 数据源是 `AnalysisModel.nodeAxes`（IR 已删除 `Restraint.axes`，ADR-0057 §3）；
 * v6 链在派生内部调用，v7 入口在把 `joints[].csys` 汇总成 nodeAxes 之后再调一次
 * （投影后的 v6 形状不带轴，派生内部看不到它们）。IR 校验 / 适配层各再挡一次。
 */
function assertNodeAxesCompatible(
  elements: readonly AnalysisElement[],
  nodeAxes: readonly NodeLocalAxes[],
): void {
  if (nodeAxes.length === 0) return
  const nodes = nodeAxes
    .slice(0, 5)
    .map((entry) => entry.node)
    .join('、')
  const more = nodeAxes.length > 5 ? ` 等 ${nodeAxes.length} 个` : ''

  if (elements.some((element) => isAnySolidElementType(element.type))) {
    throw new Error(
      `solid-restraint-axes-unsupported: 模型里有体块（solid）构造出的实体单元，同时结点 ` +
        `${nodes}${more} 带局部坐标轴（nodeAxes）：` +
        '实体结点的转动分量由内核零刚度自动约束隐式固定，自动约束按**全局分量**判定，' +
        '结点局部轴会改变自由度基——两者互斥。请删除这些结点的 nodeAxes（把斜向约束分解到' +
        '全局分量），或把相关结点改用框架 / 壳承接（框架提供转动刚度，转动分量不再被' +
        '自动约束）；斜向方向约束归 P5.2。适配层不会静默忽略 nodeAxes。',
    )
  }

  if (elements.some((element) => isPlateMembraneElementType(element.type))) {
    throw new Error(
      `plate-membrane-restraint-axes-unsupported: 模型里有纯板 / 纯膜派生出的面单元，同时结点 ` +
        `${nodes}${more} 带局部坐标轴（nodeAxes）：` +
        '内核自动局部基与用户结点局部轴互斥；请去掉 axes（csys）或改用 shell。' +
        '倾斜纯板 / 纯膜的结点局部基由内核按面法向自动生成（无需用户输入，结果里以 ' +
        'autoLocalAxes 透出），用户 nodeAxes 会与它冲突（内核报 NOT_IMPLEMENTED，' +
        '不会静默覆盖任意一套）。需要斜向支座时请把方向分解到全局分量，' +
        '或把该面改成 shell（完整壳支持倾斜面、且不与自动基冲突）。',
    )
  }
}

/* ───────────────────────── 荷载 → forces / elementLoads ───────────────────────── */

/** 结点荷载的六个分量键；顺序即 IR 自由度 `0..5`（与契约包的 `NodalLoad` 一致）。 */
const NODAL_COMPONENT_KEYS = ['fx', 'fy', 'fz', 'mx', 'my', 'mz'] as const

/**
 * 线荷载的**局部**方向 → `ElementLoad.components` 下标。
 *
 * `frame3d` 的前三个分量是 `qx/qy/qz`（局部 x/y/z 向分布力），所以
 * `local-x/y/z` 直接落到 `0/1/2`。`local-x`（沿杆轴的分布荷载）只有在**全部**
 * 目标单元类型都声明支持分量 0 时才放行（见
 * {@link assertAxialLineLoadApplicable}）；内置线性/共旋/塑性铰框架已声明，
 * 自定义或其它类型没有声明时在派生层显式失败。**全局方向不在这里**：把全局向量
 * 折算成局部分量需要知道单元类型的局部轴，而局部轴由单元类型/求解器适配层定义
 * （IR 不提供），派生层不能复制一份适配层的轴约定（迟早会与它漂移）。
 * 全局方向显式拒绝。
 */
const LOCAL_LOAD_COMPONENT: Readonly<Record<string, number>> = {
  'local-u': 0,
  'local-v': 1,
  'local-w': 2,
}

/**
 * 线荷载的**轴向**分量下标：`local-x` → `0`（沿单元局部 x，即 i→j 杆轴）。
 *
 * 单独命名而不是在守卫里写 `0`：这道守卫要读成"所有目标单元类型是否声明支持
 * 轴向分量"，而不是"local-x 特判"。分量 0 就是轴向，这是 `[qx,qy,qz]` 的语义，
 * 与具体单元类型无关。
 */
const AXIAL_LOAD_COMPONENT = 0

/**
 * 派生层可见的内置单元类型能力声明：类型 id → `supportedLoadComponents`。
 *
 * 能力声明属于**契约包**，派生层只读、不猜：
 *
 *  - 全部内置单元类型（`frame3d`、`shell4`、共旋梁柱 / 桁架、集中塑性铰、
 *    Link）的声明都在契约包 `bio-struct-analysis/src/element-types.ts`，
 *    这里直接引用**同一组常量**，不另抄一份。
 *
 * 依赖方向是 solver → model：派生层不能反向 import 适配层（会成环），
 * 所以这张表是"派生层可见的契约声明投影"，不是另一份定义。迁移前
 * `frame3d` 的声明内联在适配层、这里只能镜像 `[1, 2]`；现在适配层注册的
 * 也是同一个 `FRAME3D_ELEMENT_TYPE`，同一事实只有一份来源。
 *
 * 派生守卫与适配层实际行为的一致性由 `bio-struct-solver-femrs` 的测试
 * `local-1 守卫：派生期提前失败，且与 femrs 的行为一致` 钉住：
 * 内核若将来接通 qx，那条测试会先红，提醒同时放宽这份声明与派生层守卫用例。
 */
const BUILTIN_ELEMENT_TYPE_LOAD_COMPONENTS: ReadonlyMap<string, readonly number[]> = new Map([
  [FRAME3D_ELEMENT_TYPE.id, FRAME3D_ELEMENT_TYPE.supportedLoadComponents],
  [FRAME3D_COROTATIONAL_ELEMENT_TYPE.id, FRAME3D_COROTATIONAL_ELEMENT_TYPE.supportedLoadComponents],
  [FRAME3D_PLASTIC_ELEMENT_TYPE.id, FRAME3D_PLASTIC_ELEMENT_TYPE.supportedLoadComponents],
  // cable 的分量语义是**全局** [wx, wy, wz]（不是 frame 的局部 qx/qy/qz），
  // 线荷载在进入局部投影之前已由 appendLineLoad 的悬链线分支单独处理。
  [CABLE_ELEMENT_TYPE.id, CABLE_ELEMENT_TYPE.supportedLoadComponents],
  [SHELL4_ELEMENT_TYPE.id, SHELL4_ELEMENT_TYPE.supportedLoadComponents],
  [SHELL4_COROTATIONAL_ELEMENT_TYPE.id, SHELL4_COROTATIONAL_ELEMENT_TYPE.supportedLoadComponents],
  [SHELL3_ELEMENT_TYPE.id, SHELL3_ELEMENT_TYPE.supportedLoadComponents],
  [SHELL3_COROTATIONAL_ELEMENT_TYPE.id, SHELL3_COROTATIONAL_ELEMENT_TYPE.supportedLoadComponents],
  [TRUSS_COROTATIONAL_ELEMENT_TYPE.id, TRUSS_COROTATIONAL_ELEMENT_TYPE.supportedLoadComponents],
  [LINK_ELEMENT_TYPE.id, LINK_ELEMENT_TYPE.supportedLoadComponents],
])

/** 内置单元类型声明的分布荷载分量；未登记的类型返回 `undefined`（派生层不知道，不猜）。 */
function supportedLoadComponentsOf(elementType: string): readonly number[] | undefined {
  return BUILTIN_ELEMENT_TYPE_LOAD_COMPONENTS.get(elementType)
}

/**
 * 派生期守卫：`local-x`（沿杆轴的分布荷载）若目标单元类型没有声明支持分量 0，
 * **在这里就显式失败**，不等模型校验 / 求解前才报 `element-load-component-unsupported`。
 *
 * ## 为什么必须提前（ADR-0021 §5.6）
 *
 * 文档层允许写 `local-x`，派生过去也照做，产出一份"看起来很合法"的 IR；
 * 错误要到 `validateAnalysisModel` / 适配层才出现，消息是
 * `element-load-component-unsupported`——用户看到的定位在"分量下标"。
 * 早一步失败能让诊断说明**出路**（改用声明支持分量的单元类型 / 等效结点力 /
 * 改用横向方向），也避免"文档能写、到求解才报错"。
 *
 * ## 为什么查声明而不是写死 `local-x` 不可用
 *
 * 分量能不能施加由**单元类型自己声明**（`ElementTypeSpec.supportedLoadComponents`）。
 * 内置 frame3d 及共旋/塑性铰框架已声明支持分量 0；自定义类型或其它单元仍可能
 * 不支持，所以这里逐个目标单元查表，
 * 全部支持才放行；有任何一个不支持（或派生层没有它的声明）就报错并点名类型。
 *
 * 只检查分量 0：`local-y/z` 等其它分量的支持性仍由 IR 校验按同一份声明裁决——
 * 本守卫只补"轴向不可施加"这一条更早、更可操作的诊断，不接管整张能力表。
 */
function assertAxialLineLoadApplicable(
  label: string,
  elementIds: readonly number[],
  elementById: ReadonlyMap<number, AnalysisElement>,
): void {
  const unsupported = new Map<string, readonly number[]>()
  const unknown = new Set<string>()
  for (const elementId of elementIds) {
    const element = elementById.get(elementId)
    if (element === undefined) {
      throw new Error(
        `派生内部不一致：线荷载引用的单元 ${elementId} 不在单元表里；请报告这个缺陷。`,
      )
    }
    const declared = supportedLoadComponentsOf(element.type)
    if (declared === undefined) {
      unknown.add(element.type)
      continue
    }
    if (!declared.includes(AXIAL_LOAD_COMPONENT)) unsupported.set(element.type, declared)
  }
  if (unsupported.size === 0 && unknown.size === 0) return

  const details = [
    ...[...unsupported].map(([type, declared]) => `${type} 声明 [${declared.join(', ')}]`),
    ...[...unknown].map((type) => `${type} 在派生层没有能力声明`),
  ].join('、')
  throw new Error(
    `line-load-axial-unsupported: ${label} 的方向 local-u 是沿杆轴（单元局部 u，i→j）的分布荷载，` +
      `但派生到的单元类型没有声明支持该分量（${details}）：` +
      '这份 IR 若继续往下走会被模型校验 / 适配层以 element-load-component-unsupported 拒绝；' +
      '派生现在提前失败，避免"文档层能写、到求解才报错"。' +
      '请改用声明了分量 0 的框架单元，或改用等效结点力（NodalLoad）/ local-v / local-w。',
  )
}

/** 同一工况里落在同一物理结点的结点荷载声明（用于冲突检测）。 */
interface NodalDeclaration {
  /** 这条声明来自哪个样式——冲突报告必须能指出贡献者。 */
  readonly pattern: string
  readonly joint?: number
  readonly member?: number
  readonly end?: MemberEnd
  /** 已经乘过样式参与系数的分量。 */
  readonly total: Float64Array
}

/** 一个工况里按结点分组的结点荷载声明。 */
type NodalGroups = Map<number, NodalDeclaration[]>

/**
 * 派生期对"有枚举、无荷载机制"的 kind 的**硬拒理由与出路**。
 *
 * 与文档校验层（`validate-document.ts` 的 `pattern-kind-not-implemented`，
 * 那是 **warning**）说的不是同一句话：校验层只要求用户"知道这件事"，
 * 本层要告诉用户"派生为什么停在这里、怎么才能继续算"。
 *
 * `temperature` 已不在此列：它有独立荷载条目 `TemperatureLoad`，派生写进
 * IR 的 `temperatureLoads`，由内核按约束应变求解——不再当外力、也不再拒绝。
 */
const NOT_DERIVABLE_PATTERN_KIND_REASONS: Record<
  NotImplementedPatternKind,
  { readonly why: string; readonly wayOut: string }
> = {
  prestress: {
    why:
      '预应力需要初应变 / 索单元来建立，不是外力；当外力算会得到看起来正常但错误的结果' +
      '（轴力与挠度都不对）',
    wayOut:
      '把该样式的 kind 改成 dead（并注明施加的是等效预应力效应及其依据），' +
      '或等内核初应变 / 索单元实现后再用 prestress',
  },
  moving: {
    why:
      '移动荷载需要影响线 / 移动荷载工况按位置求包络；按某个静力位置当外力算会漏掉最不利位置，' +
      '得到看起来正常但偏小的结果',
    wayOut:
      '把该样式的 kind 改成 dead（并注明这就是控制位置的等效效应、该位置就是控制工况），' +
      '或等内核影响线实现后再用 moving；不要留一个叫 moving 的样式让程序按恒载算',
  },
}

/** 运行时枚举守卫：`kind` 来自外部文档，不能只信类型。 */
function isNotImplementedPatternKind(value: unknown): value is NotImplementedPatternKind {
  return (
    typeof value === 'string' &&
    NOT_IMPLEMENTED_PATTERN_KINDS.some((kind) => kind === value)
  )
}

/**
 * 派生期守卫：**被工况引用**的未实现种类（prestress / moving）拒绝派生。
 *
 * 这是"最后一道闸"，**不依赖文档校验**：
 *  - 文档校验层对这些 kind 只报 warning（文档能打开、能编辑，用户才能把 kind
 *    改成 `dead`）；若派生也靠校验层拦，绕过 `StructModelStore.from()`
 *    直接调 `deriveAnalysisModel()` 的路径就会把它们当外力算；
 *  - 这里只认派生自己看到的文档：任何求解路径（store、workbench、直接调用）
 *    经过派生都会先撞上它。
 *
 * `temperature` 不在此列：它有自己的荷载条目与 IR 字段，派生会**正常展开**。
 *
 * 只查**被引用**的样式，与校验层、与 {@link deriveLoadCases} 的展开口径一致：
 * 没被任何工况引用的样式不进 IR，先建样式后接工况是正常编辑流程。
 *
 * 遍历刻意宽容（畸形引用跳过），把"引用解析"的错误留给 {@link indexPatterns}
 * 与 {@link deriveLoadCases} 的正式错误——这里抢着报错会改变既有错误的先后顺序。
 */
function assertReferencedPatternKindsDerivable(
  loadCases: readonly DocumentLoadCase[],
  patterns: readonly (LoadPattern | LoadPatternV7)[],
): void {
  // 先收集"样式 id → 引用它的工况名"：错误消息必须点名用户该去改哪条工况，
  // 而且多个工况引用同一样式时要一次列全，不让用户修一个再撞下一个。
  const referencingCaseNames = new Map<string, string[]>()
  for (const loadCase of loadCases) {
    if (!isRecord(loadCase)) continue
    // v4 工况按**样式名**引用（ADR-0024 §1）：样式名就是身份键，
    // 不会出现 v3 那种"数字 id 被 String() 化"的引用错位。
    const refs: unknown = loadCase['loads']
    if (!Array.isArray(refs)) continue
    const caseName: unknown = loadCase['name']
    const caseLabel =
      typeof caseName === 'string' && caseName.length > 0 ? caseName : '未命名工况'
    for (const ref of refs) {
      if (!isRecord(ref)) continue
      const patternName: unknown = ref['pattern']
      if (typeof patternName !== 'string' || patternName.length === 0) continue
      const names = referencingCaseNames.get(patternName)
      if (names === undefined) referencingCaseNames.set(patternName, [caseLabel])
      else names.push(caseLabel)
    }
  }

  for (const pattern of patterns) {
    if (!isRecord(pattern)) continue
    const patternName: unknown = pattern['name']
    if (typeof patternName !== 'string') continue
    const referencingCases = referencingCaseNames.get(patternName)
    if (referencingCases === undefined) continue
    const id: unknown = pattern['id']
    const kind: unknown = pattern['kind']
    if (!isNotImplementedPatternKind(kind)) continue
    const reason = NOT_DERIVABLE_PATTERN_KIND_REASONS[kind]
    throw new Error(
      `pattern-kind-not-derivable: 荷载样式 ${describeValue(pattern['name'])}（id ${id}）的` +
        `种类 ${kind} 被工况 ${referencingCases.join('、')} 引用；派生已拒绝——${reason.why}。` +
        `出路：${reason.wayOut}。` +
        '文档本身仍可打开与编辑：校验层只把这种情况记为 warning，改完 kind 后重新派生即可。',
    )
  }
}

/**
 * 校验并索引荷载样式。
 *
 * 派生只关心影响求解的字段（id / name / selfWeightMultiplier / loads）；
 * `kind` 不进入 IR，**未被工况引用**的未知 / 未实现种类只由文档校验器报 warning，
 * 这里不拒绝——拒绝一个不影响力学结果的字段会让"能算的模型算不了"。
 * 但**被工况引用**的未实现种类（prestress / moving）属于
 * "这批荷载不能当外力算"，由 {@link assertReferencedPatternKindsDerivable}
 * 在派生入口硬拒，不能留到这里才静默展开。
 */
function indexPatterns(
  input: readonly (LoadPattern | LoadPatternV7)[],
): ReadonlyMap<number, LoadPattern | LoadPatternV7> {
  const byId = new Map<number, LoadPattern | LoadPatternV7>()
  for (const [index, pattern] of input.entries()) {
    if (!isRecord(pattern)) {
      throw new Error(
        `document-malformed: patterns[${index}] 必须是荷载样式对象（实际 ${describeValue(pattern)}）。`,
      )
    }
    const id: unknown = pattern.id
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
      throw new Error(
        `pattern-id-invalid: patterns[${index}].id=${describeValue(id)} 不是正整数；` +
          '工况按 patternId 引用样式，非法 id 会让引用无法解析。',
      )
    }
    if (byId.has(id)) {
      throw new Error(
        `pattern-duplicate: 荷载样式 id ${id} 重复；工况按 id 引用样式，` +
          '重复编号会让引用静默指向其中一条。请改成文档内唯一编号。',
      )
    }
    const name: unknown = pattern.name
    if (typeof name !== 'string' || name.length === 0) {
      throw new Error(
        `document-malformed: 荷载样式 ${id} 的 name 必须是非空字符串（实际 ${describeValue(name)}）；` +
          '派生报告需要用它指认荷载来自哪个样式。',
      )
    }
    const multiplier = pattern.selfWeightMultiplier
    if (
      multiplier !== undefined &&
      (typeof multiplier !== 'number' || !Number.isFinite(multiplier) || multiplier < 0)
    ) {
      throw new Error(
        `pattern-self-weight-invalid: 荷载样式 ${name}（id ${id}）的 selfWeightMultiplier=` +
          `${describeValue(multiplier)} 必须是有限且 ≥ 0 的数值；` +
          '负值会让自重反向，NaN / Infinity 会让整条工况失去意义。',
      )
    }
    byId.set(id, pattern)
  }
  return byId
}

/** 结点荷载 → `LoadEntry`（分量已乘系数），并登记到本工况的结点分组。 */
function appendNodalLoad(
  nodal: NodalLoad | NodalLoadV7,
  loadCaseName: string,
  patternId: number,
  patternName: string,
  loadIndex: number,
  factor: number,
  members: ReadonlyMap<number, StructMember>,
  context: AnchorContext,
  dofs: number,
  forces: LoadEntry[],
  groups: NodalGroups,
): void {
  const rawNodal = nodal as unknown as Record<string, unknown>
  const isV8Nodal = context.v8 !== undefined && 'joint' in rawNodal
  let node: number
  let anchorJoint: number | undefined
  let anchorMember: StructMember | undefined
  let anchorEnd: MemberEnd | undefined
  let jointAxes: LocalAxes | undefined
  let isSolidTarget = false
  let label: string

  if (isV8Nodal) {
    const resolved = resolveV8LoadJoint(
      context,
      rawNodal['joint'],
      patternId,
      loadIndex,
      'nodal',
      `荷载工况 ${loadCaseName} 的结点荷载（样式 ${patternName}，系数 ${formatNumber(factor)}，结点 ${describeValue(rawNodal['joint'])}）`,
    )
    if (resolved === undefined) return
    node = resolved.node
    anchorJoint = resolved.joint
    jointAxes = resolved.axes
    isSolidTarget = resolved.isSolidOnly
    label = `荷载工况 ${loadCaseName} 的结点荷载（样式 ${patternName}，系数 ${formatNumber(factor)}，结点 ${resolved.joint}）`
  } else {
    const v6Nodal = nodal as NodalLoad
    label =
      `荷载工况 ${loadCaseName} 的结点荷载（样式 ${patternName}，系数 ${formatNumber(factor)}，` +
      `构件 ${describeValue(v6Nodal.member)}, ${describeValue(v6Nodal.end)} 端）`
    const anchor = resolveAnchor(members, context, v6Nodal.member, v6Nodal.end, label)
    node = anchor.node
    anchorMember = anchor.member
    anchorEnd = anchor.end
    isSolidTarget = isSolidKind(anchor.member.kind)
  }

  const direction: unknown = nodal.direction
  let components: unknown = nodal.components
  if (direction !== undefined) {
    if (direction !== 'gravity') {
      throw new Error(
        `nodal-load-direction-unsupported: ${label} 的方向 ${describeValue(direction)} 不被支持；` +
          '结点荷载的方向只有 gravity（力向量 = q × (0,0,-1)）。' +
          '要显式指定分量请用 components（fx / fy / fz / mx / my / mz）。',
      )
    }
    if (nodal.components !== undefined) {
      throw new Error(
        `nodal-load-form-conflict: ${label} 同时给了 components 与 direction: gravity；` +
          '两种形式互斥，无法判定以哪个为准。请只保留一种。',
      )
    }
    const rawQ: unknown = nodal.q
    if (typeof rawQ !== 'number' || !Number.isFinite(rawQ)) {
      throw new Error(
        `nodal-load-magnitude-invalid: ${label} 的重力结点荷载 q=${describeValue(rawQ)} 必须是有限数值（N）；` +
          'NaN / Infinity 会污染整个工况的结果。',
      )
    }
    if (rawQ === 0) {
      throw new Error(
        `nodal-load-empty: ${label} 的重力结点荷载 q=0：这条荷载不产生任何作用。` +
          '请给出非零集度，或删除这条荷载。',
      )
    }
    components = { fz: rawQ * GRAVITY_VECTOR[2] }
  } else if (nodal.q !== undefined) {
    throw new Error(
      `nodal-load-magnitude-invalid: ${label} 给了 q=${describeValue(nodal.q)} 但没有 direction；` +
        'q 只在 direction: gravity 时有意义（q > 0 向下）。请改用 components，或同时写 direction: gravity。',
    )
  }
  if (!isRecord(components)) {
    throw new Error(
      `${label} 缺少 components（或不是对象）；请按 { fx, fy, fz, mx, my, mz } 给出全局坐标下的分量（N / N·m），` +
        '或用 { direction: "gravity", q }（q > 0 向下）表达重力方向。',
    )
  }
  if (direction === undefined && jointAxes !== undefined && anchorJoint !== undefined) {
    components = rotateNodalComponentsToGlobal(
      components as NodalLoadComponents,
      jointAxes,
      `结点 ${anchorJoint} 的结点荷载`,
    )
  }
  if (!isRecord(components)) {
    throw new Error(`${label} 缺少 components（或不是对象）。`)
  }

  const values: number[] = []
  let hasNonZero = false
  for (const [dof, key] of NODAL_COMPONENT_KEYS.entries()) {
    const raw = components[key]
    if (raw === undefined) {
      values.push(0)
      continue
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new Error(
        `${label} 的分量 ${key}=${describeValue(raw)} 不是有限数值；` +
          'NaN / Infinity 会污染整个工况的结果，请修正该分量。',
      )
    }
    const value = raw * factor
    if (!Number.isFinite(value)) {
      throw new Error(
        `load-factor-overflow: ${label} 的分量 ${key} 乘以样式系数后不是有限数值` +
          `（${formatNumber(raw)} × ${formatNumber(factor)}）；请缩小荷载或系数。`,
      )
    }
    if (value !== 0) {
      hasNonZero = true
      if (dof >= dofs) {
        throw new Error(
          `load-dof-out-of-range: ${label} 的分量 ${key}=${formatNumber(value)} 对应自由度 ${dof}，` +
            `但模型每结点只有 dofs=${dofs} 个自由度，不存在该分量。` +
            '请把规则 dofs 设为 6（含平动 + 转动），或删除该分量——派生不做静默截断，' +
            '少施加一个荷载的结果会看起来正常却偏小。',
        )
      }
    }
    values.push(value)
  }

  if (!hasNonZero) {
    throw new Error(
      `nodal-load-empty: ${label} 的六个分量全为空或全零；这条荷载不产生任何作用。` +
        '请补上分量，或删除该条声明。',
    )
  }

  if (isSolidTarget) {
    const rotational = values.slice(3).some((value) => value !== 0)
    if (rotational) {
      throw new Error(
        `solid-rotational-load-unsupported: ${label} 在体块${anchorMember !== undefined ? `构件 ${anchorMember.id} 的端点` : `结点 ${String(anchorJoint)}`}施加了` +
          '转动分量（mx / my / mz），但实体结点没有转动自由度：纯实体结点的转动分量会被' +
          '内核零刚度自动约束隐式固定、荷载没有传力路径（内核报 INVALID_MODEL）；' +
          '与框架共结点时实体-框架按**铰接**连接，弯矩不会传入实体。' +
          '请把弯矩折算成作用在实体面上的**平动结点力**（力偶），' +
          '或改用刚性连接 / MPC（P5.2）表达刚接。',
      )
    }
  }

  for (const [dof, value] of values.entries()) {
    // 0 表示"该分量不施加"，不需要在 IR 里生成一条 0 荷载。
    if (value !== 0) forces.push({ node, dof, value })
  }

  const declaration: NodalDeclaration = {
    pattern: patternName,
    ...(anchorJoint !== undefined ? { joint: anchorJoint } : {}),
    ...(anchorMember !== undefined ? { member: anchorMember.id } : {}),
    ...(anchorEnd !== undefined ? { end: anchorEnd } : {}),
    total: Float64Array.from(values),
  }
  const declarations = groups.get(node)
  if (declarations === undefined) {
    groups.set(node, [declaration])
    return
  }
  declarations.push(declaration)
}

/** 本工况的结点荷载冲突：同一物理结点被多处声明 → 显式失败（不静默累加）。 */
function assertNoNodalConflicts(groups: NodalGroups, loadCaseName: string): void {
  for (const [node, declarations] of groups) {
    if (declarations.length <= 1) continue
    const entries = declarations
      .map((declaration) =>
        declaration.joint !== undefined
          ? `(样式 ${declaration.pattern}，结点 ${declaration.joint})`
          : `(样式 ${declaration.pattern}，构件 ${String(declaration.member)}, ${String(declaration.end)} 端)`,
      )
      .join('、')
    // 合力取**全部声明**的和：用户需要看到冲突本身，以及这些声明究竟施加了多大。
    const total = new Float64Array(NODAL_COMPONENT_KEYS.length)
    for (const declaration of declarations) {
      for (let dof = 0; dof < total.length; dof += 1) {
        total[dof] = (total[dof] ?? 0) + (declaration.total[dof] ?? 0)
      }
    }
    throw new Error(
      `nodal-load-conflict: 荷载工况 ${loadCaseName} 在结点 ${node} 有多处结点荷载声明（${entries}）；` +
        `合并后的合力 ${formatTriple(total[0] ?? 0, total[1] ?? 0, total[2] ?? 0)} N、` +
        `合力矩 ${formatTriple(total[3] ?? 0, total[4] ?? 0, total[5] ?? 0)} N·m。` +
        '派生必须显式失败，不能静默累加——请显式合并成一条声明，或删除多余的声明。' +
        '（不同样式贡献同一个结点也会落进这里：要么在样式层面合并，要么在工况里只引用一个。）',
    )
  }
}

/**
 * 悬链线索的参考弦线局部基（与内核 `CatenaryCable::local_axes` 逐条一致）。
 *
 * `e1` 沿节点 1→2 参考弦线；二维 `e2` 在 XY 内逆时针 90°；三维 `e2` 取 `+Z`
 *（弦线几乎平行 `+Z` 时取 `+Y`）在垂直于 `e1` 平面内的投影，`e3=e1×e2`。
 * 只用于把文档层的 local-u/v/w 线荷载解析成内核接受的全局向量；IR 的 cable
 * `ElementLoad.components` 因此始终是全局分量（向后兼容）。
 */
function cableReferenceAxes(
  p1: Point3,
  p2: Point3,
  dofs: number,
): { readonly e1: Point3; readonly e2: Point3; readonly e3: Point3 } {
  const dx = p2[0] - p1[0]
  const dy = p2[1] - p1[1]
  const dz = p2[2] - p1[2]
  const length = Math.hypot(dx, dy, dz)
  if (!Number.isFinite(length) || !(length > 0)) {
    throw new Error(
      'cable-line-load-axis-unsupported: 悬链线索两端坐标重合或非有限，无法确定参考局部基。',
    )
  }
  const e1: Point3 = [dx / length, dy / length, dz / length]
  if (dofs === 2) {
    return { e1, e2: [-e1[1], e1[0], 0], e3: [0, 0, 1] }
  }
  const reference: Point3 = Math.abs(e1[2]) > 0.999999 ? [0, 1, 0] : [0, 0, 1]
  const projection = reference[0] * e1[0] + reference[1] * e1[1] + reference[2] * e1[2]
  const rawE2: Point3 = [
    reference[0] - projection * e1[0],
    reference[1] - projection * e1[1],
    reference[2] - projection * e1[2],
  ]
  const e2Length = Math.hypot(rawE2[0], rawE2[1], rawE2[2])
  if (!Number.isFinite(e2Length) || !(e2Length > 1e-12)) {
    throw new Error('cable-line-load-axis-unsupported: 无法构造稳定的悬链线索参考局部基。')
  }
  const e2: Point3 = [rawE2[0] / e2Length, rawE2[1] / e2Length, rawE2[2] / e2Length]
  const e3: Point3 = [
    e1[1] * e2[2] - e1[2] * e2[1],
    e1[2] * e2[0] - e1[0] * e2[2],
    e1[0] * e2[1] - e1[1] * e2[0],
  ]
  return { e1, e2, e3 }
}

/** 线荷载 → `ElementLoad`（局部 `[qx,qy,qz,mx,my,mz]`，已乘样式系数）。 */
function appendLineLoad(
  line: LineLoad,
  loadCaseName: string,
  patternName: string,
  factor: number,
  memberToElements: ReadonlyMap<number, readonly number[]>,
  elementById: ReadonlyMap<number, AnalysisElement>,
  coords: NodeCoordinateMap,
  dofs: number,
  forces: LoadEntry[],
  equivalentLoads: EquivalentNodalLoad[],
  warnings: DerivationWarning[],
  elementLoads: ElementLoad[],
): void {
  const label =
    `荷载工况 ${loadCaseName} 在构件 ${line.member} 上的线荷载（样式 ${patternName}，` +
    `系数 ${formatNumber(factor)}）`
  const elements = memberToElements.get(line.member)
  if (elements === undefined || elements.length === 0) {
    throw new Error(
      `${label} 引用了未派生的构件 ${describeValue(line.member)}：` +
        '文档里没有这个构件，或它没有被默认规则派生为单元（当前只支持梁/柱 → frame3d）。' +
        '请修正引用，或自定义 DerivationRules。',
    )
  }
  // 线荷载是"沿杆轴每米集度"，实体单元没有这个入口（也没有分布荷载 / 面压力，
  // 那些归 P5.2 的体荷载 / 面压力）。静默折算成结点力会改变荷载分布，
  // 而且派生层不知道实体结点力的合理分配方式——显式失败并给替代方案。
  for (const elementId of elements) {
    const element = elementById.get(elementId)
    if (element !== undefined && isAnySolidElementType(element.type)) {
      throw new Error(
        `solid-line-load-unsupported: ${label} 作用于体块构件 ${line.member}（单元 ${elementId}，` +
          `${element.type}）：实体单元没有分布荷载入口（线荷载 / 面压力 / 体荷载归 P5.2）。` +
          '静默丢掉这条荷载会让结果偏小且不报错。' +
          '请把该荷载折算成结点力（NodalLoad 的平动分量），或改用自重（材料密度 + gravity）。',
      )
    }
  }

  const q: unknown = line.q
  if (typeof q !== 'number' || !Number.isFinite(q)) {
    throw new Error(`${label} 的集度 q=${describeValue(q)} 不是有限数值；请给出 N/m 下的有限值。`)
  }
  const scaled = q * factor
  if (!Number.isFinite(scaled)) {
    throw new Error(
      `load-factor-overflow: ${label} 的集度乘以样式系数后不是有限数值` +
        `（${formatNumber(q)} × ${formatNumber(factor)}）；请缩小荷载或系数。`,
    )
  }
  /**
   * j 端集度（`q2`）：缺省 = 均布，走**既有**路径（IR 形状 / 哈希 / 结果逐位不变）。
   *
   * 给出时按同一系数缩放。`q2 === q` 在语义上就是均布，按均布处理（不写 `ramp`）：
   * 让"显式写了 q2=q"与"没写 q2"派生同一份 IR，避免两种等价输入得到两个哈希。
   */
  const rawQ2: unknown = line.q2
  let scaled2 = scaled
  let hasRamp = false
  if (rawQ2 !== undefined) {
    if (typeof rawQ2 !== 'number' || !Number.isFinite(rawQ2)) {
      throw new Error(
        `${label} 的 j 端集度 q2=${describeValue(rawQ2)} 不是有限数值；` +
          '请给出 N/m 下的有限值，或省略 q2 表示均布。',
      )
    }
    scaled2 = rawQ2 * factor
    if (!Number.isFinite(scaled2)) {
      throw new Error(
        `load-factor-overflow: ${label} 的 j 端集度乘以样式系数后不是有限数值` +
          `（${formatNumber(rawQ2)} × ${formatNumber(factor)}）；请缩小荷载或系数。`,
      )
    }
    hasRamp = scaled2 !== scaled
  }
  if (scaled === 0 && (!hasRamp || scaled2 === 0)) {
    throw new Error(
      `line-load-empty: ${label} 的集度 q×系数 = 0` +
        (hasRamp ? '且 q2×系数 = 0' : '') +
        '；它不会产生任何作用，却会以一条全零 ElementLoad 进入模型。' +
        '请给出非零集度，或删除该条荷载（与 nodal-load-empty 同一规则）。',
    )
  }

  /**
   * 施加到该构件的**每一段**。
   *
   * 线荷载是沿杆长的分布荷载（N/m），不是"整根构件的总力"：变截面构件细分后
   * 各段长度之和等于杆长，逐段施加同一集度才能让总荷载 `q·ΣL = q·L` 守恒。
   * 若只加到第一段，总荷载会按段长比例静默缩水，而结果看起来完全正常。
   *
   * `ramp`（j 端集度）同样逐段施加：分段只改变离散，不改变沿杆长的分布规律。
   */
  const pushToAllSegments = (components: readonly number[], ramp?: readonly number[]): void => {
    for (const element of elements) {
      elementLoads.push(
        ramp === undefined
          ? { element, components: [...components] }
          : { element, components: [...components], ramp: [...ramp] },
      )
    }
  }

  const direction: unknown = line.direction
  /**
   * 悬链线索：线荷载是**沿无应力弧长的全局均布向量** `[wx, wy, wz]`，
   * 与 frame3d 的局部 `[qx, qy, qz]` 分量语义不同；这里直接写全局向量，
   * 求解器会原样交给 `setCatenaryDistributedLoad(..., true)`。
   *
   * 只接受 `gravity` / `global-X/Y/Z`，且**不接受 q2**（内核只有均布矢量，
   * 没有两端集度）。局部方向需要知道索的局部轴，而悬链线单元没有"未变形
   * 局部 y/z"的线荷载入口；静默投影到某个方向会编造另一条荷载曲线。
   */
  const cableElements = elements.filter((elementId) => {
    const element = elementById.get(elementId)
    return element !== undefined && isCableElementType(element.type)
  })
  if (cableElements.length > 0) {
    if (cableElements.length !== elements.length) {
      throw new Error(
        `cable-line-load-mixed-elements: ${label} 同时派生到了索与非索单元：` +
          '同一条线荷载不能混用"全局悬链线向量"和"框架局部分量"两种语义。' +
          '请把这根构件的分段 / 派生规则拆开，或给索单独建一条荷载。',
      )
    }
    const localAxisFor = (direction: string): 0 | 1 | 2 | undefined => {
      if (direction === 'local-u') return 0
      if (direction === 'local-v') return 1
      if (direction === 'local-w') return 2
      return undefined
    }
    const localAxis = localAxisFor(String(direction))
    if (
      localAxis === undefined &&
      direction !== 'gravity' &&
      direction !== 'global-X' &&
      direction !== 'global-Y' &&
      direction !== 'global-Z'
    ) {
      throw new Error(
        `cable-line-load-direction-unsupported: ${label} 的方向 ${describeValue(direction)} ` +
          '不受悬链线索支持：只接受 gravity / global-X / global-Y / global-Z / ' +
          'local-u / local-v / local-w。局部方向按参考弦线局部基 [e1,e2,e3] 解析到全局。',
      )
    }
    for (const elementId of cableElements) {
      const element = elementById.get(elementId)
      const [node1, node2] = element?.nodes ?? []
      const p1 = node1 === undefined ? undefined : coords.get(node1)
      const p2 = node2 === undefined ? undefined : coords.get(node2)
      if (element === undefined || p1 === undefined || p2 === undefined || element.nodes.length !== 2) {
        throw new Error(
          `cable-line-load-axis-unsupported: ${label} 派生到的悬链线单元 ${elementId} ` +
            '缺少两端结点坐标，无法确定局部基 / 施加线荷载。',
        )
      }
      let components: readonly [number, number, number]
      let rampComponents: readonly [number, number, number] | undefined
      if (localAxis !== undefined) {
        const { e1, e2, e3 } = cableReferenceAxes(p1, p2, dofs)
        const axis = localAxis === 0 ? e1 : localAxis === 1 ? e2 : e3
        components = [scaled * axis[0], scaled * axis[1], scaled * axis[2]]
        rampComponents = hasRamp
          ? [scaled2 * axis[0], scaled2 * axis[1], scaled2 * axis[2]]
          : undefined
      } else {
        if (direction === 'gravity') components = [0, 0, -scaled]
        else if (direction === 'global-X') components = [scaled, 0, 0]
        else if (direction === 'global-Y') components = [0, scaled, 0]
        else components = [0, 0, scaled]
        rampComponents = hasRamp
          ? direction === 'gravity'
            ? [0, 0, -scaled2]
            : direction === 'global-X'
              ? [scaled2, 0, 0]
              : direction === 'global-Y'
                ? [0, scaled2, 0]
                : [0, 0, scaled2]
          : undefined
      }
      elementLoads.push(
        rampComponents === undefined
          ? { element: elementId, components: [...components] }
          : { element: elementId, components: [...components], ramp: [...rampComponents] },
      )
    }
    return
  }

  if (typeof direction === 'string' && Object.hasOwn(LOCAL_LOAD_COMPONENT, direction)) {
    const index = LOCAL_LOAD_COMPONENT[direction]!
    // 轴向分布荷载：目标单元类型必须自己声明支持分量 0，否则在派生层提前失败
    // （ADR-0021 §5.6）。横向分量仍交给 IR 校验按同一份声明裁决。
    if (index === AXIAL_LOAD_COMPONENT) {
      assertAxialLineLoadApplicable(label, elements, elementById)
    }
    const components = Array.from({ length: FRAME3D_LOAD_COMPONENTS.length }, () => 0)
    components[index] = scaled
    if (!hasRamp) {
      pushToAllSegments(components)
      return
    }
    const ramp = Array.from({ length: FRAME3D_LOAD_COMPONENTS.length }, () => 0)
    ramp[index] = scaled2
    pushToAllSegments(components, ramp)
    return
  }

  /**
   * 世界常量方向：`gravity` + `global-X/Y/Z`（P339）。
   *
   * 用户裁决：框架线荷载支持全局 X/Y/Z 施加，界面选择「整体」后把世界方向
   * 投影到构件局部轴。`gravity` 是历史特例（q > 0 向下），`global-Z` 的
   * 正方向是 +Z（向下要写负 q），两者**不是别名**。
   */
  const worldVector: readonly [number, number, number] | null =
    direction === 'gravity'
      ? GRAVITY_VECTOR
      : direction === 'global-X'
        ? [1, 0, 0]
        : direction === 'global-Y'
          ? [0, 1, 0]
          : direction === 'global-Z'
            ? [0, 0, 1]
            : null
  if (worldVector !== null) {
    const directionLabel = direction
    /**
     * `gravity` / `global-*`：力向量 = `q × worldVector`，逐单元**完整分解**到
     * 单元局部轴 `e1/e2/e3`：
     *
     *  - 横向 `qy/qz` 直接写进 `ElementLoad`（内核 `setFrameLoad` 的 y/z 入口）；
     *  - 轴向 `qx` 没有内核分布荷载入口，折算成**等效端节点力**（一致节点荷载），
     *    写进 IR 的 `forces`，并在 `equivalentLoads` 里逐段记录。
     *
     * ## 为什么可以在这里投影
     *
     * 方向是**世界常量**（`gravity` = `(0,0,−1)`；`global-X/Y/Z` = 坐标轴单位
     * 向量），不是用户给的任意局部向量；局部轴由 `frameAxes`（与内核
     * `frame3d::transform` 同式的唯一共享实现，ADR-0021 §5.4）按**单元自己的
     * 两个结点**算出。派生层因此不需要"猜适配层的轴约定"。
     *
     * ## 轴向：等效端节点力（不是静默丢弃）
     *
     * 对沿局部 +x、按 `qx(s) = qx1 + (qx2−qx1)·s/L` 线性变化的轴向分布力，一致
     * 节点荷载为 `F_i = L(2qx1+qx2)/6`、`F_j = L(qx1+2qx2)/6`（均布时各 `qL/2`）。
     * 这是一次**静力等效**，只保证节点平衡与总荷载一致——杆件自身的轴向内力
     * 分布（固定端力部分）不进入内核。所以必须：
     *
     *  - 把每个等效力写进 `forces`（求解真的施加它，绝不静默丢轴向分量）；
     *  - 在 `equivalentLoads` 里写清 `(构件, 单元, 长度, qx1, qx2, 端力)`；
     *  - 在派生 `warnings` 里留一条可读说明（结果标签 / 计算书据此披露等效）。
     *
     * 水平杆的 e1 ⊥ 重力（`qx = 0`），只走横向 qy/qz，IR 与改造前逐位一致；
     * 竖杆 / 斜杆才产生等效记录。模型每结点自由度不足 3 个时，重力在 z 上的
     * 等效端力没有对应自由度，显式失败（不做静默截断）。
     */
    /** 本构件针对 `gravity` 的等效记录；先按段收集，全部成功后再写进工况。 */
    const memberEquivalents: EquivalentNodalLoad[] = []
    for (const elementId of elements) {
      const element = elementById.get(elementId)
      if (element === undefined) {
        throw new Error(
          `派生内部不一致：线荷载引用的单元 ${elementId} 不在单元表里；请报告这个缺陷。`,
        )
      }
      const [node1, node2] = element.nodes
      const p1 = node1 === undefined ? undefined : coords.get(node1)
      const p2 = node2 === undefined ? undefined : coords.get(node2)
      if (p1 === undefined || p2 === undefined || element.nodes.length !== 2) {
        throw new Error(
          `line-load-${directionLabel}-axis-unsupported: ${label} 派生到的单元 ${elementId}（${element.type}）` +
            `有 ${String(element.nodes.length)} 个结点或结点坐标缺失：线荷载的局部分解需要` +
            '一根两端点单元（frame3d）。请检查派生规则 / 单元类型。',
        )
      }
      let axes: FrameAxes
      try {
        axes = frameAxes(p1, p2)
      } catch (error) {
        throw new Error(
          `line-load-${directionLabel}-axis-unsupported: ${label} 派生到的单元 ${elementId} 两端点重合或坐标非有限` +
            `（${error instanceof Error ? error.message : String(error)}）：无法确定杆轴与局部横向轴。`,
        )
      }

      // 局部三分量（N/m，已乘样式系数）：q = scaled·(G·u, G·v, G·w)。
      const qu1 = scaled * dot3(worldVector, axes.u)
      const qv1 = scaled * dot3(worldVector, axes.v)
      const qw1 = scaled * dot3(worldVector, axes.w)
      const qu2 = scaled2 * dot3(worldVector, axes.u)
      const qv2 = scaled2 * dot3(worldVector, axes.v)
      const qw2 = scaled2 * dot3(worldVector, axes.w)

      // 横向：只有真的非零才写 ElementLoad（竖杆只有轴向时不能造一条全零荷载）。
      const hasTransverse = qv1 !== 0 || qw1 !== 0 || (hasRamp && (qv2 !== 0 || qw2 !== 0))
      if (hasTransverse) {
        const components = Array.from({ length: FRAME3D_LOAD_COMPONENTS.length }, () => 0)
        components[LOCAL_LOAD_COMPONENT['local-v']!] = qv1
        components[LOCAL_LOAD_COMPONENT['local-w']!] = qw1
        if (!hasRamp) {
          elementLoads.push({ element: elementId, components })
        } else {
          const ramp = Array.from({ length: FRAME3D_LOAD_COMPONENTS.length }, () => 0)
          ramp[LOCAL_LOAD_COMPONENT['local-v']!] = qv2
          ramp[LOCAL_LOAD_COMPONENT['local-w']!] = qw2
          elementLoads.push({ element: elementId, components, ramp })
        }
      }

      // 轴向：折算成一致节点荷载的两个端力。
      if (qu1 !== 0 || qu2 !== 0) {
        const length = Math.hypot(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2])
        if (!Number.isFinite(length) || length <= 0) {
          throw new Error(
            `line-load-${directionLabel}-axis-unsupported: ${label} 派生到的单元 ${elementId} 长度 ` +
              `${String(length)} 非法：等效端力需要正的有限单元长度。请修正构件几何。`,
          )
        }
        const endForceI = (length * (2 * qu1 + qu2)) / 6
        const endForceJ = (length * (qu1 + 2 * qu2)) / 6
        if (!Number.isFinite(endForceI) || !Number.isFinite(endForceJ)) {
          throw new Error(
            `load-factor-overflow: ${label} 的 ${directionLabel} 轴向分量折算成等效端力后不是有限数值` +
              `（单元 ${elementId}，L=${formatNumber(length)} m，qu1=${formatNumber(qu1)}、` +
              `qu2=${formatNumber(qu2)}）；请缩小荷载或系数。`,
          )
        }
        const nodeForces: LoadEntry[] = []
        for (const [node, force] of [
          [node1!, endForceI],
          [node2!, endForceJ],
        ] as const) {
          for (let dof = 0; dof < 3; dof += 1) {
            const value = force * axes.u[dof]!
            if (value === 0) continue
            if (dof >= dofs) {
              throw new Error(
                `line-load-${directionLabel}-equivalent-dof-unsupported: ${label} 的 ${directionLabel} 轴向分量折算出的` +
                  `等效端力在自由度 ${dof}（全局 ${['X', 'Y', 'Z'][dof]}）上有分量 ` +
                  `${formatNumber(value)} N，但模型每结点只有 dofs=${dofs} 个自由度。` +
                  (directionLabel === 'gravity'
                    ? '重力在世界 Z 向，至少需要 3 个平动自由度才能表达；'
                    : `${directionLabel} 是世界方向，至少需要 3 个平动自由度才能表达；`) +
                  '请把规则 dofs 设为 3 或 6，' +
                  '或改用能落在模型平面内的荷载方向——派生不做静默截断，少施加一个分量会让结果偏小。',
              )
            }
            nodeForces.push({ node, dof, value })
          }
        }
        if (nodeForces.length > 0) {
          forces.push(...nodeForces)
          memberEquivalents.push({
            kind: 'line-axial',
            member: line.member,
            element: elementId,
            length,
            qu1,
            ...(hasRamp ? { qu2 } : {}),
            nodeForces,
          })
        }
      }
    }
    if (memberEquivalents.length > 0) {
      equivalentLoads.push(...memberEquivalents)
      let totalAxial = 0
      for (const equivalent of memberEquivalents) {
        const qu2Equivalent = equivalent.qu2 ?? equivalent.qu1
        totalAxial += ((equivalent.qu1 + qu2Equivalent) / 2) * equivalent.length
      }
      warnings.push({
        code:
          directionLabel === 'gravity'
            ? 'line-load-gravity-axial-equivalent'
            : 'line-load-global-axial-equivalent',
        member: line.member,
        message:
          `${label} 的方向 ${directionLabel} 在杆轴上有分量：本路径按每段的**一致等效端节点力**施加` +
          `（未使用内核的轴向分布荷载入口；总轴力 ${formatNumber(totalAxial)} N，` +
          `${memberEquivalents.length} 段，逐段记录在 IR 的 equivalentLoads / forces 里）。` +
          '这是静力等效：节点平衡与总荷载一致，杆件自身的轴向内力分布是近似值，' +
          '不包含沿杆长连续分布的那部分（内力图 / 应力恢复按端部集中力读）。',
      })
    }
    return
  }

  throw new Error(
    `line-load-direction-unknown: ${label} 的方向 ${describeValue(direction)} 不被识别；` +
      `可用值：${LOAD_DIRECTIONS.join(' / ')}` +
      '（当前接通 local-u / local-v / local-w / global-X/Y/Z；local-u 轴向分布荷载按框架的类型声明折算）。',
  )
}

/**
 * `global-Z` 投影到壳法向的**退化阈值**。
 *
 * `|n_z| < 1e-6` 时视为"该面荷载在法向上没有分量"（典型就是全局 Z 荷载压在竖向
 * 墙面上）。`global-Z` 的历史语义就是"只取法向分量"，这个分量约为 0 时没有可施加
 * 的量，所以必须显式失败并告诉用户改用 `local-z`（沿墙法向）或 `global-X/Y`
 * （按该壳局部系完整投影，法向分量会成为压力）。
 */
const SHELL_MIN_NORMAL_Z = 1e-6

/** 结点 id → 坐标；面荷载投影用（IR 结点坐标就是内核拿到的坐标）。 */
type NodeCoordinateMap = ReadonlyMap<number, Point3>

/** 面荷载 → 壳局部三分量（u/v 面内、w 法向）的累加说明。 */

/**
 * 由面单元角点建立局部正交基（见 {@link ShellLocalFrame}）。
 *
 * 结点顺序取 IR 的 `element.nodes`（= 派生时 `corners` 的周边顺序）：
 * 与内核拿到的是同一组坐标、同一顺序。这里绝不能改用 `surfaceCorners` 的 Newell
 * 面积向量（公式不同，只有同向性一致），否则投影与内核的 `e1/e2` 会差一个转角。
 *
 * 三角与四边形的法向公式**不同**（内核就是这么写的）：三角取 1→2、1→3 两边叉积，
 * 四边形取两条对角线叉积。用错公式会让三角形上的 `global-X/Y` 投影整体偏一个
 * 转角，荷载方向静默错误。
 */
/** 面单元的局部正交基（SAP2000 u/v 面内、w 法向，与内核 `sap_area_axes_with_normal` 一致）。 */
function surfaceLocalFrame(
  element: AnalysisElement,
  coords: NodeCoordinateMap,
): { readonly u: Point3; readonly v: Point3; readonly w: Point3 } {
  const points: Point3[] = []
  for (const node of element.nodes) {
    const coordsOfNode = coords.get(node)
    if (coordsOfNode === undefined) {
      throw new Error(
        `单元 ${element.id}（${element.type}）的结点 ${node} 坐标缺失，无法建立局部坐标系；` +
          `面荷载的投影需要全部 ${String(element.nodes.length)} 个角点的坐标。请检查派生结果中的 nodes。`,
      )
    }
    points.push(coordsOfNode)
  }
  const p1 = points[0]
  const p2 = points[1]
  if (p1 === undefined || p2 === undefined || (points.length !== 3 && points.length !== 4)) {
    throw new Error(
      `单元 ${element.id}（${element.type}）有 ${String(element.nodes.length)} 个结点：` +
        '面单元的局部系只对 3 / 4 结点有定义。请检查单元结点数。',
    )
  }
  let d1: Point3
  let d2: Point3
  if (points.length === 3) {
    const p3 = points[2]
    if (p3 === undefined) {
      throw new Error(`派生内部不一致：单元 ${element.id} 的第三个角点不存在；请报告这个缺陷。`)
    }
    d1 = [p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]]
    d2 = [p3[0] - p1[0], p3[1] - p1[1], p3[2] - p1[2]]
  } else {
    const p3 = points[2]
    const p4 = points[3]
    if (p3 === undefined || p4 === undefined) {
      throw new Error(`派生内部不一致：单元 ${element.id} 的第三 / 四个角点不存在；请报告这个缺陷。`)
    }
    d1 = [p3[0] - p1[0], p3[1] - p1[1], p3[2] - p1[2]]
    d2 = [p4[0] - p2[0], p4[1] - p2[1], p4[2] - p2[2]]
  }
  const nx = d1[1] * d2[2] - d1[2] * d2[1]
  const ny = d1[2] * d2[0] - d1[0] * d2[2]
  const nz = d1[0] * d2[1] - d1[1] * d2[0]
  try {
    return areaAxes([nx, ny, nz])
  } catch {
    throw new Error(
      `单元 ${element.id}（${element.type}）的法向退化：角点共线或重合，` +
        '无法确定面荷载局部坐标系。请修正构件几何。',
    )
  }
}

/**
 * 壳单元在某工况内累计的面荷载（局部系，N/m²）。
 *
 * `q1/q2` 是面内牵引（膜荷载，沿局部 `e1` / `e2`），`q3` 是法向压力。
 * 三个分量分开累加：内核的两个入口（`setShellMembraneLoad` 与 `pressure`）
 * 相互独立，把一个分量的正负抵消算到另一个分量上是错的。
 */
interface ShellSurfaceLoad {
  q1: number
  q2: number
  q3: number
}

/**
 * 面荷载 → 壳单元的**局部三分量** `[q1, q2, q3]`（N/m²）：
 * `q1/q2` 是面内牵引（膜荷载，沿局部 `e1` / `e2`），`q3` 是法向压力。
 * 同一壳在本工况内**逐条按分量累加**。
 *
 * ## 方向映射与失败条件
 *
 * 局部轴与内核 `Shell4` / `Shell3` 的 `local_frame` 完全一致（见 {@link surfaceLocalFrame}）：
 * 三角取 `e3 = normalize((p2−p1)×(p3−p1))`、四边形取 `e3 = normalize((p3−p1)×(p4−p2))`，
 * 两者都是 `e1 = normalize(p2−p1)`、`e2 = e3×e1`。
 *
 * | 方向 | 处理 | 失败条件 |
 * |---|---|---|
 * | `local-x` | `q1 = p` | — |
 * | `local-y` | `q2 = p` | — |
 * | `local-z` | `q3 = p`（局部法向压力） | — |
 * | `gravity` | 完整投影：`q1 = p·e1`、`q2 = p·e2`、`q3 = p·e3`（`p = q·(0,0,-1)`） | 局部系退化时显式失败；plate / membrane 的能力检查照旧 |
 * | `global-Z` | `q3 = p_z · e3[2]`（只取法向，历史语义不变） | `|n_z| < 1e-6`（竖向墙面）显式失败 |
 * | `global-X` | 完整投影：`q1 = p·e1[0]`、`q2 = p·e2[0]`、`q3 = p·e3[0]` | 局部系退化时显式失败 |
 * | `global-Y` | 完整投影：`q1 = p·e1[1]`、`q2 = p·e2[1]`、`q3 = p·e3[1]` | 同上 |
 *
 * ## 为什么 `global-X/Y` 也投影法向分量
 *
 * 表里 `global-X/Y` 主要对应**面内**牵引（风压在墙平面内、楼面水平力……），但一个
 * 全局向量并不总和壳面平行：竖向墙面上的 `global-Y` 可能整个落在法向上。如果只取
 * `q1/q2`，这类荷载会投影成 `(0,0)` 然后**静默消失**——正是派生层要消灭的错误。
 * 因此按局部系**完整分解**：面内分量进膜荷载、法向分量进压力，每个分量都有内核入口
 * （`local-z` 与 `global-Y` 给同一面墙的同一大小压力，结果逐位一致）。
 *
 * `global-Z` 故意**不**做完整投影：它的历史语义是"竖向荷载只取法向分量"（水平板
 * 退化为 `q = p_z`，斜板的竖向分量在面内如何传力是另一个建模决策），本期不动它，
 * 已有模型的位移与 `inputHash` 因此逐位不变。
 *
 * ## 角点顺序
 *
 * `global-X/Y` 的投影按 **`corners` 的真实 1→2→3→4 顺序**做；同一块壳若角点顺序
 * 逆转，`e1` 不变、`e3/e2` 反号，于是 `q2` 与 `q3` 反号、`q1` 不变。这是内核的
 * 局部系约定（`e2 = e3×e1`），派生层不做"统一翻转"——相邻壳角点顺序相反时，
 * 面内荷载的 `q2` 符号本就该相反。
 *
 * ## 只接受壳单元
 *
 * 面荷载是"作用在**面**上的压力/牵引"：杆件没有面，硬按某个方向折算成线荷载会得到
 * 一个看起来正常、实际不是用户想要的结果。所以构件必须已被派生为 `shell4`，
 * 否则显式失败并说明"面荷载只能作用于板/墙"。
 *
 * ## 为什么在派生层累加
 *
 * 内核的 `pressure` 与 `setShellMembraneLoad` 都是**单元属性**：一个壳只有一个
 * `(q1,q2)` 与一个 `q3`。同一壳在本工况内被多条面荷载作用（恒载 + 活载、内外风压、
 * 面内+法向）时，线性静力下各分量可以直接代数相加；在这里合并成一组三分量，
 * 适配层就不必再实现一遍合并规则（少一处会漂移的约定）。IR 里因此每条
 * `ElementLoad` 代表"本工况该壳的净面荷载"，三个分量按
 * `SHELL4_LOAD_COMPONENTS` 的顺序排列。
 */
function appendSurfaceLoad(
  load: SurfaceLoad,
  loadCaseName: string,
  patternName: string,
  factor: number,
  members: ReadonlyMap<number, StructMember>,
  memberToElements: ReadonlyMap<number, readonly number[]>,
  elementById: ReadonlyMap<number, AnalysisElement>,
  coords: NodeCoordinateMap,
  surfaceLoads: Map<number, ShellSurfaceLoad>,
): void {
  const label =
    `荷载工况 ${loadCaseName} 在构件 ${load.member} 上的面荷载（样式 ${patternName}，` +
    `系数 ${formatNumber(factor)}）`
  // 悬空构件引用比"方向/单元类型"更基础：先让用户看到最该修的那处。
  const member = requireMember(members, load.member, label)
  const elementIds = memberToElements.get(member.id)
  if (elementIds === undefined || elementIds.length === 0) {
    throw new Error(
      `${label} 引用了未派生的构件 ${describeValue(load.member)}：` +
        '文档里没有这个构件，或它没有被默认规则派生为单元。' +
        '面荷载只能作用于板/墙（shell4），请修正引用或自定义 DerivationRules。',
    )
  }
  // 面荷载是作用在一整块壳上的；壳不细分（变截面只对梁/柱有意义），所以这里
  // 必须是唯一单元。多于一个说明派生/校验漏掉了"变截面不能用于板墙"，
  // 不能静默把面荷载只加到第一块壳上。
  if (elementIds.length !== 1) {
    throw new Error(
      `${label}：构件 ${member.id} 派生为 ${elementIds.length} 个单元；` +
        '面荷载只能作用于单块板/墙（shell4）。变截面（taper）不支持板 / 墙构件，' +
        '请改用常截面，或把面荷载施加到真正的板上。',
    )
  }
  const elementId = elementIds[0]!
  const element = elementById.get(elementId)
  if (element === undefined) {
    // 派生内部一致性：memberToElements 指到的单元必须真的在 elements 里。
    throw new Error(
      `${label}：派生内部不一致——构件 ${member.id} 映射到单元 ${elementId}，` +
        '但该单元不在派生结果中。请报告这个缺陷。',
    )
  }
  if (!isSurfaceElementType(element.type)) {
    throw new Error(
      `surface-load-element-unsupported: ${label}：面荷载只能作用于板/墙` +
        `（派生为 ${SHELL4_ELEMENT_TYPE.id} / ${SHELL4_COROTATIONAL_ELEMENT_TYPE.id} / ` +
        `${PLATE4_ELEMENT_TYPE.id} / ${MEMBRANE4_ELEMENT_TYPE.id} / ` +
        `${PLATE4_COROTATIONAL_ELEMENT_TYPE.id} / ${MEMBRANE4_COROTATIONAL_ELEMENT_TYPE.id} / ` +
        `${PLATE3_ELEMENT_TYPE.id} / ${MEMBRANE3_ELEMENT_TYPE.id} / ` +
        `${PLATE3_COROTATIONAL_ELEMENT_TYPE.id} / ${MEMBRANE3_COROTATIONAL_ELEMENT_TYPE.id} 的单元），` +
        `而构件 ${member.id}（${member.kind}）派生为 ${element.type}。` +
        (isAnySolidElementType(element.type)
          ? '实体单元没有"方向面荷载"入口（P5.2 的面压力请用 FacePressureLoad 按面编号施加），' +
            '线荷载 / 方向面荷载都不支持；' +
            '请把面荷载折算成结点力（平动分量），或改用自重。'
          : '杆件没有可以承受面荷载的面；请把这条荷载施加到板上，或改用线荷载（LineLoad，沿杆轴每米集度）。'),
    )
  }

  const q: unknown = load.q
  if (typeof q !== 'number' || !Number.isFinite(q)) {
    throw new Error(
      `surface-load-magnitude-invalid: ${label} 的集度 q=${describeValue(q)} 不是有限数值；` +
        '请给出 N/m² 下的有限值。',
    )
  }

  const direction: unknown = load.direction
  // 本方向的荷载在局部系三个轴上的分量（N/m²，未乘样式系数）。
  let q1 = 0
  let q2 = 0
  let q3 = 0
  switch (direction) {
    case 'local-u':
      q1 = q
      break
    case 'local-v':
      q2 = q
      break
    case 'local-w':
      q3 = q
      break
    case 'gravity': {
      const frame = surfaceLocalFrame(element, coords)
      q1 = q * dot3(GRAVITY_VECTOR, frame.u)
      q2 = q * dot3(GRAVITY_VECTOR, frame.v)
      q3 = q * dot3(GRAVITY_VECTOR, frame.w)
      break
    }
    case 'global-Z': {
      const { w } = surfaceLocalFrame(element, coords)
      const nz = w[2]
      if (Math.abs(nz) < SHELL_MIN_NORMAL_Z) {
        throw new Error(
          `surface-load-projection-degenerate: ${label} 的方向 global-Z 投影到该壳单元法向后约为 0` +
            `（n_z=${formatNumber(nz)}，|n_z| < ${SHELL_MIN_NORMAL_Z}）：` +
            '全局 Z 荷载投影到竖向墙面约为 0，请改用局部方向（local-w，沿墙法向）' +
            '或按墙法向输入面荷载（global-X / global-Y 会按该壳局部系完整投影）。' +
            '若这里静默按 0 处理，整片墙的面荷载会消失，而结果看起来完全正常。',
        )
      }
      q3 = q * nz
      break
    }
    case 'global-X':
    case 'global-Y': {
      const frame = surfaceLocalFrame(element, coords)
      const axis = direction === 'global-X' ? 0 : 1
      q1 = q * frame.u[axis]
      q2 = q * frame.v[axis]
      q3 = q * frame.w[axis]
      break
    }
    default:
      throw new Error(
        `surface-load-direction-unknown: ${label} 的方向 ${describeValue(direction)} 不被识别；` +
          `可用值：${LOAD_DIRECTIONS.join(' / ')}。`,
      )
  }

  const scaled = [q1 * factor, q2 * factor, q3 * factor] as const
  if (!scaled.every((value) => Number.isFinite(value))) {
    throw new Error(
      `load-factor-overflow: ${label} 的集度乘以样式系数后不是有限数值` +
        `（局部分量 [${formatNumber(q1)}, ${formatNumber(q2)}, ${formatNumber(q3)}] × ` +
        `${formatNumber(factor)}）；请缩小荷载或系数。`,
    )
  }

  if (isPlateElementType(element.type)) {
    if (scaled[0] !== 0 || scaled[1] !== 0) {
      throw new Error(
        `surface-load-plate-in-plane-unsupported: ${label}：构件 ${member.id} 的面刚度行为是 ` +
          `plate（派生为 ${element.type}），但方向 ${String(direction)} 投影出非零的` +
          `面内牵引 q1=${formatNumber(scaled[0])}、q2=${formatNumber(scaled[1])} N/m²。` +
          '纯板只有弯曲刚度、没有膜刚度：面内牵引没有传力路径，施加后只会产生巨大伪位移' +
          '或直接奇异。纯板只接受**法向压力**（local-w / global-Z / gravity，或 global-X/Y 的法向分量）。' +
          '需要面内受力请把该面的行为改成 shell / membrane。',
      )
    }
  }
  if (isMembraneElementType(element.type)) {
    if (scaled[2] !== 0) {
      throw new Error(
        `surface-load-membrane-normal-unsupported: ${label}：构件 ${member.id} 的面刚度行为是 ` +
          `membrane（派生为 ${element.type}），但方向 ${String(direction)} 投影出非零的` +
          `法向压力 q3=${formatNumber(scaled[2])} N/m²。` +
          '纯膜只有面内刚度、没有弯曲刚度：法向压力没有传力路径，施加后只会奇异或得到伪解。' +
          '纯膜只接受**面内牵引**（local-u / local-v / global-X / global-Y 的面内分量）。' +
          '需要横向受力请把该面的行为改成 shell / plate。',
      )
    }
  }

  if (scaled[0] === 0 && scaled[1] === 0 && scaled[2] === 0) {
    throw new Error(
      `surface-load-empty: ${label} 的集度 q×系数 = 0（投影到该壳局部系后三个分量全为 0）；` +
        '它不会产生任何作用，却会以一条全零荷载进入模型。' +
        '请给出非零集度，或删除该条荷载（与 line-load-empty / nodal-load-empty 同一规则）。',
    )
  }

  const accumulated = surfaceLoads.get(elementId) ?? { q1: 0, q2: 0, q3: 0 }
  const total = {
    q1: accumulated.q1 + scaled[0],
    q2: accumulated.q2 + scaled[1],
    q3: accumulated.q3 + scaled[2],
  }
  if (!Number.isFinite(total.q1) || !Number.isFinite(total.q2) || !Number.isFinite(total.q3)) {
    throw new Error(
      `load-factor-overflow: ${label} 累加后同一壳单元的面荷载分量不是有限数值` +
        `（累计 [${formatNumber(accumulated.q1)}, ${formatNumber(accumulated.q2)}, ` +
        `${formatNumber(accumulated.q3)}] + [${formatNumber(scaled[0])}, ` +
        `${formatNumber(scaled[1])}, ${formatNumber(scaled[2])}]）；请缩小荷载或系数。`,
    )
  }
  surfaceLoads.set(elementId, total)
}

/**
 * **实体面压力**荷载 → IR 的 {@link ElementFacePressure}（按样式系数缩放 q，按
 * `(单元, 面)` 线性累加）。
 *
 * ## 为什么单独一条路
 *
 * 面压力由**面编号**定方向（正 q 沿外法向），没有"局部三分量"语义；它的目标
 * 只能是体块派生出的实体单元（hex8 / hex8-tl / tet4），面编号范围由单元类型
 * 决定（6 / 6 / 4）。把它并进 `appendSurfaceLoad` 会让壳的三分量投影与实体的
 * 面编号两条完全不同的语义挤在一个函数里。
 *
 * ## 何时拒绝（全部显式，不静默）
 *
 *  - 目标不是体块 / 没有派生单元 → error（面 / 框架没有"实体面"）；
 *  - 分析类型不是 linear / nonlinear-static / arc-length → error：面压力是
 *    **静力**荷载，模态 / 屈曲 / 时程 / 反应谱 / P-Δ 入口不消费它，
 *    静默忽略会让"加了压力"与"没加"的结果完全一样；
 *  - 面编号越界 / 非整数 → error（点名该单元的合法面数）；
 *  - `q` 非有限 / 乘系数后非有限 → error；
 *  - `q × 系数 = 0` → **跳过**（不写进 IR）：它与"不施加"等价，而写一条 0 荷载
 *    只会让"净压力为零"看起来像施加过；这是按工况系数缩放的正常结果，
 *    不像文档层的单条 q=0 那样报错（那里 q=0 是用户写错了）。
 */
function appendFacePressureLoad(
  load: FacePressureLoad,
  loadCaseName: string,
  patternName: string,
  factor: number,
  caseAnalysis: AnalysisType,
  members: ReadonlyMap<number, StructMember>,
  memberToElements: ReadonlyMap<number, readonly number[]>,
  elementById: ReadonlyMap<number, AnalysisElement>,
  facePressures: Map<string, ElementFacePressure>,
): void {
  const label =
    `荷载工况 ${loadCaseName} 在构件 ${describeValue(load.member)} 上的实体面压力` +
    `（样式 ${patternName}，系数 ${formatNumber(factor)}）`
  const member = requireMember(members, load.member, label)
  if (!isSolidKind(member.kind)) {
    throw new Error(
      `face-pressure-member-not-solid: ${label}：构件 ${member.id} 的 kind 是 ` +
        `${describeValue(member.kind)}，面压力只能作用于体块（solid）。` +
        '板 / 墙的面荷载请用 SurfaceLoad（按方向投影到壳局部系）；框架没有"面"。',
    )
  }

  const analysisSupported =
    caseAnalysis === 'linear' ||
    caseAnalysis === 'nonlinear-static' ||
    caseAnalysis === 'arc-length'
  if (!analysisSupported) {
    throw new Error(
      `face-pressure-analysis-unsupported: ${label}：本次派生的分析类型是 ${caseAnalysis}，` +
        '面压力是**静力**荷载（等效节点力），模态 / 屈曲 / 时程 / 反应谱 / P-Δ 入口都不消费它，' +
        '静默忽略会让"加了面压力"与"没加"结果完全一样。' +
        '请在 linear-static / nonlinear-static（standard 或 arc-length）里施加面压力，或删除它。',
    )
  }

  const elementIds = memberToElements.get(member.id)
  if (elementIds === undefined || elementIds.length === 0) {
    throw new Error(
      `face-pressure-member-not-derived: ${label}：构件 ${member.id}（${String(member.kind)}）` +
        '没有派生单元，面压力没有可施加的实体面。体块的几何来源是 vertices；' +
        '请先补齐 4 / 8 个顶点，或把荷载施加到参与刚度的体块上。',
    )
  }

  const rawQ: unknown = load.q
  if (typeof rawQ !== 'number' || !Number.isFinite(rawQ)) {
    throw new Error(
      `face-pressure-q-invalid: ${label} 的 q=${describeValue(rawQ)} 必须是有限数值（N/m²）。`,
    )
  }
  const q = rawQ * factor
  if (!Number.isFinite(q)) {
    throw new Error(
      `load-factor-overflow: ${label} 的面压力乘以样式系数后不是有限数值` +
        `（q=${formatNumber(rawQ)}、系数=${formatNumber(factor)}）；请缩小集度或系数。`,
    )
  }

  const rawFace: unknown = load.face
  if (typeof rawFace !== 'number' || !Number.isInteger(rawFace)) {
    throw new Error(
      `face-pressure-face-invalid: ${label} 的 face=${describeValue(rawFace)} 必须是整数面编号` +
        '（从 1 开始；hex8 / hex8-tl：1–6，tet4：1–4）。',
    )
  }

  for (const elementId of elementIds) {
    const element = elementById.get(elementId)
    if (element === undefined) {
      throw new Error(
        `派生内部不一致：构件 ${member.id} 映射到单元 ${elementId}，但该单元不在派生结果中；` +
          '请报告这个缺陷。',
      )
    }
    if (!isAnySolidElementType(element.type)) {
      throw new Error(
        `face-pressure-element-unsupported: ${label}：构件 ${member.id} 派生为 ${element.type}，` +
          '不是实体单元。面压力只作用于 hex8 / hex8-tl（6 面）/ tet4（4 面）。',
      )
    }
    const faceCount = solidFaceCountOf(element.type)
    if (faceCount === undefined) {
      throw new Error(
        `face-pressure-element-unsupported: ${label}：单元 ${elementId}（${element.type}）` +
          '没有面压力入口。',
      )
    }
    if (rawFace < 1 || rawFace > faceCount) {
      throw new Error(
        `face-pressure-face-invalid: ${label}：单元 ${elementId}（${element.type}）的 face=` +
          `${formatNumber(rawFace)} 越界，合法面编号是 1–${faceCount}。` +
          '面编号从 1 开始、结点顺序满足右手定则指向外法向（ADR-0040）。',
      )
    }
    // 乘系数后为 0：不写 IR（等价于不施加），但面编号仍然校验过。
    if (q === 0) continue
    const key = `${elementId}:${rawFace}`
    const existing = facePressures.get(key)
    facePressures.set(key, {
      element: elementId,
      face: rawFace,
      q: (existing?.q ?? 0) + q,
    })
  }
}

/**
 * 温度荷载 → IR 的 {@link ElementTemperature}（按样式系数缩放温差）。
 *
 * ## 为什么单独一条路，不折成结点力 / 单元荷载
 *
 * 温度产生的是**约束应变（初应变）**：自由时内力为零、被约束时才有内力。
 * 折成外力需要先算固端力再叠加，等于在派生层重做一遍内核的热本构，
 * 而且"自由膨胀"这种基本工况会直接算错。IR 保留温差与 α，让内核按约束应变求解。
 *
 * ## 规则（全部显式失败，不静默降级）
 *
 *  - 只有派生为 `frame3d` / **线性** `shell4` / `plate4` / `membrane4` 的构件
 *    能承受温度；后者还按分量受限：**纯板只接受梯度、纯膜只接受均匀升温**；
 *    共旋壳（`shell4-corotational`）显式拒绝——内核温度自由曲率的客观性未实现；
 *    Link / 桁架 / 虚面 / 集中塑性铰 / 共旋梁柱同样都不行；
 *  - α 的缺省链：荷载 `alpha` → 构件材料 `alphaT` → 显式失败（不猜）；
 *  - **组合截面**（SRC / CFST）必须按分区算**双等效 α**：均匀升温的轴力是
 *    `ΣE_iA_iα_iΔT`，梯度的自由曲率是 `ΣE_iI_iα_iΔT / (E_refI_eq·h)`，两者
 *    对 α 的加权不同（A 权重 / I 权重）。派生按 `props.composite` 的明细分别
 *    算 α_ax / α_bend，写进 IR 的 `alpha`（轴向）/ `alphaBending`（弯曲）；
 *    两者不同不再失败——适配层用"单 α + 缩放温差"精确表达双 α。
 *    荷载显式给 `alpha` 时视为用户给出的**整个截面的等效 α**（不再按分区重算，
 *    轴向与弯曲共用它）。
 *  - frame3d 的**梯度**需要截面高度 `sectionDepth`；取不到就失败，
 *    绝不让内核按矩形等效 `sqrt(12·Iy/A)` 反算（H 型钢会算错）；
 *  - 截面相对单元轴转过角（`beta + principalAngle ≠ 0`）时，名义高度不再是
 *    沿局部 +z 的深度，梯度显式失败（**不**按名义高度近似）；
 *  - 同一工况同一单元只能有一条（内核 `setElementTemperature` 是覆盖语义）。
 *
 * ## 缩放
 *
 * `dtUniform` / `dtGradient` 都乘以样式的参与系数 `factor`（温度效应对温差线性，
 * 等价于缩放温差）；`alpha` 不缩放。负系数等于整体反向。
 */

/** `props.composite` 的运行时形状（派生写的；读外部 IR 时逐字段校验）。 */
interface CompositeTrace {
  readonly eRef: number
  readonly parts: readonly {
    readonly materialId: string
    readonly role: string
    readonly n: number
    readonly A: number
    readonly Iv: number
    readonly Iw: number
    /** 分区自身形心（截面局部坐标 [w, v]，米）；梯度的平行轴项用。 */
    readonly w: number
    readonly v: number
  }[]
}

/** 读 `props.composite`；畸形时显式失败（不按参考材料 α 静默退回）。 */
function compositeTraceOf(element: AnalysisElement, label: string): CompositeTrace | undefined {
  const raw = element.props?.['composite']
  if (raw === undefined) return undefined
  if (!isRecord(raw) || !Array.isArray(raw['parts'])) {
    throw new Error(
      `temperature-composite-trace-invalid: ${label}：单元 ${element.id} 的 props.composite ` +
        '不是派生写出的形状（缺 parts）；无法按分区计算等效 α。请重新派生该模型，' +
        '不要手写 props.composite。',
    )
  }
  const parts: CompositeTrace['parts'][number][] = []
  for (const [index, part] of raw['parts'].entries()) {
    if (!isRecord(part)) {
      throw new Error(
        `temperature-composite-trace-invalid: ${label}：单元 ${element.id} 的 props.composite.parts[${index}] ` +
          '不是对象。',
      )
    }
    const materialId = part['materialId']
    const role = part['role']
    const n = part['n']
    const A = part['A']
    const Iv = part['Iv']
    const Iw = part['Iw']
    const w = part['w']
    const v = part['v']
    if (
      typeof materialId !== 'string' ||
      typeof role !== 'string' ||
      typeof n !== 'number' ||
      typeof A !== 'number' ||
      typeof Iv !== 'number' ||
      typeof Iw !== 'number' ||
      typeof w !== 'number' ||
      typeof v !== 'number' ||
      !Number.isFinite(n) ||
      !Number.isFinite(A) ||
      !Number.isFinite(Iv) ||
      !Number.isFinite(Iw) ||
      !Number.isFinite(w) ||
      !Number.isFinite(v)
    ) {
      throw new Error(
        `temperature-composite-trace-invalid: ${label}：单元 ${element.id} 的 ` +
          `props.composite.parts[${index}] 字段不完整或不是有限数（materialId/role/n/A/Iv/Iw/w/v）。`,
      )
    }
    parts.push({ materialId, role, n, A, Iv, Iw, w, v })
  }
  const eRef = raw['eRef']
  if (typeof eRef !== 'number' || !Number.isFinite(eRef) || eRef <= 0) {
    throw new Error(
      `temperature-composite-trace-invalid: ${label}：单元 ${element.id} 的 props.composite.eRef ` +
        `不是正的有限数（实际 ${String(eRef)}）。`,
    )
  }
  return { eRef, parts }
}

/**
 * 组合截面在给定加权口径下的**等效线膨胀系数**。
 *
 * ```text
 *   均匀升温（轴力）  α_ax = Σ(n_iA_i)·α_i / Σ(n_iA_i)   ← 权重 ∝ E_iA_i
 *   温度梯度（曲率）  α_f  = Σ(n_iI_i)·α_i / Σ(n_iI_i)   ← 权重 ∝ E_iI_i（绕 y 用 Iu）
 * ```
 *
 * 内核的均匀升温轴力是 `E_ref·A_eq·α·Δt`，代入 α_ax 得 `ΣE_iA_iα_iΔt`；
 * 梯度弯矩是 `E_ref·I_eq·α·ΔT/h`，代入 α_f 得 `ΣE_iI_iα_iΔT/h`——两者都与
 * 按分区积分的精确值一致。分区 α 缺失时显式失败（不拿参考材料 α 顶替）。
 */
function compositeEquivalentAlpha(
  trace: CompositeTrace,
  materials: ReadonlyMap<string, ResolvedMaterial>,
  label: string,
  elementId: number,
  weight: 'axial' | 'flexural',
): number {
  // 温度梯度的弯曲权重必须含**平行轴项**：Σ E_i(I_i + A_i·d_i²)·α_i，
  // 其中 d_i 是分区形心到换算截面形心的距离（梯度沿局部 z）。
  // 轴力权重仍是 Σ E_iA_i（与形心位置无关）。
  let centroidV = 0
  if (weight === 'flexural') {
    let sumNA = 0
    let sumNAv = 0
    for (const part of trace.parts) {
      sumNA += part.n * part.A
      sumNAv += part.n * part.A * part.v
    }
    centroidV = sumNA > 0 ? sumNAv / sumNA : 0
  }
  let sumWeight = 0
  let sumWeightedAlpha = 0
  const missing: string[] = []
  for (const part of trace.parts) {
    const partWeight =
      weight === 'axial'
        ? part.n * part.A
        : part.n * (part.Iw + part.A * (part.v - centroidV) ** 2)
    if (!(partWeight > 0)) continue
    const material = materials.get(part.materialId)
    if (material === undefined) {
      throw new Error(
        `temperature-composite-material-missing: ${label}：单元 ${elementId} 的换算明细引用了不存在的材料 ` +
          `${JSON.stringify(part.materialId)}；请重新派生或补上材料定义。`,
      )
    }
    const alphaT = material.alphaT
    if (typeof alphaT !== 'number' || !Number.isFinite(alphaT) || alphaT <= 0) {
      missing.push(`「${material.name}」（id ${JSON.stringify(material.id)}，role=${part.role}）`)
      continue
    }
    sumWeight += partWeight
    sumWeightedAlpha += partWeight * alphaT
  }
  if (missing.length > 0) {
    throw new Error(
      `temperature-composite-alpha-missing: ${label}：单元 ${elementId} 是组合截面，` +
        `但分区材料 ${missing.join('、')} 没有有效的 alphaT（1/K）。组合截面的等效 α 必须按 ` +
        `E_iA_i / E_iI_i 加权才能得到 ΣE_iA_iα_iΔT / ΣE_iI_iα_iΔT；缺少任一分区的 α 就算不出。` +
        '请在温度荷载里给 alpha（视为整个截面的等效 α），或在材料定义里补上各分区的 alphaT。',
    )
  }
  if (!(sumWeight > 0)) {
    throw new Error(
      `temperature-composite-alpha-missing: ${label}：单元 ${elementId} 的组合截面换算明细里 ` +
        `没有有效的${weight === 'axial' ? '轴压' : '弯曲'}权重（Σn_iA_i 或 Σn_iI_i 为 0），` +
        '无法计算等效 α。',
    )
  }
  return sumWeightedAlpha / sumWeight
}

/**
 * 组合截面的**双等效 α**（按本次温度荷载需要的分量）。
 *
 * - 均匀项（轴力 `ΣE_iA_iα_iΔt`）用 A 权重 α_ax；
 * - 梯度项（弯矩 `ΣE_iI_iα_iΔT/h`）用 I 权重 α_bend。
 *
 * 只计算**实际需要**的分量：均匀项为 0 时不要求算出轴向 α，梯度为 0 时也不
 * 要求算出弯曲 α。这样"某个方向没有可用权重"不会为一个用不到的分量报错，
 * 但真正需要的分量缺失时仍然显式失败（不拿参考材料 α 顶替）。
 *
 * 两个分量都为零（样式系数缩放到 0）时返回空对象，由调用方显式报错。
 */
function compositeThermalAlphas(
  element: AnalysisElement,
  materials: ReadonlyMap<string, ResolvedMaterial>,
  label: string,
  needUniform: boolean,
  needGradient: boolean,
): { readonly axial?: number; readonly flexural?: number } {
  const trace = compositeTraceOf(element, label)
  if (trace === undefined) {
    throw new Error(
      `temperature-composite-trace-invalid: ${label}：单元 ${element.id} 没有 props.composite 明细；` +
        '组合截面必须由派生写出换算明细，不能手写 props 后直接施加温度。',
    )
  }
  return {
    ...(needUniform
      ? { axial: compositeEquivalentAlpha(trace, materials, label, element.id, 'axial') }
      : {}),
    ...(needGradient
      ? { flexural: compositeEquivalentAlpha(trace, materials, label, element.id, 'flexural') }
      : {}),
  }
}

/**
 * 温度 / 应变荷载在派生期自动忽略时需要的上下文。
 *
 * 能力不匹配（荷载种类与目标单元不兼容）不再让整份模型派生失败：
 * 跳过该条荷载、记录一条 warning，并在警告里写清"哪个样式、第几条、哪个构件、
 * 为什么"。上下文由 `deriveLoadCases` 按（工况、样式、loads 下标）构造，
 * `warned` 用来避免同一工况里同一条荷载被多次展开时刷屏。
 */
interface LoadAutoIgnoreContext {
  readonly caseName: string
  readonly patternId: number
  readonly patternName: string
  readonly loadIndex: number
  readonly warnings: DerivationWarning[]
  readonly warned: Set<string>
}

/** 能力不匹配的荷载：跳过并记录 warning，不修改文档。 */
function autoIgnoreLoad(
  context: LoadAutoIgnoreContext,
  kind: 'temperature' | 'strain',
  memberId: number,
  reason: string,
): void {
  const key = `${kind}\u0000${context.caseName}\u0000${String(context.patternId)}\u0000${String(context.loadIndex)}`
  if (context.warned.has(key)) return
  context.warned.add(key)
  context.warnings.push({
    code: `${kind}-load-auto-ignored`,
    member: memberId,
    message:
      `荷载工况 ${context.caseName} 的样式 ${context.patternName}（id ${String(context.patternId)}）` +
      `loads[${String(context.loadIndex)}]（${kind === 'temperature' ? '温度' : '应变'}荷载）` +
      `在构件 ${String(memberId)} 上被自动忽略：${reason} ` +
      '文档中的这条荷载没有被修改；修正目标构件或删除该条荷载后会重新参与派生。',
  })
}

/**
 * 温度荷载的“目标能力”判定。
 *
 * 返回 `null` 表示该单元类型（在当前分析类型下）能承受这条温度荷载；
 * 返回一句可读原因表示应自动忽略。数值、α、截面高度、重复等数据问题
 * 不在这里处理，仍由调用方硬失败。
 */
function temperatureCapabilityIssue(
  element: AnalysisElement,
  dtUniform: number,
  dtGradient: number,
): string | null {
  // 几何非线性实体（hex8-tl）没有温度状态量：内核 setSolidTemperature 只覆盖
  // 线性 hex8 / tet4。温度是约束应变，不能折算成外荷载。
  if (isHex8TlElementType(element.type)) {
    return (
      `构件派生为 ${element.type}（几何非线性实体），hex8-tl 没有温度状态量，` +
      '只有 linear 分析下的体块才支持温度。'
    )
  }
  if (isSolidElementType(element.type)) {
    // 线性实体只支持均匀升温：三维体没有沿截面高度的温度梯度定义。
    if (dtGradient !== 0) {
      return `实体单元 ${element.type} 只支持均匀升温，不支持温度梯度 dtGradient。`
    }
    return null
  }
  if (
    element.type === SHELL4_COROTATIONAL_ELEMENT_TYPE.id ||
    element.type === SHELL3_COROTATIONAL_ELEMENT_TYPE.id
  ) {
    return `共旋壳 ${element.type} 没有温度入口（共旋壳的温度自由曲率未实现）。`
  }
  if (element.type === SHELL4_ELEMENT_TYPE.id || element.type === SHELL3_ELEMENT_TYPE.id) {
    return null
  }
  if (element.type === FRAME3D_ELEMENT_TYPE.id) {
    return null
  }
  if (isCorotationalPlateMembraneElementType(element.type)) {
    return `共旋纯板 / 膜 ${element.type} 没有温度入口（共旋版的温度自由应变未实现）。`
  }
  if (isCableElementType(element.type)) {
    if (dtGradient !== 0) {
      return `悬链线索只支持均匀温度，不支持温度梯度 dtGradient。`
    }
    return null
  }
  if (isPlateElementType(element.type)) {
    if (dtUniform !== 0) {
      return (
        `纯弯板 ${element.type} 没有膜刚度，均匀升温不产生应力 / 内力；` +
        '纯板只接受温度梯度。'
      )
    }
    return null
  }
  if (isMembraneElementType(element.type)) {
    if (dtGradient !== 0) {
      return `纯膜 ${element.type} 没有弯曲刚度，不支持温度梯度 dtGradient。`
    }
    return null
  }
  return (
    `构件派生为 ${element.type}，该单元类型没有温度入口：` +
    '内核只对线性 frame3d、线性 shell4 / shell3、纯板（仅梯度）与纯膜（仅均匀升温）实现温度荷载。'
  )
}

function appendTemperatureLoad(
  load: TemperatureLoad,
  loadCaseName: string,
  patternName: string,
  factor: number,
  members: ReadonlyMap<number, StructMember>,
  materialByMember: ReadonlyMap<number, ResolvedMaterial>,
  materialById: ReadonlyMap<string, ResolvedMaterial>,
  memberToElements: ReadonlyMap<number, readonly number[]>,
  elementById: ReadonlyMap<number, AnalysisElement>,
  elementSectionHeight: ReadonlyMap<number, number>,
  temperatures: Map<number, ElementTemperature>,
  temperatureOwners: Map<number, string>,
  autoIgnore: LoadAutoIgnoreContext,
): void {
  const label =
    `荷载工况 ${loadCaseName} 在构件 ${describeValue(load.member)} 上的温度荷载` +
    `（样式 ${patternName}，系数 ${formatNumber(factor)}）`
  const member = requireMember(members, load.member, label)
  // 显式 α、温差与样式系数是荷载自身字段：即使目标没有派生单元（下面会
  // 自动忽略），数值与显式 α 仍必须先校验，不能被自动忽略掩盖。
  const loadAlpha: unknown = load.alpha
  let explicitAlpha: number | undefined
  if (loadAlpha !== undefined) {
    if (typeof loadAlpha !== 'number' || !Number.isFinite(loadAlpha) || loadAlpha <= 0) {
      throw new Error(
        `temperature-alpha-invalid: ${label} 的 alpha=${describeValue(loadAlpha)} 必须是正的有限数（1/K）。`,
      )
    }
    explicitAlpha = loadAlpha
  }

  const dtUniformRaw: unknown = load.dtUniform
  if (typeof dtUniformRaw !== 'number' || !Number.isFinite(dtUniformRaw)) {
    throw new Error(
      `temperature-dt-invalid: ${label} 的 dtUniform=${describeValue(dtUniformRaw)} 必须是有限数值（K）。`,
    )
  }
  const dtGradientRaw: unknown = load.dtGradient
  let rawGradient = 0
  if (dtGradientRaw !== undefined) {
    if (typeof dtGradientRaw !== 'number' || !Number.isFinite(dtGradientRaw)) {
      throw new Error(
        `temperature-dt-invalid: ${label} 的 dtGradient=${describeValue(dtGradientRaw)} 必须是有限数值（K）。`,
      )
    }
    rawGradient = dtGradientRaw
  }
  const rawUniform = dtUniformRaw
  if (rawUniform === 0 && rawGradient === 0) {
    throw new Error(
      `temperature-empty: ${label} 的 dtUniform 与 dtGradient 都是 0；` +
        '它不产生任何约束应变，却会以"施加了温度"的身份进入模型。请给出非零值或删除该条荷载。',
    )
  }

  const dtUniform = rawUniform * factor
  const dtGradient = rawGradient * factor
  if (!Number.isFinite(dtUniform) || !Number.isFinite(dtGradient)) {
    throw new Error(
      `load-factor-overflow: ${label} 的温差乘以样式系数后不是有限数值` +
        `（Δt=${formatNumber(rawUniform)}、ΔT=${formatNumber(rawGradient)}、系数=${formatNumber(factor)}）；` +
        '请缩小温差或系数。',
    )
  }

  const elementIds = memberToElements.get(member.id)
  if (elementIds === undefined || elementIds.length === 0) {
    autoIgnoreLoad(
      autoIgnore,
      'temperature',
      member.id,
      `构件 ${member.id}（${member.kind}）没有派生单元（只导荷面不参与刚度）。`,
    )
    return
  }

  const material = materialByMember.get(member.id)
  if (material === undefined) {
    throw new Error(
      `派生内部不一致：构件 ${member.id} 没有登记材料；温度荷载取不到 α。请报告这个缺陷。`,
    )
  }
  // α：荷载显式值优先；没给时，单材料构件取参考材料 alphaT，组合截面按
  // props.composite 的明细算双等效 α（轴力 / 梯度权重不同，见 compositeThermalAlphas）。
  // 两者都没有就失败，绝不猜一个热膨胀系数。
  const materialAlpha: unknown = material.alphaT
  const materialAlphaValue =
    typeof materialAlpha === 'number' && Number.isFinite(materialAlpha) && materialAlpha > 0
      ? materialAlpha
      : undefined

  // 目标能力预检必须在任何写入之前完成：一条荷载只要有一个单元不支持，就整条
  // 跳过（不留下半个单元的温度），并只记一条 warning。数值 / 缺 α / 截面高度
  // / 重复等数据错误不在这里处理，继续由后面的严格校验抛出。
  for (const elementId of elementIds) {
    const element = elementById.get(elementId)
    if (element === undefined) {
      // 内部映射断裂：交给下面的写路径按原口径显式失败，不伪装成自动忽略。
      continue
    }
    const issue = temperatureCapabilityIssue(element, dtUniform, dtGradient)
    if (issue !== null) {
      autoIgnoreLoad(autoIgnore, 'temperature', member.id, issue)
      return
    }
  }

  for (const elementId of elementIds) {
    const element = elementById.get(elementId)
    if (element === undefined) {
      throw new Error(
        `派生内部不一致：构件 ${member.id} 映射到单元 ${elementId}，但该单元不在派生结果中；` +
          '请报告这个缺陷。',
      )
    }
    // 每个单元各自决定 α：组合截面的换算明细在单元 props 上，且同一条构件
    // 的细分段（若为组合截面）会共享同一份明细；不在这里按构件级材料一刀切。
    // 组合截面同时有均匀 + 梯度时写**双 α**：`alpha`（轴向）保持旧 IR 语义，
    // `alphaBending` 承载弯曲 α；适配层用"单 α + 缩放温差"表达两者。
    let alpha: number
    let alphaAxial: number | undefined
    let alphaBending: number | undefined
    if (explicitAlpha !== undefined) {
      // 显式 alpha 视为**整个截面（换算后）的等效 α**：荷载作者为组合截面
      // 直接给一个值时，不再按分区重算（那会变成"用户说了不算"）；轴向与
      // 弯曲共用它，因此不写双 α 字段。
      alpha = explicitAlpha
    } else if (element.props?.['composite'] !== undefined) {
      const alphas = compositeThermalAlphas(
        element,
        materialById,
        label,
        dtUniform !== 0,
        dtGradient !== 0,
      )
      if (alphas.axial === undefined && alphas.flexural === undefined) {
        // 只可能是样式系数把温差缩放到 0（原始温差非零已在上方查过）。
        throw new Error(
          `temperature-empty: ${label} 的温差乘以样式系数后都是 0；` +
            '它不产生任何约束应变。请给出非零温差 / 系数，或删除该条荷载。',
        )
      }
      // `alpha` 是必填的兼容字段 = 轴向；只有梯度时退到弯曲 α。
      alpha = alphas.axial ?? alphas.flexural!
      alphaAxial = alphas.axial
      alphaBending = alphas.flexural
    } else if (materialAlphaValue !== undefined) {
      alpha = materialAlphaValue
    } else {
      throw new Error(
        `temperature-alpha-missing: ${label} 没有给出 alpha，构件材料 ${material.name}` +
          `（id ${material.id}）也没有有效的 alphaT：派生拿不到线膨胀系数，**不猜一个值**。` +
          '请在温度荷载里给 alpha，或在材料定义里补 alphaT（1/K）。',
      )
    }
    // 双 α 字段只在组合截面（或外部构造的 IR）有值；均匀截面继续只写 `alpha`，
    // 保证旧模型 IR 的字段集合逐位不变。
    const alphaFields = {
      alpha,
      ...(alphaAxial === undefined ? {} : { alphaAxial }),
      ...(alphaBending === undefined ? {} : { alphaBending }),
    }
    // 几何非线性实体（hex8-tl）**没有**温度入口：内核 setSolidTemperature 只覆盖
    // 线性 hex8 / tet4（TL 温度自由应变未接）。温度是约束应变、不能折算成外荷载。
    if (isHex8TlElementType(element.type)) {
      throw new Error(
        `solid-temperature-unsupported: ${label}：构件 ${member.id} 派生为 ${element.type} ` +
          '（几何非线性实体），但 hex8-tl 没有温度状态量（内核 setSolidTemperature 只覆盖 ' +
          '线性 hex8 / tet4）。温度是约束应变，不能折算成等效外荷载；' +
          '请改用 linear 分析（体块会派生线性 hex8）施加温度，或从该工况删除温度荷载。',
      )
    }
    if (isSolidElementType(element.type)) {
      // P5.2：线性实体只支持**均匀升温**（`setSolidTemperature(id, dtUniform, alpha)`）。
      // 梯度对三维体没有唯一的"方向 / 截面高度"定义，内核显式拒绝。
      if (dtGradient !== 0) {
        throw new Error(
          `temperature-solid-gradient-unsupported: ${label}：构件 ${member.id} 派生为 ` +
            `${element.type}（实体单元），但荷载给出非零温度梯度 dtGradient=` +
            `${formatNumber(dtGradient)} K。实体只支持**均匀升温** ` +
            '（ε0 = α·Δt·[1,1,1,0,0,0]），没有沿截面高度的梯度；' +
            '静默接受会让"加了梯度"与"没加"结果一样。请把 dtGradient 改成 0（或缺省），' +
            '只保留 dtUniform；沿厚度的温度梯度请用壳 / 板单元。',
        )
      }
      temperatures.set(elementId, {
        element: elementId,
        dtUniform,
        ...alphaFields,
      })
      temperatureOwners.set(elementId, patternName)
      continue
    }
    const owner = temperatureOwners.get(elementId)
    if (owner !== undefined) {
      throw new Error(
        `temperature-load-duplicate: ${label} 与样式 ${owner} 都作用于单元 ${elementId}；` +
          '内核 setElementTemperature 是**覆盖**语义，后一条会静默覆盖前一条。' +
          '请把同一单元的温度荷载合并成一条（Δt 与 ΔT 分别相加 / 取值），或删除多余的声明。',
      )
    }

    if (element.type === FRAME3D_ELEMENT_TYPE.id) {
      // 截面转过角时，"截面高度"与"沿局部 +z 的深度"不再是同一个数：
      // 矩形截面高 h 绕杆轴转 β 后，沿局部 z 的极值纤维距离是
      // h·|cosβ| + b·|sinβ|（不是 h）。派生不在这里重算截面外廓，
      // 显式拒绝比按名义高度近似安全。
      const sectionAngle: unknown = element.props?.['sectionAngle']
      const hasSectionAngle = typeof sectionAngle === 'number' && sectionAngle !== 0
      if (dtGradient !== 0 && hasSectionAngle) {
        throw new Error(
          `temperature-gradient-section-rotation-unsupported: ${label}：单元 ${elementId} 的截面` +
            `相对单元轴转过了 ${formatNumber(sectionAngle as number)} 弧度（beta + principalAngle）；` +
            '名义高度不再是沿单元局部 +z 的深度，温度梯度的自由曲率 κ = −α·ΔT/h 会算错。' +
            '请把构件 beta 与截面 principalAngle 取 0 后再用温度梯度，' +
            '或只施加均匀温度（dtGradient = 0）。',
        )
      }

      let sectionDepth: number | undefined
      if (dtGradient !== 0) {
        sectionDepth = elementSectionHeight.get(elementId)
        if (sectionDepth === undefined) {
          throw new Error(
            `temperature-gradient-section-depth-missing: ${label}：单元 ${elementId} 有温度梯度` +
              `ΔT=${formatNumber(rawGradient)} K，但无法确定截面高度 h。` +
              '温度梯度需要沿截面高度（单元局部 +z）的尺寸；请在截面 properties 里补 h（m），' +
              '或改用能算出高度的形状参数（rect/h/box/tee/channel/zed 的 params.h、' +
              'circle/ring 的 params.d、angle 的 params.a、polygon 的轮廓）。' +
              '不按矩形等效 sqrt(12·I/A) 反算——H 型钢 / 箱形 / 圆管都会得到错误的高度，' +
              '热弯矩被静默放大或缩小。也可以只施加均匀温度（dtGradient = 0）。',
          )
        }
      }
      temperatures.set(elementId, {
        element: elementId,
        dtUniform,
        ...(dtGradient === 0 ? {} : { dtGradient }),
        ...alphaFields,
        ...(sectionDepth === undefined ? {} : { sectionDepth }),
      })
      temperatureOwners.set(elementId, patternName)
      continue
    }

    if (
      element.type === SHELL4_COROTATIONAL_ELEMENT_TYPE.id ||
      element.type === SHELL3_COROTATIONAL_ELEMENT_TYPE.id
    ) {
      // 共旋壳**没有**温度入口（内核显式 NOT_IMPLEMENTED）。派生层在出 IR 之前
      // 就拒绝，而不是把温度写进 IR、等求解器报一条定位不到文档字段的错误。
      // 这不是"本期还没接"：共旋框架要把自由曲率/自由应变旋转到当前构形才客观，
      // 内核文档明确写了"温度自由曲率的客观性未实现"。
      throw new Error(
        `temperature-shell-corotational-unsupported: ${label}：构件 ${member.id}（${member.kind}）` +
          `派生为共旋壳（${element.type}），但**共旋壳不支持温度荷载**：` +
          '内核 setShellTemperature / setElementTemperature 对共旋框架显式报 NOT_IMPLEMENTED' +
          '（温度自由曲率在当前构形下的客观性未实现）。' +
          '请改用 linear 分析施加温度（板 / 墙会派生线性 shell4 / shell3），或从该工况删除温度荷载。' +
          '不会静默按"没有温度"算——那会让"加了温度"与"没加"结果完全一样。',
      )
    }

    if (element.type === SHELL4_ELEMENT_TYPE.id || element.type === SHELL3_ELEMENT_TYPE.id) {
      // 壳的梯度沿板厚：内核从 addShell4 / addShell3 的 thickness 取 h，不需要 sectionDepth。
      temperatures.set(elementId, {
        element: elementId,
        dtUniform,
        ...(dtGradient === 0 ? {} : { dtGradient }),
        ...alphaFields,
      })
      temperatureOwners.set(elementId, patternName)
      continue
    }

    if (isCorotationalPlateMembraneElementType(element.type)) {
      // 共旋板 / 膜**没有**温度入口（内核显式 NOT_IMPLEMENTED）。派生层在出 IR
      // 之前就拒绝，而不是把温度写进 IR、等求解器报一条定位不到文档字段的错误。
      // 这不是"本期还没接"：共旋框架要把自由应变 / 自由曲率旋转到当前构形才客观，
      // 内核文档明确写了"温度自由曲率的客观性未实现"。
      throw new Error(
        `temperature-plate-membrane-corotational-unsupported: ${label}：构件 ${member.id}` +
          `（${member.kind}）派生为共旋纯板 / 纯膜（${element.type}），但**共旋版温度未实现**：` +
          '内核 setElementTemperature 对共旋板 / 膜显式报 NOT_IMPLEMENTED' +
          '（温度自由应变在当前构形下的客观性未实现）。' +
          '请改用 linear 分析施加温度（该面会派生线性 plate3 / plate4 / membrane3 / membrane4），' +
          '或从该工况删除温度荷载。不会静默按"没有温度"算——那会让"加了温度"与' +
          '"没加"结果完全一样。',
      )
    }

    if (isCableElementType(element.type)) {
      // 悬链线索：只支持**均匀温度变化**（自由热应变 ε_T=αΔT，等效无应力长度
      // L_s(1+αΔT)）；没有沿截面高度的梯度定义。
      if (dtGradient !== 0) {
        throw new Error(
          `temperature-cable-gradient-unsupported: ${label}：构件 ${member.id}（cable）` +
            `给了温度梯度 dtGradient=${formatNumber(dtGradient)} K；悬链线索只支持均匀温度变化，` +
            '请把梯度改成 0 或从该工况删除温度。',
        )
      }
      temperatures.set(elementId, {
        element: elementId,
        dtUniform,
        ...alphaFields,
      })
      temperatureOwners.set(elementId, patternName)
      continue
    }

    if (isPlateElementType(element.type)) {
      // 纯板（三角 / 四边形）没有膜刚度：均匀升温不产生应力。只接受沿板厚的梯度
      // （自由曲率）。接受后算出零内力会让用户以为温度已经施加（ADR-0029 §2.5）。
      if (dtUniform !== 0) {
        throw new Error(
          `temperature-plate-uniform-unsupported: ${label}：构件 ${member.id} 的面刚度行为是 ` +
            `plate（派生为 ${element.type}），但荷载给出非零的均匀升温 ` +
            `dtUniform=${formatNumber(dtUniform)} K。纯板没有膜刚度，均匀升温不产生任何` +
            '应力 / 内力；静默接受会让"加了温度"与"没加"结果完全一样。' +
            '纯板只接受**温度梯度** dtGradient（沿板厚的自由曲率）；' +
            '需要均匀温度效应请把该面的行为改成 shell / membrane。',
        )
      }
      temperatures.set(elementId, {
        element: elementId,
        dtUniform: 0,
        ...(dtGradient === 0 ? {} : { dtGradient }),
        ...alphaFields,
      })
      temperatureOwners.set(elementId, patternName)
      continue
    }

    if (isMembraneElementType(element.type)) {
      // 纯膜（三角 / 四边形）没有弯曲刚度：沿板厚的温度梯度不产生曲率 / 弯矩。
      // 只接受均匀升温。
      if (dtGradient !== 0) {
        throw new Error(
          `temperature-membrane-gradient-unsupported: ${label}：构件 ${member.id} 的面刚度行为是 ` +
            `membrane（派生为 ${element.type}），但荷载给出非零的温度梯度 ` +
            `dtGradient=${formatNumber(dtGradient)} K。纯膜没有弯曲刚度，梯度不产生曲率 / 弯矩；` +
            '静默接受会让"加了梯度"与"没加"结果完全一样。' +
            '纯膜只接受**均匀升温** dtUniform；需要温度梯度效应请把该面的行为改成 shell / plate。',
        )
      }
      temperatures.set(elementId, {
        element: elementId,
        dtUniform,
        ...alphaFields,
      })
      temperatureOwners.set(elementId, patternName)
      continue
    }

    throw new Error(
      `temperature-element-unsupported: ${label}：构件 ${member.id} 派生为 ${element.type}，` +
        '内核只对 frame3d（梁 / 柱）、shell4（板 / 墙）、plate3 / plate4（纯板，仅梯度）与 ' +
        'membrane3 / membrane4（纯膜，仅均匀升温）实现温度荷载（共旋板 / 膜不支持温度）；' +
        '共旋梁柱 / 共旋壳 / 集中塑性铰 / Link / 桁架 / 实体都没有温度状态量。' +
        '请把温度荷载施加到梁 / 柱 / 板 / 墙，或从该工况里删除它。',
    )
  }
}

/**
 * 应变荷载 → IR 的 {@link ElementInitialStrain} / {@link ElementInitialStrain2D}。
 *
 * ## 两种形态共用一条入口
 *
 * 文档里 `kind: 'strain'` 有 frame 标量与面内三分量两种形态（二选一）：
 *  - `eps0` → 梁 / 柱的沿杆长均匀初始应变（内核 `setElementInitialStrain`）；
 *  - `eps: [εx, εy, γxy]` → 壳 / 膜的膜内初始应变（内核
 *    `setElementInitialStrain2D`），分量在**单元局部轴**、原样展开到该构件
 *    派生的全部壳 / 膜单元。
 *
 * 判别式只有这两个字段：同时给出 / 都没给都是 error——猜错会让预应力变成
 * 另一种物理作用，而结果看起来仍然"算完了"。
 *
 * ## 为什么按单元而非折成结点力
 *
 * 初始应变不是外力：自由杆 / 自由膜只伸长、不产生内力；折成结点力需要先算
 * 固端力，等于在派生层重做内核的初应变本构。IR 保留应变，由内核按约束应变求解。
 *
 * ## 规则（全部显式失败，不静默降级）
 *
 *  - frame：只有派生为线性 `frame3d` 的梁 / 柱能承受；共旋梁柱 / 集中塑性铰 /
 *    壳 / Link / 桁架都没有入口；
 *  - 面：只接受壳 / 膜单元（`shell4` / `shell3` / `membrane4` / `membrane3`）；
 *    **纯弯板**（`plate4` / `plate3`）没有膜自由度、共旋壳 / 膜没有入口，
 *    都显式失败（消息点名原因）；
 *  - 数值必须有限且非零（全 0 不产生任何作用）；乘以样式系数后仍须有限；
 *  - 同一工况同一单元只能有一条（内核入口是**覆盖**语义），重复显式失败。
 *
 * ## 与温度互不覆盖
 *
 * 温度写 `temperatureLoads`、应变写 `initialStrainLoads` / `initialStrain2DLoads`；
 * 三个 Map 独立，同一单元可以同时有温度与初应变（内核把两者的一致节点荷载相加）。
 */
function appendStrainLoad(
  load: StrainLoad | SurfaceStrainLoad,
  loadCaseName: string,
  patternName: string,
  factor: number,
  members: ReadonlyMap<number, StructMember>,
  memberToElements: ReadonlyMap<number, readonly number[]>,
  elementById: ReadonlyMap<number, AnalysisElement>,
  initialStrains: Map<number, ElementInitialStrain>,
  initialStrainOwners: Map<number, string>,
  initialStrains2D: Map<number, ElementInitialStrain2D>,
  initialStrain2DOwners: Map<number, string>,
  autoIgnore: LoadAutoIgnoreContext,
): void {
  // 运行时来自新版本 / 手改 JSON：用记录访问，同时给出 / 都没给都显式失败。
  const raw = load as unknown as Record<string, unknown>
  const hasEps0 = raw['eps0'] !== undefined
  const hasEps = raw['eps'] !== undefined
  const label = `荷载工况 ${loadCaseName} 在构件 ${describeValue(load.member)} 上的应变荷载`
  if (hasEps0 && hasEps) {
    throw new Error(
      `strain-form-conflict: ${label}（样式 ${patternName}）同时给了 eps0 与 eps：` +
        '两种形态互斥（eps0 = 杆系标量、eps = 面内三分量），同时存在时无法判断该施加哪一种。' +
        '请只保留一种：梁 / 柱用 eps0，壳 / 膜用 eps。',
    )
  }
  if (!hasEps0 && !hasEps) {
    throw new Error(
      `strain-form-missing: ${label}（样式 ${patternName}）既没有 eps0 也没有 eps：` +
        '梁 / 柱请给 eps0（无量纲标量），壳 / 膜请给 eps = [εx, εy, γxy]（无量纲，单元局部轴）。',
    )
  }
  if (hasEps) {
    appendSurfaceStrainLoad(
      load as SurfaceStrainLoad,
      loadCaseName,
      patternName,
      factor,
      members,
      memberToElements,
      elementById,
      initialStrains2D,
      initialStrain2DOwners,
      autoIgnore,
    )
    return
  }
  appendFrameStrainLoad(
    load as StrainLoad,
    loadCaseName,
    patternName,
    factor,
    members,
    memberToElements,
    elementById,
    initialStrains,
    initialStrainOwners,
    autoIgnore,
  )
}

/** 梁 / 柱标量初始应变 → IR `initialStrainLoads`。 */
function appendFrameStrainLoad(
  load: StrainLoad,
  loadCaseName: string,
  patternName: string,
  factor: number,
  members: ReadonlyMap<number, StructMember>,
  memberToElements: ReadonlyMap<number, readonly number[]>,
  elementById: ReadonlyMap<number, AnalysisElement>,
  initialStrains: Map<number, ElementInitialStrain>,
  initialStrainOwners: Map<number, string>,
  autoIgnore: LoadAutoIgnoreContext,
): void {
  const label =
    `荷载工况 ${loadCaseName} 在构件 ${describeValue(load.member)} 上的应变荷载` +
    `（样式 ${patternName}，系数 ${formatNumber(factor)}）`
  const member = requireMember(members, load.member, label)
  // eps0 与系数是荷载自身字段：先于目标能力判定校验，避免自动忽略掩盖
  // 非法数值。
  const rawEps0: unknown = load.eps0
  if (typeof rawEps0 !== 'number' || !Number.isFinite(rawEps0)) {
    throw new Error(
      `strain-eps0-invalid: ${label} 的 eps0=${describeValue(rawEps0)} 必须是有限数值（无量纲）。`,
    )
  }
  if (rawEps0 === 0) {
    throw new Error(
      `strain-empty: ${label} 的 eps0 是 0；它不产生任何约束应变，` +
        '却会以"施加了初始应变"的身份进入模型。请给出非零值或删除该条荷载。',
    )
  }
  const eps0 = rawEps0 * factor
  if (!Number.isFinite(eps0)) {
    throw new Error(
      `load-factor-overflow: ${label} 的应变乘以样式系数后不是有限数值` +
        `（ε0=${formatNumber(rawEps0)}、系数=${formatNumber(factor)}）；请缩小应变或系数。`,
    )
  }

  const elementIds = memberToElements.get(member.id)
  if (elementIds === undefined || elementIds.length === 0) {
    autoIgnoreLoad(
      autoIgnore,
      'strain',
      member.id,
      `构件 ${member.id}（${member.kind}）没有派生单元（只导荷面不参与刚度）。`,
    )
    return
  }

  // 预检所有单元的目标能力，避免一条荷载在部分单元写入后才因后面的单元失败。
  for (const elementId of elementIds) {
    const element = elementById.get(elementId)
    if (element === undefined) continue
    if (element.type !== FRAME3D_ELEMENT_TYPE.id && !isCableElementType(element.type)) {
      autoIgnoreLoad(
        autoIgnore,
        'strain',
        member.id,
        `构件派生为 ${element.type}，该单元类型没有杆系初始应变入口（仅线性 frame3d / cable）。`,
      )
      return
    }
  }

  for (const elementId of elementIds) {
    const element = elementById.get(elementId)
    if (element === undefined) {
      throw new Error(
        `派生内部不一致：构件 ${member.id} 映射到单元 ${elementId}，但该单元不在派生结果中；` +
          '请报告这个缺陷。',
      )
    }
    if (element.type !== FRAME3D_ELEMENT_TYPE.id && !isCableElementType(element.type)) {
      throw new Error(
        `strain-element-unsupported: ${label}：构件 ${member.id} 派生为 ${element.type}，` +
          '内核只对线性 frame3d（以及 frame2d / truss / cable）实现 setElementInitialStrain；' +
          '共旋梁柱 / 集中塑性铰 / 壳 / Link / 共旋桁架 / 实体单元都没有初应变状态量' +
          '（实体的初应变归 P5.2）。' +
          '请改用 linear 分析（梁柱派生线性 frame3d），或从该工况删除应变荷载。' +
          '不会静默按"没有应变"算——那会让"加了应变"与"没加"结果完全一样。',
      )
    }
    const owner = initialStrainOwners.get(elementId)
    if (owner !== undefined) {
      throw new Error(
        `strain-load-duplicate: ${label} 与样式 ${owner} 都作用于单元 ${elementId}；` +
          '内核 setElementInitialStrain 是**覆盖**语义，后一条会静默覆盖前一条。' +
          '请把同一单元的初始应变合并成一条（ε0 相加），或删除多余的声明。',
      )
    }
    initialStrains.set(elementId, { element: elementId, eps0 })
    initialStrainOwners.set(elementId, patternName)
  }
}

/**
 * 壳 / 膜的面内初始应变 → IR `initialStrain2DLoads`。
 *
 * 按 `memberToElements` 把三分量**原样**展开到该构件派生的每个壳 / 膜单元：
 * 局部轴就是单元自己的 `e1/e2`，派生层不做投影（与面荷载 / 温度同一口径）。
 * 同一构件的多个单元各收到一份相同应变——不是按面积分摊。
 */
function appendSurfaceStrainLoad(
  load: SurfaceStrainLoad,
  loadCaseName: string,
  patternName: string,
  factor: number,
  members: ReadonlyMap<number, StructMember>,
  memberToElements: ReadonlyMap<number, readonly number[]>,
  elementById: ReadonlyMap<number, AnalysisElement>,
  initialStrains2D: Map<number, ElementInitialStrain2D>,
  initialStrain2DOwners: Map<number, string>,
  autoIgnore: LoadAutoIgnoreContext,
): void {
  const label =
    `荷载工况 ${loadCaseName} 在构件 ${describeValue(load.member)} 上的面应变荷载` +
    `（样式 ${patternName}，系数 ${formatNumber(factor)}）`
  const member = requireMember(members, load.member, label)
  // eps 与系数是荷载自身字段：先于目标能力判定校验，避免自动忽略掩盖
  // 非法数值。
  const eps = load.eps
  if (!Array.isArray(eps) || eps.length !== 3) {
    throw new Error(
      `strain-eps-invalid: ${label} 的 eps=${describeValue(eps)} 必须是 3 个分量 ` +
        '[εx, εy, γxy]（无量纲，壳单元局部轴）。',
    )
  }
  const values: number[] = []
  for (const [index, rawValue] of eps.entries()) {
    if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) {
      throw new Error(
        `strain-eps-invalid: ${label} 的 eps 第 ${index + 1} 个分量=${describeValue(rawValue)} ` +
          '必须是有限数值（无量纲）。',
      )
    }
    const scaled = rawValue * factor
    if (!Number.isFinite(scaled)) {
      throw new Error(
        `load-factor-overflow: ${label} 的应变第 ${index + 1} 个分量乘以样式系数后不是有限数值` +
          `（ε=${formatNumber(rawValue)}、系数=${formatNumber(factor)}）；请缩小应变或系数。`,
      )
    }
    values.push(scaled)
  }
  const [ex, ey, gxy] = values as [number, number, number]
  if (ex === 0 && ey === 0 && gxy === 0) {
    throw new Error(
      `strain-eps-empty: ${label} 的 eps 三个分量全是 0：这条荷载不产生任何约束应变，` +
        '却会以"施加了初始应变"的身份进入模型。请给出非零分量或删除该条荷载。',
    )
  }

  if (!isSurfaceKind(member.kind)) {
    autoIgnoreLoad(
      autoIgnore,
      'strain',
      member.id,
      `构件 ${member.id} 是 ${member.kind}，面内初始应变 eps 只能作用于面构件（壳 / 膜）。`,
    )
    return
  }
  if (memberSurfaceBehavior(member) === 'none') {
    autoIgnoreLoad(
      autoIgnore,
      'strain',
      member.id,
      `构件 ${member.id} 是只导荷面（surface.behavior = none），不派生单元，` +
        '面内初始应变没有承载它的单元。',
    )
    return
  }
  const elementIds = memberToElements.get(member.id)
  if (elementIds === undefined || elementIds.length === 0) {
    autoIgnoreLoad(
      autoIgnore,
      'strain',
      member.id,
      `构件 ${member.id}（${member.kind}）没有派生单元，面内初始应变只能作用于参与刚度的壳 / 膜单元。`,
    )
    return
  }

  // 预检所有单元的目标能力：混用 / 共旋 / 纯板等不支持面内初应变的单元
  // 整条自动忽略，保证不会先给前面的单元写入再因后面的单元失败。
  for (const elementId of elementIds) {
    const element = elementById.get(elementId)
    if (element === undefined) continue
    if (isPlateElementType(element.type)) {
      autoIgnoreLoad(
        autoIgnore,
        'strain',
        member.id,
        `构件派生为纯弯板 ${element.type}；纯弯板没有膜自由度，不能承受面内初始应变。`,
      )
      return
    }
    if (!isInitialStrain2DElementType(element.type)) {
      autoIgnoreLoad(
        autoIgnore,
        'strain',
        member.id,
        `构件派生为 ${element.type}；该单元类型没有面内初始应变入口` +
          '（仅线性 shell4 / shell3 / membrane4 / membrane3）。',
      )
      return
    }
  }

  for (const elementId of elementIds) {
    const element = elementById.get(elementId)
    if (element === undefined) {
      throw new Error(
        `派生内部不一致：构件 ${member.id} 映射到单元 ${elementId}，但该单元不在派生结果中；` +
          '请报告这个缺陷。',
      )
    }
    if (isPlateElementType(element.type)) {
      throw new Error(
        `strain-surface-plate-unsupported: ${label}：构件 ${member.id} 派生为纯弯板 ${element.type}。` +
          '纯弯板没有膜自由度，内核 setElementInitialStrain2D 显式拒绝；' +
          '请把该面的刚度行为改成 shell / membrane，或改用温度 / 面荷载表达。' +
          '不会静默按"没有应变"算——那会让"加了应变"与"没加"结果完全一样。',
      )
    }
    if (!isInitialStrain2DElementType(element.type)) {
      throw new Error(
        `strain-surface-element-unsupported: ${label}：构件 ${member.id} 派生为 ${element.type}，` +
          '内核 setElementInitialStrain2D 只对 shell4 / shell3 / membrane4 / membrane3 实现；' +
          '共旋壳 / 膜（非线性 / 弧长）没有面内初应变入口。' +
          '请改用 linear 分析，或从该工况删除应变荷载。',
      )
    }
    const owner = initialStrain2DOwners.get(elementId)
    if (owner !== undefined) {
      throw new Error(
        `strain-load-duplicate: ${label} 与样式 ${owner} 都作用于单元 ${elementId}；` +
          '内核 setElementInitialStrain2D 是**覆盖**语义，后一条会静默覆盖前一条。' +
          '请把同一单元的初始应变合并成一条（三个分量分别相加），或删除多余的声明。',
      )
    }
    initialStrains2D.set(elementId, { element: elementId, ex, ey, gxy })
    initialStrain2DOwners.set(elementId, patternName)
  }
}

/**
 * 把"结点 → 累加后的位移向量"转成 IR 的 {@link PrescribedDisplacement} 数组。
 *
 * 全零向量不写：多个来源代数抵消后为 0 与"没有指定"在约束装配里等价，
 * 写一条全 0 只会让 IR 多一个不改变结果、却改变哈希的键。
 */
function prescribedDisplacementsOf(
  prescribed: ReadonlyMap<number, readonly number[]>,
  dofs: number,
): PrescribedDisplacement[] {
  const entries: PrescribedDisplacement[] = []
  for (const [node, values] of prescribed) {
    if (values.every((value) => value === 0)) continue
    // 断言说明：map 的每条值都由 appendDisplacementLoad 按 `new Array(dofs)`
    // 创建、且只在 dof < dofs 时写入，因此长度必为 dofs；这里再截一次只是
    // 让 IR 契约的"长度 = dofs"不依赖跨函数推理。
    entries.push({ node, values: values.slice(0, dofs) })
  }
  return entries
}

/**
 * 强制节点位移（文档层 `DisplacementLoad`）→ IR 的
 * {@link PrescribedDisplacement}（按工况，随样式系数缩放）。
 *
 * ## 与模型级沉降的区别
 *
 * 模型级 `Support.settlement` 派生进 `Restraint.settlement`（所有工况共用）；
 * 这里写的是**本工况**的 `prescribedDisplacements`，不触碰 restraints。
 * 同一结点同一自由度的工况值覆盖模型级值（适配层后写 `setConstraint`）。
 *
 * ## 规则（全部显式失败，不静默降级）
 *
 *  - 只接受**框架构件**端点：面 / 体块的角点自由度语义不同，混用会算错方向；
 *  - 只支持 `linear-static` 与 `p-delta`：其它分析路径没有施加位置；
 *  - 分量必须是有限数；乘以样式系数后仍须有限；
 *  - 非零分量对应的自由度必须 < dofs；`dofs = 3` 时的转动分量给出专门提示；
 *  - 六个分量全零 → 显式失败（存在但不产生作用）；
 *  - 同一结点同一自由度的多来源**逐分量累加**（不是覆盖、也不是冲突）。
 *
 * 端点 → 结点用 {@link resolveAnchor}：与结点荷载 / 时程荷载同一套坐标合并规则；
 * 落不到已派生结点就失败，绝不新建孤立结点。
 */
function appendDisplacementLoad(
  load: DisplacementLoad | DisplacementLoadV7,
  loadCaseName: string,
  patternId: number,
  patternName: string,
  loadIndex: number,
  factor: number,
  members: ReadonlyMap<number, StructMember>,
  context: AnchorContext,
  dofs: number,
  prescribed: Map<number, number[]>,
  supported: boolean,
  pathLabel: string,
): void {
  const rawLoad = load as unknown as Record<string, unknown>
  const isV8Load = context.v8 !== undefined && 'joint' in rawLoad
  const label = isV8Load
    ? `荷载工况 ${loadCaseName} 的强制节点位移（样式 ${patternName}，系数 ${formatNumber(factor)}，结点 ${describeValue(rawLoad['joint'])}）`
    : `荷载工况 ${loadCaseName} 的强制节点位移（样式 ${patternName}，系数 ${formatNumber(factor)}，构件 ${describeValue((load as DisplacementLoad).member)}, ${describeValue((load as DisplacementLoad).end)} 端）`
  if (!supported) {
    throw new Error(
      `displacement-analysis-unsupported: ${label} 所在工况的类型是 ${pathLabel}：` +
        '按工况的强制节点位移只支持 linear-static 与 p-delta（两者都用线性单元装配、' +
        '每个工况独立建模型后调用 setConstraint）。非线性静力 / 弧长把位移与荷载一起' +
        '放进 λ 路径，施工阶段走 StagedFemModel，模态 / 屈曲 / 时程 / 反应谱入口也都不' +
        '消费约束位移——静默忽略会让"加了位移"与"没加"结果完全一样。' +
        '请改用 linear-static（或 p-delta），或删除强制位移后重算。',
    )
  }

  let node: number
  if (isV8Load) {
    const resolved = resolveV8LoadJoint(
      context,
      rawLoad['joint'],
      patternId,
      loadIndex,
      'displacement',
      label,
    )
    if (resolved === undefined) return
    if (!resolved.isFrame) {
      throw new Error(
        `displacement-load-not-frame: ${label}：结点 ${resolved.joint} 不属于任何框架构件（frame），` +
          '强制节点位移只允许施加在框架构件的端点上。',
      )
    }
    node = resolved.node
  } else {
    const v6Load = load as DisplacementLoad
    const anchor = resolveAnchor(members, context, v6Load.member, v6Load.end, label)
    if (anchor.member.kind !== 'frame') {
      throw new Error(
        `displacement-load-not-frame: ${label}：构件 ${anchor.member.id} 是 ${anchor.member.kind}，` +
          '但强制节点位移只允许施加在框架构件（frame）的端点上——' +
          '壳 / 体块角点的转动自由度与 frame 的全局转角语义不同；' +
          '实体结点没有转动自由度，P5.1 也不支持对体块施加指定位移（P5.2）。' +
          '混用会得到"看着在约束、方向却错了"的结果。请改选一根梁 / 柱，' +
          '或改用支座（Support）约束实体结点。',
      )
    }
    node = anchor.node
  }

  const components: unknown = load.components
  if (!isRecord(components)) {
    throw new Error(
      `displacement-load-components-invalid: ${label} 缺少 components（或不是对象）；` +
        '请按 { ux, uy, uz, rx, ry, rz } 给出全局位移分量（平动 m、转动 rad）。',
    )
  }

  const values = Array.from({ length: dofs }, () => 0)
  let hasNonZero = false
  for (const [dof, key] of DISPLACEMENT_COMPONENT_KEYS.entries()) {
    const raw = components[key]
    if (raw === undefined) continue
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new Error(
        `displacement-load-component-invalid: ${label} 的分量 ${key}=${describeValue(raw)} ` +
          '不是有限数值；NaN / Infinity 会让整条工况的位移结果变成 NaN。',
      )
    }
    const value = raw * factor
    if (!Number.isFinite(value)) {
      throw new Error(
        `load-factor-overflow: ${label} 的分量 ${key} 乘以样式系数后不是有限数值` +
          `（${formatNumber(raw)} × ${formatNumber(factor)}）；请缩小位移或系数。`,
      )
    }
    if (value === 0) continue
    hasNonZero = true
    if (dof >= dofs) {
      throw new Error(
        `displacement-dof-out-of-range: ${label} 的分量 ${key}=${formatNumber(value)} 对应自由度 ${dof}，` +
          `但模型每结点只有 dofs=${dofs} 个自由度。` +
          (dof >= 3
            ? '当前是 3 自由度（只有平动）模型，转动分量（rx / ry / rz）无处安放；' +
              '请把规则 dofs 设为 6（含平动 + 转动），或删除转动分量——' +
              '派生不做静默截断，少施加一个约束的结果会看起来正常却偏小。'
            : '请把规则 dofs 调到足够大，或删除该分量。'),
      )
    }
    values[dof] = value
  }
  if (!hasNonZero) {
    throw new Error(
      `displacement-load-empty: ${label} 的六个分量全为空或全零；这条荷载不产生任何作用。` +
        '请补上至少一个非零位移，或删除该条声明。',
    )
  }

  const existing = prescribed.get(node)
  if (existing === undefined) {
    prescribed.set(node, values)
    return
  }
  for (let dof = 0; dof < dofs; dof += 1) {
    existing[dof] = (existing[dof] ?? 0) + (values[dof] ?? 0)
  }
}

/* ─────────────── load-only 虚面：面荷载 → 周边梁线荷载 ─────────────── */

/**
 * 杆件单元在本工况内的**两端**局部横向集度（N/m，i / j 端）。
 *
 * 为什么是两端：双向板导到梁上的真实荷载是三角形 / 梯形（45° 屈服线），
 * 单个集度只能表达均布。IR 的 `ElementLoad.components` 是 i 端集度、可选的
 * `ramp` 是 j 端集度，两端相同时就是均布。
 */
interface FrameEndLoad {
  qu1: number
  qu2: number
  qv1: number
  qv2: number
  qw1: number
  qw2: number
}

/** 虚面的一条边。 */
interface FaceEdge {
  readonly start: Point3
  readonly end: Point3
  readonly length: number
}

/** 一条边上的一个覆盖段（参数区间 `[start, end]` ⊂ [0,1]）。 */
interface EdgeCover {
  readonly member: StructMember
  /** 覆盖区间（`start < end`，用于间隙 / 重叠检查）。 */
  readonly start: number
  readonly end: number
  /**
   * 构件 **i 端**（`points[0]`）在边上的参数。
   *
   * 与 `start/end` 不同：构件方向可能与边方向相反（`from > to`），
   * 而构件参数 `u`（0 = i 端、1 = j 端）必须沿构件方向映射到边参数：
   * `t(u) = from + (to − from)·u`。用 `start/end` 做这个映射会在反向构件上
   * 把荷载图式镜像，跨中弯矩的错误方向看不出来。
   */
  readonly from: number
  /** 构件 **j 端**（`points[1]`）在边上的参数。 */
  readonly to: number
}

/**
 * 一条虚面边上的线荷载集度沿边参数 `t ∈ [0, 1]` 的**线性分段**表示。
 *
 * `ats` 严格升序、首 0 末 1；相邻两个 `ats` 之间按线性插值。
 * 三角形是 `[0, t1, 1] / [0, peak, 0]`，梯形是 `[0, t1, t2, 1] / [0, peak, peak, 0]`，
 * 单向板的均布是 `[0, 1] / [peak, peak]`。
 */
interface EdgeLoadProfile {
  readonly ats: readonly number[]
  readonly values: readonly number[]
}

/** 单根构件因虚面导荷被切分的最大段数（含两端；超过显式失败）。 */
const LOAD_ONLY_MAX_SEGMENTS_PER_MEMBER = 8

/** 三维向量减法。 */
function subtract3(a: Point3, b: Point3): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

/** 三维向量点积。 */
function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/** 点 / 向量格式化（错误消息用）。 */
function formatPoint(point: Point3): string {
  return `(${formatNumber(point[0])}, ${formatNumber(point[1])}, ${formatNumber(point[2])})`
}

/** 两点连线的单位向量；零长度显式失败（surfaceCorners 已挡相邻角点重合）。 */
function unitVector(from: Point3, to: Point3): [number, number, number] {
  const delta = subtract3(to, from)
  const length = Math.hypot(delta[0], delta[1], delta[2])
  if (!Number.isFinite(length) || length <= 0) {
    throw new Error(
      `load-only-edge-degenerate: 虚面边 ${formatPoint(from)} → ${formatPoint(to)} 长度为零；` +
        '请修正 corners（导荷需要每条边都非零长度）。',
    )
  }
  return [delta[0] / length, delta[1] / length, delta[2] / length]
}

/** 虚面的四条边（沿 corners 的周边顺序 1→2→3→4→1）。 */
function faceEdges(
  corners: readonly [Point3, Point3, Point3, Point3],
): readonly [FaceEdge, FaceEdge, FaceEdge, FaceEdge] {
  const make = (start: Point3, end: Point3): FaceEdge => {
    const delta = subtract3(end, start)
    return { start, end, length: Math.hypot(delta[0], delta[1], delta[2]) }
  }
  return [
    make(corners[0], corners[1]),
    make(corners[1], corners[2]),
    make(corners[2], corners[3]),
    make(corners[3], corners[0]),
  ]
}

/**
 * 虚面的单位法向（Newell 公式，与 {@link surfaceCorners} 的算法一致）。
 *
 * `local-z` 面荷载沿 +n 为正：正反角点顺序会翻转 n，与结构板派生 shell4 时
 * 内核的 +n 约定相同。`surfaceCorners` 已保证面积非零，这里仍防一手非有限值。
 */
function faceUnitNormal(
  corners: readonly [Point3, Point3, Point3, Point3],
  memberId: number,
): [number, number, number] {
  const origin = corners[0]
  const pairs = [
    [corners[0], corners[1]],
    [corners[1], corners[2]],
    [corners[2], corners[3]],
    [corners[3], corners[0]],
  ] as const
  let nx = 0
  let ny = 0
  let nz = 0
  for (const [corner, next] of pairs) {
    const ax = corner[0] - origin[0]
    const ay = corner[1] - origin[1]
    const az = corner[2] - origin[2]
    const bx = next[0] - origin[0]
    const by = next[1] - origin[1]
    const bz = next[2] - origin[2]
    nx += ay * bz - az * by
    ny += az * bx - ax * bz
    nz += ax * by - ay * bx
  }
  const length = Math.hypot(nx, ny, nz)
  if (!Number.isFinite(length) || length <= 0) {
    throw new Error(
      `load-only-face-degenerate: 构件 ${memberId} 的虚面法向长度为零（corners 共线或重合）；` +
        '请修正角的顺序与坐标。',
    )
  }
  return [nx / length, ny / length, nz / length]
}

/** 三角 / 四角面的边（沿 corners 的周边顺序）。 */
function polygonEdges(corners: SurfaceCornerSet): readonly FaceEdge[] {
  const n = corners.length
  const result: FaceEdge[] = []
  for (let index = 0; index < n; index += 1) {
    const start = corners[index]
    const end = corners[(index + 1) % n]
    if (start === undefined || end === undefined) continue
    const delta = subtract3(end, start)
    result.push({ start, end, length: Math.hypot(delta[0], delta[1], delta[2]) })
  }
  return result
}

/**
 * 三角 / 四角面的面积局部轴：`u` 沿角点 0→1，`w` 为面法向，`v = w × u`。
 *
 * 与壳单元局部轴（`e1 = p2−p1`、`e3 = Newell / 对角线叉积`、`e2 = e3×e1`）
 * 同一约定，用于面荷载方向（`local-u/v/w`）和 SAP 单向板的局部 1 轴。
 */
function surfaceFrameFromCorners(
  corners: SurfaceCornerSet,
  memberId: number,
): { readonly u: Point3; readonly v: Point3; readonly w: Point3 } {
  const planarity = surfacePlanarity(corners)
  if (planarity === undefined) {
    throw new Error(
      `surface-transfer-face-degenerate: 构件 ${memberId} 的面无法建立局部轴（法向或 1→2 边长度为零）；` +
        '请检查 corners。',
    )
  }
  const u: Point3 = [planarity.e1[0], planarity.e1[1], planarity.e1[2]]
  const w: Point3 = [planarity.e3[0], planarity.e3[1], planarity.e3[2]]
  const v: Point3 = [
    w[1] * u[2] - w[2] * u[1],
    w[2] * u[0] - w[0] * u[2],
    w[0] * u[1] - w[1] * u[0],
  ]
  return { u, v, w }
}

/** 二维叉积（用于面内凸性判定）。 */
function cross2d(
  origin: readonly [number, number],
  first: readonly [number, number],
  second: readonly [number, number],
): number {
  return (
    (first[0] - origin[0]) * (second[1] - origin[1]) -
    (first[1] - origin[1]) * (second[0] - origin[0])
  )
}

/**
 * 只导荷 / 目标为框架或角点的面：必须**平面凸**三角 / 四角形（ADR-0077）。
 *
 * 矩形公式时代只接受矩形；通用导荷按真实几何分配，但如果面有翘曲或凹角，
 * 平面内的“到边距离 / 条带”没有唯一解释。这里显式拒绝，建议拆成三角形——
 * 不把有歧义的几何送进后面看起来正常的分配。
 */
function transferCorners(member: StructMember, tolerance: number): SurfaceCornerSet {
  const corners = surfaceCorners(member, tolerance)
  const planarity = surfacePlanarity(corners)
  if (planarity === undefined) {
    throw new Error(
      `surface-transfer-face-degenerate: 构件 ${member.id}（${member.kind}）的面退化，无法确定平面；` +
        '请检查 corners。',
    )
  }
  if (surfacePlanarityExceedsSolverTolerance(planarity)) {
    throw new Error(
      `surface-transfer-face-warped: 构件 ${member.id}（${member.kind}）的 ${String(corners.length)} 角点不共面` +
        `（|e1·e3|=${formatNumber(planarity.cosine)}，离面距离约 ${formatNumber(planarity.offPlaneDistance)} m，` +
        '超过求解容差 1e-9）：通用导荷只支持平面凸面。请把四角面拆成三角形，或调整角点使其共面。',
    )
  }
  if (corners.length === 4) {
    const frame = surfaceFrameFromCorners(corners, member.id)
    const p0 = corners[0]
    if (p0 === undefined) return corners
    const projected = corners.map((point) => {
      const delta = subtract3(point, p0)
      return [dot3(delta, frame.u), dot3(delta, frame.v)] as const
    })
    const turns: number[] = []
    for (let index = 0; index < projected.length; index += 1) {
      const a = projected[index]
      const b = projected[(index + 1) % projected.length]
      const c = projected[(index + 2) % projected.length]
      if (a === undefined || b === undefined || c === undefined) continue
      turns.push(cross2d(a, b, c))
    }
    const scale = Math.hypot(
      corners[0][0] - corners[1][0],
      corners[0][1] - corners[1][1],
      corners[0][2] - corners[1][2],
    ) *
      Math.hypot(
        corners[1][0] - corners[2][0],
        corners[1][1] - corners[2][1],
        corners[1][2] - corners[2][2],
      )
    const tolerance2d = Math.max(scale, 1) * 1e-12
    let sign = 0
    for (const turn of turns) {
      if (Math.abs(turn) <= tolerance2d) continue
      const current = Math.sign(turn)
      if (sign === 0) sign = current
      else if (current !== sign) {
        throw new Error(
          `surface-transfer-face-not-convex: 构件 ${member.id}（${member.kind}）的四角点不是凸四边形` +
            `（角点转角出现异号，|转角叉积| > ${formatNumber(tolerance2d)}）；` +
            '通用导荷按凸多边形划分，凹四边形会出现负面积 / 重叠分配。请拆成凸三角形 / 凸四边形，或调整角点顺序。',
        )
      }
    }
  }
  return corners
}

interface RectangleMetrics {
  readonly a: number
  readonly b: number
  readonly shortEdges: readonly number[]
  readonly longEdges: readonly number[]
}

/**
 * 判别是否为矩形并返回短边 `a` / 长边 `b`；非矩形返回 `undefined`。
 *
 * 只用于旧文档的 `auto` 兼容（以及矩形 45° 图式的内部分支）；显式单向 / 双向
 * 不再依赖矩形假设。
 */
function rectangleMetrics(
  edges: readonly FaceEdge[],
  tolerance: number,
): RectangleMetrics | undefined {
  if (edges.length !== 4) return undefined
  const [e0, e1, e2, e3] = edges
  if (e0 === undefined || e1 === undefined || e2 === undefined || e3 === undefined) return undefined
  if (
    Math.abs(e0.length - e2.length) > tolerance ||
    Math.abs(e1.length - e3.length) > tolerance
  ) {
    return undefined
  }
  const v0 = unitVector(e0.start, e0.end)
  const v1 = unitVector(e1.start, e1.end)
  const perpendicular = Math.abs(dot3(v0, v1))
  const angleTolerance = tolerance / Math.max(e0.length, e1.length)
  if (perpendicular > angleTolerance) return undefined
  const pairA = (e0.length + e2.length) / 2
  const pairB = (e1.length + e3.length) / 2
  const a = Math.min(pairA, pairB)
  const b = Math.max(pairA, pairB)
  const shortEdges = pairA <= pairB ? [0, 2] : [1, 3]
  const longEdges = pairA <= pairB ? [1, 3] : [0, 2]
  return { a, b, shortEdges, longEdges }
}

/**
 * 虚面边覆盖查询用的空间索引（B-02）。
 *
 * 原先 `coveringMembersOnEdge` 对每条边遍历模型里的**全部**构件；
 * `planLoadOnlySplits` 又会在每个工况 / 样式引用里重算同一个虚面的四条边，
 * 实模型（上千根梁、几十个工况复用同一样式）因此退化成
 * `O(工况数 × 虚面数 × 边数 × 全部杆件数)`。索引只依赖构件几何，与工况、
 * 荷载集度无关，所以一次派生只建一次，切分计划与实际导荷共享。
 *
 * 索引只做**包围盒预筛**：候选仍是原来那批 frame 杆件，仍交给
 * {@link projectOnEdge} 逐点判定，覆盖 / 缺口 / 重叠的语义不变。
 */
interface FrameCoverBounds {
  readonly min: Point3
  readonly max: Point3
}

interface FrameCoverEntry {
  readonly member: StructMember
  /**
   * 构件控制点的**原值**。
   *
   * 为空 / 畸形时不能在建索引时就抛错：切分计划必须在成员循环的
   * `assertPoints` 之前运行，提前抛原生 TypeError 会改变既有的错误顺序。
   * 查询阶段仍按旧实现的读取路径访问它，畸形点该报什么还是什么。
   */
  readonly points: unknown
  /** 能安全提取的两个端点；无法提取时查询阶段按旧路径从 `points` 读取。 */
  readonly first: Point3 | undefined
  readonly last: Point3 | undefined
  /**
   * 两端坐标都有限时才有包围盒；畸形坐标的候选每次查询都参与——旧实现里
   * `projectOnEdge` 对非有限值的行为（例如 NaN 比较为 false）必须原样保留，
   * 不能因为“入不了网格”就把它从候选里删掉。
   */
  readonly bounds: FrameCoverBounds | undefined
}

interface FrameCoverIndex {
  /** 所有 frame 且恰有两个控制点的构件，按 `members` 的插入顺序。 */
  readonly entries: readonly FrameCoverEntry[]
  /** `entries` 的下标表；网格不可用时直接返回它。 */
  readonly allIndices: readonly number[]
  /** 网格单元键 → 候选下标（指向 `entries`）。 */
  readonly cells: ReadonlyMap<string, readonly number[]>
  /** 无法安全入格（非有限坐标 / 跨格过多）的候选下标，每次查询都参与。 */
  readonly always: readonly number[]
  readonly cellSize: number
  readonly origin: Point3
  readonly limits: FrameCoverIndexLimits
  /** 网格是否可用；空模型 / 退化范围 / 入格量过大时退回全量扫描。 */
  readonly gridUsable: boolean
}

/**
 * 边覆盖索引的容量上限。
 *
 * 生产路径用 {@link DEFAULT_FRAME_COVER_LIMITS}；诊断探针可以注入更小的值，
 * 让“超限退回全量扫描”的分支在测试里稳定触发，而不必构造超大模型或耗时断言。
 */
export interface FrameCoverIndexLimits {
  readonly maxCellsPerEntry: number
  readonly maxQueryCells: number
  readonly maxInsertions: number
}

/** 查询为什么退回全量候选（诊断用；正常命中网格时为 `undefined`）。 */
export type FrameCoverFallbackReason = 'grid-unavailable' | 'invalid-edge' | 'query-cell-limit'

interface FrameCoverQueryResult {
  readonly indices: readonly number[]
  readonly fallback: FrameCoverFallbackReason | undefined
}

/** 惰性取得本次派生的覆盖索引；只有真正要查边覆盖时才构建。 */
type FrameCoverIndexProvider = () => FrameCoverIndex

/** 单根杆件最多落进多少个网格单元；长斜杆超限就放进 always，正确性优先。 */
const FRAME_COVER_MAX_CELLS_PER_ENTRY = 512
/** 单次查询最多扫多少个网格单元；超限退回全量扫描，避免超长边拖垮查询。 */
const FRAME_COVER_MAX_QUERY_CELLS = 4096
/** 整个索引最多做多少次入格；超限放弃网格（仍保留全量候选，结果不变）。 */
const FRAME_COVER_MAX_INSERTIONS = 200_000

const DEFAULT_FRAME_COVER_LIMITS: FrameCoverIndexLimits = {
  maxCellsPerEntry: FRAME_COVER_MAX_CELLS_PER_ENTRY,
  maxQueryCells: FRAME_COVER_MAX_QUERY_CELLS,
  maxInsertions: FRAME_COVER_MAX_INSERTIONS,
}

/**
 * 派生期几何计算的诊断计数（进程级、只增不减；测试取调用前后差值）。
 *
 * 为什么要有它：B-02 的性能修复靠“同一 (虚面, 分配模式) 只算一次 profiles /
 * 覆盖梁”成立，但派生结果必须逐位不变——只看输出断言分不出“真的缓存了”与
 * “只是碰巧结果一样”。计数让“调用次数与工况 / 阶段数量无关”成为可断言的事实。
 */
export interface DerivationGeometryCounts {
  /** `frameCoverIndexOf` 的构建次数（惰性：没有 frames 面荷载时为 0）。 */
  readonly frameCoverIndexBuilds: number
  /** 切分计划里真正调用 `surfaceTransferProfiles` 的次数（缓存未命中）。 */
  readonly planProfileComputations: number
  /** 切分计划里因同一 (虚面, 分配模式) 已算过而跳过的次数。 */
  readonly planProfileCacheHits: number
  /** 切分计划里真正调用 `coveringMembersOnEdge` 的次数（缓存未命中）。 */
  readonly planCoverComputations: number
  /** 切分计划里覆盖梁缓存命中的次数。 */
  readonly planCoverCacheHits: number
  /** 切分计划里成功写入覆盖梁缓存的次数（失败不写）。 */
  readonly planCoverCacheWrites: number
  /** 实际导荷路径里按工况调用 `surfaceTransferProfiles` 的次数。 */
  readonly loadProfileComputations: number
  /** 实际导荷路径里调用 `coveringMembersOnEdge` 的次数。 */
  readonly loadCoverComputations: number
}

const geometryCounts = {
  frameCoverIndexBuilds: 0,
  planProfileComputations: 0,
  planProfileCacheHits: 0,
  planCoverComputations: 0,
  planCoverCacheHits: 0,
  planCoverCacheWrites: 0,
  loadProfileComputations: 0,
  loadCoverComputations: 0,
}

/** 当前累计的派生几何计数快照（只读副本）。 */
export function derivationGeometryCounts(): DerivationGeometryCounts {
  return { ...geometryCounts }
}

/**
 * 为一次派生建立虚面边覆盖候选索引。
 *
 * 网格尺寸取“模型最大跨度 / 构件数立方根”，再用“最长杆件 / 8”兜底，
 * 避免一根超长杆件横跨几百个单元。偏移量按全局最小角点归零，负坐标也能落格。
 */
function frameCoverIndexOf(
  members: Iterable<StructMember>,
  limits: FrameCoverIndexLimits = DEFAULT_FRAME_COVER_LIMITS,
): FrameCoverIndex {
  geometryCounts.frameCoverIndexBuilds += 1
  const entries: FrameCoverEntry[] = []
  let finiteCount = 0
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY
  let longestSpan = 0

  for (const member of members) {
    if (!isFrameKind(member.kind)) continue
    const pointsValue: unknown = member.points
    if (pointsValue === undefined) continue
    if (pointsValue === null) {
      // 旧实现只有在该候选通过 `hasElements` 后才读 `null.length`；先把候选收下，
      // 查询阶段照旧路径读，错误类型 / 顺序不变。
      entries.push({
        member,
        points: pointsValue,
        first: undefined,
        last: undefined,
        bounds: undefined,
      })
      continue
    }
    const rawLength: unknown = (pointsValue as { readonly length?: unknown }).length
    if (rawLength !== 2) continue
    let first: Point3 | undefined
    let last: Point3 | undefined
    let bounds: FrameCoverBounds | undefined
    if (Array.isArray(pointsValue)) {
      const rawFirst: unknown = pointsValue[0]
      const rawLast: unknown = pointsValue[1]
      if (rawFirst === undefined || rawLast === undefined) continue
      if (Array.isArray(rawFirst) && Array.isArray(rawLast)) {
        // 断言说明：这里只确认了是数组容器（不校验长度）；坐标是否为有限数值
        // 由下面的逐分量 `Number.isFinite` 检查兜住，非有限时 `bounds` 留空、
        // 查询阶段仍按旧路径逐点判定。
        first = rawFirst as unknown as Point3
        last = rawLast as unknown as Point3
        const firstX = first[0]
        const firstY = first[1]
        const firstZ = first[2]
        const lastX = last[0]
        const lastY = last[1]
        const lastZ = last[2]
        const finite =
          Number.isFinite(firstX) &&
          Number.isFinite(firstY) &&
          Number.isFinite(firstZ) &&
          Number.isFinite(lastX) &&
          Number.isFinite(lastY) &&
          Number.isFinite(lastZ)
        if (finite) {
          const min: Point3 = [
            Math.min(firstX, lastX),
            Math.min(firstY, lastY),
            Math.min(firstZ, lastZ),
          ]
          const max: Point3 = [
            Math.max(firstX, lastX),
            Math.max(firstY, lastY),
            Math.max(firstZ, lastZ),
          ]
          bounds = { min, max }
          finiteCount += 1
          minX = Math.min(minX, min[0])
          minY = Math.min(minY, min[1])
          minZ = Math.min(minZ, min[2])
          maxX = Math.max(maxX, max[0])
          maxY = Math.max(maxY, max[1])
          maxZ = Math.max(maxZ, max[2])
          longestSpan = Math.max(
            longestSpan,
            max[0] - min[0],
            max[1] - min[1],
            max[2] - min[2],
          )
        }
      }
    }
    entries.push({ member, points: pointsValue, first, last, bounds })
  }

  const allIndices = entries.map((_, index) => index)
  let gridUsable = false
  let cellSize = 0
  let origin: Point3 = [0, 0, 0]
  let cells = new Map<string, number[]>()
  let always: number[] = []

  if (finiteCount > 0) {
    const extent = Math.max(maxX - minX, maxY - minY, maxZ - minZ)
    if (Number.isFinite(extent) && extent > 0) {
      const density = Math.cbrt(Math.max(finiteCount, 1))
      cellSize = extent / density
      const longestCell = longestSpan / 8
      if (longestCell > cellSize) cellSize = longestCell
      if (!(cellSize > 0) || !Number.isFinite(cellSize)) {
        cellSize = Math.max(extent, longestSpan, 1)
      }
      origin = [minX, minY, minZ]
      gridUsable = true
    }
  }

  if (gridUsable) {
    let insertions = 0
    for (const [index, entry] of entries.entries()) {
      const bounds = entry.bounds
      if (bounds === undefined) {
        always.push(index)
        continue
      }
      const ix0 = Math.floor((bounds.min[0] - origin[0]) / cellSize)
      const iy0 = Math.floor((bounds.min[1] - origin[1]) / cellSize)
      const iz0 = Math.floor((bounds.min[2] - origin[2]) / cellSize)
      const ix1 = Math.floor((bounds.max[0] - origin[0]) / cellSize)
      const iy1 = Math.floor((bounds.max[1] - origin[1]) / cellSize)
      const iz1 = Math.floor((bounds.max[2] - origin[2]) / cellSize)
      const cellCount = (ix1 - ix0 + 1) * (iy1 - iy0 + 1) * (iz1 - iz0 + 1)
      if (!Number.isFinite(cellCount) || cellCount > limits.maxCellsPerEntry) {
        always.push(index)
        continue
      }
      insertions += cellCount
      if (insertions > limits.maxInsertions) {
        // 入格量失控：放弃网格，退回全量扫描。正确性不受影响，只是慢一点。
        gridUsable = false
        cells = new Map()
        always = []
        break
      }
      for (let ix = ix0; ix <= ix1; ix += 1) {
        for (let iy = iy0; iy <= iy1; iy += 1) {
          for (let iz = iz0; iz <= iz1; iz += 1) {
            const key = `${String(ix)},${String(iy)},${String(iz)}`
            const bucket = cells.get(key)
            if (bucket === undefined) cells.set(key, [index])
            else bucket.push(index)
          }
        }
      }
    }
  }

  return { entries, allIndices, cells, always, cellSize, origin, limits, gridUsable }
}

/**
 * 查询与虚面边可能相交的候选下标（升序 = 原 `members` 插入顺序）。
 *
 * 判定的安全边界：`projectOnEdge` 允许端点偏离直线 ≤ `tolerance`、沿边越界
 * ≤ `tolerance`，所以能通过判定的端点一定落在边的包围盒外扩 `2 × tolerance`
 * 之内。预筛只可能**多**选（再由 `projectOnEdge` 拒绝），不可能漏选。
 */
function frameCoverCandidateIndices(
  index: FrameCoverIndex,
  edge: FaceEdge,
  tolerance: number,
): FrameCoverQueryResult {
  if (!index.gridUsable) {
    return { indices: index.allIndices, fallback: 'grid-unavailable' }
  }
  if (
    !Number.isFinite(edge.length) ||
    !(edge.length > 0) ||
    !Number.isFinite(tolerance) ||
    !(tolerance >= 0)
  ) {
    return { indices: index.allIndices, fallback: 'invalid-edge' }
  }
  const start = edge.start
  const end = edge.end
  if (
    !Number.isFinite(start[0]) ||
    !Number.isFinite(start[1]) ||
    !Number.isFinite(start[2]) ||
    !Number.isFinite(end[0]) ||
    !Number.isFinite(end[1]) ||
    !Number.isFinite(end[2])
  ) {
    return { indices: index.allIndices, fallback: 'invalid-edge' }
  }
  const pad = 2 * tolerance
  const minX = Math.min(start[0], end[0]) - pad
  const minY = Math.min(start[1], end[1]) - pad
  const minZ = Math.min(start[2], end[2]) - pad
  const maxX = Math.max(start[0], end[0]) + pad
  const maxY = Math.max(start[1], end[1]) + pad
  const maxZ = Math.max(start[2], end[2]) + pad
  const ix0 = Math.floor((minX - index.origin[0]) / index.cellSize)
  const iy0 = Math.floor((minY - index.origin[1]) / index.cellSize)
  const iz0 = Math.floor((minZ - index.origin[2]) / index.cellSize)
  const ix1 = Math.floor((maxX - index.origin[0]) / index.cellSize)
  const iy1 = Math.floor((maxY - index.origin[1]) / index.cellSize)
  const iz1 = Math.floor((maxZ - index.origin[2]) / index.cellSize)
  const cellCount = (ix1 - ix0 + 1) * (iy1 - iy0 + 1) * (iz1 - iz0 + 1)
  if (
    !Number.isFinite(cellCount) ||
    !(cellCount > 0) ||
    cellCount > index.limits.maxQueryCells
  ) {
    return { indices: index.allIndices, fallback: 'query-cell-limit' }
  }
  const selected = new Set<number>()
  for (const index0 of index.always) selected.add(index0)
  for (let ix = ix0; ix <= ix1; ix += 1) {
    for (let iy = iy0; iy <= iy1; iy += 1) {
      for (let iz = iz0; iz <= iz1; iz += 1) {
        const bucket = index.cells.get(`${String(ix)},${String(iy)},${String(iz)}`)
        if (bucket === undefined) continue
        for (const candidate of bucket) selected.add(candidate)
      }
    }
  }
  return {
    indices: [...selected].sort((left, right) => left - right),
    fallback: undefined,
  }
}

/** 诊断探针的一次查询结果。 */
export interface FrameCoverProbeQueryResult {
  /** 候选构件 id（按 `members` 的插入顺序）。 */
  readonly candidates: readonly number[]
  /** 是否因网格不可用 / 非法边 / 查询格数上限而退回全量候选。 */
  readonly fallback: FrameCoverFallbackReason | undefined
}

/** 诊断探针的构建 + 查询结果。 */
export interface FrameCoverProbeResult {
  readonly gridUsable: boolean
  readonly entryCount: number
  readonly alwaysCount: number
  readonly cellCount: number
  readonly queries: readonly FrameCoverProbeQueryResult[]
}

/**
 * 边覆盖索引的诊断探针（测试 / 性能排查用；不是稳定公共 API）。
 *
 * 生产路径只通过 `deriveInternal` 使用索引；这里把“建索引 + 若干查询”暴露成
 * 纯函数，并允许注入更小的容量上限，让 `gridUsable=false`、非有限端点、
 * 入格 / 查询格数超限等分支能被稳定覆盖，不依赖超大模型或耗时阈值断言。
 */
export function probeFrameCoverIndex(
  members: Iterable<StructMember>,
  queries: readonly { readonly start: Point3; readonly end: Point3 }[],
  tolerance: number,
  limits: Partial<FrameCoverIndexLimits> = {},
): FrameCoverProbeResult {
  const merged: FrameCoverIndexLimits = {
    maxCellsPerEntry: limits.maxCellsPerEntry ?? DEFAULT_FRAME_COVER_LIMITS.maxCellsPerEntry,
    maxQueryCells: limits.maxQueryCells ?? DEFAULT_FRAME_COVER_LIMITS.maxQueryCells,
    maxInsertions: limits.maxInsertions ?? DEFAULT_FRAME_COVER_LIMITS.maxInsertions,
  }
  const index = frameCoverIndexOf(members, merged)
  const queryResults: FrameCoverProbeQueryResult[] = []
  for (const query of queries) {
    const start = query.start
    const end = query.end
    const length = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2])
    const result = frameCoverCandidateIndices(index, { start, end, length }, tolerance)
    const candidates: number[] = []
    for (const candidateIndex of result.indices) {
      const entry = index.entries[candidateIndex]
      if (entry !== undefined) candidates.push(entry.member.id)
    }
    queryResults.push({ candidates, fallback: result.fallback })
  }
  return {
    gridUsable: index.gridUsable,
    entryCount: index.entries.length,
    alwaysCount: index.always.length,
    cellCount: index.cells.size,
    queries: queryResults,
  }
}

/**
 * 一条虚面边上**与边重合且覆盖整条边**的梁 / 柱。
 *
 * 判定用 `nodeKey` 容差 + 点到线段距离：
 *  - 构件的两端都必须落在边所在直线上（点到直线距离 ≤ 结点容差）；
 *  - 投影参数都必须落在 [0, 1]（允许容差），即梁段完全在边的范围内；
 *  - 所有覆盖段按参数排序后必须**首尾相接、无重叠**地覆盖整条边。
 *
 * `hasElements` 过滤"能承受 `ElementLoad` 的构件"：正式导荷用
 * `memberToElements.has(id)`；切分计划在单元派生之**前**跑，只能按
 * "不是 load-only 虚面"判断（所有梁/柱都会派生单元）。两个调用点的候选集合
 * 必须一致，否则"计划切分"与"实际加载"会看到不同的覆盖段。
 *
 * 找不到 / 有缺口 / 有重叠都显式失败，并把边的两个端点坐标写进消息——
 * 导荷算错的根源通常是"这条边下面根本没有梁"，而不是某个抽象编号。
 */
function coveringMembersOnEdge(
  edge: FaceEdge,
  index: FrameCoverIndex,
  hasElements: (candidate: StructMember) => boolean,
  face: StructMember,
  tolerance: number,
  label: string,
  allowEmpty = false,
): readonly EdgeCover[] {
  const axis = unitVector(edge.start, edge.end)
  const tTolerance = tolerance / edge.length
  const covers: EdgeCover[] = []

  for (const candidateIndex of frameCoverCandidateIndices(index, edge, tolerance).indices) {
    const entry = index.entries[candidateIndex]
    if (entry === undefined) continue
    const candidate = entry.member
    // 只有已派生为单元的构件才能承受 ElementLoad；load-only 只允许板/墙，这里不会命中。
    if (!hasElements(candidate)) continue
    const candidatePoints = entry.points
    if (
      candidatePoints === undefined ||
      (candidatePoints as { readonly length?: unknown }).length !== 2
    ) {
      continue
    }
    const first =
      entry.first ?? (candidatePoints as readonly Point3[])[0]
    const last =
      entry.last ?? (candidatePoints as readonly Point3[])[1]
    if (first === undefined || last === undefined) continue
    const firstParam = projectOnEdge(first, edge, axis, tolerance, tTolerance)
    const lastParam = projectOnEdge(last, edge, axis, tolerance, tTolerance)
    if (firstParam === undefined || lastParam === undefined) continue
    // 端点投影可能因容差略越界，钳到 [0,1] 后参与覆盖检查；`from/to` 保留
    // **构件方向**（可能是 from > to），构件参数 u 的映射要用它，不能用 min/max。
    const from = Math.max(0, Math.min(1, firstParam))
    const to = Math.max(0, Math.min(1, lastParam))
    const start = Math.min(from, to)
    const end = Math.max(from, to)
    if (end - start <= 0) continue
    covers.push({ member: candidate, start, end, from, to })
  }

  covers.sort((left, right) => left.start - right.start)
  const edgeLabel = `${formatPoint(edge.start)} → ${formatPoint(edge.end)}`
  const fail = (reason: string): never => {
    throw new Error(
      `load-only-edge-unsupported: ${label}：面构件 ${face.id}（${face.kind}）的边 ${edgeLabel} ` +
        `${reason}。该边没有承重构件，请补梁或调整虚面——` +
        '梁轴线必须与该边共线、两端落在边的两个角点上（或由多根首尾相接的梁覆盖整条边）。',
    )
  }

  if (covers.length === 0) {
    if (allowEmpty) return []
    return fail('上没有与边重合的梁 / 柱构件')
  }
  let covered = 0
  for (const cover of covers) {
    if (cover.start > covered + tTolerance) {
      const gapStart = pointOnEdge(edge, covered)
      const gapEnd = pointOnEdge(edge, cover.start)
      return fail(
        `在 ${formatPoint(gapStart)} 到 ${formatPoint(gapEnd)} 之间没有梁 / 柱构件（覆盖不连续）`,
      )
    }
    if (cover.start < covered - tTolerance) {
      return fail(
        `被梁 / 柱构件 ${cover.member.id} 与另一根构件重叠覆盖（同一段边会被重复导荷）`,
      )
    }
    covered = Math.max(covered, cover.end)
  }
  if (covered < 1 - tTolerance) {
    const gapStart = pointOnEdge(edge, covered)
    return fail(`从 ${formatPoint(gapStart)} 到 ${formatPoint(edge.end)} 没有梁 / 柱构件覆盖`)
  }
  return covers
}

/** 点在线段上的投影参数（0 = start，1 = end）；不在容差内返回 `undefined`。 */
function projectOnEdge(
  point: Point3,
  edge: FaceEdge,
  axis: readonly [number, number, number],
  tolerance: number,
  tTolerance: number,
): number | undefined {
  const delta = subtract3(point, edge.start)
  const along = dot3(delta, axis)
  const perpendicular = Math.hypot(
    delta[0] - along * axis[0],
    delta[1] - along * axis[1],
    delta[2] - along * axis[2],
  )
  if (perpendicular > tolerance) return undefined
  const t = along / edge.length
  if (t < -tTolerance || t > 1 + tTolerance) return undefined
  return t
}

/** 边上参数 `t` 处的点。 */
function pointOnEdge(edge: FaceEdge, t: number): Point3 {
  const clamped = Math.max(0, Math.min(1, t))
  return [
    edge.start[0] + (edge.end[0] - edge.start[0]) * clamped,
    edge.start[1] + (edge.end[1] - edge.start[1]) * clamped,
    edge.start[2] + (edge.end[2] - edge.start[2]) * clamped,
  ]
}

/** 杆件轴线单位向量（构件已通过 `assertPoints`，这里只防一手）。 */
function memberAxis(member: StructMember): [number, number, number] {
  const memberPoints = memberPointsOrThrow(member)
  const first = memberPoints[0]
  const last = memberPoints[memberPoints.length - 1]
  if (first === undefined || last === undefined) {
    throw new Error(
      `派生内部不一致：导荷目标构件 ${member.id} 没有控制点；请报告这个缺陷。`,
    )
  }
  return unitVector(first, last)
}

/** 构件 i 端 → j 端的几何长度（米）。 */
function memberLengthOf(member: StructMember): number {
  const memberPoints = memberPointsOrThrow(member)
  const first = memberPoints[0]
  const last = memberPoints[memberPoints.length - 1]
  if (first === undefined || last === undefined) {
    throw new Error(
      `派生内部不一致：导荷目标构件 ${member.id} 没有控制点；请报告这个缺陷。`,
    )
  }
  return Math.hypot(last[0] - first[0], last[1] - first[1], last[2] - first[2])
}

/**
 * 一条边上的线荷载图式（沿边参数 `t ∈ [0,1]`）。
 *
 * `peak` 是**峰值集度**（N/m，带符号：向下为负）。对矩形板 `a = 短边`、
 * `b = 长边`，45° 屈服线的峰值恒为 `p·a/2`：
 *
 *  - **单向板**（`b/a ≥ 2`）：两条长边均布 `peak = p·a/2`，短边为 0；
 *  - **双向板**（`b/a < 2`）长边：`0 → peak`（前 `a/2`）、`peak`（中间）、
 *    `peak → 0`（后 `a/2`）；
 *  - **双向板**短边：全长三角形 `0 → peak → 0`（跨中峰值 `p·a/2`）。
 *
 * 这些图式的积分与"等效均布"逐边相等（合力守恒），但梁跨内弯矩不同：
 * 三角 / 梯形荷载的跨中弯矩比等效均布**大**（本例正方形板大 33%），
 * 按均布算会偏不安全。JSDoc 见 {@link appendLoadOnlySurfaceLoad}。
 */
function edgeLoadProfile(
  edgeIndex: number,
  a: number,
  b: number,
  shortEdges: readonly number[],
  longEdges: readonly number[],
  peak: number,
  allowOneWay: boolean,
): EdgeLoadProfile | undefined {
  if (allowOneWay && b >= 2 * a) {
    // 单向板：荷载只走两条长边，沿全长均布。
    return longEdges.includes(edgeIndex) ? { ats: [0, 1], values: [peak, peak] } : undefined
  }
  if (longEdges.includes(edgeIndex)) {
    const t1 = a / (2 * b)
    const t2 = 1 - a / (2 * b)
    // 正方形（b == a）时 t1 == t2：梯形退化成三角形。留一个 0 长度中间段
    // 会在切分时产生重复折点、进而派生零长度单元，所以这里直接去掉。
    return t1 < t2
      ? { ats: [0, t1, t2, 1], values: [0, peak, peak, 0] }
      : { ats: [0, t1, 1], values: [0, peak, 0] }
  }
  // 双向板短边：单个三角形，跨中峰值 p·a/2（不是 p·a/4——那是平均集度）。
  return { ats: [0, 0.5, 1], values: [0, peak, 0] }
}

/** 四条边的图式；`undefined` = 该边不承担荷载（单向板的短边）。 */
function faceEdgeProfiles(
  edges: readonly [FaceEdge, FaceEdge, FaceEdge, FaceEdge],
  a: number,
  b: number,
  shortEdges: readonly number[],
  longEdges: readonly number[],
  peak: number,
  allowOneWay: boolean,
): readonly (EdgeLoadProfile | undefined)[] {
  return edges.map((_, index) =>
    edgeLoadProfile(index, a, b, shortEdges, longEdges, peak, allowOneWay),
  )
}

/** 线性分段图式在边参数 `t` 处的集度（端点外取端值，不假想外推）。 */
function profileIntensityAt(profile: EdgeLoadProfile, t: number): number {
  const { ats, values } = profile
  const firstAt = ats[0]
  const firstValue = values[0]
  if (firstAt === undefined || firstValue === undefined) {
    throw new Error('派生内部不一致：虚面导荷图式为空；请报告这个缺陷。')
  }
  if (t <= firstAt) return firstValue
  const lastIndex = ats.length - 1
  const lastAt = ats[lastIndex]
  const lastValue = values[lastIndex]
  if (lastAt === undefined || lastValue === undefined) {
    throw new Error('派生内部不一致：虚面导荷图式为空洞；请报告这个缺陷。')
  }
  if (t >= lastAt) return lastValue
  for (let index = 1; index <= lastIndex; index += 1) {
    const upperAt = ats[index]
    const upperValue = values[index]
    const lowerAt = ats[index - 1]
    const lowerValue = values[index - 1]
    if (
      upperAt === undefined ||
      upperValue === undefined ||
      lowerAt === undefined ||
      lowerValue === undefined
    ) {
      continue
    }
    if (t > upperAt) continue
    const span = upperAt - lowerAt
    if (span <= 0) return upperValue
    return lowerValue + ((upperValue - lowerValue) * (t - lowerAt)) / span
  }
  return lastValue
}

/** 图式沿整条边（参数 0→1）的积分 = 单位长度上的合力 / 边长。 */
function profileIntegral(profile: EdgeLoadProfile): number {
  let total = 0
  for (let index = 1; index < profile.ats.length; index += 1) {
    const lowerAt = profile.ats[index - 1]
    const upperAt = profile.ats[index]
    const lowerValue = profile.values[index - 1]
    const upperValue = profile.values[index]
    if (
      lowerAt === undefined ||
      upperAt === undefined ||
      lowerValue === undefined ||
      upperValue === undefined
    ) {
      continue
    }
    total += ((lowerValue + upperValue) / 2) * (upperAt - lowerAt)
  }
  return total
}

/** 图式沿边参数的一阶矩 `∫ t·w(t) dt`（边端集中力折算用）。 */
function profileFirstMoment(profile: EdgeLoadProfile): number {
  let total = 0
  for (let index = 1; index < profile.ats.length; index += 1) {
    const lowerAt = profile.ats[index - 1]
    const upperAt = profile.ats[index]
    const lowerValue = profile.values[index - 1]
    const upperValue = profile.values[index]
    if (
      lowerAt === undefined ||
      upperAt === undefined ||
      lowerValue === undefined ||
      upperValue === undefined
    ) {
      continue
    }
    const middleAt = (lowerAt + upperAt) / 2
    const middleValue = (lowerValue + upperValue) / 2
    total +=
      ((upperAt - lowerAt) / 6) *
      (lowerAt * lowerValue + 4 * middleAt * middleValue + upperAt * upperValue)
  }
  return total
}

function profileHasLoad(profile: EdgeLoadProfile): boolean {
  return profile.values.some((value) => value !== 0)
}

type TransferPoint2 = readonly [number, number]

/** 由一组 (t, 集度) 采样构造分段线性图式；全零返回 `undefined`。 */
function transferProfileFromSamples(
  samples: readonly { readonly t: number; readonly value: number }[],
): EdgeLoadProfile | undefined {
  const cleaned = samples
    .filter((sample) => Number.isFinite(sample.t) && Number.isFinite(sample.value))
    .map((sample) => ({ t: Math.max(0, Math.min(1, sample.t)), value: sample.value }))
    .sort((left, right) => left.t - right.t)
  if (cleaned.length === 0) return undefined
  const ats: number[] = []
  const values: number[] = []
  for (const sample of cleaned) {
    const lastAt = ats[ats.length - 1]
    if (lastAt !== undefined && Math.abs(sample.t - lastAt) <= 1e-12) {
      const lastIndex = values.length - 1
      const lastValue = values[lastIndex]
      if (lastValue !== undefined) values[lastIndex] = (lastValue + sample.value) / 2
      continue
    }
    ats.push(sample.t)
    values.push(sample.value)
  }
  const firstAt = ats[0]
  const lastAt = ats[ats.length - 1]
  if (firstAt === undefined || lastAt === undefined) return undefined
  if (firstAt > 1e-12) {
    ats.unshift(0)
    values.unshift(0)
  }
  if (lastAt < 1 - 1e-12) {
    ats.push(1)
    values.push(0)
  }
  if (!values.some((value) => value !== 0)) return undefined
  return { ats, values }
}

function transferCross(a: TransferPoint2, b: TransferPoint2): number {
  return a[0] * b[1] - a[1] * b[0]
}

function transferDot(a: TransferPoint2, b: TransferPoint2): number {
  return a[0] * b[0] + a[1] * b[1]
}

function transferArea2(points: readonly TransferPoint2[]): number {
  let doubleArea = 0
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index]
    const next = points[(index + 1) % points.length]
    if (point === undefined || next === undefined) continue
    doubleArea += transferCross(point, next)
  }
  return doubleArea / 2
}

function transferCorners2d(
  corners: SurfaceCornerSet,
  frame: { readonly u: Point3; readonly v: Point3 },
): readonly TransferPoint2[] {
  const origin = corners[0]
  if (origin === undefined) return []
  return corners.map((point) => {
    const delta = subtract3(point, origin)
    return [dot3(delta, frame.u), dot3(delta, frame.v)] as const
  })
}

/** 凸多边形各边的单位内法向（按有向面积判定内外，不依赖角点绕向）。 */
function transferInwardNormals(points: readonly TransferPoint2[]): readonly TransferPoint2[] {
  const orientation = Math.sign(transferArea2(points)) || 1
  const result: TransferPoint2[] = []
  for (let index = 0; index < points.length; index += 1) {
    const start = points[index]
    const end = points[(index + 1) % points.length]
    if (start === undefined || end === undefined) continue
    const dx = end[0] - start[0]
    const dy = end[1] - start[1]
    const length = Math.hypot(dx, dy)
    if (length === 0) result.push([0, 0])
    else result.push([(-dy / length) * orientation, (dx / length) * orientation])
  }
  return result
}

/** 用半平面 `a·x + b·y + c ≤ 0` 裁剪凸多边形（Sutherland–Hodgman）。 */
function clipTransferPolygon(
  points: readonly TransferPoint2[],
  a: number,
  b: number,
  c: number,
): TransferPoint2[] {
  const result: TransferPoint2[] = []
  const valueAt = (point: TransferPoint2): number => a * point[0] + b * point[1] + c
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const previous = points[(index + points.length - 1) % points.length]
    if (current === undefined || previous === undefined) continue
    const currentValue = valueAt(current)
    const previousValue = valueAt(previous)
    const currentInside = currentValue <= 1e-12
    const previousInside = previousValue <= 1e-12
    if (currentInside !== previousInside) {
      const denominator = previousValue - currentValue
      if (Math.abs(denominator) > 1e-18) {
        const fraction = previousValue / denominator
        result.push([
          previous[0] + (current[0] - previous[0]) * fraction,
          previous[1] + (current[1] - previous[1]) * fraction,
        ])
      }
    }
    if (currentInside) result.push(current)
  }
  return result
}

/** 从边上的点沿内法向射线离开凸 cell 的距离；离开时返回 0。 */
function transferRayExit(
  point: TransferPoint2,
  normal: TransferPoint2,
  cell: readonly TransferPoint2[],
): number {
  let best = Number.POSITIVE_INFINITY
  for (let index = 0; index < cell.length; index += 1) {
    const a = cell[index]
    const b = cell[(index + 1) % cell.length]
    if (a === undefined || b === undefined) continue
    const edge: TransferPoint2 = [b[0] - a[0], b[1] - a[1]]
    const denominator = transferCross(normal, edge)
    if (Math.abs(denominator) <= 1e-15) continue
    const fromPoint: TransferPoint2 = [a[0] - point[0], a[1] - point[1]]
    const s = transferCross(fromPoint, edge) / denominator
    const toPoint: TransferPoint2 = [point[0] - a[0], point[1] - a[1]]
    const u = transferCross(toPoint, normal) / transferCross(edge, normal)
    if (s > 1e-12 && u >= -1e-9 && u <= 1 + 1e-9 && s < best) best = s
  }
  return Number.isFinite(best) ? best : 0
}

/**
 * 一个凸 cell 对应的边线荷载图式：边上线荷载 = q × 法向从边到 cell 边界的距离。
 *
 * 矩形 45° 屈服线、三角形形心划分都用这个几何事实。断点取 cell 各顶点在边上的
 * 正交投影；法向射线与 cell 边界的交点只在穿过顶点时换边，所以这些断点之间
 * 距离严格线性。
 */
function transferProfileFromCell(
  edge: FaceEdge,
  edgeStart: TransferPoint2,
  edgeEnd: TransferPoint2,
  inward: TransferPoint2,
  cell: readonly TransferPoint2[],
  scale: number,
): EdgeLoadProfile | undefined {
  const dx = edgeEnd[0] - edgeStart[0]
  const dy = edgeEnd[1] - edgeStart[1]
  const length = Math.hypot(dx, dy)
  if (!(length > 0) || cell.length < 3) return undefined
  const unit: TransferPoint2 = [dx / length, dy / length]
  const samples: { t: number; value: number }[] = [
    { t: 0, value: 0 },
    { t: 1, value: 0 },
  ]
  for (const vertex of cell) {
    const t = transferDot([vertex[0] - edgeStart[0], vertex[1] - edgeStart[1]], unit) / length
    if (t > 1e-12 && t < 1 - 1e-12) {
      const point: TransferPoint2 = [
        edgeStart[0] + dx * t,
        edgeStart[1] + dy * t,
      ]
      samples.push({ t, value: transferRayExit(point, inward, cell) * scale })
    }
  }
  // 边端（t=0/1）的宽度按同样射线取值；两个端点的值通常为 0，但直角三角形
  // 的直角边等情形可能非零，不能只按“端点=0”处理。
  for (const t of [0, 1]) {
    const point: TransferPoint2 = [edgeStart[0] + dx * t, edgeStart[1] + dy * t]
    const sample = samples.find((candidate) => candidate.t === t)
    if (sample !== undefined) sample.value = transferRayExit(point, inward, cell) * scale
  }
  return transferProfileFromSamples(samples)
}

/** 沿面积局部 1 轴的单向条带分配（SAP One-Way）：条带两端各承担一半。 */
function oneWayTransferProfiles(
  corners: SurfaceCornerSet,
  frame: { readonly u: Point3; readonly v: Point3 },
  scale: number,
): readonly (EdgeLoadProfile | undefined)[] {
  const edges = polygonEdges(corners)
  const points = transferCorners2d(corners, frame)
  if (points.length < 3) return edges.map(() => undefined)
  const tolerance = 1e-12
  const ifaces = edges.length
  const profiles: (EdgeLoadProfile | undefined)[] = []
  for (let edgeIndex = 0; edgeIndex < ifaces; edgeIndex += 1) {
    const edge = edges[edgeIndex]
    if (edge === undefined) {
      profiles.push(undefined)
      continue
    }
    const edgeStart = points[edgeIndex]
    const edgeEnd = points[(edgeIndex + 1) % points.length]
    if (edgeStart === undefined || edgeEnd === undefined) {
      profiles.push(undefined)
      continue
    }
    const dy = edgeEnd[1] - edgeStart[1]
    if (Math.abs(dy) <= 1e-12 || !(edge.length > 0)) {
      profiles.push(undefined)
      continue
    }
    const yMin = Math.min(edgeStart[1], edgeEnd[1])
    const yMax = Math.max(edgeStart[1], edgeEnd[1])
    const ts = new Set<number>([0, 1])
    for (const point of points) {
      if (point[1] < yMin - tolerance || point[1] > yMax + tolerance) continue
      const t = (point[1] - edgeStart[1]) / dy
      if (t > 0 && t < 1) ts.add(t)
    }
    const samples: { t: number; value: number }[] = []
    for (const t of [...ts].sort((left, right) => left - right)) {
      const y = edgeStart[1] + dy * t
      const intersections: number[] = []
      for (let otherIndex = 0; otherIndex < points.length; otherIndex += 1) {
        const otherStart = points[otherIndex]
        const otherEnd = points[(otherIndex + 1) % points.length]
        if (otherStart === undefined || otherEnd === undefined) continue
        const otherDy = otherEnd[1] - otherStart[1]
        if (Math.abs(otherDy) <= 1e-12) {
          if (Math.abs(y - otherStart[1]) <= tolerance) {
            intersections.push(otherStart[0], otherEnd[0])
          }
          continue
        }
        const otherMin = Math.min(otherStart[1], otherEnd[1])
        const otherMax = Math.max(otherStart[1], otherEnd[1])
        if (y < otherMin - tolerance || y > otherMax + tolerance) continue
        intersections.push(
          otherStart[0] +
            ((otherEnd[0] - otherStart[0]) * (y - otherStart[1])) / otherDy,
        )
      }
      const stripWidth =
        intersections.length >= 2
          ? Math.max(...intersections) - Math.min(...intersections)
          : 0
      const absDyDs = Math.abs(dy) / edge.length
      samples.push({ t, value: 0.5 * stripWidth * absDyDs * scale })
    }
    profiles.push(transferProfileFromSamples(samples))
  }
  return profiles
}

/**
 * 双向分配：三角形按形心-顶点划分（SAP 公开实验规则），四边形按“最近边 /
 * 角平分线”划分（矩形退化为 45° 屈服线）。
 */
function twoWayTransferProfiles(
  corners: SurfaceCornerSet,
  frame: { readonly u: Point3; readonly v: Point3 },
  scale: number,
): readonly (EdgeLoadProfile | undefined)[] {
  const edges = polygonEdges(corners)
  const points = transferCorners2d(corners, frame)
  if (points.length < 3) return edges.map(() => undefined)
  const normals = transferInwardNormals(points)
  const centroid: TransferPoint2 = [
    points.reduce((sum, point) => sum + point[0], 0) / points.length,
    points.reduce((sum, point) => sum + point[1], 0) / points.length,
  ]
  const profiles: (EdgeLoadProfile | undefined)[] = []
  for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
    const edge = edges[edgeIndex]
    const edgeStart = points[edgeIndex]
    const edgeEnd = points[(edgeIndex + 1) % points.length]
    const inward = normals[edgeIndex]
    if (
      edge === undefined ||
      edgeStart === undefined ||
      edgeEnd === undefined ||
      inward === undefined
    ) {
      profiles.push(undefined)
      continue
    }
    if (points.length === 3) {
      // SAP 三角形双向：形心将三角形分为三个等面积子三角形（各 A/3）。
      // 当钝角三角形形心在某条短边上的投影 t_G 越出 [0, 1] 时，正交射线裁剪会截断
      // 悬出面积导致合力不守恒（ADR-0079 A-19）；此时将三角形图式峰值连续贴到近端
      // (t=0 或 t=1)，保持非负线性分布、面积严格等于 L·h_G/2 = A/3 且在端点处连续。
      const dx = edgeEnd[0] - edgeStart[0]
      const dy = edgeEnd[1] - edgeStart[1]
      const length = Math.hypot(dx, dy)
      if (!(length > 0)) {
        profiles.push(undefined)
        continue
      }
      const rx = centroid[0] - edgeStart[0]
      const ry = centroid[1] - edgeStart[1]
      const height = rx * inward[0] + ry * inward[1]
      if (!(height > 1e-12)) {
        profiles.push(undefined)
        continue
      }
      const tCentroid = (rx * dx + ry * dy) / (length * length)
      const peak = height * scale
      if (tCentroid <= 1e-12) {
        profiles.push(
          transferProfileFromSamples([
            { t: 0, value: peak },
            { t: 1, value: 0 },
          ]),
        )
      } else if (tCentroid >= 1 - 1e-12) {
        profiles.push(
          transferProfileFromSamples([
            { t: 0, value: 0 },
            { t: 1, value: peak },
          ]),
        )
      } else {
        profiles.push(
          transferProfileFromSamples([
            { t: 0, value: 0 },
            { t: tCentroid, value: peak },
            { t: 1, value: 0 },
          ]),
        )
      }
      continue
    }
    let clipped: TransferPoint2[] = points.map((point) => [point[0], point[1]] as const)
    const nE = inward
    const startE = edgeStart
    for (let otherIndex = 0; otherIndex < points.length; otherIndex += 1) {
      if (otherIndex === edgeIndex) continue
      const otherStart = points[otherIndex]
      const nF = normals[otherIndex]
      if (otherStart === undefined || nF === undefined) continue
      // d_e(p) = nE·(p−startE), d_f(p) = nF·(p−startF)；d_e−d_f ≤ 0
      const a = nE[0] - nF[0]
      const b = nE[1] - nF[1]
      const c = -nE[0] * startE[0] - nE[1] * startE[1] + nF[0] * otherStart[0] + nF[1] * otherStart[1]
      clipped = clipTransferPolygon(clipped, a, b, c)
      if (clipped.length === 0) break
    }
    profiles.push(transferProfileFromCell(edge, edgeStart, edgeEnd, inward, clipped, scale))
  }
  return profiles
}

interface SurfaceTransferProfilesResult {
  readonly profiles: readonly (EdgeLoadProfile | undefined)[]
  readonly edges: readonly FaceEdge[]
  readonly area: number
  readonly legacyRectangle: boolean
  readonly frame: { readonly u: Point3; readonly v: Point3; readonly w: Point3 }
}

/**
 * 面荷载导荷的边线图式（集度已乘 `scale = q × 系数`，N/m）。
 *
 * - `auto` / `two-way` + 矩形：沿用旧文档的矩形 45° 图式（保持既有结果逐位不变）；
 * - `auto` + 矩形 + b/a ≥ 2：沿用旧的自动单向结果（显式 `two-way` 不自动切单向）；
 * - `auto` + 非矩形 / 三角形：双向；
 * - `one-way`：沿面积局部 1 轴的条带法；
 * - `two-way`：三角形形心划分、四边形最近边划分。
 */
function surfaceTransferProfiles(
  member: StructMember,
  corners: SurfaceCornerSet,
  distribution: ResolvedSurfaceDistribution,
  tolerance: number,
  scale: number,
): SurfaceTransferProfilesResult {
  const edges = polygonEdges(corners)
  const frame = surfaceFrameFromCorners(corners, member.id)
  let profiles: readonly (EdgeLoadProfile | undefined)[]
  let legacyRectangle = false
  if (distribution !== 'one-way' && corners.length === 4) {
    const metrics = rectangleMetrics(edges, tolerance)
    if (metrics !== undefined) {
      legacyRectangle = true
      const quad = faceEdges(corners as readonly [Point3, Point3, Point3, Point3])
      const peak = (scale * metrics.a) / 2
      profiles = faceEdgeProfiles(
        quad,
        metrics.a,
        metrics.b,
        metrics.shortEdges,
        metrics.longEdges,
        peak,
        distribution === 'auto',
      )
    } else {
      profiles = twoWayTransferProfiles(corners, frame, scale)
    }
  } else if (distribution === 'one-way') {
    profiles = oneWayTransferProfiles(corners, frame, scale)
  } else {
    profiles = twoWayTransferProfiles(corners, frame, scale)
  }
  const points = transferCorners2d(corners, frame)
  const area = Math.abs(transferArea2(points))
  const total = profiles.reduce(
    (sum, profile, index) =>
      sum +
      (profile === undefined ? 0 : profileIntegral(profile) * (edges[index]?.length ?? 0)),
    0,
  )
  const expected = scale * area
  const allowed = Math.max(1, Math.abs(expected)) * 1e-9
  if (!Number.isFinite(total) || !Number.isFinite(expected) || Math.abs(total - expected) > allowed) {
    throw new Error(
      `surface-transfer-distribution-invariant: 构件 ${member.id}（${member.kind}）的导荷合力 ` +
        `${formatNumber(total)} N 与 q·A=${formatNumber(expected)} N 不符` +
        `（A=${formatNumber(area)} m²，q=${formatNumber(scale)} N/m²）；` +
        '这是通用导荷的分配公式缺陷，请报告。',
    )
  }
  return { profiles, edges, area, legacyRectangle, frame }
}

/**
 * 把两根构件的切点参数表合并成一张有序、去重的表。
 *
 * `base`（变截面桩号）**优先**：与桩号落在结点容差内的导荷折点会被丢掉，
 * 不能让一个浮点折点把桩号挤歪——桩号决定分段截面，偏一点不影响荷载，
 * 但偏一点会让"桩号处的截面"落到相邻段上。
 */
function mergeRatios(
  base: readonly number[],
  extra: readonly number[],
  tolerance: number,
): number[] {
  const result = [...base]
  for (const value of extra) {
    if (result.some((existing) => Math.abs(existing - value) <= tolerance)) continue
    result.push(value)
  }
  return result.sort((left, right) => left - right)
}

/**
 * 面荷载到框架导荷的**切分计划**：在派生单元之前，算出每根承重构件要沿杆长
 * 切在哪些参数位置（屈服线 / 形心划分 / 单向条带的折点）。
 *
 * 为什么必须提前：单元 id、结点 id 与 `memberToElements` 都在派生时一次性定下，
 * 而"切在哪里"只取决于面的几何与分配方式（与荷载集度、工况无关）。先在文档层把折点收集
 * 齐，再派生单元，才能让每个单元都完整落在一段线性分布之内；否则只能在导荷时
 * 把折线摊平到已有单元上——那正是"等效均布"的近似。
 *
 * 输入必须是**文档层**的荷载工况 / 样式：此时还没有单元，不能复用
 * `appendSurfaceTransfer`。顶层工况与施工阶段 `spec.stages[].loads` 都扫描
 * ——只在阶段里引用的样式也必须参与切分，否则阶段里的双向板会静默丢载。
 * 遍历刻意宽容（缺字段就跳过）：任何畸形输入都会
 * 由正式派生 / 校验显式报错；这里抢着报错会改变既有错误的先后顺序。
 *
 * ## 叠加与上限
 *
 * 同一根梁被多个面加载时，各面的折点取**并集**（该梁要在所有折点处切开，
 * 每段才能在各方图式里都是线性的）。折点两两靠得太近会产生零长度单元，
 * 因此按结点容差折成参数容差去重。段数超过
 * {@link LOAD_ONLY_MAX_SEGMENTS_PER_MEMBER} 显式失败——段数失控会把
 * "能不能算"退化成结点 / 单元爆炸，静默少切则会让荷载图式失真。
 */
function planLoadOnlySplits(
  loadCases: readonly DocumentLoadCase[],
  patterns: readonly (LoadPattern | LoadPatternV7)[],
  members: ReadonlyMap<number, StructMember>,
  tolerance: number,
  coverIndex: FrameCoverIndexProvider,
): ReadonlyMap<number, readonly number[]> {
  // v4 按样式名引用：先建 name → pattern（重名由文档校验报，首个生效与 indexPatterns 一致）。
  const patternByName = new Map<string, LoadPattern | LoadPatternV7>()
  for (const pattern of patterns) {
    if (!isRecord(pattern)) continue
    const name: unknown = pattern['name']
    if (typeof name !== 'string' || patternByName.has(name)) continue
    patternByName.set(name, pattern)
  }
  /** 构件 id → 折点参数（收集阶段未排序、未去重）。 */
  const collected = new Map<number, number[]>()
  /** 面构件 id → 角点（只对真正被面荷载引用的面算）。 */
  const cornerCache = new Map<number, SurfaceCornerSet>()
  /**
   * 同一 (虚面, 分配模式) 的切分几何只算一次。
   *
   * `surfaceTransferProfiles` 的折点参数与 `profileHasLoad` 只由虚面几何和分配
   * 模式决定，与荷载集度、样式系数、工况无关；同一虚面被多个工况 / 多条引用
   * 反复命中时，重复计算只会让派生耗时随工况数线性增长。按模式分开缓存：
   * `auto`（矩形 b/a≥2 会退化为单向）与显式 `one-way` / `two-way` 的折点
   * 可能不同，不能合并成“每个虚面一次”。
   */
  const plannedModes = new Map<number, Set<ResolvedSurfaceDistribution>>()
  /**
   * 覆盖梁只取决于虚面与边的几何，与分配模式无关；按 面 id + 边下标 缓存。
   *
   * 只缓存**成功**的结果：缺口 / 重叠仍按原有“第一次遇到该边检查时抛错”的
   * 顺序显式失败，消息里的 `label` 仍是首次触发这条边检查的面荷载。
   */
  const coverCache = new Map<number, Map<number, readonly EdgeCover[]>>()

  /** 顶层工况 + 施工阶段步骤的样式引用；阶段里引用、顶层不引用的样式也参与切分。 */
  const refSources: { readonly refs: unknown; readonly caseName: unknown }[] = []
  for (const loadCase of loadCases) {
    if (!isRecord(loadCase)) continue
    refSources.push({ refs: loadCase['loads'], caseName: loadCase['name'] })
    if (loadCase['type'] === 'staged-construction') {
      const spec: unknown = loadCase['spec']
      if (isRecord(spec)) {
        const stages: unknown = spec['stages']
        if (Array.isArray(stages)) {
          for (const stage of stages) {
            if (!isRecord(stage)) continue
            refSources.push({ refs: stage['loads'], caseName: loadCase['name'] })
          }
        }
      }
    }
  }

  for (const source of refSources) {
    if (!Array.isArray(source.refs)) continue
    for (const ref of source.refs) {
      if (!isRecord(ref)) continue
      const patternName: unknown = ref['pattern']
      if (typeof patternName !== 'string') continue
      const pattern = patternByName.get(patternName)
      if (pattern === undefined) continue
      const loads: unknown = pattern.loads
      if (!Array.isArray(loads)) continue
      for (const load of loads) {
        if (!isRecord(load)) continue
        if (load['kind'] !== 'surface') continue
        const memberId: unknown = load['member']
        if (typeof memberId !== 'number') continue
        const face = members.get(memberId)
        if (face === undefined || !isSurfaceKind(face.kind)) continue
        const label =
          `荷载工况 ${describeValue(source.caseName)} 在面构件 ${memberId} 上的面荷载`
        const settings = resolveSurfaceTransfer(face, load as unknown as SurfaceLoad, label)
        // U2F 节点等效导荷不切分周边梁，也不产生屈服线折点（ADR-0098）。
        if (settings.target !== 'frames' || settings.method === 'u2f') continue
        // `one-way` 不整类跳过：矩形确实只有 [0,1]，但三角形 / 非矩形四边形的
        // 角点投影会产生内部折点（见 oneWayTransferProfiles）。analysis 分支
        // 950fd90f 已把 one-way 按真实几何纳入 `doubleDirectionLoadOnlySplitMembers`
        // （该分支合并后两侧口径闭环）；**非矩形 two-way** 的校验器与派生比较
        // 仍是已知残留，由后续任务处理，不在本分支口径内。
        const distribution = settings.distribution ?? 'auto'
        let modes = plannedModes.get(memberId)
        if (modes === undefined) {
          modes = new Set()
          plannedModes.set(memberId, modes)
        }
        if (modes.has(distribution)) {
          geometryCounts.planProfileCacheHits += 1
          continue
        }
        modes.add(distribution)
        let corners = cornerCache.get(memberId)
        if (corners === undefined) {
          corners = transferCorners(face, tolerance)
          cornerCache.set(memberId, corners)
        }
        geometryCounts.planProfileComputations += 1
        const { profiles, edges } = surfaceTransferProfiles(
          face,
          corners,
          distribution,
          tolerance,
          1,
        )
        for (const [index, profile] of profiles.entries()) {
          if (profile === undefined || !profileHasLoad(profile)) continue
          const edge = edges[index]
          if (edge === undefined) continue
          // 与正式导荷用**同一套覆盖判定**：候选集合只看"是不是 load-only 虚面"
          // （梁 / 柱都会派生单元），这样计划切分与实际加载看到同一组覆盖段。
          let faceCovers = coverCache.get(memberId)
          let covers = faceCovers?.get(index)
          if (covers === undefined) {
            geometryCounts.planCoverComputations += 1
            covers = coveringMembersOnEdge(
              edge,
              coverIndex(),
              (candidate) => !isLoadOnlyMember(candidate),
              face,
              tolerance,
              label,
              true,
            )
            if (faceCovers === undefined) {
              faceCovers = new Map()
              coverCache.set(memberId, faceCovers)
            }
            geometryCounts.planCoverCacheWrites += 1
            faceCovers.set(index, covers)
          } else {
            geometryCounts.planCoverCacheHits += 1
          }
          for (const cover of covers) {
            const span = cover.to - cover.from
            if (span === 0) continue
            const coveredLength = edge.length * Math.abs(span)
            const tTolerance = tolerance / coveredLength
            for (const t of profile.ats.slice(1, -1)) {
              const u = (t - cover.from) / span
              // 与端点（或彼此）落在结点容差内的折点会合并成同一个结点：
              // 提前丢弃，避免派生阶段出现零长度单元。
              if (u <= tTolerance || u >= 1 - tTolerance) continue
              const list = collected.get(cover.member.id) ?? []
              list.push(u)
              collected.set(cover.member.id, list)
            }
          }
        }
      }
    }
  }

  const points = new Map<number, readonly number[]>()
  for (const [memberId, raw] of collected) {
    const member = members.get(memberId)
    if (member === undefined) continue
    const tTolerance = tolerance / memberLengthOf(member)
    raw.sort((left, right) => left - right)
    const deduped: number[] = []
    for (const u of raw) {
      const previous = deduped[deduped.length - 1]
      if (previous !== undefined && u - previous <= tTolerance) continue
      deduped.push(u)
    }
    const segments = deduped.length + 1
    if (segments > LOAD_ONLY_MAX_SEGMENTS_PER_MEMBER) {
      throw new Error(
        `load-only-split-too-many-segments: 构件 ${memberId}（${member.kind}）被虚面导荷切成 ` +
          `${String(segments)} 段，超过上限 ${String(LOAD_ONLY_MAX_SEGMENTS_PER_MEMBER)} 段` +
          `（切点参数 ${deduped.map((u) => formatNumber(u)).join('、')}）；` +
          '共边的多块虚面（例如同一根柱被多块墙共用）会在同一构件上叠加各自的折点，' +
          '段数随虚面数量线性增长。段数失控会把"能不能算"退化成结点 / 单元爆炸。' +
          '请把该构件在虚面角点处拆成多根短构件，或减少共边的虚面数量。',
      )
    }
    points.set(memberId, deduped)
  }
  return points
}

/** 面荷载方向 → 全局单位力向量（到框架 / 角点和到壳共用同一方向语义）。 */
function surfaceLoadDirection(
  load: SurfaceLoad,
  corners: SurfaceCornerSet,
  member: StructMember,
  frame: { readonly u: Point3; readonly v: Point3; readonly w: Point3 },
): Point3 {
  const direction: unknown = load.direction
  switch (direction) {
    case 'global-X':
      return [1, 0, 0]
    case 'global-Y':
      return [0, 1, 0]
    case 'global-Z':
      return [0, 0, 1]
    case 'gravity':
      return [GRAVITY_VECTOR[0], GRAVITY_VECTOR[1], GRAVITY_VECTOR[2]]
    case 'local-u':
      return [frame.u[0], frame.u[1], frame.u[2]]
    case 'local-v':
      return [frame.v[0], frame.v[1], frame.v[2]]
    case 'local-w':
      // 四角面保留旧的 Newell 法向计算，确保既有局部法向荷载结果不变。
      return corners.length === 4
        ? faceUnitNormal(corners as readonly [Point3, Point3, Point3, Point3], member.id)
        : [frame.w[0], frame.w[1], frame.w[2]]
    default:
      throw new Error(
        `surface-load-direction-unknown: 构件 ${member.id} 的面荷载方向 ${describeValue(direction)} 不被识别；` +
          `可用值：${LOAD_DIRECTIONS.join(' / ')}。`,
      )
  }
}

/**
 * 到角点的面积一致节点荷载权重：三角形面积等分，四边形按双线性形函数积分。
 *
 * 与 `Uniform (Shell)` 的壳一致节点力同一口径；只返回三向平动力的面积权重，
 * 不产生节点力矩。矩形四角各得 A/4。
 */
function surfaceJointWeights(corners: SurfaceCornerSet, memberId: number): readonly number[] {
  const frame = surfaceFrameFromCorners(corners, memberId)
  const points = transferCorners2d(corners, frame)
  const area = Math.abs(transferArea2(points))
  if (!(area > 0) || !Number.isFinite(area)) {
    throw new Error(
      `surface-transfer-face-degenerate: 构件 ${memberId} 的面面积非法（A=${formatNumber(area)} m²）；` +
        '到角点的导荷需要非零平面面积。',
    )
  }
  if (points.length === 3) return [area / 3, area / 3, area / 3]
  if (points.length !== 4) {
    throw new Error(
      `surface-transfer-face-vertices-unsupported: 构件 ${memberId} 有 ${String(points.length)} 个角点；` +
        '到角点的导荷只支持 3 / 4 角形。',
    )
  }
  const gauss = 1 / Math.sqrt(3)
  const weights = [0, 0, 0, 0]
  for (const xi of [-gauss, gauss]) {
    for (const eta of [-gauss, gauss]) {
      const shape = [
        ((1 - xi) * (1 - eta)) / 4,
        ((1 + xi) * (1 - eta)) / 4,
        ((1 + xi) * (1 + eta)) / 4,
        ((1 - xi) * (1 + eta)) / 4,
      ]
      let dxdXi = 0
      let dxdEta = 0
      let dydXi = 0
      let dydEta = 0
      for (const [index, point] of points.entries()) {
        const dNdXi = [-1 + eta, 1 - eta, 1 + eta, -1 - eta][index]! / 4
        const dNdEta = [-1 + xi, -1 - xi, 1 + xi, 1 - xi][index]! / 4
        dxdXi += dNdXi * point[0]
        dxdEta += dNdEta * point[0]
        dydXi += dNdXi * point[1]
        dydEta += dNdEta * point[1]
      }
      const jacobian = Math.abs(dxdXi * dydEta - dxdEta * dydXi)
      for (let index = 0; index < 4; index += 1) {
        weights[index] = (weights[index] ?? 0) + (shape[index] ?? 0) * jacobian
      }
    }
  }
  if (!Number.isFinite(weights.reduce((sum, value) => sum + value, 0))) {
    throw new Error(`surface-transfer-face-degenerate: 构件 ${memberId} 的四角面形函数积分失败。`)
  }
  return weights
}

/**
 * 面荷载 → 周边框架真实折线 / 角点一致节点力（ADR-0077）。
 *
 * - `target='joints'`：只把整块面荷载按形函数一致节点力送到 3/4 个角点，
 *   只产生三向力；
 * - `target='frames'`：按 `distribution` 生成边线荷载图式（见
 *   {@link surfaceTransferProfiles}），投影到框架局部三轴，轴向进入
 *   `components[0]` / `ramp[0]`；整条边缺框架时把该边线荷载按端部静力等效折成
 *   两个角点集中力（SAP 观察到的缺边行为）；
 * - 图式断点必须与 {@link planLoadOnlySplits} 一致，由本函数按每段单元的
 *   `elementRatios` 取两端集度；两侧虚面共享一根梁时逐段代数累加。
 *
 * 矩形 `auto` / 双向沿用旧 45° 图式（保持既有结果逐位不变）；显式 `one-way`
 * 沿面积局部 1 轴；三角形双向按形心划分；任意四边形双向按最近边 / 角平分线。
 */
/** U2F 派生运行期上下文（承载节点集合惰性构建，跨面累计汇总统计，ADR-0098）。 */
interface U2fDeriveRuntime {
  readonly cornerTarget: (faceId: number, cornerIndex: number, point: Point3) => number | null
  readonly stats: {
    faceCount: number
    areaSum: number
    orphanFaceCount: number
    orphanCornerCount: number
    maxShiftDistance: number
    nonConvexFaceCount: number
  }
}

function appendSurfaceTransfer(
  load: SurfaceLoad,
  settings: ResolvedSurfaceTransfer,
  loadCaseName: string,
  patternName: string,
  factor: number,
  members: ReadonlyMap<number, StructMember>,
  memberToElements: ReadonlyMap<number, readonly number[]>,
  elementRatios: ReadonlyMap<number, readonly [number, number]>,
  memberToNodes: ReadonlyMap<number, readonly number[]>,
  frameLoads: Map<number, FrameEndLoad>,
  forces: LoadEntry[],
  corners: SurfaceCornerSet,
  tolerance: number,
  dofs: number,
  coverIndex: FrameCoverIndexProvider,
  u2fRuntime?: U2fDeriveRuntime,
): void {
  const label =
    `荷载工况 ${loadCaseName} 在面构件 ${load.member} 上的面荷载（样式 ${patternName}，` +
    `系数 ${formatNumber(factor)}）`
  const face = requireMember(members, load.member, label)

  const q: unknown = load.q
  if (typeof q !== 'number' || !Number.isFinite(q)) {
    throw new Error(
      `surface-load-magnitude-invalid: ${label} 的集度 q=${describeValue(q)} 不是有限数值；` +
        '虚面导荷同样需要 N/m² 下的有限值。',
    )
  }

  const scaled = q * factor
  if (!Number.isFinite(scaled)) {
    throw new Error(
      `load-factor-overflow: ${label} 的集度乘以样式系数后不是有限数值` +
        `（${formatNumber(q)} × ${formatNumber(factor)}）；请缩小荷载或系数。`,
    )
  }
  if (scaled === 0) {
    throw new Error(
      `surface-load-empty: ${label} 的集度 q×系数 = 0；` +
        '它不会产生任何作用，却会以一条全零荷载进入模型。' +
        '请给出非零集度，或删除该条荷载（与 line-load-empty / nodal-load-empty 同一规则）。',
    )
  }

  const frame = surfaceFrameFromCorners(corners, face.id)
  const forceDirection = surfaceLoadDirection(load, corners, face, frame)
  const nodeIds = memberToNodes.get(face.id)

  const pushForce = (node: number, vector: Point3): void => {
    if (dofs < 3) {
      throw new Error(
        `surface-transfer-dofs-unsupported: ${label} 需要把面荷载换算成三向平动节点力，` +
          `但模型每结点只有 dofs=${dofs}；请把模型自由度设为 3 或 6。`,
      )
    }
    for (let dof = 0; dof < 3; dof += 1) {
      const value = vector[dof] ?? 0
      if (value !== 0) forces.push({ node, dof, value })
    }
  }

  if (settings.method === 'u2f') {
    if (u2fRuntime === undefined) {
      throw new Error(
        `u2f-load-transfer-failed: ${label}：内部调用缺少 U2F 运行期上下文，请报告这个缺陷。`,
      )
    }
    if (dofs !== 3 && dofs !== 6) {
      throw new Error(
        `u2f-load-transfer-failed: ${label}：U2F 节点等效导荷要求每节点自由度 dofs 为 3 或 6（当前 ${dofs}）。`,
      )
    }
    const points: U2fPoint3[] = corners.map((p) => [p[0], p[1], p[2]])
    const cornerTargets: (number | null)[] = points.map((point, index) =>
      u2fRuntime.cornerTarget(face.id, index, point),
    )
    const result = computeU2fFaceLoad({
      memberId: face.id,
      points,
      q: scaled,
      direction: [forceDirection[0], forceDirection[1], forceDirection[2]],
      cornerTargets,
      dofs,
    })
    if (!result.ok) {
      throw new Error(
        `u2f-load-transfer-failed: ${label}（${result.code}）：${result.message}`,
      )
    }
    for (const entry of result.entries) {
      forces.push({ node: entry.node, dof: entry.dof, value: entry.value })
    }
    const stats = u2fRuntime.stats
    stats.faceCount += 1
    stats.areaSum += result.stats.area
    stats.orphanCornerCount += result.stats.orphanCornerCount
    if (result.stats.orphanCornerCount > 0) stats.orphanFaceCount += 1
    if (result.stats.maxShiftDistance > stats.maxShiftDistance) {
      stats.maxShiftDistance = result.stats.maxShiftDistance
    }
    if (result.stats.nonConvexWarning === true) stats.nonConvexFaceCount += 1
    return
  }

  if (settings.target === 'joints') {
    if (nodeIds === undefined || nodeIds.length !== corners.length) {
      throw new Error(
        `surface-transfer-corner-node-missing: ${label} 选择 target='joints'，但面 ${face.id} 的` +
          '角点没有全部连接到结构（部分角点是无刚度的孤立结点，已被剪除）。' +
          '到角点的导荷必须落在已有结构结点上；请给这些角点接上梁 / 柱 / 墙（或改为 target=frames）。',
      )
    }
    const weights = surfaceJointWeights(corners, face.id)
    for (const [index, weight] of weights.entries()) {
      const node = nodeIds[index]
      if (node === undefined) continue
      pushForce(node, [
        scaled * weight * forceDirection[0],
        scaled * weight * forceDirection[1],
        scaled * weight * forceDirection[2],
      ])
    }
    return
  }
  if (settings.target !== 'frames') {
    throw new Error(
      `派生内部不一致：面荷载 ${label} 的 target='${settings.target}' 不该进入框架导荷路径。`,
    )
  }

  geometryCounts.loadProfileComputations += 1
  const { profiles, edges } = surfaceTransferProfiles(
    face,
    corners,
    settings.distribution ?? 'auto',
    tolerance,
    scaled,
  )

  for (const [index, edge] of edges.entries()) {
    const profile = profiles[index]
    if (profile === undefined || !profileHasLoad(profile)) continue
    geometryCounts.loadCoverComputations += 1
    const covers = coveringMembersOnEdge(
      edge,
      coverIndex(),
      (candidate) => memberToElements.has(candidate.id),
      face,
      tolerance,
      label,
      true,
    )
    if (covers.length === 0) {
      if (nodeIds === undefined || nodeIds.length !== corners.length) {
        throw new Error(
          `surface-transfer-corner-node-missing: ${label} 的边没有框架、需要把线荷载折到角点，` +
            `但面 ${face.id} 的角点没有全部连接到结构（部分角点已被剪除）。` +
            '请给缺边的角点接上梁 / 柱，或把目标改为 target=joints 并确保角点已连接。',
        )
      }
      const startNode = nodeIds[index]
      const endNode = nodeIds[(index + 1) % corners.length]
      if (startNode === undefined || endNode === undefined) {
        throw new Error(
          `派生内部不一致：面 ${face.id} 的边 ${String(index)} 缺少角点结点；请报告这个缺陷。`,
        )
      }
      const total = profileIntegral(profile) * edge.length
      const startMoment = profileFirstMoment(profile) * edge.length * edge.length
      const endForce = startMoment / edge.length
      const startForce = total - endForce
      pushForce(startNode, [
        startForce * forceDirection[0],
        startForce * forceDirection[1],
        startForce * forceDirection[2],
      ])
      pushForce(endNode, [
        endForce * forceDirection[0],
        endForce * forceDirection[1],
        endForce * forceDirection[2],
      ])
      continue
    }
    for (const cover of covers) {
      const coveredElements = memberToElements.get(cover.member.id)
      if (coveredElements === undefined || coveredElements.length === 0) {
        throw new Error(
          `派生内部不一致：虚面 ${face.id} 的边覆盖构件 ${cover.member.id} 没有派生单元；` +
            '请报告这个缺陷。',
        )
      }
      const axis = memberAxis(cover.member)
      // ⚠️ 用**不含 beta** 的几何方向投影：杆件分布荷载沿 femrs 局部轴施加，
      // 截面绕自身轴转 beta 不改变荷载方向；用 defaultSectionFrame（已叠加 beta）
      // 会把一份全局竖向荷载分解到旋转后的轴上，静默改变荷载方向。
      const frame = geometricSectionFrame(cover.member)
      const span = cover.to - cover.from
      // 与显式 LineLoad 同一口径：线荷载按 **N/m** 施加到该构件的每一段，
      // 细分后总荷载守恒；只加到第一段会按段长比例静默缩水。
      for (const element of coveredElements) {
        const ratios = elementRatios.get(element)
        if (ratios === undefined) {
          throw new Error(
            `派生内部不一致：构件 ${cover.member.id} 的单元 ${element} 没有沿杆长的参数区间；` +
              '请报告这个缺陷。',
          )
        }
        const t1 = cover.from + span * ratios[0]
        const t2 = cover.from + span * ratios[1]
        const intensity1 = profileIntensityAt(profile, t1)
        const intensity2 = profileIntensityAt(profile, t2)
        const force1: [number, number, number] = [
          intensity1 * forceDirection[0],
          intensity1 * forceDirection[1],
          intensity1 * forceDirection[2],
        ]
        const force2: [number, number, number] = [
          intensity2 * forceDirection[0],
          intensity2 * forceDirection[1],
          intensity2 * forceDirection[2],
        ]
        const qv1 = dot3(force1, frame.v)
        const qv2 = dot3(force2, frame.v)
        const qw1 = dot3(force1, frame.w)
        const qw2 = dot3(force2, frame.w)
        const qu1 = dot3(force1, axis)
        const qu2 = dot3(force2, axis)
        const current = frameLoads.get(element) ?? {
          qu1: 0,
          qu2: 0,
          qv1: 0,
          qv2: 0,
          qw1: 0,
          qw2: 0,
        }
        const summed: FrameEndLoad = {
          qu1: current.qu1 + qu1,
          qu2: current.qu2 + qu2,
          qv1: current.qv1 + qv1,
          qv2: current.qv2 + qv2,
          qw1: current.qw1 + qw1,
          qw2: current.qw2 + qw2,
        }
        if (
          !Number.isFinite(summed.qu1) ||
          !Number.isFinite(summed.qu2) ||
          !Number.isFinite(summed.qv1) ||
          !Number.isFinite(summed.qv2) ||
          !Number.isFinite(summed.qw1) ||
          !Number.isFinite(summed.qw2)
        ) {
          throw new Error(
              `load-factor-overflow: ${label} 累加到构件 ${cover.member.id} 的线荷载不是有限数值` +
              `（累计 qx ${formatNumber(current.qu1)} / ${formatNumber(current.qu2)}、` +
              `qy ${formatNumber(current.qv1)} / ${formatNumber(current.qv2)}、` +
              `qz ${formatNumber(current.qw1)} / ${formatNumber(current.qw2)}；` +
              `本条 qx ${formatNumber(qu1)} / ${formatNumber(qu2)}、` +
              `qy ${formatNumber(qv1)} / ${formatNumber(qv2)}、` +
              `qz ${formatNumber(qw1)} / ${formatNumber(qw2)}）；请缩小荷载或系数。`,
          )
        }
        frameLoads.set(element, summed)
      }
    }
  }
}

/** 派生出的工况集合。 */
interface DerivedLoadCases {
  readonly cases: readonly AnalysisCase[]
  /** 工况名 → 贡献自重的样式说明（只含最终 gravity ≠ 0 的工况）。 */
  readonly gravityPatternsByCase: ReadonlyMap<string, readonly string[]>
  /** 荷载派生产生的信息（施加点映射变化 / 旧式结点锚点）；见 {@link DerivationInfo}。 */
  readonly infos: readonly DerivationInfo[]
  /**
   * 荷载派生产生的**非阻断警告**（当前：gravity 线荷载的轴向分量按等效端节点力
   * 施加——节点平衡一致，但杆件轴向内力分布是近似值）。
   *
   * 与 `infos` 分开：警告会经 `DerivedSummary` 下发给客户端"结果可能不是你
   * 以为的那一份"提示，而 info 只是映射变化说明。
   */
  readonly warnings: readonly DerivationWarning[]
}

/**
 * 把**解析后的荷载**与文档工况的身份（`type` / `spec` / `continuesFrom`）合成 IR 工况。
 *
 * 为什么要一个工厂函数：`AnalysisCase` 是判别联合（`type` 与 `spec` 成对），
 * 而这里把"身份"与"荷载"分开构造再合并——TS 无法跨两个变量保持相关性。
 * 断言说明：两个字段取自**同一条** `AnalysisCase`（判别联合的同一分支），
 * 合并后仍然是那一分支；不在这里做任何类型转换以外的语义改写。
 */
function withCaseIdentity(
  payload: LoadCase,
  source: AnalysisCase,
  massSource: CaseMassSource | undefined,
): AnalysisCase {
  // `nonlinearity` 的缺省是 `'geometric'`：显式写 geometric 与省略必须产出**同一份
  // IR / inputHash**（"没特别要求"与"显式抄一遍缺省值"不应产生两个哈希）。
  // 材料非线性保留（它是真实选择，决定单元类型）。
  const spec: unknown = source.spec
  const normalizedSpec =
    source.type === 'nonlinear-static' &&
    isRecord(spec) &&
    spec['nonlinearity'] === 'geometric'
      ? (() => {
          const { nonlinearity: _omitted, ...rest } = spec
          return rest
        })()
      : source.spec
  return {
    ...payload,
    type: source.type,
    spec: normalizedSpec,
    ...(source.continuesFrom === undefined ? {} : { continuesFrom: source.continuesFrom }),
    ...(massSource === undefined ? {} : { massSource }),
  } as AnalysisCase
}

/**
 * 面构件的**角点多边形**：质量源按角点均分面积质量用。
 *
 * 优先用 `corners`（真实的面结点，沿周边顺序；运行时可能多于 4 点），缺省时退回
 * `points`（≥3 点才当多边形）。两者都少于 3 点就无法定义面积，显式失败——按
 * "把两个对角点当成一条线"去算面积会得到一个看起来正常但完全错误的质量。
 */
function massSurfacePolygon(member: StructMember, label: string): readonly Point3[] {
  const rawCorners: unknown = member.corners
  const candidates: readonly unknown[] = Array.isArray(rawCorners) ? rawCorners : (member.points ?? [])
  if (!Array.isArray(candidates) || candidates.length < 3) {
    throw new Error(
      `mass-source-pattern-geometry-invalid: ${label} 的面荷载作用在构件 ${member.id}` +
        `（${member.kind}）上，但该构件只有 ${Array.isArray(candidates) ? candidates.length : 0} 个角点；` +
        '按面积均分质量至少需要 3 个角点。请给出 corners（沿周边顺序），或改用附加节点质量。',
    )
  }
  for (const [index, point] of candidates.entries()) {
    if (!isPoint3(point)) {
      throw new Error(
        `mass-source-pattern-geometry-invalid: ${label} 的面荷载作用在构件 ${member.id}` +
          `（${member.kind}）上，第 ${index + 1} 个角点不是 3 个有限数值（米）；` +
          '请先修正构件几何。',
      )
    }
  }
  // 断言说明：上面已逐点用 isPoint3 校验；这里只是把 unknown[] 收窄成 Point3[]。
  return candidates as readonly Point3[]
}

/**
 * 平面多边形面积（Newell 法向量的模 / 2），点按周边顺序给出。
 *
 * 用 Newell 而不是"固定四边形的对角线叉积"：质量源允许面有 >4 个角点，
 * 且 Newell 对任意平面多边形都给出正确面积（对角点顺序的正反不敏感，取模）。
 * 以第一个点为原点，避免大坐标相消误差。
 */
function massPolygonArea(points: readonly Point3[], label: string): number {
  const origin = points[0]
  if (origin === undefined) {
    throw new Error(`mass-source-pattern-geometry-invalid: ${label} 的面荷载没有角点。`)
  }
  let nx = 0
  let ny = 0
  let nz = 0
  for (const [index, point] of points.entries()) {
    const next = points[(index + 1) % points.length]
    if (next === undefined) continue
    const ax = point[0] - origin[0]
    const ay = point[1] - origin[1]
    const az = point[2] - origin[2]
    const bx = next[0] - origin[0]
    const by = next[1] - origin[1]
    const bz = next[2] - origin[2]
    nx += ay * bz - az * by
    ny += az * bx - ax * bz
    nz += ax * by - ay * bx
  }
  // |Newell 法向量| = 2 × 面积。
  const area = Math.hypot(nx, ny, nz) / 2
  if (!Number.isFinite(area) || area <= 0) {
    throw new Error(
      `mass-source-pattern-geometry-invalid: ${label} 的面荷载作用面面积为 ${area} m²；` +
        '共线 / 重合角点无法按面积均分质量，请先修正构件几何。',
    )
  }
  return area
}

/**
 * 解析一条工况的命名质量源 → IR {@link CaseMassSource}。
 *
 * ## 只有动力分析消费它
 *
 * `massSourceName` 只对 `modal` / `time-history` / `response-spectrum` 生效；
 * 其它类型返回 `undefined`（静力 / 屈曲结果不由质量决定）。文档校验对
 * 其它类型上的该字段报 warning——字段仍然可见，不是静默删除。
 *
 * ## 换算规则（本期明确边界）
 *
 * - `selfWeight`：缺省 `true`；`false` 由适配层按工况把单元密度清零；
 * - `addedMasses`：按构件端点解析到派生结点，6 分量**求和**；
 * - `loadPatterns`：
 *   - `NodalLoad` 分量形式：取全局 Z 分量 `fz`（N），`m = |fz| × factor / g`；
 *   - `NodalLoad` 重力形式（`direction: 'gravity'`）：`m = |q| × factor / g`
 *     （q > 0 向下；质量与方向无关，正负一律取绝对值）；
 *   - `LineLoad`（`global-Z` / `gravity`）：`m = |q| × 构件长度 × factor / g`，两端各一半；
 *   - `SurfaceLoad`（`global-Z` / `gravity`）：`m = |q| × 面积 × factor / g`，角点均分；
 *   - 转出的质量加到结点**三个平动分量**（转动不加密）；线 / 面的长度 / 面积均分
 *     是**简化规则**，不是 tributary；
 *   - 其它种类 / 方向（温度 / 应变 / 强制位移、local-*、global-X/Y）显式失败
 *     （不静默忽略）。
 */
function resolveCaseMassSource(args: {
  readonly analysisCase: AnalysisCase
  readonly patterns: readonly (LoadPattern | LoadPatternV7)[]
  readonly patternByName: ReadonlyMap<string, LoadPattern | LoadPatternV7>
  readonly massSourceByName: ReadonlyMap<string, MassSourceDef>
  readonly members: ReadonlyMap<number, StructMember>
  readonly context: AnchorContext
  readonly dofs: number
}): CaseMassSource | undefined {
  const { analysisCase, patternByName, massSourceByName, members, context, dofs } = args
  const spec: unknown = analysisCase.spec
  if (!isRecord(spec)) return undefined
  const rawName: unknown = spec['massSourceName']
  if (rawName === undefined) return undefined
  const caseName = analysisCase.name

  if (analysisCase.type !== 'modal' && analysisCase.type !== 'time-history' && analysisCase.type !== 'response-spectrum') {
    // 静力 / 屈曲不消费质量源；文档校验已对大材小用报 warning。
    return undefined
  }
  if (typeof rawName !== 'string' || rawName.trim() === '') {
    throw new Error(
      `mass-source-name-invalid: 工况 ${JSON.stringify(caseName)} 的 spec.massSourceName ` +
        `必须是非空字符串（实际 ${describeValue(rawName)}）。`,
    )
  }
  if (spec['massSource'] !== undefined) {
    throw new Error(
      `mass-source-conflict: 工况 ${JSON.stringify(caseName)} 同时给了 legacy spec.massSource ` +
        `（${describeValue(spec['massSource'])}）与 spec.massSourceName（${JSON.stringify(rawName)}）；` +
        '两套质量源并存时"按哪个算"无法从文档看出来。请只保留一种。',
    )
  }
  const definition = massSourceByName.get(rawName)
  if (definition === undefined) {
    const available = [...massSourceByName.keys()]
    throw new Error(
      `mass-source-not-found: 工况 ${JSON.stringify(caseName)} 引用的质量源 ` +
        `${JSON.stringify(rawName)} 不存在；` +
        (available.length > 0
          ? `现有质量源：${available.map((name) => JSON.stringify(name)).join('、')}。`
          : '文档里还没有任何命名质量源（请在「定义 → 质量源…」里新建）。'),
    )
  }

  /** 结点 → 6 分量累计质量；同结点 / 同分量**求和**，不静默覆盖。 */
  const masses = new Map<number, number[]>()
  const addMass = (node: number, values: readonly number[]): void => {
    let target = masses.get(node)
    if (target === undefined) {
      target = [0, 0, 0, 0, 0, 0]
      masses.set(node, target)
    }
    for (let component = 0; component < 6; component += 1) {
      const value = values[component] ?? 0
      if (value !== 0) target[component] = (target[component] ?? 0) + value
    }
  }

  const label = `工况 ${JSON.stringify(caseName)} 的质量源 ${JSON.stringify(rawName)}`

  // ── 附加节点质量 ───────────────────────────────────────────────
  const rawAdded: unknown = definition['addedMasses']
  if (rawAdded !== undefined) {
    if (!Array.isArray(rawAdded)) {
      throw new Error(`mass-source-added-invalid: ${label} 的 addedMasses 必须是数组。`)
    }
    rawAdded.forEach((rawMass, index) => {
      const entryLabel = `${label} 的 addedMasses[${index}]`
      if (!isRecord(rawMass)) throw new Error(`mass-source-added-invalid: ${entryLabel} 必须是对象。`)
      const target: unknown = rawMass['target']
      if (!isRecord(target)) {
        throw new Error(
          `mass-source-added-target-invalid: ${entryLabel} 缺少施加点 target` +
            '（应为 { member: 构件 id, end: "i" | "j" }）。',
        )
      }
      const memberId: unknown = target['member']
      if (
        typeof memberId !== 'number' ||
        !Number.isInteger(memberId) ||
        memberId <= 0 ||
        !members.has(memberId)
      ) {
        throw new Error(
          `mass-source-added-member-missing: ${entryLabel} 的 target.member=` +
            `${describeValue(memberId)} 不在当前文档中。` +
            `可用构件：${describeAvailableMembers(members)}。`,
        )
      }
      const end: unknown = target['end']
      if (end !== 'i' && end !== 'j') {
        throw new Error(
          `mass-source-added-end-invalid: ${entryLabel} 的 target.end=${describeValue(end)} 不被识别；` +
            '可用值：i / j。',
        )
      }
      const components: unknown = rawMass['components']
      if (!Array.isArray(components) || components.length !== 6) {
        throw new Error(
          `mass-source-added-components-invalid: ${entryLabel} 的 components 必须是 6 个分量` +
            ` [mX, mY, mZ, rX, rY, rZ]，实际 ${describeValue(components)}。`,
        )
      }
      const values: number[] = []
      let anyPositive = false
      for (const [componentIndex, value] of components.entries()) {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
          throw new Error(
            `mass-source-added-components-invalid: ${entryLabel} 的 components[${componentIndex}]=` +
              `${describeValue(value)} 非法：必须是有限非负数。`,
          )
        }
        if (value > 0) anyPositive = true
        values.push(value)
      }
      if (!anyPositive) {
        throw new Error(
          `mass-source-added-components-zero: ${entryLabel} 的 components 全为 0；` +
            '请至少给一个非零分量，或删掉这条附加质量。',
        )
      }
      if (dofs < 6 && (values[3] !== 0 || values[4] !== 0 || values[5] !== 0)) {
        throw new Error(
          `mass-source-added-rotation-unsupported: ${entryLabel} 给了转动惯量` +
            `（rX=${values[3]} / rY=${values[4]} / rZ=${values[5]}），但本模型每结点只有 ` +
            `${dofs} 个自由度、没有转动自由度。请删掉转动分量，或把模型改为 6 自由度。`,
        )
      }
      const anchor = resolveAnchor(members, context, memberId, end, `${entryLabel} 的施加点`)
      addMass(anchor.node, values)
    })
  }

  // ── 荷载样式 → 质量 ────────────────────────────────────────────
  const rawPatterns: unknown = definition['loadPatterns']
  if (rawPatterns !== undefined) {
    if (!Array.isArray(rawPatterns)) {
      throw new Error(`mass-source-patterns-invalid: ${label} 的 loadPatterns 必须是数组。`)
    }
    rawPatterns.forEach((rawRef, index) => {
      const entryLabel = `${label} 的 loadPatterns[${index}]`
      if (!isRecord(rawRef)) {
        throw new Error(`mass-source-pattern-invalid: ${entryLabel} 必须是对象。`)
      }
      const patternName: unknown = rawRef['pattern']
      if (typeof patternName !== 'string' || patternName.trim() === '') {
        throw new Error(
          `mass-source-pattern-missing: ${entryLabel} 的 pattern 必须是非空样式名` +
            `（实际 ${describeValue(patternName)}）。`,
        )
      }
      const rawFactor: unknown = rawRef['factor']
      const factor = rawFactor === undefined ? 1 : rawFactor
      if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 0) {
        throw new Error(
          `mass-source-factor-invalid: ${entryLabel} 的 factor=${describeValue(rawFactor)} 非法：` +
            '必须是有限非负数（缺省 1）。',
        )
      }
      const pattern = patternByName.get(patternName)
      if (pattern === undefined) {
        const available = [...patternByName.keys()]
        throw new Error(
          `mass-source-pattern-missing: ${entryLabel} 引用了不存在的荷载样式 ` +
            `${JSON.stringify(patternName)}；` +
            (available.length > 0
              ? `现有样式：${available.map((name) => JSON.stringify(name)).join('、')}。`
              : '文档里还没有任何荷载样式。'),
        )
      }
      const loads: unknown = pattern['loads']
      if (!Array.isArray(loads) || loads.length === 0) {
        throw new Error(
          `mass-source-pattern-empty: ${entryLabel} 引用的样式 ${JSON.stringify(patternName)} ` +
            '没有任何荷载，转不出质量。',
        )
      }
      for (const [loadIndex, rawLoad] of loads.entries()) {
        if (!isRecord(rawLoad)) {
          throw new Error(`document-malformed: 样式 ${JSON.stringify(patternName)} 里有一条荷载不是对象。`)
        }
        const loadSiteLabel =
          `${entryLabel} 引用的样式 ${JSON.stringify(patternName)} 的 loads[${loadIndex}]`
        const conversionIssue = massSourceLoadIssue(rawLoad, loadSiteLabel, entryLabel)
        if (conversionIssue !== undefined) {
          throw new Error(`${conversionIssue.code}: ${conversionIssue.message}`)
        }
        const kind: unknown = rawLoad['kind']
        if (kind !== 'nodal') {
          // 线 / 面荷载：已由 `massSourceLoadIssue` 保证方向是世界竖向
          // （global-Z / gravity）。
          const q: unknown = rawLoad['q']
          if (typeof q !== 'number' || !Number.isFinite(q)) {
            throw new Error(
              `mass-source-pattern-load-invalid: ${loadSiteLabel} 的集度 q=${describeValue(q)} ` +
                '不是有限数值；请给出 N/m 或 N/m² 下的有限值。',
            )
          }
          const member = requireMember(
            members,
            rawLoad['member'],
            loadSiteLabel,
          )
          if (kind === 'line') {
            if (member.kind !== 'frame') {
              throw new Error(
                `mass-source-pattern-geometry-invalid: ${loadSiteLabel} 的线荷载作用在构件 ` +
                  `${member.id}（${member.kind}）上；质量源按「|q| × 构件长度 / g」折算，` +
                  '只有 frame（梁 / 柱）有可用的杆长。请把线荷载挂到梁 / 柱上，' +
                  '或改用附加节点质量 addedMasses。',
              )
            }
            const length = memberLengthOf(member)
            const total = (Math.abs(q) * factor * length) / STANDARD_GRAVITY
            if (!Number.isFinite(total)) {
              throw new Error(
                `load-factor-overflow: ${loadSiteLabel} 的线荷载转质量溢出（|q|=${Math.abs(q)} N/m、` +
                  `长度 ${length} m、factor=${formatNumber(factor)}）；请缩小荷载或系数。`,
              )
            }
            if (total === 0) continue
            // 两端各一半：与 NodalLoad 同一锚点规范化（构件端点 → 共享结点），
            // 同结点多来源在 addMass 里求和。
            const half = total / 2
            for (const end of ['i', 'j'] as const) {
              const anchor = resolveAnchor(
                members,
                context,
                member.id,
                end,
                `${loadSiteLabel} 的线荷载`,
              )
              addMass(anchor.node, [half, half, half, 0, 0, 0])
            }
            continue
          }
          if (member.kind !== 'surface') {
            throw new Error(
              `mass-source-pattern-geometry-invalid: ${loadSiteLabel} 的面荷载作用在构件 ` +
                `${member.id}（${member.kind}）上；质量源按「|q| × 面积 / g」折算，` +
                '只有 surface（板 / 墙）有可用的角点与面积。请把面荷载挂到板上，' +
                '或改用附加节点质量 addedMasses。',
            )
          }
          const polygon = massSurfacePolygon(member, loadSiteLabel)
          const area = massPolygonArea(polygon, loadSiteLabel)
          const total = (Math.abs(q) * factor * area) / STANDARD_GRAVITY
          if (!Number.isFinite(total)) {
            throw new Error(
              `load-factor-overflow: ${loadSiteLabel} 的面荷载转质量溢出（|q|=${Math.abs(q)} N/m²、` +
                `面积 ${area} m²、factor=${formatNumber(factor)}）；请缩小荷载或系数。`,
            )
          }
          if (total === 0) continue
          // 角点均分：每个角点拿 1/n；这是**简化规则**，不是 SAP 的 tributary 精确分配。
          const share = total / polygon.length
          for (const point of polygon) {
            const node = locateNode(point, context, `${loadSiteLabel} 的面荷载角点`)
            addMass(node, [share, share, share, 0, 0, 0])
          }
          continue
        }
        /**
         * 节点荷载 → 质量：分量形式取 `|fz|`；重力形式取 `|q|`。
         *
         * "质量与方向无关"：`gravity` 的 q > 0 向下、分量形式的 fz 负值向下，
         * 两者都只取绝对值。重力形式**不**读 components（两种形式互斥，校验层
         * 已报 `nodal-load-form-conflict`；这里再独立判一次，避免绕过校验的
         * 路径把一条 gravity 荷载当 0 质量静默丢掉）。
         */
        let massNode: number
        let componentsRaw: unknown
        let resolvedAxes: LocalAxes | undefined
        if (context.v8 !== undefined && 'joint' in rawLoad) {
          const resolved = resolveV8LoadJoint(
            context,
            rawLoad['joint'],
            pattern.id,
            loadIndex,
            'nodal',
            `${entryLabel} 的节点荷载`,
          )
          if (resolved === undefined) continue
          massNode = resolved.node
          resolvedAxes = resolved.axes
          componentsRaw = rawLoad['components']
        } else {
          const loadMember: unknown = rawLoad['member']
          const loadEnd: unknown = rawLoad['end']
          if (
            typeof loadMember !== 'number' ||
            !Number.isInteger(loadMember) ||
            loadMember <= 0 ||
            (loadEnd !== 'i' && loadEnd !== 'j')
          ) {
            throw new Error(
              `mass-source-pattern-load-invalid: 样式 ${JSON.stringify(patternName)} 的节点荷载 ` +
                `施加点非法（member=${describeValue(loadMember)}、end=${describeValue(loadEnd)}）。`,
            )
          }
          const anchor = resolveAnchor(
            members,
            context,
            loadMember,
            loadEnd,
            `${entryLabel} 的节点荷载`,
          )
          massNode = anchor.node
          componentsRaw = rawLoad['components']
        }
        const gravityDirection: unknown = rawLoad['direction']
        let force = 0
        if (gravityDirection === 'gravity') {
          const q: unknown = rawLoad['q']
          if (typeof q !== 'number' || !Number.isFinite(q)) {
            throw new Error(
              `mass-source-pattern-load-invalid: 样式 ${JSON.stringify(patternName)} 的节点荷载 ` +
                `gravity q=${describeValue(q)} 必须是有限数值（N）。`,
            )
          }
          force = Math.abs(q)
        } else {
          if (!isRecord(componentsRaw)) {
            throw new Error(
              `mass-source-pattern-load-invalid: 样式 ${JSON.stringify(patternName)} 的节点荷载缺少 components。`,
            )
          }
          const components =
            resolvedAxes === undefined
              ? componentsRaw
              : rotateNodalComponentsToGlobal(
                  componentsRaw as NodalLoadComponents,
                  resolvedAxes,
                  `结点 ${massNode} 的结点荷载`,
                )
          const fz: unknown = isRecord(components) ? components['fz'] : undefined
          if (fz !== undefined && (typeof fz !== 'number' || !Number.isFinite(fz))) {
            throw new Error(
              `mass-source-pattern-load-invalid: 样式 ${JSON.stringify(patternName)} 的节点荷载 ` +
                `fz=${describeValue(fz)} 不是有限数值。`,
            )
          }
          force = typeof fz === 'number' ? Math.abs(fz) : 0
        }
        const mass = (force * factor) / STANDARD_GRAVITY
        if (mass === 0) continue
        // 竖向荷载 → 质量：三个平动分量都加同一个 m（与 SAP2000 的节点质量
        // 在三个平动方向都生效一致），转动分量不加密。
        addMass(massNode, [mass, mass, mass, 0, 0, 0])
      }
    })
  }

  const nodalMasses = [...masses.entries()]
    .filter(([, values]) => values.some((value) => value !== 0))
    .sort(([left], [right]) => left - right)
    .map(([node, values]) => ({ node, values: [...values] }))

  const selfWeight = definition['selfWeight'] !== false
  if (!selfWeight && nodalMasses.length === 0) {
    throw new Error(
      `mass-source-empty: ${label} 的 selfWeight=false，但荷载样式与附加质量都没有贡献任何质量；` +
        '该工况的质量矩阵将全为零、频率 / 时程无意义。请补上附加质量或节点荷载样式，' +
        '或把 selfWeight 改回 true。',
    )
  }

  return { selfWeight, nodalMasses }
}

/**
 * 荷载工况 → IR `LoadCase`：把每个引用的样式按系数**展开**成荷载。
 *
 * 四件事：
 *  1. 结点荷载锚点 → 结点，分量 × 样式系数后 → 自由度（`fx/fy/fz/mx/my/mz` → `0..5`）；
 *  2. 线荷载 × 样式系数 → `ElementLoad`（局部方向直接落到分量下标）；
 *  3. IR `gravity` = Σ(`pattern.selfWeightMultiplier ?? 0` × `ref.factor ?? 1`)；
 *  4. 冲突检测在**展开之后**做：两个不同样式在同一结点施荷同样要报冲突，
 *     消息里带样式名，用户才知道该去改哪个样式。
 *
 * **温度荷载**写进 IR 独立的 `temperatureLoads`（`ElementTemperature`），
 * **不**折进 `elementLoads.components`：温度是约束应变，`components` 是 N/m。
 * 温差按样式系数缩放，α 的缺省链与截面高度规则见 {@link appendTemperatureLoad}。
 *
 * **面荷载**在本层折算成壳单元的局部三分量 `[q1,q2,q3]`（`local-*` 直接取、
 * `global-X/Y` 与 `gravity` 按壳局部系完整投影、`global-Z` 只取法向），同一壳的
 * 多条声明在**一个工况内逐条累加**，最后每个壳单元只产出一条 `ElementLoad`
 * （见 {@link appendSurfaceLoad}）。
 * **`behavior: 'load-only'` 的虚面**不派生壳：它的面荷载按单向 / 双向板规则
 * 换算成周边梁 / 柱的**真实折线**线荷载（双向板三角形 / 梯形，见
 * {@link appendLoadOnlySurfaceLoad}），同一根梁被多条声明加载时按两端集度累加，
 * 最后每个梁单元产出一条带 `ramp` 的 `ElementLoad`。
 * **全局方向线荷载仍然显式失败**：它需要单元局部轴（见 {@link LOCAL_LOAD_COMPONENT}），
 * 而派生层拿不到适配层的轴约定。静默丢弃任何一条都会得到"看起来正常、实际偏小"的结果。
 * **`gravity` 线荷载**是例外：世界重力是常量，派生层用共享 `frameAxes` 完整分解；
 * 横向进 `ElementLoad`、轴向折算成等效端节点力（IR `equivalentLoads` + `forces`），
 * 见 {@link appendLineLoad}。
 *
 * **时程荷载**（`time-history` 的 `spec.loads`）原样转写进 IR 的 `timeSeries`（见
 * {@link deriveTimeSeries}）：时程分析的荷载不走样式展开，它是直接作用在
 * 结点自由度上的时间函数。带时程序列的工况允许 `loads` 为空。
 *
 * ## 每工况自带类型与参数（ADR-0024 §1）
 *
 * v4 的每条工况有 `type` / `spec` / `continuesFrom`；派生把它们**原样**放进
 * `AnalysisCase`，并只对"施加载荷"的类型展开 `loads`：
 *  - `linear-static` / `nonlinear-static`：必须引用至少一个样式；
 *  - `time-history`：外载来自 `spec.loads`（时间序列），样式引用可选；
 *  - `modal` / `buckling` / `response-spectrum` / `staged-construction`：不施加
 *    静力荷载，`loads` 为空（阶段荷载在 `spec.stages` 里，由阶段派生展开）；
 *  - 未实现的类型（`moving-load` / `steady-state` / `psd` / `hyperstatic`）：
 *    派生仍产出这条工况（否则编排层无法报 `could-not-start` + 原因），
 *    `loads` 为空。
 */
/**
 * **刚性连接**（P5.2 / ADR-0040）→ IR 的 {@link AnalysisMpc}。
 *
 * ## 语义
 *
 * `positions[0]` = master、`positions[1]` = slave，逐自由度 `u_slave = u_master`；
 * 内核入口是 `addMPC`（与 `addRigidLink` 内部等价的 6 条约束），只在**静力线性**
 * 装配里生效。一个自由度一条 MPC，掩码（只绑 3 个平动）因此也能表达。
 *
 * ## 为什么端点必须落在**已派生结点**上（不新建结点）
 *
 * 文档层结点是派生产物：构件端点 / 体块顶点 / Link 端按坐标合并。派生看不到
 * "结点实体"，只能靠坐标反查。若允许为一条刚性连接新建两个孤立结点，它们没有
 * 刚度（`MATRIX_SINGULAR`）、也不会与任何构件相连——"连了等于没连"却不报错。
 * 所以派生**显式失败**，让用户把端点移到已有构件上。
 *
 * ## 两坐标必须错开
 *
 * 落在同一结点 = 自连接 `u = u`，无作用。共结点本来就是刚接，不需要再写一条
 * 刚性连接；同坐标的两个独立结点在当前文档层表达不出来（结点按坐标合并）。
 *
 * ## 默认掩码
 *
 * 任一端落在体块上 → 3 个平动（实体没有转动刚度，见
 * {@link defaultRigidLinkDofs}）；否则 6 个自由度。显式包含转动位且端点有实体时
 * 给 warning：不报错（用户可能只是想"看起来刚接"），但必须说清**不传递弯矩**。
 */
/**
 * v7：刚性连接两端直接按 joint 身份解析（`positions` 只是 v6 视图的坐标）。
 *
 * 坐标反查在 v7 里不再可靠：`splitJoint` 允许两个身份不同、坐标重合的 joint，
 * 按坐标找会把 MPC 绑到错误的那一个。
 */
interface RigidLinkJointAnchors {
  /** 刚性连接 id → `[master joint, slave joint]`。 */
  readonly joints: ReadonlyMap<number, readonly [number, number]>
  /** joint → 已派生的分析结点（未被任何单元使用的 joint 返回 `undefined`）。 */
  readonly nodeOf: (joint: number) => number | undefined
  /** joint 所属构件的维度（体块/框架/面），用于默认掩码；找不到返回 `undefined`。 */
  readonly kindOf: (joint: number) => 'frame' | 'surface' | 'solid' | undefined
}

function deriveRigidLinks(
  rigidLinks: readonly (DocumentRigidLink | DocumentRigidLinkV7)[],
  members: ReadonlyMap<number, StructMember>,
  _links: readonly (DocumentLink | DocumentMemberV8)[],
  nodeIndex: ReadonlyMap<string, number>,
  tolerance: number,
  dofs: number,
  warnings: DerivationWarning[],
  jointAnchors?: RigidLinkJointAnchors,
): AnalysisMpc[] {
  if (rigidLinks.length === 0) return []
  const memberList = [...members.values()]
  const mpcs: AnalysisMpc[] = []
  for (const raw of rigidLinks) {
    if (!isRecord(raw)) {
      throw new Error(
        `rigid-link-malformed: 刚性连接条目必须是对象（实际 ${describeValue(raw)}）；` +
          '文档校验应报 rigid-link-malformed，派生也拒绝继续。',
      )
    }
    const linkId: unknown = raw['id']
    const label = `刚性连接 ${describeValue(linkId)}`
    const directJoints = jointAnchors?.joints.get(
      typeof linkId === 'number' && Number.isInteger(linkId) ? linkId : -1,
    )
    let first: Point3 | undefined
    let second: Point3 | undefined
    if (directJoints === undefined) {
      const positions: unknown = raw['positions']
      if (!Array.isArray(positions) || positions.length !== 2) {
        throw new Error(
          `rigid-link-positions-invalid: ${label} 的 positions 必须是两个坐标（米），` +
            `实际 ${describeValue(positions)}。`,
        )
      }
      const [p1, p2] = positions
      if (!isFinitePoint3(p1) || !isFinitePoint3(p2)) {
        throw new Error(
          `rigid-link-positions-invalid: ${label} 的坐标必须是 3 个有限数（米）；` +
            'NaN / Infinity 会让结点合并键失真。',
        )
      }
      first = p1
      second = p2
    }

    const master =
      directJoints === undefined
        ? nodeIndex.get(nodeKey(first!, tolerance))
        : jointAnchors?.nodeOf(directJoints[0])
    const slave =
      directJoints === undefined
        ? nodeIndex.get(nodeKey(second!, tolerance))
        : jointAnchors?.nodeOf(directJoints[1])
    for (const [index, node] of [master, slave].entries()) {
      if (node !== undefined) continue
      throw new Error(
        `rigid-link-anchor-missing: ${label} 的第 ${index + 1} 个端点 ` +
          `${directJoints === undefined ? formatPoint(index === 0 ? first! : second!) : `（joint ${String(directJoints[index])}）`}` +
          '没有对应的派生结点；' +
          '刚性连接的两端必须落在构件端点 / 体块顶点 / Link 端点上（文档层结点是派生产物，' +
          '派生不会为孤立端点新建结点——那样两端都没有刚度，MPC 等于没连）。' +
          '请先把端点移到已有构件上，或补一根连到该点的构件。',
      )
    }
    // 上面已确认两个结点都存在；这个断言只为收窄类型。
    if (master === undefined || slave === undefined) continue
    if (master === slave) {
      throw new Error(
        `rigid-link-self-connection: ${label} 的两端落在同一个派生结点 ${master}：` +
          '自连接 u = u 恒成立，对结果没有任何作用。共用结点本来就是刚接；' +
          '要做错开两结点的刚接，请让间距大于结点容差。',
      )
    }

    const kindMaster =
      directJoints === undefined
        ? memberAnchorKindAt(first!, memberList as unknown as readonly DocumentMember[], tolerance)
        : jointAnchors?.kindOf(directJoints[0])
    const kindSlave =
      directJoints === undefined
        ? memberAnchorKindAt(second!, memberList as unknown as readonly DocumentMember[], tolerance)
        : jointAnchors?.kindOf(directJoints[1])
    const touchesSolid = kindMaster === 'solid' || kindSlave === 'solid'

    let mask = defaultRigidLinkDofs(touchesSolid)
    let maskExplicit = false
    if (Object.hasOwn(raw, 'dofs') && raw['dofs'] !== undefined) {
      const parsed = rigidLinkDofList(raw['dofs'])
      if (parsed === undefined) {
        throw new Error(
          `rigid-link-dofs-invalid: ${label} 的 dofs=${describeValue(raw['dofs'])} 非法：` +
            '必须是 1–63 的整数（六位掩码，bit0 = uX … bit5 = θZ）。',
        )
      }
      mask = 0
      for (const dof of parsed) mask |= 1 << dof
      maskExplicit = true
    }
    if (dofs < 6 && (mask & 0b111000) !== 0) {
      throw new Error(
        `rigid-link-dofs-invalid: ${label} 的掩码 ${mask} 含转动位，但本模型只有 ` +
          `${dofs} 个自由度/结点（没有转动自由度）。请改成只绑平动（dofs=7），或把模型自由度设为 6。`,
      )
    }
    const dofList = rigidLinkDofList(mask)
    if (dofList === undefined) {
      throw new Error(`刚性连接 ${describeValue(linkId)} 的掩码 ${mask} 无法展开为自由度；请报告这个缺陷。`)
    }
    if (maskExplicit && touchesSolid && (mask & 0b111000) !== 0) {
      warnings.push({
        code: 'rigid-link-solid-rotation-not-transferred',
        message:
          `${label} 有一端落在体块（实体）上，却显式绑定了转动自由度（dofs=${mask} 含 bit3–5）：` +
          '实体结点没有转动刚度，把它的转动与框架转动绑在一起**不会传递弯矩**，仍等价于铰接。' +
          '若本意是"看起来刚接"，请改成只绑平动（dofs=' +
          `${defaultRigidLinkDofs(true)}），或改用多点运动学 MPC` +
          '（θ = (u_a − u_b)/h，把框架转角写成两个实体结点平动的组合）。',
      })
    }
    mpcs.push({ master, slave, dofs: dofList })
  }
  return mpcs
}

function deriveLoadCases(
  input: readonly DocumentLoadCase[],
  patterns: readonly (LoadPattern | LoadPatternV7)[],
  members: ReadonlyMap<number, StructMember>,
  materialByMember: ReadonlyMap<number, ResolvedMaterial>,
  /** 材料 id → SI 视图；组合截面温度荷载按分区算等效 α 时要用。 */
  materialById: ReadonlyMap<string, ResolvedMaterial>,
  memberToElements: ReadonlyMap<number, readonly number[]>,
  memberToNodes: ReadonlyMap<number, readonly number[]>,
  elementRatios: ReadonlyMap<number, readonly [number, number]>,
  elementById: ReadonlyMap<number, AnalysisElement>,
  elementSectionHeight: ReadonlyMap<number, number>,
  nodeCoords: NodeCoordinateMap,
  loadOnlyCorners: ReadonlyMap<number, SurfaceCornerSet>,
  context: AnchorContext,
  dofs: number,
  /** 惰性取得本次派生的虚面边覆盖索引（见 {@link frameCoverIndexOf}）。 */
  coverIndex: FrameCoverIndexProvider,
  /**
   * 文档的时程函数（可选）：新式时程输入按名字引用它。
   *
   * 默认空数组让施工阶段的增量工况（只用 linear-static）不必传；阶段派生
   * 本身也不会读时程输入。
   */
  timeFunctions: readonly TimeFunction[] = [],
  /**
   * 文档的命名质量源（可选）：模态 / 时程 / 反应谱工况的 `spec.massSourceName`
   * 按名字引用它。缺省空数组让只做静力展开的调用方不必传。
   */
  massSources: readonly MassSourceDef[] = [],
  /**
   * 文档的**命名反应谱库**（`ProjectDocument.responseSpectra`）。
   *
   * 反应谱工况按 `spec.spectrumId` 引用它；派生在这里把引用**解析成内联点列**
   * 再交给 IR（IR / 求解器只认内联谱）。缺失的 id 显式失败——绝不按空谱 /
   * 默认谱继续算。缺省空数组让施工阶段的增量工况不必传。
   */
  responseSpectra: readonly ResponseSpectrumDef[] = [],
): DerivedLoadCases {
  // 荷载展开的最终闸口：即使将来有调用方绕过 `deriveAnalysisModel` 直接进到这里
  // （例如单独派生荷载），也不能把温度 / 预应力 / 移动荷载当外力展开。
  // 与入口调用同一个函数，口径不会分叉。
  assertReferencedPatternKindsDerivable(input, patterns)
  const patternById = indexPatterns(patterns)
  const patternIdByName = new Map<string, number>()
  for (const pattern of patterns) {
    const id: unknown = pattern.id
    const patternName: unknown = pattern.name
    if (typeof id !== 'number' || typeof patternName !== 'string') continue
    if (!patternIdByName.has(patternName)) patternIdByName.set(patternName, id)
  }
  const cases: AnalysisCase[] = []
  const gravityPatternsByCase = new Map<string, readonly string[]>()
  const seenNames = new Set<string>()
  /** 非阻断信息；随 DerivationResult 返回（见 DerivationInfo）。 */
  const infos: DerivationInfo[] = []
  /** 荷载展开的非阻断警告（目前只有 gravity 线荷载的轴向等效）。 */
  const loadWarnings: DerivationWarning[] = []
  // U2F 节点等效导荷汇总与承载节点集合（ADR-0098）：只有首次遇到 U2F 面才遍历单元表，
  // 无 U2F 荷载的模型零额外开销。承载节点 = 至少被一个真实结构单元引用的 IR 节点。
  let u2fAnchorCache: Set<number> | undefined
  const u2fRuntime: U2fDeriveRuntime = {
    cornerTarget: (faceId, cornerIndex, point) => {
      if (u2fAnchorCache === undefined) {
        const set = new Set<number>()
        for (const element of elementById.values()) {
          for (const node of element.nodes) set.add(node)
        }
        u2fAnchorCache = set
      }
      const anchors = u2fAnchorCache
      // 孤立角点在派生末尾已被剔除（memberToNodes 已压缩长度、不可按角点下标索引），
      // 这里按 joint 身份或坐标键查“仍存活且挂在真实结构单元上的节点”。
      // 查不到即返回 null，交由纯库移轴归并到最近承载角点并用节点力偶补偿，力与力矩均守恒。
      const jointIds = context.memberJointIds?.get(faceId)
      if (jointIds !== undefined && context.jointNodes !== undefined && cornerIndex < jointIds.length) {
        const jointId = jointIds[cornerIndex]
        const node = jointId === undefined ? undefined : context.jointNodes.get(jointId)
        return node !== undefined && anchors.has(node) ? node : null
      }
      const candidate = context.nodeIndex.get(nodeKey(point, context.tolerance))
      if (candidate === undefined || !anchors.has(candidate)) return null
      const coords = nodeCoords.get(candidate)
      if (coords === undefined) return null
      const dist = Math.hypot(coords[0] - point[0], coords[1] - point[1], coords[2] - point[2])
      return dist <= context.tolerance ? candidate : null
    },
    stats: {
      faceCount: 0,
      areaSum: 0,
      orphanFaceCount: 0,
      orphanCornerCount: 0,
      maxShiftDistance: 0,
      nonConvexFaceCount: 0,
    },
  }
  /** 自动忽略荷载的告警去重键（工况 + 样式 + loads 下标）。 */
  const warnedAutoIgnored = new Set<string>()
  /** 命名质量源（按名字，第一条同名生效；重名由文档校验器报）。 */
  const massSourceByName = new Map<string, MassSourceDef>()
  for (const massSource of massSources) {
    const massSourceName: unknown = massSource['name']
    if (typeof massSourceName !== 'string' || massSourceName.length === 0) continue
    if (!massSourceByName.has(massSourceName)) massSourceByName.set(massSourceName, massSource)
  }
  const patternByName = new Map<string, LoadPattern | LoadPatternV7>()
  for (const pattern of patterns) {
    const patternName: unknown = pattern['name']
    if (typeof patternName !== 'string') continue
    if (!patternByName.has(patternName)) patternByName.set(patternName, pattern)
  }

  for (const [index, loadCase] of input.entries()) {
    if (!isRecord(loadCase)) {
      throw new Error(
        `document-malformed: loadCases[${index}] 必须是荷载工况对象（实际 ${describeValue(loadCase)}）。`,
      )
    }
    const name: unknown = loadCase.name
    if (typeof name !== 'string' || name.length === 0) {
      throw new Error(
        `document-malformed: loadCases[${index}].name 必须是非空字符串（实际 ${describeValue(name)}）；` +
          'IR 与结果都按工况名索引。',
      )
    }
    if (seenNames.has(name)) {
      throw new Error(
        `loadcase-duplicate: 荷载工况重名 ${JSON.stringify(name)}；IR 按工况名索引工况与结果，` +
          '重名会让两条工况在求解与组合中静默合并成一条。请改成不同的名字。',
      )
    }
    seenNames.add(name)

    // ── 类型与专属参数（ADR-0024 §1）──────────────────────────────
    // 派生是公开入口：运行时可能是手改 JSON。类型 / spec 必须在这里再挡一次，
    // 而且错误要点名"哪条工况的哪个字段"，不能等求解器抛一条无上下文的错。
    const type: unknown = loadCase.type
    if (!isCaseType(type)) {
      throw new Error(
        `case-type-unknown: 荷载工况 ${JSON.stringify(name)} 的类型 ${describeValue(type)} 不被本程序识别；` +
          '可用类型：linear-static / nonlinear-static / staged-construction / modal / ' +
          'response-spectrum / buckling / time-history。请修正 type（不做"缺省按线性静力"猜测）。',
      )
    }
    const spec: unknown = loadCase['spec']
    if (!isRecord(spec)) {
      throw new Error(
        `case-spec-missing: 荷载工况 ${JSON.stringify(name)} 缺少 spec（类型专属参数）；` +
          `type=${type} 要求给出对应的 spec 对象（判别式 spec.type 必须等于 ${type}）。`,
      )
    }
    const specType: unknown = spec['type']
    if (specType !== type) {
      throw new Error(
        `case-spec-type-mismatch: 荷载工况 ${JSON.stringify(name)} 的 type=${type} 与 ` +
          `spec.type=${describeValue(specType)} 不一致；两个字段分开写是为了让工况类型在顶层可见，` +
          '不一致时会把错误的参数块当成本工况的参数。请改成一致。',
      )
    }
    // ── 反应谱：把 `spec.spectrumId` 解析成内联谱 ─────────────────
    //
    // IR / 求解器只认内联 `{ points, kind, interpolation? }`：命名谱是**文档层**
    // 的复用机制，派生负责把它解析回来。解析失败（缺谱 / 互斥 / 非法 id）
    // 一律显式抛错并点名工况，绝不按空谱或默认谱继续算。
    let resolvedCase: unknown = loadCase
    if (type === 'response-spectrum') {
      const resolution = resolveCaseSpectrumSpec(
        loadCase as unknown as Readonly<Record<string, unknown>>,
        responseSpectra,
      )
      if (!resolution.ok) throw new Error(`${resolution.code}: ${resolution.message}`)
      // 解析后的 spec 只保留 `spectrum`（内联形状）；去掉 spectrumId，
      // 避免 IR 里留一个"指回文档定义"的悬空引用。点列相同 → inputHash 不变。
      const { spectrumId: _resolvedSpectrumId, ...restSpec } = spec
      void _resolvedSpectrumId
      // `analysisOptionsOf`（IR → 求解参数）读的是**文档层内联谱形状**
      // （`{ kind:'inline', points, valueKind, interpolation? }`），
      // 所以这里把解析结果再包一层；语义与旧的内联谱逐位一致。
      const inlineSpectrum = {
        kind: 'inline' as const,
        points: resolution.spec.points,
        valueKind: resolution.spec.kind,
        ...(resolution.spec.interpolation === undefined
          ? {}
          : { interpolation: resolution.spec.interpolation }),
      }
      resolvedCase = { ...loadCase, spec: { ...restSpec, spectrum: inlineSpectrum } }
    }
    // 断言说明：`type` / `spec.type` 已确认是同一个已知 `CaseType`，文档校验器
    // （及上面的守卫）保证 spec 是该类型的判别联合；这里只把判别结果交给 IR。
    const analysisCase = resolvedCase as unknown as AnalysisCase

    // 强制节点位移的支持范围：只有线性静力，以及**同为线性单元装配**的 P-Δ。
    // 非线性 / 弧长用共旋 / 塑性铰单元、阶段走 StagedFemModel，它们的内核入口
    // 都没有"按工况指定位移"；模态 / 时程 / 反应谱 / 屈曲根本不消费约束位移。
    // 这里显式拒绝，而不是派生出一条谁也不会施加的 IR。
    const caseAnalysis = caseAnalysisType(analysisCase)
    const displacementSupported =
      type === 'linear-static' || (type === 'nonlinear-static' && caseAnalysis === 'p-delta')
    const displacementPathLabel =
      type === 'nonlinear-static'
        ? `nonlinear-static（${String(spec['solution'] ?? 'standard')}）`
        : type

    // 时程输入先解析：它们决定"loads 为空"是不是错误。
    const timeSeries = deriveTimeSeries(
      analysisCase,
      name,
      members,
      nodeCoords,
      context,
      dofs,
      infos,
      patterns,
      timeFunctions,
    )
    // 地面运动与荷载时程**同时生效**（ADR-0026 §②），所以"只有地面运动"也是
    // 合法的时程工况——不能按"没有 spec.loads"拒绝。
    const groundMotion = deriveGroundMotion(analysisCase, name, timeFunctions)

    // 施加载荷的类型：没有荷载的工况算出来是零，却会以"已求解"的身份进结果。
    // 例外：时程外载来自 spec.loads / spec.groundMotion（允许不带静态样式）；
    // 模态 / 屈曲 / 反应谱 / 施工阶段本来就不施加静力荷载（荷载在 spec.stages 或谱数据里）。
    const appliesStaticLoads = type === 'linear-static' || type === 'nonlinear-static'
    const rawRefs: unknown = loadCase.loads
    const refs =
      rawRefs === undefined
        ? []
        : requireCollection<CaseLoadRef>(rawRefs, `荷载工况 ${JSON.stringify(name)} 的 loads`)
    if (appliesStaticLoads && refs.length === 0) {
      throw new Error(
        `case-loads-empty: 荷载工况 ${JSON.stringify(name)}（${type}）没有引用任何荷载样式（loads 为空）；` +
          '空工况算出来是零，却会以"已求解"的身份出现在结果里。' +
          '请补上样式引用、或删除该工况。',
      )
    }
    if (
      type === 'time-history' &&
      refs.length === 0 &&
      timeSeries === undefined &&
      groundMotion === undefined
    ) {
      throw new Error(
        `case-loads-empty: 时程工况 ${JSON.stringify(name)} 既没有静态样式引用（loads）、也没有 ` +
          '时间序列荷载（spec.loads）、也没有地面运动（spec.groundMotion）；' +
          '没有外载就只是自由振动。请给出至少一条 { node, dof, kind, a } 时程荷载，' +
          '或给 spec.groundMotion 一个基底加速度时程。',
      )
    }

    const forces: LoadEntry[] = []
    const elementLoads: ElementLoad[] = []
    /**
     * 本工况的**等效端节点力**溯源（当前只有 gravity 线荷载的轴向分量）。
     *
     * 等效出来的力已同步写进 `forces`（求解只读那里）；本数组让 IR 自己说清
     * "哪条荷载、哪段单元、折算成多少"，供审计 / 计算书 / 结果标签使用。
     * 全是空时**不写键**（IR 的"没有等效"就是缺省，旧模型 `inputHash` 逐位不变）。
     */
    const equivalentLoads: EquivalentNodalLoad[] = []
    /** `(单元, 面)` → 本工况累计的实体面压力（N/m²；同面多条按 q 线性叠加）。 */
    const facePressures = new Map<string, ElementFacePressure>()
    /** 单元 id → 本工况的**唯一**温度荷载（内核 setElementTemperature 是覆盖语义）。 */
    const temperatures = new Map<number, ElementTemperature>()
    /** 单元 id → 已经施加温度荷载的样式名（重复时点名两个贡献者）。 */
    const temperatureOwners = new Map<number, string>()
    /** 单元 id → 本工况的**唯一**初始应变荷载（内核 setElementInitialStrain 覆盖）。 */
    const initialStrains = new Map<number, ElementInitialStrain>()
    /** 单元 id → 已经施加初始应变的样式名（重复时点名两个贡献者）。 */
    const initialStrainOwners = new Map<number, string>()
    /** 单元 id → 本工况的**唯一**面内初始应变（内核 setElementInitialStrain2D 覆盖）。 */
    const initialStrains2D = new Map<number, ElementInitialStrain2D>()
    /** 单元 id → 已经施加面内初始应变的样式名（重复时点名两个贡献者）。 */
    const initialStrain2DOwners = new Map<number, string>()
    /**
     * 结点 id → 本工况累计的指定位移向量（长度 = dofs）。
     *
     * 与温度 / 应变的"唯一"语义不同：位移是线性边条件，同一结点同一自由度的
     * 多来源按样式系数**逐分量累加**（0.01 + 0.005 = 0.015 m），不是覆盖。
     */
    const prescribed = new Map<number, number[]>()
    // 壳单元 id → 本工况累计的面荷载三分量（局部系，N/m²）。内核的 `pressure`
    // 与 `setShellMembraneLoad` 都是单元属性（一个单元各一个值/一组值），所以先按
    // 单元逐分量累加，循环结束后再一次性写进 elementLoads。
    const shellSurfaceLoads = new Map<number, ShellSurfaceLoad>()
    // 杆件单元 id → 本工况累计的局部横向线荷载**两端**集度（qy1/qy2、qz1/qz2）：
    // 同一根梁可能被同一虚面的多条面荷载、相邻虚面、或用户显式 LineLoad 同时作用，
    // 这里逐条把两端集度代数累加，线性静力下与多条 ElementLoad 相加等价。
    const frameLoads = new Map<number, FrameEndLoad>()
    const groups: NodalGroups = new Map()
    const gravitySources: string[] = []
    let gravityTotal = 0
    const seenPatternIds = new Set<number>()

    for (const ref of refs) {
      if (!isRecord(ref)) {
        throw new Error(
          `document-malformed: 荷载工况 ${name} 的样式引用不是对象（实际 ${describeValue(ref)}）。`,
        )
      }
      // v4 按**样式名**引用（ADR-0024 §1）：名字是身份键，改名/重排不会让引用
      // 静默指向另一条样式，这正是 v3 用数字 id 时最容易出错的地方。
      const patternName: unknown = ref.pattern
      if (typeof patternName !== 'string' || patternName.length === 0) {
        throw new Error(
          `case-pattern-missing: 荷载工况 ${JSON.stringify(name)} 的样式引用缺少非空字符串 pattern ` +
            `（实际 ${describeValue(patternName)}）；请给出文档里已有荷载样式的名字。`,
        )
      }
      const patternId = patternIdByName.get(patternName)
      const pattern = patternId === undefined ? undefined : patternById.get(patternId)
      if (pattern === undefined || patternId === undefined) {
        const available = patterns
          .map((candidate) => JSON.stringify(candidate.name))
          .join('、')
        throw new Error(
          `case-pattern-missing: 荷载工况 ${JSON.stringify(name)} 引用了不存在的荷载样式 ` +
            `${JSON.stringify(patternName)}；工况按名字绑定样式，样式被删掉/改名后工况必须同步修正。` +
            `现有样式：${available || '（空）'}。`,
        )
      }

      const rawFactor: unknown = ref.factor
      const factor = rawFactor === undefined ? 1 : rawFactor
      if (typeof factor !== 'number' || !Number.isFinite(factor)) {
        throw new Error(
          `case-pattern-factor-invalid: 荷载工况 ${name} 对样式 ${pattern.name}（id ${patternId}）的系数 ` +
            `${describeValue(factor)} 不是有限数值；NaN 会让整条工况结果失效。`,
        )
      }
      if (factor === 0) {
        throw new Error(
          `case-pattern-factor-invalid: 荷载工况 ${name} 对样式 ${pattern.name}（id ${patternId}）的系数是 0；` +
            '系数 0 等于不引用该样式，它会在结果里静默消失。要排除该样式请删除这条引用。',
        )
      }

      if (seenPatternIds.has(patternId)) {
        throw new Error(
          `case-pattern-duplicate: 荷载工况 ${name} 重复引用样式 ${pattern.name}（id ${patternId}）；` +
            '同一批荷载会被静默相加，请合并成一条引用（系数相加）或删掉多余的一条。',
        )
      }
      seenPatternIds.add(patternId)

      // 自重部分：IR 只有一个标量，所以按 Σ(multiplier × factor) 累加；
      // 来源单独记下来，供 density 缺失时指出是哪个样式。
      const multiplier = pattern.selfWeightMultiplier ?? 0
      const contribution = multiplier * factor
      if (!Number.isFinite(contribution)) {
        throw new Error(
          `pattern-self-weight-invalid: 荷载工况 ${name} 中样式 ${pattern.name} 的自重贡献` +
            `（${formatNumber(multiplier)} × ${formatNumber(factor)}）不是有限数值；` +
            '请缩小自重系数或工况系数。',
        )
      }
      if (contribution !== 0) {
        gravityTotal += contribution
        gravitySources.push(
          `样式 ${pattern.name}（selfWeightMultiplier=${formatNumber(multiplier)} × 系数 ${formatNumber(factor)}）`,
        )
      }

      // `loads` 在类型上是必填，但运行时可能缺省（手改 JSON）。缺省按空数组处理
      // （"只有自重、没有显式荷载"是合法样式）；非数组仍然显式失败。
      const rawLoads: unknown = pattern.loads
      const loads =
        rawLoads === undefined
          ? []
          : requireCollection<Load | LoadV7>(rawLoads, `patterns[${String(patternId)}].loads`)

      for (const [loadIndex, load] of loads.entries()) {
        if (!isRecord(load)) {
          throw new Error(
            `document-malformed: 荷载样式 ${pattern.name} 里有一条荷载不是对象` +
              `（实际 ${describeValue(load)}）。`,
          )
        }
        const rawKind: unknown = load.kind
        // 显式忽略的温度 / 应变荷载不参与派生。它们是文档校验已警告
        // （temperature-load-ignored / strain-load-ignored）的用户选择，
        // 不是静默丢弃；保留在文档中以便取消忽略后重新参与。
        if (
          (load.kind === 'temperature' || load.kind === 'strain') &&
          load['ignored'] === true
        ) {
          continue
        }
        switch (load.kind) {
          case 'nodal':
            appendNodalLoad(
              load,
              name,
              pattern.id,
              pattern.name,
              loadIndex,
              factor,
              members,
              context,
              dofs,
              forces,
              groups,
            )
            break
          case 'line':
            appendLineLoad(
              load,
              name,
              pattern.name,
              factor,
              memberToElements,
              elementById,
              nodeCoords,
              dofs,
              forces,
              equivalentLoads,
              loadWarnings,
              elementLoads,
            )
            break
          case 'surface': {
            const transferLabel =
              `荷载工况 ${name} 在面构件 ${load.member} 上的面荷载（样式 ${pattern.name}，` +
              `系数 ${formatNumber(factor)}）`
            const face = requireMember(members, load.member, transferLabel)
            const settings = resolveSurfaceTransfer(face, load, transferLabel)
            if (settings.target === 'shell') {
              appendSurfaceLoad(
                load,
                name,
                pattern.name,
                factor,
                members,
                memberToElements,
                elementById,
                nodeCoords,
                shellSurfaceLoads,
              )
            } else {
              let corners = loadOnlyCorners.get(load.member)
              if (corners === undefined) {
                corners =
                  settings.method === 'u2f'
                    ? surfaceCorners(face, context.tolerance)
                    : transferCorners(face, context.tolerance)
              }
              appendSurfaceTransfer(
                load,
                settings,
                name,
                pattern.name,
                factor,
                members,
                memberToElements,
                elementRatios,
                memberToNodes,
                frameLoads,
                forces,
                corners,
                context.tolerance,
                dofs,
                coverIndex,
                u2fRuntime,
              )
            }
            break
          }
          case 'face-pressure':
            appendFacePressureLoad(
              load,
              name,
              pattern.name,
              factor,
              caseAnalysis,
              members,
              memberToElements,
              elementById,
              facePressures,
            )
            break
          case 'temperature':
            appendTemperatureLoad(
              load,
              name,
              pattern.name,
              factor,
              members,
              materialByMember,
              materialById,
              memberToElements,
              elementById,
              elementSectionHeight,
              temperatures,
              temperatureOwners,
              {
                caseName: name,
                patternId,
                patternName: pattern.name,
                loadIndex,
                warnings: loadWarnings,
                warned: warnedAutoIgnored,
              },
            )
            break
          case 'strain':
            appendStrainLoad(
              load,
              name,
              pattern.name,
              factor,
              members,
              memberToElements,
              elementById,
              initialStrains,
              initialStrainOwners,
              initialStrains2D,
              initialStrain2DOwners,
              {
                caseName: name,
                patternId,
                patternName: pattern.name,
                loadIndex,
                warnings: loadWarnings,
                warned: warnedAutoIgnored,
              },
            )
            break
          case 'displacement':
            appendDisplacementLoad(
              load,
              name,
              pattern.id,
              pattern.name,
              loadIndex,
              factor,
              members,
              context,
              dofs,
              prescribed,
              displacementSupported,
              displacementPathLabel,
            )
            break
          default:
            // 静态联合已经被上面的分支穷尽；这里处理的是运行时来自新版本的未知 kind。
            throw new Error(
              `document-malformed: 荷载样式 ${pattern.name} 的荷载种类 ${describeValue(rawKind)} 不被派生识别；` +
                '可用值：nodal / line / surface / face-pressure / temperature / strain / displacement。' +
                '请升级程序或修正数据。',
            )
        }
      }
    }

    if (!Number.isFinite(gravityTotal)) {
      throw new Error(
        `pattern-self-weight-invalid: 荷载工况 ${name} 累加后的自重系数不是有限数值；` +
          '请检查各样式的 selfWeightMultiplier 与工况系数。',
      )
    }

    // 面荷载：同一壳单元在本工况内可能被多条声明作用（恒载 + 活载、内外风压……），
    // 已由 appendSurfaceLoad 逐分量累加成一组 `{q1,q2,q3}`。这里每个壳只写**一条**
    // ElementLoad——`components` 的顺序/含义由 SHELL4_LOAD_COMPONENTS 定死
    // （下标 0/1 = 局部 x/y 面内牵引 → 内核 setShellMembraneLoad；
    // 下标 2 = 局部 z 法向压力 → addShell4 的 pressure）。
    // 三个分量恰为 0（正负抵消）时不写这条荷载：它对结果没有任何作用，
    // 而写一条全零 ElementLoad 只会让"净荷载为零"看起来像"施加了一份荷载"。
    for (const [element, surfaceLoad] of shellSurfaceLoads) {
      if (surfaceLoad.q1 === 0 && surfaceLoad.q2 === 0 && surfaceLoad.q3 === 0) continue
      const components = Array.from({ length: SHELL4_LOAD_COMPONENTS.length }, () => 0)
      components[SHELL4_MEMBRANE_Q1_COMPONENT] = surfaceLoad.q1
      components[SHELL4_MEMBRANE_Q2_COMPONENT] = surfaceLoad.q2
      components[SHELL4_PRESSURE_COMPONENT] = surfaceLoad.q3
      elementLoads.push({ element, components })
    }

    // 虚面导荷：每个被加载的杆件写**一条**合并后的 ElementLoad（两端集度已按本工况
    // 全部面荷载累加）。两端都是 0 时不写——它对结果没有任何作用。
    // 两端集度相同（均布）时不写 `ramp`：旧 IR 形状与哈希逐位不变（单向板回归）；
    // 不同时写 `ramp`（j 端集度），适配层据此调用内核 `setFrameLoad`。
    // 这与用户显式 LineLoad 是两条独立记录，适配层按两端求和；用户的两份荷载
    // （显式线荷载 + 虚面导荷）本就该同时存在，不构成冲突。
    for (const [element, distributed] of frameLoads) {
      if (
        distributed.qu1 === 0 &&
        distributed.qu2 === 0 &&
        distributed.qv1 === 0 &&
        distributed.qv2 === 0 &&
        distributed.qw1 === 0 &&
        distributed.qw2 === 0
      ) {
        continue
      }
      const components = Array.from({ length: FRAME3D_LOAD_COMPONENTS.length }, () => 0)
      components[0] = distributed.qu1
      components[1] = distributed.qv1
      components[2] = distributed.qw1
      if (
        distributed.qu1 === distributed.qu2 &&
        distributed.qv1 === distributed.qv2 &&
        distributed.qw1 === distributed.qw2
      ) {
        elementLoads.push({ element, components })
      } else {
        const ramp = Array.from({ length: FRAME3D_LOAD_COMPONENTS.length }, () => 0)
        ramp[0] = distributed.qu2
        ramp[1] = distributed.qv2
        ramp[2] = distributed.qw2
        elementLoads.push({ element, components, ramp })
      }
    }

    // 冲突检测必须在**展开之后**：同一样式内的两处声明、两个样式撞在同一结点，
    // 都会在这里被发现，而且消息里能看到各自的样式名。
    assertNoNodalConflicts(groups, name)

    // 质量源：只对**要装配质量矩阵**的工况解析（模态 / 时程 / 反应谱）。
    // 其它类型即使给了 massSourceName 也不进 IR——静力 / 屈曲结果不由质量决定，
    // 文档校验会对此报 warning（不是静默丢弃：工况上的字段仍然可见）。
    const massSource = resolveCaseMassSource({
      analysisCase,
      patterns,
      patternByName,
      massSourceByName,
      members,
      context,
      dofs,
    })

    const payload: LoadCase = {
      name,
      forces,
      elementLoads,
      // 等效端节点力的溯源：空时不写键（"没有等效"就是缺省，旧模型哈希逐位不变）。
      // 与 `forces` 同时出现：求解只读 `forces`，本字段只回答"它们从哪来"。
      ...(equivalentLoads.length === 0 ? {} : { equivalentLoads: [...equivalentLoads] }),
      // 面压力单独一个字段（面编号定方向，没有局部三分量语义）；空 Map 时不写键，
      // 没有面压力的模型 IR / inputHash 逐位不变。
      ...(facePressures.size === 0 ? {} : { facePressures: [...facePressures.values()] }),
      // 温度荷载单独一个字段：不折进 elementLoads（温度是约束应变，不是 N/m）。
      // 空 Map 时不写这个键：IR 的"没有温度荷载"就是缺省，
      // 造一个 [] 出来只会让没有温度的模型也改 inputHash。
      ...(temperatures.size === 0 ? {} : { temperatureLoads: [...temperatures.values()] }),
      // 初始应变与温度并列：两者都是约束应变、互不覆盖（内核一致节点荷载相加）。
      ...(initialStrains.size === 0 ? {} : { initialStrainLoads: [...initialStrains.values()] }),
      // 面内初始应变（壳 / 膜）单独一个字段：与杆系 eps0 的单元类型 / 内核入口不同，
      // 合并会让适配层与 IR 校验都要先拆。空 Map 时不写键，旧模型 inputHash 不变。
      ...(initialStrains2D.size === 0
        ? {}
        : { initialStrain2DLoads: [...initialStrains2D.values()] }),
      // 强制节点位移按工况携带；空 Map 时不写该键（缺省 = 本工况没有指定位移）。
      // 累加后全零的结点不写：它对结果没有任何作用，"施加了一个 0 位移"与
      // "没有指定"在约束装配里等价，写出来只会让哈希多一个无意义的键。
      ...(prescribed.size === 0
        ? {}
        : { prescribedDisplacements: prescribedDisplacementsOf(prescribed, dofs) }),
      // timeSeries 为 undefined 时不写这个键：IR 的"没有时程荷载"就是缺省。
      ...(timeSeries === undefined ? {} : { timeSeries }),
      // 地面运动同理：缺省 = 没有地面运动，适配层不会调用任何地面运动入口，
      // 既有模型（没有该字段）的 inputHash 与求解结果逐位不变。
      ...(groundMotion === undefined ? {} : { groundMotion }),
      // gravity 为 0 时不写这个键：IR 的"没有自重"就是缺省，
      // 造一个 0 出来只会让零贡献的工况看起来也启用了自重。
      ...(gravityTotal === 0 ? {} : { gravity: gravityTotal }),
    }
    cases.push(withCaseIdentity(payload, analysisCase, massSource))
    if (gravityTotal !== 0) gravityPatternsByCase.set(name, gravitySources)
  }

  if (u2fRuntime.stats.faceCount > 0) {
    const s = u2fRuntime.stats
    loadWarnings.push({
      code: 'u2f-load-equivalent',
      message:
        `U2F 节点等效导荷（ADR-0098）：共 ${s.faceCount} 面次（累计面积 ${s.areaSum.toFixed(3)} m²）` +
        '按三角剖分守恒权重折算为结构节点集中力/移轴力偶（力与力矩严格守恒，虚面不参与刚度）。' +
        `其中孤儿角点 ${s.orphanCornerCount} 个（涉及 ${s.orphanFaceCount} 面次），` +
        `最大移轴距离 ${s.maxShiftDistance.toFixed(4)} m。` +
        (s.nonConvexFaceCount > 0
          ? `注意：有 ${s.nonConvexFaceCount} 面次为非凸面，请复核其几何划分。`
          : '') +
        '说明：节点等效导荷不模拟虚面传力带的梁跨内局部弯曲分布，整体内力与反力按静力等效平衡。',
    })
  }

  return { cases, gravityPatternsByCase, infos, warnings: loadWarnings }
}

/**
 * 时程荷载的施加点：**构件端点** → 派生结点号。
 *
 * 与支座 / 结点荷载共用 {@link resolveAnchor}（ADR-0017 §七）：按端点坐标的
 * `nodeKey` 落到已派生出的结点上，落不到就显式失败（绝不新建孤立结点）。
 * 端点只认 `i` / `j`（第一个 / 最后一个控制点）。
 *
 * 为什么不是记结点号：结点号由"构件 → 控制点 → 坐标合并"的**顺序**决定，
 * 增删构件会让同一批结点整体重新编号。按结点号锚定的时程荷载会悄悄作用到
 * 另一根构件上，而且没有任何报错。构件端点才是稳定的文档实体。
 */
function resolveTimeSeriesTarget(
  entry: Readonly<Record<string, unknown>>,
  label: string,
  members: ReadonlyMap<number, StructMember>,
  context: AnchorContext,
): { readonly node: number; readonly member: number; readonly end: MemberEnd } {
  const target: unknown = entry['target']
  if (!isRecord(target)) {
    throw new Error(
      `timeseries-target-missing: ${label} 缺少施加点 target（构件端点）：` +
        '请给出 { target: { member: 构件 id, end: "i" | "j" }, ... }。' +
        `可用构件：${describeAvailableMembers(members)}。`,
    )
  }
  const memberId: unknown = target['member']
  if (
    typeof memberId !== 'number' ||
    !Number.isInteger(memberId) ||
    memberId <= 0 ||
    !members.has(memberId)
  ) {
    throw new Error(
      `timeseries-target-member-missing: ${label} 的施加点引用构件 ${describeValue(memberId)}，` +
        '它不在当前文档中；时程荷载锚在构件端点上（ADR-0017 §七），请修正引用。' +
        `可用构件：${describeAvailableMembers(members)}。`,
    )
  }
  const member = members.get(memberId)
  if (member !== undefined && isLoadOnlyMember(member)) {
    throw new Error(
      `timeseries-target-load-only: ${label} 的施加点落在构件 ${String(memberId)} 的端点上，` +
        '但它是只导荷的面（surface.behavior = none，不参与刚度、不派生单元）：时程荷载没有可作用的结点。' +
        '请改到周边框架的端点，或把该构件的 surface.behavior 改成 shell。',
    )
  }
  const end: unknown = target['end']
  if (end !== 'i' && end !== 'j') {
    throw new Error(
      `timeseries-target-end-invalid: ${label} 的 target.end=${describeValue(end)} 不被识别；` +
        '可用值：i（第一个控制点）/ j（最后一个控制点）。',
    )
  }
  const anchor = resolveAnchor(members, context, memberId, end, `${label} 的施加点`)
  // 断言说明：`end` 已通过 i/j 守卫，resolveAnchor 返回的 `end` 就是同一个值；
  // 这里只是把结论交给调用方（避免再判一次）。
  return { node: anchor.node, member: memberId, end: end as MemberEnd }
}

/**
 * 可用构件的可读清单（"找不到构件"时列出能填什么，而不是只说找不到）。
 *
 * 与文档校验器同一口径（上限 12 个 + 总数），错误消息因此可以直接对照。
 */
function describeAvailableMembers(members: ReadonlyMap<number, StructMember>): string {
  const ids = [...members.keys()].sort((a, b) => a - b)
  if (ids.length === 0) return '（文档里没有任何构件）'
  const shown = ids.slice(0, 12).map((id) => {
    const kind = members.get(id)?.kind
    return `#${id}${typeof kind === 'string' ? ` ${kind}` : ''}`
  })
  const more = ids.length > shown.length ? ` …（共 ${ids.length} 个构件）` : ''
  return `${shown.join('、')}${more}`
}

/**
 * 新式时程荷载：`spec.timeHistoryLoads`（「荷载样式 + 时程函数」）→ IR。
 *
 * ## 映射
 *
 * 对每条绑定：
 *  - 解析 `pattern` / `function`（按名字，名字是身份键）；
 *  - 逐条读取样式里的 **NodalLoad**，按构件端点解析成派生结点号
 *    （与结点荷载 / 旧时程荷载共用 `resolveAnchor`）；
 *  - 每个非零分量生成一条 IR `TimeSeriesLoad`：
 *    `幅值 = 荷载分量 × 函数波形 × scale`。
 *
 * `const` / `linear` 的 a（以及 linear 的 b）乘幅值；`trig` 只乘 a（周期 / 相位
 * 是波形的形状，不随荷载大小变化）；`table` 逐点乘幅值。同一结点 / 自由度被
 * 多条绑定命中时产生多条 IR —— 内核 `addPattern` / `addPatternTable` 是**叠加**
 * 语义，与"同一结点同自由度多条叠加"的要求一致。
 *
 * 样式里出现线 / 面 / 温度 / 应变 / 强制位移时**显式失败**（不静默忽略）：
 * 漏施加一类荷载会得到"看起来算完、实际偏小"的结果。
 */
function deriveTimeSeriesFromFunctions(
  entries: readonly TimeHistoryPatternLoad[],
  caseName: string,
  patterns: readonly (LoadPattern | LoadPatternV7)[],
  timeFunctions: readonly TimeFunction[],
  members: ReadonlyMap<number, StructMember>,
  context: AnchorContext,
  dofs: number,
): readonly TimeSeriesLoad[] | undefined {
  if (entries.length === 0) return undefined

  const patternByName = new Map<string, LoadPattern | LoadPatternV7>()
  for (const pattern of patterns) {
    const name: unknown = pattern['name']
    if (typeof name !== 'string' || name.length === 0) continue
    if (!patternByName.has(name)) patternByName.set(name, pattern)
  }
  const functionByName = indexTimeFunctionsByName(timeFunctions)
  const waveformCache = new Map<string, TimeFunctionWaveform>()
  const waveformOf = (timeFunction: TimeFunction): TimeFunctionWaveform => {
    const cached = waveformCache.get(timeFunction.name)
    if (cached !== undefined) return cached
    const normalized = normalizeTimeFunctionWaveform(
      timeFunction,
      `时程函数 ${JSON.stringify(timeFunction.name)}`,
    )
    waveformCache.set(timeFunction.name, normalized)
    return normalized
  }

  const loads: TimeSeriesLoad[] = []
  entries.forEach((entry, index) => {
    const label = `时程工况 ${JSON.stringify(caseName)} 的 spec.timeHistoryLoads 第 ${index + 1} 项`
    if (!isRecord(entry)) {
      throw new Error(
        `time-history-load-invalid: ${label} 必须是对象（实际 ${describeValue(entry)}）；` +
          '应为 { pattern, function, scale? }。',
      )
    }
    const patternName: unknown = entry['pattern']
    if (typeof patternName !== 'string' || patternName.trim() === '') {
      throw new Error(
        `time-history-pattern-missing: ${label} 缺少非空字符串 pattern（荷载样式名）；` +
          `现有样式：${describePatternNames(patterns)}。`,
      )
    }
    const pattern = patternByName.get(patternName)
    if (pattern === undefined) {
      throw new Error(
        `time-history-pattern-missing: ${label} 引用了不存在的荷载样式 ` +
          `${JSON.stringify(patternName)}；现有样式：${describePatternNames(patterns)}。`,
      )
    }
    const functionName: unknown = entry['function']
    if (typeof functionName !== 'string' || functionName.trim() === '') {
      throw new Error(
        `time-history-function-missing: ${label} 缺少非空字符串 function（时程函数名）；` +
          `现有函数：${describeTimeFunctionNames(timeFunctions)}。`,
      )
    }
    const timeFunction = functionByName.get(functionName)
    if (timeFunction === undefined) {
      throw new Error(
        `time-history-function-missing: ${label} 引用了不存在的时程函数 ` +
          `${JSON.stringify(functionName)}；现有函数：${describeTimeFunctionNames(timeFunctions)}。`,
      )
    }
    const rawScale: unknown = entry['scale']
    const scale = rawScale === undefined ? 1 : rawScale
    if (typeof scale !== 'number' || !Number.isFinite(scale) || scale === 0) {
      throw new Error(
        `time-history-scale-invalid: ${label} 的 scale=${describeValue(rawScale)} 非法：` +
          '系数必须是有限的非零数（缺省 1；0 等于不施加该荷载，会在结果里静默消失）。',
      )
    }
    const waveform = waveformOf(timeFunction)

    const rawLoads: unknown = pattern['loads']
    if (!Array.isArray(rawLoads)) {
      throw new Error(
        `time-history-pattern-loads-invalid: ${label} 引用的荷载样式 ` +
          `${JSON.stringify(patternName)} 的 loads 不是数组（实际 ${describeValue(rawLoads)}）。`,
      )
    }
    let nodalCount = 0
    const loadCountBefore = loads.length
    for (const [loadIndex, load] of rawLoads.entries()) {
      if (!isRecord(load)) {
        throw new Error(
          `time-history-pattern-loads-invalid: ${label} 引用的荷载样式 ` +
            `${JSON.stringify(patternName)} 里有一条荷载不是对象（实际 ${describeValue(load)}）。`,
        )
      }
      const kind: unknown = load['kind']
      if (kind !== 'nodal') {
        throw new Error(
          `time-history-pattern-kind-unsupported: ${label} 引用的荷载样式 ` +
            `${JSON.stringify(patternName)} 含 ${describeValue(kind)} 荷载；` +
            '时程荷载暂只支持**节点荷载**样式。请把时程荷载拆到只含 nodal 荷载的样式，' +
            '或把这些荷载改写成等效节点时程荷载（不做自动等效，避免静默近似）。',
        )
      }
      nodalCount += 1

      let rawComponents: unknown = load['components']
      if (!isRecord(rawComponents)) {
        throw new Error(
          `nodal-load-invalid: ${label} 引用的样式 ${JSON.stringify(patternName)} 里有一条节点荷载缺少 ` +
            `components（实际 ${describeValue(rawComponents)}）；请按 { fx, fy, fz, mx, my, mz } 给出。`,
        )
      }
      let targetNode: number
      if (context.v8 !== undefined && 'joint' in load) {
        const resolved = resolveV8LoadJoint(
          context,
          load['joint'],
          pattern.id,
          loadIndex,
          'nodal',
          `${label} 的节点荷载（样式 ${JSON.stringify(patternName)}）`,
        )
        if (resolved === undefined) continue
        targetNode = resolved.node
        rawComponents =
          resolved.axes === undefined
            ? rawComponents
            : rotateNodalComponentsToGlobal(
                rawComponents as NodalLoadComponents,
                resolved.axes,
                `结点 ${resolved.joint} 的结点荷载`,
              )
      } else {
        // 施加点与结点荷载同一套锚定：构件端点 → 派生结点（ADR-0017 §七）。
        const anchor = resolveAnchor(
          members,
          context,
          load['member'],
          load['end'],
          `${label} 的节点荷载（样式 ${JSON.stringify(patternName)}）`,
        )
        targetNode = anchor.node
      }
      const components = rawComponents as Record<string, unknown>
      for (const [dof, key] of NODAL_COMPONENT_KEYS.entries()) {
        const raw: unknown = components[key]
        if (raw === undefined) continue
        if (typeof raw !== 'number' || !Number.isFinite(raw)) {
          throw new Error(
            `nodal-load-invalid: ${label} 引用的样式 ${JSON.stringify(patternName)} 的分量 ` +
              `${key}=${describeValue(raw)} 不是有限数值；NaN / Infinity 会产生无意义的时程。`,
          )
        }
        if (raw === 0) continue
        const amplitude = raw * scale
        if (!Number.isFinite(amplitude)) {
          throw new Error(
            `load-factor-overflow: ${label} 引用的样式 ${JSON.stringify(patternName)} 的分量 ` +
              `${key}（${formatNumber(raw)}）乘 scale（${formatNumber(scale)}）后不是有限数值。`,
          )
        }
        appendScaledSeries(loads, waveform, targetNode, dof, amplitude, label, dofs)
      }
    }
    if (nodalCount === 0) {
      throw new Error(
        `time-history-pattern-no-nodal: ${label} 引用的荷载样式 ${JSON.stringify(patternName)} 里` +
          '没有节点荷载（loads 为空或只有其它种类）：该绑定不会产生任何时程外力。',
      )
    }
    if (loads.length === loadCountBefore) {
      throw new Error(
        `time-history-pattern-no-effective-load: ${label} 引用的荷载样式 ` +
          `${JSON.stringify(patternName)} 的所有节点荷载分量都是 0，这条绑定不产生时程外力；` +
          '请补上非零分量，或删除这条绑定。',
      )
    }
  })
  return loads.length === 0 ? undefined : loads
}

/**
 * 把「函数波形 × 幅值」写成一条 IR `TimeSeriesLoad`。
 *
 * 幅值只乘**形状的系数**：`const` 的 a、`linear` 的 a/b、`trig` 的 a、`table` 的
 * 每个 a；`trig` 的周期 b / 相位 c 不动（它们描述形状，不随荷载大小缩放）。
 */
function appendScaledSeries(
  loads: TimeSeriesLoad[],
  waveform: TimeFunctionWaveform,
  node: number,
  dof: number,
  scale: number,
  label: string,
  dofs: number,
): void {
  if (dof >= dofs) {
    throw new Error(
      `timeseries-dof-out-of-range: ${label} 的节点荷载分量对应自由度 ${dof}，` +
        `但模型每结点只有 dofs=${String(dofs)} 个自由度；派生不做静默截断。` +
        '请把规则 dofs 设为 6，或删除该分量。',
    )
  }
  const kind = waveform.kind
  if (kind === 'table') {
    const points = waveform.points
    if (points === undefined) {
      throw new Error(
        `time-function-invalid: ${label} 的 table 波形缺少采样点（内部不一致）；请报告这个缺陷。`,
      )
    }
    loads.push({
      node,
      dof,
      kind,
      points: points.map((point) => ({ t: point.t, a: point.a * scale })),
    })
    return
  }
  const a = waveform.a
  if (a === undefined || !Number.isFinite(a)) {
    throw new Error(
      `time-function-a-invalid: ${label} 的函数波形是 ${kind}（闭式），但缺少有限的 a。`,
    )
  }
  if (kind === 'trig') {
    const b = waveform.b
    if (b === undefined) {
      throw new Error(
        `time-function-period-invalid: ${label} 的 trig 波形缺少正的周期 b。`,
      )
    }
    loads.push({
      node,
      dof,
      kind,
      a: a * scale,
      b,
      ...(waveform.c === undefined ? {} : { c: waveform.c }),
    })
    return
  }
  if (kind === 'linear') {
    loads.push({ node, dof, kind, a: a * scale, b: (waveform.b ?? 0) * scale })
    return
  }
  loads.push({ node, dof, kind: 'const', a: a * scale })
}

/** 可用样式名的可读清单（错误消息里告诉用户能填什么）。 */
function describePatternNames(patterns: readonly (LoadPattern | LoadPatternV7)[]): string {
  const names = patterns
    .map((pattern) => pattern['name'])
    .filter((name): name is string => typeof name === 'string' && name.length > 0)
  return names.length === 0 ? '（空）' : names.map((name) => JSON.stringify(name)).join('、')
}

/** 可用时程函数名的可读清单。 */
function describeTimeFunctionNames(timeFunctions: readonly TimeFunction[]): string {
  const names = timeFunctions
    .map((timeFunction) => timeFunction['name'])
    .filter((name): name is string => typeof name === 'string' && name.length > 0)
  return names.length === 0 ? '（空）' : names.map((name) => JSON.stringify(name)).join('、')
}

/**
 * 文档工况的 `timeSeries` → IR 的 `TimeSeriesLoad[]`。
 *
 * ## 施加点解析（v4 时程荷载的关键规则）
 *
 *  - **有 `target`**：按构件端点解析成派生结点号（{@link resolveTimeSeriesTarget}）。
 *    找不到构件 / 端点 / 落不到已派生结点时**显式失败并列出可用构件**；
 *  - **只有 `node`**（旧文档）：按结点号回退（`nodeCoords` 校验存在性），
 *    并记一条 `timeseries-node-legacy` info。文档校验器对缺 `target` 报 error，
 *    所以这只是"直接调派生"时的兼容读入口；
 *  - **两者都有**：施加点按 `target` 算；`node` 被当作"上一次解析到的结点号"，
 *    与本次解析结果不同就在 `infos` 里记 `timeseries-node-remapped`
 *    （"由 X 变为 Y"）——不报错，这是正常的派生结果，但用户必须能发现
 *    "改了构件后这条荷载的作用点变了"。
 *
 * 时程荷载与静态荷载的来路不同：静态荷载按"样式 × 系数"展开，时程荷载是
 * 直接作用在结点自由度上的时间函数，没有样式、也没有系数。所以这里只做
 * 校验 + 解析 + 转写，不做缩放。
 *
 * `timeSeries: []` 返回 `undefined`：空数组等于"声明了但没有荷载"，与没有该字段
 * 同义（时程分析会因整份模型没有可跑的时间序列而显式失败，而不是静默算 0）。
 */
function deriveTimeSeries(
  loadCase: AnalysisCase,
  caseName: string,
  members: ReadonlyMap<number, StructMember>,
  nodeCoords: NodeCoordinateMap,
  context: AnchorContext,
  dofs: number,
  infos: DerivationInfo[],
  patterns: readonly (LoadPattern | LoadPatternV7)[],
  timeFunctions: readonly TimeFunction[],
): readonly TimeSeriesLoad[] | undefined {
  // 只有 time-history 工况带时程输入；其它类型即使给了也不会被读成时程荷载。
  if (loadCase.type !== 'time-history') return undefined
  const spec = loadCase.spec
  // 新旧字段互斥：同时给会让同一批激励被施加两次（内联一次、函数一次），
  // 结果直接错。文档校验已报；派生是公开入口，再挡一次。
  const hasLegacy = spec.loads !== undefined || spec.groundMotion !== undefined
  const hasFunction =
    spec.timeHistoryLoads !== undefined || spec.groundMotionFunction !== undefined
  if (hasLegacy && hasFunction) {
    throw new Error(
      `case-time-history-input-mode-mixed: 时程工况 ${JSON.stringify(caseName)} 同时给了 legacy ` +
        '逐点输入（spec.loads / spec.groundMotion）与新式「样式 + 函数」输入' +
        '（spec.timeHistoryLoads / spec.groundMotionFunction）；两套输入会让同一批激励被' +
        '**施加两次**，时程结果直接错。请二选一。',
    )
  }
  if (spec.timeHistoryLoads !== undefined) {
    return deriveTimeSeriesFromFunctions(
      spec.timeHistoryLoads,
      caseName,
      patterns,
      timeFunctions,
      members,
      context,
      dofs,
    )
  }
  // 时程外载在 v4 的 `spec.loads`（ADR-0024 §1），不是工况顶层的 `timeSeries`。
  const raw: unknown = spec.loads
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) {
    throw new Error(
      `document-malformed: 荷载工况 ${caseName} 的 timeSeries 必须是数组（实际 ${describeValue(raw)}）；` +
        '每一项是 { target: { member, end }, dof, kind: "const" | "linear" | "trig", a, b?, c? }。',
    )
  }
  if (raw.length === 0) return undefined

  const loads: TimeSeriesLoad[] = []
  raw.forEach((entry, index) => {
    const label = `荷载工况 ${caseName} 的时间序列荷载第 ${index} 项`
    if (!isRecord(entry)) {
      throw new Error(
        `document-malformed: ${label} 必须是对象（实际 ${describeValue(entry)}）；` +
          '请按 { target: { member, end }, dof, kind, a, b?, c? } 给出。',
      )
    }
    // ── 施加点 ────────────────────────────────────────────────
    const hasTarget = entry['target'] !== undefined
    const memo = entry['node']
    let node: number
    let anchorText: string
    if (hasTarget) {
      const anchor = resolveTimeSeriesTarget(entry, label, members, context)
      node = anchor.node
      anchorText = `构件 ${anchor.member} 的 ${anchor.end} 端`
      if (typeof memo === 'number' && Number.isInteger(memo) && memo > 0) {
        if (memo !== node) {
          infos.push({
            code: 'timeseries-node-remapped',
            message:
              `${label} 的施加点（${anchorText}）现在解析到派生结点 ${node}，` +
              `与文档里记录的结点号 ${memo} 不同（上一次派生是 ${memo}）。` +
              '作用点以构件端点为准；结点号只是备忘，改构件后它会跟着变。',
            member: anchor.member,
          })
        }
      }
    } else {
      if (typeof memo !== 'number' || !Number.isInteger(memo) || memo <= 0) {
        throw new Error(
          `timeseries-target-missing: ${label} 既没有施加点 target（构件端点），` +
            `也没有合法的 node=${describeValue(memo)}；` +
            '请给出 { target: { member: 构件 id, end: "i" | "j" }, ... }。' +
            `可用构件：${describeAvailableMembers(members)}。`,
        )
      }
      if (!nodeCoords.has(memo)) {
        throw new Error(
          `timeseries-node-missing: ${label} 引用了不存在的结点 ${String(memo)}；` +
            '文档层没有结点实体，node 是**派生后**的分析结点号（由构件几何合并得到）。' +
            '请改用构件端点 target，或核对构件端点坐标与结点合并顺序。',
        )
      }
      node = memo
      anchorText = `旧结点号 ${memo}`
      infos.push({
        code: 'timeseries-node-legacy',
        message:
          `${label} 只有 node=${memo}，没有 target（构件端点）：这次按派生结点号 ${memo} 施加。` +
          '增删构件会改变结点合并顺序，这条荷载可能悄悄指向另一个结点；' +
          '请改成 { target: { member, end } }（界面与文档校验器都要求 target）。',
      })
    }
    const dof: unknown = entry['dof']
    if (typeof dof !== 'number' || !Number.isInteger(dof) || dof < 0 || dof >= dofs) {
      throw new Error(
        `timeseries-dof-invalid: ${label} 的 dof=${describeValue(dof)} 超出模型每结点自由度 ` +
          `${String(dofs)}（可用 0…${String(dofs - 1)}：uX/uY/uZ/θX/θY/θZ）；` +
          '内核会按自由度下标直接取荷载，越界会静默落在别的分量上。',
      )
    }
    const kind: unknown = entry['kind']
    if (!isTimeSeriesKind(kind)) {
      throw new Error(
        `timeseries-kind-invalid: ${label} 的 kind=${describeValue(kind)} 不被识别；` +
          '可用值：const（常量 a）/ linear（a + b·t）/ trig（a·sin(2πt/b + c)）/ ' +
          'table（离散表格，用 points）。',
      )
    }
    // 表格波形（ADR-0026 §①）：只按 points 求值，闭式参数不参与计算。
    // 混填在文档校验期已经报过，这里是"直接调派生"时的第二道门。
    if (kind === 'table') {
      const mixed = ['a', 'b', 'c'].filter((field) => entry[field] !== undefined)
      if (mixed.length > 0) {
        throw new Error(
          `timeseries-table-params: ${label} 是 table（表格）波形，但同时给了 ${mixed.join(' / ')}；` +
            'table 波形不看 a/b/c（只按 points 线性插值、区间外取端点值），' +
            '请删除 a/b/c 以免误导。',
        )
      }
      const points = tablePointsOf(entry['points'], label, TIMESERIES_TABLE_CODES)
      loads.push({ node, dof, kind, points })
      return
    }
    if (entry['points'] !== undefined) {
      throw new Error(
        `timeseries-points-unexpected: ${label} 的 kind=${kind} 不是 table，却给了 points；` +
          '闭式波形不使用采样点，points 会被静默忽略。' +
          "请改用 kind: 'table'，或删除 points。",
      )
    }
    const a: unknown = entry['a']
    if (typeof a !== 'number' || !Number.isFinite(a)) {
      throw new Error(
        `timeseries-a-invalid: ${label} 的 a=${describeValue(a)} 必须是有限数；` +
          'NaN / Infinity 会让整条位移历史变成 NaN，内核不会报错。',
      )
    }
    const b: unknown = entry['b']
    if (kind === 'trig') {
      if (typeof b !== 'number' || !Number.isFinite(b) || b <= 0) {
        throw new Error(
          `timeseries-period-invalid: ${label} 是 trig（简谐）荷载，但周期 b=${describeValue(b)} 不是正数；` +
            '简谐时程 a·sin(2πt/b + c) 的周期必须 > 0（单位 s）。',
        )
      }
    } else if (b !== undefined && (typeof b !== 'number' || !Number.isFinite(b))) {
      throw new Error(
        `timeseries-slope-invalid: ${label} 是 linear（线性）荷载，但斜率 b=${describeValue(b)} 不是有限数；缺省为 0。`,
      )
    }
    const c: unknown = entry['c']
    if (c !== undefined && (typeof c !== 'number' || !Number.isFinite(c))) {
      throw new Error(
        `timeseries-phase-invalid: ${label} 的相位 c=${describeValue(c)} 不是有限数（单位 rad）；缺省为 0。`,
      )
    }
    loads.push({
      node,
      dof,
      kind,
      a,
      ...(b === undefined ? {} : { b }),
      ...(c === undefined ? {} : { c }),
    })
  })
  return loads
}

/** 表格波形各错误码（时程荷载 / 地面运动共用规则、各自的码）。 */
interface TablePointCodes {
  readonly missing: string
  readonly tooFew: string
  readonly order: string
  readonly invalid: string
  readonly tooMany: string
}

const TIMESERIES_TABLE_CODES: TablePointCodes = {
  missing: 'timeseries-points-missing',
  tooFew: 'timeseries-points-too-few',
  order: 'timeseries-points-order',
  invalid: 'timeseries-points-invalid',
  tooMany: 'timeseries-points-too-many',
}

const GROUNDMOTION_TABLE_CODES: TablePointCodes = {
  missing: 'groundmotion-points-missing',
  tooFew: 'groundmotion-points-too-few',
  order: 'groundmotion-points-order',
  invalid: 'groundmotion-points-invalid',
  tooMany: 'groundmotion-points-too-many',
}

/**
 * 表格采样点 → IR 的 `points`（校验 + 规范化一次完成）。
 *
 * 文档校验器已按同一套规则报过；派生这里再查一遍，因为"直接调派生"是
 * 契约允许的入口（`deriveAnalysisModel(doc)` 不要求先跑校验器）。规则与内核
 * `TimeSeries::table` 一致：**≥ 2 点、时间严格递增、全部有限、≤ 10000 点**。
 *
 * 时间非递增只报第一处：后面每一对都会接着逆序，把同一类问题重复 100 次
 * 只会淹没真正要改的那一处。
 *
 * 返回的 `points` 是只含 `{ t, a }` 的**新数组**：外部文档对象可能带别的字段，
 * 原样塞进 IR 会让 `inputHash` 把无关字段也算进去（改注释就丢缓存）。
 */
function tablePointsOf(
  raw: unknown,
  label: string,
  codes: TablePointCodes,
): readonly TimeSeriesPoint[] {
  if (raw === undefined) {
    throw new Error(
      `${codes.missing}: ${label} 是 table（表格）波形，但缺少 points；` +
        '请给出至少 2 个 { t, a } 采样点（t 单位 s，严格递增）。',
    )
  }
  if (!Array.isArray(raw)) {
    throw new Error(
      `${codes.missing}: ${label} 的 points 必须是数组（实际 ${describeValue(raw)}）；` +
        '每一项是 { t: 时刻(s), a: 幅值 }。',
    )
  }
  if (raw.length < 2) {
    throw new Error(
      `${codes.tooFew}: ${label} 的 points 只有 ${raw.length} 点；` +
        '表格波形至少需要 2 个采样点（少于 2 点无法定义插值区间）。',
    )
  }
  if (raw.length > MAX_TIME_SERIES_POINTS) {
    throw new Error(
      `${codes.tooMany}: ${label} 的 points 有 ${raw.length} 点，超过上限 ` +
        `${MAX_TIME_SERIES_POINTS} 点；表格逐点跨 wasm 边界传给内核，请先**重采样**` +
        '（而不是截断——截断会让分析窗内的波形静默变成另一段）。',
    )
  }
  const points: TimeSeriesPoint[] = []
  let previous: number | undefined
  raw.forEach((point, index) => {
    const position = `${label} 的 points 第 ${index + 1} 点`
    if (!isRecord(point)) {
      throw new Error(
        `${codes.invalid}: ${position}不是对象（实际 ${describeValue(point)}）；每点应为 { t, a }。`,
      )
    }
    const t: unknown = point['t']
    const a: unknown = point['a']
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      throw new Error(
        `${codes.invalid}: ${position}的 t=${describeValue(t)} 不是有限数（单位 s，必须递增）。`,
      )
    }
    if (typeof a !== 'number' || !Number.isFinite(a)) {
      throw new Error(
        `${codes.invalid}: ${position}的 a=${describeValue(a)} 不是有限数；` +
          'NaN / Infinity 会让整条位移历史变成 NaN，内核不会报错。',
      )
    }
    if (previous !== undefined && t <= previous) {
      throw new Error(
        `${codes.order}: ${label} 的 points 时间必须严格递增：第 ${index + 1} 点 ` +
          `t=${formatNumber(t)} 不大于第 ${index} 点 t=${formatNumber(previous)}（第一处逆序）；` +
          '请按 t 升序重排，并删除重复时刻。',
      )
    }
    previous = t
    points.push({ t, a })
  })
  return points
}

/**
 * 文档工况的 `spec.groundMotion` → IR 的 `LoadCase.groundMotion`（ADR-0026 §②）。
 *
 * ## 单位（很容易混，所以写在这里而不是只写在 schema）
 *
 * 地面运动的 `a` / `points[].a` 是**基底加速度，单位 m/s²**；结点力时程的
 * `a` 是 **N / N·m**。两者含义不同（惯性效应 vs 外力），派生不做任何换算：
 * 内核按 `f_eff(t) = f_nodal(t) − M·r·a_g(t)` 用求解器实际使用的质量矩阵完成。
 *
 * ## 为什么不在这里拦"无密度"
 *
 * 材料可能在工况之后补上；在派生期把"暂时没有密度"报成错误，会让"先建模型、
 * 后补材料"的正常流程卡住。质量缺失由求解期显式失败（与内核 `[INVALID_MODEL]`
 * 同口径），见 femrs 适配层的 `#assertMass`。
 *
 * `dof` 只允许平动（UX/UY/UZ）：转动地面运动没有工程含义，文档与 IR 都不接受。
 */
function deriveGroundMotion(
  loadCase: AnalysisCase,
  caseName: string,
  timeFunctions: readonly TimeFunction[],
): GroundMotionLoad | undefined {
  // 与 `spec.loads` 同一入口约定：只有 time-history 工况读它。
  if (loadCase.type !== 'time-history') return undefined
  const spec = loadCase.spec
  if (spec.groundMotionFunction !== undefined) {
    // 新旧互斥：同时给等于同一个地面运动被施加两次（内联 + 函数），结果直接错。
    if (spec.groundMotion !== undefined) {
      throw new Error(
        `case-time-history-input-mode-mixed: 时程工况 ${JSON.stringify(caseName)} 同时给了 ` +
          'legacy 内联地面运动（spec.groundMotion）与新式地面加速度函数' +
          '（spec.groundMotionFunction）；请二选一（新文档用函数）。',
      )
    }
    return deriveGroundMotionFromFunction(
      spec.groundMotionFunction,
      caseName,
      timeFunctions,
    )
  }
  const raw: unknown = spec.groundMotion
  if (raw === undefined) return undefined
  const label = `荷载工况 ${JSON.stringify(caseName)} 的地面运动`
  if (!isRecord(raw)) {
    throw new Error(
      `groundmotion-invalid: ${label} 必须是对象（实际 ${describeValue(raw)}）；` +
        "应为 { dof: 'UX' | 'UY' | 'UZ', kind: 'const' | 'linear' | 'trig' | 'table', ... }。",
    )
  }
  const dof: unknown = raw['dof']
  if (!isGroundMotionDof(dof)) {
    throw new Error(
      `groundmotion-dof-invalid: ${label} 的 dof=${describeValue(dof)} 不被识别；` +
        '只支持平动方向 UX / UY / UZ（X / Y / Z 向基底加速度），' +
        '转动地面运动没有工程含义、内核会显式拒绝。',
    )
  }
  const kind: unknown = raw['kind']
  if (!isTimeSeriesKind(kind)) {
    throw new Error(
      `groundmotion-kind-invalid: ${label} 的 kind=${describeValue(kind)} 不被识别；` +
        '可用值：const（常量 a）/ linear（a + b·t）/ trig（a·sin(2πt/b + c)）/ ' +
        'table（离散表格，用 points）。',
    )
  }
  if (kind === 'table') {
    const mixed = ['a', 'b', 'c'].filter((field) => raw[field] !== undefined)
    if (mixed.length > 0) {
      throw new Error(
        `groundmotion-table-params: ${label} 是 table（表格）波形，但同时给了 ` +
          `${mixed.join(' / ')}；表格波形不看 a/b/c（只按 points 线性插值），` +
          '请删除 a/b/c 以免误导。',
      )
    }
    const points = tablePointsOf(raw['points'], label, GROUNDMOTION_TABLE_CODES)
    return { dof, kind, points }
  }
  if (raw['points'] !== undefined) {
    throw new Error(
      `groundmotion-points-unexpected: ${label} 的 kind=${kind} 不是 table，却给了 points；` +
        '闭式波形不使用采样点，points 会被静默忽略。请改用 table，或删除 points。',
    )
  }
  const a: unknown = raw['a']
  if (typeof a !== 'number' || !Number.isFinite(a)) {
    throw new Error(
      `groundmotion-a-invalid: ${label} 是 ${kind}（闭式波形），但 a=${describeValue(a)} ` +
        '不是有限数；地面运动的 a 是**基底加速度（m/s²）**，必须给出。',
    )
  }
  const b: unknown = raw['b']
  if (kind === 'trig') {
    if (typeof b !== 'number' || !Number.isFinite(b) || b <= 0) {
      throw new Error(
        `groundmotion-period-invalid: ${label} 是 trig（简谐）地面运动，但周期 ` +
          `b=${describeValue(b)} 不是正数；周期必须 > 0（单位 s）。`,
      )
    }
  } else if (b !== undefined && (typeof b !== 'number' || !Number.isFinite(b))) {
    throw new Error(
      `groundmotion-slope-invalid: ${label} 是 ${kind} 波形，但 b=${describeValue(b)} ` +
        '不是有限数；缺省为 0。',
    )
  }
  const c: unknown = raw['c']
  if (c !== undefined && (typeof c !== 'number' || !Number.isFinite(c))) {
    throw new Error(
      `groundmotion-phase-invalid: ${label} 的相位 c=${describeValue(c)} 不是有限数（单位 rad）；缺省为 0。`,
    )
  }
  return {
    dof,
    kind,
    a,
    ...(b === undefined ? {} : { b }),
    ...(c === undefined ? {} : { c }),
  }
}

/**
 * 新式地面加速度：`spec.groundMotionFunction`（方向 + 函数 + 系数）→ IR。
 *
 * 与 legacy 内联 `spec.groundMotion` 完全同口径：`a` / `points[].a` 的单位是
 * **基底加速度 m/s²**，派生不做质量换算（内核按 `−M·r·a_g` 处理）。
 * 系数只乘幅值 / 采样点；`trig` 的周期与相位是形状参数，不缩放。
 */
function deriveGroundMotionFromFunction(
  ref: GroundMotionFunctionRef,
  caseName: string,
  timeFunctions: readonly TimeFunction[],
): GroundMotionLoad {
  const label = `时程工况 ${JSON.stringify(caseName)} 的 spec.groundMotionFunction`
  if (!isRecord(ref)) {
    throw new Error(
      `groundmotion-function-invalid: ${label} 必须是对象（实际 ${describeValue(ref)}）；` +
        "应为 { dof: 'UX' | 'UY' | 'UZ', function: 时程函数名, scale?: 系数 }。",
    )
  }
  const dof: unknown = ref['dof']
  if (!isGroundMotionDof(dof)) {
    throw new Error(
      `groundmotion-function-dof-invalid: ${label} 的 dof=${describeValue(dof)} 不被识别；` +
        '只支持平动方向 UX / UY / UZ（X / Y / Z 向基底加速度）。',
    )
  }
  const functionName: unknown = ref['function']
  if (typeof functionName !== 'string' || functionName.trim() === '') {
    throw new Error(
      `groundmotion-function-missing: ${label} 缺少非空字符串 function（时程函数名）；` +
        `现有函数：${describeTimeFunctionNames(timeFunctions)}。`,
    )
  }
  const functionByName = indexTimeFunctionsByName(timeFunctions)
  const timeFunction = functionByName.get(functionName)
  if (timeFunction === undefined) {
    throw new Error(
      `groundmotion-function-missing: ${label} 引用了不存在的时程函数 ` +
        `${JSON.stringify(functionName)}；现有函数：${describeTimeFunctionNames(timeFunctions)}。`,
    )
  }
  const rawScale: unknown = ref['scale']
  const scale = rawScale === undefined ? 1 : rawScale
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale === 0) {
    throw new Error(
      `groundmotion-function-scale-invalid: ${label} 的 scale=${describeValue(rawScale)} 非法：` +
        '系数必须是有限的非零数（缺省 1；0 等于没有地面运动）。',
    )
  }
  const waveform = normalizeTimeFunctionWaveform(
    timeFunction,
    `时程函数 ${JSON.stringify(timeFunction.name)}`,
  )
  const kind = waveform.kind
  if (kind === 'table') {
    const points = waveform.points
    if (points === undefined) {
      throw new Error(
        `groundmotion-function-invalid: ${label} 的 table 波形缺少采样点（内部不一致）；请报告这个缺陷。`,
      )
    }
    return {
      dof,
      kind,
      points: points.map((point) => ({ t: point.t, a: point.a * scale })),
    }
  }
  const a = waveform.a
  if (a === undefined || !Number.isFinite(a)) {
    throw new Error(
      `groundmotion-function-invalid: ${label} 的函数波形是 ${kind}（闭式），但缺少有限的 a。`,
    )
  }
  if (kind === 'trig') {
    const b = waveform.b
    if (b === undefined) {
      throw new Error(
        `groundmotion-function-invalid: ${label} 的 trig 波形缺少正的周期 b。`,
      )
    }
    return {
      dof,
      kind,
      a: a * scale,
      b,
      ...(waveform.c === undefined ? {} : { c: waveform.c }),
    }
  }
  if (kind === 'linear') {
    return { dof, kind, a: a * scale, b: (waveform.b ?? 0) * scale }
  }
  return { dof, kind: 'const', a: a * scale }
}

/* ───────────────────────── 组合 → combinations ───────────────────────── */

/**
 * 荷载组合 → IR `LoadCombination`。
 *
 * 文档层按 `caseId` 索引、IR 按**工况名**索引，这里做唯一一次映射。
 * 悬空 `caseId`、非有限系数、同一工况重复给系数都显式失败——IR 的组合是
 * `Record<string, number>`，重复项只会在写入时静默覆盖。
 */
function deriveCombinations(
  input: readonly DocumentLoadCombination[],
  cases: readonly AnalysisCase[],
): readonly DocumentLoadCombination[] {
  const combinations: DocumentLoadCombination[] = []
  const seenNames = new Set<string>()
  const caseNames = new Set(cases.map((loadCase) => loadCase.name))

  for (const [index, combination] of input.entries()) {
    if (!isRecord(combination)) {
      throw new Error(
        `document-malformed: loadCombinations[${index}] 必须是荷载组合对象（实际 ${describeValue(combination)}）。`,
      )
    }
    const name: unknown = combination.name
    if (typeof name !== 'string' || name.length === 0) {
      throw new Error(
        `document-malformed: loadCombinations[${index}].name 必须是非空字符串（实际 ${describeValue(name)}）。`,
      )
    }
    if (seenNames.has(name)) {
      throw new Error(
        `combination-duplicate: 荷载组合重名 ${JSON.stringify(name)}；结果与计算书按组合名索引，` +
          '重名会静默合并成一条。请改成不同的名字。',
      )
    }
    seenNames.add(name)

    // 组合的 `kind` 是**求解语义**（ADR-0024 §4），不是展示分类：
    // 它决定结果怎么合成（线性叠加 / 包络 / 绝对值叠加 / SRSS），必须显式给。
    const kind: unknown = combination['kind']
    if (!isCombinationKind(kind)) {
      throw new Error(
        `combination-kind-invalid: 荷载组合 ${JSON.stringify(name)} 的 kind ${describeValue(kind)} 不被识别；` +
          '可用值：linear-add（线性叠加）/ envelope（包络）/ absolute-add（绝对值叠加）/ srss（仅模态 / 反应谱）。' +
          '组合方式决定数值怎么合成，不能缺省成某一种。',
      )
    }

    const rawFactors: unknown = combination.factors
    if (!isRecord(rawFactors)) {
      throw new Error(
        `document-malformed: 荷载组合 ${name} 的 factors 必须是「工况名 → 系数」对象` +
          `（实际 ${describeValue(rawFactors)}）。`,
      )
    }
    const factors: [string, number][] = []
    for (const [caseName, rawFactor] of Object.entries(rawFactors)) {
      if (!caseNames.has(caseName)) {
        const available = cases.map((loadCase) => JSON.stringify(loadCase.name)).join('、')
        throw new Error(
          `combination-case-missing: 荷载组合 ${JSON.stringify(name)} 引用了不存在的荷载工况 ` +
            `${JSON.stringify(caseName)}；组合系数按工况名绑定，工况被删掉/改名后组合必须同步修正。` +
            `现有工况：${available || '（空）'}。`,
        )
      }
      if (typeof rawFactor !== 'number' || !Number.isFinite(rawFactor)) {
        throw new Error(
          `combination-factor-invalid: 荷载组合 ${name} 对工况 ${caseName} 的系数 ` +
            `${describeValue(rawFactor)} 不是有限数值；NaN 会让整条组合结果失效。`,
        )
      }
      if (rawFactor === 0) {
        throw new Error(
          `combination-factor-invalid: 荷载组合 ${name} 对工况 ${caseName} 的系数是 0；` +
            '0 系数等于该项不参与组合，会让组合静默少算一项。不参与请从 factors 里删掉。',
        )
      }
      factors.push([caseName, rawFactor])
    }
    if (factors.length === 0) {
      throw new Error(
        `combination-factors-empty: 荷载组合 ${name} 没有任何分项（factors 为空）；` +
          '空组合在求解时不会产出结果、从结果里静默消失。请补上参与组合的工况与系数，或删除该组合。',
      )
    }

    // 规范类别与 RSA 合成规则都是**影响结果的输入**（类别决定规范口径，
    // 规则决定幅值半径怎么合成），派生不能把它们丢掉——否则 IR / inputHash
    // 与文档分叉，改字段不会让旧结果过期。
    const rawCategory: unknown = combination['category']
    if (rawCategory !== undefined && !isCombinationCategory(rawCategory)) {
      throw new Error(
        `combination-category-invalid: 荷载组合 ${JSON.stringify(name)} 的规范类别 ` +
          `${describeValue(rawCategory)} 不被识别；不声明类别请省略该字段。`,
      )
    }
    const rawResponseSpectrumRule: unknown = combination['responseSpectrumRule']
    if (
      rawResponseSpectrumRule !== undefined &&
      !isCombinationResponseSpectrumRule(rawResponseSpectrumRule)
    ) {
      throw new Error(
        `combination-response-spectrum-rule-invalid: 荷载组合 ${JSON.stringify(name)} 的 ` +
          `responseSpectrumRule=${describeValue(rawResponseSpectrumRule)} 不被识别；` +
          '可用值：linear-sum-abs / srss / srss-0.85。',
      )
    }

    // Object.fromEntries 用 DefineOwnProperty 写入，工况名恰好是 `__proto__` 时
    // 也不会改到原型链；普通对象字面量赋值做不到这一点。
    combinations.push({
      name,
      kind,
      ...(rawCategory === undefined ? {} : { category: rawCategory }),
      ...(rawResponseSpectrumRule === undefined
        ? {}
        : { responseSpectrumRule: rawResponseSpectrumRule }),
      factors: Object.fromEntries(factors),
    })
  }

  return combinations

}

/* ───────────────────── 施工阶段子模型（ADR-0022 §二） ───────────────────── */

/**
 * 施工阶段里**按组**声明的来源（ADR-0036）。
 *
 * 不进 IR、不进阶段哈希：它只是"这条阶段的这个增量集合来自哪些编组"的
 * 可读溯源，供界面 / 报告显示；求解器看到的是展开后的构件 id。
 */
interface StageGroupSource {
  readonly activateGroups: readonly number[]
  readonly deactivateGroups: readonly number[]
}

/** 施工阶段按组展开的结果：规范化后的工况表 + 每条阶段的编组来源。 */
interface StagedGroupExpansion {
  /**
   * 规范化后的工况表。
   *
   * 没有任何 `activateGroups` / `deactivateGroups` 时**返回原数组与同样的对象**
   * （不是逐条复制）：没有按组阶段的文档，IR 必须逐位不变。
   */
  readonly loadCases: readonly DocumentLoadCase[]
  /** 工况下标 → 每条阶段的编组来源（与 `spec.stages` 同序；无组时缺省）。 */
  readonly sourcesByCaseIndex: ReadonlyMap<number, readonly StageGroupSource[]>
}

/** 组 id → 成员 id（来自当前文档的 `member.groupIds`，ADR-0035 单一真相源）。 */
function groupMemberIndex(
  members: readonly StructMember[],
  groups: readonly Group[],
): {
  readonly explicitGroupById: ReadonlyMap<number, Group>
  readonly memberIdsByGroup: ReadonlyMap<number, readonly number[]>
} {
  const explicitGroupById = new Map<number, Group>()
  for (const group of groups) {
    if (!isRecord(group)) continue
    const id: unknown = group.id
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue
    if (groupMembershipOf(group) !== 'explicit') continue
    explicitGroupById.set(id, group)
  }
  const memberIdsByGroup = new Map<number, number[]>()
  for (const member of members) {
    if (!isRecord(member)) continue
    const memberId: unknown = member.id
    if (typeof memberId !== 'number' || !Number.isInteger(memberId) || memberId <= 0) continue
    const raw: unknown = member.groupIds
    if (!Array.isArray(raw)) continue
    for (const value of raw) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) continue
      const list = memberIdsByGroup.get(value)
      if (list === undefined) memberIdsByGroup.set(value, [memberId])
      else list.push(memberId)
    }
  }
  return { explicitGroupById, memberIdsByGroup }
}

/**
 * 把施工阶段里的 `activateGroups` / `deactivateGroups` 展开成构件 id（ADR-0036）。
 *
 * ## 为什么在派生期展开，而不是在文档里存展开结果
 *
 * 成员关系的单一真相源是 `DocumentMember.groupIds`（ADR-0035 D2）。若文档里
 * 另存一份展开后的成员列表，改组 / 删构件 / 撤销时就要同步两份镜像；任何一处
 * 漏改都会让"阶段到底装了什么"与"组里现在有谁"永久分叉，且不会报错。
 * 派生是纯函数、每次从当前文档重算，展开结果天然不会过期。
 *
 * ## 规范化口径（为了"按组"与"手写 id"逐位一致）
 *
 * 展开后的成员与同阶段手写的 `activates` / `deactivates` **取并集、去重、升序**；
 * 规范化后的阶段对象写回 IR 的 `staged-construction` 工况 `spec`（所以在 IR 里
 * 看到的只有真实构件 id，不再有编组字段）。手写 id 的文档本来就没有编组字段，
 * 因此同一条阶段序列的两种写法会得到**同一个 IR 与同一个 inputHash**。
 *
 * 没有编组字段的阶段 / 工况**原样返回**（不复制、不改顺序）：没有按组阶段的
 * 文档，IR 与改造前逐位一致。
 */
function expandStagedGroupReferences(
  loadCases: readonly DocumentLoadCase[],
  members: readonly StructMember[],
  groups: readonly Group[],
  links: readonly (DocumentLink | DocumentMemberV8)[],
): StagedGroupExpansion {
  const stagedIndexes: number[] = []
  for (const [index, loadCase] of loadCases.entries()) {
    if (isRecord(loadCase) && loadCase.type === 'staged-construction') stagedIndexes.push(index)
  }
  if (stagedIndexes.length === 0) return { loadCases, sourcesByCaseIndex: new Map() }

  const { explicitGroupById, memberIdsByGroup } = groupMemberIndex(members, groups)
  const memberById = new Map<number, StructMember>()
  for (const member of members) {
    if (!isRecord(member)) continue
    const id: unknown = member.id
    if (typeof id === 'number' && Number.isInteger(id) && id > 0 && !memberById.has(id)) {
      memberById.set(id, member)
    }
  }

  const groupLabelOf = (groupId: number): string => {
    const group = explicitGroupById.get(groupId)
    const name = group !== undefined && typeof group.name === 'string' ? group.name : '?'
    return `编组 ${groupId}（${name}）`
  }

  const readPositiveIds = (raw: unknown, stageLabel: string, field: string): readonly number[] => {
    if (raw === undefined) return []
    if (!Array.isArray(raw)) {
      throw new Error(
        `document-malformed: ${stageLabel} 的 ${field} 必须是正整数 id 数组` +
          `（实际 ${describeValue(raw)}）。`,
      )
    }
    const ids: number[] = []
    for (const value of raw) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
        throw new Error(
          `stage-group-id-invalid: ${stageLabel} 的 ${field} 含非法 id ${describeValue(value)}；` +
            '必须是正整数（文档层实体 id）。',
        )
      }
      ids.push(value)
    }
    return ids
  }

  const readGroupIds = (
    raw: unknown,
    stageLabel: string,
    field: 'activateGroups' | 'deactivateGroups',
  ): { readonly groupIds: readonly number[]; readonly memberIds: readonly number[] } => {
    if (raw === undefined) return { groupIds: [], memberIds: [] }
    if (!Array.isArray(raw)) {
      throw new Error(
        `document-malformed: ${stageLabel} 的 ${field} 必须是显式编组 id 数组` +
          `（实际 ${describeValue(raw)}）。`,
      )
    }
    const groupIds: number[] = []
    const memberIds: number[] = []
    const seenGroups = new Set<number>()
    const seenMembers = new Set<number>()
    for (const value of raw) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
        throw new Error(
          `stage-group-id-invalid: ${stageLabel} 的 ${field} 含非法编组 id ${describeValue(value)}；` +
            '必须是正整数（通用编组的 id）。',
        )
      }
      if (seenGroups.has(value)) continue
      seenGroups.add(value)
      const group = explicitGroupById.get(value)
      if (group === undefined) {
        // 存在但不是 explicit（resolved / 缺省）与"不存在"是两种修法，分别报。
        const anyGroup = groups.find(
          (candidate) => isRecord(candidate) && candidate.id === value,
        )
        if (anyGroup !== undefined) {
          throw new Error(
            `stage-group-not-explicit: ${stageLabel} 的 ${field} 引用了 ${groupLabelOf(value)}，` +
              `但该组的 membership=${describeValue(anyGroup.membership)}（缺省 = resolved，成员由` +
              '特化规则派生）。施工阶段按组只接受 membership: explicit 的通用编组：' +
              '特化分组的归属是派生规则（ADR-0035），不能当显式集合。' +
              '请改用通用编组，或把成员直接写成构件 id。',
          )
        }
        throw new Error(
          `stage-group-missing: ${stageLabel} 的 ${field} 引用了不存在的显式编组 ${value}；` +
            '组可能已被删除（store 会清掉成员的 groupIds），或文档被手工改过。' +
            '请重建该组，或把这一项从阶段里删掉。',
        )
      }
      const groupMemberIds = (memberIdsByGroup.get(value) ?? []).filter((memberId) =>
        memberById.has(memberId),
      )
      // 施工阶段只激活**构件**（P7.4）：连接与节点引用不是可激活的单元。
      // 静默忽略会让"这一阶段装了这个组"与用户看到的成员数脱节，所以显式失败
      // 并点名组与成员类型计数（用户据此拆出只含构件的组，或直接写构件 id）。
      const linkCount = links.filter(
        (link) =>
          isRecord(link) &&
          Array.isArray(link.groupIds) &&
          link.groupIds.includes(value),
      ).length
      const nodeCount = Array.isArray(group.nodeRefs) ? group.nodeRefs.length : 0
      if (linkCount > 0 || nodeCount > 0) {
        throw new Error(
          `stage-group-non-member-references: ${stageLabel} 的 ${field} 引用了 ${groupLabelOf(value)}，` +
            `但该组含 构件 ${(memberIdsByGroup.get(value) ?? []).length} 个 / 连接 ${linkCount} 条 / ` +
            `节点引用 ${nodeCount} 个；施工阶段按组只展开**构件**（连接与节点不是可激活的单元，` +
            '也不参与分阶段装配）。请把该组拆成只含构件的组，或改用构件 id（activates / deactivates）直接写。',
        )
      }
      if (groupMemberIds.length === 0) {
        throw new Error(
          `stage-group-empty: ${stageLabel} 的 ${field} 引用了 ${groupLabelOf(value)}，` +
            '但该组没有成员：空组展开成空集，阶段会静默少激活 / 少拆除一批构件。' +
            '请先给该组加构件（编组对话框的「加入编组」，或构件属性里的编组），再把它写进施工阶段。',
        )
      }
      const nonTwoNode = groupMemberIds.filter((memberId) => {
        const member = memberById.get(memberId)
        // 施工阶段可按编组激活 / 拆除的构件是 2 结点杆系：框架梁柱、索。
        // 索（cable）同样只有两个端点；阶段化现在有内核 staged CatenaryCable。
        // 线性壳（surface）现在也有内核阶段装配路径（Shell3 / Shell4），不能
        // 再把编组里的面误判成壳 / 实体。
        return (
          member !== undefined &&
          !isFrameKind(member.kind) &&
          !isCableKind(member.kind) &&
          !isSurfaceKind(member.kind)
        )
      })
      if (nonTwoNode.length > 0) {
        const details = nonTwoNode
          .map((memberId) => `构件 ${memberId}（${memberById.get(memberId)?.kind ?? '?'}）`)
          .join('、')
        throw new Error(
          `stage-group-non-2node: ${stageLabel} 通过 ${groupLabelOf(value)} ` +
            `${field === 'activateGroups' ? '激活' : '拆除'} ${details}，但施工阶段只支持` +
            '2 结点单元（框架 / 桁架 / 索）与线性壳（Shell3 / Shell4）；实体（体块构件）' +
            '的阶段化仍没有内核装配路径（staged_supported = false）。' +
            '改法：① 把实体从该编组移出，按组分步只覆盖杆件 / 壳；' +
            '② 改用一次成型（删掉施工阶段做一次性分析）；③ 等实体的阶段化。',
        )
      }
      groupIds.push(value)
      for (const memberId of groupMemberIds) {
        if (seenMembers.has(memberId)) continue
        seenMembers.add(memberId)
        memberIds.push(memberId)
      }
    }
    return { groupIds, memberIds }
  }

  const normalizedLoadCases = [...loadCases]
  const sourcesByCaseIndex = new Map<number, readonly StageGroupSource[]>()

  for (const caseIndex of stagedIndexes) {
    const loadCase = loadCases[caseIndex]
    if (!isRecord(loadCase)) continue
    const spec: unknown = loadCase.spec
    if (!isRecord(spec)) continue
    const rawStages: unknown = spec.stages
    if (!Array.isArray(rawStages)) continue

    let changed = false
    const sources: StageGroupSource[] = []
    const normalizedStages = rawStages.map((rawStage, stageIndex) => {
      const stageLabel = `施工阶段工况 ${JSON.stringify(loadCase.name)} 的第 ${stageIndex + 1} 个阶段`
      if (!isRecord(rawStage)) {
        sources.push({ activateGroups: [], deactivateGroups: [] })
        return rawStage
      }
      const rawActivateGroups: unknown = rawStage['activateGroups']
      const rawDeactivateGroups: unknown = rawStage['deactivateGroups']
      if (rawActivateGroups === undefined && rawDeactivateGroups === undefined) {
        sources.push({ activateGroups: [], deactivateGroups: [] })
        return rawStage
      }
      changed = true
      const explicitActivates = readPositiveIds(
        rawStage['activates'],
        stageLabel,
        'activates',
      )
      const explicitDeactivates = readPositiveIds(
        rawStage['deactivates'],
        stageLabel,
        'deactivates',
      )
      // 同一列表内的重复手写 id 仍要显式失败（并集去重只针对"编组 ∩ 手写"
      // 这种同一集合的两种表达，不替用户吞掉真正的重复声明）。
      for (const [field, ids] of [
        ['activates', explicitActivates],
        ['deactivates', explicitDeactivates],
      ] as const) {
        if (new Set(ids).size !== ids.length) {
          throw new Error(
            `stage-member-duplicate: ${stageLabel} 的 ${field} 重复列出构件 id；` +
              '同一构件在一个阶段里只能出现一次（编组展开与手写 id 的并集会去重，' +
              '但手写列表内部的重复是编辑错误）。',
          )
        }
      }

      const activateGroups = readGroupIds(
        rawActivateGroups,
        stageLabel,
        'activateGroups',
      )
      const deactivateGroups = readGroupIds(
        rawDeactivateGroups,
        stageLabel,
        'deactivateGroups',
      )
      const sortedUnique = (values: readonly number[]): number[] => [...new Set(values)].sort((a, b) => a - b)
      const finalActivates = sortedUnique([...explicitActivates, ...activateGroups.memberIds])
      const finalDeactivates = sortedUnique([
        ...explicitDeactivates,
        ...deactivateGroups.memberIds,
      ])
      const both = finalActivates.filter((memberId) => finalDeactivates.includes(memberId))
      if (both.length > 0) {
        throw new Error(
          `stage-member-both: ${stageLabel} 同时激活与拆除了构件 ${both.join('、')}；` +
            '同一阶段内的激活 / 拆除没有先后顺序（阶段只写增量集合），同一构件不能既装又拆。' +
            '请把它拆成两个阶段，或删掉其中一边。',
        )
      }

      sources.push({
        activateGroups: activateGroups.groupIds,
        deactivateGroups: deactivateGroups.groupIds,
      })
      const normalized: Record<string, unknown> = { ...rawStage }
      // 只有原阶段有 activates，或本阶段真的通过编组激活，才写回 activates：
      // 纯拆除阶段不凭空多出一个空数组（否则与手写文档的 IR 不再是同一份）。
      if (rawStage['activates'] !== undefined || activateGroups.memberIds.length > 0) {
        normalized['activates'] = finalActivates
      } else {
        delete normalized['activates']
      }
      if (finalDeactivates.length > 0) normalized['deactivates'] = finalDeactivates
      else delete normalized['deactivates']
      delete normalized['activateGroups']
      delete normalized['deactivateGroups']
      return normalized
    })

    if (!changed) continue
    sourcesByCaseIndex.set(caseIndex, sources)
    // 断言说明：`loadCase` 来自 `DocumentLoadCase` 数组，这里只替换它自己的
    // `spec.stages`（规范化仍是同一个阶段结构：名字 / 构件 id / 荷载引用 /
    // deactivates）；判别联合的 `type` 与 `spec.type` 未改，所以仍是同一分支。
    normalizedLoadCases[caseIndex] = {
      ...loadCase,
      spec: { ...spec, stages: normalizedStages },
    } as unknown as DocumentLoadCase
  }

  return { loadCases: normalizedLoadCases, sourcesByCaseIndex }
}


/**
 * 一个施工阶段的**派生用**计划步。
 *
 * 来自 v4 `staged-construction` 工况的 `spec.stages`（ADR-0024 §1）：v4 阶段没有
 * 实体 id，这里按数组顺序发一个**合成 id**（1..n），只用于阶段结果与树节点身份。
 * 合成 id 不写入文档、不参与阶段哈希（`hashStagedAnalysis` 只哈希名字 + 子模型）。
 */
interface StagedPlanStep {
  readonly id: number
  readonly name: string
  readonly activates: readonly number[]
  readonly deactivates?: readonly number[]
  /**
   * 本阶段激活集合里**来自哪些显式编组**（ADR-0036）。
   *
   * 只做溯源与界面显示，不进阶段哈希、不进 IR：真正参与求解的是上面的
   * `activates` / `deactivates`（已展开成构件 id）。
   */
  readonly activatedByGroups?: readonly number[]
  /** 本阶段拆除集合里来自哪些显式编组（语义同 {@link activatedByGroups}）。 */
  readonly deactivatedByGroups?: readonly number[]
  readonly loads: readonly CaseLoadRef[]
}

/**
 * 构造阶段子模型需要的派生上下文。
 *
 * 全部字段都是 `deriveAnalysisModel` 内部已经算好的局部量（完整模型、
 * `memberToElements` / `memberToNodes`、锚点上下文、荷载展开所需的表）：
 * 阶段子模型**复用同一条派生链**，不另起一份"阶段专用"的几何 / 荷载展开——
 * 两份实现迟早会在结点合并、虚面导荷、温度 α 缺省链上分叉。
 */
interface StageBuildContext {
  readonly stages: readonly StagedPlanStep[]
  /** 完整一次性模型（所有构件 / 单元 / 支座 / 使用阶段工况 / 组合）。 */
  readonly analysis: AnalysisModel
  readonly dofs: number
  readonly analysisType: AnalysisType
  readonly members: ReadonlyMap<number, StructMember>
  /** 构件 id → 参考材料（SI）；阶段自重的 density 检查从这里取。 */
  readonly materialByMember: ReadonlyMap<number, ResolvedMaterial>
  /** 材料 id → SI 视图；阶段温度荷载按组合截面的分区算等效 α 时需要。 */
  readonly materialById: ReadonlyMap<string, ResolvedMaterial>
  readonly patterns: readonly (LoadPattern | LoadPatternV7)[]
  readonly memberToElements: ReadonlyMap<number, readonly number[]>
  readonly memberToNodes: ReadonlyMap<number, readonly number[]>
  readonly elementRatios: ReadonlyMap<number, readonly [number, number]>
  readonly elementById: ReadonlyMap<number, AnalysisElement>
  readonly elementSectionHeight: ReadonlyMap<number, number>
  readonly nodeCoords: NodeCoordinateMap
  readonly loadOnlyCorners: ReadonlyMap<number, SurfaceCornerSet>
  readonly anchorContext: AnchorContext
  /** 与完整模型共用的虚面边覆盖索引（惰性构建）；阶段子模型不重新建索引。 */
  readonly frameCoverIndex: FrameCoverIndexProvider
  readonly supports: readonly Support[]
  readonly v8Joints?: readonly Joint[]
  /** 派生警告收集器（阶段自重的空操作警告追加到这里）。 */
  readonly warnings: DerivationWarning[]
}

/**
 * 从 v4 文档取出**施工阶段计划**（`staged-construction` 工况的 `spec.stages`）。
 *
 * ## 为什么阶段计划不直接进 IR 的工况表
 *
 * 阶段是**一条工况内部的步骤**（ADR-0024 §1："施工阶段被重构为一类工况"），
 * 不是并列的工况：每个阶段是同一套结点 / 单元上的增量荷载 + 激活集，
 * 由 `DerivedStage` 承载（ADR-0022 §二）。所以 IR 的 `AnalysisCase` 只保留
 * `type` / `spec`，阶段子模型由 `buildStagedModels` 单独产出。
 *
 * 合成阶段 id（1..n）只用于阶段结果与树节点身份；不写入文档、不进阶段哈希
 * （{@link hashStagedAnalysis} 只哈希名字 + 子模型）。
 *
 * 多条 `staged-construction` 工况当前**显式拒绝**：一次求解只有一个阶段序列
 * 能对应"阶段末状态"这一缓存槽，静默取第一条会让另一条的阶段结果无处安放。
 */
function stagedPlanSteps(
  input: readonly DocumentLoadCase[],
  sourcesByCaseIndex: ReadonlyMap<number, readonly StageGroupSource[]> = new Map(),
): readonly StagedPlanStep[] | undefined {
  const stagedCases = input.filter(
    (loadCase): loadCase is Extract<DocumentLoadCase, { type: 'staged-construction' }> =>
      isRecord(loadCase) && loadCase.type === 'staged-construction',
  )
  if (stagedCases.length === 0) return undefined
  if (stagedCases.length > 1) {
    const names = stagedCases.map((loadCase) => JSON.stringify(loadCase.name)).join('、')
    throw new Error(
      `staged-multiple-cases: 文档有 ${stagedCases.length} 条施工阶段工况（${names}）；` +
        '一次阶段化运行只能对应一条阶段序列（阶段末状态是唯一的缓存槽）。' +
        '请只保留一条 staged-construction 工况，或分成多份文档。',
    )
  }
  const stagedCase = stagedCases[0]
  if (stagedCase === undefined) return undefined
  const rawStages: unknown = stagedCase.spec.stages
  if (!Array.isArray(rawStages)) {
    throw new Error(
      `document-malformed: 施工阶段工况 ${JSON.stringify(stagedCase.name)} 的 spec.stages 必须是数组` +
        `（实际 ${describeValue(rawStages)}）；已拒绝派生，避免把坏数据当成"不分阶段"后按一次性分析算。`,
    )
  }
  if (rawStages.length === 0) {
    throw new Error(
      `staged-empty: 施工阶段工况 ${JSON.stringify(stagedCase.name)} 的 spec.stages 为空；` +
        '没有阶段的阶段化运行没有语义，派生不会把它当成"0 个阶段"继续。',
    )
  }
  const caseIndex = input.indexOf(stagedCase)
  const groupSources = sourcesByCaseIndex.get(caseIndex) ?? []
  const steps: StagedPlanStep[] = []
  for (const [index, raw] of rawStages.entries()) {
    if (!isRecord(raw)) {
      throw new Error(
        `document-malformed: 施工阶段工况 ${JSON.stringify(stagedCase.name)} 的 spec.stages[${index}] ` +
          `必须是阶段对象（实际 ${describeValue(raw)}）。`,
      )
    }
    const name: unknown = raw['name']
    if (typeof name !== 'string' || name.length === 0) {
      throw new Error(
        `stage-name-empty: 施工阶段工况 ${JSON.stringify(stagedCase.name)} 的 spec.stages[${index}].name ` +
          '必须是非空字符串；阶段名是阶段结果的键（也是阶段增量工况名）。',
      )
    }
    const activates: unknown = raw['activates']
    if (activates !== undefined && !Array.isArray(activates)) {
      throw new Error(
        `document-malformed: 施工阶段 ${JSON.stringify(name)} 的 activates 必须是构件 id 数组` +
          `（实际 ${describeValue(activates)}）。`,
      )
    }
    const deactivates: unknown = raw['deactivates']
    if (deactivates !== undefined && !Array.isArray(deactivates)) {
      throw new Error(
        `document-malformed: 施工阶段 ${JSON.stringify(name)} 的 deactivates 必须是构件 id 数组` +
          `（实际 ${describeValue(deactivates)}）。`,
      )
    }
    const loads: unknown = raw['loads']
    if (loads !== undefined && !Array.isArray(loads)) {
      throw new Error(
        `document-malformed: 施工阶段 ${JSON.stringify(name)} 的 loads 必须是样式引用数组` +
          `（实际 ${describeValue(loads)}）。`,
      )
    }
    const source = groupSources[index]
    steps.push({
      id: index + 1,
      name,
      activates: (activates ?? []) as readonly number[],
      ...(deactivates === undefined ? {} : { deactivates: deactivates as readonly number[] }),
      ...(source === undefined || source.activateGroups.length === 0
        ? {}
        : { activatedByGroups: source.activateGroups }),
      ...(source === undefined || source.deactivateGroups.length === 0
        ? {}
        : { deactivatedByGroups: source.deactivateGroups }),
      loads: (loads ?? []) as readonly CaseLoadRef[],
    })
  }
  return steps
}

/**
 * 阶段子模型的壳单元类型：阶段求解器只支持**线性** Shell3 / Shell4 的
 * `u_act` 出生无应力；共旋壳（`shell3-corotational` / `shell4-corotational`）
 * 没有阶段入口。完整模型为一次性 nonlinear-static 仍保留共旋壳；阶段子模型
 * 显式降为同一套几何 / 属性的线性壳，并由调用处给出可追溯 warning（不是静默降级）。
 */
function stagedShellElementOf(element: AnalysisElement): AnalysisElement {
  if (element.type === SHELL4_COROTATIONAL_ELEMENT_TYPE.id) {
    return { ...element, type: SHELL4_ELEMENT_TYPE.id }
  }
  if (element.type === SHELL3_COROTATIONAL_ELEMENT_TYPE.id) {
    return { ...element, type: SHELL3_ELEMENT_TYPE.id }
  }
  return element
}

/**
 * 按施工顺序派生每阶段的**完整子 IR**（ADR-0022 §二/§三）。
 *
 * ## 全局稳定的 id 与自由度
 *
 * 阶段子模型的结点 / 单元 id **取自完整模型**（不逐阶段重新 1..n 编号），
 * `dofs` 也取完整模型的值。这样：
 *  - 同一根柱在第 1/2/3 阶段的轴力可以**按 id 直接对齐**，结果层不需要重编号映射；
 *  - T2 的阶段求解可以把上一阶段的位移向量按结点 id 散射到下一阶段（暖启动）。
 *
 * **未激活构件的自由度不进入子模型的 `nodes` 数组**——这不是"自创"，而是
 * ADR-0022 §二③ 的口径：它只要求"结点 / 单元 id 取自最终模型"，不要求把
 * 没有刚度的结点也塞进子模型。把未激活结点留在 `nodes` 里会得到整行零刚度的
 * 整体刚度矩阵（线性求解直接奇异），那才是"自创"的做法。阶段之间的自由度
 * 差异靠"全局 id + 同一 dofs"对齐，而不是靠"保留零刚度结点"。
 *
 * ## 阶段自重：`gravityElements` 只含本阶段新增单元
 *
 * 阶段子模型为了刚度包含**全部活动单元**；若自重仍是模型级（全部单元），
 * 已建部分的自重会被重复施加一遍。派生把范围写进本阶段增量工况的
 * `gravityElements`，装配留在求解侧（ADR-0022 §二④）。
 *
 * ## 显式失败（不静默丢阶段）
 *
 * 文档校验器会拦下大部分错误，但派生是**公开入口**（AGENTS §3）：畸形阶段、
 * 悬空 / 重复 / 漏分配的构件、作用在未激活构件上的荷载、阶段孤岛、
 * 没有阶段语义的分析类型、支座 / Link 在第 1 阶段之后才生效——一律抛错并点名原因。
 */
function buildStagedModels(ctx: StageBuildContext): readonly DerivedStage[] {
  // 阶段化只对**有阶段语义**的分析类型成立（T3 起）：
  //  - `linear`：编排层逐阶段解子模型再累加（T2）；
  //  - `nonlinear-static`：内核 `solve_staged_nonlinear` 做"增量续算 + 单元出生 +
  //    状态跨阶段"（T3），阶段子模型就是它的每阶段活动模型。
  // 其余类型仍显式失败：p-Δ / 弧长 / 模态 / 屈曲 / 时程 / 反应谱 的结果
  // **不是**"某一阶段末的状态"，按阶段顺序驱动它们只会得到一份无法解释的结果。
  if (ctx.analysisType !== 'linear' && ctx.analysisType !== 'nonlinear-static') {
    throw new Error(
      `stage-analysis-type-unsupported: 文档有施工阶段，但分析类型是 ${ctx.analysisType}；` +
        '阶段化只支持 linear（逐阶段线性增量）与 nonlinear-static' +
        '（内核 solve_staged_nonlinear：增量续算 + 单元出生 + 状态跨阶段）。' +
        `${ctx.analysisType} 没有阶段语义。` +
        '请把分析类型改成 linear / nonlinear-static，或删除 documentStages 做一次性分析。',
    )
  }

  const stageIds = new Set<number>()
  const stageNames = new Set<string>()
  /** 构件 id → 激活它的阶段序号（1-based）。 */
  const memberStage = new Map<number, number>()
  /** 每个阶段新增激活的构件 id（已校验）。 */
  const activatedMembers: number[][] = []
  /** 第 1 阶段激活的构件 id。 */
  const stageOneMembers = new Set<number>()
  /** 样式 id → 样式；阶段引用悬空必须在派生期显式失败（不静默丢荷载）。 */
  const patternById = new Map<number, LoadPattern | LoadPatternV7>()
  for (const pattern of ctx.patterns) {
    if (!patternById.has(pattern.id)) patternById.set(pattern.id, pattern)
  }

  // ── 逐阶段校验形状 / 引用 ────────────────────────────────────────
  for (const [index, stage] of ctx.stages.entries()) {
    const position = index + 1
    if (!isRecord(stage)) {
      throw new Error(
        `document-malformed: documentStages[${index}] 必须是阶段对象（实际 ${describeValue(stage)}）。`,
      )
    }
    const rawId: unknown = stage.id
    if (typeof rawId !== 'number' || !Number.isInteger(rawId) || rawId <= 0) {
      throw new Error(
        `stage-id-invalid: documentStages[${index}].id=${describeValue(rawId)} 不是正整数；` +
          '阶段 id 与其它实体共用 nextId 空间。',
      )
    }
    if (stageIds.has(rawId)) {
      throw new Error(
        `stage-id-duplicate: 施工阶段 id ${rawId} 重复；阶段 id 是结果与外部引用的身份键。`,
      )
    }
    stageIds.add(rawId)

    const rawName: unknown = stage.name
    if (typeof rawName !== 'string' || rawName.length === 0) {
      throw new Error(
        `stage-name-empty: documentStages[${index}].name 必须是非空字符串；` +
          '阶段名是阶段结果的键（也是阶段增量工况名）。',
      )
    }
    if (stageNames.has(rawName)) {
      throw new Error(
        `stage-name-duplicate: 施工阶段名 ${JSON.stringify(rawName)} 重复；` +
          '结果按名字索引，重名会让两个阶段的结果静默合并。',
      )
    }
    stageNames.add(rawName)
    const stageLabel = `施工阶段 ${rawName}（id ${rawId}）`

    // activates
    const rawActivates: unknown = stage.activates
    if (!Array.isArray(rawActivates)) {
      throw new Error(
        `document-malformed: ${stageLabel} 的 activates 必须是构件 id 数组（实际 ${describeValue(rawActivates)}）。`,
      )
    }
    const stageMembers: number[] = []
    for (const rawMemberId of rawActivates as readonly unknown[]) {
      if (
        typeof rawMemberId !== 'number' ||
        !Number.isInteger(rawMemberId) ||
        rawMemberId <= 0
      ) {
        throw new Error(
          `stage-member-missing: ${stageLabel} 的 activates 含非法构件 id ${describeValue(rawMemberId)}；必须是正整数。`,
        )
      }
      const member = ctx.members.get(rawMemberId)
      if (member === undefined) {
        throw new Error(
          `stage-member-missing: ${stageLabel} 引用了不存在的构件 id ${rawMemberId}；` +
            '阶段按 id 绑定构件，构件被删除后阶段必须同步修正。',
        )
      }
      if (isLoadOnlyMember(member)) {
        throw new Error(
          `stage-member-not-structural: ${stageLabel} 试图激活构件 ${rawMemberId}（${member.kind}），` +
            '但它是只导荷的面（surface.behavior = none）：它没有单元、不参与刚度，' +
            '不能也不需要被激活。',
        )
      }
      if (stageMembers.includes(rawMemberId)) {
        throw new Error(
          `stage-member-duplicate: ${stageLabel} 重复列出构件 ${rawMemberId}。`,
        )
      }
      const owningStage = memberStage.get(rawMemberId)
      if (owningStage !== undefined) {
        throw new Error(
          `stage-member-duplicate: 构件 ${rawMemberId} 同时出现在第 ${owningStage} 个与第 ${position} 个施工阶段；` +
            '一个构件只能在一个阶段激活一次。',
        )
      }
      stageMembers.push(rawMemberId)
      memberStage.set(rawMemberId, position)
      if (position === 1) stageOneMembers.add(rawMemberId)
    }
    if (position === 1 && stageMembers.length === 0) {
      throw new Error(
        `stage-empty-activates: 第 1 个施工阶段（${rawName}）没有激活任何构件；` +
          '没有已建结构就没有可施工的起点。',
      )
    }

    // loads：形状 / 悬空 / 重复 / 系数
    const rawLoads: unknown = stage.loads
    if (!Array.isArray(rawLoads)) {
      throw new Error(
        `document-malformed: ${stageLabel} 的 loads 必须是荷载样式引用数组（实际 ${describeValue(rawLoads)}）。`,
      )
    }
    const stagePatternIds = new Set<number>()
    for (const rawRef of rawLoads as readonly unknown[]) {
      if (!isRecord(rawRef)) {
        throw new Error(
          `document-malformed: ${stageLabel} 的 loads 里有一条不是对象（实际 ${describeValue(rawRef)}）。`,
        )
      }
      // v4 阶段按**样式名**引用（与工况同一套身份键，ADR-0024 §1）。
      const rawPatternName: unknown = rawRef['pattern']
      if (typeof rawPatternName !== 'string' || rawPatternName.length === 0) {
        throw new Error(
          `stage-pattern-missing: ${stageLabel} 的样式引用缺少非空字符串 pattern ` +
            `（实际 ${describeValue(rawPatternName)}）；请给出文档里已有荷载样式的名字。`,
        )
      }
      const patternByName = new Map<string, number>()
      for (const [patternId, pattern] of patternById) patternByName.set(pattern.name, patternId)
      const resolvedId = patternByName.get(rawPatternName)
      if (resolvedId === undefined) {
        const available = [...patternByName.keys()].map((name) => JSON.stringify(name)).join('、')
        throw new Error(
          `stage-pattern-missing: ${stageLabel} 引用了不存在的荷载样式 ${JSON.stringify(rawPatternName)}；` +
            `现有样式：${available || '（空）'}。阶段按名字绑定样式，悬空引用会被静默忽略、少算一片荷载。`,
        )
      }
      const rawPatternId: number = resolvedId
      if (stagePatternIds.has(rawPatternId)) {
        throw new Error(
          `stage-pattern-duplicate: ${stageLabel} 重复引用样式 ${rawPatternId}；同一批荷载会被静默相加。`,
        )
      }
      if (!patternById.has(rawPatternId)) {
        throw new Error(
          `stage-pattern-missing: ${stageLabel} 引用了不存在的荷载样式 id ${rawPatternId}；` +
            '阶段按 id 绑定样式，悬空引用会被静默忽略、少算一片荷载。',
        )
      }
      const rawFactor: unknown = rawRef['factor']
      const factor = rawFactor === undefined ? 1 : rawFactor
      if (typeof factor !== 'number' || !Number.isFinite(factor) || factor === 0) {
        throw new Error(
          `stage-pattern-factor-invalid: ${stageLabel} 对样式 ${rawPatternId} 的系数 ` +
            `${describeValue(factor)} 非法：必须是有限且非零的数值。`,
        )
      }
      stagePatternIds.add(rawPatternId)
    }
    if (position > 1 && stageMembers.length === 0 && stagePatternIds.size === 0) {
      throw new Error(
        `stage-empty: ${stageLabel} 既不激活构件也不引用荷载样式，它不会改变任何东西。`,
      )
    }

    activatedMembers.push(stageMembers)
  }

  // ── 每个结构构件必须恰好在一个阶段激活一次 ──────────────────────
  // 漏分配的构件在阶段模型里永远不会出现（一次也不进刚度矩阵），
  // 结果里也不会有它——静默漏掉比报错危险。
  for (const [memberId, member] of ctx.members) {
    if (isLoadOnlyMember(member)) continue
    if (memberStage.has(memberId)) continue
    throw new Error(
      `stage-member-unassigned: 构件 ${memberId}（${member.kind}）没有被任何施工阶段激活；` +
        '分阶段后最终模型不会自动包含它。请把它加到某个阶段的 activates 里。',
    )
  }

  // ── 支座：v1 全部第 1 阶段生效、且不允许沉降 ────────────────────
  if (ctx.v8Joints !== undefined) {
    const stageOneNodeIds = new Set<number>()
    for (const memberId of stageOneMembers) {
      for (const nodeId of ctx.memberToNodes.get(memberId) ?? []) stageOneNodeIds.add(nodeId)
    }
    for (const joint of ctx.v8Joints) {
      if (joint.support === undefined) continue
      const nodeId = ctx.anchorContext.jointNodes?.get(joint.id)
      if (nodeId !== undefined && !stageOneNodeIds.has(nodeId)) {
        throw new Error(
          `stage-support-inactive: 支座 ${joint.id} 所在结点 ${nodeId} 不在第 1 个阶段激活；` +
            'v1 不支持临时支座 / 支座拆除 / 体系转换，支座必须从第 1 阶段起生效。',
        )
      }
      const rawSettlement: unknown = joint.support.settlement
      if (
        Array.isArray(rawSettlement) &&
        (rawSettlement as readonly unknown[]).some(
          (value) => typeof value === 'number' && value !== 0,
        )
      ) {
        throw new Error(
          `stage-settlement: 支座 ${joint.id} 有非零沉降，但 v1 不支持"在某一阶段施加强制位移"；` +
            '请把沉降置 0，或删除 documentStages 做一次性分析。',
        )
      }
    }
  } else {
    for (const support of ctx.supports) {
      const target: unknown = support.target
      if (isRecord(target) && target['kind'] === 'member-end') {
        const rawMember: unknown = target['member']
        if (
          typeof rawMember === 'number' &&
          Number.isInteger(rawMember) &&
          !stageOneMembers.has(rawMember)
        ) {
          throw new Error(
            `stage-support-inactive: 支座 ${support.id} 锚固在构件 ${rawMember} 上，但该构件不在第 1 个阶段激活；` +
              'v1 不支持临时支座 / 支座拆除 / 体系转换，支座必须从第 1 阶段起生效。',
          )
        }
      }
      const rawSettlement: unknown = support.settlement
      if (
        Array.isArray(rawSettlement) &&
        (rawSettlement as readonly unknown[]).some(
          (value) => typeof value === 'number' && value !== 0,
        )
      ) {
        throw new Error(
          `stage-settlement: 支座 ${support.id} 有非零沉降，但 v1 不支持"在某一阶段施加强制位移"；` +
            '请把沉降置 0，或删除 documentStages 做一次性分析。',
        )
      }
    }
  }

  // ── 完整模型里"不属于任何构件"的单元（Link 等）：从第 1 阶段起生效 ──
  // 按"是否出现在 memberToElements 的值里"判定，而不是按单元类型白名单：
  // 自定义规则可能派生别的非构件单元，白名单会让它们悄悄在阶段 2 才出现。
  const memberElementIds = new Set<number>()
  for (const ids of ctx.memberToElements.values()) {
    for (const id of ids) memberElementIds.add(id)
  }
  const constantElements = ctx.analysis.elements.filter(
    (element) => !memberElementIds.has(element.id),
  )
  const stageOneNodeIds = new Set<number>()
  for (const memberId of stageOneMembers) {
    for (const nodeId of ctx.memberToNodes.get(memberId) ?? []) stageOneNodeIds.add(nodeId)
  }
  for (const element of constantElements) {
    if (element.nodes.every((nodeId) => stageOneNodeIds.has(nodeId))) continue
    throw new Error(
      `stage-link-inactive: 完整模型里的非构件单元 ${element.id}（${element.type}，通常是 Link）` +
        '引用的结点不是由第 1 个施工阶段的活动构件提供的；v1 要求 Link 从第 1 阶段起生效，' +
        '否则第 1 阶段子模型会出现只有 Link、没有构件刚度的孤立结点，线性求解会奇异。',
    )
  }

  // ── 逐阶段构造子 IR ─────────────────────────────────────────────
  const derivedStages: DerivedStage[] = []
  const activeNodes = new Set<number>()
  const activeElements = new Set<number>()
  // 非构件单元（Link）从第 1 阶段起就在活动集里。
  for (const element of constantElements) {
    activeElements.add(element.id)
    for (const nodeId of element.nodes) activeNodes.add(nodeId)
  }

  for (const [index, stage] of ctx.stages.entries()) {
    const position = index + 1
    const stageMembers = [...(activatedMembers[index] ?? [])].sort((a, b) => a - b)
    const stageName = stage.name

    // 阶段孤岛（k ≥ 2）：新增构件必须能沿"新增构件之间"的共用结点接到已建结构。
    // 两端都是新结点的浮空构件没有"已建结构"可参照，无应力安装构形无法定义。
    // 第 1 阶段没有已建结构，不做该判定（它的构件成不成立由线性求解奇异暴露）。
    if (position > 1) {
      const anchored = new Set<number>()
      const reachableNodes = new Set(activeNodes)
      let changed = true
      while (changed) {
        changed = false
        for (const memberId of stageMembers) {
          if (anchored.has(memberId)) continue
          const nodes = ctx.memberToNodes.get(memberId) ?? []
          if (!nodes.some((nodeId) => reachableNodes.has(nodeId))) continue
          anchored.add(memberId)
          for (const nodeId of nodes) reachableNodes.add(nodeId)
          changed = true
        }
      }
      const floating = stageMembers.filter((memberId) => !anchored.has(memberId))
      if (floating.length > 0) {
        throw new Error(
          `stage-island: 第 ${position} 个施工阶段（${stageName}）新增的构件 ${floating.join('、')} ` +
            '与已建结构没有任何共用结点（两端都是新结点），是浮空的；' +
            '没有"已建结构"就定义不出它的无应力安装构形。' +
            '请把这些构件与已激活构件连成整体后再施工，或把它们放到第 1 阶段。',
        )
      }
    }

    // 本阶段新增的单元 / 结点（与完整模型同一套 id）。
    const newElementIds: number[] = []
    for (const memberId of stageMembers) {
      const elementIds = ctx.memberToElements.get(memberId)
      if (elementIds === undefined || elementIds.length === 0) {
        throw new Error(
          `stage-member-missing: 构件 ${memberId} 在完整模型里没有派生任何单元，` +
            '不能作为施工阶段的激活对象（只导荷的面没有单元）。',
        )
      }
      newElementIds.push(...elementIds)
    }
    newElementIds.sort((a, b) => a - b)
    for (const elementId of newElementIds) activeElements.add(elementId)
    for (const memberId of stageMembers) {
      for (const nodeId of ctx.memberToNodes.get(memberId) ?? []) activeNodes.add(nodeId)
    }

    // 本阶段增量工况：引用样式展开复用 deriveLoadCases（同一条荷载展开链）。
    const stageCase = deriveStageLoadCase(ctx, {
      stage,
      stageName,
      stageLabel: `施工阶段 ${stageName}（id ${stage.id}）`,
      stageMembers,
      activeNodes,
      activeElements,
      newElementIds,
    })

    // 阶段子模型只保留**本阶段活动结点**的局部轴：把完整模型的 nodeAxes 原样
    // 抄进去会让 IR 引用未激活结点（校验失败），也可能让本阶段多出一套轴。
    const stageNodeAxes =
      ctx.analysis.nodeAxes?.filter((entry) => activeNodes.has(entry.node)) ?? []
    // 完整模型在非线性文档里把壳分为共旋壳；阶段求解器没有共旋壳入口，只支持
    // 线性 Shell3 / Shell4（`staged_supported` 对纯壳为 false）。这里只在**阶段
    // 子模型**里显式换成线性壳（同一 id / 节点 / props），完整模型保持不变，
    // 并给出 warning 让调用方看到这个语义边界，而不是静默当共旋壳求解。
    const stagedElements = ctx.analysis.elements
      .filter((element) => activeElements.has(element.id))
      .map((element) => {
        const linearized = stagedShellElementOf(element)
        const isNewlyActive = newElementIds.includes(element.id)
        if (linearized !== element && isNewlyActive) {
          ctx.warnings.push({
            code: 'stage-shell-linearized',
            message:
              `施工阶段「${stageName}」的壳单元 ${element.id}（${element.type}）在阶段子模型中` +
              `按线性壳 ${linearized.type} 求解：内核阶段求解器只支持线性 Shell3 / Shell4` +
              '（共旋壳没有 `u_act` 阶段入口）。完整模型的一次性非线性仍保留共旋壳；' +
              '阶段化壳按小位移壳计算，不包含大位移 / 大转动。',
          })
        }
        return linearized
      })
    const stageModel: AnalysisModel = {
      dofs: ctx.dofs,
      nodes: ctx.analysis.nodes.filter((node) => activeNodes.has(node.id)),
      elements: stagedElements,
      restraints: (ctx.analysis.restraints ?? []).filter((restraint) =>
        activeNodes.has(restraint.node),
      ),
      ...(stageNodeAxes.length === 0 ? {} : { nodeAxes: stageNodeAxes }),
      // 阶段工况**不生成**时不写这个键（"没有荷载"就是缺省，与完整模型同口径）。
      // 工况自带类型（`linear-static`）：阶段子模型是一份完整、可独立求解的 IR，
      // 不靠完整模型的模型级类型"暗示"它算什么。
      ...(stageCase === undefined ? {} : { cases: [stageCase] }),
      // 阶段子模型**不含组合**（ADR-0022 §五：阶段分属不同刚度状态，加权没有物理意义）。
    }

    derivedStages.push({
      stage,
      name: stageName,
      members: stageMembers,
      elements: newElementIds,
      ...(stage.activatedByGroups === undefined
        ? {}
        : { activatedByGroups: stage.activatedByGroups }),
      model: stageModel,
    })
  }

  return derivedStages
}

/**
 * 派生**单个施工阶段**的增量荷载工况。
 *
 * - 复用 {@link deriveLoadCases}：结点 / 线 / 面 / 温度 / 虚面导荷的展开规则
 *   与使用阶段工况**完全同一份实现**（两份实现必然在锚点合并与荷载折线上分叉）；
 * - 自重范围写进 `gravityElements = 本阶段新增单元`：阶段子模型包含全部活动
 *   单元，若自重是模型级的，已建部分的自重会被重复施加；
 * - **本阶段新增构件**的材料必须有 `density`：内核缺 density 会把自重当 0
 *   （静默偏小），文档校验器会报，派生层再兜一道（派生是公开入口）。
 *
 * 返回 `undefined` 表示"这一阶段实际上没有荷载"（不生成空工况）。
 */
function deriveStageLoadCase(
  ctx: StageBuildContext,
  args: {
    readonly stage: StagedPlanStep
    readonly stageName: string
    readonly stageLabel: string
    readonly stageMembers: readonly number[]
    readonly activeNodes: ReadonlySet<number>
    readonly activeElements: ReadonlySet<number>
    readonly newElementIds: readonly number[]
  },
): AnalysisCase | undefined {
  const { stage, stageLabel } = args
  if (stage.loads.length === 0) return undefined
  // 阶段增量工况的类型必须与完整模型的分析路径一致：
  //  - 线性阶段：`linear-static`；
  //  - 非线性阶段：`nonlinear-static`，并沿用完整模型那条 standard 非线性工况的
  //    求解参数。否则阶段子模型里的共旋单元 / cable 会被 IR 校验判成"线性分析
  //    里的非线性单元"，而且阶段哈希会漏掉非线性参数的变化。
  let synthetic: DocumentLoadCase
  if (ctx.analysisType === 'nonlinear-static') {
    const nonlinearCase = ctx.analysis.cases?.find((loadCase) => {
      try {
        return caseAnalysisType(loadCase) === 'nonlinear-static'
      } catch {
        return false
      }
    })
    if (nonlinearCase === undefined) {
      throw new Error(
        `stage-nonlinear-case-missing: 施工阶段「${stage.name}」需要 nonlinear-static 工况来选择` +
          '非线性阶段求解路径，但完整模型里没有标准的 nonlinear-static 工况（arc-length / p-delta ' +
          '不算）。请在文档里保留一条 standard nonlinear-static 工况。',
      )
    }
    synthetic = {
      name: stage.name,
      type: 'nonlinear-static',
      loads: stage.loads,
      spec: {
        ...(nonlinearCase.spec as unknown as Record<string, unknown>),
        type: 'nonlinear-static',
      },
    } as unknown as DocumentLoadCase
  } else {
    synthetic = {
      name: stage.name,
      type: 'linear-static',
      loads: stage.loads,
      spec: { type: 'linear-static' },
    }
  }
  // deriveLoadCases 会校验样式种类（prestress / moving → 显式失败）。
  const { cases, warnings: stageLoadWarnings } = deriveLoadCases(
    [synthetic],
    ctx.patterns,
    ctx.members,
    ctx.materialByMember,
    ctx.materialById,
    ctx.memberToElements,
    ctx.memberToNodes,
    ctx.elementRatios,
    ctx.elementById,
    ctx.elementSectionHeight,
    ctx.nodeCoords,
    ctx.loadOnlyCorners,
    ctx.anchorContext,
    ctx.dofs,
    ctx.frameCoverIndex,
  )
  // 阶段工况的荷载警告同样并入派生结果：阶段里的 gravity 线荷载轴向等效
  // 也是"内力分布近似"，不能因为走的是阶段路径就静默。
  ctx.warnings.push(...stageLoadWarnings)
  const derived = cases[0]
  if (derived === undefined) {
    throw new Error(
      `派生内部不一致：${stageLabel} 的增量工况没有产出（推导出 0 条工况）；请报告这个缺陷。`,
    )
  }

  // 阶段荷载必须落在**本阶段结束时已激活**的单元 / 结点上：否则它作用在
  // "尚不存在的结构"上。虚面导荷会把面荷载落到周边梁上，这条检查同时兜住它。
  for (const force of derived.forces ?? []) {
    if (args.activeNodes.has(force.node)) continue
    throw new Error(
      `stage-load-inactive-member: ${stageLabel} 的荷载作用在结点 ${force.node} 上，` +
        '但该结点到本阶段末仍未激活（它属于尚未施工的构件）；阶段解无法解释这样一份荷载。',
    )
  }
  for (const load of derived.elementLoads ?? []) {
    if (args.activeElements.has(load.element)) continue
    throw new Error(
      `stage-load-inactive-member: ${stageLabel} 的荷载作用在单元 ${load.element} 上，` +
        '但该单元到本阶段末仍未激活；请把荷载样式移到该构件激活的阶段之后。',
    )
  }
  for (const temperature of derived.temperatureLoads ?? []) {
    if (args.activeElements.has(temperature.element)) continue
    throw new Error(
      `stage-load-inactive-member: ${stageLabel} 的温度荷载作用在单元 ${temperature.element} 上，` +
        '但该单元到本阶段末仍未激活；请把荷载样式移到该构件激活的阶段之后。',
    )
  }

  const gravity = derived.gravity ?? 0
  let result: AnalysisCase = derived
  if (gravity !== 0) {
    if (args.newElementIds.length === 0) {
      // 纯加载阶段的"自重"没有可作用的新增构件：自重是空操作。
      // 不静默保留 gravity（那会让求解器把自重施加到**全部**活动单元、
      // 把已建部分重复算一遍），而是去掉 gravity 并给一条可解释的警告。
      ctx.warnings.push({
        code: 'stage-selfweight-no-members',
        message:
          `${stageLabel} 引用了自重样式（本阶段自重系数 Σ=${formatNumber(gravity)}），` +
          '但本阶段没有新激活任何构件：阶段自重只作用于本阶段新增构件，这份自重是空操作。' +
          '若本意是给已建结构加自重，请把该样式放到那些构件被激活的阶段。',
      })
      const { gravity: _removed, ...withoutGravity } = derived
      void _removed
      result = withoutGravity
    } else {
      // 本阶段新增构件的材料必须有 density：内核缺 density 会把自重当 0。
      const missing: string[] = []
      const checkedMaterials = new Set<string>()
      for (const memberId of args.stageMembers) {
        const material = ctx.materialByMember.get(memberId)
        if (material === undefined) continue
        if (checkedMaterials.has(material.id)) continue
        checkedMaterials.add(material.id)
        if (material.density !== undefined) continue
        missing.push(`材料 ${material.name}（id ${JSON.stringify(material.id)}，用于构件 ${memberId}）`)
      }
      if (missing.length > 0) {
        throw new Error(
          `stage-selfweight-no-density: ${stageLabel} 要求施加自重` +
            `（Σ selfWeightMultiplier × 系数 = ${formatNumber(gravity)}），` +
            `但 ${missing.join('；')} 没有 density（kg/m³）。` +
            'femrs 内核在 density 缺失时把自重当 0，结果会看起来正常却整体偏小。',
        )
      }
      result = { ...derived, gravityElements: [...args.newElementIds] }
    }
  }

  // 去掉自重后若一条实际荷载都没有，不生成工况（"激活本身是合法阶段"）。
  const hasForce = (result.forces ?? []).length > 0
  const hasElementLoad = (result.elementLoads ?? []).length > 0
  const hasTemperature = (result.temperatureLoads ?? []).length > 0
  const hasTimeSeries = (result.timeSeries ?? []).length > 0
  const hasGravity = (result.gravity ?? 0) !== 0
  if (!hasForce && !hasElementLoad && !hasTemperature && !hasTimeSeries && !hasGravity) {
    return undefined
  }
  return result
}

/**
 * 一个构件内部连接点在派生期的参数位置（v7 `interiorJoints`）。
 *
 * `at` 是沿 i→j 的无量纲参数（0 = i 端、1 = j 端），由 joint 坐标投影得到；
 * 校验器已经保证它严格落在 (0,1) 内、按升序排列。派生用它把构件切成 k+1 段。
 */
interface InteriorJointSplit {
  readonly joint: number
  readonly at: number
}

/**
 * v7 的**结点身份表**：把"分析结点编号 = joint id"这条不变量带进共用的派生实现。
 *
 * v6 派生靠坐标容差合并结点、按"先到先得"发号；v7 派生不再发号——文档已经有
 * 结点身份，分析结点直接复用 joint id。所有对 joint 的引用（构件控制点、
 * 内部连接点、link 两端、刚性连接、锚点）都从这张表解析，因此两个坐标重合、
 * 身份不同的 joint 不会被错误合并。
 */
interface DerivationJoints {
  /** joint id → 坐标（唯一几何来源）。 */
  readonly coordsById: ReadonlyMap<number, Point3>
  /** 构件 id → 与 `points / corners / vertices` 同序的 joint id。 */
  readonly memberJointIds: ReadonlyMap<number, readonly number[]>
  /** frame 构件 id → 内部连接点（按 t 升序；不含端点）。 */
  readonly interiorJoints: ReadonlyMap<number, readonly InteriorJointSplit[]>
  /** Link 构件 id → 两端 joint id（`[master, slave]`）。 */
  readonly linkJointIds: ReadonlyMap<number, readonly [number, number]>
  /** 刚性连接 id → 两端 joint id（`[master, slave]`）。 */
  readonly rigidLinkJointIds: ReadonlyMap<number, readonly [number, number]>
  /**
   * 文档里最大的 joint id。
   *
   * 细分产生的**内部结点**（taper 桩号 / 等分 / 虚面导荷折点）没有文档身份，
   * 用独立命名空间 `an:<n>`：编号从 `maxJointId + 1` 起，永不与 joint id 冲突。
   */
  readonly maxJointId: number
  readonly jointsList: readonly Joint[]
  readonly axesById: ReadonlyMap<number, LocalAxes>
  readonly solidOnlyJoints: ReadonlySet<number>
  readonly frameJoints: ReadonlySet<number>
}

interface InternalDerivationSource
  extends Omit<DerivationSource, 'links' | 'rigidLinks' | 'patterns' | 'supports'> {
  readonly supports?: readonly Support[]
  readonly links?: readonly (DocumentLink | DocumentMemberV8)[]
  /** v10 Link 属性库（只有 v7 文档携带；v6 坐标形状没有该字段）。 */
  readonly linkProperties?: readonly LinkPropertyDef[]
  readonly rigidLinks?: readonly (DocumentRigidLink | DocumentRigidLinkV7)[]
  readonly patterns?: readonly (LoadPattern | LoadPatternV7)[]
}

/** 内部派生实现的返回：结果 + v7 的 joint → 分析结点登记表（v6 为空）。 */
interface InternalDerivation {
  readonly result: DerivationCore
  /** joint id → 分析结点 id（只含真正被单元使用、且未被剔除的 joint）。 */
  readonly jointNodes: ReadonlyMap<number, number>
  /** Link 构件 id → 两端分析结点 id（v7 的 link 是构件；v6 为空）。 */
  readonly linkNodes: ReadonlyMap<number, readonly [number, number]>
}

/**
 * 把派生核心补成对外的 `DerivationResult`（只给 v6 坐标形状入口用）。
 *
 * v6 输入没有 joint 身份，所以 `jointToAnalysisNodes` 是空表；`elementToMember`
 * 由 `memberToElements` 反向写入，`memberToAnalysisNodes` 与 `memberToNodes` 同值。
 * v7 入口在派生时已经有真实 joint 表，不走这里。
 */
function derivationResultOf(core: DerivationCore): DerivationResult {
  const elementToMember = new Map<number, number>()
  for (const [member, elementIds] of core.memberToElements) {
    for (const element of elementIds) elementToMember.set(element, member)
  }
  return {
    ...core,
    elementToMember,
    // v6 没有 joint 身份：空表就是事实，不伪造编号（见 DerivationResult 字段说明）。
    jointToAnalysisNodes: new Map(),
    memberToAnalysisNodes: core.memberToNodes,
  }
}

/**
 * 由工程模型派生分析模型（**v6 坐标形状入口**）。
 *
 * 这是文档层 → 分析层的**唯一一条链**（ADR-0017 §一）：输入只有文档与规则，
 * 不读 store、不写回文档，可随时重建。
 *
 * 产品路径只消费 v7（{@link deriveAnalysisModelV8}）；本函数保留给坐标形状构造 /
 * 历史对拍。输入没有 joint 身份，因此 `jointToAnalysisNodes` 返回空表；其余字段
 * 与 v7 结果同构（同一套 `DerivationResult`），调用方不必为两条入口分两套类型。
 *
 * 结点合并规则：**坐标在容差内的点视为同一结点**。
 * 这实现了"工程节点 → 计算结点"的一种常见映射：
 * 柱与梁在同一点相交时共用一个结点。
 *
 * 坐标量化走契约包的 `nodeKey`，与文档校验器**同一个实现**——
 * 自己再写一份 `Math.round(value / tolerance)` 迟早会在边界上和校验器分裂成
 * "校验说同一结点、派生却合并成两个"。
 *
 * 输出的 IR 覆盖文档层能表达的全部求解语义：`nodes` / `elements` /
 * `restraints` / `loadCases` / `combinations`。任何**表达不了**的东西
 * （沉降、作用在杆件上的面荷载、面内方向面荷载、全局方向线荷载、超出 `dofs` 的
 * 分量、未注册预设、冲突声明）都显式失败，不静默丢弃——少一个边界条件或一组
 * 荷载的结果会"看起来正常"却偏小。
 *
 * **面荷载**对板/墙（`shell4`）已接通：`global-Z` 投影到单元法向、`local-z`
 * 直接取法向压力，同一壳的多条声明在一个工况内累加成一个标量（见
 * {@link appendSurfaceLoad}）。它之所以能接通，是因为 femrs 内核补了
 * `Shell4::pressure` + `addShell4(..., pressure?)`——内核只收法向标量。
 *
 * > **已知限制**（[ADR-0007](../../../docs/adr/0007-engineering-model-vs-analysis-model.md)）：
 * > 未处理节点区域的**偏心**——带偏心的梁柱节点需要多个结点 + 刚性约束，
 * > 当前一律按"同心、共结点"处理。需要时应扩展派生规则。
 */
export function deriveAnalysisModel(
  documentV4: DerivationSource,
  rules: DerivationRules = DEFAULT_RULES,
): DerivationResult {
  return derivationResultOf(deriveInternal(documentV4, rules).result)
}

/**
 * 为**默认派生规则**加一层本次派生内的截面几何缓存。
 *
 * `frameSectionGeometry` 不是只算 A/I/J：默认形状里的塑性截面模量要按切片
 * 积分（矩形并集还会做两遍），单次可能到毫秒级。同一份大模型里成千上万根
 * 构件往往只引用一百多个截面；`elementPropsFor` 逐个单元调用 `propsFor`，
 * 没有这层缓存时同一截面的几何会被反复计算。
 *
 * 缓存只由本次 `deriveInternal` 的闭包持有，**不跨派生保留**：文档层允许
 * 宿主 / AI 原地改写截面对象，按对象身份做全局缓存可能把旧几何配给新尺寸。
 * 自定义派生规则原样返回，是否缓存由规则自己决定。
 */
function cachedSectionGeometryRules(rules: DerivationRules): DerivationRules {
  if (rules !== DEFAULT_RULES) return rules
  const geometryBySection = new Map<FrameSection, SectionGeometryProps>()
  return {
    ...rules,
    propsFor(member, definitions) {
      const section = definitions.section
      if (
        section === undefined ||
        !isFrameSection(section) ||
        definitions.sectionGeometry !== undefined
      ) {
        return rules.propsFor(member, definitions)
      }
      let geometry = geometryBySection.get(section)
      if (geometry === undefined) {
        geometry = frameSectionGeometry(section, definitions.materials)
        geometryBySection.set(section, geometry)
      }
      return rules.propsFor(member, { ...definitions, sectionGeometry: geometry })
    },
  }
}

/** {@link deriveAnalysisModel} 与 {@link deriveAnalysisModelV8} 共用的实现。 */
function deriveInternal(
  documentV4: InternalDerivationSource,
  rules: DerivationRules,
  joints?: DerivationJoints,
): InternalDerivation {
  // 默认规则下按截面复用本次派生的几何；自定义规则保持原样。
  rules = cachedSectionGeometryRules(rules)
  // ADR-0024 P2：**不再投影**。v4 文档的 `loadCases` / `loadCombinations` /
  // `analysisConfig` 直接就是派生输入——每条工况自带类型与专属参数，
  // 派生把它们原样搬进 IR 的 `AnalysisCase`（见 deriveLoadCases）。
  const model: InternalDerivationSource = documentV4
  const dofs = resolveDofs(rules)
  const members = requireCollection<StructMember>(model.members, 'members')
  // 四族截面是**独立集合**（ADR-0059 / P4-A）：frame → frameSections，
  // surface → surfaceSections，solid → solidSections，cable → cableSections；
  // 引用错族由解析函数显式失败。
  const frameSections =
    model.frameSections === undefined
      ? []
      : requireCollection<FrameSection>(model.frameSections, 'frameSections')
  const surfaceSections =
    model.surfaceSections === undefined
      ? []
      : requireCollection<SurfaceSection>(model.surfaceSections, 'surfaceSections')
  const solidSections =
    model.solidSections === undefined
      ? []
      : requireCollection<SolidSection>(model.solidSections, 'solidSections')
  const cableSections =
    model.cableSections === undefined
      ? []
      : requireCollection<CableSection>(model.cableSections, 'cableSections')
  const materials =
    model.materials === undefined
      ? []
      : requireCollection<StructMaterial>(model.materials, 'materials')
  // 材料表供组合截面按分区 materialId 查 E，且是 **v8 → SI 的唯一换算点**
  // （E kPa → Pa、density kN/m³ → kg/m³）。**首个同名 id 生效**，与显式解析
  // 的 `find` 语义一致——重复 id 由文档校验器报错，但派生不能因为"map 用后来者
  // 覆盖"而与显式解析分裂。
  const materialById = new Map<string, ResolvedMaterial>()
  for (const material of materials) {
    const resolved = resolveStructMaterial(material)
    if (!materialById.has(resolved.id)) materialById.set(resolved.id, resolved)
  }
  /**
   * 构件 id → 参考材料（SI）。温度 / 阶段自重等下游按 member 取材料，
   * 不再回头猜 `member.materialId`（v8 已删除该字段）。
   */
  const materialByMember = new Map<number, ResolvedMaterial>()
  const supports =
    model.supports === undefined ? [] : requireCollection<Support>(model.supports, 'supports')
  // Link 是独立实体（不是构件）：缺失 = 没有 Link，与旧文档的派生结果逐位一致。
  const links =
    model.links === undefined
      ? []
      : requireCollection<DocumentLink | DocumentMemberV8>(model.links, 'links')
  // v10 Link 属性库：id → 定义。重复 id 是文档 error（校验器先拦）；派生是公开
  // 入口，遇到重复时不能"取第一个"静默继续——引用到哪一个定义会随数组顺序漂移。
  const linkProperties =
    model.linkProperties === undefined
      ? []
      : requireCollection<LinkPropertyDef>(model.linkProperties, 'linkProperties')
  const linkPropertyById = new Map<string, LinkPropertyDef>()
  for (const property of linkProperties) {
    if (typeof property !== 'object' || property === null) continue
    const id: unknown = (property as { readonly id?: unknown }).id
    if (typeof id !== 'string' || id.length === 0) continue
    if (linkPropertyById.has(id)) {
      throw new Error(
        `link-property-id-duplicate: linkProperties 中 id=${JSON.stringify(id)} 重复；` +
          'Link 构件按 id 引用属性，重复 id 会让求解静默选到其中一个定义。请改成文档内唯一。',
      )
    }
    linkPropertyById.set(id, property)
  }
  // 刚性连接（P5.2）：同样是可选字段，缺省 = 没有 MPC，旧文档逐位不变。
  const rigidLinks =
    model.rigidLinks === undefined
      ? []
      : requireCollection<DocumentRigidLink | DocumentRigidLinkV7>(model.rigidLinks, 'rigidLinks')
  const patterns =
    model.patterns === undefined
      ? []
      : requireCollection<LoadPattern | LoadPatternV7>(model.patterns, 'patterns')
  // 时程函数是**可选**字段：旧文档没有它，legacy 内联波形照常派生。
  const timeFunctions =
    model.timeFunctions === undefined
      ? []
      : requireCollection<TimeFunction>(model.timeFunctions, 'timeFunctions')
  // 命名质量源同样是可选字段：旧文档没有它，行为与改造前逐位一致。
  const massSources =
    model.massSources === undefined
      ? []
      : requireCollection<MassSourceDef>(model.massSources, 'massSources')
  // 命名反应谱库同样是可选字段：旧文档没有它，legacy 内联谱照常派生。
  const responseSpectra =
    model.responseSpectra === undefined
      ? []
      : requireCollection<ResponseSpectrumDef>(model.responseSpectra, 'responseSpectra')
  const rawLoadCasesInput =
    model.loadCases === undefined
      ? []
      : requireCollection<DocumentLoadCase>(model.loadCases, 'loadCases')
  // 施工阶段的按组激活 / 拆除在**派生期**展开（ADR-0036）：组 → 成员来自当前
  // 文档的 `member.groupIds`（单一真相源），展开结果规范化后写回 IR 的阶段定义，
  // 因此"按组"与"手写 id"两种表达得到同一份 IR 与同一个 inputHash。
  const stagedGroupExpansion = expandStagedGroupReferences(
    rawLoadCasesInput,
    members,
    Array.isArray(model.groups) ? model.groups : [],
    links,
  )
  const loadCasesInput = stagedGroupExpansion.loadCases
  const combinationsInput =
    model.loadCombinations === undefined
      ? []
      : requireCollection<DocumentLoadCombination>(model.loadCombinations, 'loadCombinations')

  // ── 派生期第一道闸：未实现的荷载种类 ─────────────────────────────
  // 放在单元 / 荷载派生之前：这是"能不能算"的判断，不该等其它检查都通过才出现；
  // 也覆盖 `planLoadOnlySplits`——它会预先读样式荷载，若先跑到那里，
  // 温度/移动荷载可能已经被当成面荷载参与切分计划。
  // 派生层不依赖文档校验：这是绕过 `StructModelStore.from()` 也拦得住的最后一道闸。
  assertReferencedPatternKindsDerivable(loadCasesInput, patterns)

  // 分析类型必须在**选单元类型之前**确定：梁/柱在 nonlinear-static / arc-length 下
  // 要换成共旋单元（设铰的构件换成集中塑性铰单元）。
  //
  // v4 的类型是**逐工况**的，而当前 IR 只有一张单元表，所以派生必须声明
  // "这套单元公式服务哪种分析"：有共旋类工况就派生共旋单元，否则派生线性单元。
  // 一个模型同时含线性与共旋工况时，线性工况会因单元类型不匹配被 `solveCase`
  // **显式拒绝**（"混合离散需要 P4 的按工况单元分派"），而不是静默用共旋单元
  // 解一个线性题——那会给出不同的刚度却看起来正常。
  const caseAnalysisTypes = new Set<AnalysisType>()
  /** 工况类型（原始值，用于体块的分析路径门禁；不依赖 spec 是否畸形）。 */
  const declaredCaseEntries: { readonly name: unknown; readonly type: CaseType }[] = []
  for (const loadCase of loadCasesInput) {
    if (!isRecord(loadCase) || !isCaseType(loadCase.type)) continue
    declaredCaseEntries.push({ name: loadCase.name, type: loadCase.type })
    try {
      // 断言说明：这里只读 `type` / `spec`；`caseAnalysisType` 是纯函数，
      // 上游已确认 type 是已知 CaseType，spec 结构由文档校验与下面的派生兜底。
      caseAnalysisTypes.add(caseAnalysisType(loadCase as unknown as AnalysisCase))
    } catch {
      // spec 畸形：派生会在 deriveLoadCases 里给出点名错误，这里不抢先失败。
    }
  }
  const declaredAnalysisType: AnalysisType =
    caseAnalysisTypes.has('nonlinear-static') || caseAnalysisTypes.has('arc-length')
      ? caseAnalysisTypes.has('nonlinear-static')
        ? 'nonlinear-static'
        : 'arc-length'
      : caseAnalysisTypes.has('p-delta')
        ? 'p-delta'
        : caseAnalysisTypes.has('pushover')
          ? 'pushover'
          : 'linear'

  const solidMembers = members.filter((member) => isSolidKind(member.kind))

  // ── 非线性类型（P5.2b / ADR-0049）──────────────────────────────
  // `spec.nonlinearity` 缺省 `'geometric'`（旧文档逐位不变）。材料非线性本期
  // **只有实体 J2**；它把 8 顶点体块派生为 hex8-j2，而 hex8-j2 只有非线性静力 /
  // 弧长入口，所以：
  //  - 不能与几何非线性工况混用（hex8_tl + hex8_j2 耦合未做）；
  //  - 不能与线性 / 模态 / 时程等共用一份单元表（hex8-j2 没有那些入口）；
  //  - 框架 / 面构件一律拒绝（没有分布塑性 / 纤维截面）。
  const materialNonlinearCases: unknown[] = []
  const geometricNonlinearCases: unknown[] = []
  for (const entry of declaredCaseEntries) {
    if (entry.type !== 'nonlinear-static') continue
    const loadCase = loadCasesInput.find((candidate) => candidate.name === entry.name)
    const spec: unknown = isRecord(loadCase) ? loadCase['spec'] : undefined
    const solution: unknown = isRecord(spec) ? spec['solution'] : undefined
    const path = solution === undefined ? 'standard' : solution
    if (path !== 'standard' && path !== 'arc-length') continue
    const nonlinearity: unknown = isRecord(spec) ? spec['nonlinearity'] : undefined
    if (nonlinearity === undefined || nonlinearity === 'geometric') {
      geometricNonlinearCases.push(entry.name)
    } else if (nonlinearity === 'material') {
      materialNonlinearCases.push(entry.name)
    } else {
      throw new Error(
        `case-nonlinearity-invalid: 工况 ${describeValue(entry.name)} 的 spec.nonlinearity=` +
          `${describeValue(nonlinearity)} 非法；只接受 'geometric'（缺省）或 'material'。`,
      )
    }
  }
  const nonlinearity: NonlinearityMode = materialNonlinearCases.length > 0 ? 'material' : 'geometric'
  if (materialNonlinearCases.length > 0) {
    if (geometricNonlinearCases.length > 0) {
      throw new Error(
        'solid-material-geometric-mixed: 模型里同时有几何非线性（缺省）与材料非线性' +
          `（工况 ${materialNonlinearCases
            .slice(0, 3)
            .map((name) => describeValue(name))
            .join('、')}）工况：几何非线性派生 hex8-tl、材料非线性派生 ` +
          `${HEX8_J2_ELEMENT_TYPE.id}，而几何 + 材料耦合本期未实现（内核拒绝混用）。` +
          '一份模型只有一张单元表，请拆成两份模型，或把所有非线化工况统一成同一种非线性类型。',
      )
    }
    const nonSolidStructural = members.filter(
      (member) => isFrameKind(member.kind) || isSurfaceKind(member.kind),
    )
    if (nonSolidStructural.length > 0) {
      const first = nonSolidStructural[0]!
      throw materialNonlinearityMemberKindUnsupported(
        first,
        new Set(nonSolidStructural.map((member) => member.kind)),
      )
    }
    if (solidMembers.length === 0) {
      throw new Error(
        'solid-material-nonlinear-requires-solid: 工况 ' +
          `${materialNonlinearCases
            .slice(0, 3)
            .map((name) => describeValue(name))
            .join('、')} 声明了材料非线性（spec.nonlinearity = 'material'），` +
          '但模型里没有体块（solid）构件：本期材料非线性**只有实体 J2**' +
          `（${HEX8_J2_ELEMENT_TYPE.id}），框架 / 面没有分布塑性 / 纤维截面。` +
          "请添加体块，或把非线性类型改回 'geometric' / 改用线性静力。",
      )
    }
    // 材料非线性与其它工况共用单元表：hex8-j2 没有线性 / 模态 / 时程等入口。
    const materialNames = new Set(materialNonlinearCases)
    const otherCases = declaredCaseEntries.filter((entry) => !materialNames.has(entry.name))
    if (otherCases.length > 0) {
      throw new Error(
        'solid-material-nonlinear-mixed-analysis: 模型里同时有材料非线性工况（' +
          `${materialNonlinearCases
            .slice(0, 3)
            .map((name) => describeValue(name))
            .join('、')}）与其它工况（` +
          `${otherCases
            .slice(0, 3)
            .map((entry) => `${describeValue(entry.name)}（${entry.type}）`)
            .join('、')}）：一份模型只有一张单元表，材料非线性会把 8 顶点体块全部派生为 ` +
          `${HEX8_J2_ELEMENT_TYPE.id}，而它只有非线性静力 / 弧长入口。` +
          '请把材料非线性工况单独建成一份模型，或把其它工况改成本模型内的材料非线性工况。',
      )
    }
  }

  // ── 体块的分析路径门禁（P5.2 / ADR-0040 §2）───────────────────────
  // 用**原始工况类型**而不是 `declaredAnalysisType`：后者把 modal / 时程 / 反应谱 /
  // 施工阶段一律收敛成 `linear`，元素选型那一层根本看不到它们——而"模态里
  // 8 顶点体块会派生 hex8-tl（无 TL 一致质量）"正是**静默**错误。
  //
  // P5.2 的实体路径：
  //   linear-static / modal：线性实体（hex8 / tet4）；
  //   nonlinear-static（standard / arc-length）：只有 8 顶点六面体 → hex8-tl；
  //   nonlinear-static（p-delta / displacement-control）与其它类型：无实体装配路径。
  if (solidMembers.length > 0) {
    /** 4 顶点体块（派生 tet4，没有 TL 版本）。 */
    const tet4Members = solidMembers.filter((member) => {
      const vertices: unknown = member.vertices
      return Array.isArray(vertices) && vertices.length === 4
    })
    const unsupportedCases = declaredCaseEntries.filter(
      (entry) =>
        entry.type !== 'linear-static' &&
        entry.type !== 'modal' &&
        entry.type !== 'nonlinear-static',
    )
    // 上面的过滤只处理"非 nonlinear-static"；nonlinear-static 的 solution 要逐条看
    // spec，畸形 spec 交给 deriveLoadCases 报（这里不抢先失败）。
    for (const entry of declaredCaseEntries) {
      if (entry.type !== 'nonlinear-static') continue
      const loadCase = loadCasesInput.find((candidate) => candidate.name === entry.name)
      const spec: unknown = isRecord(loadCase) ? loadCase['spec'] : undefined
      const solution: unknown = isRecord(spec) ? spec['solution'] : undefined
      const normalizedSolution = solution === undefined ? 'standard' : solution
      if (normalizedSolution === 'standard' || normalizedSolution === 'arc-length') continue
      // p-delta / displacement-control / 未知 solution：实体没有对应入口。
      // 材料非线性与它们组合是"选了材料非线性却走不到 J2"——单独说清楚。
      if (isRecord(spec) && spec['nonlinearity'] === 'material') {
        throw new Error(
          `solid-material-nonlinear-path-unsupported: 工况 ${describeValue(entry.name)} 声明了` +
            `材料非线性（spec.nonlinearity = 'material'），但 solution=${describeValue(solution)}：` +
            '材料非线性只在力控制 Newton（standard）与弧长法（arc-length）上接通；' +
            "P-Δ / 位移控制没有 J2 实体入口。请把 solution 改成 'standard' / 'arc-length'，" +
            "或把 nonlinearity 改回 'geometric'。",
        )
      }
      const already = unsupportedCases.some((candidate) => candidate.name === entry.name)
      if (!already) unsupportedCases.push(entry)
    }
    if (unsupportedCases.length > 0) {
      const list = unsupportedCases
        .slice(0, 5)
        .map((entry) => `${describeValue(entry.name)}（${entry.type}）`)
        .join('、')
      const more = unsupportedCases.length > 5 ? ` 等 ${unsupportedCases.length} 条` : ''
      throw new Error(
        `solid-analysis-unsupported: 模型里有体块（solid，构件 ${solidMembers
          .slice(0, 5)
          .map((member) => member.id)
          .join('、')}${solidMembers.length > 5 ? ' 等' : ''}），` +
          `但工况 ${list}${more} 的分析类型没有实体装配路径；` +
          'P5.2 的实体只支持**线性静力 / 模态**与**几何非线性静力（standard）/ 弧长**：' +
          'P-Δ / 屈曲 / 时程 / 反应谱 / 施工阶段都没有实体入口（实体没有几何刚度 K_g / ' +
          '动力基准 / 阶段安装构形）。按线性单元凑合求解会得到看起来正常、物理错误的结果。' +
          '请把这些工况改成 linear-static / nonlinear-static（standard 或 arc-length）/ modal，' +
          '或把体块构件移出模型。',
      )
    }

    // 几何非线性路径要求 8 顶点六面体：tet4 没有 TL / J2 版本，
    // 派生再挡一次并给替代（材料模式的消息单独给，避免说成"TL 四面体"）。
    const geometricCases = declaredCaseEntries.filter((entry) => {
      if (entry.type !== 'nonlinear-static') return false
      const loadCase = loadCasesInput.find((candidate) => candidate.name === entry.name)
      const spec: unknown = isRecord(loadCase) ? loadCase['spec'] : undefined
      const solution: unknown = isRecord(spec) ? spec['solution'] : undefined
      const caseNonlinearity: unknown = isRecord(spec) ? spec['nonlinearity'] : undefined
      // 材料非线性走自己的分支；畸形 spec（非对象 / 未知 solution）不在这里猜，
      // 交给 deriveLoadCases 报。
      return (
        caseNonlinearity !== 'material' &&
        (solution === undefined || solution === 'standard' || solution === 'arc-length')
      )
    })
    if (materialNonlinearCases.length > 0 && tet4Members.length > 0) {
      throw new Error(
        `solid-tet4-material-nonlinear-unsupported: 模型里有 4 顶点体块（构件 ` +
          `${tet4Members.slice(0, 5).map((member) => member.id).join('、')}` +
          `${tet4Members.length > 5 ? ' 等' : ''}），但工况 ` +
          `${materialNonlinearCases.slice(0, 3).map((name) => describeValue(name)).join('、')} ` +
          '声明了材料非线性：材料非线性实体只有**六面体**版本（hex8-j2），四面体没有 J2 单元。' +
          '请把这些体块改成 8 顶点六面体，或把分析类型改成 linear-static / 几何非线性。',
      )
    }
    if (geometricCases.length > 0 && tet4Members.length > 0) {
      throw new Error(
        `solid-tet4-nonlinear-unsupported: 模型里有 4 顶点体块（构件 ` +
          `${tet4Members.slice(0, 5).map((member) => member.id).join('、')}` +
          `${tet4Members.length > 5 ? ' 等' : ''}），但工况 ` +
          `${geometricCases.slice(0, 3).map((entry) => describeValue(entry.name)).join('、')} ` +
          '是几何非线性 / 弧长：几何非线性实体只有**六面体**版本（hex8-tl），四面体没有 TL 单元。' +
          '请把这些体块改成 8 顶点六面体，或把分析类型改成 linear-static。',
      )
    }

    // 模态与几何非线性**共用同一份单元表**：有几何非线性工况时 8 顶点体块会派生
    // hex8-tl，而 hex8-tl 没有模态路径。文档层也报同一条；派生是公开入口，必须
    // 自己再挡一次（绕过文档校验也能直接派生）。
    const hasModalCase = declaredCaseEntries.some((entry) => entry.type === 'modal')
    const hex8Solid = solidMembers.some((member) => {
      const vertices: unknown = member.vertices
      return Array.isArray(vertices) && vertices.length === 8
    })
    if (hasModalCase && geometricCases.length > 0 && hex8Solid) {
      throw new Error(
        'solid-modal-nonlinear-model-mixed: 模型里同时有**模态**工况与**几何非线性**' +
          '（nonlinear-static / arc-length）工况，8 顶点体块在几何非线性下会派生 ' +
          `hex8-tl（${HEX8_TL_ELEMENT_TYPE.id}）——它没有模态路径（无 TL 一致质量）。` +
          '一份模型只有一张单元表，不能在同一个体块上同时满足两种离散。' +
          '请把模态与几何非线性拆成两份模型，或把模态工况改成线性静力。',
      )
    }
  }
  // ── 纯板 / 纯膜的分析路径门禁（P4.2 / ADR-0041）──────────────────
  // 用**原始工况类型**而不是 `declaredAnalysisType`：后者把 modal / 时程 / 反应谱 /
  // 施工阶段一律收敛成 `linear`，元素选型那一层根本看不到它们。纯板膜的可用路径
  // 只有两条：linear / modal（线性单元）与 nonlinear-static（standard / arc-length，
  // 共旋单元）；屈曲 / P-Δ / 时程 / 反应谱 / 施工阶段都没有对应装配路径。
  //
  // 与实体门禁同一立场：混合模型里只要**有一条**工况没有纯板膜路径就显式失败——
  // 一份模型只有一张单元表，不能让"线性工况能算"掩盖"另一条工况会静默用错单元"。
  const plateMembraneMembers = members.filter((member) => {
    if (!isSurfaceKind(member.kind)) return false
    const raw: unknown = member.surface
    if (!isRecord(raw)) return false
    const behavior: unknown = raw['behavior']
    return behavior === 'plate' || behavior === 'membrane'
  })
  if (plateMembraneMembers.length > 0) {
    const unsupportedCases = declaredCaseEntries.filter((entry) => {
      if (entry.type === 'linear-static' || entry.type === 'modal') return false
      // nonlinear-static 一律交给 `plateMembraneTypeFor` 选型：standard / arc-length
      // 派共旋版，p-delta / displacement-control 在那里给出点名分析类型的消息。
      if (entry.type === 'nonlinear-static') return false
      return true
    })
    if (unsupportedCases.length > 0) {
      const list = unsupportedCases
        .slice(0, 5)
        .map((entry) => `${describeValue(entry.name)}（${entry.type}）`)
        .join('、')
      const more = unsupportedCases.length > 5 ? ` 等 ${unsupportedCases.length} 条` : ''
      throw new Error(
        `surface-behavior-analysis-unsupported: 模型里有纯板 / 纯膜面（构件 ` +
          `${plateMembraneMembers.slice(0, 5).map((member) => member.id).join('、')}` +
          `${plateMembraneMembers.length > 5 ? ' 等' : ''}），但工况 ${list}${more} 的分析类型` +
          '没有纯板 / 纯膜装配路径。纯板 / 纯膜只支持：**linear / modal**（线性 ' +
          `${PLATE4_ELEMENT_TYPE.id} / ${MEMBRANE4_ELEMENT_TYPE.id}，三角面为 ` +
          `${PLATE3_ELEMENT_TYPE.id} / ${MEMBRANE3_ELEMENT_TYPE.id}）与 ` +
          `**nonlinear-static / arc-length**（共旋 ${PLATE4_COROTATIONAL_ELEMENT_TYPE.id} / ` +
          `${MEMBRANE4_COROTATIONAL_ELEMENT_TYPE.id}，三角面为 ` +
          `${PLATE3_COROTATIONAL_ELEMENT_TYPE.id} / ${MEMBRANE3_COROTATIONAL_ELEMENT_TYPE.id}）。` +
          '屈曲 / P-Δ 需要纯板膜的几何刚度 K_g（内核没有该装配路径；共旋版的几何刚度已含在' +
          '一致切线里，用增量加载代替线性屈曲）；时程 / 反应谱 / 施工阶段也没有板膜入口。' +
          '请改用上述路径，或把该面的行为改回 shell。',
      )
    }
  }

  /** 体块是否需要材料密度：模态的质量只来自材料密度（静力不读质量，除非有自重）。 */
  const solidRequiresMass = caseAnalysisTypes.has('modal')

  const nodes: AnalysisNode[] = []
  const elements: AnalysisElement[] = []
  /** 非阻断警告（变截面特性插值等）；随结果返回，不打日志。 */
  const warnings: DerivationWarning[] = []
  // ── 未实现的假定：刚性楼板 / 刚性隔板 ───────────────────────────
  // `analysisConfig.assumptions.rigidDiaphragm` 目前只有字段、内核没有任何
  // MPC / 刚性隔板装配。若不提示，用户勾选该假定后楼板仍按非刚性（实际单元
  // 刚度）计算，结果看起来正常却与假定的力学前提不符。这里在派生入口显式
  // warning（随结果 / 快照 / 分析响应一起返回）；不升级为 error，是因为模型
  // 仍可按非刚性楼板计算，只是结果不得按该假定使用。
  // 「施工阶段 + rigidDiaphragm」另由文档校验器 error 拒绝
  // （stage-with-rigid-diaphragm），不依赖这条 warning。
  if (model.analysisConfig?.assumptions?.rigidDiaphragm === true) {
    warnings.push({
      code: 'rigid-diaphragm-unimplemented',
      message:
        'analysisConfig.assumptions.rigidDiaphragm=true，但当前内核没有实现刚性楼板 / ' +
        '刚性隔板（MPC）假定：本次派生不会生成任何隔板约束，楼板将按实际单元刚度' +
        '（非刚性楼板）计算。请不要把结果当作满足刚性楼板假定的结果用于设计；' +
        '若确实需要该假定，请关闭 rigidDiaphragm 并显式建立刚性连接，或等待后续版本支持。' +
        '若同时存在施工阶段，文档校验会直接报 stage-with-rigid-diaphragm。',
    })
  }
  const memberToElements = new Map<number, readonly number[]>()
  const memberToNodes = new Map<number, readonly number[]>()
  const memberById = new Map<number, StructMember>()
  const materialUse = new Map<string, MaterialUsage>()
  /**
   * `load-only` 虚面的角点：不派生单元，但导荷要用它定义边。
   *
   * 它**不是**分析模型的一部分（IR 里没有"虚面"），只在本函数内、派生荷载时使用。
   * 键是构件 id，值为沿周边顺序的 3 / 4 个角点。
   */
  const loadOnlyCorners = new Map<number, SurfaceCornerSet>()

  /**
   * 杆件单元 id → 该单元在**构件 i→j 参数**上的区间 `[start, end]`（0 = i 端、1 = j 端）。
   *
   * 虚面导荷要把"边参数上的折线图式"落到每个单元的两端：没有这层映射就只能
   * 把整套图式摊到一个平均集度上（那正是"等效均布"）。只对 frame 单元有值。
   */
  const elementRatios = new Map<number, readonly [number, number]>()

  /**
   * frame3d 单元 id → 截面高度 `h`（m，沿单元局部 z）。
   *
   * 只在**温度梯度**时需要；它不进单元 props（否则所有既有模型的 IR 都会多一个
   * 键、inputHash 全部失效），而是随 `temperatureLoads[].sectionDepth` 进入 IR。
   * 变截面构件每段各自记录（按段截面），不拿整根构件的一个高度。
   */
  const elementSectionHeight = new Map<number, number>()

  /**
   * 截面高度按截面对象在本次派生内复用。
   *
   * 高度供温度梯度的 `sectionDepth` 使用，每个 frame 单元都会取一次；没有缓存
   * 时 `frameSectionHeight` 会重新走 `partCentroid`（含形状计算）与 `partExtent`。
   * 同一截面在构件之间通常大量重复，按对象缓存只算一次。同样不跨派生保留。
   */
  const sectionHeightBySection = new Map<FrameSection, number | undefined>()
  const cachedFrameSectionHeight = (section: FrameSection): number | undefined => {
    if (sectionHeightBySection.has(section)) return sectionHeightBySection.get(section)
    const height = frameSectionHeight(section)
    sectionHeightBySection.set(section, height)
    return height
  }

  const nodeIndex = new Map<string, number>()
  /**
   * v7 是否需要维护"坐标键 → 结点"的 `nodeIndex`。
   *
   * v7 的锚点按 joint 身份解析（`memberEndJointNode`）、刚性连接按 joint 身份解析，
   * 都不需要坐标键。唯一还需要它的是**质量源**：它把面荷载按角点均分质量，
   * 只拿得到坐标（`massSurfacePolygon`）。没有质量源时，维护 10 万个字符串键
   * 纯属浪费（实测约 260 ms + 相应 GC）。
   */
  const trackNodeIndex = joints === undefined || massSources.length > 0
  /** v7：joint id → 分析结点 id（同一个 joint 只登记一次）。 */
  const jointNodes = new Map<number, number>()
  /**
   * v7 细分内部结点（`an:<n>`）的下一个编号。
   *
   * 从 `maxJointId + 1` 起：内部结点没有文档身份，绝不能占用某个 joint 的 id——
   * 否则"分析结点编号 == joint id"这条不变量会在"先细分、后有 joint"的模型里
   * 悄悄把结果绑到别的结点上。v6 没有这套编号，用不到它。
   */
  let nextInternalNodeId = joints === undefined ? 0 : joints.maxJointId + 1
  /**
   * 结点查找键：v6 用 1 µm 容差键（"同坐标视为同一结点"），v7 用**精确坐标**
   * （身份由 joint id 给出，不允许两个不同 joint 因为坐标相近被并成一个）。
   */
  const nodeKeyOf = (point: readonly [number, number, number]): string =>
    joints === undefined ? nodeKey(point, rules.nodeTolerance) : exactNodeKey(point)

  /** v6：按坐标容差合并；v7：细分内部结点用 `an:<n>` 独立命名空间。 */
  const nodeOf = (point: readonly [number, number, number]): number => {
    if (joints === undefined) {
      const key = nodeKey(point, rules.nodeTolerance)
      const existing = nodeIndex.get(key)
      if (existing !== undefined) return existing
      const id = nodes.length + 1
      nodeIndex.set(key, id)
      nodes.push({ id, coords: [point[0], point[1], point[2]] })
      return id
    }
    // 只有"没有文档身份的细分点"会走到这里（桩号 / 等分 / 虚面导荷折点）。
    const id = nextInternalNodeId
    nextInternalNodeId += 1
    if (trackNodeIndex) nodeIndex.set(nodeKeyOf(point), id)
    nodes.push({ id, coords: [point[0], point[1], point[2]] })
    return id
  }

  /** v7：按 joint 身份登记分析结点（id 直接复用 joint id）。 */
  const jointNodeOf = (jointId: number): number => {
    const existing = jointNodes.get(jointId)
    if (existing !== undefined) return existing
    const coords = joints?.coordsById.get(jointId)
    if (coords === undefined) {
      throw new Error(
        `派生内部不一致：joint ${jointId} 不在结点表里；v7 文档应当先通过 validateProjectDocumentV8。` +
          '请报告这个缺陷。',
      )
    }
    jointNodes.set(jointId, jointId)
    if (trackNodeIndex) {
      const key = nodeKeyOf(coords)
      const occupied = nodeIndex.get(key)
      if (occupied !== undefined && occupied !== jointId) {
        // 只有质量源还按坐标反查结点（见 `trackNodeIndex`）：两个 joint 坐标
        // 完全重合时无法回答"这个角点属于哪个 joint"，静默取一个会把质量加到
        // 错误的结点上。显式失败，让用户把结点错开或改用附加质量。
        throw new Error(
          `v7-derivation-coincident-joints: joint ${jointId} 与 joint ${occupied} 的坐标完全重合` +
            `（${coords.join(', ')}），而本模型的质量源需要按坐标把面荷载角点解析成结点：` +
            '坐标重合时无法确定该加到哪个 joint，静默取一个会让质量分布错误。' +
            '请把两个结点错开（splitJoint 的铰接拆分不影响派生，但质量源不支持重合坐标），' +
            '或用 massSources 的附加节点质量代替按面荷载折算。',
        )
      }
      nodeIndex.set(key, jointId)
    }
    nodes.push({ id: jointId, coords: [coords[0], coords[1], coords[2]] })
    return jointId
  }

  /**
   * 1-joint 落地 Link 的**虚拟固定结点**（j 端接地）：分配一个不占用任何
   * joint id / 内部细分编号的新结点，坐标取 i 端坐标（Link 的 j 端本就没有
   * 几何意义；显式局部轴由 linkAxes / beta 给出）。它**不写入** `nodeIndex`
   * ——质量源按坐标反查时应仍然命中真实 joint，而不是这个虚拟地结点。
   *
   * v6 没有 joint 身份，用 `nodes.length + 1`（与 nodeOf 的发号同一序列）；
   * v7 用 `an:<n>` 内部命名空间的下一号，绝不占用文档 joint id。
   */
  const virtualGroundNodeOf = (coords: readonly [number, number, number]): number => {
    const id = joints === undefined ? nodes.length + 1 : nextInternalNodeId
    if (joints !== undefined) nextInternalNodeId += 1
    nodes.push({ id, coords: [coords[0], coords[1], coords[2]] })
    return id
  }

  /**
   * 构件控制点 → 分析结点。
   *
   * v6 按坐标合并；v7 按 `memberJoints` 的**身份**逐一登记，`points/corners/vertices`
   * 只用于对齐顺序（几何值必须与 joint 坐标一致，由 v7 校验器保证）。
   */
  const memberNodeIds = (
    member: StructMember,
    points: readonly Point3[],
  ): readonly number[] => {
    if (joints === undefined) return points.map(nodeOf)
    const memberJointIds = joints.memberJointIds.get(member.id)
    if (memberJointIds === undefined) {
      throw new Error(
        `派生内部不一致：构件 ${member.id} 在 v7 身份表里没有 joint 引用；` +
          'v7 文档应当先通过 validateProjectDocumentV8。请报告这个缺陷。',
      )
    }
    if (memberJointIds.length !== points.length) {
      throw new Error(
        `派生内部不一致：构件 ${member.id} 有 ${points.length} 个几何控制点，` +
          `但 joint 引用有 ${memberJointIds.length} 个；请报告这个缺陷。`,
      )
    }
    return memberJointIds.map(jointNodeOf)
  }

  /**
   * v7：把内部连接点的 t 并入细分参数。
   *
   * 返回按升序去重的参数表，以及"参数 → joint id"（端点与内部连接点）。
   * 其它参数（变截面桩号 / 等分点 / 虚面导荷折点）没有文档身份，仍走
   * `nodeOf` 的 `an:<n>` 命名空间。v6 没有内部连接点，这个映射为空。
   */
  const mergeInteriorRatios = (
    member: StructMember,
    baseRatios: readonly number[],
  ): {
    readonly ratios: readonly number[]
    readonly jointAt: ReadonlyMap<number, number>
  } => {
    const memberJointIds = joints?.memberJointIds.get(member.id)
    const interior = joints?.interiorJoints.get(member.id) ?? []
    const jointAt = new Map<number, number>()
    if (memberJointIds !== undefined) {
      const first = memberJointIds[0]
      const last = memberJointIds[memberJointIds.length - 1]
      if (first !== undefined) jointAt.set(0, first)
      if (last !== undefined) jointAt.set(1, last)
    }
    for (const split of interior) jointAt.set(split.at, split.joint)
    if (interior.length === 0) return { ratios: baseRatios, jointAt }
    const values = [...baseRatios, ...interior.map((split) => split.at)].sort((a, b) => a - b)
    const ratios: number[] = []
    for (const value of values) {
      if (ratios.length > 0 && ratios[ratios.length - 1] === value) continue
      ratios.push(value)
    }
    return { ratios, jointAt }
  }

  /** 按参数表落结点：端点在 `jointAt` 里就按 joint 身份，其余走细分命名空间。 */
  const ratioNodeIds = (
    member: StructMember,
    plan: { readonly ratios: readonly number[]; readonly jointAt: ReadonlyMap<number, number> },
  ): readonly number[] =>
    plan.ratios.map((at) => {
      const joint = plan.jointAt.get(at)
      return joint === undefined ? nodeOf(pointAtRatio(member, at)) : jointNodeOf(joint)
    })

  // ── 虚面导荷的切分计划：必须在派生单元**之前**算 ─────────────────
  // 折点由虚面几何（屈服线）决定，与荷载集度 / 工况无关；先收集折点，梁才能
  // 在折点处切开、每段落在图式的一段线性区间内。详见 planLoadOnlySplits。
  // 一次派生只建一份索引，且只有真正查边覆盖时才构建：切分计划与下面的实际
  // 导荷共用同一批候选，不能每个虚面 / 每个工况都重新遍历全部杆件；没有
  // target='frames' 的面荷载时（大模型常态）连索引都不建。
  const planMembers = new Map<number, StructMember>()
  for (const member of members) planMembers.set(member.id, member)
  let frameCoverIndexCache: FrameCoverIndex | undefined
  const frameCoverIndex: FrameCoverIndexProvider = () => {
    if (frameCoverIndexCache === undefined) {
      frameCoverIndexCache = frameCoverIndexOf(planMembers.values())
    }
    return frameCoverIndexCache
  }
  const loadSplitPoints = planLoadOnlySplits(
    loadCasesInput,
    patterns,
    planMembers,
    rules.nodeTolerance,
    frameCoverIndex,
  )

  let elementId = 0
  for (const member of members) {
    if (memberById.has(member.id)) {
      throw new Error(
        `member-duplicate: 构件 id ${member.id} 重复；支座与荷载都按构件 id 锚定，` +
          '重复编号会让锚点/线荷载静默指向其中一个构件，而不是报错。' +
          '请把构件改成文档内唯一编号（删除不回收编号，`nextId` 只增不减）。',
      )
    }

    // 维度专属字段用错（surface 出现在框架 / 体块上、v4 的 behavior 残留）：
    // 派生是公开入口，必须在这里显式失败，而不是静默按缺省解释。
    assertMemberKindFields(member)

    // 只导荷的面：不派生单元（不参与刚度），但角点仍落结点——它们若与周边框架
    // 端点重合会复用同一结点；只属于它的孤立结点在下面统一剔除（见 pruneUnusedNodes）。
    if (isLoadOnlyMember(member)) {
      // 虚面不派生单元，"沿杆长变截面"没有细分语义；静默忽略 taper 会让用户
      // 以为变截面生效，实际这块面既没有刚度、也没有按变截面导荷。
      if (member.taper !== undefined) {
        throw new Error(
          `taper-member-kind-unsupported: 构件 ${member.id}（${member.kind}）是 load-only 虚面，` +
            '却声明了 taper；虚面不派生单元，没有"沿杆长变截面"的细分语义。' +
            '请删除 taper，或把构件改成参与刚度的梁 / 柱。',
        )
      }
      // 虚面没有朝向/端面，beta 与 offsets 在文档校验器里已报 error；派生入口也要拦。
      assertNoSectionOrientation(member)
      // 虚面更不会有单元，塑性铰无处安放；静默忽略等于"设了铰却没算"。
      assertNoPlasticHinge(member)
      // 虚面同样没有"构件端部"：释放若被静默丢掉，用户会以为板边的梁端已经铰接。
      assertNoReleases(member, '它是 load-only 虚面，不派生任何单元')
      // 与板/墙派生 shell4 共用同一份几何/points 校验：虚面同样用两个对角角点
      // 作为构件端点锚点、用 corners 定义四条边。错误文案仍来自 surfaceCorners。
      assertPoints(member, SHELL4_ELEMENT_TYPE.id)
      const corners = transferCorners(member, rules.nodeTolerance)
      loadOnlyCorners.set(member.id, corners)
      memberToNodes.set(member.id, memberNodeIds(member, corners))
      memberById.set(member.id, member)
      // 不 resolveSection / resolveMaterial：没有单元就没有 E / 截面特性；
      // 虚面的荷载传递也不需要壳厚。材料密度也不参与（自重不会自动施加）。
      continue
    }

    // 塑性铰只对梁 / 柱有意义（壳没有集中铰、虚面不派生单元）：派生是公开入口，
    // 不能等求解器才失败——那会把"字段写错"报成"单元类型不支持"。
    assertNoPlasticHinge(member)

    const type = rules.elementTypeFor(member, declaredAnalysisType, nonlinearity)
    assertPoints(member, type)
    // 索：框架专属字段（释放 / 刚臂 / 变截面 / 塑性铰 / 分段 / beta / 内部连接点…）
    // 必须在**任何**分支之前拒绝，否则 taper / segments 分支会先报一条"只对框架
    // 有意义"，而用户真正需要知道的是"索根本没有这些语义"。
    if (isCableKind(member.kind)) assertNoCableForbiddenFields(member)
    // 端部释放：写法 / 机构 / 类型支持在这里一次判完（与 IR 校验同一份规则），
    // 后面各派生分支只负责把 i/j 端落到"第一段 / 最后一段"。
    const releases = memberReleases(member, type, dofs)
    // 构件级细分段数（缺省 1）。与变截面 / 虚面导荷切分互斥，见各分支的显式拒绝。
    const segmentCount = memberSegments(member)
    // 塑性铰是否**真的生效**只取决于最终单元类型，不取决于"谁写了 props.plastic"：
    // `elementTypeFor` 与 `propsFor` 是一对，自定义规则可以只改前者。若规则把设铰的
    // 构件派生为 `frame3d` / `shell4`，适配层只认 `frame3d-plastic`，`props.plastic`
    // 会被静默忽略——用户以为做了塑性分析，实际拿到弹性结果，这是危险方向的静默降级。
    // 所以这里按**最终类型**再判一次并显式失败；不靠"warning + 不写 plastic"兜底，
    // 因为少算塑性不会在任何数值上表现出来。
    if (
      declaredAnalysisType === 'nonlinear-static' &&
      member.plasticHinge !== undefined &&
      type !== FRAME3D_PLASTIC_ELEMENT_TYPE.id
    ) {
      throw new Error(
        `plastic-hinge-element-type-mismatch: 构件 ${member.id}（${member.kind}）在 nonlinear-static 下` +
          `声明了 plasticHinge，但派生规则把它派生为 ${type}（不是 ${FRAME3D_PLASTIC_ELEMENT_TYPE.id}）。` +
          '集中塑性铰只有 frame3d-plastic 单元会真正累计塑性转角；其它单元类型不读 props.plastic，' +
          '结果仍是弹性的——但文档里写着"有铰"，用户会以为已经算过塑性重分布。' +
          '请修改 DerivationRules.elementTypeFor：梁 / 柱 + 塑性铰在 nonlinear-static 下必须返回 ' +
          `${FRAME3D_PLASTIC_ELEMENT_TYPE.id}；或删除 plasticHinge；或把分析类型改成 linear` +
          '（线性下塑性铰会被忽略并给出 warning）。',
      )
    }
    // 声明了塑性铰但分析类型不是 nonlinear-static：派生回普通单元（数学上仍是
    // 线性的），但**必须**留下 warning。静默忽略会让用户把"线性结果"当成
    // "塑性铰已经算过"——而塑性铰的意义正是线性解给不出的重分配。
    // arc-length 尤其要说清楚：它派生的是共旋单元，但**该分析类型不会用塑性铰**
    // （弧长入口没有塑性状态量），用户可能刚算完 nonlinear-static 就切了类型。
    if (member.plasticHinge !== undefined && declaredAnalysisType !== 'nonlinear-static') {
      warnings.push({
        code: 'plastic-hinge-ignored',
        member: member.id,
        message:
          declaredAnalysisType === 'arc-length'
            ? `构件 ${member.id}（${member.kind}）声明了 plasticHinge，但分析类型是 arc-length（弧长法）：` +
              `本次派生按 ${type} 计算，**该分析类型不会用塑性铰**（塑性铰被忽略）。` +
              '集中塑性铰是小位移材料非线性，内核只把它接在 solveNonlinear 的 Newton 路径上；' +
              '弧长入口没有对应的塑性状态量。要算材料非线性请改用 nonlinear-static；' +
              '若只是要跟踪后屈曲路径，请删除 plasticHinge。'
            : `构件 ${member.id}（${member.kind}）声明了 plasticHinge，但分析类型是 ` +
              `${declaredAnalysisType}：本次派生按 ${type} 计算，**塑性铰被忽略**。` +
              '塑性铰只在 nonlinear-static 下生效（与几何非线性共用 Newton 路径）。' +
              '要算材料非线性请把 analysisConfig.type 改成 nonlinear-static；' +
              '若本来就不需要铰，请删除 plasticHinge。',
      })
    }
    // ── 体块（hex8 / tet4）：顶点即结点 ───────────────────────────
    // 放在变截面 / 壳分支之前：体块没有变截面、没有 corners、没有厚度，
    // 几何只有 `vertices`（顺序即内核结点顺序）。`points` 只是可省略的锚点，
    // 在 `solidVertices` 里与首末顶点核对。
    if (isAnySolidElementType(type)) {
      assertNoSolidOrientation(member)
      const { vertices } = solidVertices(member, rules.nodeTolerance)
      const solidSection = resolveSolidSection(member, solidSections)
      const material = materialOfSection(member, solidSection, materialById)
      materialByMember.set(member.id, material)
      // 密度只影响自重与集中质量。模态的分析类型在这里被映射成 linear，
      // 所以单独用 `solidRequiresMass` 判断"这次派生需要质量矩阵"。
      const density = resolveDensity(material)
      if (solidRequiresMass && density === undefined) {
        throw new Error(
          `solid-density-missing: 构件 ${member.id}（solid）引用的材料 ${material.name}` +
            `（id ${material.id}）没有 density（kg/m³）。本模型含模态工况，` +
            '实体的质量只来自材料密度（集中质量 ρV）；缺密度会让整块体块的质量为 0，' +
            '频率偏高甚至得到刚体模态，而结果看起来"已经算完"。' +
            '请在材料定义里补上质量密度，或把模型里的模态工况改为线性静力（不读质量）。',
        )
      }
      registerMaterialUse(materialUse, material, member.id)
      // 材料非线性：J2 单元必须有初始屈服应力。**不猜**——缺 fy 时既不退回
      // 理想弹塑性（那需要编一个 fy），也不悄无声息地改回几何非线性。
      if (nonlinearity === 'material') {
        const fy = material.fy
        if (typeof fy !== 'number' || !Number.isFinite(fy) || fy <= 0) {
          throw new Error(
            `solid-material-nonlinear-fy-missing: 构件 ${member.id}（solid）引用的材料 ` +
              `${material.name}（id ${material.id}）没有有效的屈服强度 fy（Pa）：` +
              '本模型声明了材料非线性（spec.nonlinearity = \'material\'），J2 单元需要 fy ' +
              '作为初始屈服面。请在材料定义里填 fy（界面按 MPa 输入，文档层存 Pa）；' +
              '派生不做猜测——缺失时不会退回理想弹塑性 / 几何非线性。',
          )
        }
      }
      // 顶点按 nodeKey 合并成结点：与梁端 / 柱端 / 相邻构件重合时复用同一结点，
      // 这正是"实体-框架共结点 = 铰接"的建模入口（框架提供转动刚度）。
      const nodeIds = memberNodeIds(member, vertices)
      elementId += 1
      const elementProps = elementPropsFor(
        member,
        undefined,
        material,
        materialById,
        density,
        rules,
        declaredAnalysisType,
        nonlinearity,
      )
      elements.push({
        id: elementId,
        type,
        nodes: nodeIds,
        material: material.name,
        props: elementProps,
      })
      memberToElements.set(member.id, [elementId])
      memberToNodes.set(member.id, nodeIds)
      memberById.set(member.id, member)
      continue
    }

    // 壳的 4 个结点来自显式 corners；`points` 只是两个对角角点（构件端点锚点身份）。
    // 在这里一次性取出并校验，后面的 props 与结点都从同一份角点来。
    // ── 变截面：派生细分 + 阶梯化截面 ────────────────────────────
    // 一根构件切成若干**常截面** frame3d 单元，每段取段中点截面。这样自重
    // （体积）、端力、应力与模态质量都由常截面单元自动算对，而**不需要**内核
    // 支持原生非棱柱单元（后者在集中塑性铰前提下走不通）。
    //
    // 注意分支位置：必须在 `resolveSection` 之前——变截面构件可以没有 sectionId
    // （截面全部来自桩号），走常截面路径会因为缺 sectionId 而误报失败。
    if (member.taper !== undefined) {
      // 本期边界：变截面自带分段，再叠加 segments 会让段数相乘 / 端部释放弃置错位。
      // 文档校验报错是给"只读打开"的；派生是公开入口，再 fail-closed 一次。
      if (segmentCount > 1) {
        throw new Error(
          `segments-taper-conflict: 构件 ${member.id}（${member.kind}）同时声明了 ` +
            `segments=${String(segmentCount)} 与 taper（变截面）：变截面已按桩号 + taperSegments ` +
            '自动细分，本期不支持再叠加构件级细分（叠加会把段数相乘、让截面阶梯与释放/偏心落点错位）。' +
            '请先只保留一种：删除 segments，或删除 taper 后再用 segments 做常截面细分。',
        )
      }
      // 先解析桩号（顺带校验"变截面只对梁/柱有意义"），再检查规则给出的单元类型：
      // 板/墙上写 taper 要报"变截面不适用"，而不是一条只讲 shell4 的类型错误。
      // v8：材料来自各桩号截面的 parts，plan 会把整根构件共用的参考材料一并解析。
      const plan = planTaperedMember(
        member,
        member.taper,
        member.taperSegments,
        frameSections,
        materialById,
        warnings,
      )
      const material = plan.material
      // 密度只影响自重，但非法值会在 gravity ≠ 0 时污染结果；给出时必须为正。
      const density = resolveDensity(material)
      registerMaterialUse(materialUse, material, member.id)
      materialByMember.set(member.id, material)
      if (type !== 'frame3d') {
        throw new Error(
          `taper-element-type-unsupported: 构件 ${member.id}（${member.kind}）声明了 taper，` +
            `但派生规则把它派生为 ${type}；变截面细分目前只实现为 frame3d` +
            '（每段一个常截面梁单元）。请改用默认规则，或删除 taper。' +
            (member.plasticHinge === undefined
              ? ''
              : '另外：塑性铰容量只定义在整根构件的两端，变截面细分后中间段端部会多出' +
                '文档里没有的铰；本期内核/bio 未接通变截面塑性铰。' +
                '请按桩号手工拆成多根常截面构件，分别给塑性铰。'),
        )
      }
      // 变截面桩号与虚面导荷折点取并集：桩号决定分段截面（见 plan.segments），
      // 折点决定荷载图式能在哪里改变斜率。两者必须同时成为单元边界，
      // 否则要么截面阶梯错位、要么荷载图式被摊平。
      const loadPoints = loadSplitPoints.get(member.id) ?? []
      const ratios =
        loadPoints.length === 0
          ? plan.ats
          : mergeRatios(plan.ats, loadPoints, rules.nodeTolerance / memberLengthOf(member))
      // 内部连接点（v7）与变截面桩号 / 虚面导荷折点取并集：三者都必须是单元边界。
      // v6 没有内部连接点（identity 缺省），这里退化成原参数表，逐位不变。
      const taperPlan = mergeInteriorRatios(member, ratios)
      const mergedRatios = taperPlan.ratios
      if (mergedRatios.length - 1 > TAPER_TOTAL_SEGMENTS_MAX) {
        throw new Error(
          `taper-load-split-too-many-segments: 构件 ${member.id}（${member.kind}）的变截面细分` +
            `（${String(plan.segments.length)} 段）再叠加虚面导荷折点 / 内部连接点后共 ${String(mergedRatios.length - 1)} 段，` +
            `超过上限 ${String(TAPER_TOTAL_SEGMENTS_MAX)} 段；每段都会派生一个单元与结点。` +
            '请降低 taperSegments，或减少共边的虚面数量。',
        )
      }
      // 沿杆长从 i 到 j 落结点：端点 / 内部连接点按 joint 身份登记（v7），
      // 变截面桩号与导荷折点按几何比例插值后走 `an:<n>` 命名空间（v6 仍按
      // nodeKey 合并），顺序即 i→j。
      const nodeIds = ratioNodeIds(member, taperPlan)
      const segmentElementIds: number[] = []
      // 合并后的段落在哪个变截面计划段里：段中点决定截面（与 planTaperedMember 的
      // "取段中点截面"同一口径；导荷折点只是把这一段再切开，不改变截面取值方式）。
      let taperSegmentIndex = 0
      for (let index = 0; index + 1 < mergedRatios.length; index += 1) {
        const startAt = mergedRatios[index]
        const endAt = mergedRatios[index + 1]
        if (startAt === undefined || endAt === undefined) {
          throw new Error(`派生内部不一致：构件 ${member.id} 的段参数越界；请报告这个缺陷。`)
        }
        const midAt = (startAt + endAt) / 2
        while (taperSegmentIndex + 1 < plan.segments.length) {
          const current = plan.segments[taperSegmentIndex]
          if (current === undefined || midAt <= current.endAt) break
          taperSegmentIndex += 1
        }
        const taperSegment = plan.segments[taperSegmentIndex]
        if (taperSegment === undefined) {
          throw new Error(
            `派生内部不一致：构件 ${member.id} 的中部参数 ${formatNumber(midAt)} 落在变截面计划之外；` +
              '请报告这个缺陷。',
          )
        }
        const from = nodeIds[index]
        const to = nodeIds[index + 1]
        if (from === undefined || to === undefined) {
          throw new Error(
            `派生内部不一致：构件 ${member.id} 的第 ${index + 1} 段结点越界；请报告这个缺陷。`,
          )
        }
        if (from === to) {
          throw new Error(
            `taper-segment-degenerate: 构件 ${member.id} 的第 ${index + 1} 段` +
              `（at=${formatNumber(startAt)}→${formatNumber(endAt)}）两端落在同一结点 ${from}：` +
              `段长小于结点合并容差（${rules.nodeTolerance} m），会产生零长度单元。` +
              '请减少 taperSegments / 减少共边虚面，或检查构件长度与桩号（段长必须明显大于结点容差）。',
          )
        }
        elementId += 1
        const segmentProps = elementPropsFor(
          member,
          taperSegment.section.section,
          material,
          materialById,
          density,
          rules,
          declaredAnalysisType,
          nonlinearity,
          taperSegment.section.geometry,
        )
        // 变截面每段各有自己的截面高度：温度梯度按**该段**的高度落，不拿整根构件的。
        const segmentHeight = cachedFrameSectionHeight(taperSegment.section.section)
        if (segmentHeight !== undefined) elementSectionHeight.set(elementId, segmentHeight)
        // 刚臂作用于**整根构件**的两端，中间的细分段不带刚臂：否则一根变截面
        // 梁被切成 n 段后会多出 2(n−1) 个刚臂，刚度与端力全部错。首段保留 i 端、
        // 末段保留 j 端、中间段两端都剥掉（JSDoc 已写明这一口径）。
        if (index !== 0) delete segmentProps['offI']
        if (index !== mergedRatios.length - 2) delete segmentProps['offJ']
        // 释放是构件端语义：i 端只落第一段、j 端只落最后一段（与刚臂同口径）。
        const segmentReleases = elementReleasesForSegment(
          releases,
          index === 0,
          index === mergedRatios.length - 2,
        )
        elements.push({
          id: elementId,
          type,
          nodes: [from, to],
          material: material.name,
          props: segmentProps,
          ...(segmentReleases === undefined ? {} : { releases: segmentReleases }),
        })
        elementRatios.set(elementId, [startAt, endAt])
        segmentElementIds.push(elementId)
      }
      memberToElements.set(member.id, segmentElementIds)
      memberToNodes.set(member.id, nodeIds)
      memberById.set(member.id, member)
      continue
    }

    // ── 虚面导荷折点细分（常截面梁）：按荷载折点把梁切成 2–3 段 ─────
    // 与变截面细分共用"一对多"的 memberToElements 机制，但切点由**荷载折点**
    // 决定（不是桩号）：每段内的线荷载都是线性的，才能用一个 (q1, q2) 精确表达。
    // 切点结点走 nodeOf 的 nodeKey 合并——与梁端、柱端、相邻构件重合时复用，
    // 不会造出"坐标相同、结点不同"的假缝。
    const loadPoints = loadSplitPoints.get(member.id)
    if (loadPoints !== undefined) {
      // 与 taper 同一边界：虚面导荷折点已经决定切段位置，再叠加等分 segments
      // 会让荷载折点与单元边界错位 / 段数相乘。
      if (segmentCount > 1) {
        throw new Error(
          `segments-load-only-split-conflict: 构件 ${member.id}（${member.kind}）声明了 ` +
            `segments=${String(segmentCount)}，却参与双向板虚面导荷切分（45° 屈服线折点会把它切成 ` +
            `${String(loadPoints.length + 1)} 段）：虚面导荷已自带分段，本期不支持再叠加构件级细分。` +
            '请先只保留一种：删除 segments（让虚面按折点切分），或让这块虚面改由其它构件承担导荷后再细分。',
        )
      }
      if (type === 'frame3d-plastic') {
        throw new Error(
          `load-only-ramp-element-type-unsupported: 构件 ${member.id}（${member.kind}）被虚面按` +
            '真实折线（三角形 / 梯形）分布导荷需要按折点分段，但该构件派生为 frame3d-plastic：' +
            '集中塑性铰单元只建在构件两端，不支持按折点分段。请去掉塑性铰改用弹性/共旋框架，或将面导荷改为节点集中力。',
        )
      }
      if (type !== 'frame3d' && type !== 'frame3d-corotational') {
        throw new Error(
          `load-only-ramp-element-type-unsupported: 构件 ${member.id}（${member.kind}）被虚面按` +
            `真实折线（三角形 / 梯形）分布导荷，但派生规则把它派生为 ${type}（不支持框架折线分布荷载）；` +
            '请改用框架单元（frame3d / frame3d-corotational），或把面荷载换成结点集中力。',
        )
      }
      const section = resolveFrameSection(member, frameSections)
      const material = materialOfSection(member, section, materialById)
      // 密度只影响自重，但非法值会在 gravity ≠ 0 时污染结果；给出时必须为正。
      const density = resolveDensity(material)
      registerMaterialUse(materialUse, material, member.id)
      materialByMember.set(member.id, material)
      // 内部连接点也必须成为单元边界（T 形交点在虚面导荷折点上同样要切开），
      // 与导荷折点取并集；v6 无内部连接点时退化成 [0, ...折点, 1]，逐位不变。
      const splitPlan = mergeInteriorRatios(member, [0, ...loadPoints, 1])
      const ratios = splitPlan.ratios
      const nodeIds = ratioNodeIds(member, splitPlan)
      const segmentElementIds: number[] = []
      for (let index = 0; index + 1 < ratios.length; index += 1) {
        const startAt = ratios[index]
        const endAt = ratios[index + 1]
        if (startAt === undefined || endAt === undefined) {
          throw new Error(`派生内部不一致：构件 ${member.id} 的段参数越界；请报告这个缺陷。`)
        }
        const from = nodeIds[index]
        const to = nodeIds[index + 1]
        if (from === undefined || to === undefined) {
          throw new Error(
            `派生内部不一致：构件 ${member.id} 的第 ${index + 1} 段结点越界；请报告这个缺陷。`,
          )
        }
        if (from === to) {
          throw new Error(
            `load-only-split-degenerate: 构件 ${member.id} 的第 ${index + 1} 段` +
              `（at=${formatNumber(startAt)}→${formatNumber(endAt)}）两端落在同一结点 ${from}：` +
              `导荷折点 / 内部连接点间距小于结点合并容差（${rules.nodeTolerance} m），会产生零长度单元。` +
              '请把该梁在虚面角点处拆开，或调整虚面尺寸。',
          )
        }
        elementId += 1
        const elementProps = elementPropsFor(
          member,
          section,
          material,
          materialById,
          density,
          rules,
          declaredAnalysisType,
          nonlinearity,
        )
        // 虚面导荷切出来的仍是同一截面，但仍按单元记录（温度梯度按单元落）。
        const splitHeight = cachedFrameSectionHeight(section)
        if (splitHeight !== undefined) elementSectionHeight.set(elementId, splitHeight)
        // 与变截面同一口径：刚臂只属于整根构件的两端，中间段两端都剥掉。
        if (index !== 0) delete elementProps['offI']
        if (index !== ratios.length - 2) delete elementProps['offJ']
        // 与变截面同一口径：释放只属于整根构件的两端，中间段两端刚接。
        const splitReleases = elementReleasesForSegment(
          releases,
          index === 0,
          index === ratios.length - 2,
        )
        elements.push({
          id: elementId,
          type,
          nodes: [from, to],
          material: material.name,
          props: elementProps,
          ...(splitReleases === undefined ? {} : { releases: splitReleases }),
        })
        elementRatios.set(elementId, [startAt, endAt])
        segmentElementIds.push(elementId)
      }
      memberToElements.set(member.id, segmentElementIds)
      memberToNodes.set(member.id, nodeIds)
      memberById.set(member.id, member)
      continue
    }

    // ── 构件级等分细分（segments > 1）─────────────────────────────
    // 常截面构件沿杆长等分 N 段、每段一个 frame3d。与 taper / 虚面导荷切分
    // 互斥（上面两个分支已显式拒绝）；这里只处理"纯等分"。
    //
    // 结点按几何比例插值后走 `nodeOf` 的 nodeKey 合并：中间结点若正好落在
    // 已有结点（另一根梁的端点）上会被复用，不会造出"坐标相同、结点不同"的
    // 假缝。段长必须明显大于结点容差，否则两端会并成同一结点 → 零长度单元。
    // v7 的**内部连接点**（T 形 / 中段交点）也走这条细分路径：切分位置由 joint
    // 给出，与等分点叠加。只有 frame 能有内部连接点（校验器保证），所以这里的
    // 单元类型限制与 segments 相同。
    const interiorSplits = joints?.interiorJoints.get(member.id) ?? []
    if (segmentCount > 1 || interiorSplits.length > 0) {
      if (
        type !== FRAME3D_ELEMENT_TYPE.id &&
        type !== FRAME3D_COROTATIONAL_ELEMENT_TYPE.id
      ) {
        const what =
          segmentCount > 1
            ? `segments=${String(segmentCount)}${interiorSplits.length > 0 ? ` + ${String(interiorSplits.length)} 个内部连接点` : ''}`
            : `${String(interiorSplits.length)} 个内部连接点`
        throw new Error(
          `segments-element-type-unsupported: 构件 ${member.id}（${member.kind}）声明了 ` +
            `${what}，但派生规则把它派生为 ${type}；` +
            '构件级细分目前只实现为 frame3d / frame3d-corotational（每段一个常截面梁单元）。' +
            (type === FRAME3D_PLASTIC_ELEMENT_TYPE.id
              ? '集中塑性铰的容量只定义在整根构件的两端，细分后中间段端部会多出文档里没有的铰；' +
                '本期未接通"分段 + 塑性铰"。请把构件拆成多根常截面构件分别给铰，或删除 plasticHinge。'
              : '请改用默认规则，或删除 segments / interiorJoints。'),
        )
      }
      const section = resolveFrameSection(member, frameSections)
      const material = materialOfSection(member, section, materialById)
      // 密度只影响自重，但非法值会在 gravity ≠ 0 时污染结果；给出时必须为正。
      const density = resolveDensity(material)
      registerMaterialUse(materialUse, material, member.id)
      materialByMember.set(member.id, material)
      const length = memberLengthOf(member)
      const segmentLength = length / segmentCount
      if (segmentCount > 1 && !(segmentLength > rules.nodeTolerance)) {
        throw new Error(
          `segments-too-small: 构件 ${member.id}（${member.kind}）长度 ${formatNumber(length)} m，` +
            `按 segments=${String(segmentCount)} 等分后段长为 ${formatNumber(segmentLength)} m，` +
            `不大于结点合并容差 ${formatNumber(rules.nodeTolerance)} m：相邻结点会被并成同一个，` +
            '产生零长度单元（刚度矩阵奇异）。请减少 segments，或把构件拆成多根短构件。',
        )
      }
      // v7：构件的内部连接点（T 形 / 中段交点）与等分点**叠加**——两者都必须是
      // 单元边界（验收 A3）；v6 没有内部连接点时退化成纯等分，逐位不变。
      const segmentPlan = mergeInteriorRatios(
        member,
        Array.from({ length: segmentCount + 1 }, (_, index) => index / segmentCount),
      )
      const ratios = segmentPlan.ratios
      const nodeIds = ratioNodeIds(member, segmentPlan)
      // 段长检查用的是欧氏距离，结点合并按逐轴量化：极少数情况下段长略大于
      // 容差仍可能落进同一结点键。这里按实际结点 id 再兜一次，不让零长度单元
      // 进 IR（错误信息与上面同一根因，可直接照做）。
      for (let index = 0; index + 1 < nodeIds.length; index += 1) {
        if (nodeIds[index] === nodeIds[index + 1]) {
          throw new Error(
            `segments-too-small: 构件 ${member.id}（${member.kind}）按 segments=${String(segmentCount)} ` +
              `等分后第 ${String(index + 1)} 段两端落在同一结点 ${String(nodeIds[index])}：` +
              `段长 ${formatNumber(segmentLength)} m 与结点容差 ${formatNumber(rules.nodeTolerance)} m 过近，` +
              '结点按逐轴量化被合并。请减少 segments，或把构件拆成多根短构件。',
          )
        }
      }
      const segmentElementIds: number[] = []
      for (let index = 0; index + 1 < ratios.length; index += 1) {
        const startAt = ratios[index]
        const endAt = ratios[index + 1]
        const from = nodeIds[index]
        const to = nodeIds[index + 1]
        if (startAt === undefined || endAt === undefined || from === undefined || to === undefined) {
          throw new Error(`派生内部不一致：构件 ${member.id} 的第 ${index + 1} 段越界；请报告这个缺陷。`)
        }
        elementId += 1
        const segmentProps = elementPropsFor(
          member,
          section,
          material,
          materialById,
          density,
          rules,
          declaredAnalysisType,
          nonlinearity,
        )
        // 刚臂 / 偏心是**构件端**语义：只落首段 i、末段 j，中间段两端都剥掉。
        // 若每段各保留一份，一根梁会被加上 2N 个刚臂，刚度与端力全错。
        if (index !== 0) delete segmentProps['offI']
        if (index !== ratios.length - 2) delete segmentProps['offJ']
        // 共旋单元的能力边界按**实际段 props** 再挡一次（含形状公式的斜主轴）。
        assertCorotationalCompatible(member, type, segmentProps)
        // 释放同理：i 端只落首段、j 端只落末段，中间段刚接。
        const segmentReleases = elementReleasesForSegment(
          releases,
          index === 0,
          index === ratios.length - 2,
        )
        // 截面高度按单元记录（温度梯度用；等分不换截面，但按单元落与变截面同口径）。
        const frameHeight = cachedFrameSectionHeight(section)
        if (frameHeight !== undefined) elementSectionHeight.set(elementId, frameHeight)
        elements.push({
          id: elementId,
          type,
          nodes: [from, to],
          material: material.name,
          props: segmentProps,
          ...(segmentReleases === undefined ? {} : { releases: segmentReleases }),
        })
        // 单元参数区间：线荷载 / 导荷按桩号映射到对应单元时要靠它。
        elementRatios.set(elementId, [startAt, endAt])
        segmentElementIds.push(elementId)
      }
      memberToElements.set(member.id, segmentElementIds)
      memberToNodes.set(member.id, nodeIds)
      memberById.set(member.id, member)
      continue
    }

    // ── 索（P4-A）：两结点、只受拉、几何非线性 ─────────────────────
    // 放在面 / 变截面 / 内部连接点之前：索没有 corners、没有 taper、没有
    // interiorJoints（校验器与 propsFor 都会显式拒绝）。索的截面是独立的
    // `cableSections`（材料 + 面积），不能走 frame 的 sectionProps 形状注册表。
    if (isCableKind(member.kind)) {
      assertNoCableForbiddenFields(member)
      if (type !== CABLE_ELEMENT_TYPE.id) {
        throw new Error(
          `cable-element-type-mismatch: 构件 ${member.id}（cable）被派生规则映射成 ${type}；` +
            '索必须是 cable 单元（只受拉 + 几何非线性）。请检查自定义 DerivationRules，' +
            '或把构件改成 frame 按梁柱算（那会传递弯矩，不是索）。',
        )
      }
      const cableSection = resolveCableSection(member, cableSections)
      const cableMaterial = materialOfSection(member, cableSection, materialById)
      materialByMember.set(member.id, cableMaterial)
      const cableDensity = resolveDensity(cableMaterial)
      registerMaterialUse(materialUse, cableMaterial, member.id)
      const points = memberPointsOrThrow(member)
      if (points.length !== 2) {
        throw new Error(
          `cable-points-invalid: 构件 ${member.id}（cable）必须恰好两个控制点（i→j），` +
            `实际 ${points.length} 个；索是单单元二力杆，多段请拆成多根索构件。`,
        )
      }
      const nodeIds = memberNodeIds(member, points)
      if (nodeIds[0] === nodeIds[1]) {
        throw new Error(
          `cable-degenerate: 构件 ${member.id}（cable）两端落在同一分析结点 ${nodeIds[0]}：` +
            '零长度索无法定义方向与轴向刚度。请修正结点坐标或引用。',
        )
      }
      const prestrain = memberPrestrain(member)
      elementId += 1
      elements.push({
        id: elementId,
        type: CABLE_ELEMENT_TYPE.id,
        nodes: nodeIds,
        material: cableMaterial.name,
        props: {
          // 索截面名 / id 留作溯源；求解器只读 E / A / prestrain / density。
          section: cableSection.name,
          sectionId: cableSection.id,
          E: cableMaterial.E,
          A: cableSection.area,
          // 预应变只写非零值（缺省 / 0 的 IR 逐位不变）。
          ...(prestrain === 0 ? {} : { prestrain }),
          ...(cableDensity === undefined ? {} : { density: cableDensity }),
          // 线质量 ρA（kg/m）：结果 / 计算书可直接核对自重口径。
          ...(cableDensity === undefined ? {} : { massPerLength: cableDensity * cableSection.area }),
          material: cableMaterial.name,
        },
      })
      memberToElements.set(member.id, [elementId])
      memberToNodes.set(member.id, nodeIds)
      memberById.set(member.id, member)
      continue
    }

    // 面单元的 3 / 4 个结点来自显式 corners；`points` 只是两个锚点角点。
    // 三角壳 / 线性壳 / 共旋壳 / 纯板 / 纯膜都按**真实的角点顺序**落结点
    // （各内核入口的局部系约定都要求"沿周边顺序"）。
    const corners = isSurfaceElementType(type)
      ? surfaceCorners(member, rules.nodeTolerance)
      : undefined
    // **四边形**纯板 / 纯膜（线性 + 共旋）只支持平面：|e1·e3| ≤ 1e-9。
    // P4.2 起倾斜 / 竖直平面允许（内核自动结点局部基），翘曲面仍拒绝。
    // 内核也在装配时检查（INCLINED_SURFACE_NOT_SUPPORTED），但派生层先拦能
    // 点名**构件 id / 行为 / 角点**（内核只知道单元 id 与节点坐标）。
    // 三角板 / 三角膜（P4.2b）恒为平面，没有翘曲判定；零面积已由 surfaceCorners 拦。
    if (corners !== undefined && isPlateMembraneElementType(type) && corners.length === 4) {
      assertPlanarSurface(member, type, corners)
    }
    // 单段构件可能是框架（常截面梁柱）也可能是面（壳/板/膜）：按 `kind` 选集合。
    // 两类截面不能互换，所以这里必须显式分派，而不是"先找 frame 再退 surface"。
    const section = isSurfaceKind(member.kind)
      ? resolveSurfaceSection(member, surfaceSections)
      : resolveFrameSection(member, frameSections)
    const material = materialOfSection(member, section, materialById)
    materialByMember.set(member.id, material)
    // 密度只影响自重，但非法值会在 gravity ≠ 0 时污染结果；给出时必须为正。
    const density = resolveDensity(material)
    // 三角壳与四角壳同口径：密度写进 props，求解器传给 addShell3 供自重 / 质量装配。
    const propDensity = density
    registerMaterialUse(materialUse, material, member.id)
    // 面单元结点按 corners 的周边顺序落结点；frame3d 仍是 points 的 i/j 两端。
    // v7 按 joint 身份落结点，v6 按坐标容差合并。
    const nodeIds = memberNodeIds(member, corners === undefined ? memberPointsOrThrow(member) : corners)

    elementId += 1
    // 框架单段构件（线性 / 共旋 / 集中塑性铰）：整个构件就是这一个单元，参数区间 [0, 1]（ADR-0079 A-20）。
    // 壳 / Link / 桁架不参与虚面框架导荷，因此不记录。
    if (type === 'frame3d' || type === 'frame3d-corotational' || type === 'frame3d-plastic') {
      elementRatios.set(elementId, [0, 1])
    }
    const elementProps = elementPropsFor(
      member,
      section,
      material,
      materialById,
      propDensity,
      rules,
      declaredAnalysisType,
      nonlinearity,
    )
    // 共旋 / 塑性单元的能力边界在派生前就拦（含形状公式给出的斜主轴，校验器看不到）。
    assertCorotationalCompatible(member, type, elementProps)
    assertPlasticHingeCompatible(member, type, elementProps)
    // 截面高度只对 frame3d 的温度梯度有意义；壳的梯度沿板厚（thickness），
    // Link / 桁架根本没有温度入口。无条件记录也不影响没有温度荷载的模型
    // （它不进 props / IR，只在温度荷载展开时使用）。
    // 只对框架截面取高度：面截面没有形状尺寸，温度梯度沿厚度（thickness）。
    if (type === FRAME3D_ELEMENT_TYPE.id && isFrameSection(section)) {
      const frameHeight = cachedFrameSectionHeight(section)
      if (frameHeight !== undefined) elementSectionHeight.set(elementId, frameHeight)
    }
    elements.push({
      id: elementId,
      type,
      nodes: nodeIds,
      material: material.name,
      props: elementProps,
      // 单段构件：i / j 端就是 points[0] / points[last]，与 `element.nodes` 同序。
      ...(releases === undefined ? {} : { releases }),
    })
    // 常截面构件恒为单段；变截面细分见上面的 taper 分支。
    memberToElements.set(member.id, [elementId])
    memberToNodes.set(member.id, nodeIds)
    memberById.set(member.id, member)
  }

  // ── Link：两结点之间的线性连接（不是构件）────────────────────────
  // 放在构件循环之后：两个端点坐标都要按 nodeKey 与**既有**构件结点合并
  // （落在梁端/柱端上就复用那个结点），都不重合时才新建结点——这正是
  // "Link 用坐标对而不是结点 id"在派生里的落地。
  // 放在剔除孤立结点之前：Link 用到的结点必须被保留，否则单元会指向不存在的结点。
  const linkIds = new Set<number>()
  /** 连接单元 id → 对应的文档层 Link id（悬空端点 warning 要同时点名两者）。 */
  const linkOfElement = new Map<number, number>()
  /** v7：link 构件 id → 两端分析结点 id（供 `memberToAnalysisNodes` 使用）。 */
  const linkNodes = new Map<number, readonly [number, number]>()
  /** 1-joint 落地 Link 产生的虚拟固定结点（j 端接地）；派生末尾并入 restraints。 */
  const linkGroundNodes: number[] = []
  for (const link of links) {
    // 派生是公开入口（AGENTS §3），不能假设文档校验器已经跑过；畸形输入在这里
    // 显式失败并点名原因，而不是让后续 nodeKey / 刚度访问抛原生 TypeError。
    const linkJoints = joints?.linkJointIds.get(link.id)
    const isV8 = linkJoints !== undefined
    const member = link as DocumentMemberV8
    const memberJoints = isV8 ? member.joints : undefined
    // 1-joint 落地 Link：该 joint 是 i 端、j 端接地；linkGround 必须为 true。
    // 2-joint linkGround=true 在文档层是 error，派生同样显式拒绝。
    const grounded =
      isV8 &&
      (member.linkGround === true ||
        (memberJoints !== undefined && memberJoints.length === 1))
    if (isV8 && memberJoints !== undefined) {
      if (memberJoints.length === 1 && member.linkGround !== true) {
        throw new Error(
          `member-link-ground-required: Link ${link.id} 只有 1 个 joint，但 linkGround 不是 true；` +
            '1 个 joint 的 Link 表示 j 端接地，必须显式写 linkGround=true。' +
            '若你要的是两结点连接，请补上第二个 joint。',
        )
      }
      if (memberJoints.length === 2 && member.linkGround === true) {
        throw new Error(
          `member-link-ground-not-applicable: Link ${link.id} 有 2 个 joint 却写了 linkGround=true；` +
            'linkGround 只用于 1 个 joint 的落地 Link。请删除 linkGround，或删掉 j 端 joint。',
        )
      }
    }
    assertDocumentLink(link, isV8, linkPropertyById)
    if (linkIds.has(link.id)) {
      throw new Error(
        `link-duplicate: Link id ${link.id} 重复；结果标注与外部引用都按 Link id 定位，` +
          '重复编号会让它们静默指向其中一个。请改成文档内唯一编号（删除不回收编号，`nextId` 只增不减）。',
      )
    }
    // Link 的 6 个自由度（3 平动 + 3 转动）在 2D / 3-DOF 模型里无法表达；
    // 与其到内核才报 DIMENSION_MISMATCH，不如在派生层点名 Link 与 dofs。
    if (dofs < 6) {
      throw new Error(
        `link-2d-unsupported: Link ${link.id} 不能在 dofs=${dofs} 的模型里求解：` +
          'Link 的 6 个局部自由度（U1/U2/U3/R1/R2/R3）需要 dofs=6；' +
          '2D 模型请改用 frame3d（平面框架）或删掉 Link。' +
          '不把 6 分量刚度截断成 2D 后求解（那会静默丢掉被截掉的方向）。',
      )
    }
    const rawMember = link as unknown as Record<string, unknown>
    const propertyId = isV8 && member.linkPropertyId !== undefined ? member.linkPropertyId : undefined
    const property = propertyId === undefined ? undefined : linkPropertyById.get(propertyId)
    if (propertyId !== undefined && property === undefined) {
      throw new Error(
        `link-property-missing: Link ${link.id} 引用了不存在的 Link 属性 ` +
          `${JSON.stringify(propertyId)}；可用属性：` +
          `${[...linkPropertyById.keys()].join(' / ') || '（空）'}。` +
          '请先在 linkProperties 里补上它，或改引用到已有属性。',
      )
    }
    if (propertyId !== undefined && rawMember['stiffness'] !== undefined) {
      warnings.push({
        code: 'member-link-property-stiffness-ignored',
        message:
          `Link ${link.id} 同时给了 linkPropertyId=${JSON.stringify(propertyId)} 与 stiffness：` +
          '以 linkPropertyId 为准，stiffness 被忽略（规范写盘只保留 linkPropertyId + linkProperties）。' +
          '若你确实想用 stiffness 简写，请删除 linkPropertyId。',
        member: link.id,
      })
    }
    linkIds.add(link.id)
    const n1 =
      linkJoints === undefined
        ? nodeOf((link as DocumentLink).positions[0])
        : jointNodeOf(linkJoints[0])
    let n2: number
    if (grounded) {
      const firstJoint = linkJoints === undefined ? undefined : linkJoints[0]
      const coords = firstJoint === undefined ? undefined : joints?.coordsById.get(firstJoint)
      if (coords === undefined) {
        throw new Error(
          `派生内部不一致：Link ${link.id} 的落地端点找不到 joint ${String(firstJoint)} 的坐标；` +
            '请报告这个缺陷。',
        )
      }
      // 虚拟固定结点：j 端接地（全 6 个自由度固定）。它是分析结点（有固定约束），
      // 不是文档 joint，编号走内部命名空间，绝不与 joint id 冲突。
      n2 = virtualGroundNodeOf(coords)
      linkGroundNodes.push(n2)
    } else {
      n2 =
        linkJoints === undefined
          ? nodeOf((link as DocumentLink).positions[1])
          : jointNodeOf(linkJoints[1])
    }
    if (joints !== undefined) linkNodes.set(link.id, [n1, n2])
    elementId += 1
    // 局部轴是否按显式 linkAxes 传入：只有零长 / 落地 Link 使用它；2 节点非零长
    // 的局部轴由杆轴确定（文档契约 §2.3：此时忽略 linkAxes）。
    let zeroLength = grounded
    if (isV8 && !grounded && memberJoints !== undefined && memberJoints.length === 2) {
      const first = joints?.coordsById.get(memberJoints[0]!)
      const second = joints?.coordsById.get(memberJoints[1]!)
      if (first !== undefined && second !== undefined) {
        zeroLength =
          Math.hypot(second[0] - first[0], second[1] - first[1], second[2] - first[2]) <=
          rules.nodeTolerance
      }
    }
    const beta = isV8 ? member.beta : undefined
    const linkAxes = isV8 ? member.linkAxes : undefined
    let props: Record<string, unknown>
    if (property !== undefined) {
      const components = linkPropertyComponents(property)
      const [k1, k2, k3, k4, k5, k6] = components.k
      const [c1, c2, c3, c4, c5, c6] = components.c
      props = {
        k1,
        k2,
        k3,
        k4,
        k5,
        k6,
        c1,
        c2,
        c3,
        c4,
        c5,
        c6,
        linkPropertyId: property.id,
        linkPropertyType: property.type,
        // 完整方向属性原样保留（nonlinear / stiffness / damping / curve / …）；
        // 求解器按分析类型选择 effective* 还是非线性本构，派生不改写这里的值。
        directions: property.directions,
        // 原始属性定义（质量 / 转动惯量 / 自重 / P-Delta / 耦合矩阵 / 频变 …）
        // 一并保留在 IR 里，供求解器与溯源读取，避免"只有派生知道"。
        linkProperty: property,
        ...(components.fixed.some((flag) => flag) ? { fixed: components.fixed } : {}),
        ...(property.mass === undefined ? {} : { mass: property.mass }),
        ...(property.rotInertia === undefined ? {} : { rotInertia: property.rotInertia }),
        ...(property.weight === undefined ? {} : { weight: property.weight }),
        ...(property.pDelta === undefined ? {} : { pDelta: property.pDelta }),
        ...(property.coupledStiffness === undefined
          ? {}
          : { coupledStiffness: property.coupledStiffness }),
        ...(property.coupledDamping === undefined
          ? {}
          : { coupledDamping: property.coupledDamping }),
        ...(property.frequencyDependent === undefined
          ? {}
          : { frequencyDependent: property.frequencyDependent }),
      }
    } else {
      // v6 / 旧手写 v7：6 分量 stiffness 兼容简写。
      const stiffness = (link as { readonly stiffness?: SixDof }).stiffness
      if (stiffness === undefined) {
        throw new Error(
          `link-stiffness-invalid: Link ${link.id} 既没有 linkPropertyId 也没有 stiffness；` +
            '请给 6 个有限非负对角刚度（N/m、N·m/rad）或引用 linkProperties。',
        )
      }
      const [k1, k2, k3, k4, k5, k6] = stiffness
      const extended =
        isV8 &&
        (beta !== undefined || grounded || (linkAxes !== undefined && zeroLength))
      props = extended
        ? {
            k1,
            k2,
            k3,
            k4,
            k5,
            k6,
            // 简写没有阻尼；显式写 0 保持扩展 IR 的字段齐整（求解器仍按 c=0）。
            c1: 0,
            c2: 0,
            c3: 0,
            c4: 0,
            c5: 0,
            c6: 0,
          }
        : // 旧模型逐位一致：只有 k1..k6，不加任何扩展键，求解器继续走 addLink。
          { k1, k2, k3, k4, k5, k6 }
    }
    if (isV8 && beta !== undefined) props['beta'] = beta
    if (isV8 && linkAxes !== undefined && zeroLength) props['axes'] = linkAxesFrame(linkAxes)
    if (grounded) props['linkGround'] = true
    elements.push({
      id: elementId,
      type: LINK_ELEMENT_TYPE.id,
      nodes: [n1, n2],
      props,
    })
    linkOfElement.set(elementId, link.id)
    // 内核允许 n1 == n2（add_element 不检查），但四个刚度项在同一自由度上
    // 互相抵消 → 刚度贡献为零。这**不是**错误、也不是"很软的连接"，
    // 而是文档层无法表达"同坐标但身份不同的两个结点"的直接后果；
    // 给 warning 让用户知道这个 Link 不生效，而不是静默当作已连接。
    if (n1 === n2) {
      warnings.push({
        code: 'link-self-connection',
        message:
          (joints === undefined
            ? `Link ${link.id} 的两个端点坐标落进同一个分析结点 ${n1}（结点容差 ${rules.nodeTolerance} m）：`
            : `Link ${link.id} 两端的 joint 落进同一个分析结点 ${n1}：`) +
          '内核接受这种自连接，但它的刚度项在同一自由度上互相抵消，**刚度贡献为零**。' +
          '零长度连接请用**两个身份不同、坐标可重合的 joint**（j 端接地则用 1 个 joint + linkGround）；' +
          '不要用同一个 joint 同时当两端。',
      })
    }
  }

  // ── 体块的连接语义：实体-框架共结点 = 铰接（ADR-0030 D4）────────
  // 实体结点没有转动自由度：纯实体结点的 rx/ry/rz 会被内核零刚度自动约束
  // 隐式固定（结果 `autoConstrained` 会列出）；与框架/面共结点时框架提供转动
  // 刚度、不触发约束，于是框架端传给结点的弯矩**没有实体侧刚度承接**——
  // 这在物理上是铰接，不是刚接。必须让用户看见，不能静默当成刚接
  // （那会少传弯矩且没有任何提示）；刚接需要刚性连接 / MPC（P5.2）。
  const solidElementCount = elements.filter((element) => isAnySolidElementType(element.type)).length
  if (solidElementCount > 0) {
    const solidNodeSet = new Set<number>()
    const otherNodeSet = new Set<number>()
    for (const element of elements) {
      for (const node of element.nodes) {
        if (isAnySolidElementType(element.type)) solidNodeSet.add(node)
        else otherNodeSet.add(node)
      }
    }
    const shared = [...solidNodeSet].filter((node) => otherNodeSet.has(node))
    warnings.push({
      code: 'solid-rotational-dof-auto-constrained',
      message:
        `模型含 ${solidElementCount} 个实体单元（hex8 / tet4 / hex8-tl）：实体结点没有转动自由度，` +
        '未连接框架/面的实体结点，其 rx/ry/rz 会由内核按零刚度规则**隐式固定**并列入结果的 ' +
        '`autoConstrained`。它们不是用户加的支座，UI / 计算书必须能解释；' +
        '若某自由度确实需要转动，请用框架 / 壳连接该结点（共结点）或用刚性连接（P5.2）绑定平动。',
    })
    if (shared.length > 0) {
      const sample = shared
        .slice(0, 5)
        .map((node) => node)
        .join('、')
      warnings.push({
        code: 'solid-frame-connection-hinged',
        message:
          `实体与框架 / 面有 ${shared.length} 个**共结点**（结点 ${sample}${shared.length > 5 ? ' 等' : ''}）：` +
          '实体结点没有转动自由度，框架端传给结点的弯矩没有实体侧刚度承接，' +
          '因此二者按**铰接**连接，不是刚接。' +
          '若设计假定是刚接，当前模型会少传弯矩；刚接需要刚性连接（MPC，P5.2），' +
          '不能靠共结点近似；注意实体-框架的刚性连接也只能绑平动、不传弯矩。' +
          '若设计假定就是铰接，请确认这一提示与预期一致。',
      })
    }
  }

  // 几何非线性实体没有应力恢复（内核 solidStresses 不含 hex8_tl）：结果里会给
  // `solidStressesSkipped` + 原因。这里先给一条派生 warning，让用户在求解前
  // 就知道"大变形能算，但应力要另想办法"（而不是把 0 当成应力）。
  if (elements.some((element) => isHex8TlElementType(element.type))) {
    warnings.push({
      code: 'solid-tl-stress-not-recovered',
      message:
        '模型含几何非线性实体 hex8-tl：内核的 solidStresses 目前只恢复线性实体' +
        '（hex8 / tet4）的应力，hex8-tl 的第二 PK / 柯西应力 push-forward 未接。' +
        '求解结果里这些单元会出现在 `solidStressesSkipped`（带原因），**不会**当作应力 0。' +
        '需要大变形应力时请在细化网格后用外部后处理，或等内核补 push-forward。',
    })
  }

  // ── 剔除孤立结点 ──────────────────────────────────────────────
  // `load-only` 虚面会落下角点结点，但只有"边上确实有梁/柱经过"的角点才会被
  // 单元用到。只属于虚面的孤立结点没有任何刚度（对角元为 0），带进 femrs 会让
  // 整体刚度矩阵奇异；它们也不承载任何结果，所以这里统一剔除并重排结点 id。
  //
  // 旧模型没有 `load-only` 时每个结点都至少属于一个单元，这段是 no-op，
  // 既有结点编号与 IR 保持不变。
  const usedNodeIds = new Set<number>()
  for (const element of elements) {
    for (const node of element.nodes) usedNodeIds.add(node)
  }
  if (usedNodeIds.size !== nodes.length) {
    if (joints === undefined) {
      // v6：剔除后**重排**结点 id（旧 IR / 结果缓存依赖连续的 1..n 编号）。
      const remap = new Map<number, number>()
      const kept: AnalysisNode[] = []
      for (const node of nodes) {
        if (!usedNodeIds.has(node.id)) continue
        const id = kept.length + 1
        remap.set(node.id, id)
        kept.push(id === node.id ? node : { ...node, id })
      }
      // 单元结点与 memberToNodes 必须与结点表**同时**改号，否则会指向不存在的结点。
      for (const [index, element] of elements.entries()) {
        elements[index] = {
          ...element,
          nodes: element.nodes.map((node) => {
            const next = remap.get(node)
            if (next === undefined) {
              throw new Error(
                `派生内部不一致：剔除孤立结点后，单元 ${element.id} 引用的结点 ${node} 不在保留集合中；` +
                  '请报告这个缺陷。',
              )
            }
            return next
          }),
        }
      }
      for (const [member, ids] of memberToNodes) {
        memberToNodes.set(
          member,
          ids.map((node) => remap.get(node)).filter((node): node is number => node !== undefined),
        )
      }
      nodes.splice(0, nodes.length, ...kept)
      nodeIndex.clear()
      for (const node of nodes) nodeIndex.set(nodeKey(node.coords, rules.nodeTolerance), node.id)
    } else {
      // v7：**只剔除、不重排**。分析结点编号必须继续等于 joint id（结果绑定 /
      // 外部引用的不变量），重排会把一个 joint 的编号挪到另一个结点上。
      const kept = nodes.filter((node) => usedNodeIds.has(node.id))
      for (const [member, ids] of memberToNodes) {
        memberToNodes.set(
          member,
          ids.filter((node) => usedNodeIds.has(node)),
        )
      }
      for (const joint of [...jointNodes.keys()]) {
        if (!usedNodeIds.has(joint)) jointNodes.delete(joint)
      }
      nodes.splice(0, nodes.length, ...kept)
      if (trackNodeIndex) {
        nodeIndex.clear()
        for (const node of nodes) nodeIndex.set(nodeKeyOf(node.coords), node.id)
      }
    }
  }

  // 面荷载投影需要"单元 → 结点 → 坐标"与"构件 → 单元"两条链：
  // 看的是**派生出的 IR**（而不是文档层的 corners），这样法向与内核拿到的
  // 结点顺序/坐标是同一份，不会因为两条路径各算一次而符号翻转。
  const elementById = new Map<number, AnalysisElement>()
  for (const element of elements) elementById.set(element.id, element)
  const nodeCoords = new Map<number, Point3>()
  for (const node of nodes) nodeCoords.set(node.id, node.coords)

  // 锚点只在**已派生出的结点**里找（nodeIndex 的键就是结点合并键），
  // 不因为一条支座/荷载声明就新建结点。
  const warnedSkipped = new Set<string>()
  const skippedWarnings: DerivationWarning[] = []
  const anchorContext: AnchorContext = {
    nodeIndex,
    tolerance: rules.nodeTolerance,
    ...(joints === undefined
      ? {}
      : {
          exactNodeIndex: nodeIndex,
          memberJointIds: joints.memberJointIds,
          jointNodes,
          v8: {
            axesById: joints.axesById,
            solidOnlyJoints: joints.solidOnlyJoints,
            frameJoints: joints.frameJoints,
            warnedSkipped,
            skippedWarnings,
          },
        }),
  }
  const { restraints, nodeAxes } =
    joints === undefined
      ? deriveRestraints(supports, memberById, anchorContext, dofs)
      : {
          restraints: deriveJointRestraints(
            joints.jointsList,
            jointNodes,
            joints.solidOnlyJoints,
            dofs,
            warnings,
          ),
          nodeAxes: [] as readonly NodeLocalAxes[],
        }
  // 1-joint 落地 Link 的虚拟地结点：全 6 自由度固定（不是 MPC、不是大刚度）。
  // 放在支座派生之后合并，避免影响真实 joint 的支座 / 局部轴处理。
  const linkGroundRestraints: readonly Restraint[] = linkGroundNodes.map((node) => ({
    node,
    fixed: 0b111111,
  }))
  const allRestraints: readonly Restraint[] =
    linkGroundRestraints.length === 0
      ? restraints
      : [...restraints, ...linkGroundRestraints]
  // 刚性连接（P5.2 / ADR-0040）：两端坐标落到**已派生结点**上，逐自由度生成 MPC。
  // 必须在剔除孤立结点之后派生——结点号已重排定稿，MPC 引用才不会指向旧编号。
  const mpcs = deriveRigidLinks(
    rigidLinks,
    memberById,
    links,
    nodeIndex,
    rules.nodeTolerance,
    dofs,
    warnings,
    joints === undefined
      ? undefined
      : {
          joints: joints.rigidLinkJointIds,
          nodeOf: (joint: number) => jointNodes.get(joint),
          kindOf: (joint: number) => {
            for (const [memberId, memberJoints] of joints.memberJointIds) {
              if (!memberJoints.includes(joint)) continue
              const member = memberById.get(memberId)
              if (member === undefined) continue
              return isSolidKind(member.kind)
                ? 'solid'
                : isSurfaceKind(member.kind)
                  ? 'surface'
                  : 'frame'
            }
            return undefined
          },
        },
  )

  // 实体 / 纯板纯膜与结点局部坐标轴互斥——判据数据源是 IR 的 `nodeAxes`
  // （ADR-0057 §3：轴是结点属性，`Restraint` 不再携带 axes）。
  assertNodeAxesCompatible(elements, nodeAxes)

  // ── 悬空端点：某个结点只有一条 Link 提供刚度 ────────────────────
  // 这是用户最自然的用法（"在悬臂端和 1 mm 外的一点之间加一条 kz 弹簧"）却会在
  // 求解时报 MATRIX_SINGULAR：那个端点只有 Link 的 6 个刚度，k = 0 的分量完全
  // 不连接，整体刚度矩阵对应行全零。错误离原因太远（"奇异矩阵"看不出是哪条
  // 连接），所以在派生期点名端点并给出坐标，让用户能在模型树里找到它。
  //
  // 判定条件（保守：宁多报一条 warning，也不让用户拿 MATRIX_SINGULAR 去猜）：
  //  - 该结点只被**一个**单元引用（`new Set(element.nodes)`：自连接只算一次）；
  //  - 那个单元是 link；
  //  - 该结点上没有支座（`restraints` 已按最终结点编号给出）。
  // 同结点自连接（n1 === n2）交给 `link-self-connection`，这里不重复报。
  //
  // 已知边界：6 个刚度分量**全非零**的 Link 会把该端点绑在另一端上，是否奇异
  // 取决于另一端——这条 warning 仍会报（"只被一个 link 引用"仍是事实），属于
  // 保守提示；用户据坐标能自行判断。把它升级成 error 或做逐自由度分析需要
  // 整体刚度矩阵的连通性信息，派生层（纯函数）拿不到。
  const elementRefCount = new Map<number, number>()
  const nodeHasNonLinkElement = new Set<number>()
  for (const element of elements) {
    for (const node of new Set(element.nodes)) {
      elementRefCount.set(node, (elementRefCount.get(node) ?? 0) + 1)
      if (element.type !== LINK_ELEMENT_TYPE.id) nodeHasNonLinkElement.add(node)
    }
  }
  const supportedNodes = new Set(allRestraints.map((restraint) => restraint.node))
  for (const element of elements) {
    if (element.type !== LINK_ELEMENT_TYPE.id) continue
    const linkId = linkOfElement.get(element.id)
    if (linkId === undefined) {
      throw new Error(
        `派生内部不一致：连接单元 ${element.id} 没有对应的文档层 Link id；请报告这个缺陷。`,
      )
    }
    const [first, second] = element.nodes
    if (first === undefined || second === undefined) {
      throw new Error(
        `派生内部不一致：连接单元 ${element.id} 的结点不足两个（${element.nodes.join(', ')}）；` +
          '请报告这个缺陷。',
      )
    }
    // 同结点自连接：刚度贡献为零的结论由 `link-self-connection` 说明，
    // 再标"端点悬空"只会让同一件事报两条 warning。
    if (first === second) continue
    const ends = [
      ['i', first],
      ['j', second],
    ] as const
    for (const [end, node] of ends) {
      if ((elementRefCount.get(node) ?? 0) > 1) continue
      if (nodeHasNonLinkElement.has(node)) continue
      if (supportedNodes.has(node)) continue
      const coords = nodeCoords.get(node)
      if (coords === undefined) {
        throw new Error(
          `派生内部不一致：连接单元 ${element.id} 引用的结点 ${node} 不在结点表中；请报告这个缺陷。`,
        )
      }
      warnings.push({
        code: 'link-dangling-endpoint',
        message:
          `连接单元 #${element.id}（Link ${linkId}）的端点 ${end} ` +
          `(${coords.map((value) => value.toFixed(3)).join(', ')}) ` +
          '只被该连接单元引用，没有其它构件或支座提供刚度——求解会因 MATRIX_SINGULAR 失败。' +
          '请让该端点连到构件/板，或改掉这条连接，或给这个点加一个支座' +
          '（当前支座只能锚在构件端点上，孤立结点不行）。',
      })
    }
  }

  const derivedCases = deriveLoadCases(
    loadCasesInput,
    patterns,
    memberById,
    materialByMember,
    materialById,
    memberToElements,
    memberToNodes,
    elementRatios,
    elementById,
    elementSectionHeight,
    nodeCoords,
    loadOnlyCorners,
    anchorContext,
    dofs,
    frameCoverIndex,
    timeFunctions,
    massSources,
    responseSpectra,
  )
  const { gravityPatternsByCase } = derivedCases
  // 荷载展开的非阻断警告并入总表（例如 gravity 线荷载轴向分量按等效端节点力：
  // 节点平衡一致，但杆件轴向内力分布是近似值）。派生结果 / 快照 / 结果标签
  // 都从这里读，不存在"只写进 IR 却没人提醒"的静默路径。
  warnings.push(...derivedCases.warnings)
  assertSelfWeightMaterials(materialUse, derivedCases.cases, gravityPatternsByCase)
  let cases = derivedCases.cases
  let combinations = deriveCombinations(combinationsInput, cases)

  // ── 含非线性 Link 但工况是线性分析：使用 effectiveStiffness/effectiveDamping ──
  // 契约 §4：linear-static / modal / response-spectrum / 线性 time-history（以及
  // P-Δ 的线性装配）按 SAP 规则使用 Link 的 effective* 属性，而不是非线性本构。
  // 这是一条**模型级汇总 warning**（每个模型一条，不在每条工况上重复刷屏）：
  // 它点名受影响的 Link 单元与工况，让用户知道线性结果没有进入非线性本构。
  const nonlinearLinkElementIds = elements
    .filter((element) => element.type === LINK_ELEMENT_TYPE.id)
    .filter((element) => {
      const props = element.props ?? {}
      const propertyType = props['linkPropertyType']
      if (
        typeof propertyType !== 'string' ||
        !NONLINEAR_LINK_PROPERTY_TYPES.has(propertyType)
      ) {
        return false
      }
      const directions = props['directions']
      if (!isRecord(directions)) return false
      return Object.values(directions).some(
        (direction) => isRecord(direction) && direction['nonlinear'] === true,
      )
    })
    .map((element) => element.id)
  if (nonlinearLinkElementIds.length > 0) {
    const linearCaseNames: string[] = []
    for (const loadCase of derivedCases.cases) {
      const analysis = caseAnalysisType(loadCase)
      if (
        analysis === 'linear' ||
        analysis === 'modal' ||
        analysis === 'response-spectrum' ||
        analysis === 'p-delta'
      ) {
        linearCaseNames.push(loadCase.name)
      } else if (
        analysis === 'time-history' &&
        !(loadCase.type === 'time-history' && loadCase.spec.linearity === 'nonlinear')
      ) {
        linearCaseNames.push(loadCase.name)
      }
    }
    if (linearCaseNames.length > 0) {
      warnings.push({
        code: 'link-effective-stiffness-used',
        message:
          `模型含 ${nonlinearLinkElementIds.length} 个带非线性本构的 Link 单元` +
          `（单元 ${nonlinearLinkElementIds.slice(0, 5).join('、')}` +
          `${nonlinearLinkElementIds.length > 5 ? ' 等' : ''}），但工况 ` +
          `${linearCaseNames.slice(0, 5).map((name) => JSON.stringify(name)).join('、')}` +
          `${linearCaseNames.length > 5 ? ' 等' : ''} 是线性分析：` +
          '按契约 §4，这些工况使用 Link 属性的 effectiveStiffness / effectiveDamping（SAP 规则），' +
          '**不会**进入非线性本构；需要非线性行为请用 nonlinear-static 或 linearity=\'nonlinear\' 的时程工况。' +
          '结果里若需要溯源自查，请以本 warning 为准。',
      })
    }
  }

  // 屈曲参考工况现在由**屈曲工况自己的 spec.referenceCase** 表达（ADR-0024 §1），
  // 不再需要"把其它工况从 IR 里摘掉"：参考工况是输入的一条显式引用，
  // `solveCase` 直接按名字找它，找不到就显式失败（不会静默取第一条）。

  // ── 集中塑性铰与共旋单元混用：两套位移假定 ─────────────────────
  // `frame3d-plastic` 是**小位移**材料非线性（内核没有共旋 + 塑性铰的组合），
  // 而同一 analysisType 下未设铰的梁柱派生的是共旋单元（大位移）。
  // 单独用塑性铰时整模型假定一致；混用时"设铰的构件不随构形更新几何刚度"，
  // 而相邻共旋构件会更新——这不是可以静默接受的近似，必须让用户看见。
  // 不升级为 error：设铰构件变形足够小时结果是可解释的（与"小位移塑性铰"
  // 的适用范围一致），但用户必须知道这个假定只对那部分构件成立。
  if (declaredAnalysisType === 'nonlinear-static') {
    const hasPlastic = elements.some((element) => element.type === FRAME3D_PLASTIC_ELEMENT_TYPE.id)
    const hasCorotational = elements.some(
      (element) =>
        element.type === FRAME3D_COROTATIONAL_ELEMENT_TYPE.id ||
        element.type === TRUSS_COROTATIONAL_ELEMENT_TYPE.id,
    )
    if (hasPlastic && hasCorotational) {
      warnings.push({
        code: 'plastic-hinge-small-displacement',
        message:
          '同一 nonlinear-static 模型里既有集中塑性铰单元（小位移材料非线性）又有共旋单元' +
          '（大位移几何非线性）：两者的位移假定不同——设铰的构件不随构形更新几何刚度，' +
          '相邻共旋构件会更新。当前内核没有同时具备共旋与集中塑性铰的单元，' +
          '结果只在"设铰构件的变形足够小"这个前提下成立。' +
          '需要两者同时生效时请分模型计算，或改用纤维截面（如有）。',
      })
    }
  }

  // ── 几何非线性 / 弧长法下的板 / 墙：**已是共旋壳** ──────────────────
  // 这里曾经有一条 `shell-linear-in-nonlinear-static` warning，说"板墙仍按小位移
  // 线性壳计算、需要内核新增共旋壳"。内核自 `addShell4Corotational` 起有了共旋
  // MITC4 壳，默认规则在这两条分析类型下也换成它（见 `elementTypeFor`），
  // 那条 warning 的事实前提不再成立。**必须删掉**而不是留着：
  // 一条与 IR 相反的 warning 会让用户/下游以为模型是小位移壳，从而错误地
  // 低估或高估这块板的刚度——这比没有 warning 更糟。
  //
  // 仍然**没有**的能力（沿用 error 通道，各自有明确文案）：
  //  - 自重：内核非线性 / 弧长入口没有重力项（`validate.ts` 的
  //    `loadcase-gravity-in-nonlinear`），与单元类型无关；
  //  - 温度：共旋壳显式 NOT_IMPLEMENTED（见 `appendTemperatureLoad`）。

  const analysis: AnalysisModel = {
    dofs,
    nodes,
    elements,
    restraints: allRestraints,
    // 空数组不写：没有局部轴的模型 IR / inputHash 逐位不变。
    ...(nodeAxes.length === 0 ? {} : { nodeAxes }),
    // 空数组不写：没有刚性连接的模型 IR / inputHash 逐位不变。
    ...(mpcs.length === 0 ? {} : { mpcs }),
    // 每条工况自带类型 / 专属参数 / 初始条件（ADR-0024 §1）。
    cases,
    // 组合原样保留 `kind`（ADR-0024 §4）：它是求解语义，不是展示分类。
    combinations,
  }

  // ── 施工阶段：完整模型之后，按阶段过滤出每阶段一份完整 IR ────────
  // 顺序很重要：阶段子模型复用**完整模型**的结点 / 单元集合与 id（全局稳定），
  // 所以必须等所有构件 / Link / 孤立结点剔除都完成之后再过滤。
  //
  // 缺省 / 空数组 = 不分阶段：`stages` 键根本不出现，派生结果与改造前逐位一致
  // （这是 T1 的硬门）。运行时的非数组按坏数据显式失败，不静默当成"没有阶段"。
  const stagedSteps = stagedPlanSteps(loadCasesInput, stagedGroupExpansion.sourcesByCaseIndex)
  let stages: readonly DerivedStage[] | undefined
  if (stagedSteps !== undefined && stagedSteps.length > 0) {
      stages = buildStagedModels({
        stages: stagedSteps,
        analysis,
        dofs,
        analysisType: declaredAnalysisType,
        members: memberById,
        materialByMember,
        materialById,
        patterns,
        memberToElements,
        memberToNodes,
        elementRatios,
        elementById,
        elementSectionHeight,
        nodeCoords,
        loadOnlyCorners,
        anchorContext,
        frameCoverIndex,
        supports,
        ...(joints === undefined ? {} : { v8Joints: joints.jointsList }),
        warnings,
      })
  }
  if (skippedWarnings.length > 0) warnings.unshift(...skippedWarnings)

  return {
    result: {
      model: analysis,
      memberToElements,
      memberToNodes,
      warnings,
      infos: derivedCases.infos,
      fingerprint: rules.fingerprint,
      ...(stages === undefined ? {} : { stages }),
    },
    jointNodes,
    linkNodes,
  }
}

/* ═══════════════════════════════════════════════════════════════════════
 * v7 派生入口：分析结点直接来自 joints
 *
 * 计划 §5 Phase 3：
 *  - 分析结点 id **就是 joint id**，不再做 1 µm 容差合并（身份由文档给出）；
 *  - `member.interiorJoints` 投影成 t、排序去重后与 `segments` / 变截面桩号 /
 *    虚面导荷折点一起切分单元；
 *  - 细分产生的内部结点用独立命名空间 `an:<n>`（编号从 `maxJointId + 1` 起），
 *    绝不占用文档 joint id；
 *  - 结果补齐 {@link DerivationResult} 的三张映射表（joint ↔ 分析结点、单元 ↔ 构件）。
 *
 * 实现复用同一条派生链（{@link deriveInternal}），把"结点身份"参数化：v7 先把
 * 文档投影成 v6 形状（几何 / 锚点），再让共用实现按 joint 身份落结点。这样
 * 荷载展开、单元选型、施工阶段、哈希等 11k 行逻辑只有一份，v6/v7 不会分叉。
 * ═══════════════════════════════════════════════════════════════════════ */

/** 点在线段上的投影参数（与 v7 校验器同一公式；线段退化为点时返回 `undefined`）。 */
function segmentParameterOf(point: Point3, start: Point3, end: Point3): number | undefined {
  const abx = end[0] - start[0]
  const aby = end[1] - start[1]
  const abz = end[2] - start[2]
  const lengthSq = abx * abx + aby * aby + abz * abz
  if (!(lengthSq > 0)) return undefined
  const apx = point[0] - start[0]
  const apy = point[1] - start[1]
  const apz = point[2] - start[2]
  return (apx * abx + apy * aby + apz * abz) / lengthSq
}

/**
 * 从 v7 文档建立派生期的 joint 身份表。
 *
 * 内部连接点的 t 由 joint 坐标**投影**得到（不是读文档里的缓存值）：坐标是唯一
 * 几何来源，缓存 t 一旦与坐标不一致，派生就会在错误位置切单元。校验器已经保证
 * t 严格落在 (0,1) 且按升序；这里再排序 / 按精确值去重一次，让手写 v7 文档在
 * 跳过校验时也尽量确定性（真正的非法输入由派生几何检查显式失败）。
 */
function buildDerivationJoints(documentV8: ProjectDocumentV8): {
  readonly joints: DerivationJoints
  readonly members: readonly StructMember[]
  readonly links: readonly DocumentMemberV8[]
} {
  const coordsById = new Map<number, Point3>()
  const axesById = new Map<number, LocalAxes>()
  let maxJointId = 0
  for (const joint of documentV8.joints) {
    coordsById.set(joint.id, joint.coords)
    if (joint.id > maxJointId) maxJointId = joint.id
    if (joint.csys !== undefined) axesById.set(joint.id, joint.csys)
  }

  const issues: DocumentIssue[] = []
  const coordsOf = (member: ProjectDocumentV8['members'][number]): readonly Point3[] | undefined => {
    const coords: Point3[] = []
    for (const entry of member.joints) {
      const point = coordsById.get(entry)
      if (point === undefined) return undefined
      coords.push(point)
    }
    return coords
  }

  const members: StructMember[] = []
  const links: DocumentMemberV8[] = []
  const memberJointIds = new Map<number, readonly number[]>()
  const interiorJoints = new Map<number, readonly InteriorJointSplit[]>()
  const linkJointIds = new Map<number, readonly [number, number]>()
  const solidTouched = new Set<number>()
  const nonSolidTouched = new Set<number>()
  const frameJoints = new Set<number>()

  for (const member of documentV8.members) {
    const memberJoints = member.joints
    if (member.kind === 'solid') {
      for (const jointId of memberJoints) solidTouched.add(jointId)
    } else {
      for (const jointId of memberJoints) nonSolidTouched.add(jointId)
      if (member.kind === 'frame') {
        for (const jointId of memberJoints) frameJoints.add(jointId)
      }
    }

    if (member.kind === 'link') {
      const first = memberJoints[0] === undefined ? undefined : coordsById.get(memberJoints[0])
      // v10：1-joint 落地 Link（该 joint 是 i 端、j 端接地）；2-joint Link 需要
      // 两个不同 joint id（同坐标合法零长，绝不按坐标合并）。linkGround 的
      // 一致性（1 joint 必须 true、2 joint 不能 true）由校验器与派生各自拒绝，
      // 这里只把 [i, j] 交给下游（落地 Link 的 j 端引用 i 自身，下游按
      // linkGround / joints 长度识别并分配虚拟固定结点）。
      const expectedLast =
        memberJoints.length === 1 ? memberJoints[0] : memberJoints[1]
      const last = expectedLast === undefined ? undefined : coordsById.get(expectedLast)
      if (first === undefined || last === undefined) {
        issues.push({
          code: 'view-link-joints-invalid',
          severity: 'error',
          message: `构件 ${member.id}（link）的 joints 个数无效（应为 1 或 2）或引用了不存在的 joint。`,
          subject: member.id,
        })
        continue
      }
      const secondJoint = memberJoints.length === 1 ? memberJoints[0]! : memberJoints[1]!
      linkJointIds.set(member.id, [memberJoints[0]!, secondJoint])
      links.push(member)
      continue
    }

    memberJointIds.set(member.id, memberJoints)
    if (member.kind === 'surface') {
      if (memberJoints.length !== 3 && memberJoints.length !== 4) {
        issues.push({
          code: 'view-surface-joints-invalid',
          severity: 'error',
          message: `构件 ${member.id}（surface）的 joints 个数是 ${memberJoints.length}，v6 派生只接受 3 / 4 个角点。`,
          subject: member.id,
        })
        continue
      }
      const corners = coordsOf(member)
      const first = corners?.[0]
      const third = corners?.[2]
      if (corners === undefined || first === undefined || third === undefined) {
        issues.push({
          code: 'view-member-joints-invalid',
          severity: 'error',
          message: `构件 ${member.id}（surface）的 joints 引用了不存在的 joint。`,
          subject: member.id,
        })
        continue
      }
      members.push({
        ...(member as unknown as Omit<StructMember, 'points' | 'corners'>),
        points: [first, third],
        corners,
      } as unknown as StructMember)
      continue
    }

    if (member.kind === 'solid') {
      if (memberJoints.length !== 4 && memberJoints.length !== 8) {
        issues.push({
          code: 'view-solid-joints-invalid',
          severity: 'error',
          message: `构件 ${member.id}（solid）的 joints 个数是 ${memberJoints.length}，v6 派生只接受 4 / 8 个顶点。`,
          subject: member.id,
        })
        continue
      }
      const vertices = coordsOf(member)
      const first = vertices?.[0]
      const last = vertices?.[vertices.length - 1]
      if (vertices === undefined || first === undefined || last === undefined) {
        issues.push({
          code: 'view-member-joints-invalid',
          severity: 'error',
          message: `构件 ${member.id}（solid）的 joints 引用了不存在的 joint。`,
          subject: member.id,
        })
        continue
      }
      members.push({
        ...(member as unknown as Omit<StructMember, 'points' | 'vertices'>),
        points: [first, last],
        vertices,
      } as unknown as StructMember)
      continue
    }

    // frame / cable（与未知 kind：带出首末端点给 DerivationRules / defaultSectionFrame）。
    const startJoint = memberJoints[0]
    const endJoint = memberJoints[memberJoints.length - 1]
    const first = startJoint === undefined ? undefined : coordsById.get(startJoint)
    const last = endJoint === undefined ? undefined : coordsById.get(endJoint)
    if (memberJoints.length < 2 || first === undefined || last === undefined) {
      issues.push({
        code: 'view-frame-joints-invalid',
        severity: 'error',
        message: `构件 ${member.id}（${member.kind}）的 joints 少于 2 个 / 引用了不存在的 joint。`,
        subject: member.id,
      })
      continue
    }
    members.push({
      ...(member as unknown as Omit<StructMember, 'points'>),
      points: [first, last],
    } as unknown as StructMember)

    if (member.kind !== 'frame') continue
    const rawInterior = member.interiorJoints
    if (rawInterior === undefined || rawInterior.length === 0) continue
    const splits: InteriorJointSplit[] = []
    for (const joint of rawInterior) {
      const point = coordsById.get(joint)
      if (point === undefined) continue
      const at = segmentParameterOf(point, first, last)
      if (at === undefined) continue
      splits.push({ joint, at })
    }
    splits.sort((left, right) => left.at - right.at || left.joint - right.joint)
    const ordered: InteriorJointSplit[] = []
    for (const split of splits) {
      const previous = ordered[ordered.length - 1]
      if (previous !== undefined && previous.at === split.at) continue
      ordered.push(split)
    }
    interiorJoints.set(member.id, ordered)
  }

  if (issues.some((issue) => issue.severity === 'error')) {
    throw v8DerivationFailure('project', issues)
  }

  const solidOnlyJoints = new Set<number>()
  for (const jointId of solidTouched) {
    if (!nonSolidTouched.has(jointId)) solidOnlyJoints.add(jointId)
  }

  const rigidLinkJointIds = new Map<number, readonly [number, number]>()
  for (const link of documentV8.rigidLinks ?? []) {
    rigidLinkJointIds.set(link.id, [link.master, link.slave])
  }
  return {
    joints: {
      coordsById,
      memberJointIds,
      interiorJoints,
      linkJointIds,
      rigidLinkJointIds,
      maxJointId,
      jointsList: documentV8.joints,
      axesById,
      solidOnlyJoints,
      frameJoints,
    },
    members,
    links,
  }
}

/**
 * v7 结点荷载分量 → 全局分量（ADR-0057 §4）。
 *
 * v7 的分量在结点有 `csys` 时按**局部系**书写；IR / 内核的 `LoadEntry` **恒全局**，
 * 派生是唯一换算点：`v_global = c_x·x + c_y·y + c_z·z`。力与力矩同为向量，
 * 右手单位基下用同一变换。`direction: 'gravity'` 没有分量可转（重力方向与坐标系
 * 无关），调用方不传它进来。
 *
 * 结点没有 `csys` 时**原样返回**：不复制、不补齐零分量，保持与 v6 夹具逐位一致。
 */
function rotateNodalComponentsToGlobal(
  components: NodalLoadComponents | undefined,
  axes: LocalAxes | undefined,
  label: string,
): NodalLoadComponents | undefined {
  if (components === undefined || axes === undefined) return components
  const component = (key: keyof NodalLoadComponents): number => {
    const raw = components[key]
    if (raw === undefined) return 0
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new Error(
        `v7-derivation-project-failed: ${label} 的分量 ${key}=${describeValue(raw)} 不是有限数值，` +
          '无法旋转到全局坐标轴；派生已拒绝（不猜坏数据）。',
      )
    }
    return raw
  }
  const force = localVectorToGlobal(axes, [component('fx'), component('fy'), component('fz')])
  const moment = localVectorToGlobal(axes, [component('mx'), component('my'), component('mz')])
  return {
    fx: force[0],
    fy: force[1],
    fz: force[2],
    mx: moment[0],
    my: moment[1],
    mz: moment[2],
  }
}

/** v7 校验 / 投影错误的统一措辞：列前几条，说清下一步。 */
function v8DerivationFailure(
  stage: 'validate' | 'project',
  issues: readonly DocumentIssue[],
): Error {
  const errors = issues.filter((issue) => issue.severity === 'error')
  const shown = errors
    .slice(0, 8)
    .map((issue) => `- ${issue.code}: ${issue.message}`)
    .join('\n')
  return new Error(
    stage === 'validate'
      ? `v7-derivation-validate-failed: v7 文档有 ${errors.length} 个 error，派生已拒绝（派生不猜坏数据）：\n` +
        `${shown}${errors.length > 8 ? `\n…另有 ${errors.length - 8} 项。` : ''}\n` +
        '请先修正文档（或用 validateProjectDocumentV8 查看完整清单），再重新派生。'
      : `v7-derivation-project-failed: v7 文档在投影成派生输入时有 ${errors.length} 处无法表达，派生已拒绝（不静默丢弃）：\n` +
        `${shown}${errors.length > 8 ? `\n…另有 ${errors.length - 8} 项。` : ''}\n` +
        '典型原因：支座 / 结点荷载锚在"不是任何构件端点"的 joint 上（例如只有内部连接点的 ' +
        'joint，或完全孤立的 joint）。请把锚点移到构件端点，或改用支座 / 荷载可表达的锚点。',
  )
}

/**
 * v7 入口：`joints[].csys` → IR `nodeAxes`（ADR-0057 §4）。
 *
 * 只收**真正成为分析结点**的 joint（`jointNodes`）：孤立 joint 不产生结点，
 * 把它的轴写进 IR 会让校验器报"nodeAxes 里的结点不存在"。分析结点编号 == joint id
 * 是 v7 的不变量，因此 `node` 直接取 joint id。
 */
function nodeAxesFromV8(
  documentV8: ProjectDocumentV8,
  jointNodes: ReadonlyMap<number, number>,
): readonly NodeLocalAxes[] {
  const nodeAxes: NodeLocalAxes[] = []
  for (const joint of documentV8.joints) {
    const node = jointNodes.get(joint.id)
    if (node === undefined || joint.csys === undefined) continue
    nodeAxes.push({ node, axes: copyLocalAxes(joint.csys) })
  }
  return nodeAxes
}

/**
 * 把 `nodeAxes` 附加到派生核心：主模型与每份**阶段子模型**都要带（阶段子模型
 * 是完整、可独立求解的 IR，缺了轴就会把局部约束当全局算）。
 *
 * 阶段子模型只保留本阶段活动结点的轴——引用未激活结点会被 IR 校验判为悬空。
 * 没有轴时原样返回，不新增空键（无局部轴的模型 IR / inputHash 逐位不变）。
 */
function withNodeAxes(
  core: DerivationCore,
  nodeAxes: readonly NodeLocalAxes[],
): DerivationCore {
  if (nodeAxes.length === 0) return core
  const stages = core.stages?.map((stage) => {
    const active = new Set(stage.model.nodes.map((node) => node.id))
    const filtered = nodeAxes.filter((entry) => active.has(entry.node))
    if (filtered.length === 0) return stage
    return { ...stage, model: { ...stage.model, nodeAxes: filtered } }
  })
  return {
    ...core,
    model: { ...core.model, nodeAxes },
    ...(stages === undefined ? {} : { stages }),
  }
}

/**
 * **v7 派生入口**：分析结点直接来自 joints（`id` 相同），不再做容差合并。
 *
 * 与 {@link deriveAnalysisModel} 的关系：两者共用同一条派生链，唯一的差别是
 * **结点身份**——v6 按 1 µm 容差把坐标合并成结点并按出现顺序发号；v7 直接复用
 * 文档的 joint id，细分内部结点走 `an:<n>`。因此同一物理模型的结点 / 单元数、
 * `memberToElements` / `elementToMember`、约束与荷载计数完全一致（见
 * `derive-v7.test.ts` 的对拍），而"分析结点编号 == joint id"成为可依赖的不变量。
 *
 * @param documentV8 v7 文档；默认先跑 {@link validateProjectDocumentV8}。
 * @param rules 派生规则（与 v6 入口同一套）。
 * @param options 见 {@link V8DerivationOptions}（内部已校验的调用方可跳过校验）。
 * @throws 文档有 error、投影无法表达（锚点不在构件端点）、或派生能力检查失败时。
 */
export function deriveAnalysisModelV8(
  documentV8: ProjectDocumentV8,
  rules: DerivationRules = DEFAULT_RULES,
  options: V8DerivationOptions = {},
): DerivationResult {
  if (options.skipValidation !== true) {
    const report = validateProjectDocumentV8(documentV8)
    if (!report.ok) throw v8DerivationFailure('validate', report.issues)
  }
  const { joints, members, links } = buildDerivationJoints(documentV8)
  const v8Source: InternalDerivationSource = {
    name: documentV8.name,
    members,
    frameSections: documentV8.frameSections,
    surfaceSections: documentV8.surfaceSections,
    solidSections: documentV8.solidSections,
    cableSections: documentV8.cableSections,
    materials: documentV8.materials,
    groups: documentV8.groups as unknown as readonly Group[],
    supports: [],
    ...(links.length === 0 ? {} : { links }),
    ...(documentV8.linkProperties === undefined || documentV8.linkProperties.length === 0
      ? {}
      : { linkProperties: documentV8.linkProperties }),
    ...(documentV8.rigidLinks === undefined || documentV8.rigidLinks.length === 0
      ? {}
      : { rigidLinks: documentV8.rigidLinks }),
    patterns: documentV8.patterns,
    ...(documentV8.timeFunctions === undefined ? {} : { timeFunctions: documentV8.timeFunctions }),
    ...(documentV8.massSources === undefined ? {} : { massSources: documentV8.massSources }),
    ...(documentV8.responseSpectra === undefined ? {} : { responseSpectra: documentV8.responseSpectra }),
    loadCases: documentV8.loadCases,
    loadCombinations: documentV8.loadCombinations,
    analysisConfig: documentV8.analysisConfig,
  }
  const internal = deriveInternal(v8Source, rules, joints)
  const nodeAxes = nodeAxesFromV8(documentV8, internal.jointNodes)
  const result = withNodeAxes(internal.result, nodeAxes)
  assertNodeAxesCompatible(result.model.elements, nodeAxes)

  const elementToMember = new Map<number, number>()
  for (const [member, elementIds] of result.memberToElements) {
    for (const element of elementIds) elementToMember.set(element, member)
  }
  // 按 joint id 升序写表：同一输入两次派生的 JSON / 遍历顺序稳定，便于缓存与对拍。
  const jointToAnalysisNodes = new Map<number, readonly AnalysisNodeWeight[]>()
  for (const joint of [...internal.jointNodes.keys()].sort((left, right) => left - right)) {
    const nodeId = internal.jointNodes.get(joint)
    if (nodeId === undefined) continue
    jointToAnalysisNodes.set(joint, [{ nodeId, weight: 1 }])
  }
  let memberToAnalysisNodes: ReadonlyMap<number, readonly number[]> = result.memberToNodes
  if (internal.linkNodes.size > 0) {
    const withLinks = new Map<number, readonly number[]>(result.memberToNodes)
    for (const [link, nodeIds] of internal.linkNodes) {
      if (!withLinks.has(link)) withLinks.set(link, nodeIds)
    }
    memberToAnalysisNodes = withLinks
  }
  return {
    ...result,
    elementToMember,
    jointToAnalysisNodes,
    memberToAnalysisNodes,
  }
}

/**
 * 构件种类是否被默认规则支持。
 *
 * 支持 = 这种维度有默认离散化路径：`frame` → `frame3d`，`surface` → `shell4`
 * / `plate4` / `membrane4`（或 `none` 不派生单元），`solid` → `hex8` / `tet4`
 * （P5.1，ADR-0030）。**行为 / 能力**问题（例如纯板在非线性下不可用）不是
 * "种类不认识"，不会改变本问题的答案。
 *
 * `surface` / `frame` / `solid` 的具体行为还要求数据条件（`corners`、
 * `params.thickness`、`vertices`），那些是派生时才检查的条件。
 */
export function isSupportedByDefaultRules(kind: MemberKind): boolean {
  return isFrameKind(kind) || isSurfaceKind(kind) || isSolidKind(kind)
}
