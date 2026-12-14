/**
 * 只读查询与纯几何派生。所有函数都容忍缺失引用（返回 undefined）：
 * 校验器保证合法文档里引用齐全，但查询常被用在“写之前先看看”的路径上，
 * 这里不应该为了不存在的引用抛错。
 *
 * 曲线采样是**显示与长度近似**：M2a 只做文档/HTTP 契约，真正的 B-rep 曲线
 * （OCCT `Geom_*`）在 M2b 接线；因此 `sampleCurve` 用折线逼近，长度也按逼近
 * 计算（圆/椭圆除外的解析公式单独给）。需要精确曲线时以 M2b 的内核结果为准。
 */

import type {
  ArchDocument,
  GeoAnnotationKind,
  GeoArcCurveShape,
  GeoBlockDefinitionDef,
  GeoBlockInstanceDef,
  GeoCounters,
  GeoCurveDef,
  GeoCurveShape,
  GeoExtrudeSurfaceDef,
  GeoJoinedSurfaceDef,
  GeoLayerId,
  GeoLeaderDef,
  GeoLevelDef,
  GeoLinearDimensionDef,
  GeoLoftSurfaceDef,
  GeoMeshDef,
  GeoMeshInput,
  GeoMeshPolyDef,
  GeoMeshPolyInput,
  GeoMeshQuadDef,
  GeoMeshQuadInput,
  GeoNurbsCurveDef,
  GeoNurbsSurfaceDef,
  GeoObjectDef,
  GeoObjectId,
  GeoObjectKind,
  GeoUserDataEntry,
  GeoOffsetCurveDef,
  GeoOffsetSurfaceDef,
  GeoPatchSurfaceDef,
  GeoPlanarSurfaceDef,
  GeoPolySurfaceBrepCodec,
  GeoPointDef,
  GeoRevolveSurfaceDef,
  GeoShellSurfaceDef,
  GeoStyle,
  GeoSurfaceOptions,
  GeoSweepSurfaceDef,
  GeoTextDef,
  GeoTrimKeep,
  GeoTrimmedCurveDef,
  GeoTrimmedSurfaceDef,
  LayerDef,
  Vec3,
} from './types.ts'
import {
  GEO_ANNOTATION_DEFAULT_PRECISION,
  GEO_BLOCK_DEFAULT_SCALE,
  isAnnotationKind,
  isSurfaceKind,
} from './types.ts'
import { decodeBase64, encodeBase64 } from './base64.ts'
import {
  classifyNurbsCurve,
  curveShapeIsClosed,
  curveShapeLength,
  evaluateNurbsCurve,
  sampleCurveShape,
} from './curve-access.ts'
import { curveShapeToNurbs } from './curve-build.ts'

const COUNTER_FIELD: Record<GeoObjectKind, keyof GeoCounters> = {
  point: 'point',
  line: 'curve',
  arc: 'curve',
  ellipse: 'curve',
  polyline: 'curve',
  polycurve: 'curve',
  'trimmed-curve': 'curve',
  'offset-curve': 'curve',
  'nurbs-curve': 'curve',
  'nurbs-surface': 'surface',
  'planar-surface': 'surface',
  'extrude-surface': 'surface',
  'revolve-surface': 'surface',
  'loft-surface': 'surface',
  'sweep-surface': 'surface',
  'patch-surface': 'surface',
  'trimmed-surface': 'surface',
  'joined-surface': 'surface',
  'offset-surface': 'surface',
  'shell-surface': 'surface',
  polysurface: 'surface',
  brep: 'surface',
  mesh: 'mesh',
  'linear-dimension': 'annotation',
  text: 'annotation',
  leader: 'annotation',
  level: 'annotation',
  // 块定义与块实例共用 block 计数器（P237/B1）：一次插入占一个编号。
  'block-definition': 'block',
  'block-instance': 'block',
}

const ID_PREFIX: Record<GeoObjectKind, 'pt' | 'cv' | 'sf' | 'ms' | 'an' | 'blk' | 'bin'> = {
  point: 'pt',
  line: 'cv',
  arc: 'cv',
  ellipse: 'cv',
  polyline: 'cv',
  polycurve: 'cv',
  'trimmed-curve': 'cv',
  'offset-curve': 'cv',
  'nurbs-curve': 'cv',
  'nurbs-surface': 'sf',
  'planar-surface': 'sf',
  'extrude-surface': 'sf',
  'revolve-surface': 'sf',
  'loft-surface': 'sf',
  'sweep-surface': 'sf',
  'patch-surface': 'sf',
  'trimmed-surface': 'sf',
  'joined-surface': 'sf',
  'offset-surface': 'sf',
  'shell-surface': 'sf',
  polysurface: 'sf',
  brep: 'sf',
  mesh: 'ms',
  'linear-dimension': 'an',
  text: 'an',
  leader: 'an',
  level: 'an',
  'block-definition': 'blk',
  'block-instance': 'bin',
}

/** 圆/椭圆的缺省采样段数：64 段在屏幕尺寸下已经看不出折线。 */
const DEFAULT_CURVE_SEGMENTS = 64

/**
 * NURBS 每个节点区间的缺省采样段数（次 ≥ 2）。
 *
 * 用“按节点细分”而不是全曲线均匀取 64 点：节点区间是曲线的自然分段，圆/椭圆
 * 的 4 段各取 16 段正好回到旧 circle/ellipse 的 64 段显示密度；长样条也不会因为
 * 节点数多而丢掉中间拐点。次数为 1 时区间内就是直线段，只取端点即可。
 */
const NURBS_SEGMENTS_PER_SPAN = 16

/**
 * NURBS 采样段数上限。防御手改/敌意文档里成百上千个节点：显示与长度近似不需要
 * 更密，超过上限后退回均匀参数采样。
 */
const NURBS_MAX_SEGMENTS = 4096

/**
 * 5 点 Gauss–Legendre 数值积分节点/权（区间 [-1, 1]）。
 *
 * NURBS 长度没有解析式（圆锥曲线除外），用每节点区间 5 点 Gauss 积分
 * `∫|C'(t)|dt`：被积函数光滑时误差远低于 1e-10 相对量级，比按折线累加稳定
 * （折线长度是**下界**，加密到 1e-9 需要上万段）。
 */
const GAUSS_NODES: readonly number[] = [
  0,
  -0.5384693101056831,
  0.5384693101056831,
  -0.906179845938664,
  0.906179845938664,
]
const GAUSS_WEIGHTS: readonly number[] = [
  0.5688888888888889,
  0.47862867049936647,
  0.47862867049936647,
  0.23692688505618908,
  0.23692688505618908,
]

/**
 * NURBS 长度积分对每个节点区间的再分段数。
 *
 * 单个 5 点 Gauss 在 90° 圆弧的二次有理参数化上只有 ~1.5e-7 相对误差（参数化
 * 的复奇点离实区间较近）；再分 4 段后误差 ~3e-12，圆周长 12.57 m 的绝对误差
 * 约 3e-11 m。
 */
const NURBS_GAUSS_SUBDIVISIONS = 4

/**
 * 来源链递归深度上限。合法文档的 trimmed/offset 链是有限森林（校验器查环），
 * 这里只防御手改坏文档：超过 32 层仍解不开就放弃采样，绝不递归到栈溢出。
 */
const CURVE_CHAIN_MAX_DEPTH = 32

/**
 * 块嵌套递归深度上限。合法文档的“定义 → 嵌套实例 → 定义”图为 DAG（校验器查环），
 * 这里只防御手改坏文档：超过 32 层仍解不开就放弃，绝不递归到栈溢出。
 */
const BLOCK_CHAIN_MAX_DEPTH = 32

/** 块缩放是否等比（炸开要求）：分量差异按相对量判定，避免 1e-15 浮点噪声误判。 */
const BLOCK_SCALE_EPSILON = 1e-9

export function findGeoObject(document: ArchDocument, id: GeoObjectId): GeoObjectDef | undefined {
  return document.objects.find((object) => object.id === id)
}

export function findLayer(document: ArchDocument, id: GeoLayerId): LayerDef | undefined {
  return document.layers.find((layer) => layer.id === id)
}

/**
 * 对象所属图层。合法文档里一定找得到；返回 `undefined` 而不是抛错，是因为查询
 * 也用在“打开坏文档先看看”的只读路径上（校验器负责把缺失引用报出来）。
 */
export function objectLayer(document: ArchDocument, object: GeoObjectDef): LayerDef | undefined {
  return findLayer(document, object.layerId)
}

/** ByLayer 的结果：图层是权威值，对象级样式只能在其之上收紧/覆盖颜色。 */
export interface EffectiveGeoStyle {
  visible: boolean
  locked: boolean
  /** 对象颜色优先；都没有时不写键，表示交给主题。 */
  color?: string
}

/**
 * ByLayer 求值：
 * - visible = 图层可见 **且** 对象没有显式 `visible: false`（图层隐藏不可被对象“打开”）；
 * - locked  = 图层锁定 **或** 对象显式 `locked: true`（对象可单独加锁）；
 * - color   = 对象颜色优先，其次图层颜色；都没有 = 主题色。
 *
 * 图层缺失（坏文档）时按“可见、未锁定、无颜色”处理，避免只读路径崩掉。
 */
export function effectiveGeoStyle(
  document: ArchDocument,
  object: GeoObjectDef,
): EffectiveGeoStyle {
  const layer = objectLayer(document, object)
  const style = object.style
  const result: EffectiveGeoStyle = {
    visible: (layer?.visible ?? true) && style?.visible !== false,
    locked: (layer?.locked ?? false) || style?.locked === true,
  }
  const color = style?.color ?? layer?.color
  if (color !== undefined) result.color = color
  return result
}

export function isObjectVisible(document: ArchDocument, object: GeoObjectDef): boolean {
  return effectiveGeoStyle(document, object).visible
}

export function isObjectLocked(document: ArchDocument, object: GeoObjectDef): boolean {
  return effectiveGeoStyle(document, object).locked
}

/** 图层上的对象数（删除图层前的“是否在用”判定用，与可见性无关）。 */
export function layerObjectCount(document: ArchDocument, layerId: GeoLayerId): number {
  return document.objects.filter((object) => object.layerId === layerId).length
}

/**
 * 对象的**对象引用**（只含指向其它文档对象的 id）。
 *
 * P231/v3 起曲线自带坐标：nurbs-curve 不引用任何对象，返回空数组——删除一个点
 * 不再被曲线阻塞，曲线也不会因为点被移动而改变。trimmed/offset 仍引用 source
 * 曲线（不是点），删除保护/级联删除继续按这条边走。
 *
 * P233/v4 起曲面引用曲线：六种生成曲面返回被引用的曲线 id；trimmed-surface
 * 还引用被修剪曲面与修剪边界曲线，joined-surface 引用被缝合曲面。注释仍然引用点。
 */
export function refsOf(object: GeoObjectDef): GeoObjectId[] {
  switch (object.kind) {
    case 'point':
      return []
    case 'line':
    case 'arc':
    case 'ellipse':
    case 'polyline':
    case 'polycurve':
    case 'nurbs-curve':
      // v3/v6：曲线自包含坐标（复合曲线连段几何也内联），不引用其它文档对象。
      return []
    case 'nurbs-surface':
      // P293：控制网自包含（极点坐标、权、节点都在对象内），不引用曲线/点。
      return []
    case 'trimmed-curve':
    case 'offset-curve':
      // 文档曲线的“引用”是源曲线而不是点：删除保护、级联删除都要按这条边走，
      // 否则删掉 source 会留下悬空的 trimmed/offset。
      return [object.source]
    case 'planar-surface':
      return [...object.boundaries]
    case 'extrude-surface':
    case 'revolve-surface':
      return [object.profile]
    case 'loft-surface':
      return [...object.sections]
    case 'sweep-surface':
      // 扫掠体由轮廓沿路径生成；路径曲线是生成参数的来源，仍属于“被引用对象”，
      // 删除保护必须把它算进来，否则删掉路径后曲面会留下悬空引用。
      return [object.rail, object.profile]
    case 'patch-surface':
      return [...object.boundaries]
    case 'trimmed-surface':
      // 来源曲面 + 修剪边界都算引用：删除任一方都会让修剪历史失去依据。
      return [object.source, ...object.cutters]
    case 'joined-surface':
      return [...object.sources]
    case 'offset-surface':
    case 'shell-surface':
      // 偏移/壳是单曲面历史：删除来源曲面会让历史失去依据，必须算引用。
      return [object.source]
    case 'polysurface':
      // 多重曲面的几何是自包含的 BRep 快照；sources 只用于历史/删除保护，
      // 删掉来源曲面不会改变本对象（与 joined-surface 的实时重放不同）。
      return [...object.sources]
    case 'brep':
      // 中性 B-Rep 自包含 surfaces/curves/...，不引用其它文档对象。
      return []
    case 'mesh':
      // 网格是自包含的几何：顶点/索引都在对象内部，不引用其它文档对象。
      return []
    case 'linear-dimension':
      // 尺寸测量两个点；移动任一端都会改变测量值，删除保护必须看见这条边。
      return [object.start, object.end]
    case 'text':
      return [object.position]
    case 'leader':
      return [...object.points]
    case 'level':
      return [object.point]
    case 'block-definition':
      /*
       * 块定义的“对象引用”只有嵌套块实例的 definitionId：定义内部几何是**局部**
       * 对象（id 只在定义内有意义），它们互相引用不构成文档级依赖，否则内嵌
       * `cv-1` 会误锁住同 id 的顶层曲线。嵌套实例引用的定义是文档级对象，
       * 删除保护必须沿这条边走（删定义会连带外层定义失去依据）。
       */
      return object.objects
        .filter((inner): inner is GeoBlockInstanceDef => inner.kind === 'block-instance')
        .map((inner) => inner.definitionId)
    case 'block-instance':
      // 实例依赖定义：删定义前必须没有实例（含嵌套在其它定义里的实例）在用它。
      return [object.definitionId]
  }
}

export function referrersOf(document: ArchDocument, id: GeoObjectId): GeoObjectDef[] {
  return document.objects.filter((object) => refsOf(object).includes(id))
}

export function resolvePoint(document: ArchDocument, id: GeoObjectId): Vec3 | undefined {
  const object = findGeoObject(document, id)
  if (object === undefined || object.kind !== 'point') return undefined
  return object.point
}

/**
 * 注释对象的**解析结果**（纯派生，不写回文档）。
 *
 * 文档只存引用与参数；渲染需要的坐标、尺寸线位置与显示文字都在这里算：
 * - 线性尺寸：`points = [start, end]`、`dimensionLine = 两端 + offset`、
 *   `measurement` 是两点距离，`text` 是 `textOverride` 或按 precision 格式化的值；
 * - 文字 / 引线：`points` 是锚点/折线顶点，`text` 是文档里的文本；
 * - 标高：`points = [point]`，`text` 是 `textOverride` 或锚点 Z 坐标。
 *
 * 引用缺失（坏文档）返回 undefined；合法文档里不会发生。移动被引用点后，
 * 这里的结果与 `documentBounds` 会自动跟随，不需要改注释对象。
 */
export interface ResolvedGeoAnnotation {
  readonly kind: GeoAnnotationKind
  /** 解析后的关键点：尺寸两端、文字锚点、引线折线顶点或标高点。 */
  readonly points: readonly Vec3[]
  /** 尺寸线两端（仅 linear-dimension）：测量点各自加上 offset。 */
  readonly dimensionLine?: readonly [Vec3, Vec3]
  /** 测量值（m，仅 linear-dimension）。 */
  readonly measurement?: number
  /** 显示文字：覆盖值优先，否则按 precision 格式化自动值。 */
  readonly text: string
}

export function resolveAnnotation(
  document: ArchDocument,
  def: GeoObjectDef,
): ResolvedGeoAnnotation | undefined {
  if (!isAnnotationKind(def.kind)) return undefined
  switch (def.kind) {
    case 'linear-dimension': {
      const start = resolvePoint(document, def.start)
      const end = resolvePoint(document, def.end)
      if (start === undefined || end === undefined) return undefined
      const measurement = distance(start, end)
      const precision = def.precision ?? GEO_ANNOTATION_DEFAULT_PRECISION
      return {
        kind: def.kind,
        points: [start, end],
        dimensionLine: [add(start, def.offset), add(end, def.offset)],
        measurement,
        text: def.textOverride ?? measurement.toFixed(precision),
      }
    }
    case 'text': {
      const position = resolvePoint(document, def.position)
      if (position === undefined) return undefined
      return { kind: def.kind, points: [position], text: def.text }
    }
    case 'leader': {
      const points = resolveRefs(document, def.points)
      if (points === undefined) return undefined
      return { kind: def.kind, points, text: def.text }
    }
    case 'level': {
      const point = resolvePoint(document, def.point)
      if (point === undefined) return undefined
      const precision = def.precision ?? GEO_ANNOTATION_DEFAULT_PRECISION
      return {
        kind: def.kind,
        points: [point],
        text: def.textOverride ?? point[2].toFixed(precision),
      }
    }
  }
}

/**
 * NURBS 极点坐标（按 `controlPoints` 顺序，v3 自带坐标）。
 *
 * 这是**控制点**而不是曲线上的点：需要曲线上的点时用 `sampleCurve`/内核
 * `tessellateGeoCurve`；与样条的拟合点同形，便于 UI 画控制多边形。
 */
export function nurbsControlPoints(
  _document: ArchDocument,
  def: GeoObjectDef,
): Vec3[] | undefined {
  switch (def.kind) {
    case 'nurbs-curve':
      return [...def.controlPoints]
    case 'line':
      // 直线的“控制点”就是两个端点（属性面板/控制柄按同一定义画）。
      return [def.start, def.end]
    case 'polyline':
      return [...def.vertices]
    default:
      // 圆弧/椭圆/复合曲线没有独立于参数的“控制网”真值：控制柄走几何编辑，
      // 不在文档层伪造一组极点。
      return undefined
  }
}

function sampleNurbsCurve(def: GeoNurbsCurveDef, maxSegments: number | undefined): Vec3[] {
  const knots = def.knots
  const first = knots[0]
  const last = knots[knots.length - 1]
  if (first === undefined || last === undefined || !(last > first)) return []
  const domain = last - first
  const parameters: number[] = []

  if (maxSegments !== undefined && Number.isFinite(maxSegments)) {
    const segments = Math.min(
      Math.max(segmentCount(maxSegments, DEFAULT_CURVE_SEGMENTS), 2),
      NURBS_MAX_SEGMENTS,
    )
    for (let index = 0; index <= segments; index += 1) parameters.push(index / segments)
  } else {
    const spanCount = Math.max(1, knots.length - 1)
    const requested = def.degree === 1 ? 1 : NURBS_SEGMENTS_PER_SPAN
    // 节点很多时按比例降密，但仍保证每个节点都被采到（区间端点总在 parameters 里）。
    const density =
      spanCount * requested > NURBS_MAX_SEGMENTS
        ? Math.max(1, Math.floor(NURBS_MAX_SEGMENTS / spanCount))
        : requested
    parameters.push(0)
    for (let span = 1; span < knots.length; span += 1) {
      const from = knots[span - 1]
      const to = knots[span]
      if (from === undefined || to === undefined) return []
      const start = (from - first) / domain
      const end = (to - first) / domain
      for (let step = 1; step <= density; step += 1) {
        const parameter = start + ((end - start) * step) / density
        const previous = parameters[parameters.length - 1]
        // 相邻区间共享节点：同一参数不要采两次（否则折线里出现零长段）。
        if (previous !== undefined && Math.abs(parameter - previous) <= 1e-12) continue
        parameters.push(parameter)
      }
    }
  }

  const points: Vec3[] = []
  for (const parameter of parameters) {
    const point = evaluateNurbsCurve(def, parameter)
    if (point === undefined) return []
    points.push(point)
  }
  return points
}

/**
 * NURBS 曲线长度：按节点区间做 5 点 Gauss 积分 `∫|C'(t)|dt`，导数用 5 点中心
 * 差分（误差 O(h⁴)）。求值只走 `evaluateNurbsCurve`，控制多边形不参与。
 *
 * 为什么不用折线累加：折线长度是曲线长度的下界，要收敛到 1e-9 m 需要上万段；
 * Gauss 积分把每个节点区间再分 4 段后误差约 3e-11 m（圆周长实测）。
 */
function nurbsCurveLength(def: GeoNurbsCurveDef): number | undefined {
  const knots = def.knots
  const first = knots[0]
  const last = knots[knots.length - 1]
  if (first === undefined || last === undefined || !(last > first)) return undefined
  const domain = last - first
  let length = 0
  for (let span = 1; span < knots.length; span += 1) {
    const from = knots[span - 1]
    const to = knots[span]
    if (from === undefined || to === undefined) return undefined
    const start = (from - first) / domain
    const end = (to - first) / domain
    const subdivision = (end - start) / NURBS_GAUSS_SUBDIVISIONS
    if (!(subdivision > 0)) continue
    // 差分步长取子区间的 0.5%：既让 O(h⁴) 截断误差可忽略，又保证 2h 不越过
    // 子区间端点（Gauss 最外节点距端点约 4.7% 子区间长），不会把端点钳位值
    // 混进导数。
    const step = subdivision * 0.005
    let pieceLength = 0
    for (let piece = 0; piece < NURBS_GAUSS_SUBDIVISIONS; piece += 1) {
      const middle = start + (piece + 0.5) * subdivision
      const half = subdivision / 2
      let integral = 0
      for (let node = 0; node < GAUSS_NODES.length; node += 1) {
        const gauss = GAUSS_NODES[node]
        const weight = GAUSS_WEIGHTS[node]
        if (gauss === undefined || weight === undefined) return undefined
        const speed = nurbsSpeed(def, middle + half * gauss, step)
        if (speed === undefined) return undefined
        integral += weight * speed
      }
      pieceLength += half * integral
    }
    length += pieceLength
  }
  return Number.isFinite(length) ? length : undefined
}

/** `|C'(t)|`：5 点中心差分（比两点差分少两个数量级的截断误差）。 */
function nurbsSpeed(def: GeoNurbsCurveDef, parameter: number, step: number): number | undefined {
  const minusTwo = evaluateNurbsCurve(def, parameter - 2 * step)
  const minusOne = evaluateNurbsCurve(def, parameter - step)
  const plusOne = evaluateNurbsCurve(def, parameter + step)
  const plusTwo = evaluateNurbsCurve(def, parameter + 2 * step)
  if (
    minusTwo === undefined ||
    minusOne === undefined ||
    plusOne === undefined ||
    plusTwo === undefined
  ) {
    return undefined
  }
  const derivative: Vec3 = [
    (minusTwo[0] - 8 * minusOne[0] + 8 * plusOne[0] - plusTwo[0]) / (12 * step),
    (minusTwo[1] - 8 * minusOne[1] + 8 * plusOne[1] - plusTwo[1]) / (12 * step),
    (minusTwo[2] - 8 * minusOne[2] + 8 * plusOne[2] - plusTwo[2]) / (12 * step),
  ]
  return Math.hypot(derivative[0], derivative[1], derivative[2])
}

/**
 * 曲线采样：返回折线顶点，供包围盒、长度近似与显示使用。
 *
 * - nurbs-curve：按节点区间细分后调用 `evaluateNurbsCurve` 精确求值（见
 *   `sampleNurbsCurve`），**不返回控制多边形**；
 * - trimmed/offset：先递归采样 source，再按归一化参数切段 / 沿曲线平面法向平移。
 *
 * `maxSegments` 只影响 NURBS 的整条曲线均匀采样段数；缺省按节点区间细分。
 * 非曲线对象或引用缺失时返回空数组——调用方用 `length === 0` 判断不可用。
 *
 * 这是**显示/长度近似**：内核接入 OCCT 后，精确曲线来自 `Geom_*`；链式
 * trimmed/offset 的长度、端点与包围盒也以内核执行结果为准，这里只做不参与
 * B-rep 拓扑的快速路径。
 */
export function sampleCurve(
  document: ArchDocument,
  def: GeoObjectDef,
  maxSegments?: number,
): Vec3[] {
  return sampleCurveAt(document, def, maxSegments, 0)
}

/**
 * 带深度的采样实现：trimmed/offset 需要递归 source。
 *
 * 校验器保证合法文档的来源链无环，但查询也用在“打开坏文档先看看”的路径上，
 * 因此仍用深度上限兜底，避免手改过的文档让只读查询栈溢出。
 */
function sampleCurveAt(
  document: ArchDocument,
  def: GeoObjectDef,
  maxSegments: number | undefined,
  depth: number,
): Vec3[] {
  if (depth > CURVE_CHAIN_MAX_DEPTH) return []
  switch (def.kind) {
    case 'trimmed-curve': {
      const source = findGeoObject(document, def.source)
      if (source === undefined) return []
      return sampleCurveRange(
        sampleCurveAt(document, source, maxSegments, depth + 1),
        def.start,
        def.end,
      )
    }
    case 'offset-curve': {
      const source = findGeoObject(document, def.source)
      if (source === undefined) return []
      const points = sampleCurveAt(document, source, maxSegments, depth + 1)
      return sampleOffsetPoints(points, def.distance, curvePlaneNormal(document, source, depth + 1))
    }
    case 'line':
    case 'arc':
    case 'ellipse':
    case 'polyline':
    case 'polycurve':
      return sampleCurveShape(def, maxSegments)
    case 'nurbs-curve':
      return sampleNurbsCurve(def, maxSegments)
    case 'point':
    case 'nurbs-surface':
    case 'planar-surface':
    case 'extrude-surface':
    case 'revolve-surface':
    case 'loft-surface':
    case 'sweep-surface':
    case 'patch-surface':
    case 'trimmed-surface':
    case 'joined-surface':
    case 'offset-surface':
    case 'shell-surface':
    case 'polysurface':
    case 'brep':
    case 'mesh':
    case 'linear-dimension':
    case 'text':
    case 'leader':
    case 'level':
    case 'block-definition':
    case 'block-instance':
      // 曲面/网格/注释/块不是曲线：生成曲面的采样/网格化由内核（M3）负责，文档层不近似。
      return []
  }
}

/**
 * 曲线长度（m）。曲线统一后只有一条精确路径：nurbs-curve 用节点区间上的 5 点
 * Gauss 积分（见 `nurbsCurveLength`，精度约 1e-10 相对量级）；trimmed/offset
 * 仍按源链采样的折线长度，精确值以内核 B-Rep 结果为准。
 */
export function curveLength(document: ArchDocument, def: GeoObjectDef): number | undefined {
  switch (def.kind) {
    case 'trimmed-curve':
    case 'offset-curve': {
      /*
       * 链式曲线的长度按 `sampleCurve` 的折线长度近似：trimmed 是“源采样里切一段”，
       * offset 是“源采样沿法向平移”。精确长度以内核 B-Rep 结果为准
       * （`createGeoCurve` / `createGeoNurbsCurve` 返回的 length）。
       */
      return sampledPolylineLength(sampleCurve(document, def))
    }
    case 'line':
    case 'arc':
    case 'ellipse':
    case 'polyline':
    case 'polycurve':
      return curveShapeLength(def)
    case 'nurbs-curve':
      return nurbsCurveLength(def)
    case 'point':
    case 'nurbs-surface':
    case 'planar-surface':
    case 'extrude-surface':
    case 'revolve-surface':
    case 'loft-surface':
    case 'sweep-surface':
    case 'patch-surface':
    case 'trimmed-surface':
    case 'joined-surface':
    case 'offset-surface':
    case 'shell-surface':
    case 'polysurface':
    case 'brep':
    case 'mesh':
    case 'linear-dimension':
    case 'text':
    case 'leader':
    case 'level':
    case 'block-definition':
    case 'block-instance':
      return undefined
  }
}

export function curveBounds(
  document: ArchDocument,
  def: GeoObjectDef,
): { min: Vec3; max: Vec3 } | undefined {
  return boundsOfPoints(sampleCurve(document, def))
}

/**
 * 曲线是否闭合：polyline/polycurve 看 `closed`；arc/ellipse 看扫角是否整圈；
 * NURBS 看 `periodic` 或首尾端点在容差内重合（`curveShapeIsClosed`）。
 */
function isClosedCurve(def: GeoObjectDef, tolerance: number): boolean {
  switch (def.kind) {
    case 'line':
    case 'arc':
    case 'ellipse':
    case 'polyline':
    case 'polycurve':
    case 'nurbs-curve':
      return curveShapeIsClosed(def, tolerance)
    default:
      return false
  }
}

/**
 * 把闭合曲线解析成**多边形顶点**（不重复首点，供内核 profile/section 使用）。
 *
 * 文档层只保存曲线引用；内核 `GeoSurfaceSpec` 只接受点列，所以这里是"曲线 →
 * 顶点"的唯一转换口径：
 * - 闭合折线：直接返回顶点（精确、不重采样）；
 * - 其它闭合曲线（圆/椭圆/闭合复合曲线/闭合样条/首尾重合的自由 NURBS）：
 *   按 64 段采样后去掉重复末点——内核 planar/extrude 的轮廓是多边形，
 *   精确圆只能靠采样逼近；
 * - trimmed/offset 是链式历史包装，不能单独围出有面积的环，返回 undefined。
 */
export function closedCurvePoints(
  document: ArchDocument,
  def: GeoObjectDef,
): Vec3[] | undefined {
  switch (def.kind) {
    case 'line':
    case 'arc':
    case 'ellipse':
    case 'polyline':
    case 'polycurve':
    case 'nurbs-curve':
      break
    default:
      return undefined
  }
  if (!isClosedCurve(def, document.tolerance)) return undefined
  if (def.kind === 'polyline') {
    if (def.vertices.length < 3) return undefined
    return def.vertices.map(copyVec)
  }
  if (def.kind === 'nurbs-curve') {
    // 有精确顶点的一次 NURBS（折线）直接返回顶点，避免 64 段采样把 4 点矩形
    // 扩成 64 点（平面面四角/等点数检查依赖精确点数）。
    const classified = classifyNurbsCurve(def, document.tolerance)
    if (classified?.kind === 'polyline') {
      if (classified.vertices.length < 3) return undefined
      return closeRing(classified.vertices.map(copyVec), document.tolerance)
    }
  }
  return closeRing(sampleCurve(document, def, DEFAULT_CURVE_SEGMENTS), document.tolerance)
}

/** 闭合曲线的顶点数；无法当闭合环时 undefined（与 `closedCurvePoints` 同口径）。 */
export function closedCurvePointCount(
  document: ArchDocument,
  def: GeoObjectDef,
): number | undefined {
  return closedCurvePoints(document, def)?.length
}

/** 去掉采样环重复的末点；首末距离不超过容差视为同一点。 */
function closeRing(points: readonly Vec3[], tolerance: number): Vec3[] | undefined {
  if (points.length < 3) return undefined
  const first = points[0]
  const last = points[points.length - 1]
  if (first === undefined || last === undefined) return undefined
  return distance(first, last) <= tolerance ? points.slice(0, -1).map(copyVec) : points.map(copyVec)
}

/**
 * 开放曲线的**顶点序列**（line/polyline/弧/样条/链式曲线/NURBS 的控制多边形）。
 *
 * 供扫掠路径与 patch 边界使用；闭合曲线去掉重复末点（wire 自己闭合）。少于
 * 2 点返回 undefined——内核建 wire 需要至少两个不同位置。
 */
function wirePoints(document: ArchDocument, def: GeoObjectDef): Vec3[] | undefined {
  const sampled = sampleCurve(document, def)
  const closed = closedCurvePoints(document, def)
  const points = closed ?? sampled
  if (points.length < 2) return undefined
  return points.map(copyVec)
}

/**
 * 平面面的四角：只在边界恰好是 4 个顶点时返回（v3 的矩形面迁移后仍是 4 点
 * 闭合折线，客户端按它画精确三角形）；其它多边形请用 `surfaceProfilePoints`。
 */
export function surfaceCorners(
  document: ArchDocument,
  def: GeoObjectDef,
): readonly [Vec3, Vec3, Vec3, Vec3] | undefined {
  if (def.kind !== 'planar-surface') return undefined
  const points = planarBoundaryPoints(document, def)
  if (points === undefined || points.length !== 4) return undefined
  const [a, b, c, d] = points
  if (a === undefined || b === undefined || c === undefined || d === undefined) return undefined
  return [a, b, c, d]
}

export function surfaceNormal(document: ArchDocument, def: GeoObjectDef): Vec3 | undefined {
  if (def.kind !== 'planar-surface') return undefined
  const points = planarBoundaryPoints(document, def)
  if (points === undefined) return undefined
  const normal = newellNormal(points)
  if (normal === undefined) return undefined
  // 与文档容差一致：多边形面积（Newell 向量长度的一半）不超过容差视为退化。
  const area = length(newellVector(points)) / 2
  if (!(area > document.tolerance)) return undefined
  return normal
}

/** 平面面外边界的多边形顶点（不重复首点）；缺引用/非闭合曲线返回 undefined。 */
function planarBoundaryPoints(
  document: ArchDocument,
  def: GeoObjectDef,
): Vec3[] | undefined {
  if (def.kind !== 'planar-surface') return undefined
  const first = def.boundaries[0]
  if (first === undefined) return undefined
  const boundary = findGeoObject(document, first)
  if (boundary === undefined) return undefined
  return closedCurvePoints(document, boundary)
}

/** Newell 向量的原始值（未归一化）：方向是平面法向，长度 = 2 × 多边形面积。 */
function newellVector(points: readonly Vec3[]): Vec3 {
  let x = 0
  let y = 0
  let z = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    if (current === undefined || next === undefined) continue
    x += (current[1] - next[1]) * (current[2] + next[2])
    y += (current[2] - next[2]) * (current[0] + next[0])
    z += (current[0] - next[0]) * (current[1] + next[1])
  }
  return [x, y, z]
}

/** 平面面面积（m²）：外边界多边形的 Newell 面积；多边界（洞）暂不扣减。 */
export function surfaceArea(document: ArchDocument, def: GeoObjectDef): number | undefined {
  if (def.kind !== 'planar-surface') return undefined
  const points = planarBoundaryPoints(document, def)
  if (points === undefined) return undefined
  return length(newellVector(points)) / 2
}

/**
 * 曲面的**控制点坐标**（不是生成后的曲面采样）。
 *
 * 返回形状按 kind 区分：
 * - `planar-surface`：外边界多边形的顶点（四边面就是 4 个角）；
 * - `extrude-surface` / `revolve-surface` / `sweep-surface`：`profile` 闭合曲线的
 *   顶点（扫掠**不含**路径：路径是生成参数，不是轮廓）；
 * - `loft-surface`：各截面闭合曲线的顶点（`Vec3[][]`）；
 * - `patch-surface`：各边界曲线的顶点（`Vec3[][]`）；
 * - `trimmed-surface` / `joined-surface`：来源几何由 `resolveSurfaceChain` 给出；
 * - 非曲面 / 引用缺失：`undefined`。
 *
 * 曲面是否需要中间段、网格与精确 B-rep 由内核（M3）决定，文档层只解析引用，
 * 因此这里不返回任何插值点。
 */
export function surfaceProfilePoints(
  document: ArchDocument,
  def: GeoObjectDef,
): Vec3[] | Vec3[][] | undefined {
  switch (def.kind) {
    case 'nurbs-surface':
      // 控制网面没有"轮廓曲线"：极点网格本身就是面板要显示的控制点。
      return def.poles.map((row) => [...row])
    case 'planar-surface':
      return planarBoundaryPoints(document, def)
    case 'extrude-surface':
    case 'revolve-surface':
    case 'sweep-surface': {
      const curve = findGeoObject(document, def.profile)
      return curve === undefined ? undefined : closedCurvePoints(document, curve)
    }
    case 'loft-surface': {
      const sections: Vec3[][] = []
      for (const id of def.sections) {
        const curve = findGeoObject(document, id)
        if (curve === undefined) return undefined
        const points = closedCurvePoints(document, curve)
        if (points === undefined) return undefined
        sections.push(points)
      }
      return sections
    }
    case 'patch-surface': {
      const boundaries: Vec3[][] = []
      for (const id of def.boundaries) {
        const curve = findGeoObject(document, id)
        if (curve === undefined) return undefined
        const points = wirePoints(document, curve)
        if (points === undefined) return undefined
        boundaries.push(points)
      }
      return boundaries
    }
    case 'trimmed-surface':
    case 'joined-surface':
    case 'offset-surface':
    case 'shell-surface':
    case 'polysurface':
    case 'brep':
    case 'point':
    case 'trimmed-curve':
    case 'offset-curve':
    case 'nurbs-curve':
    case 'mesh':
    case 'linear-dimension':
    case 'text':
    case 'leader':
    case 'level':
    case 'block-definition':
    case 'block-instance':
      return undefined
  }
}

/** 与内核 `GeoSurfaceSpec` **结构相同**的纯对象（kernel kind 用 planar/extrude/…）。 */
export type ResolvedGeoSurfaceSpec =
  | { kind: 'planar'; points: readonly Vec3[] }
  | { kind: 'extrude'; profile: readonly Vec3[]; vector: Vec3 }
  | {
      kind: 'revolve'
      profile: readonly Vec3[]
      axisOrigin: Vec3
      axisDirection: Vec3
      angle: number
    }
  | { kind: 'loft'; sections: readonly (readonly Vec3[])[] }
  | { kind: 'sweep'; profile: readonly Vec3[]; path: readonly Vec3[] }
  | { kind: 'patch'; boundaries: readonly (readonly Vec3[])[] }

type BaseSurfaceResolution =
  | { readonly ok: true; readonly spec: ResolvedGeoSurfaceSpec }
  | { readonly ok: false; readonly reason: string }

/** 闭合轮廓引用 → 顶点；缺失/开放/不可闭合时给出可操作原因。 */
function resolveClosedCurveRef(
  document: ArchDocument,
  id: GeoObjectId,
  label: string,
): { readonly ok: true; readonly points: Vec3[] } | { readonly ok: false; readonly reason: string } {
  const curve = findGeoObject(document, id)
  if (curve === undefined) {
    return { ok: false, reason: `${label} 引用的曲线 ${id} 在文档中不存在` }
  }
  const points = closedCurvePoints(document, curve)
  if (points === undefined) {
    return {
      ok: false,
      reason:
        `${label} 引用的 ${id} 是 ${curve.kind}，不能当闭合轮廓：` +
        '只接受闭合 nurbs-curve（primitive 为 circle/ellipse、polyline/spline 的 closed:true，' +
        '或首尾重合的自由 NURBS）',
    }
  }
  return { ok: true, points }
}

/** 路径/边界引用 → 顶点（开放曲线口径）。 */
function resolveWireCurveRef(
  document: ArchDocument,
  id: GeoObjectId,
  label: string,
): { readonly ok: true; readonly points: Vec3[] } | { readonly ok: false; readonly reason: string } {
  const curve = findGeoObject(document, id)
  if (curve === undefined) {
    return { ok: false, reason: `${label} 引用的曲线 ${id} 在文档中不存在` }
  }
  const points = wirePoints(document, curve)
  if (points === undefined) {
    return {
      ok: false,
      reason: `${label} 引用的 ${id} 是 ${curve.kind}，解析不出至少 2 个顶点`,
    }
  }
  return { ok: true, points }
}

/**
 * 六种基础曲面 → 内核 spec（不含 trimmed/joined 的历史包装）。
 *
 * 全部几何都从**曲线坐标**现算：改曲线后同一次查询立即得到新 spec，不需要存
 * B-rep、不需要刷新文档对象。失败时给中文、可操作的 reason（HTTP 422 直接透出）。
 */
function resolveBaseSurface(document: ArchDocument, def: GeoObjectDef): BaseSurfaceResolution {
  switch (def.kind) {
    case 'planar-surface': {
      if (def.boundaries.length !== 1) {
        return {
          ok: false,
          reason:
            `平面面 ${def.id} 有 ${def.boundaries.length} 条边界：内核 planar 只支持单条` +
            '闭合外边界；带洞面请用 trimmed-surface 表达（内核多边界支持后再放宽）',
        }
      }
      const boundaryId = def.boundaries[0]
      if (boundaryId === undefined) {
        return { ok: false, reason: `平面面 ${def.id} 没有边界曲线` }
      }
      const boundary = resolveClosedCurveRef(document, boundaryId, `平面面 ${def.id} 的边界`)
      if (!boundary.ok) return boundary
      return { ok: true, spec: { kind: 'planar', points: boundary.points } }
    }
    case 'extrude-surface': {
      const profile = resolveClosedCurveRef(document, def.profile, `拉伸面 ${def.id} 的轮廓`)
      if (!profile.ok) return profile
      return {
        ok: true,
        spec: { kind: 'extrude', profile: profile.points, vector: copyVec(def.vector) },
      }
    }
    case 'revolve-surface': {
      const profile = resolveClosedCurveRef(document, def.profile, `旋转面 ${def.id} 的轮廓`)
      if (!profile.ok) return profile
      return {
        ok: true,
        spec: {
          kind: 'revolve',
          profile: profile.points,
          axisOrigin: copyVec(def.axisOrigin),
          axisDirection: copyVec(def.axisDirection),
          angle: def.angle,
        },
      }
    }
    case 'loft-surface': {
      if (def.sections.length < 2) {
        return { ok: false, reason: `放样面 ${def.id} 至少需要 2 个截面（当前 ${def.sections.length} 个）` }
      }
      const sections: Vec3[][] = []
      let expected: number | undefined
      for (let index = 0; index < def.sections.length; index += 1) {
        const sectionId = def.sections[index]
        if (sectionId === undefined) {
          return { ok: false, reason: `放样面 ${def.id} 的第 ${index} 个截面不是曲线 id` }
        }
        const section = resolveClosedCurveRef(document, sectionId, `放样面 ${def.id} 的截面 [${index}]`)
        if (!section.ok) return section
        if (expected === undefined) expected = section.points.length
        else if (section.points.length !== expected) {
          return {
            ok: false,
            reason:
              `放样面 ${def.id} 各截面顶点数必须一致（第 0 个截面 ${expected} 个，` +
              `第 ${index} 个截面 ${section.points.length} 个）：内核 loft 按序号一一对应`,
          }
        }
        sections.push(section.points)
      }
      return { ok: true, spec: { kind: 'loft', sections } }
    }
    case 'sweep-surface': {
      const profile = resolveClosedCurveRef(document, def.profile, `扫掠面 ${def.id} 的轮廓`)
      if (!profile.ok) return profile
      const rail = resolveWireCurveRef(document, def.rail, `扫掠面 ${def.id} 的路径`)
      if (!rail.ok) return rail
      return {
        ok: true,
        spec: { kind: 'sweep', profile: profile.points, path: rail.points },
      }
    }
    case 'patch-surface': {
      if (def.boundaries.length < 2 || def.boundaries.length > 4) {
        return {
          ok: false,
          reason:
            `patch 面 ${def.id} 需要 2–4 条边界曲线（当前 ${def.boundaries.length} 条）；` +
            '2 条建直纹面，3–4 条建填充面',
        }
      }
      const boundaries: Vec3[][] = []
      for (let index = 0; index < def.boundaries.length; index += 1) {
        const boundaryId = def.boundaries[index]
        if (boundaryId === undefined) {
          return { ok: false, reason: `patch 面 ${def.id} 的第 ${index} 条边界不是曲线 id` }
        }
        const boundary = resolveWireCurveRef(
          document,
          boundaryId,
          `patch 面 ${def.id} 的边界 [${index}]`,
        )
        if (!boundary.ok) return boundary
        boundaries.push(boundary.points)
      }
      return { ok: true, spec: { kind: 'patch', boundaries } }
    }
    case 'trimmed-surface':
    case 'joined-surface':
    case 'offset-surface':
    case 'shell-surface':
      return {
        ok: false,
        reason: `曲面 ${def.id}（${def.kind}）没有单一内核 spec，请用 resolveSurfaceChain 取来源链`,
      }
    case 'nurbs-surface':
      return {
        ok: false,
        reason:
          `NURBS 曲面 ${def.id}（nurbs-surface）的控制网由 native sidecar 重建，` +
          'wasm 曲面内核没有 B 样条构造入口；请用 resolveSurfaceChain 取 control-net 步骤',
      }
    case 'polysurface':
      return {
        ok: false,
        reason:
          `多重曲面 ${def.id}（polysurface）是已持久化的多面 B-rep：` +
          '显示用文档里的 mesh，精确几何用 brep（codec + dataBase64）还原，不走曲面重建链',
      }
    default:
      return { ok: false, reason: `对象 ${def.id} 是 ${def.kind}，不是曲面` }
  }
}

/**
 * 文档曲面 → 内核 `GeoSurfaceSpec` 形状的解析结果，供 HTTP 与 UI 直接映射。
 *
 * `bio-geo` 不能 import `bio-solid`（依赖方向是 solid → geo），所以这里定义一份
 * 结构等价类型而不是复用内核类型；两边字段一旦分叉，HTTP 映射测试会先报出来。
 * 返回的数组与元组直接引用文档里的只读数据，调用方需要可写副本时自行复制。
 *
 * 只解析六种基础曲面；`trimmed-surface` / `joined-surface` 需要完整来源链，
 * 用 `resolveSurfaceChain`。失败原因（缺曲线/开放轮廓/截面点数不一致）通过
 * `resolveSurfaceChain` 或 HTTP 的 422 message 给出，这里只返回 undefined。
 */
export function resolveSurfaceGeometry(
  document: ArchDocument,
  def: GeoObjectDef,
): ResolvedGeoSurfaceSpec | undefined {
  const resolved = resolveBaseSurface(document, def)
  return resolved.ok ? resolved.spec : undefined
}

/** 文档级 NURBS 曲面的控制网（与内核 `GeoSplineSurfaceSpec` 同字段口径）。 */
export interface ResolvedGeoNurbsSurface {
  readonly kind: 'nurbs'
  readonly degreeU: number
  readonly degreeV: number
  /** `poles[u][v]`。 */
  readonly poles: readonly (readonly Vec3[])[]
  readonly weights?: readonly (readonly number[])[]
  readonly knotsU: readonly number[]
  readonly multiplicitiesU: readonly number[]
  readonly knotsV: readonly number[]
  readonly multiplicitiesV: readonly number[]
  readonly closedU: boolean
  readonly closedV: boolean
}

/** 来源链的一步：内核可执行的基础曲面 / B-Rep 底 / 曲线修剪 / 曲面缝合。 */
export type GeoSurfaceChainStep =
  | { type: 'surface'; spec: ResolvedGeoSurfaceSpec }
  /**
   * 控制网面（P293）：文档级 `nurbs-surface` 的执行面。
   *
   * wasm 曲面内核只有解析构造（planar/extrude/…），没有 B 样条构造入口；该步骤
   * 由客户端送到 **native sidecar** 的 `createBsplineSurface`（clamped 均匀节点，
   * 与文档 knots/mults 一致），再 `rebuildFace` 得到未修剪面。链上出现它时，
   * trim/sew/offset/shell 都不能继续重放（那些步骤走 wasm B-rep 内核）。
   */
  | { type: 'control-net'; surface: ResolvedGeoNurbsSurface }
  /**
   * 以已持久化的多重曲面 B-Rep 快照作链底（P266）。
   *
   * 多重曲面没有可重放的曲面链，几何真值就是 `brep`；把它当成一种底步骤后，
   * S4 的 `offset-surface` / `shell-surface`（以及显示链）可以直接作用在多面
   * B-Rep 上，不需要另立一套"多重曲面偏移"文档对象。
   *
   * `codec` 原样透传：内核在还原前会判它是不是本后端写的，不匹配就 422。
   */
  | {
      type: 'brep'
      codec: GeoPolySurfaceBrepCodec
      dataBase64: string
    }
  | {
      type: 'trim'
      keep: GeoTrimKeep
      cutters: readonly {
        readonly objectId: GeoObjectId
        /** 闭合边界多边形（内核按曲线修剪暂未接线时的可靠几何）。 */
        readonly points: readonly Vec3[]
        /** 能解出内核曲线链时一并给出；polyline/line 没有精确内核曲线，省略。 */
        readonly steps?: readonly GeoCurveChainStep[]
      }[]
    }
  | { type: 'sew'; sourceCount: number }
  | { type: 'offset'; distance: number }
  | { type: 'shell'; thickness: number }
  | { type: 'flip' }

export type GeoSurfaceChainResolution =
  | {
      readonly ok: true
      readonly steps: readonly GeoSurfaceChainStep[]
      /** 由引用推导的来源 id（曲线的/曲面的），供历史、删除保护与重建使用。 */
      readonly sourceIds: readonly GeoObjectId[]
      readonly options?: GeoSurfaceOptions
    }
  | { readonly ok: false; readonly reason: string }

/** 曲面引用的来源 id（顺序固定：先来源曲面/路径，再轮廓/边界）。 */
export function surfaceSourceIds(def: GeoObjectDef): GeoObjectId[] {
  return refsOf(def)
}

/**
 * 曲面 → **完整重建链**：基础 spec 在前，`trim` / `sew` 步骤按从内到外的顺序。
 *
 * 这是"不存 B-rep、改曲线即改曲面"的执行面：
 * - 基础六种曲面只有一步 `surface`；
 * - `trimmed-surface` = 来源曲面的链 + 一个 `trim` 步骤（cutter 曲线各自的
 *   `resolveCurveChain` 步骤一起给出，客户端可先建 cutter 曲线）；
 * - `joined-surface` = 各来源曲面的链 + 一个 `sew` 步骤。
 *
 * `options` 原样带回（仅基础曲面有）；文档层不解释选项，内核按已知键读取。
 * 失败（引用缺失/轮廓不闭合/截面点数不一致/来源成环）返回可操作 reason。
 */
export function resolveSurfaceChain(
  document: ArchDocument,
  id: GeoObjectId,
): GeoSurfaceChainResolution {
  return resolveSurfaceChainAt(document, id, new Set(), 0)
}

const SURFACE_CHAIN_MAX_DEPTH = 32

/**
 * 链上是否含控制网面。WASM B-rep 链（trim/sew/offset/shell）接不住它——
 * 明确拒绝比让内核报"未知步骤"更像人话。
 */
function controlNetInSteps(steps: readonly GeoSurfaceChainStep[]): boolean {
  return steps.some((step) => step.type === 'control-net')
}

/** 组合步骤（修剪/缝合/偏移/壳）遇到控制网面时的统一原因。 */
function controlNetChainReason(id: GeoObjectId, step: 'trimmed-surface' | 'joined-surface' | 'offset-surface' | 'shell-surface'): string {
  const action =
    step === 'trimmed-surface'
      ? '修剪'
      : step === 'joined-surface'
        ? '缝合'
        : step === 'offset-surface'
          ? '偏移'
          : '加厚'
  return (
    `${step} ${id} 的来源链含 NURBS 控制网面（nurbs-surface）：` +
    `WASM B-rep 重建链不能${action}控制网面（它是 native sidecar 的 B 样条面）。` +
    '请改用参数曲面，或先用内核把控制网面转成多重曲面（本次未做）。'
  )
}

function resolveSurfaceChainAt(
  document: ArchDocument,
  id: GeoObjectId,
  visiting: Set<GeoObjectId>,
  depth: number,
): GeoSurfaceChainResolution {
  if (depth > SURFACE_CHAIN_MAX_DEPTH) {
    return { ok: false, reason: `曲面来源链超过 ${SURFACE_CHAIN_MAX_DEPTH} 层，疑似成环或文档损坏` }
  }
  if (visiting.has(id)) {
    return { ok: false, reason: `曲面来源链成环：${[...visiting, id].join(' → ')}；trimmed/joined 只能引用更内层的曲面` }
  }
  const object = findGeoObject(document, id)
  if (object === undefined) {
    return { ok: false, reason: `曲面 ${id} 在文档中不存在` }
  }
  if (!isSurfaceKind(object.kind)) {
    return { ok: false, reason: `对象 ${id} 是 ${object.kind}，不是曲面` }
  }
  const sourceIds = surfaceSourceIds(object)

  if (object.kind === 'nurbs-surface') {
    // 控制网面是自包含的链底：没有来源曲线，"重建"就是把极点/权/次数交给
    // native sidecar。knots/mults 一并给出，客户端可复核节点与 native 生成的一致。
    const controlNet: ResolvedGeoNurbsSurface = {
      kind: 'nurbs',
      degreeU: object.degreeU,
      degreeV: object.degreeV,
      poles: object.poles.map((row) => [...row]),
      ...(object.weights === undefined
        ? {}
        : { weights: object.weights.map((row) => [...row]) }),
      knotsU: [...object.knotsU],
      multiplicitiesU: [...object.multiplicitiesU],
      knotsV: [...object.knotsV],
      multiplicitiesV: [...object.multiplicitiesV],
      closedU: object.closedU,
      closedV: object.closedV,
    }
    return { ok: true, steps: [{ type: 'control-net', surface: controlNet }], sourceIds }
  }

  if (object.kind === 'polysurface') {
    // P266：多重曲面的链底就是它自己的 B-Rep 快照。这样 S4 的偏移/壳与显示链
    // 能直接作用在多面 B-Rep 上（`brep` 步骤），而不必为"多重曲面偏移"再立
    // 一个文档对象；`sources` 仍然只是历史，不参与几何重算。
    return {
      ok: true,
      steps: [
        {
          type: 'brep',
          codec: object.brep.codec,
          dataBase64: object.brep.dataBase64,
        },
      ],
      sourceIds,
    }
  }

  if (object.kind === 'trimmed-surface') {
    const next = new Set(visiting)
    next.add(id)
    const source = resolveSurfaceChainAt(document, object.source, next, depth + 1)
    if (!source.ok) {
      return {
        ok: false,
        reason: `修剪面 ${id} 的来源 ${object.source} 无法解析：${source.reason}`,
      }
    }
    if (controlNetInSteps(source.steps)) {
      return { ok: false, reason: controlNetChainReason(id, 'trimmed-surface') }
    }
    const cutters: {
      readonly objectId: GeoObjectId
      readonly points: readonly Vec3[]
      readonly steps?: readonly GeoCurveChainStep[]
    }[] = []
    for (const cutterId of object.cutters) {
      const cutter = findGeoObject(document, cutterId)
      if (cutter === undefined) {
        return { ok: false, reason: `修剪面 ${id} 的边界曲线 ${cutterId} 在文档中不存在` }
      }
      const points = closedCurvePoints(document, cutter)
      if (points === undefined) {
        return {
          ok: false,
          reason: `修剪面 ${id} 的边界 ${cutterId}（${cutter.kind}）不是闭合曲线，无法确定修剪区域`,
        }
      }
      // polyline/line 没有精确内核曲线：trim 的内核实现只吃闭合多边形，曲线链可选。
      const chain = resolveCurveChain(document, cutterId)
      cutters.push(
        chain.ok
          ? { objectId: cutterId, points, steps: chain.steps }
          : { objectId: cutterId, points },
      )
    }
    return {
      ok: true,
      steps: [...source.steps, { type: 'trim', keep: object.keep, cutters }],
      sourceIds,
    }
  }

  if (object.kind === 'joined-surface') {
    const next = new Set(visiting)
    next.add(id)
    const steps: GeoSurfaceChainStep[] = []
    for (const sourceId of object.sources) {
      const source = resolveSurfaceChainAt(document, sourceId, next, depth + 1)
      if (!source.ok) {
        return {
          ok: false,
          reason: `缝合面 ${id} 的来源 ${sourceId} 无法解析：${source.reason}`,
        }
      }
      if (controlNetInSteps(source.steps)) {
        return { ok: false, reason: controlNetChainReason(id, 'joined-surface') }
      }
      steps.push(...source.steps)
    }
    steps.push({ type: 'sew', sourceCount: object.sources.length })
    return { ok: true, steps, sourceIds }
  }

  if (object.kind === 'offset-surface' || object.kind === 'shell-surface') {
    const next = new Set(visiting)
    next.add(id)
    const source = resolveSurfaceChainAt(document, object.source, next, depth + 1)
    if (!source.ok) {
      return {
        ok: false,
        reason: `${object.kind} ${id} 的来源 ${object.source} 无法解析：${source.reason}`,
      }
    }
    if (controlNetInSteps(source.steps)) {
      return {
        ok: false,
        reason: controlNetChainReason(id, object.kind),
      }
    }
    const steps: GeoSurfaceChainStep[] = [...source.steps]
    steps.push(
      object.kind === 'offset-surface'
        ? { type: 'offset', distance: object.distance }
        : { type: 'shell', thickness: object.thickness },
    )
    if (object.options?.['flipped'] === true) steps.push({ type: 'flip' })
    return { ok: true, steps, sourceIds }
  }

  const base = resolveBaseSurface(document, object)
  if (!base.ok) return base
  const steps: GeoSurfaceChainStep[] = [{ type: 'surface', spec: base.spec }]
  // 方向翻转是**表示层**选项：不改坐标/面积，只在链尾加一个 flip 步骤。
  // 这样平面面（历史上没有 options）也能通过一次 update 记录翻转，一条 undo。
  if ('options' in object && object.options?.['flipped'] === true) steps.push({ type: 'flip' })
  const result: {
    ok: true
    steps: GeoSurfaceChainStep[]
    sourceIds: GeoObjectId[]
    options?: GeoSurfaceOptions
  } = { ok: true, steps, sourceIds }
  if ('options' in object && object.options !== undefined) result.options = object.options
  return result
}

/**
 * 与内核 `GeoNurbsCurveSpec` **结构相同**的坐标化曲线。
 *
 * v6 文档曲线是类型化的，但内核（R2 阶段）仍只吃 NURBS spec：查询层把
 * line/arc/ellipse/polyline 用 `curveShapeToNurbs` 精确转成 NURBS 再下发；
 * R3 接 geom-rs 类型化曲线后，这一步只保留给兼容层。`polycurve` 暂不能转成
 * 单条 NURBS（需要升次拼接，R3 的 join 算子做），显式返回 undefined。
 */
export type GeoCurveBaseSpec = {
  kind: 'nurbs'
  degree: number
  poles: readonly Vec3[]
  weights?: readonly number[]
  knots: readonly number[]
  multiplicities: readonly number[]
  periodic: boolean
}

/**
 * 曲线链的一步：base（坐标化曲线 spec）→ 由内到外的 trim / offset。
 *
 * UI 拿这条链依次调内核：先 `createGeoCurve(spec)`，再对返回的 curveId 按顺序
 * 调 `trimGeoCurve` / `offsetGeoCurve`。文档层不执行内核操作，只给出可执行序列。
 */
export type GeoCurveChainStep =
  | { type: 'base'; spec: GeoCurveBaseSpec }
  /**
   * polycurve 的“base”是**逐段**给出的（R3）：每段是一条精确 NURBS spec，
   * 段在总参数域里的区间 `segmentDomains` 与文档 `GeoPolyCurveShape` 同口径。
   *
   * 为什么不在文档层把多段合成一条 NURBS：那需要升次 + 结点拼接（join 算子），
   * 属内核职责；文档层给出可执行的逐段序列，消费方按序建段后交给内核 join。
   */
  | {
      type: 'base-polycurve'
      segments: readonly GeoCurveBaseSpec[]
      segmentDomains: readonly (readonly [number, number])[]
      continuity: 'g0' | 'g1'
      closed: boolean
    }
  | { type: 'trim'; start: number; end: number }
  | { type: 'offset'; distance: number }

export type GeoCurveChainResolution =
  | { ok: true; steps: GeoCurveChainStep[] }
  | { ok: false; reason: string }

/**
 * 从文档对象向上回溯到 base，把 trim/offset 按**从内到外**排成 steps。
 *
 * 例：`offset(trim(circle))` → `[base circle, trim, offset]`。
 *
 * 失败（ok:false）的情形都给中文、可操作的 reason：
 * - 链上不是 nurbs/trimmed/offset：不是可内核化的曲线；
 * - 引用缺失 / 链成环：文档已损坏（校验器会先报 `geo-ref-missing`，这里兜底）；
 * - base 的坐标/参数不完整：解析不出 curve spec。
 */
export function resolveCurveChain(
  document: ArchDocument,
  id: GeoObjectId,
): GeoCurveChainResolution {
  const modifiers: GeoCurveChainStep[] = []
  const visited: GeoObjectId[] = []
  const seen = new Set<GeoObjectId>()
  let current: GeoObjectId = id

  while (true) {
    if (seen.has(current)) {
      return {
        ok: false,
        reason:
          `曲线来源链成环：${[...visited, current].join(' → ')}；` +
          'trimmed/offset 只能引用更内层的曲线',
      }
    }
    seen.add(current)
    visited.push(current)

    const object = findGeoObject(document, current)
    if (object === undefined) {
      return { ok: false, reason: `曲线 ${current} 在文档中不存在，无法生成 curve spec` }
    }
    if (object.kind === 'trimmed-curve') {
      modifiers.push({ type: 'trim', start: object.start, end: object.end })
      current = object.source
      continue
    }
    if (object.kind === 'offset-curve') {
      modifiers.push({ type: 'offset', distance: object.distance })
      current = object.source
      continue
    }

    if (object.kind === 'polycurve') {
      return resolvePolyCurveChain(object, modifiers)
    }
    const spec = baseCurveSpec(document, object)
    if (spec === undefined) {
      return {
        ok: false,
        reason:
          `曲线 ${object.id} 是 ${object.kind}，无法解析成内核曲线 spec；` +
          'base 必须是类型化曲线或 nurbs-curve',
      }
    }
    // modifiers 是“从外到内”收集的，反转后才是内核要的执行顺序。
    return { ok: true, steps: [{ type: 'base', spec }, ...modifiers.reverse()] }
  }
}

/**
 * polycurve 作为 trim/offset 的 base（R3，逐段）。
 *
 * - **trim**：允许。返回 `base-polycurve`（各段精确 spec + 段域），消费方按
 *   `[0,1]` 归一化参数在这条复合曲线上取段、再调 trim；
 * - **offset**：明确拒绝并给改法——内核 offset 只对圆/弧/椭圆成立，复合曲线
 *   整体偏移会产生段间缺口/自交，逐段偏移才是可执行语义；这里不伪造“整体
 *   偏移”的链。
 *
 * 失败原因都带对象 id 与改法，调用方可以直接显示。
 */
function resolvePolyCurveChain(
  object: GeoObjectDef,
  modifiers: readonly GeoCurveChainStep[],
): GeoCurveChainResolution {
  if (object.kind !== 'polycurve') {
    return { ok: false, reason: `对象 ${object.id} 不是 polycurve` }
  }
  const offset = modifiers.find((step) => step.type === 'offset')
  if (offset !== undefined) {
    return {
      ok: false,
      reason:
        `polycurve ${object.id} 不能作为 offset 的 base：内核偏移只对圆/弧/椭圆成立，` +
        '多段复合曲线整体偏移会产生段间缺口/自交。请把 polycurve 炸开成段后逐段偏移' +
        '（每段再各自走 offset 链），或改用单段圆弧/椭圆。',
    }
  }
  if (object.segments.length === 0) {
    return { ok: false, reason: `polycurve ${object.id} 没有段，无法作为 trim 的 base` }
  }
  const segments: GeoCurveBaseSpec[] = []
  const segmentDomains: [number, number][] = []
  let cursor = 0
  for (let index = 0; index < object.segments.length; index += 1) {
    const segment = object.segments[index]
    if (segment === undefined) {
      return { ok: false, reason: `polycurve ${object.id} 的第 ${index} 段缺失` }
    }
    if (segment.kind === 'polycurve') {
      return {
        ok: false,
        reason:
          `polycurve ${object.id} 的第 ${index} 段又是 polycurve：文档不允许嵌套复合曲线，` +
          '请先用 join/展开把它摊平成单层。',
      }
    }
    const spec = baseCurveSpecOfShape(segment)
    if (spec === undefined) {
      return {
        ok: false,
        reason:
          `polycurve ${object.id} 的第 ${index} 段（${segment.kind}）无法转成 NURBS spec；` +
          '请检查该段的角度/半径/控制点是否完整。',
      }
    }
    segments.push(spec)
    const explicit = object.segmentDomains?.[index]
    if (explicit !== undefined) {
      if (!(explicit[1] > explicit[0])) {
        return {
          ok: false,
          reason: `polycurve ${object.id} 的第 ${index} 段参数域 [${explicit[0]}, ${explicit[1]}] 非法`,
        }
      }
      segmentDomains.push([explicit[0], explicit[1]])
      cursor = explicit[1]
    } else {
      const length = polygonLengthOfSpec(spec)
      if (length === undefined) {
        return {
          ok: false,
          reason: `polycurve ${object.id} 的第 ${index} 段没有可用参数域，无法确定复合参数化`,
        }
      }
      segmentDomains.push([cursor, cursor + length])
      cursor += length
    }
  }
  const steps: GeoCurveChainStep[] = [
    {
      type: 'base-polycurve',
      segments,
      segmentDomains,
      continuity: object.continuity,
      closed: object.closed,
    },
    ...[...modifiers].reverse(),
  ]
  return { ok: true, steps }
}

/** 段几何（非 polycurve）→ 内核 NURBS spec。 */
function baseCurveSpecOfShape(shape: GeoCurveShape): GeoCurveBaseSpec | undefined {
  const nurbs = curveShapeToNurbs(shape)
  if (nurbs === undefined) return undefined
  const base: GeoCurveBaseSpec = {
    kind: 'nurbs',
    degree: nurbs.degree,
    poles: nurbs.controlPoints.map(copyVec),
    knots: [...nurbs.knots],
    multiplicities: [...nurbs.multiplicities],
    periodic: nurbs.periodic,
  }
  return nurbs.weights === undefined ? base : { ...base, weights: [...nurbs.weights] }
}

/**
 * spec 的自然参数域长度（首末 distinct 结点之差）；结点非法时 undefined。
 *
 * `GeoCurveBaseSpec.knots` 是 distinct 结点（与内核 `Geom_BSplineCurve_1`
 * 同口径，重数在 `multiplicities`），所以参数域 = `[knots[0], knots[last]]`。
 */
function polygonLengthOfSpec(spec: GeoCurveBaseSpec): number | undefined {
  const start = spec.knots[0]
  const end = spec.knots[spec.knots.length - 1]
  if (start === undefined || end === undefined) return undefined
  const span = end - start
  return Number.isFinite(span) && span > 0 ? span : undefined
}

/** base 曲线 → 内核 spec；类型化曲线先精确转 NURBS，自由 NURBS 原样。 */
function baseCurveSpec(
  _document: ArchDocument,
  def: GeoObjectDef,
): GeoCurveBaseSpec | undefined {
  let nurbs
  switch (def.kind) {
    case 'nurbs-curve':
    case 'line':
    case 'arc':
    case 'ellipse':
    case 'polyline':
      nurbs = curveShapeToNurbs(def)
      break
    default:
      return undefined
  }
  if (nurbs === undefined) return undefined
  const base: GeoCurveBaseSpec = {
    kind: 'nurbs',
    degree: nurbs.degree,
    poles: nurbs.controlPoints.map(copyVec),
    knots: [...nurbs.knots],
    multiplicities: [...nurbs.multiplicities],
    periodic: nurbs.periodic,
  }
  // weights 的“有无”就是有理/非有理，不能补成空数组或全 1 数组。
  return nurbs.weights === undefined ? base : { ...base, weights: [...nurbs.weights] }
}

/** 按引用顺序解析点坐标；任一引用缺失就整体返回 undefined（不返回半份几何）。 */
function resolveRefs(
  document: ArchDocument,
  refs: readonly GeoObjectId[],
): Vec3[] | undefined {
  const points: Vec3[] = []
  for (const ref of refs) {
    const point = resolvePoint(document, ref)
    if (point === undefined) return undefined
    points.push(point)
  }
  return points
}

/**
 * 曲面（含 trimmed/joined 的来源链）实际依赖的全部曲线。
 *
 * 删除保护已经由 `refsOf` 覆盖直接引用；这里给包围盒/取景用：修剪面的
 * 来源是另一种曲面，必须继续往内走才能看到它的轮廓曲线。环由 `seen` 兜底
 * （合法文档校验器已拒环），深度上限防手改坏文档。
 */
function surfaceCurveDefs(
  document: ArchDocument,
  def: GeoObjectDef,
  seen: Set<GeoObjectId>,
  depth: number,
): GeoObjectDef[] {
  if (depth > SURFACE_CHAIN_MAX_DEPTH) return []
  const curves: GeoObjectDef[] = []
  for (const ref of refsOf(def)) {
    if (seen.has(ref)) continue
    seen.add(ref)
    const object = findGeoObject(document, ref)
    if (object === undefined) continue
    if (isSurfaceKind(object.kind)) {
      curves.push(...surfaceCurveDefs(document, object, seen, depth + 1))
      continue
    }
    if (object.kind === 'point' || object.kind === 'mesh' || isAnnotationKind(object.kind)) {
      continue
    }
    curves.push(object)
  }
  return curves
}

/** 包围盒累加器：抽出来是为了让“单对象包围盒”与“整份文档包围盒”共用同一口径。 */
interface BoundsAccumulator {
  readonly include: (point: Vec3) => void
  readonly found: () => boolean
  readonly result: () => { min: Vec3; max: Vec3 } | undefined
}

function createBoundsAccumulator(): BoundsAccumulator {
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  let found = false
  const include = (point: Vec3): void => {
    found = true
    if (point[0] < minX) minX = point[0]
    if (point[1] < minY) minY = point[1]
    if (point[2] < minZ) minZ = point[2]
    if (point[0] > maxX) maxX = point[0]
    if (point[1] > maxY) maxY = point[1]
    if (point[2] > maxZ) maxZ = point[2]
  }
  return {
    include,
    found: () => found,
    result: () => (found ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : undefined),
  }
}

/** 把单个对象贡献的坐标点喂给累加器；块定义不贡献（它不是模型空间实体）。 */
function includeObjectBounds(
  document: ArchDocument,
  object: GeoObjectDef,
  include: (point: Vec3) => void,
): void {
  if (object.kind === 'point') {
    include(object.point)
    return
  }
  if (object.kind === 'mesh') {
    /*
     * 网格纳入**全部顶点**（不抽样）：16 MB 上限下最多约 133 万顶点，一次线性
     * 扫描即可；抽样会让“缩放到全部内容”漏掉极值顶点，而网格顶点本来就是
     * 离散几何的唯一真值。精确网格包围盒以内核返回的 `bounds` 为准，这里只
     * 是文档层的取景范围。
     */
    const { positions } = decodeMeshDef(object)
    for (let index = 0; index + 2 < positions.length; index += 3) {
      const x = positions[index]
      const y = positions[index + 1]
      const z = positions[index + 2]
      if (x === undefined || y === undefined || z === undefined) continue
      include([x, y, z])
    }
    return
  }
  if (object.kind === 'polysurface') {
    // 多重曲面的精确 B-Rep 包围盒已随文档保存：直接用，别再按来源曲线近似
    // （BRep 可能已被捕获后来源删除）。
    include(object.bounds.min)
    include(object.bounds.max)
    return
  }
  if (object.kind === 'brep') {
    // 中性 B-Rep 的 bounds 是导入时算好的保守包围盒（顶点 + 控制点），
    // 取景/框选直接用它，不遍历可能上万的 NURBS 控制点。
    include(object.bounds.min)
    include(object.bounds.max)
    return
  }
  if (object.kind === 'nurbs-surface') {
    // 控制网面的取景范围是极点网格的凸包上界（B 样条曲面落在控制网凸包内）。
    for (const row of object.poles) {
      for (const pole of row) include(pole)
    }
    return
  }
  if (isSurfaceKind(object.kind)) {
    // 曲面纳入其**依赖曲线**的采样点：拉伸终点、旋转/扫掠/放样生成的中间段都是
    // 内核几何，文档层不采样。这里是“取景范围”，不是精确 B-rep 包围盒——
    // 精确值来自 M3 内核返回的 bounds。trimmed/joined 会递归到来源曲面的曲线。
    for (const curve of surfaceCurveDefs(document, object, new Set(), 0)) {
      for (const point of sampleCurve(document, curve)) include(point)
      // 闭合曲线只在采样点里含端点；圆/椭圆采样已覆盖，样条/折线也覆盖。
    }
    return
  }
  if (isAnnotationKind(object.kind)) {
    /*
     * 注释纳入其**引用点**：尺寸端点、文字/标高锚点、引线折线顶点。注释的
     * 文字轮廓与箭头是客户端绘制结果，不属于文档几何；这里保证“缩放到全部
     * 内容”能看到注释锚点，且移动被引用点后包围盒自动跟随。
     */
    for (const ref of refsOf(object)) {
      const point = resolvePoint(document, ref)
      if (point !== undefined) include(point)
    }
    return
  }
  if (object.kind === 'block-definition') {
    // 定义是局部坐标的模板，没有“放在模型空间”的位置：不算进文档包围盒。
    return
  }
  if (object.kind === 'block-instance') {
    // 实例的包围盒是定义局部 AABB 变换后的结果；旋转时是保守上界（见
    // `blockInstanceBounds`）。把 AABB 的两个角点喂进去即可让外层的 AABB 扩到它。
    const bounds = blockInstanceBounds(document, object)
    if (bounds !== undefined) {
      include(bounds.min)
      include(bounds.max)
    }
    return
  }
  for (const point of sampleCurve(document, object)) include(point)
}

function boundsOfObjects(
  document: ArchDocument,
  includeObject: (object: GeoObjectDef) => boolean,
): { min: Vec3; max: Vec3 } | undefined {
  const accumulator = createBoundsAccumulator()
  for (const object of document.objects) {
    if (!includeObject(object)) continue
    includeObjectBounds(document, object, accumulator.include)
  }
  return accumulator.result()
}

/**
 * 文档包围盒：**全部对象**（含隐藏/锁定图层），点 + 全部曲线。
 * 曲线用 `sampleCurve` 的顶点（圆/弧/椭圆/样条的极值不在引用点上，只看点会漏）。
 * trimmed/offset 按源链采样近似（切段/沿法向平移），链式曲线的精确长度与包围盒
 * 以内核执行结果为准；这里只是取景范围。
 * 曲面纳入其**依赖曲线**的采样点（轮廓/截面/边界/路径，trimmed/joined 递归到
 * 来源曲面），不含拉伸终点与生成曲面的中间段；
 * 注释（P216）纳入尺寸端点、文字/标高锚点与引线折线顶点；文字轮廓/箭头是渲染
 * 结果，不参与文档包围盒。
 * 精确曲面包围盒以 M3 内核的 `bounds` 为准。
 *
 * 保持“全部对象”的语义：保存、导出、缩放到全部内容都不能因为图层隐藏而漏掉
 * 数据；视口的“缩放到可见”用 `visibleDocumentBounds`。
 */
export function documentBounds(
  document: ArchDocument,
): { min: Vec3; max: Vec3 } | undefined {
  return boundsOfObjects(document, () => true)
}

/** 只统计 ByLayer 可见对象（含对象级 `visible:false` 的排除），供视口缩放/取景用。 */
export function visibleDocumentBounds(
  document: ArchDocument,
): { min: Vec3; max: Vec3 } | undefined {
  return boundsOfObjects(document, (object) => isObjectVisible(document, object))
}

// ---------------------------------------------------------------------------
// 块定义 / 块实例（P237/B1）：相似变换、包围盒、展开（炸开）。
//
// 口径固定为 p_world = insert + Rz(rotation) · (scale ⊙ p_local)：旋转只绕世界
// Z 轴、过插入点；缩放为正。文档层只做这一种相似变换——比它更一般的仿射变换
// 会把圆变成椭圆、把弧变成另一条弧，而文档层没有“精确重映射”的实现，宁可
// 显式不支持也不产出错误几何。
// ---------------------------------------------------------------------------

/** 块实例的相似变换（已补缺省值）。 */
export interface BlockTransform {
  /** 局部三轴缩放（每个分量 > 0）。 */
  readonly scale: Vec3
  /** 绕世界 Z 轴的旋转（弧度）。 */
  readonly rotation: number
  /** 插入点（世界坐标，m）。 */
  readonly insert: Vec3
}

/** 块实例 → 变换；`rotation` 缺省 0、`scale` 缺省 [1,1,1]。 */
export function blockInstanceTransform(instance: GeoBlockInstanceDef): BlockTransform {
  return {
    scale: instance.scale === undefined ? copyVec(GEO_BLOCK_DEFAULT_SCALE) : copyVec(instance.scale),
    rotation: instance.rotation ?? 0,
    insert: copyVec(instance.insert),
  }
}

/** 缩放是否等比；等比时返回缩放系数，否则 undefined。 */
function uniformBlockScale(transform: BlockTransform): number | undefined {
  const [sx, sy, sz] = transform.scale
  const max = Math.max(sx, sy, sz)
  if (!(max > 0)) return undefined
  const min = Math.min(sx, sy, sz)
  return max - min <= max * BLOCK_SCALE_EPSILON ? max : undefined
}

/** 局部点 → 世界点（缩放 → 绕 Z 旋转 → 平移）。 */
export function transformBlockPoint(transform: BlockTransform, point: Vec3): Vec3 {
  const scaledX = transform.scale[0] * point[0]
  const scaledY = transform.scale[1] * point[1]
  const scaledZ = transform.scale[2] * point[2]
  const cos = Math.cos(transform.rotation)
  const sin = Math.sin(transform.rotation)
  return [
    transform.insert[0] + cos * scaledX - sin * scaledY,
    transform.insert[1] + sin * scaledX + cos * scaledY,
    transform.insert[2] + scaledZ,
  ]
}

/** 方向/向量 → 世界方向（不做平移）：缩放后再旋转。 */
export function transformBlockVector(transform: BlockTransform, vector: Vec3): Vec3 {
  const scaledX = transform.scale[0] * vector[0]
  const scaledY = transform.scale[1] * vector[1]
  const scaledZ = transform.scale[2] * vector[2]
  const cos = Math.cos(transform.rotation)
  const sin = Math.sin(transform.rotation)
  return [cos * scaledX - sin * scaledY, sin * scaledX + cos * scaledY, scaledZ]
}

/**
 * 组合变换 outer ∘ inner（先 inner 再 outer）。
 *
 * **只在外层缩放等比时精确**：非等比外层与内层旋转不对易，组合结果不是
 * `insert/rotation/scale` 形式。炸开在进入递归前已要求路径上每个实例都等比，
 * 所以这里不会踩到该前提之外的情况；包围盒则用“递归变换 AABB”而不是组合
 * 变换，避免依赖这条限制。
 */
export function composeBlockTransforms(
  outer: BlockTransform,
  inner: BlockTransform,
): BlockTransform {
  return {
    scale: [
      outer.scale[0] * inner.scale[0],
      outer.scale[1] * inner.scale[1],
      outer.scale[2] * inner.scale[2],
    ],
    rotation: outer.rotation + inner.rotation,
    insert: transformBlockPoint(outer, inner.insert),
  }
}

/** 按 id 找块定义；不是定义（或不存在）返回 undefined。 */
export function blockDefinitionOf(
  document: ArchDocument,
  definitionId: GeoObjectId,
): GeoBlockDefinitionDef | undefined {
  const object = findGeoObject(document, definitionId)
  return object !== undefined && object.kind === 'block-definition' ? object : undefined
}

/**
 * 定义内部几何的**局部**包围盒（不是模型空间范围）。
 *
 * 嵌套实例按它自己的变换把子定义的局部 AABB 变换后再并进来；旋转时 AABB 会
 * 变大（保守上界），但保证“缩放到全部内容”不会漏掉几何。精确 B-rep 包围盒
 * 仍以内核为准。定义缺失/成环（坏文档）时返回 undefined，绝不递归爆栈。
 */
export function blockDefinitionBounds(
  document: ArchDocument,
  definitionId: GeoObjectId,
): { min: Vec3; max: Vec3 } | undefined {
  return blockDefinitionLocalBounds(document, definitionId, new Set(), 0)
}

function blockDefinitionLocalBounds(
  document: ArchDocument,
  definitionId: GeoObjectId,
  path: ReadonlySet<GeoObjectId>,
  depth: number,
): { min: Vec3; max: Vec3 } | undefined {
  if (depth > BLOCK_CHAIN_MAX_DEPTH || path.has(definitionId)) return undefined
  const definition = blockDefinitionOf(document, definitionId)
  if (definition === undefined) return undefined
  const nextPath = new Set(path)
  nextPath.add(definitionId)
  const localDocument = blockLocalDocument(document, definition)
  const accumulator = createBoundsAccumulator()
  for (const inner of definition.objects) {
    if (inner.kind === 'block-definition') continue
    if (inner.kind === 'block-instance') {
      const bounds = blockInstanceBoundsAt(localDocument, inner, nextPath, depth + 1)
      if (bounds !== undefined) {
        accumulator.include(bounds.min)
        accumulator.include(bounds.max)
      }
      continue
    }
    includeObjectBounds(localDocument, inner, accumulator.include)
  }
  return accumulator.result()
}

/**
 * 定义内部引用解析用的临时文档：内嵌对象**遮蔽**同 id 的顶层对象。
 *
 * 内嵌对象的 id 只在定义内唯一，可能与文档里的对象重号；把局部对象排在前面，
 * 引用解析（`findGeoObject` 取第一个）就会优先命中定义内部的那份，且不会把
 * 顶层几何误算进局部包围盒——包围盒只对 `definition.objects` 逐个累加。
 */
function blockLocalDocument(
  document: ArchDocument,
  definition: GeoBlockDefinitionDef,
): ArchDocument {
  const localIds = new Set(definition.objects.map((inner) => inner.id))
  return {
    ...document,
    objects: [...definition.objects, ...document.objects.filter((object) => !localIds.has(object.id))],
  }
}

/** 变换一个轴对齐包围盒：变换 8 个角点后取新 AABB（旋转时是保守上界）。 */
function transformBlockBounds(
  transform: BlockTransform,
  bounds: { min: Vec3; max: Vec3 },
): { min: Vec3; max: Vec3 } {
  const accumulator = createBoundsAccumulator()
  const { min, max } = bounds
  for (const x of [min[0], max[0]]) {
    for (const y of [min[1], max[1]]) {
      for (const z of [min[2], max[2]]) {
        accumulator.include(transformBlockPoint(transform, [x, y, z]))
      }
    }
  }
  // 8 个角点必然至少有一个，result 不会为 undefined。
  return accumulator.result() ?? { min: copyVec(min), max: copyVec(max) }
}

/**
 * 块实例在**模型空间**的包围盒：定义局部 AABB 经实例变换后的 AABB。
 *
 * 实例缺省/缺失定义（坏文档）时返回 undefined。与 `documentBounds` 同口径，
 * 只用于取景/保存范围，不是精确 B-rep 包围盒。
 */
export function blockInstanceBounds(
  document: ArchDocument,
  instance: GeoBlockInstanceDef,
): { min: Vec3; max: Vec3 } | undefined {
  return blockInstanceBoundsAt(document, instance, new Set(), 0)
}

function blockInstanceBoundsAt(
  document: ArchDocument,
  instance: GeoBlockInstanceDef,
  path: ReadonlySet<GeoObjectId>,
  depth: number,
): { min: Vec3; max: Vec3 } | undefined {
  const local = blockDefinitionLocalBounds(document, instance.definitionId, path, depth)
  if (local === undefined) return undefined
  return transformBlockBounds(blockInstanceTransform(instance), local)
}

/** 炸开失败的机器可读原因（store/HTTP 据此给 422）。 */
export type BlockExpansionFailureCode =
  | 'geo-block-ref-missing'
  | 'geo-block-cycle'
  | 'geo-block-definition-invalid'
  | 'geo-block-scale-unsupported'

/** 炸开产生的一个顶层对象：`object` 的 id 是占位 id，引用也已改成占位 id。 */
export interface ExpandedBlockObject {
  /** 这个对象来自哪份块定义。 */
  readonly definitionId: GeoObjectId
  /** 在定义里的局部 id（诊断用）。 */
  readonly sourceId: GeoObjectId
  /** 世界坐标下的对象；`id` 是 `exp-N` 占位 id，由调用方换成文档 id。 */
  readonly object: GeoObjectDef
}

export type BlockExpansion =
  | {
      readonly ok: true
      readonly objects: readonly ExpandedBlockObject[]
      readonly warnings: readonly string[]
    }
  | {
      readonly ok: false
      readonly code: BlockExpansionFailureCode
      readonly message: string
    }

/** 内部失败信号：纯函数 API 仍返回结果对象，不在公开边界抛异常。 */
class BlockExpandError extends Error {
  readonly code: BlockExpansionFailureCode

  constructor(code: BlockExpansionFailureCode, message: string) {
    super(message)
    this.name = 'BlockExpandError'
    this.code = code
  }
}

interface BlockExpansionState {
  nextPlaceholder: number
  objects: ExpandedBlockObject[]
  warnings: string[]
}

function blockStyle(style: GeoStyle | undefined): GeoStyle | undefined {
  return style === undefined ? undefined : { ...style }
}

function withBlockStyle<T extends { style?: GeoStyle }>(def: T, style: GeoStyle | undefined): T {
  return style === undefined ? def : { ...def, style }
}

function blockExpandFailure(code: BlockExpansionFailureCode, message: string): never {
  throw new BlockExpandError(code, message)
}

/** 局部引用 → 占位 id；引用不在本次展开范围内时明确失败，绝不留下悬空 id。 */
function blockRef(map: ReadonlyMap<GeoObjectId, GeoObjectId>, ref: GeoObjectId): GeoObjectId {
  const mapped = map.get(ref)
  if (mapped === undefined) {
    blockExpandFailure(
      'geo-block-ref-missing',
      `块内对象引用的 ${ref} 不在这份定义的 objects 里；` +
        '块定义必须自给自足（内嵌几何只能引用同一份定义内的对象）',
    )
  }
  return mapped
}

function blockRefs(
  map: ReadonlyMap<GeoObjectId, GeoObjectId>,
  refs: readonly GeoObjectId[],
): GeoObjectId[] {
  return refs.map((ref) => blockRef(map, ref))
}

/** 等比缩放下把局部方向旋到世界方向（用于法向/轴方向）。 */

/**
 * 块展开时的曲线变换：等比缩放保型，非等比缩放对圆弧/椭圆显式退化成 NURBS。
 *
 * 块实例只允许正缩放 + 绕 Z 旋转（相似变换 + 轴向缩放）：
 * - 等比：line/polyline 保型；arc/ellipse 只改中心/法向/参考轴（方向用
 *   `transformBlockVector` 变换后再归一化），半径乘系数；polycurve 逐段递归；
 * - 非等比：line/polyline 仍是同一类型（仿射保直线）；arc/ellipse 会把圆映射成
 *   椭圆、把椭圆映射成一般二次曲线，文档层没有退化后的类型字段，因此**显式
 *   转成 `nurbs-curve`**（极点在任意仿射下都是精确变换），并写一条 warning。
 *
 * 为什么非等比不硬塞进 `ellipse`：旋转 + 非等比缩放后的像的轴方向/长短轴需要
 * 重新算，圆→椭圆还可能长短轴互换；用 NURBS 精确承载是诚实降级，R3 内核类型化
 * 后再按 `transform` 的 typed 实现保型。
 */
function transformCurveShapeForBlock(
  shape: GeoCurveShape,
  point: (value: Vec3) => Vec3,
  vector: (value: Vec3) => Vec3,
  uniform: number | undefined,
  warnings: string[],
): GeoCurveShape {
  switch (shape.kind) {
    case 'line':
      return { kind: 'line', start: point(shape.start), end: point(shape.end) }
    case 'polyline':
      return {
        kind: 'polyline',
        vertices: shape.vertices.map(point),
        closed: shape.closed,
      }
    case 'nurbs-curve':
      return {
        kind: 'nurbs-curve',
        degree: shape.degree,
        controlPoints: shape.controlPoints.map(point),
        knots: [...shape.knots],
        multiplicities: [...shape.multiplicities],
        periodic: shape.periodic,
        ...(shape.weights === undefined ? {} : { weights: [...shape.weights] }),
      }
    case 'polycurve': {
      const segments = shape.segments.map((segment) =>
        transformCurveShapeForBlock(segment, point, vector, uniform, warnings),
      )
      return {
        kind: 'polycurve',
        segments,
        continuity: shape.continuity,
        closed: shape.closed,
        ...(shape.segmentDomains === undefined
          ? {}
          : { segmentDomains: shape.segmentDomains.map(([from, to]) => [from, to] as const) }),
      }
    }
    case 'arc':
    case 'ellipse': {
      const scale = uniform
      if (scale !== undefined) {
        const normal = normalizeVec(vector(shape.normal))
        if (shape.kind === 'arc') {
          const base: GeoArcCurveShape = {
            kind: 'arc',
            center: point(shape.center),
            normal: normal ?? [0, 0, 1],
            radius: shape.radius * scale,
            startAngle: shape.startAngle,
            endAngle: shape.endAngle,
          }
          if (shape.xAxis !== undefined) {
            const xAxis = normalizeVec(vector(shape.xAxis))
            if (xAxis !== undefined) base.xAxis = xAxis
          }
          return base
        }
        const xAxis = normalizeVec(vector(shape.xAxis)) ?? [1, 0, 0]
        return {
          kind: 'ellipse',
          center: point(shape.center),
          normal: normal ?? [0, 0, 1],
          xAxis,
          majorRadius: shape.majorRadius * scale,
          minorRadius: shape.minorRadius * scale,
          startAngle: shape.startAngle,
          endAngle: shape.endAngle,
        }
      }
      const nurbs = curveShapeToNurbs(shape)
      if (nurbs === undefined) {
        // 理论上不可达（arc/ellipse 都能精确转 NURBS）；退化为空折线不伪造。
        return { kind: 'polyline', vertices: [], closed: false }
      }
      warnings.push(
        `块展开：${shape.kind === 'arc' ? '圆弧' : '椭圆'}在非等比缩放下无法保型，` +
          '已显式转为 nurbs-curve（几何精确，类型丢失）',
      )
      return {
        kind: 'nurbs-curve',
        degree: nurbs.degree,
        controlPoints: nurbs.controlPoints.map(point),
        knots: [...nurbs.knots],
        multiplicities: [...nurbs.multiplicities],
        periodic: nurbs.periodic,
        ...(nurbs.weights === undefined ? {} : { weights: [...nurbs.weights] }),
      }
    }
  }
}

/**
 * 把一个内嵌对象变换到世界坐标，并把引用改写成占位 id。
 *
 * 叶子几何的变换在 {@link transformBlockObjectGeometry} 里完成；这里只补一层
 * **元数据拷贝**（R6）：`userStrings` / `userData` 属于对象自身，炸开后必须跟
 * 着副本走，否则“炸开保留用户字符串”就只是句文档口号。R5 只保证未知类
 * `userData` 的字节往返，这里按键/条目做浅拷贝，不解释内容。
 */
function transformBlockObject(
  object: GeoObjectDef,
  placeholderId: GeoObjectId,
  transform: BlockTransform,
  refs: ReadonlyMap<GeoObjectId, GeoObjectId>,
  warnings: string[],
  inherited: BlockInheritedMeta = {},
): GeoObjectDef {
  const transformed = transformBlockObjectGeometry(
    object,
    placeholderId,
    transform,
    refs,
    warnings,
  )
  const meta = mergeBlockMeta(inherited, object)
  if (meta === undefined) return transformed
  return {
    ...transformed,
    ...(meta.userStrings === undefined ? {} : { userStrings: { ...meta.userStrings } }),
    ...(meta.userData === undefined ? {} : { userData: meta.userData.map((entry) => ({ ...entry })) }),
  }
}

/**
 * 叶子几何的变换实现（不处理元数据；调用方是 {@link transformBlockObject}）。
 *
 * 只处理“叶子”几何；块实例由展开器递归处理（不产出一层块实例）。
 */
function transformBlockObjectGeometry(
  object: GeoObjectDef,
  placeholderId: GeoObjectId,
  transform: BlockTransform,
  refs: ReadonlyMap<GeoObjectId, GeoObjectId>,
  warnings: string[],
): GeoObjectDef {
  const style = blockStyle(object.style)
  const layerId = object.layerId
  const uniform = uniformBlockScale(transform)
  /** 偏移距离是标量：只有相似变换能保持“沿法向等距偏移”的语义。 */
  const requireSimilarity = (): number => {
    if (uniform === undefined) {
      blockExpandFailure(
        'geo-block-scale-unsupported',
        `对象 ${object.id}（${object.kind}）无法在非等比缩放下精确展开：` +
          '偏移距离是标量，非等比缩放会让各方向偏移量不一致；请把实例 scale 改成等比后再炸开',
      )
    }
    return uniform
  }
  const point = (value: Vec3): Vec3 => transformBlockPoint(transform, value)
  const vector = (value: Vec3): Vec3 => transformBlockVector(transform, value)
  switch (object.kind) {
    case 'point':
      return withBlockStyle<GeoPointDef>({ kind: 'point', id: placeholderId, layerId, point: point(object.point) }, style)
    case 'trimmed-curve':
      return withBlockStyle<GeoTrimmedCurveDef>(
        {
          kind: 'trimmed-curve',
          id: placeholderId,
          layerId,
          source: blockRef(refs, object.source),
          start: object.start,
          end: object.end,
        },
        style,
      )
    case 'offset-curve': {
      const factor = requireSimilarity()
      return withBlockStyle<GeoOffsetCurveDef>(
        {
          kind: 'offset-curve',
          id: placeholderId,
          layerId,
          source: blockRef(refs, object.source),
          distance: object.distance * factor,
        },
        style,
      )
    }
    case 'line':
    case 'arc':
    case 'ellipse':
    case 'polyline':
    case 'polycurve': {
      const transformed = transformCurveShapeForBlock(object, point, vector, uniform, warnings)
      const base = { ...transformed, id: placeholderId, layerId } as GeoCurveDef
      return withBlockStyle<GeoCurveDef>(base, style)
    }
    case 'nurbs-curve': {
      const base: GeoNurbsCurveDef = {
        kind: 'nurbs-curve',
        id: placeholderId,
        layerId,
        degree: object.degree,
        controlPoints: object.controlPoints.map(point),
        knots: [...object.knots],
        multiplicities: [...object.multiplicities],
        periodic: object.periodic,
      }
      if (object.weights !== undefined) base.weights = [...object.weights]
      return withBlockStyle<GeoNurbsCurveDef>(base, style)
    }
    case 'nurbs-surface': {
      // B 样条在仿射变换下保持形状：极点整体变换、权/节点/闭合标志不变，就是
      // 精确的相似变换结果（不需要内核重新求值）。
      const base: GeoNurbsSurfaceDef = {
        kind: 'nurbs-surface',
        id: placeholderId,
        layerId,
        degreeU: object.degreeU,
        degreeV: object.degreeV,
        poles: object.poles.map((row) => row.map((pole) => point(pole))),
        knotsU: [...object.knotsU],
        multiplicitiesU: [...object.multiplicitiesU],
        knotsV: [...object.knotsV],
        multiplicitiesV: [...object.multiplicitiesV],
        closedU: object.closedU,
        closedV: object.closedV,
      }
      if (object.weights !== undefined) {
        base.weights = object.weights.map((row) => [...row])
      }
      return withBlockStyle<GeoNurbsSurfaceDef>(base, style)
    }
    case 'planar-surface': {
      const base: GeoPlanarSurfaceDef = {
        kind: 'planar-surface',
        id: placeholderId,
        layerId,
        boundaries: blockRefs(refs, object.boundaries),
      }
      if (object.options !== undefined) base.options = { ...object.options }
      return withBlockStyle<GeoPlanarSurfaceDef>(base, style)
    }
    case 'extrude-surface': {
      const base: GeoExtrudeSurfaceDef = {
        kind: 'extrude-surface',
        id: placeholderId,
        layerId,
        profile: blockRef(refs, object.profile),
        vector: vector(object.vector),
      }
      if (object.options !== undefined) base.options = { ...object.options }
      return withBlockStyle<GeoExtrudeSurfaceDef>(base, style)
    }
    case 'revolve-surface': {
      const base: GeoRevolveSurfaceDef = {
        kind: 'revolve-surface',
        id: placeholderId,
        layerId,
        profile: blockRef(refs, object.profile),
        axisOrigin: point(object.axisOrigin),
        axisDirection: vector(object.axisDirection),
        angle: object.angle,
      }
      if (object.options !== undefined) base.options = { ...object.options }
      return withBlockStyle<GeoRevolveSurfaceDef>(base, style)
    }
    case 'loft-surface': {
      const base: GeoLoftSurfaceDef = {
        kind: 'loft-surface',
        id: placeholderId,
        layerId,
        sections: blockRefs(refs, object.sections),
      }
      if (object.options !== undefined) base.options = { ...object.options }
      return withBlockStyle<GeoLoftSurfaceDef>(base, style)
    }
    case 'sweep-surface': {
      const base: GeoSweepSurfaceDef = {
        kind: 'sweep-surface',
        id: placeholderId,
        layerId,
        rail: blockRef(refs, object.rail),
        profile: blockRef(refs, object.profile),
      }
      if (object.options !== undefined) base.options = { ...object.options }
      return withBlockStyle<GeoSweepSurfaceDef>(base, style)
    }
    case 'patch-surface': {
      const base: GeoPatchSurfaceDef = {
        kind: 'patch-surface',
        id: placeholderId,
        layerId,
        boundaries: blockRefs(refs, object.boundaries),
      }
      if (object.options !== undefined) base.options = { ...object.options }
      return withBlockStyle<GeoPatchSurfaceDef>(base, style)
    }
    case 'trimmed-surface':
      return withBlockStyle<GeoTrimmedSurfaceDef>(
        {
          kind: 'trimmed-surface',
          id: placeholderId,
          layerId,
          source: blockRef(refs, object.source),
          cutters: blockRefs(refs, object.cutters),
          keep: object.keep,
        },
        style,
      )
    case 'joined-surface':
      return withBlockStyle<GeoJoinedSurfaceDef>(
        {
          kind: 'joined-surface',
          id: placeholderId,
          layerId,
          sources: blockRefs(refs, object.sources),
        },
        style,
      )
    case 'offset-surface': {
      const base: GeoOffsetSurfaceDef = {
        kind: 'offset-surface',
        id: placeholderId,
        layerId,
        source: blockRef(refs, object.source),
        distance: object.distance,
      }
      if (object.options !== undefined) base.options = { ...object.options }
      return withBlockStyle<GeoOffsetSurfaceDef>(base, style)
    }
    case 'shell-surface': {
      const base: GeoShellSurfaceDef = {
        kind: 'shell-surface',
        id: placeholderId,
        layerId,
        source: blockRef(refs, object.source),
        thickness: object.thickness,
      }
      if (object.options !== undefined) base.options = { ...object.options }
      return withBlockStyle<GeoShellSurfaceDef>(base, style)
    }
    case 'polysurface':
      // 多重曲面的几何是内核 BRep 快照：变换它需要内核重新写 BREP，文档层
      // 没有这条能力。块定义里放多重曲面可以存/画，但炸开/实例化变换会丢精度，
      // 这里显式失败而不是复制一份未变换的 BRep。
      blockExpandFailure(
        'geo-block-scale-unsupported',
        `块定义里的多重曲面 ${object.id} 不能由文档层展开：BRep 快照的相似变换需要内核；` +
          '请先把多重曲面移出块定义，或在块内改用 joined-surface（按来源曲线重放）',
      )
    case 'brep':
      // 中性 B-Rep 的曲面/曲线都是内核参数化结构；仿射变换要改写控制点与
      // 有理权，文档层没有这条能力。块里可以存/画，炸开显式失败而不是留错几何。
      blockExpandFailure(
        'geo-block-scale-unsupported',
        `块定义里的中性 B-Rep ${object.id} 不能由文档层展开：控制点/有理权的相似变换需要内核；` +
          '请先把 B-Rep 移出块定义，或在块内改用 joined-surface（按来源曲线重放）',
      )
    case 'mesh': {
      const decoded = decodeMeshDef(object)
      const positions = new Float32Array(decoded.positions.length)
      for (let index = 0; index + 2 < decoded.positions.length; index += 3) {
        const transformed = point([
          decoded.positions[index] ?? 0,
          decoded.positions[index + 1] ?? 0,
          decoded.positions[index + 2] ?? 0,
        ])
        positions[index] = transformed[0]
        positions[index + 1] = transformed[1]
        positions[index + 2] = transformed[2]
      }
      let normals: Float32Array | undefined
      if (decoded.normals !== undefined && decoded.normals.length === decoded.positions.length) {
        normals = new Float32Array(decoded.normals.length)
        for (let index = 0; index + 2 < decoded.normals.length; index += 3) {
          const rotated = normalizeVec(
            vector([
              decoded.normals[index] ?? 0,
              decoded.normals[index + 1] ?? 0,
              decoded.normals[index + 2] ?? 0,
            ]),
          )
          if (rotated === undefined) {
            normals = undefined
            break
          }
          normals[index] = rotated[0]
          normals[index + 1] = rotated[1]
          normals[index + 2] = rotated[2]
        }
      }
      const encoded = encodeMesh(positions, decoded.indices, normals)
      const base: GeoMeshDef = {
        kind: 'mesh',
        id: placeholderId,
        layerId,
        positionsBase64: encoded.positionsBase64,
        indicesBase64: encoded.indicesBase64,
        triangleCount: encoded.triangleCount,
        vertexCount: encoded.vertexCount,
      }
      if (encoded.normalsBase64 !== undefined) base.normalsBase64 = encoded.normalsBase64
      // 块展开只变换顶点坐标、不重排顶点，多边形/四边拓扑（面顶点下标）仍然有效。
      if (object.poly !== undefined) {
        base.poly = {
          faceOffsetsBase64: object.poly.faceOffsetsBase64,
          faceVerticesBase64: object.poly.faceVerticesBase64,
          faceCount: object.poly.faceCount,
          quadCount: object.poly.quadCount,
          nGonCount: object.poly.nGonCount,
          ...(object.poly.triCacheHash === undefined ? {} : { triCacheHash: object.poly.triCacheHash }),
          ...(object.poly.cornerNormalsBase64 === undefined
            ? {}
            : { cornerNormalsBase64: object.poly.cornerNormalsBase64 }),
        }
      }
      if (object.quad !== undefined) {
        base.quad = {
          faceOffsetsBase64: object.quad.faceOffsetsBase64,
          faceVerticesBase64: object.quad.faceVerticesBase64,
          faceCount: object.quad.faceCount,
          quadCount: object.quad.quadCount,
        }
      }
      return withBlockStyle<GeoMeshDef>(base, style)
    }
    case 'linear-dimension': {
      const base: GeoLinearDimensionDef = {
        kind: 'linear-dimension',
        id: placeholderId,
        layerId,
        start: blockRef(refs, object.start),
        end: blockRef(refs, object.end),
        offset: vector(object.offset),
      }
      if (object.textOverride !== undefined) base.textOverride = object.textOverride
      if (object.precision !== undefined) base.precision = object.precision
      return withBlockStyle<GeoLinearDimensionDef>(base, style)
    }
    case 'text': {
      const factor = uniform ?? 1
      const base: GeoTextDef = {
        kind: 'text',
        id: placeholderId,
        layerId,
        position: blockRef(refs, object.position),
        text: object.text,
        height: object.height * factor,
      }
      // 文字在平面视图里绕世界 Z 轴旋转；块变换的旋转与该口径一致。
      const rotation = (object.rotation ?? 0) + transform.rotation
      if (rotation !== 0 || object.rotation !== undefined) base.rotation = rotation
      return withBlockStyle<GeoTextDef>(base, style)
    }
    case 'leader': {
      const factor = uniform ?? 1
      return withBlockStyle<GeoLeaderDef>(
        {
          kind: 'leader',
          id: placeholderId,
          layerId,
          points: blockRefs(refs, object.points),
          text: object.text,
          height: object.height * factor,
        },
        style,
      )
    }
    case 'level': {
      const base: GeoLevelDef = {
        kind: 'level',
        id: placeholderId,
        layerId,
        point: blockRef(refs, object.point),
      }
      if (object.textOverride !== undefined) base.textOverride = object.textOverride
      if (object.precision !== undefined) base.precision = object.precision
      return withBlockStyle<GeoLevelDef>(base, style)
    }
    case 'block-definition':
    case 'block-instance':
      // 调用方已经过滤：块实例递归展开、内嵌块定义在文档校验阶段就被拒绝。
      blockExpandFailure(
        'geo-block-definition-invalid',
        `对象 ${object.id}（${object.kind}）不能作为块内叶子几何展开`,
      )
  }
}

/**
 * 块实例链上携带的用户元数据（R6 炸开保留）。
 *
 * 实例被炸开后不再存在，它自己的 `userStrings` / `userData` 没有天然归宿；
 * 这里把**外层实例 + 嵌套实例**的元数据沿展开链传给叶子对象，叶子同名键优先，
 * 从而“炸开不丢用户数据”。代价是同一条实例属性会复制到每个展开对象上，属于
 * 炸开语义的合理取舍（实例对象本身消失了）。
 */
interface BlockInheritedMeta {
  readonly userStrings?: Readonly<Record<string, string>>
  readonly userData?: readonly GeoUserDataEntry[]
}

/** 合并实例链元数据：`leaf` 同名键优先，userData 按链顺序拼接。 */
function mergeBlockMeta(
  inherited: BlockInheritedMeta,
  leaf: {
    readonly userStrings?: Readonly<Record<string, string>>
    readonly userData?: readonly GeoUserDataEntry[]
  },
): BlockInheritedMeta | undefined {
  const userStrings =
    inherited.userStrings === undefined && leaf.userStrings === undefined
      ? undefined
      : { ...(inherited.userStrings ?? {}), ...(leaf.userStrings ?? {}) }
  const userData =
    inherited.userData === undefined && leaf.userData === undefined
      ? undefined
      : [...(inherited.userData ?? []), ...(leaf.userData ?? [])]
  if (userStrings === undefined && userData === undefined) return undefined
  return {
    ...(userStrings === undefined ? {} : { userStrings }),
    ...(userData === undefined ? {} : { userData }),
  }
}

function expandBlockDefinition(
  document: ArchDocument,
  definition: GeoBlockDefinitionDef,
  transform: BlockTransform,
  depth: number,
  path: ReadonlySet<GeoObjectId>,
  state: BlockExpansionState,
  inherited: BlockInheritedMeta = {},
): void {
  if (depth > BLOCK_CHAIN_MAX_DEPTH || path.has(definition.id)) {
    blockExpandFailure(
      'geo-block-cycle',
      `块定义 ${definition.id} 嵌套过深或成环（${[...path].join(' → ')} → ${definition.id}）；` +
        '块实例只能引用不回到自身的定义',
    )
  }
  const nextPath = new Set(path)
  nextPath.add(definition.id)

  /*
   * 两遍：先给本定义的叶子对象分配占位 id（引用可能指向数组里排在后面的对象），
   * 再把引用改写进占位 id 并做几何变换。拍号（placeholder）是临时的，store 随后
   * 换成文档 id；这样同一份定义被炸开两次也不会共用任何 id。
   */
  const placeholders = new Map<GeoObjectId, GeoObjectId>()
  for (const inner of definition.objects) {
    if (inner.kind === 'block-instance' || inner.kind === 'block-definition') continue
    state.nextPlaceholder += 1
    placeholders.set(inner.id, `exp-${state.nextPlaceholder}`)
  }

  for (const inner of definition.objects) {
    if (inner.kind === 'block-definition') {
      state.warnings.push(
        `块定义 ${definition.id} 内嵌了块定义 ${inner.id}，已跳过；嵌套块请用 block-instance`,
      )
      continue
    }
    if (inner.kind === 'block-instance') {
      const nested = blockDefinitionOf(document, inner.definitionId)
      if (nested === undefined) {
        blockExpandFailure(
          'geo-block-ref-missing',
          `嵌套块实例 ${inner.id} 引用的定义 ${inner.definitionId} 在文档中不存在`,
        )
      }
      expandBlockDefinition(
        document,
        nested,
        composeBlockTransforms(transform, blockInstanceTransform(inner)),
        depth + 1,
        nextPath,
        state,
        mergeBlockMeta(inherited, inner) ?? {},
      )
      continue
    }
    const placeholderId = placeholders.get(inner.id)
    if (placeholderId === undefined) {
      blockExpandFailure(
        'geo-block-definition-invalid',
        `块定义 ${definition.id} 的内嵌对象 ${inner.id} 缺少占位 id`,
      )
    }
    state.objects.push({
      definitionId: definition.id,
      sourceId: inner.id,
      object: transformBlockObject(
        inner,
        placeholderId,
        transform,
        placeholders,
        state.warnings,
        inherited,
      ),
    })
  }
}

/**
 * 把块实例展开成世界坐标的顶层对象（炸开的纯函数部分，不写文档）。
 *
 * 展开是**递归展平**的：嵌套块实例会被继续展开成几何，结果里不再有
 * block-instance / block-definition。这是“炸开”在文档层的语义——若保留嵌套实例，
 * 用户还得再炸一次，且一次事务里“炸到底”更符合工程预期。
 *
 * 失败原因（缺定义/成环/偏移曲线遇到非等比缩放）以 `{ok:false, code, message}`
 * 返回，不抛异常；曲线统一后 NURBS 极点在任意正缩放下都能精确仿射变换，因此
 * “圆被非等比缩成椭圆”不再需要拒绝——展开只丢弃 primitive 提示。
 * 调用方（store）据此翻译成带可操作信息的写错误。成功时对象的 `id` 是 `exp-N`
 * 占位 id、引用也已改成占位 id，由 store 换成新的文档 id（见 `GeoStore.explodeBlockInstance`）。
 */
export function expandBlockInstance(
  document: ArchDocument,
  instance: GeoBlockInstanceDef,
): BlockExpansion {
  const definition = blockDefinitionOf(document, instance.definitionId)
  if (definition === undefined) {
    return {
      ok: false,
      code: 'geo-block-ref-missing',
      message:
        `块实例 ${instance.id} 引用的定义 ${instance.definitionId} 在文档中不存在；` +
        '请先恢复块定义或删除该实例',
    }
  }
  const instanceMeta = instance as GeoBlockInstanceDef & BlockInheritedMeta
  const state: BlockExpansionState = { nextPlaceholder: 0, objects: [], warnings: [] }
  try {
    expandBlockDefinition(
      document,
      definition,
      blockInstanceTransform(instance),
      0,
      new Set(),
      state,
      // 顶层实例的 userStrings/userData 在 `GeoObjectDef` 上（GeoObjectMeta），
      // 这里参数类型是块实例本体，局部补一次结构断言，避免把元数据漏在炸开外。
      {
        ...(instanceMeta.userStrings === undefined
          ? {}
          : { userStrings: instanceMeta.userStrings }),
        ...(instanceMeta.userData === undefined ? {} : { userData: instanceMeta.userData }),
      },
    )
    return { ok: true, objects: state.objects, warnings: state.warnings }
  } catch (error) {
    if (error instanceof BlockExpandError) {
      return { ok: false, code: error.code, message: error.message }
    }
    throw error
  }
}

/**
 * 对象 kind → 它占用的计数器字段。
 *
 * 块编辑器（P251）要在“定义局部几何”上继续新建对象，必须先把计数器推进到
 * 局部 id 的最大编号之后，否则新对象会和已有局部 id 撞车。映射只在 query 层
 * 维护这一份，避免客户端/服务端各抄一份后漂移。
 */
export function geoCounterFieldOf(kind: GeoObjectKind): keyof GeoCounters {
  return COUNTER_FIELD[kind]
}

export function nextGeoObjectId(kind: GeoObjectKind, counters: GeoCounters): GeoObjectId {
  const field = COUNTER_FIELD[kind]
  // `annotation` 在类型上可缺省（老 v2 文档），编号一律按 0 起算。
  return `${ID_PREFIX[kind]}-${(counters[field] ?? 0) + 1}`
}

export function withCounterBumped(counters: GeoCounters, kind: GeoObjectKind): GeoCounters {
  const field = COUNTER_FIELD[kind]
  const next: GeoCounters = {
    point: counters.point,
    curve: counters.curve,
    surface: counters.surface,
    mesh: counters.mesh,
    annotation: counters.annotation ?? 0,
    block: counters.block,
    layer: counters.layer,
  }
  next[field] = (next[field] ?? 0) + 1
  return next
}

/** 新图层 id：与对象 id 同一套“计数器 + 1”，删除图层不回收编号。 */
export function nextLayerId(counters: GeoCounters): GeoLayerId {
  return `ly-${counters.layer + 1}`
}

export function withLayerCounterBumped(counters: GeoCounters): GeoCounters {
  return {
    point: counters.point,
    curve: counters.curve,
    surface: counters.surface,
    mesh: counters.mesh,
    annotation: counters.annotation ?? 0,
    block: counters.block,
    layer: counters.layer + 1,
  }
}

// ---------------------------------------------------------------------------
// 三角网格（P176/M5b）：小端 TypedArray ↔ base64、包围盒与体积
// ---------------------------------------------------------------------------

/** `encodeMesh` 的编码结果：文档字段 + 由长度推出的计数。 */
export interface EncodedMesh {
  positionsBase64: string
  indicesBase64: string
  normalsBase64?: string
  triangleCount: number
  vertexCount: number
}

/** `meshStats` 的只读概要；`bounds` 缺失表示空的 positions。 */
export interface GeoMeshStats {
  vertexCount: number
  triangleCount: number
  bounds?: { min: Vec3; max: Vec3 }
  /** 有向四面体体积的绝对值（m³）；非闭合/朝向不一致的网格只是近似。 */
  volume: number
}

/**
 * 网格 → 文档字段（小端字节的 base64）。
 *
 * 计数按**实际数组长度**向下取整；长度不是 3 的倍数时编码结果会在校验阶段被
 * `geo-mesh-invalid` 拒绝——这里不静默截断，否则坏输入会被“修好”。
 */
export function encodeMesh(
  positions: Float32Array,
  indices: Uint32Array,
  normals?: Float32Array,
): EncodedMesh {
  const encoded: EncodedMesh = {
    positionsBase64: encodeBase64(encodeFloat32LE(positions)),
    indicesBase64: encodeBase64(encodeUint32LE(indices)),
    triangleCount: Math.floor(indices.length / 3),
    vertexCount: Math.floor(positions.length / 3),
  }
  if (normals !== undefined) encoded.normalsBase64 = encodeBase64(encodeFloat32LE(normals))
  return encoded
}

/**
 * 三份 base64 → 解码后的 TypedArray。
 *
 * 返回 `undefined` 表示 base64 非法或字节长度不是 4 的倍数；HTTP 层据此回 400，
 * 而不是把“解不开”伪装成几何错误。语义校验（长度/索引/上限）仍由写闸门做。
 */
export function decodeMeshBase64(
  positionsBase64: string,
  indicesBase64: string,
  normalsBase64?: string,
): GeoMeshInput | undefined {
  const positionBytes = decodeBase64(positionsBase64)
  if (positionBytes === undefined || positionBytes.byteLength % 4 !== 0) return undefined
  const indexBytes = decodeBase64(indicesBase64)
  if (indexBytes === undefined || indexBytes.byteLength % 4 !== 0) return undefined

  const decoded: { positions: Float32Array; indices: Uint32Array; normals?: Float32Array } = {
    positions: decodeFloat32LE(positionBytes),
    indices: decodeUint32LE(indexBytes),
  }
  if (normalsBase64 !== undefined) {
    const normalBytes = decodeBase64(normalsBase64)
    if (normalBytes === undefined || normalBytes.byteLength % 4 !== 0) return undefined
    decoded.normals = decodeFloat32LE(normalBytes)
  }
  return decoded
}

/**
 * 四边拓扑 → 文档字段（P288）：base64 由实际数组长度推出，计数也从字节重算。
 *
 * 结构合法性（偏移单调、每面 3–6 角、索引越界）由写闸门的
 * `validateMeshQuadObject` 判；这里不替调用方“修好”坏输入。
 */
export function encodeMeshQuad(
  faceOffsets: Uint32Array,
  faceVertices: Uint32Array,
): GeoMeshQuadDef {
  let quadCount = 0
  const faceCount = Math.max(0, faceOffsets.length - 1)
  for (let face = 0; face < faceCount; face += 1) {
    const start = faceOffsets[face] ?? 0
    const end = faceOffsets[face + 1] ?? start
    if (end - start === 4) quadCount += 1
  }
  return {
    faceOffsetsBase64: encodeBase64(encodeUint32LE(faceOffsets)),
    faceVerticesBase64: encodeBase64(encodeUint32LE(faceVertices)),
    faceCount,
    quadCount,
  }
}

/** 两份四边 base64 → 解码后的 TypedArray；非法/非 4 字节对齐返回 `undefined`。 */
export function decodeMeshQuadBase64(
  faceOffsetsBase64: string,
  faceVerticesBase64: string,
): GeoMeshQuadInput | undefined {
  const offsetBytes = decodeBase64(faceOffsetsBase64)
  if (offsetBytes === undefined || offsetBytes.byteLength % 4 !== 0) return undefined
  const vertexBytes = decodeBase64(faceVerticesBase64)
  if (vertexBytes === undefined || vertexBytes.byteLength % 4 !== 0) return undefined
  return {
    faceOffsets: decodeUint32LE(offsetBytes),
    faceVertices: decodeUint32LE(vertexBytes),
  }
}

/** 文档网格的四边拓扑元数据 → TypedArray；没有/坏数据时返回 `undefined`。 */
export function decodeMeshQuad(def: GeoMeshDef): GeoMeshQuadInput | undefined {
  const quad = def.quad
  if (quad === undefined) return undefined
  return decodeMeshQuadBase64(quad.faceOffsetsBase64, quad.faceVerticesBase64)
}

/** 确定性 64 位 FNV-1a 哈希（与 geom-poly `tri_cache_hash_u64` 按小端 u32 字节逐字节一致）。 */
export function computeTriCacheHash(indices: Uint32Array | Uint8Array): string {
  const bytes =
    indices instanceof Uint8Array
      ? indices
      : new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength)
  let hash = 0xcbf29ce484222325n
  const prime = 0x0100000001b3n
  const mask = 0xffffffffffffffffn
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= BigInt(bytes[i] ?? 0)
    hash = (hash * prime) & mask
  }
  return hash.toString(16).padStart(16, '0')
}

/** 多边形面表（3..=N 边）→ ADR-0069 schema v2 `poly` 字段；可选附带 `triCacheHash`。 */
export function encodeMeshPoly(
  faceOffsets: Uint32Array,
  faceVertices: Uint32Array,
  indices?: Uint32Array,
  cornerNormals?: Float32Array,
): GeoMeshPolyDef {
  let quadCount = 0
  let nGonCount = 0
  const faceCount = Math.max(0, faceOffsets.length - 1)
  for (let face = 0; face < faceCount; face += 1) {
    const start = faceOffsets[face] ?? 0
    const end = faceOffsets[face + 1] ?? start
    const arity = end - start
    if (arity === 4) quadCount += 1
    else if (arity >= 5) nGonCount += 1
  }
  const poly: GeoMeshPolyDef = {
    faceOffsetsBase64: encodeBase64(encodeUint32LE(faceOffsets)),
    faceVerticesBase64: encodeBase64(encodeUint32LE(faceVertices)),
    faceCount,
    quadCount,
    nGonCount,
    ...(indices === undefined ? {} : { triCacheHash: computeTriCacheHash(indices) }),
    ...(cornerNormals === undefined
      ? {}
      : { cornerNormalsBase64: encodeBase64(encodeFloat32LE(cornerNormals)) }),
  }
  return poly
}

/** 读取 `poly` 面表；若只有旧版 `quad` 元数据则返回兼容解码结果。 */
export function decodeMeshPoly(def: GeoMeshDef): GeoMeshPolyInput | undefined {
  const source = def.poly ?? def.quad
  if (source === undefined) return undefined
  const base = decodeMeshQuadBase64(source.faceOffsetsBase64, source.faceVerticesBase64)
  if (base === undefined) return undefined
  if (def.poly?.cornerNormalsBase64 !== undefined) {
    const cnBytes = decodeBase64(def.poly.cornerNormalsBase64)
    if (cnBytes === undefined || cnBytes.byteLength % 12 !== 0) return undefined
    const cornerNormals = decodeFloat32LE(cnBytes)
    if (cornerNormals.length !== base.faceVertices.length * 3) return undefined
    return { ...base, cornerNormals }
  }
  return base
}

/** 将旧版 `quad` 自动迁移为 schema v2 `poly`（保留相同字节布局并补 `nGonCount` 与 `triCacheHash`）。 */
export function migrateMeshQuadToPoly(def: GeoMeshDef): GeoMeshPolyDef | undefined {
  if (def.poly !== undefined) return { ...def.poly }
  const quad = def.quad
  if (quad === undefined) return undefined
  const decoded = decodeMeshQuadBase64(quad.faceOffsetsBase64, quad.faceVerticesBase64)
  if (decoded === undefined) return undefined
  const indexBytes = decodeBase64(def.indicesBase64)
  const indices =
    indexBytes !== undefined && indexBytes.byteLength % 4 === 0
      ? decodeUint32LE(indexBytes)
      : undefined
  return encodeMeshPoly(decoded.faceOffsets, decoded.faceVertices, indices)
}

/**
 * 文档网格 → TypedArray。
 *
 * 合法文档由校验器保证 base64 可解；这里对“手改坏文档”的只读路径退化返回空
 * 数组而不是抛错（与其它查询函数容忍坏引用的口径一致）。
 */
export function decodeMeshDef(def: GeoMeshDef): GeoMeshInput {
  return (
    decodeMeshBase64(def.positionsBase64, def.indicesBase64, def.normalsBase64) ?? {
      positions: new Float32Array(0),
      indices: new Uint32Array(0),
    }
  )
}

/** 网格包围盒；没有顶点时返回 `undefined`。 */
export function meshBounds(def: GeoMeshDef): { min: Vec3; max: Vec3 } | undefined {
  return boundsOfFloat32(decodeMeshDef(def).positions)
}

/**
 * 网格体积（m³）：对每个三角形求 `dot(a, cross(b, c)) / 6` 后取**总和的绝对值**。
 *
 * 这是闭合、朝向一致网格的精确离散体积（单位立方体 12 三角 → 1）。朝向不一致
 * 或开放网格会得到偏小/无意义的值：文档层不做拓扑修复，流形判断以 M5a 内核为准。
 */
export function meshVolume(def: GeoMeshDef): number {
  const { positions, indices } = decodeMeshDef(def)
  return volumeOfMesh(positions, indices)
}

/**
 * 网格概要：计数取自文档字段，bounds/volume 由解码后的几何重算。
 *
 * 计数用文档字段而不是解码长度，是为了让“文档声明”与“实际字节”的偏差在
 * 校验阶段暴露；合法文档两者一致。
 */
export function meshStats(def: GeoMeshDef): GeoMeshStats {
  const { positions, indices } = decodeMeshDef(def)
  const stats: GeoMeshStats = {
    vertexCount: def.vertexCount,
    triangleCount: def.triangleCount,
    volume: volumeOfMesh(positions, indices),
  }
  const bounds = boundsOfFloat32(positions)
  if (bounds !== undefined) stats.bounds = bounds
  return stats
}

function encodeFloat32LE(values: Float32Array): Uint8Array {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < values.length; index += 1) {
    view.setFloat32(index * 4, values[index] ?? 0, true)
  }
  return bytes
}

function encodeUint32LE(values: Uint32Array): Uint8Array {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < values.length; index += 1) {
    view.setUint32(index * 4, values[index] ?? 0, true)
  }
  return bytes
}

function decodeFloat32LE(bytes: Uint8Array): Float32Array {
  const count = Math.floor(bytes.byteLength / 4)
  const values = new Float32Array(count)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let index = 0; index < count; index += 1) {
    values[index] = view.getFloat32(index * 4, true)
  }
  return values
}

function decodeUint32LE(bytes: Uint8Array): Uint32Array {
  const count = Math.floor(bytes.byteLength / 4)
  const values = new Uint32Array(count)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let index = 0; index < count; index += 1) {
    values[index] = view.getUint32(index * 4, true)
  }
  return values
}

function boundsOfFloat32(positions: Float32Array): { min: Vec3; max: Vec3 } | undefined {
  if (positions.length < 3) return undefined
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let index = 0; index + 2 < positions.length; index += 3) {
    const x = positions[index]
    const y = positions[index + 1]
    const z = positions[index + 2]
    if (x === undefined || y === undefined || z === undefined) continue
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return undefined
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

function volumeOfMesh(positions: Float32Array, indices: Uint32Array): number {
  const vertexCount = Math.floor(positions.length / 3)
  let total = 0
  for (let corner = 0; corner + 2 < indices.length; corner += 3) {
    const a = indices[corner]
    const b = indices[corner + 1]
    const c = indices[corner + 2]
    if (a === undefined || b === undefined || c === undefined) continue
    if (a >= vertexCount || b >= vertexCount || c >= vertexCount) continue
    const ax = positions[a * 3]
    const ay = positions[a * 3 + 1]
    const az = positions[a * 3 + 2]
    const bx = positions[b * 3]
    const by = positions[b * 3 + 1]
    const bz = positions[b * 3 + 2]
    const cx = positions[c * 3]
    const cy = positions[c * 3 + 1]
    const cz = positions[c * 3 + 2]
    if (
      ax === undefined ||
      ay === undefined ||
      az === undefined ||
      bx === undefined ||
      by === undefined ||
      bz === undefined ||
      cx === undefined ||
      cy === undefined ||
      cz === undefined
    ) {
      continue
    }
    total +=
      ax * (by * cz - bz * cy) +
      ay * (bz * cx - bx * cz) +
      az * (bx * cy - by * cx)
  }
  return Math.abs(total / 6)
}

// ---------------------------------------------------------------------------
// 向量与采样辅助（不导出：契约只暴露几何结果，不暴露中间算法）
// ---------------------------------------------------------------------------

function subtract(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function scale(a: Vec3, factor: number): Vec3 {
  return [a[0] * factor, a[1] * factor, a[2] * factor]
}


function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function length(vector: Vec3): number {
  return Math.hypot(vector[0], vector[1], vector[2])
}

function distance(a: Vec3, b: Vec3): number {
  return length(subtract(a, b))
}

function normalizeVec(vector: Vec3): Vec3 | undefined {
  const vectorLength = length(vector)
  if (!(vectorLength > 0)) return undefined
  return [vector[0] / vectorLength, vector[1] / vectorLength, vector[2] / vectorLength]
}

function copyVec(vector: Vec3): Vec3 {
  return [vector[0], vector[1], vector[2]]
}

/**
 * 归一化参数切段：把 `[start, end]` 映射到采样折线的下标区间，端点线性插值。
 *
 * 这是**近似**：内核的归一化参数按曲线自身参数域归一，采样折线按顶点均分，
 * 两者在圆/椭圆上足够接近，在非均匀的样条上会有偏差——所以文档层只把它用于
 * 显示/包围盒；精确端点与长度以内核为准。
 */
function sampleCurveRange(
  points: readonly Vec3[],
  start: number,
  end: number,
): Vec3[] {
  if (points.length < 2) return []
  const lastIndex = points.length - 1
  const from = clampUnit(start, 0) * lastIndex
  const to = clampUnit(end, 1) * lastIndex
  if (!(to > from)) return []

  const sampled: Vec3[] = []
  const fromPoint = interpolateSample(points, from)
  if (fromPoint === undefined) return []
  sampled.push(fromPoint)
  for (let index = Math.floor(from) + 1; index < to; index += 1) {
    const point = points[index]
    if (point !== undefined) sampled.push(copyVec(point))
  }
  const toPoint = interpolateSample(points, to)
  if (toPoint !== undefined) sampled.push(toPoint)
  return sampled
}

function interpolateSample(
  points: readonly Vec3[],
  position: number,
): Vec3 | undefined {
  const lastIndex = points.length - 1
  const lower = Math.floor(position)
  const upper = Math.min(lower + 1, lastIndex)
  const from = points[lower]
  if (from === undefined) return undefined
  const to = points[upper]
  if (to === undefined || upper === lower) return copyVec(from)
  const t = position - lower
  return [
    from[0] + (to[0] - from[0]) * t,
    from[1] + (to[1] - from[1]) * t,
    from[2] + (to[2] - from[2]) * t,
  ]
}

function clampUnit(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

/**
 * 采样折线上的近似平面偏移。
 *
 * 方向 = `unit(tangent) × planeNormal`：对圆/椭圆（点按法向逆时针采样）这正好
 * 是离心方向，因此“正 = 外扩”与内核符号一致。planeNormal 拿不到时（两个点的
 * 样条、坏文档）退回源采样：宁可少算距离，也不返回一条方向任意的折线。
 */
function sampleOffsetPoints(
  points: readonly Vec3[],
  distance: number,
  planeNormal: Vec3 | undefined,
): Vec3[] {
  if (points.length === 0) return []
  if (!Number.isFinite(distance) || distance === 0 || planeNormal === undefined) {
    return points.map(copyVec)
  }
  const offset: Vec3[] = []
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    if (current === undefined) continue
    const tangent = sampleTangent(points, index)
    if (tangent === undefined) {
      offset.push(copyVec(current))
      continue
    }
    const side = normalizeVec(cross(tangent, planeNormal))
    if (side === undefined) {
      offset.push(copyVec(current))
      continue
    }
    offset.push(add(current, scale(side, distance)))
  }
  return offset
}

/** 采样点处的切线（中心差分；端点用三点外推，见下）。 */
function sampleTangent(points: readonly Vec3[], index: number): Vec3 | undefined {
  const current = points[index]
  if (current === undefined) return undefined
  const previous = points[index - 1]
  const next = points[index + 1]
  if (previous !== undefined && next !== undefined) {
    return normalizeVec(subtract(next, previous))
  }
  /*
   * 端点没有对称邻居，单边差分会把切线转过 Δ/2，偏移点整体拧向一侧（实测
   * 半圆弧外扩 0.5 时总长短 0.7%）。这里用三点外推：首端
   * `4·p1 − 3·p0 − p2`、末端 `3·pn − 4·p(n−1) + p(n−2)`，方向误差是 O(Δ³)，
   * 端点也落在正确的偏移线上。
   */
  if (previous === undefined && next !== undefined) {
    const second = points[index + 2]
    if (second !== undefined) {
      return normalizeVec(subtract(scale(next, 4), add(scale(current, 3), second)))
    }
    return normalizeVec(subtract(next, current))
  }
  if (next === undefined && previous !== undefined) {
    const secondLast = points[index - 2]
    if (secondLast !== undefined) {
      return normalizeVec(
        add(subtract(scale(current, 3), scale(previous, 4)), secondLast),
      )
    }
    return normalizeVec(subtract(current, previous))
  }
  return undefined
}

/**
 * 曲线所在平面的法向（偏移方向需要它）：
 * - arc/ellipse 有显式 `normal`；polyline/polycurve 用顶点的 Newell 法向近似；
 * - line 没有唯一平面法向，返回 undefined；
 * - 自由 NURBS 在容差内能识别成 arc/ellipse 时用其法向，否则 undefined；
 * - trimmed/offset 递归到它的 source。
 */
function curvePlaneNormal(
  document: ArchDocument,
  def: GeoObjectDef,
  depth: number,
): Vec3 | undefined {
  if (depth > CURVE_CHAIN_MAX_DEPTH) return undefined
  switch (def.kind) {
    case 'arc':
    case 'ellipse':
      return normalizeVec(def.normal)
    case 'polyline':
      return def.vertices.length < 3 ? undefined : newellNormal(def.vertices)
    case 'polycurve': {
      const points: Vec3[] = []
      for (const segment of def.segments) {
        if (segment.kind === 'arc' || segment.kind === 'ellipse') {
          return normalizeVec(segment.normal)
        }
        if (segment.kind === 'line') {
          points.push(segment.start, segment.end)
        } else if (segment.kind === 'polyline') {
          points.push(...segment.vertices)
        }
      }
      return points.length < 3 ? undefined : newellNormal(points)
    }
    case 'nurbs-curve': {
      const classified = classifyNurbsCurve(def)
      if (classified?.kind === 'arc' || classified?.kind === 'ellipse') {
        return normalizeVec(classified.normal)
      }
      return undefined
    }
    case 'trimmed-curve':
    case 'offset-curve': {
      const source = findGeoObject(document, def.source)
      return source === undefined ? undefined : curvePlaneNormal(document, source, depth + 1)
    }
    default:
      return undefined
  }
}

/** Newell 法：用多边形（按顺序 + 隐式闭合）估一个最佳拟合平面法向。 */
function newellNormal(points: readonly Vec3[]): Vec3 | undefined {
  let x = 0
  let y = 0
  let z = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    if (current === undefined || next === undefined) continue
    x += (current[1] - next[1]) * (current[2] + next[2])
    y += (current[2] - next[2]) * (current[0] + next[0])
    z += (current[0] - next[0]) * (current[1] + next[1])
  }
  return normalizeVec([x, y, z])
}

/** 采样折线的总长；少于 2 点无法构成曲线。 */
function sampledPolylineLength(points: readonly Vec3[]): number | undefined {
  if (points.length < 2) return undefined
  let total = 0
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]
    const current = points[index]
    if (previous === undefined || current === undefined) return undefined
    total += distance(previous, current)
  }
  return total
}

/** 采样段数：显式 maxSegments 时至少 3 段，否则用缺省值。 */
function segmentCount(maxSegments: number | undefined, fallback: number): number {
  if (maxSegments === undefined || !Number.isFinite(maxSegments)) return fallback
  return Math.max(3, Math.floor(maxSegments))
}

function boundsOfPoints(points: readonly Vec3[]): { min: Vec3; max: Vec3 } | undefined {
  if (points.length === 0) return undefined
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (const point of points) {
    if (point[0] < minX) minX = point[0]
    if (point[1] < minY) minY = point[1]
    if (point[2] < minZ) minZ = point[2]
    if (point[0] > maxX) maxX = point[0]
    if (point[1] > maxY) maxY = point[1]
    if (point[2] > maxZ) maxZ = point[2]
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}
