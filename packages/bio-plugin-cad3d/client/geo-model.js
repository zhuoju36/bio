/**
 * 几何文档 → 绘制数据 / 拾取 / 投影的**纯函数层**。
 *
 * 刻意不 import three、不碰 DOM：
 *  - `geo-viewport.js` 只负责把这里算好的顶点塞进 BufferGeometry；
 *  - 面板只负责把这里算好的长度/面积/包围盒排成文字；
 *  - Node 单测可以直接断言"4 个角、2 个三角形、长度 12、面积 8"。
 *
 * 文档结构见 `packages/bio-geo/src/types.ts`：
 * 点坐标是米制右手系（Z 向上）；直线/多段线/矩形面都**按 id 引用点**，
 * 因此点的位置变化会自动反映到引用它的对象上——这里每次调用都重新解析，
 * 不做任何缓存。
 *
 * P170/M2a 起曲线族扩展到圆/三点弧/椭圆/样条：采样与长度必须和
 * `bio-geo` 的 `sampleCurve`/`curveLength` **数值一致**（客户端显示与验收数字
 * 都以服务端契约为准），因此这里的段数、正交基、Catmull-Rom 参数化与
 * `packages/bio-geo/src/query.ts` 逐行对齐；M2b 内核接入后这里仍是快速路径。
 */

import {
  ANNOTATION_LABEL_PIXELS,
  GEO_ANNOTATION_KINDS,
  GEO_ANNOTATION_LABELS,
  annotationLabelAnchor,
  annotationLabelRotation,
  annotationLabelText,
  annotationLabelWorldHeight,
  annotationPrecision,
  annotationSegments,
  isAnnotationKind,
  resolveAnnotation,
} from './geo-annotation.js'
import { buildMeshTopology } from './geo-mesh-topology.js'
import { nurbsPolylineLength, nurbsWeightsOf, sampleNurbsPoints } from './geo-nurbs.js'
import {
  cloneCurveShape,
  curveShapeEndpoints,
  curveShapeHistogram,
  curveShapeIsClosed,
  curveShapeLength,
  curveShapeOf,
  curveShapeSignature,
  isFullTurnSweep,
  isTypedCurveKind,
  positiveSweep as shapePositiveSweep,
  sampleCurveShape,
} from './geo-typed-curve.js'
import {
  curveCreateSpec,
  curvePrimitive as curvePrimitiveOf,
  curvePrimitiveSignature,
  isCurvePrimitive,
  primitiveClosed,
  primitivePoints,
} from './geo-curve-primitive.js'
import {
  faceColorOf,
  polySurfaceFaceRanges,
} from './geo-polysurface-subobject.js'
import { buildPolyMeshData, decodeMeshPolyTopology } from './geo-mesh-poly.js'
import { t } from './i18n.js'

/** 对象类型 → 中文名（面板、错误信息、拾取提示共用）。 */
export const GEO_KIND_LABELS = Object.freeze({
  get point() { return t('cad3d.command.geo.point.title') },
  get line() { return t('cad3d.panel.line') },
  get arc() { return t('cad3d.model.arc') },
  get ellipse() { return t('cad3d.panel.ellipse') },
  get polyline() { return t('cad3d.panel.polyline') },
  get polycurve() { return t('cad3d.model.polycurve') },
  get 'nurbs-curve'() { return t('cad3d.model.nurbs-curve') },
  get 'nurbs-surface'() { return t('cad3d.model.nurbs-surface') },
  get 'trimmed-curve'() { return t('cad3d.dialog.trim-curve') },
  get 'offset-curve'() { return t('cad3d.dialog.offset-curve') },
  get 'planar-surface'() { return t('cad3d.command.geo.surface.title') },
  get 'extrude-surface'() { return t('cad3d.dialog.extrude-surface') },
  get 'revolve-surface'() { return t('cad3d.dialog.revolve-surface') },
  get 'loft-surface'() { return t('cad3d.model.loft-surface') },
  get 'sweep-surface'() { return t('cad3d.model.sweep-surface') },
  get 'patch-surface'() { return t('cad3d.model.patch-surface') },
  get 'trimmed-surface'() { return t('cad3d.model.trimmed-surface') },
  get 'joined-surface'() { return t('cad3d.model.sewn-surface') },
  get 'offset-surface'() { return t('cad3d.model.offset-surface') },
  get 'shell-surface'() { return t('cad3d.model.shell-surface') },
  get polysurface() { return t('cad3d.panel.polysurface') },
  get brep() { return t('cad3d.model.neutral-b-rep') },
  get mesh() { return t('cad3d.ribbon.tab.mesh') },
  // 块族（P237/B1 文档层，P241 UI）：定义只在浏览器/属性面板里出现，
  // 实例在视口里展开定义几何显示；两者共用一份中文名。
  get 'block-definition'() { return t('cad3d.dialog.block-definition') },
  get 'block-instance'() { return t('cad3d.browser.block-instances') },
  // 注释族（P216 文档层，P217 UI）：列表/属性面板/状态栏共用一份中文名。
  // 不能直接 spread：getter 在展开时会被求值，annotation 标签会冻结成加载时语言。
  get 'linear-dimension'() { return GEO_ANNOTATION_LABELS['linear-dimension'] },
  get 'text'() { return GEO_ANNOTATION_LABELS.text },
  get 'leader'() { return GEO_ANNOTATION_LABELS.leader },
  get 'level'() { return GEO_ANNOTATION_LABELS.level },
})

/**
 * 曲线族（R4 / 文档 v6）：六种类型化曲线 + trimmed/offset 两个内核历史 kind。
 *
 * `kind` 就是几何类型本身（ADR-0061），不再依赖 `primitive` 提示；旧 v5 文档
 * 打开时已由服务端迁移成同一种落盘形态，客户端只保留 `primitive` 读取兼容。
 */
export const GEO_CURVE_KINDS = Object.freeze([
  'line',
  'arc',
  'ellipse',
  'polyline',
  'polycurve',
  'nurbs-curve',
  'trimmed-curve',
  'offset-curve',
])

/**
 * 可交给内核的曲线 kind：trimmed/offset 的 source 白名单，也是求交/分割的
 * 可用范围。R3 typed 内核已能消费六种类型化曲线，全部列入。
 */
export const GEO_KERNEL_CURVE_KINDS = Object.freeze([
  'line',
  'arc',
  'ellipse',
  'polyline',
  'polycurve',
  'nurbs-curve',
  'trimmed-curve',
  'offset-curve',
])

/**
 * 曲面族：`sf-` 前缀的六种对象。
 *
 * v4 起曲面引用曲线（闭合轮廓/截面/边界、扫掠路径），trimmed/joined 还引用
 * 其它曲面。平面面由边界多边形精确三角化；生成曲面的显示网格来自内核
 * （`geo-surface-session.js`），这里只负责文档侧的类型/引用/属性。
 */
export const GEO_SURFACE_KINDS = Object.freeze([
  // P293：文档级控制网面（自包含极点/权/节点，显示走 native）。
  'nurbs-surface',
  'planar-surface',
  'extrude-surface',
  'revolve-surface',
  'loft-surface',
  'sweep-surface',
  'patch-surface',
  'trimmed-surface',
  'joined-surface',
  'offset-surface',
  'shell-surface',
  'polysurface',
])

/**
 * 可交给曲面内核会话的 kind：多重曲面是**自包含 BRep 快照**，显示用文档里的
 * mesh，不参与 surface-spec/重建链，因此单独排除。
 */
export const GEO_KERNEL_SURFACE_KINDS = Object.freeze(
  GEO_SURFACE_KINDS.filter((kind) => kind !== 'polysurface'),
)

/** 拾取优先级：点 > 线/曲线 > 面 > 网格（数字小的先赢）。 */
export const GEO_PICK_PRIORITY = Object.freeze({
  point: 0,
  line: 1,
  polyline: 1,
  circle: 1,
  arc: 1,
  ellipse: 1,
  polycurve: 1,
  spline: 1,
  'nurbs-curve': 1,
  'trimmed-curve': 1,
  'offset-curve': 1,
  // 注释的线与标签与曲线同优先级；点仍然压过它（引用点不能因为叠着标注就选不中）。
  'linear-dimension': 1,
  text: 1,
  leader: 1,
  level: 1,
  'nurbs-surface': 2,
  'planar-surface': 2,
  'extrude-surface': 2,
  'revolve-surface': 2,
  'loft-surface': 2,
  'sweep-surface': 2,
  'patch-surface': 2,
  'trimmed-surface': 2,
  'joined-surface': 2,
  'offset-surface': 2,
  'shell-surface': 2,
  polysurface: 2,
  brep: 2,
  // 三角网格是实体表面（比曲面更“厚”）：点 > 线 > 面 > 网格。
  // 一个网格通常包住其它对象，若与面同级会让点中面的用户意外选到外壳。
  mesh: 3,
  // SDF 预览（P301）：也是实体表面/近似网格，与网格同优先级；文档点/线
  // 仍可压在它上面（用户点在曲线端点上时不应该被 SDF 抢走）。
  sdf: 3,
  // 块实例整体拾取：不暴露内部对象，优先级与面同级（块里的线仍能压过邻面，
  // 但用户不会因为点中块内几何就选中“定义里的某个局部对象”）。
  'block-instance': 2,
})

/** 面板分组：点 / 曲线（九种）/ 注释（四种）/ 面（六种曲面）/ 网格 / 块（P241）。 */
export const GEO_GROUPS = Object.freeze([
  { key: 'points', get title() { return t('cad3d.command.geo.point.title') }, kinds: ['point'] },
  { key: 'curves', get title() { return t('cad3d.ribbon.tab.curve') }, kinds: [...GEO_CURVE_KINDS] },
  { key: 'annotations', get title() { return t('cad3d.ribbon.tab.annotate') }, kinds: [...GEO_ANNOTATION_KINDS] },
  { key: 'surfaces', get title() { return t('cad3d.commandoptions.face') }, kinds: [...GEO_SURFACE_KINDS] },
  { key: 'breps', title: 'B-Rep', kinds: ['brep'] },
  { key: 'meshes', get title() { return t('cad3d.ribbon.tab.mesh') }, kinds: ['mesh'] },
  { key: 'blocks', get title() { return t('cad3d.ribbon.group.block') }, kinds: ['block-definition', 'block-instance'] },
])

/** 对象是否属于曲面族（与服务端 `isSurfaceKind` 同一份清单）。 */
export function isSurfaceObject(object) {
  return isRecord(object) && GEO_SURFACE_KINDS.includes(object.kind)
}

/** 曲面内核会话能吃的对象（排除自包含的 polysurface）。 */
export function isKernelSurfaceObject(object) {
  return isRecord(object) && GEO_KERNEL_SURFACE_KINDS.includes(object.kind)
}

/** 对象是否是三角网格（`GeoMeshDef`，P176/M5b）。 */
export function isMeshObject(object) {
  return isRecord(object) && object.kind === 'mesh'
}

/** 块族 kind：定义与实例共用 `counters.block`（与 bio-geo 同一口径）。 */
export const GEO_BLOCK_KINDS = Object.freeze(['block-definition', 'block-instance'])

/** 块实例缺省缩放（局部三轴都按 1）。 */
export const GEO_BLOCK_DEFAULT_SCALE = Object.freeze([1, 1, 1])

/** 块实例相似变换的缺省旋转（弧度）。 */
export const GEO_BLOCK_DEFAULT_ROTATION = 0

/** 是否块定义（`blk-N`）。 */
export function isBlockDefinition(object) {
  return isRecord(object) && object.kind === 'block-definition'
}

/** 是否块实例（`bin-N`）。 */
export function isBlockInstance(object) {
  return isRecord(object) && object.kind === 'block-instance'
}

/** 是否块族对象；浏览器/属性面板据此走块分支。 */
export function isBlockObject(object) {
  return isBlockDefinition(object) || isBlockInstance(object)
}

/** 文档里的块定义（保持文档顺序）。 */
export function blockDefinitionsIn(document) {
  if (!isArchDocument(document)) return []
  return document.objects.filter((object) => isBlockDefinition(object))
}

/** 文档里的块实例（保持文档顺序）。 */
export function blockInstancesIn(document) {
  if (!isArchDocument(document)) return []
  return document.objects.filter((object) => isBlockInstance(object))
}

/** 按 id 找块定义；不是定义/不存在返回 undefined。 */
export function findBlockDefinition(document, id) {
  if (!isArchDocument(document) || typeof id !== 'string' || id === '') return undefined
  const object = document.objects.find((candidate) => candidate?.id === id)
  return isBlockDefinition(object) ? object : undefined
}

/** 某块定义当前被多少个实例引用（定义行/属性面板显示）。 */
export function blockDefinitionInstanceCount(document, definitionId) {
  if (!isArchDocument(document) || typeof definitionId !== 'string') return 0
  return document.objects.filter(
    (object) => isBlockInstance(object) && object.definitionId === definitionId,
  ).length
}

/**
 * 块定义向下嵌套的层数：没有内嵌实例 = 0；Assembly（内含 Widget 实例）= 1。
 *
 * 只用于属性面板/浏览器的“嵌套深度”。成环文档（合法文档不会有）按 0 截断，
 * 避免递归爆栈；真正的展开路径另有 `BLOCK_RENDER_MAX_DEPTH` 与环检测。
 */
export function blockDefinitionNestingDepth(document, definitionId, path = new Set(), depth = 0) {
  if (!isArchDocument(document) || typeof definitionId !== 'string' || depth > 32) return 0
  if (path.has(definitionId)) return 0
  const definition = findBlockDefinition(document, definitionId)
  if (definition === undefined) return 0
  const nextPath = new Set(path)
  nextPath.add(definitionId)
  let max = 0
  for (const inner of Array.isArray(definition.objects) ? definition.objects : []) {
    if (!isBlockInstance(inner) || typeof inner.definitionId !== 'string') continue
    max = Math.max(
      max,
      1 + blockDefinitionNestingDepth(document, inner.definitionId, nextPath, depth + 1),
    )
  }
  return max
}

/** 块实例的嵌套深度：直接引用平块 = 1；嵌套两层 = 2。定义缺失按 1。 */
export function blockInstanceNestingDepth(document, instance) {
  if (!isBlockInstance(instance) || typeof instance.definitionId !== 'string') return 0
  return 1 + blockDefinitionNestingDepth(document, instance.definitionId)
}

/** 文档组名（对象在多个组时按文档顺序）；没有返回空数组。 */
function documentGroupNamesForObject(document, objectId) {
  if (!isArchDocument(document) || !Array.isArray(document.groups)) return []
  if (typeof objectId !== 'string' || objectId === '') return []
  return document.groups
    .filter((group) => Array.isArray(group?.objectIds) && group.objectIds.includes(objectId))
    .map((group) => (typeof group.name === 'string' ? group.name.trim() : ''))
    .filter((name) => name !== '')
}

/** 对象 userStrings 的安全副本：只保留字符串值，非表/坏值不伪造。 */
function normalizedUserStrings(value) {
  if (!isRecord(value)) return undefined
  const result = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') continue
    result[key] = entry
  }
  return Object.keys(result).length === 0 ? undefined : result
}

/** 对象 userData 的安全副本：只保留有 pluginId 的条目，不解释内容。 */
function normalizedUserData(value) {
  if (!Array.isArray(value)) return undefined
  const result = []
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.pluginId !== 'string' || entry.pluginId === '') continue
    const row = { pluginId: entry.pluginId }
    if (typeof entry.classId === 'string' && entry.classId !== '') row.classId = entry.classId
    if (typeof entry.className === 'string' && entry.className !== '') row.className = entry.className
    if (typeof entry.dataBase64 === 'string' && entry.dataBase64 !== '') row.dataBase64 = entry.dataBase64
    if (Number.isInteger(entry.archiveVersion)) row.archiveVersion = entry.archiveVersion
    result.push(row)
  }
  return result.length === 0 ? undefined : result
}

function finiteVec3(value, fallback) {
  if (!Array.isArray(value) || value.length < 3) return [...fallback]
  const [x, y, z] = value
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? [x, y, z] : [...fallback]
}

/**
 * 块实例 → 已补缺省的相似变换（与 bio-geo `blockInstanceTransform` 同口径）。
 *
 * 坏字段（手改文档）回落到缺省值：视口宁可画成未旋转/未缩放，也不整片空白。
 */
export function blockInstanceTransform(instance) {
  if (!isRecord(instance)) {
    return { scale: [...GEO_BLOCK_DEFAULT_SCALE], rotation: 0, insert: [0, 0, 0] }
  }
  return {
    scale: finiteVec3(instance.scale, GEO_BLOCK_DEFAULT_SCALE),
    rotation: Number.isFinite(instance.rotation) ? instance.rotation : GEO_BLOCK_DEFAULT_ROTATION,
    insert: finiteVec3(instance.insert, [0, 0, 0]),
  }
}

/** 局部点 → 世界点：缩放 → 绕 Z 旋转 → 平移（与 bio-geo 完全一致）。 */
export function transformBlockPoint(transform, point) {
  if (!Array.isArray(point) || !isRecord(transform)) return null
  const [px, py, pz] = point
  if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return null
  const [sx, sy, sz] = transform.scale ?? GEO_BLOCK_DEFAULT_SCALE
  const cos = Math.cos(transform.rotation ?? 0)
  const sin = Math.sin(transform.rotation ?? 0)
  const x = sx * px
  const y = sy * py
  const z = sz * pz
  const [ix, iy, iz] = transform.insert ?? [0, 0, 0]
  return [ix + cos * x - sin * y, iy + sin * x + cos * y, iz + z]
}

/** 依次套用变换链（数组 **外层在前**）：用于嵌套块展平，不合并变换。 */
function transformBlockPointChain(transforms, point) {
  let current = point
  for (let index = transforms.length - 1; index >= 0; index -= 1) {
    const transformed = transformBlockPoint(transforms[index], current)
    if (transformed === null) return null
    current = transformed
  }
  return current
}

/** 嵌套深度上限：只防御被手改坏的成环文档，合法文档无环。 */
const BLOCK_RENDER_MAX_DEPTH = 32

/**
 * 展开一份块实例 → 世界坐标的**绘制图元**（不写文档、不依赖 three）。
 *
 * 每个图元都带 `kind`（原对象的曲线/面/网格等类型）与已变换的世界几何；
 * 图元不暴露内部对象 id，视口用**实例 id** 注册所有图元，因此点选/框选/
 * 变换永远作用于整块，不会选中定义内部的局部对象（“不直接编辑内部”）。
 *
 * 嵌套块逐层套用 `insert/Rz/scale`，按点链式变换而不是预先合并矩阵：
 * 外层的非等比缩放在嵌套旋转下会产生剪切，预先合并成单一相似变换会失真。
 *
 * @returns {{ok:boolean, primitives:object[], warnings:string[], reason?:string}}
 */
export function expandBlockInstanceGeometry(document, instance) {
  if (!isArchDocument(document) || !isBlockInstance(instance)) {
    return { ok: false, primitives: [], warnings: [], reason: t('cad3d.model.not-a-block-instance-or-the-document-is') }
  }
  const definition = findBlockDefinition(document, instance.definitionId)
  if (definition === undefined) {
    return {
      ok: false,
      primitives: [],
      warnings: [],
      reason: t('cad3d.model.block-instance-p0-references-definition-p1', { p0: instance.id, p1: String(instance.definitionId) }),
    }
  }
  const state = { primitives: [], warnings: [], nextSource: 0 }
  const transforms = [blockInstanceTransform(instance)]
  expandDefinitionPrimitives(
    document,
    definition,
    transforms,
    state,
    new Set([definition.id]),
    0,
  )
  return { ok: true, primitives: state.primitives, warnings: state.warnings }
}

function blockLocalDocument(document, definition) {
  const objects = Array.isArray(definition.objects) ? definition.objects : []
  const localIds = new Set(objects.map((inner) => inner.id))
  return {
    ...document,
    objects: [
      ...objects,
      ...document.objects.filter((object) => !localIds.has(object.id)),
    ],
  }
}

function pushPrimitive(state, primitive) {
  state.nextSource += 1
  state.primitives.push({ ...primitive, sourceIndex: state.nextSource })
}

function expandDefinitionPrimitives(document, definition, transforms, state, path, depth) {
  if (depth > BLOCK_RENDER_MAX_DEPTH) {
    state.warnings.push(t('cad3d.model.block-definition-p0-nests-deeper-than-p1-levels', { p0: definition.id, p1: BLOCK_RENDER_MAX_DEPTH }))
    return
  }
  const localDocument = blockLocalDocument(document, definition)
  const definitionObjects = Array.isArray(definition.objects) ? definition.objects : []
  for (const inner of definitionObjects) {
    if (!isRecord(inner)) continue
    if (inner.kind === 'block-definition') continue
    if (inner.kind === 'block-instance') {
      if (path.has(inner.definitionId)) {
        state.warnings.push(t('cad3d.model.block-definition-p0-contains-a-cyclic-reference', { p0: definition.id, p1: inner.definitionId }))
        continue
      }
      const nested = findBlockDefinition(document, inner.definitionId)
      if (nested === undefined) {
        state.warnings.push(t('cad3d.model.block-instance-p0-references-definition-p1-2', { p0: inner.id, p1: String(inner.definitionId) }))
        continue
      }
      const nextPath = new Set(path)
      nextPath.add(nested.id)
      expandDefinitionPrimitives(
        document,
        nested,
        [...transforms, blockInstanceTransform(inner)],
        state,
        nextPath,
        depth + 1,
      )
      continue
    }
    const primitive = blockPrimitiveOf(localDocument, inner, transforms)
    if (primitive === null) {
      state.warnings.push(t('cad3d.model.p1-p2-inside-block-definition-p0-cannot-be', { p0: definition.id, p1: inner.id, p2: inner.kind }))
      continue
    }
    pushPrimitive(state, primitive)
  }
}

function transformedPoint(transforms, point) {
  return transformBlockPointChain(transforms, point)
}

function transformedPoints(transforms, points) {
  const result = []
  for (const point of points ?? []) {
    const transformed = transformedPoint(transforms, point)
    if (transformed === null) return null
    result.push(transformed)
  }
  return result
}

/** 块内单个普通对象 → 绘制图元；无法显示的类型返回 null（调用方记 warning）。 */
function blockPrimitiveOf(localDocument, object, transforms) {
  if (object.kind === 'point') {
    const position = transformedPoint(transforms, object.point)
    return position === null ? null : { kind: 'point', position }
  }
  if (GEO_CURVE_KINDS.includes(object.kind)) {
    const sampled = sampleCurveObject(localDocument, object)
    if (sampled.points.length === 0) return null
    const segments = transformedPoints(transforms, sampled.points)
    if (segments === null) return null
    return {
      kind: object.kind,
      segments,
      closed: sampled.closed === true,
      length: polylineLength(segments, sampled.closed === true),
    }
  }
  if (isAnnotationKind(object.kind)) {
    const resolved = resolveAnnotation(localDocument, object)
    if (resolved === undefined) return null
    const segments = []
    for (const segment of annotationSegments(localDocument, object)) {
      const from = transformedPoint(transforms, segment[0])
      const to = transformedPoint(transforms, segment[1])
      if (from === null || to === null) return null
      segments.push([from, to])
    }
    const anchor = annotationLabelAnchor(localDocument, object)
    const worldAnchor = anchor === undefined ? null : transformedPoint(transforms, anchor)
    if (worldAnchor === null) return null
    const rotations = transforms.reduce(
      (sum, transform) => sum + (Number.isFinite(transform.rotation) ? transform.rotation : 0),
      0,
    )
    return {
      kind: object.kind,
      segments,
      label: {
        text: annotationLabelText(object, resolved),
        anchor: worldAnchor,
        worldHeight: null,
        pixels: ANNOTATION_LABEL_PIXELS,
        rotation: annotationLabelRotation(object) + rotations,
      },
    }
  }
  if (object.kind === 'planar-surface') {
    const geometry = surfaceGeometryOf(localDocument, object)
    const corners = geometry === null ? null : geometry.corners
    if (!Array.isArray(corners) || corners.length < 3) return null
    const worldCorners = transformedPoints(transforms, corners)
    if (worldCorners === null) return null
    return {
      kind: 'planar-surface',
      corners: worldCorners,
      triangles: polygonTriangles(worldCorners),
      area: polygonArea(worldCorners),
    }
  }
  if (object.kind === 'mesh') {
    const geometry = decodeMeshGeometry(object)
    if (geometry === null) return null
    const positions = new Float32Array(geometry.positions.length)
    for (let index = 0; index + 2 < geometry.positions.length; index += 3) {
      const point = transformedPoint(transforms, [
        geometry.positions[index] ?? 0,
        geometry.positions[index + 1] ?? 0,
        geometry.positions[index + 2] ?? 0,
      ])
      if (point === null) return null
      positions[index] = point[0]
      positions[index + 1] = point[1]
      positions[index + 2] = point[2]
    }
    return {
      kind: 'mesh',
      positions,
      indices: geometry.indices,
      vertexCount: Math.floor(geometry.positions.length / 3),
      triangleCount: Math.floor(geometry.indices.length / 3),
    }
  }
  // 生成曲面（拉伸/旋转/放样/扫掠/trimmed/joined）的显示网格来自内核会话，
  // 文档层没有可直接变换的三角网格；定义里的这类对象在块内暂不画，不伪造。
  return null
}

/** 块实例世界包围盒（由展开图元聚合；定义缺失/坏文档返回 null）。 */
export function blockInstanceBounds(document, instance) {
  if (!isBlockInstance(instance)) return null
  const expanded = expandBlockInstanceGeometry(document, instance)
  if (!expanded.ok) return null
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  let found = false
  const include = (point) => {
    if (point === null) return
    found = true
    if (point[0] < minX) minX = point[0]
    if (point[1] < minY) minY = point[1]
    if (point[2] < minZ) minZ = point[2]
    if (point[0] > maxX) maxX = point[0]
    if (point[1] > maxY) maxY = point[1]
    if (point[2] > maxZ) maxZ = point[2]
  }
  for (const primitive of expanded.primitives) {
    if (primitive.kind === 'point') include(primitive.position)
    else if (primitive.segments !== undefined) {
      for (const segment of primitive.segments ?? []) {
        if (Array.isArray(segment) && segment.length === 2 && Array.isArray(segment[0])) {
          include(segment[0])
          include(segment[1])
        } else include(segment)
      }
    } else if (Array.isArray(primitive.corners)) {
      for (const corner of primitive.corners) include(corner)
    } else if (primitive.positions !== undefined) {
      const positions = primitive.positions
      for (let index = 0; index + 2 < positions.length; index += 3) {
        include([positions[index], positions[index + 1], positions[index + 2]])
      }
    }
  }
  return found ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null
}

/** 圆/椭圆的缺省采样段数：与 bio-geo `DEFAULT_CURVE_SEGMENTS` 一致。 */
const DEFAULT_CURVE_SEGMENTS = 64

/** 三点弧至少 8 段：再少会在 UI 上看出尖角，也影响长度近似的可信度。 */
const MIN_ARC_SEGMENTS = 8

/** 样条每两个拟合点之间至少 8 段细分（9 个采样点，含两端）。 */
const SPLINE_SUBDIVISIONS = 8

/** 来源链递归深度上限：合法文档无环，这里只兜底手改坏的文档（与 bio-geo 同值）。 */
const CURVE_CHAIN_MAX_DEPTH = 32

const TWO_PI = Math.PI * 2

/** 文档容差缺失/非法时的退化判定兜底，与 bio-geo 的 `FALLBACK_TOLERANCE` 同值。 */
const FALLBACK_TOLERANCE = 1e-6

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 是否是一份可绘制的几何文档（字段与 bio-geo 的 `ArchDocument` 一致）。
 *
 * 服务端 P233 起发 **v4**（曲面引用曲线）；v3（曲线自带坐标）、v2（曲线引用点）
 * 与 v1（无图层）仍接受：旧快照/旧脚本按兼容读取，图层相关查询在 v1 上退化，
 * 不需要升级数据才能只读打开。
 */
export function isArchDocument(value) {
  if (!isRecord(value)) return false
  if (value.format !== 'bio-arch' || value.units !== 'm' || !Array.isArray(value.objects)) {
    return false
  }
  if (value.version === 1) return true
  // R2 起文档版本是 **6**（曲线类型化，ADR-0061）；2–5 是历史快照（只读读取），
  // 结构相同。客户端必须接受 6，否则 R2 之后服务端返回的每一份文档都会被
  // 判成“未加载”。
  if (
    value.version !== 2 &&
    value.version !== 3 &&
    value.version !== 4 &&
    value.version !== 5 &&
    value.version !== 6
  ) {
    return false
  }
  return (
    Array.isArray(value.layers) &&
    value.layers.length > 0 &&
    typeof value.currentLayerId === 'string' &&
    value.currentLayerId !== ''
  )
}

/** 文档里的对象总数；没有文档时按 0（状态栏显示 0 而不是 NaN）。 */
export function objectCount(document) {
  return isArchDocument(document) ? document.objects.length : 0
}

/* ── 图层（P171，与 bio-geo query.ts 的 ByLayer 语义对齐） ───────── */

/**
 * 文档里的图层列表。v1 文档没有图层，返回空数组而不是伪造“默认图层”：
 * 面板/命令据此显示“未加载图层”，不会把一个并不存在于文档里的层写进协议。
 */
export function layersOf(document) {
  if (!isArchDocument(document) || !Array.isArray(document.layers)) return []
  return document.layers
}

/** 按 id 取图层；不存在/坏文档返回 undefined。 */
export function findLayer(document, id) {
  if (typeof id !== 'string' || id === '') return undefined
  return layersOf(document).find((layer) => isRecord(layer) && layer.id === id)
}

/** 对象所属图层；v1 文档或坏引用返回 undefined。 */
export function objectLayer(document, object) {
  if (!isRecord(object)) return undefined
  return findLayer(document, object.layerId)
}

/** 图层名称（对象列表/属性面板显示用）；拿不到时返回空串。 */
export function layerNameOf(document, object) {
  const layer = objectLayer(document, object)
  return typeof layer?.name === 'string' ? layer.name : ''
}

/**
 * ByLayer 求值（与 bio-geo `effectiveGeoStyle` 等价）：
 * - visible = 图层可见 **且** 对象没有显式 `visible:false`；
 * - locked  = 图层锁定 **或** 对象显式 `locked:true`；
 * - color   = 对象颜色优先，其次图层颜色；都没有时不写键（交给主题）。
 */
export function effectiveGeoStyle(document, object) {
  const layer = objectLayer(document, object)
  const style = isRecord(object?.style) ? object.style : {}
  const result = {
    visible: (layer?.visible ?? true) && style.visible !== false,
    locked: (layer?.locked ?? false) || style.locked === true,
  }
  const objectColor = typeof style.color === 'string' && style.color !== '' ? style.color : undefined
  const layerColor =
    typeof layer?.color === 'string' && layer.color !== '' ? layer.color : undefined
  const color = objectColor ?? layerColor
  if (color !== undefined) result.color = color
  return result
}

/** ByLayer 可见性（隐藏层对象不画、不拾取）。 */
export function isObjectVisible(document, object) {
  return effectiveGeoStyle(document, object).visible
}

/** ByLayer 锁定（锁定层对象画出来，但不可拾取/编辑）。 */
export function isObjectLocked(document, object) {
  return effectiveGeoStyle(document, object).locked
}

/** 图层上的对象数（与 bio-geo `layerObjectCount` 口径一致，不看可见性）。 */
export function layerObjectCount(document, layerId) {
  if (!isArchDocument(document) || typeof layerId !== 'string' || layerId === '') return 0
  return document.objects.filter((object) => object?.layerId === layerId).length
}

/** 文档的当前图层；v1/坏文档返回 undefined。 */
export function currentLayer(document) {
  if (!isArchDocument(document)) return undefined
  if (document.version !== 2 && document.version !== 3) return undefined
  return findLayer(document, document.currentLayerId)
}

/**
 * 图层面板行：按 `order` 排序（同 order 保持文档顺序），带对象数与当前层标记。
 *
 * 面板只读这个结构，不再自己数对象——统计口径与 bio-geo 的
 * `layerObjectCount` 保持一份实现。
 */
export function layerRows(document) {
  const layers = layersOf(document)
  const currentId = document?.currentLayerId
  return layers
    .map((layer, index) => ({
      index,
      layer,
    }))
    .sort((a, b) => {
      const orderA = Number.isFinite(a.layer?.order) ? a.layer.order : a.index
      const orderB = Number.isFinite(b.layer?.order) ? b.layer.order : b.index
      return orderA === orderB ? a.index - b.index : orderA - orderB
    })
    .map(({ layer }) => {
      const row = {
        id: layer.id,
        name: typeof layer.name === 'string' ? layer.name : '',
        visible: layer.visible !== false,
        locked: layer.locked === true,
        order: Number.isFinite(layer.order) ? layer.order : 0,
        count: layerObjectCount(document, layer.id),
        current: layer.id === currentId,
      }
      if (typeof layer.color === 'string' && layer.color !== '') row.color = layer.color
      return row
    })
}

/**
 * 删除图层时可迁移的目标层：排除被删层自身，按图层面板的顺序返回
 * `{id, name, count}`。
 *
 * 入参就是 {@link layerRows} 的输出（面板行已经数好对象数），这里不再重算，
 * 避免"对话框里的 N"和"面板上的 N"出现两套口径。返回新对象，调用方可以直接
 * 当 `<option>` 数据源；非法/缺失字段的条目跳过而不是抛异常。
 */
export function layerDeleteTargets(layers, layerId) {
  if (!Array.isArray(layers)) return []
  const excluded = typeof layerId === 'string' ? layerId : ''
  const rows = []
  for (let index = 0; index < layers.length; index += 1) {
    const layer = layers[index]
    if (!isRecord(layer)) continue
    const id = typeof layer.id === 'string' ? layer.id : ''
    if (id === '' || id === excluded) continue
    const count = Number.isFinite(layer.count) && layer.count > 0 ? Math.floor(layer.count) : 0
    rows.push({
      id,
      name: typeof layer.name === 'string' ? layer.name : '',
      count,
      order: Number.isFinite(layer.order) ? layer.order : index,
      index,
    })
  }
  rows.sort((a, b) => (a.order === b.order ? a.index - b.index : a.order - b.order))
  return rows.map(({ id, name, count }) => ({ id, name, count }))
}

/**
 * 删除图层的请求体：空层不带 `moveTo`；有对象时**必须**给出目标层，而且不能
 * 指向被删层自己。
 *
 * 返回 `{ok:true,payload}` 或 `{ok:false,message}`（而不是抛异常），对话框可以
 * 直接把 message 放进内联错误条；服务端 409 是第二道闸门，不是唯一入口。
 */
export function buildDeleteLayerPayload(layer, moveTo) {
  const id = typeof layer?.id === 'string' ? layer.id.trim() : ''
  if (id === '') return { ok: false, message: t('cad3d.model.deleting-a-layer-requires-a-layer-id') }
  const count = Number.isFinite(layer?.count) && layer.count > 0 ? Math.floor(layer.count) : 0
  if (count === 0) return { ok: true, payload: { id } }
  const target = typeof moveTo === 'string' ? moveTo.trim() : ''
  if (target === '') {
    return { ok: false, message: t('cad3d.model.the-layer-has-p0-objects-choose-a-migration', { p0: count }) }
  }
  if (target === id) return { ok: false, message: t('cad3d.model.the-migration-target-cannot-be-the-layer-being') }
  return { ok: true, payload: { id, moveTo: target } }
}

/** 按图层分组（保持文档顺序）；用于“层级视图”与统计测试。 */
export function groupObjectsByLayer(document) {
  if (!isArchDocument(document)) return []
  const groups = new Map()
  for (const layer of layersOf(document)) {
    groups.set(layer.id, { id: layer.id, name: layer.name, objects: [] })
  }
  for (const object of document.objects) {
    const group = groups.get(object?.layerId)
    if (group !== undefined) group.objects.push(object)
  }
  return [...groups.values()]
}

function vec(value) {
  if (!Array.isArray(value) || value.length < 3) return undefined
  const [x, y, z] = value
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return undefined
  return [x, y, z]
}

function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function scale(a, factor) {
  return [a[0] * factor, a[1] * factor, a[2] * factor]
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

/** 向量长度（m）。 */
export function lengthOf(vector) {
  return Math.hypot(vector[0], vector[1], vector[2])
}

/** 两点距离（m）。 */
export function distance(a, b) {
  return lengthOf(subtract(a, b))
}

/** 折线长度；`closed` 时把回边也算上，与 bio-geo 的 `polylineLength` 口径一致。 */
export function polylineLength(vertices, closed = false) {
  if (!Array.isArray(vertices) || vertices.length < 2) return 0
  let total = 0
  for (let index = 1; index < vertices.length; index += 1) {
    const previous = vertices[index - 1]
    const current = vertices[index]
    if (previous === undefined || current === undefined) return 0
    total += distance(previous, current)
  }
  if (closed) total += distance(vertices[vertices.length - 1], vertices[0])
  return total
}

/** 三点平行四边形面积：|(u-origin) × (v-origin)|（m²）。 */
export function surfaceArea(origin, u, v) {
  return lengthOf(cross(subtract(u, origin), subtract(v, origin)))
}

function resolvePoint(document, id) {
  if (!isArchDocument(document)) return undefined
  const object = document.objects.find((candidate) => candidate?.id === id)
  if (object === undefined || object.kind !== 'point') return undefined
  return vec(object.point)
}

/**
 * 曲线自带坐标（v3）与旧点引用（v1/v2）的统一读取。
 *
 * P231 起 line/polyline/circle/arc/ellipse/spline/nurbs 的几何点直接是 `[x,y,z]`；
 * 旧文档/旧命令仍可能给 `pt-N` 点 id。客户端两者都认：坐标直接返回，字符串走
 * `resolvePoint`。新文档不再写点引用，所以这里只是兼容层，不是存储格式。
 */
function curvePoint(document, value) {
  if (Array.isArray(value)) return vec(value)
  if (typeof value !== 'string') return undefined
  return resolvePoint(document, value)
}

function curvePointsOf(document, values) {
  if (!Array.isArray(values)) return undefined
  const points = []
  for (const value of values) {
    const point = curvePoint(document, value)
    if (point === undefined) return undefined
    points.push(point)
  }
  return points
}

/**
 * 文档对象 id → 对象索引（P301）。
 *
 * 为什么需要：选择/框选/功能区刷新会在一次交互里对同一份文档按 id 查成百上千
 * 次（100 条命令 × 每次选中对象）。原来每次都 `objects.find()`，10 万曲线全选
 * 变成 O(n²)——实测 1 万条全选 25 s。文档在客户端是**整体替换**的（服务端返回
 * 新 doc，客户端只读），所以可以按 `objects` 数组缓存一份 Map；数组被替换时
 * WeakMap 自然失效。
 *
 * 缓存键用 `objects` 数组而不是 document：有的调用方会构造 `{...doc, objects}`
 * 的浅拷贝，键换成数组仍然命中同一份内容。长度变化（原地增删）会重建，
 * 覆盖测试/脚本里“同一数组追加对象”的用法；元素内容原地替换不在产品路径里。
 */
const OBJECT_ID_INDEX = new WeakMap()

function objectIdIndex(objects) {
  const cached = OBJECT_ID_INDEX.get(objects)
  if (cached !== undefined && cached.length === objects.length) return cached.map
  const map = new Map()
  for (const object of objects) {
    if (object === null || object === undefined) continue
    const id = object.id
    // 重复 id：与 `Array.prototype.find` 一致，保留第一个。
    if (typeof id === 'string' && !map.has(id)) map.set(id, object)
  }
  OBJECT_ID_INDEX.set(objects, { map, length: objects.length })
  return map
}

/**
 * 按 id 取对象（含防御性判断；文档平时由服务端校验）。
 *
 * 小文档（< 64）直接线性扫描：省掉 Map 构建，也不会把一次性的临时文档留在
 * 缓存里；大文档走索引，把“每选一次都全表扫”变成 O(1)。
 */
export function findObject(document, id) {
  if (!isArchDocument(document)) return undefined
  const objects = document.objects
  if (!Array.isArray(objects)) return undefined
  if (objects.length < 64) return objects.find((object) => object?.id === id)
  // 非字符串 id 不可能是合法对象 id；但在大文档上仍退回线性扫描，
  // 保持与原 `Array.find` 完全一致的畸形输入行为（防御性契约）。
  if (typeof id !== 'string' || id === '') {
    return objects.find((object) => object?.id === id)
  }
  return objectIdIndex(objects).get(id)
}

/* ── 曲面引用解析（P172：文档侧，不含内核） ───────────────────── */

function resolvePointRefs(document, ids) {
  if (!Array.isArray(ids)) return null
  const points = []
  for (const id of ids) {
    const point = resolvePoint(document, id)
    if (point === undefined) return null
    points.push(point)
  }
  return points
}

/* ── 曲面引用曲线（v4）：曲线 → 闭合多边形 / 开放折线 ─────────────── */

function findCurveObject(document, id) {
  const object = findObject(document, id)
  if (object === undefined) return undefined
  return GEO_CURVE_KINDS.includes(object.kind) ? object : undefined
}

/**
 * 闭合曲线 → 多边形顶点（不重复首点）；开放/不可闭合曲线返回 null。
 *
 * 闭合语义来自 `primitive`（圆/椭圆天然闭合，折线/样条看 `closed`）；没有
 * 可用提示的自由 NURBS 用采样首尾是否重合兜底。
 */
export function closedCurvePolygon(document, def) {
  if (!isRecord(def)) return null
  if (isTypedCurveKind(def.kind) && def.kind !== 'nurbs-curve') {
    const shape = curveShapeOf(def)
    if (shape === undefined || !curveShapeIsClosed(shape)) return null
    const sampled = sampleCurveShape(shape)
    return stripClosingDuplicate(sampled.points)
  }
  if (def.kind !== 'nurbs-curve') return null
  const primitive = curvePrimitiveOf(def)
  if (primitive !== undefined) {
    if (primitive.kind === 'polyline') {
      if (primitive.closed !== true || primitive.vertices.length < 3) return null
      return primitive.vertices.map((point) => vec(point))
    }
    if (
      primitive.kind === 'circle' ||
      primitive.kind === 'ellipse' ||
      (primitive.kind === 'spline' && primitive.closed === true)
    ) {
      const sampled = sampleCurveObject(document, def)
      return stripClosingDuplicate(sampled.points)
    }
    return null
  }
  const sampled = sampleCurveObject(document, def)
  if (sampled.closed !== true) return null
  return stripClosingDuplicate(sampled.points)
}

/** 去掉采样环重复的末点；首末距离可忽略时视为同一点。 */
function stripClosingDuplicate(points) {
  if (!Array.isArray(points) || points.length < 3) return null
  const first = points[0]
  const last = points[points.length - 1]
  if (first === undefined || last === undefined) return null
  const closed = distance(first, last) <= 1e-6
  return closed ? points.slice(0, -1) : points
}

export function closedPolygonById(document, id) {
  const object = findCurveObject(document, id)
  return object === undefined ? null : closedCurvePolygon(document, object)
}

/** 路径/边界曲线 → 折线顶点（闭合曲线去掉重复末点；≥2 点）。 */
function wirePointsById(document, id) {
  const object = findCurveObject(document, id)
  if (object === undefined) return null
  const sampled = sampleCurveObject(document, object)
  const points =
    sampled.closed === true ? stripClosingDuplicate(sampled.points) : sampled.points
  if (points === null || points.length < 2) return null
  return points
}

/** 多边形面积（Newell，任意 3D 平面多边形）；顶点不足 3 返回 0。 */
export function polygonArea(points) {
  if (!Array.isArray(points) || points.length < 3) return 0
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
  return Math.hypot(x, y, z) / 2
}

/** 多边形法向（单位向量；退化返回 null）。 */
function polygonNormal(points) {
  if (!Array.isArray(points) || points.length < 3) return null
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
  return normalizeVector([x, y, z])
}

/**
 * 曲面对象的**几何引用解析**：v4 曲线引用与 v3 点引用都认。
 *
 * 返回结构给定义签名/对象中心/属性摘要共用；任何引用缺失/坐标非法返回 null——
 * 坏文档不能让面板或视口抛异常，由服务端 `surface-spec` 报可读错误。
 *
 * v4 形状：
 * - planar：`{boundaries: Vec3[][], corners: Vec3[]}`（外边界 + 洞）；
 * - extrude/revolve：`{profile: Vec3[], ...}`；
 * - loft：`{sections: Vec3[][]}`；
 * - sweep：`{profile: Vec3[], path: Vec3[]}`；
 * - patch：`{boundaries: Vec3[][]}`；
 * - trimmed：`{source: geometry, cutters: Vec3[][], keep}`；
 * - joined：`{sources: geometry[]}`；
 * - offset/shell：`{source: geometry, distance/thickness}`（S4，历史曲线链）。
 */
export function surfaceGeometryOf(document, object, depth = 0) {
  if (!isRecord(object) || depth > CURVE_CHAIN_MAX_DEPTH) return null
  switch (object.kind) {
    case 'nurbs-surface': {
      // 几何签名必须包含极点/权/节点/闭合：拖一个极点就要重建内核面。
      const poles = Array.isArray(object.poles) ? object.poles : []
      const valid =
        poles.length >= 2 &&
        poles.every((row) => Array.isArray(row) && row.length >= 2) &&
        new Set(poles.map((row) => row.length)).size === 1
      if (!valid) return null
      const geometry = {
        kind: object.kind,
        degreeU: object.degreeU,
        degreeV: object.degreeV,
        poles: poles.map((row) => row.map((point) => [point[0], point[1], point[2]])),
        closedU: object.closedU === true,
        closedV: object.closedV === true,
      }
      if (Array.isArray(object.weights)) {
        geometry.weights = object.weights.map((row) => [...row])
      }
      return geometry
    }
    case 'planar-surface': {
      if (Array.isArray(object.boundaries)) {
        if (object.boundaries.length === 0) return null
        const boundaries = []
        for (const id of object.boundaries) {
          const polygon = closedPolygonById(document, id)
          if (polygon === null) return null
          boundaries.push(polygon)
        }
        return { kind: object.kind, boundaries, corners: boundaries[0] }
      }
      const origin = resolvePoint(document, object.origin)
      const u = resolvePoint(document, object.u)
      const v = resolvePoint(document, object.v)
      if (origin === undefined || u === undefined || v === undefined) return null
      const diagonal = add(subtract(u, origin), subtract(v, origin))
      return {
        kind: object.kind,
        origin,
        u,
        v,
        corners: [origin, u, add(origin, diagonal), v],
      }
    }
    case 'extrude-surface': {
      if (typeof object.profile === 'string') {
        const profile = closedPolygonById(document, object.profile)
        const vector = vec(object.vector)
        if (profile === null || vector === undefined) return null
        return { kind: object.kind, profile, vector }
      }
      const profile = resolvePointRefs(document, object.profile)
      const vector = vec(object.vector)
      if (profile === null || vector === undefined) return null
      return { kind: object.kind, profile, vector }
    }
    case 'revolve-surface': {
      const profile =
        typeof object.profile === 'string'
          ? closedPolygonById(document, object.profile)
          : resolvePointRefs(document, object.profile)
      const axisOrigin = vec(object.axisOrigin)
      const axisDirection = vec(object.axisDirection)
      if (profile === null || axisOrigin === undefined || axisDirection === undefined) return null
      if (!Number.isFinite(object.angle)) return null
      return { kind: object.kind, profile, axisOrigin, axisDirection, angle: object.angle }
    }
    case 'loft-surface': {
      if (!Array.isArray(object.sections)) return null
      const sections = []
      for (const section of object.sections) {
        const points =
          typeof section === 'string'
            ? closedPolygonById(document, section)
            : resolvePointRefs(document, section)
        if (points === null) return null
        sections.push(points)
      }
      return { kind: object.kind, sections }
    }
    case 'sweep-surface': {
      if (typeof object.rail === 'string' || typeof object.profile === 'string') {
        const profile = closedPolygonById(document, object.profile)
        const path = wirePointsById(document, object.rail)
        if (profile === null || path === null) return null
        return { kind: object.kind, profile, path }
      }
      const profile = resolvePointRefs(document, object.profile)
      const path = resolvePointRefs(document, object.path)
      if (profile === null || path === null) return null
      return { kind: object.kind, profile, path }
    }
    case 'patch-surface': {
      if (!Array.isArray(object.boundaries)) return null
      const boundaries = []
      for (const boundary of object.boundaries) {
        const points =
          typeof boundary === 'string'
            ? wirePointsById(document, boundary)
            : resolvePointRefs(document, boundary)
        if (points === null) return null
        boundaries.push(points)
      }
      return { kind: object.kind, boundaries }
    }
    case 'trimmed-surface': {
      if (object.keep !== 'inside' && object.keep !== 'outside') return null
      const source = findObject(document, object.source)
      if (source === undefined) return null
      const sourceGeometry = surfaceGeometryOf(document, source, depth + 1)
      if (sourceGeometry === null) return null
      if (!Array.isArray(object.cutters) || object.cutters.length === 0) return null
      const cutters = []
      for (const id of object.cutters) {
        const polygon = closedPolygonById(document, id)
        if (polygon === null) return null
        cutters.push(polygon)
      }
      return { kind: object.kind, keep: object.keep, source: sourceGeometry, cutters }
    }
    case 'joined-surface': {
      if (!Array.isArray(object.sources) || object.sources.length < 2) return null
      const sources = []
      for (const id of object.sources) {
        const source = findObject(document, id)
        if (source === undefined) return null
        const geometry = surfaceGeometryOf(document, source, depth + 1)
        if (geometry === null) return null
        sources.push(geometry)
      }
      return { kind: object.kind, sources }
    }
    case 'offset-surface': {
      if (!Number.isFinite(object.distance) || object.distance === 0) return null
      const source = findObject(document, object.source)
      if (source === undefined) return null
      const geometry = surfaceGeometryOf(document, source, depth + 1)
      if (geometry === null) return null
      return { kind: object.kind, source: geometry, distance: object.distance }
    }
    case 'shell-surface': {
      if (!Number.isFinite(object.thickness) || object.thickness <= 0) return null
      const source = findObject(document, object.source)
      if (source === undefined) return null
      const geometry = surfaceGeometryOf(document, source, depth + 1)
      if (geometry === null) return null
      return { kind: object.kind, source: geometry, thickness: object.thickness }
    }
    case 'polysurface': {
      // 自包含 BRep：文档层能给的“几何”只有保存下来的包围盒/面积；显示网格
      // 由 buildDrawData 直接解码（不走这里）。
      const bounds = boundsOfStoredPolySurface(object)
      if (bounds === null) return null
      return { kind: 'polysurface', bounds, area: object.area }
    }
    default:
      return null
  }
}

/** 曲线引用解析出的闭合多边形点数；解析不出返回 0。 */
function closedPolygonCount(document, id) {
  const polygon = document === undefined ? null : closedPolygonById(document, id)
  return polygon === null ? 0 : polygon.length
}

/**
 * 曲面对象的轮廓点数（面板「轮廓点数」）。
 *
 * 兼容两种调用：旧代码 `surfaceProfileCount(object)`（只能读点引用数组长度）；
 * 新代码 `surfaceProfileCount(document, object)`（能解析曲线引用并给出真实点数）。
 * 放样/patch 有多个环，按所有环的点数求和——面板同时显示环数才完整。
 */
export function surfaceProfileCount(documentOrObject, maybeObject) {
  const document = maybeObject === undefined ? undefined : documentOrObject
  const object = maybeObject === undefined ? documentOrObject : maybeObject
  if (!isRecord(object)) return 0
  switch (object.kind) {
    case 'nurbs-surface':
      return Array.isArray(object.poles)
        ? object.poles.reduce(
            (total, row) => total + (Array.isArray(row) ? row.length : 0),
            0,
          )
        : 0
    case 'planar-surface':
      if (Array.isArray(object.boundaries)) {
        let total = 0
        for (const id of object.boundaries) total += closedPolygonCount(document, id)
        return total
      }
      return 3
    case 'extrude-surface':
    case 'revolve-surface':
    case 'sweep-surface':
      if (typeof object.profile === 'string') return closedPolygonCount(document, object.profile)
      return Array.isArray(object.profile) ? object.profile.length : 0
    case 'loft-surface': {
      if (!Array.isArray(object.sections)) return 0
      let total = 0
      for (const section of object.sections) {
        total +=
          typeof section === 'string'
            ? closedPolygonCount(document, section)
            : Array.isArray(section)
              ? section.length
              : 0
      }
      return total
    }
    case 'patch-surface': {
      if (!Array.isArray(object.boundaries)) return 0
      let total = 0
      for (const boundary of object.boundaries) {
        if (typeof boundary === 'string') {
          const object2 = document === undefined ? undefined : findCurveObject(document, boundary)
          const wire = object2 === undefined ? null : wirePointsById(document, boundary)
          total += wire === null ? 0 : wire.length
        } else if (Array.isArray(boundary)) {
          total += boundary.length
        }
      }
      return total
    }
    case 'trimmed-surface': {
      if (!Array.isArray(object.cutters)) return 0
      let total = 0
      for (const id of object.cutters) total += closedPolygonCount(document, id)
      return total
    }
    case 'joined-surface':
      return Array.isArray(object.sources) ? object.sources.length : 0
    case 'polysurface':
      return Array.isArray(object.sources) ? object.sources.length : 0
    case 'offset-surface':
    case 'shell-surface': {
      const source = document === undefined ? undefined : findObject(document, object.source)
      return source === undefined ? 0 : surfaceProfileCount(document, source)
    }
    default:
      return 0
  }
}

/**
 * 曲面定义签名：引用曲线坐标/生成参数/来源链变化都会改变它。
 *
 * `geo-surface-session` 用它判断"只重建变化的曲面"，避免每个会话事件都
 * 重新 POST create/tessellate；签名只看几何（不含 style/name/layer），
 * 改颜色/改名不需要重建内核。
 */
export function surfaceDefinitionSignature(document, object) {
  const geometry = surfaceGeometryOf(document, object)
  if (geometry === null) return 'incomplete'
  // 方向翻转是表示层选项，不改坐标；必须进签名，否则翻转后不会重建内核面。
  const flipped = isRecord(object?.options) && object.options.flipped === true
  return JSON.stringify(flipped ? { geometry, flipped } : geometry)
}

/** 平面多边形 → 三角形（顶扇形；四边面保持 0–2 对角线两三角）。 */
function polygonTriangles(points) {
  if (!Array.isArray(points) || points.length < 3) return []
  const triangles = []
  for (let index = 1; index + 1 < points.length; index += 1) {
    triangles.push([points[0], points[index], points[index + 1]])
  }
  return triangles
}

/** 曲面几何引用扁平成点数组（对象中心/包围盒用）；来源链递归展开。 */
function surfaceGeometryPoints(geometry) {
  switch (geometry.kind) {
    case 'nurbs-surface':
      // B 样条曲面落在控制网凸包内：极点就是最紧的文档层取景上界。
      return geometry.poles.flat()
    case 'planar-surface':
      // v4 有 boundaries（外边界+洞）；v3 只有 corners。
      if (Array.isArray(geometry.boundaries)) return geometry.boundaries.flat()
      return Array.isArray(geometry.corners) ? geometry.corners : []
    case 'extrude-surface':
    case 'revolve-surface':
      return geometry.profile
    case 'loft-surface':
      return geometry.sections.flat()
    case 'sweep-surface':
      return [...geometry.profile, ...geometry.path]
    case 'patch-surface':
      return geometry.boundaries.flat()
    case 'trimmed-surface':
      return [...surfaceGeometryPoints(geometry.source), ...geometry.cutters.flat()]
    case 'joined-surface':
      return geometry.sources.flatMap((source) => surfaceGeometryPoints(source))
    case 'offset-surface':
    case 'shell-surface':
      return surfaceGeometryPoints(geometry.source)
    case 'polysurface': {
      const points = []
      const { min, max } = geometry.bounds
      for (const x of [min[0], max[0]]) {
        for (const y of [min[1], max[1]]) {
          for (const z of [min[2], max[2]]) points.push([x, y, z])
        }
      }
      return points
    }
    default:
      return []
  }
}

/** 读取多重曲面保存的包围盒（坏字段返回 null，不猜）。 */
function boundsOfStoredPolySurface(object) {
  if (!isRecord(object.bounds)) return null
  const min = vec(object.bounds.min)
  const max = vec(object.bounds.max)
  if (min === undefined || max === undefined) return null
  return { min, max }
}


/**
 * 中性 B-Rep 的包围盒（M1-B2）。
 *
 * 文档 `bounds` 是导入时按顶点/控制点算好的保守框；坏文档缺字段时回退到
 * mesh 顶点范围。两处都没有就返回 null，让调用方跳过而不是画一个 0 尺寸盒子。
 */
function boundsOfBrepObject(object) {
  const stored = isRecord(object) ? object.bounds : undefined
  if (isRecord(stored) && vec(stored.min) !== undefined && vec(stored.max) !== undefined) {
    return { min: [...stored.min], max: [...stored.max] }
  }
  const mesh = isRecord(object) ? object.mesh : undefined
  if (!isRecord(mesh) || !Array.isArray(mesh.positions) || mesh.positions.length < 3) return null
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let index = 0; index + 2 < mesh.positions.length; index += 3) {
    const x = mesh.positions[index]
    const y = mesh.positions[index + 1]
    const z = mesh.positions[index + 2]
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  if (!(maxX >= minX)) return null
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

/** B-Rep 可选显示网格缓存 → 视口几何；没有/坏掉返回 null（回退 bbox 占位）。 */
function brepMeshGeometry(object) {
  const mesh = isRecord(object) ? object.mesh : undefined
  if (!isRecord(mesh)) return null
  const positions = Array.isArray(mesh.positions) ? mesh.positions : null
  const indices = Array.isArray(mesh.indices) ? mesh.indices : null
  if (positions === null || indices === null) return null
  if (positions.length < 9 || indices.length < 3) return null
  if (!positions.every((value) => Number.isFinite(value))) return null
  return { positions, indices }
}

/**
 * 显示缓存（三角化调度器）里的网格 → 视口几何。
 *
 * 与文档 `object.mesh` 的区别：缓存网格自带法向（geom-mesh 已算面积加权法向），
 * 坏数组返回 `null` 让调用方回退 bbox 占位；不在这里伪造/修补部分几何。
 */
function brepMeshFromCache(value) {
  if (!isRecord(value)) return null
  const positions = Array.isArray(value.positions) ? value.positions : null
  const indices = Array.isArray(value.indices) ? value.indices : null
  if (positions === null || indices === null) return null
  if (positions.length < 9 || positions.length % 3 !== 0) return null
  if (indices.length < 3 || indices.length % 3 !== 0) return null
  if (!positions.every((entry) => Number.isFinite(entry))) return null
  if (!indices.every((entry) => Number.isSafeInteger(entry) && entry >= 0)) return null
  const normals =
    Array.isArray(value.normals) && value.normals.length === positions.length
      ? value.normals
      : undefined
  return { positions, indices, ...(normals === undefined ? {} : { normals }) }
}

/** bbox 12 条边的扁平点序列（addSegments 每 2 个点一段）。 */
function boundsWireSegments(bounds) {
  const { min, max } = bounds
  const [x0, y0, z0] = min
  const [x1, y1, z1] = max
  const corners = [
    [x0, y0, z0],
    [x1, y0, z0],
    [x1, y1, z0],
    [x0, y1, z0],
    [x0, y0, z1],
    [x1, y0, z1],
    [x1, y1, z1],
    [x0, y1, z1],
  ]
  const pairs = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ]
  const segments = []
  for (const [a, b] of pairs) {
    segments.push(corners[a], corners[b])
  }
  return segments
}


function boundsOfPoints(points) {
  if (!Array.isArray(points) || points.length === 0) return null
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

/* ── 曲线采样（与 bio-geo query.ts 数值对齐） ─────────────────── */

function normalizeVector(vector) {
  const vectorLength = lengthOf(vector)
  if (!(vectorLength > 0)) return undefined
  return [vector[0] / vectorLength, vector[1] / vectorLength, vector[2] / vectorLength]
}

/**
 * 由法向构造右手正交基 (u, v, n)：
 * 优先拿 +Y 当参考轴，法向接近 ±Y 时改用 +X。规则与 bio-geo `planeBasis`
 * 完全一致——同一文档反复读取必须得到同一组采样点，否则客户端会闪。
 */
export function planeBasis(normal) {
  const n = normalizeVector(normal)
  if (n === undefined) return { u: [1, 0, 0], v: [0, 1, 0] }
  const reference = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  const u = normalizeVector(cross(reference, n)) ?? [1, 0, 0]
  const v = cross(n, u)
  return { u, v }
}

function normalizeAngle(angle) {
  const wrapped = angle % TWO_PI
  return wrapped < 0 ? wrapped + TWO_PI : wrapped
}

/** 逆时针扫角 (0, 2π]：与 `bio-geo` 的 `positiveSweep` 完全同口径。 */
function positiveSweep(startAngle, endAngle) {
  const sweep = (endAngle - startAngle) % TWO_PI
  return sweep <= 0 ? sweep + TWO_PI : sweep
}

/**
 * 弧提示 → 起点/经过点/终点与扫角（属性面板与三点弧预览共用）。
 * 退化输入返回 `undefined`，不抛异常。
 */
function primitiveArcPoints(primitive) {
  const center = vec(primitive?.center)
  const normal = primitive === undefined ? undefined : vec(primitive.normal)
  if (center === undefined || normal === undefined) return undefined
  if (!(primitive.radius > 0)) return undefined
  const unitNormal = normalizeVector(normal)
  if (unitNormal === undefined) return undefined
  const sweep = positiveSweep(primitive.startAngle, primitive.endAngle)
  const basis = planeBasis(unitNormal)
  const at = (angle) =>
    pointOnEllipse(center, basis, primitive.radius, primitive.radius, 0, angle)
  return {
    start: at(primitive.startAngle),
    through: at(primitive.startAngle + sweep / 2),
    end: at(primitive.startAngle + sweep),
    sweep,
    normal: unitNormal,
  }
}

function segmentCountValue(maxSegments, fallback) {
  if (maxSegments === undefined || !Number.isFinite(maxSegments)) return fallback
  return Math.max(3, Math.floor(maxSegments))
}

function pointOnEllipse(center, basis, majorRadius, minorRadius, rotation, angle) {
  const cosRotation = Math.cos(rotation)
  const sinRotation = Math.sin(rotation)
  // 绕法向旋转后长轴方向 u' = cosθ·u + sinθ·v；短轴 v' = n × u'。
  const majorAxis = add(scale(basis.u, cosRotation), scale(basis.v, sinRotation))
  const minorAxis = cross(cross(basis.u, basis.v), majorAxis)
  return add(
    center,
    add(
      scale(majorAxis, majorRadius * Math.cos(angle)),
      scale(minorAxis, minorRadius * Math.sin(angle)),
    ),
  )
}

function sampleEllipsePoints(center, normal, majorRadius, minorRadius, rotation, segments) {
  const basis = planeBasis(normal)
  const points = []
  // 闭合曲线：0..segments 含首尾，共 segments 段、segments+1 个点。
  for (let index = 0; index <= segments; index += 1) {
    const angle = (TWO_PI * index) / segments
    points.push(pointOnEllipse(center, basis, majorRadius, minorRadius, rotation, angle))
  }
  return points
}

/**
 * 三点定圆 + 三点定弧 → 弧提示（曲线统一后客户端只发 primitive）。
 * 算法与 bio-geo `arcGeometry` 逐行一致：
 * 1. 圆心 = 三角形外心（用叉积求，避免 2D 投影带来的平面假设）；
 * 2. 法向取 `(through−start)×(end−start)`，这个方向天然让
 *    start→through→end 成为绕法向的逆时针顺序，`sweep = normalize(endAngle − startAngle)`；
 * 3. 浮点噪声下若 through 不落在 (0, sweep)，翻转法向重算。
 * 退化输入（三点共线/重合）返回 undefined，由服务端校验负责报错。
 */
export function arcPrimitiveFromPoints(start, through, end, tolerance = FALLBACK_TOLERANCE) {
  if (!Array.isArray(start) || !Array.isArray(through) || !Array.isArray(end)) return undefined
  if (!Number.isFinite(tolerance) || !(tolerance >= 0)) return undefined

  const ab = subtract(through, start)
  const ac = subtract(end, start)
  const rawNormal = cross(ab, ac)
  const rawNormalLength = lengthOf(rawNormal)
  // 与校验器的退化阈值同源：叉积长度不超过容差时，圆心在数值上不可信。
  if (!(rawNormalLength > tolerance)) return undefined

  // 外心：解 d·ab = |ab|²/2、d·ac = |ac|²/2（d = center − start）。
  const abLengthSq = dot(ab, ab)
  const acLengthSq = dot(ac, ac)
  const denominator = 2 * rawNormalLength * rawNormalLength
  const offset = scale(
    add(scale(cross(rawNormal, ab), acLengthSq), scale(cross(ac, rawNormal), abLengthSq)),
    1 / denominator,
  )
  const center = add(start, offset)
  const radius = lengthOf(offset)
  if (!(radius > tolerance)) return undefined

  const unitNormal = scale(rawNormal, 1 / rawNormalLength)
  const startVector = subtract(start, center)
  const throughVector = subtract(through, center)
  const endVector = subtract(end, center)

  for (const candidate of [unitNormal, scale(unitNormal, -1)]) {
    const basis = planeBasis(candidate)
    const startAngle = Math.atan2(dot(startVector, basis.v), dot(startVector, basis.u))
    const throughAngle = Math.atan2(dot(throughVector, basis.v), dot(throughVector, basis.u))
    const endAngle = Math.atan2(dot(endVector, basis.v), dot(endVector, basis.u))
    const sweep = normalizeAngle(endAngle - startAngle)
    const throughOffset = normalizeAngle(throughAngle - startAngle)
    if (sweep > 0 && throughOffset > 0 && throughOffset < sweep) {
      return {
        kind: 'arc',
        center,
        normal: candidate,
        radius,
        startAngle,
        endAngle: startAngle + sweep,
        sweep,
      }
    }
  }
  return undefined
}

function polylineVerticesOf(document, def) {
  return curvePointsOf(document, def.points)
}

function splineFitPointsOf(document, def) {
  return curvePointsOf(document, def.fitPoints)
}

/**
 * NURBS 极点：`controlPoints` 是点引用，解析失败（缺引用/坏坐标）时 undefined。
 *
 * 与样条拟合点同一规则：坏文档只让这一条曲线不画，不能让整片视口空白。
 */
function nurbsPolesOf(document, def) {
  return curvePointsOf(document, def.controlPoints)
}

function sampleSplinePoints(document, def) {
  return sampleSplineFromPoints(splineFitPointsOf(document, def), def.closed === true)
}

/**
 * 过拟合点的 centripetal Catmull-Rom 采样（提示与自由曲线共用；数值与
 * `bio-geo` 的 `sampleSpline` 对齐）。`fits` 不合法时返回空数组，不抛异常。
 */
function sampleSplineFromPoints(fits, closed) {
  if (!Array.isArray(fits) || fits.length < 2) return []
  const count = fits.length
  if (closed && count < 3) return []

  const points = [fits[0]]
  const reflect = (pivot, other) => [
    2 * pivot[0] - other[0],
    2 * pivot[1] - other[1],
    2 * pivot[2] - other[2],
  ]

  const spans = closed ? count : count - 1
  for (let index = 0; index < spans; index += 1) {
    const p1 = fits[index]
    const p2 = fits[(index + 1) % count]
    if (p1 === undefined || p2 === undefined) return []
    let p0
    let p3
    if (closed) {
      p0 = fits[(index - 1 + count) % count] ?? p1
      p3 = fits[(index + 2) % count] ?? p2
    } else {
      p0 = index === 0 ? reflect(p1, p2) : (fits[index - 1] ?? p1)
      p3 = index + 2 < count ? (fits[index + 2] ?? p2) : reflect(p2, p1)
    }
    for (let step = 1; step <= SPLINE_SUBDIVISIONS; step += 1) {
      points.push(catmullRomPoint(p0, p1, p2, p3, step / SPLINE_SUBDIVISIONS))
    }
  }
  return points
}

/**
 * Centripetal Catmull-Rom：参数间隔取距离的平方根，避免弦长差异大时过冲/打结。
 * 端点用镜像虚拟点，首末段不退化；重合点（距离 0）会得到 0/0，此时退回
 * 均匀 Catmull-Rom——校验器不禁止坐标重合的拟合点，这里不能抛错。
 */
function catmullRomPoint(p0, p1, p2, p3, t) {
  const d01 = Math.sqrt(distance(p0, p1))
  const d12 = Math.sqrt(distance(p1, p2))
  const d23 = Math.sqrt(distance(p2, p3))
  if (!(d12 > 0)) return [p1[0], p1[1], p1[2]]
  if (!(d01 > 0) || !(d23 > 0)) return uniformCatmullRom(p0, p1, p2, p3, t)

  const t0 = 0
  const t1 = d01
  const t2 = t1 + d12
  const t3 = t2 + d23
  const time = t1 + (t2 - t1) * t

  const a1 = add(scale(p0, (t1 - time) / (t1 - t0)), scale(p1, (time - t0) / (t1 - t0)))
  const a2 = add(scale(p1, (t2 - time) / (t2 - t1)), scale(p2, (time - t1) / (t2 - t1)))
  const a3 = add(scale(p2, (t3 - time) / (t3 - t2)), scale(p3, (time - t2) / (t3 - t2)))
  const b1 = add(scale(a1, (t2 - time) / (t2 - t0)), scale(a2, (time - t0) / (t2 - t0)))
  const b2 = add(scale(a2, (t3 - time) / (t3 - t1)), scale(a3, (time - t1) / (t3 - t1)))
  return add(scale(b1, (t2 - time) / (t2 - t1)), scale(b2, (time - t1) / (t2 - t1)))
}

function uniformCatmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t
  const t3 = t2 * t
  const axis = (index) => {
    const a = p0[index]
    const b = p1[index]
    const c = p2[index]
    const d = p3[index]
    return (
      0.5 * (-a + 3 * b - 3 * c + d) * t3 +
      0.5 * (2 * a - 5 * b + 4 * c - d) * t2 +
      0.5 * (-a + c) * t +
      b
    )
  }
  return [axis(0), axis(1), axis(2)]
}

/** Ramanujan 第二近似：与 bio-geo `ellipseLength` 完全一致（相对误差 ~1e-10）。 */
function ellipseLength(majorRadius, minorRadius) {
  const h =
    ((majorRadius - minorRadius) * (majorRadius - minorRadius)) /
    ((majorRadius + minorRadius) * (majorRadius + minorRadius))
  return Math.PI * (majorRadius + minorRadius) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)))
}

/* ── trimmed / offset 的采样近似（与 bio-geo query.ts 数值对齐） ── */

/**
 * 归一化参数切段：把 `[start, end]` 映射到采样折线的下标区间，端点线性插值。
 *
 * 这是**显示近似**：内核的归一化参数按曲线自身参数域归一，采样折线按顶点均分，
 * 两者在圆/椭圆上足够接近，在非均匀的样条上有偏差——精确端点与长度以内核
 * `trimGeoCurve` 的 B-Rep 结果为准（见 `geo-curve-session.js`）。
 */
function sampleCurveRange(points, start, end) {
  if (!Array.isArray(points) || points.length < 2) return []
  const lastIndex = points.length - 1
  const from = clampUnit(start, 0) * lastIndex
  const to = clampUnit(end, 1) * lastIndex
  if (!(to > from)) return []
  const sampled = []
  const fromPoint = interpolateSample(points, from)
  if (fromPoint === undefined) return []
  sampled.push(fromPoint)
  for (let index = Math.floor(from) + 1; index < to; index += 1) {
    const point = points[index]
    if (point !== undefined) sampled.push(point)
  }
  const toPoint = interpolateSample(points, to)
  if (toPoint !== undefined) sampled.push(toPoint)
  return sampled
}

function interpolateSample(points, position) {
  const lastIndex = points.length - 1
  const lower = Math.floor(position)
  const upper = Math.min(lower + 1, lastIndex)
  const from = points[lower]
  if (from === undefined) return undefined
  const to = points[upper]
  if (to === undefined || upper === lower) return from
  const t = position - lower
  return [
    from[0] + (to[0] - from[0]) * t,
    from[1] + (to[1] - from[1]) * t,
    from[2] + (to[2] - from[2]) * t,
  ]
}

function clampUnit(value, fallback) {
  if (!Number.isFinite(value)) return fallback
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

/**
 * 采样折线上的近似平面偏移。
 *
 * 方向 = `unit(tangent) × planeNormal`：对圆/椭圆（点按法向逆时针采样）这正好是
 * 离心方向，因此“正 = 外扩”与内核 `offsetGeoCurve` 的符号一致。拿不到平面法向
 * 时退回源采样——宁可少算距离，也不画一条方向任意的折线。
 */
function sampleOffsetPoints(points, distance, planeNormal) {
  if (!Array.isArray(points) || points.length === 0) return []
  if (!Number.isFinite(distance) || distance === 0 || planeNormal === undefined) {
    return points.map((point) => point)
  }
  const offset = []
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    if (current === undefined) continue
    const tangent = sampleTangent(points, index)
    if (tangent === undefined) {
      offset.push(current)
      continue
    }
    const side = normalizeVector(cross(tangent, planeNormal))
    if (side === undefined) {
      offset.push(current)
      continue
    }
    offset.push(add(current, scale(side, distance)))
  }
  return offset
}

/** 采样点处切线：中心差分；端点三点外推（与 bio-geo 同一算法，端点才不拧向一侧）。 */
function sampleTangent(points, index) {
  const current = points[index]
  if (current === undefined) return undefined
  const previous = points[index - 1]
  const next = points[index + 1]
  if (previous !== undefined && next !== undefined) {
    return normalizeVector(subtract(next, previous))
  }
  if (previous === undefined && next !== undefined) {
    const second = points[index + 2]
    if (second !== undefined) {
      return normalizeVector(subtract(scale(next, 4), add(scale(current, 3), second)))
    }
    return normalizeVector(subtract(next, current))
  }
  if (next === undefined && previous !== undefined) {
    const secondLast = points[index - 2]
    if (secondLast !== undefined) {
      return normalizeVector(add(subtract(scale(current, 3), scale(previous, 4)), secondLast))
    }
    return normalizeVector(subtract(current, previous))
  }
  return undefined
}

/** 曲线所在平面的法向：提示为圆/弧/椭圆时取 normal，样条/折线用 Newell。 */
function curvePlaneNormal(document, def, depth = 0) {
  if (depth > CURVE_CHAIN_MAX_DEPTH || !isRecord(def)) return undefined
  switch (def.kind) {
    case 'line':
    case 'polyline':
    case 'polycurve':
      return newellNormal(sampleCurveObject(document, def).points)
    case 'arc':
    case 'ellipse': {
      const shape = curveShapeOf(def)
      return shape === undefined ? undefined : normalizeVector(vec(shape.normal))
    }
    case 'nurbs-curve': {
      const primitive = curvePrimitiveOf(def)
      if (primitive === undefined) return undefined
      if (
        primitive.kind === 'circle' ||
        primitive.kind === 'arc' ||
        primitive.kind === 'ellipse'
      ) {
        return normalizeVector(vec(primitive.normal))
      }
      if (primitive.kind === 'spline') {
        return newellNormal(primitive.fitPoints)
      }
      if (primitive.kind === 'polyline') {
        return newellNormal(primitive.vertices)
      }
      return undefined
    }
    case 'trimmed-curve':
    case 'offset-curve': {
      const source = findObject(document, def.source)
      return source === undefined ? undefined : curvePlaneNormal(document, source, depth + 1)
    }
    default:
      return undefined
  }
}

/** Newell 法：用多边形（按顺序 + 隐式闭合）估一个最佳拟合平面法向。 */
function newellNormal(points) {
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
  return normalizeVector([x, y, z])
}

/**
 * 来源链最内层 base 曲线 kind（trimmed/offset 逐层向上）。
 *
 * 与 `bio-geo` 的 `baseCurveKindOf` 同口径：面板/命令用它判断“这条曲线能不能
 * 偏移”（内核 offset 只支持圆/弧/椭圆，样条/直线/折线会被文档层 422）。
 */
export function baseCurveKind(document, object) {
  let current = object
  const seen = new Set()
  for (let depth = 0; depth <= CURVE_CHAIN_MAX_DEPTH; depth += 1) {
    if (!isRecord(current) || typeof current.id !== 'string') return undefined
    if (seen.has(current.id)) return undefined
    seen.add(current.id)
    if (current.kind === 'trimmed-curve' || current.kind === 'offset-curve') {
      current = findObject(document, current.source)
      continue
    }
    if (current.kind === 'nurbs-curve') {
      // 偏移白名单按提示种类判断（圆/弧/椭圆可精确偏移；自由 NURBS 返回 'nurbs'）。
      return curvePrimitiveOf(current)?.kind ?? 'nurbs'
    }
    if (current.kind === 'arc') {
      const shape = curveShapeOf(current)
      return shape !== undefined && isFullTurnSweep(shape.startAngle, shape.endAngle)
        ? 'circle'
        : 'arc'
    }
    return current.kind
  }
  return undefined
}

/**
 * 曲线采样：返回折线与闭合标记，供包围盒、长度近似与（M2b 之前的）显示使用。
 *
 * - line/polyline：直接返回端点/顶点（闭合语义由 `closed` 字段单独表达）；
 * - circle/ellipse：缺省 64 段，points 长度 65（含重复的首点，便于直接画闭合环）；
 * - arc：按 sweep 分配段数，至少 8 段；
 * - spline：centripetal Catmull-Rom 过拟合点，每段 8 细分；closed 时首尾相接；
 * - trimmed/offset：先递归采样 source，再按归一化参数切段 / 沿曲线平面法向平移。
 *
 * `maxSegments` 只影响圆/弧/椭圆的段数（样条固定细分，避免长样条采样爆炸）。
 * 非曲线对象或引用缺失/数值非法时返回 `{points: [], closed: false}`，
 * 调用方用 `points.length === 0` 判断不可用——UI 不能因为一份坏文档整片空白。
 *
 * @param {object} document
 * @param {object} def
 * @param {number} [maxSegments]
 * @returns {{points: number[][], closed: boolean}}
 */
export function sampleCurveObject(document, def, maxSegments) {
  return sampleCurveObjectAt(document, def, maxSegments, 0)
}

/**
 * 曲线采样缓存默认上限（条）。合批视图在文档重建之间复用它，避免圆/弧/样条
 * 每次都重算采样；超过上限后只复用已有条目、不再新增（不让缓存无限增长）。
 */
const CURVE_SAMPLE_CACHE_LIMIT = 20000

function signatureNumber(value) {
  return Number.isFinite(value) ? value.toPrecision(12) : String(value)
}

function signaturePoints(list) {
  if (!Array.isArray(list)) return 'x'
  return list
    .map((point) =>
      Array.isArray(point)
        ? `${signatureNumber(point[0])},${signatureNumber(point[1])},${signatureNumber(point[2])}`
        : String(point),
    )
    .join(';')
}

/**
 * 曲线采样指纹：只含**决定采样结果**的字段（几何 + 段数）。
 *
 * 颜色/锁定/图层/名字不进指纹——这些变化只会触发重刷颜色，不该让采样缓存失效。
 * trimmed/offset 递归源曲线，源被编辑时外层指纹同样变化。
 */
function curveSampleSignature(document, def, maxSegments, depth = 0) {
  if (!isRecord(def) || depth > CURVE_CHAIN_MAX_DEPTH) return undefined
  const segments = maxSegments === undefined ? '' : signatureNumber(maxSegments)
  switch (def.kind) {
    case 'line':
    case 'arc':
    case 'ellipse':
    case 'polyline':
    case 'polycurve': {
      const shape = curveShapeOf(def)
      return shape === undefined
        ? undefined
        : `${curveShapeSignature(shape)}|${segments}`
    }
    case 'nurbs-curve': {
      const primitive = curvePrimitiveOf(def)
      // 提示决定显示几何（圆/弧/椭圆按提示采样，周期 NURBS 不直接展开）；
      // 提示变化、极点/节点变化都必须让缓存失效。
      const primitiveSignature =
        primitive === undefined ? '' : `${curvePrimitiveSignature(primitive)}|`
      return `nurbs|${primitiveSignature}${signatureNumber(def.degree)}|${signaturePoints(nurbsPolesOf(document, def))}|${signaturePoints(def.knots)}|${signaturePoints(def.multiplicities)}|${signaturePoints(def.weights)}|${def.periodic === true}|${segments}`
    }
    case 'trimmed-curve': {
      const source = findObject(document, def.source)
      return `trim|${signatureNumber(def.start)}|${signatureNumber(def.end)}|${curveSampleSignature(document, source, maxSegments, depth + 1) ?? 'x'}`
    }
    case 'offset-curve': {
      const source = findObject(document, def.source)
      return `offset|${signatureNumber(def.distance)}|${curveSampleSignature(document, source, maxSegments, depth + 1) ?? 'x'}`
    }
    default:
      return undefined
  }
}

/**
 * 带缓存的曲线采样：同一条曲线在重建之间复用上一份采样（圆/弧/椭圆按 LOD
 * 段数分键，段数变化会重算）。没有缓存（纯函数调用方）时与
 * `sampleCurveObject` 完全等价。
 *
 * @param {object} document
 * @param {object} def
 * @param {number|undefined} maxSegments
 * @param {Map<string,{key:string,value:{points:number[][],closed:boolean}}>} [cache]
 * @param {number} [limit]
 */
export function sampleCurveObjectCached(document, def, maxSegments, cache, limit) {
  if (!(cache instanceof Map)) return sampleCurveObject(document, def, maxSegments)
  const key = curveSampleSignature(document, def, maxSegments)
  if (key === undefined) return sampleCurveObject(document, def, maxSegments)
  // 同一曲线可能被"显示采样（LOD 段数）"与"长度采样（默认段数）"各取一次：
  // 缓存键要带段数，否则两者会互相顶掉、每次都重算。
  const objectId = typeof def?.id === 'string' && def.id !== '' ? def.id : key
  const cacheKey = `${objectId}|${maxSegments === undefined ? '' : maxSegments}`
  const cached = cache.get(cacheKey)
  if (cached !== undefined && cached.key === key) return cached.value
  const value = sampleCurveObject(document, def, maxSegments)
  const max = Number.isInteger(limit) && limit > 0 ? limit : CURVE_SAMPLE_CACHE_LIMIT
  if (cache.size < max) cache.set(cacheKey, { key, value })
  return value
}

/**
 * 带深度的采样实现：trimmed/offset 需要递归 source（链式曲线）。
 *
 * 服务端 `sampleCurve` 只返回顶点数组；客户端额外需要 `closed` 决定是否补回边，
 * 因此这里按 kind 单独给出闭合语义：trimmed 的段一律开放（内核 `trimGeoCurve`
 * 的段语义），offset 继承源曲线的闭合性。
 */
/**
 * 初等提示 → 采样折线。曲线统一后圆/椭圆是**周期有理 NURBS**（de Boor 采样
 * 只支持开放 clamped），所以显示必须走提示参数；没有提示时才退回 NURBS 采样。
 */
function samplePrimitiveCurve(primitive, maxSegments) {
  const empty = { points: [], closed: false }
  switch (primitive.kind) {
    case 'line':
      return { points: [vec(primitive.start), vec(primitive.end)], closed: false }
    case 'polyline':
      return {
        points: primitive.vertices.map((point) => vec(point)),
        closed: primitive.closed === true,
      }
    case 'circle': {
      const center = vec(primitive.center)
      const normal = vec(primitive.normal)
      if (center === undefined || normal === undefined) return empty
      if (normalizeVector(normal) === undefined) return empty
      return {
        points: sampleEllipsePoints(
          center,
          normal,
          primitive.radius,
          primitive.radius,
          0,
          segmentCountValue(maxSegments, DEFAULT_CURVE_SEGMENTS),
        ),
        closed: true,
      }
    }
    case 'arc': {
      const center = vec(primitive.center)
      const normal = vec(primitive.normal)
      if (center === undefined || normal === undefined) return empty
      if (normalizeVector(normal) === undefined) return empty
      if (!(primitive.radius > 0)) return empty
      const sweep = positiveSweep(primitive.startAngle, primitive.endAngle)
      const defaultSegments = Math.max(
        MIN_ARC_SEGMENTS,
        Math.ceil((sweep / TWO_PI) * DEFAULT_CURVE_SEGMENTS),
      )
      const segments =
        maxSegments === undefined
          ? defaultSegments
          : Math.max(MIN_ARC_SEGMENTS, segmentCountValue(maxSegments, defaultSegments))
      const basis = planeBasis(normal)
      const points = []
      for (let index = 0; index <= segments; index += 1) {
        const angle = primitive.startAngle + (sweep * index) / segments
        points.push(
          pointOnEllipse(center, basis, primitive.radius, primitive.radius, 0, angle),
        )
      }
      return { points, closed: false }
    }
    case 'ellipse': {
      const center = vec(primitive.center)
      const normal = vec(primitive.normal)
      if (center === undefined || normal === undefined) return empty
      if (normalizeVector(normal) === undefined) return empty
      return {
        points: sampleEllipsePoints(
          center,
          normal,
          primitive.majorRadius,
          primitive.minorRadius,
          primitive.rotation,
          segmentCountValue(maxSegments, DEFAULT_CURVE_SEGMENTS),
        ),
        closed: true,
      }
    }
    case 'spline': {
      const points = sampleSplineFromPoints(primitive.fitPoints, primitive.closed === true)
      if (points.length === 0) return empty
      return { points, closed: primitive.closed === true }
    }
    default:
      return empty
  }
}

function sampleCurveObjectAt(document, def, maxSegments, depth) {
  const empty = { points: [], closed: false }
  if (!isRecord(def)) return empty
  if (depth > CURVE_CHAIN_MAX_DEPTH) return empty
  switch (def.kind) {
    case 'line':
    case 'arc':
    case 'ellipse':
    case 'polyline':
    case 'polycurve': {
      const shape = curveShapeOf(def)
      if (shape === undefined) return empty
      return sampleCurveShape(shape, maxSegments)
    }
    case 'nurbs-curve': {
      const primitive = curvePrimitiveOf(def)
      if (primitive !== undefined) return samplePrimitiveCurve(primitive, maxSegments)
      // 自由 NURBS：`controlPoints` 是坐标（P231 起文档自带坐标）。
      const poles = nurbsPolesOf(document, def)
      if (poles === undefined) return empty
      const weights = nurbsWeightsOf(def, poles.length)
      return sampleNurbsPoints(
        {
          degree: def.degree,
          poles,
          ...(weights === undefined ? {} : { weights }),
          knots: def.knots,
          multiplicities: def.multiplicities,
          periodic: def.periodic === true,
        },
        maxSegments,
      )
    }
    case 'trimmed-curve': {
      const source = findObject(document, def.source)
      if (source === undefined) return empty
      const points = sampleCurveRange(
        sampleCurveObjectAt(document, source, maxSegments, depth + 1).points,
        def.start,
        def.end,
      )
      if (points.length === 0) return empty
      // 内核的 trim 段是开放曲线（即使区间取满 [0,1] 也不当作闭合环）。
      return { points, closed: false }
    }
    case 'offset-curve': {
      const source = findObject(document, def.source)
      if (source === undefined) return empty
      const sampled = sampleCurveObjectAt(document, source, maxSegments, depth + 1)
      const points = sampleOffsetPoints(
        sampled.points,
        def.distance,
        curvePlaneNormal(document, source, depth + 1),
      )
      if (points.length === 0) return empty
      return { points, closed: sampled.closed }
    }
    default:
      return empty
  }
}

/**
 * 曲线长度（m）。提示为线/折线时是精确折线长度；圆/弧/椭圆有解析式；
 * 样条按采样折线；自由 NURBS 按 de Boor 采样折线近似。
 * 引用缺失/数值非法时返回 undefined（面板显示「—」，不显示假数字）。
 *
 * @param {object} document
 * @param {object} def
 * @returns {number|undefined}
 */
export function curveLengthObject(document, def, cache, limit) {
  if (!isRecord(def)) return undefined
  switch (def.kind) {
    case 'line':
    case 'arc':
    case 'ellipse':
    case 'polyline':
    case 'polycurve': {
      const shape = curveShapeOf(def)
      return shape === undefined ? undefined : curveShapeLength(shape)
    }
    case 'nurbs-curve': {
      const primitive = curvePrimitiveOf(def)
      if (primitive !== undefined) {
        switch (primitive.kind) {
          case 'line':
            return distance(primitive.start, primitive.end)
          case 'polyline':
            return polylineLength(primitive.vertices, primitive.closed === true)
          case 'circle':
            return TWO_PI * primitive.radius
          case 'arc':
            return primitive.radius * positiveSweep(primitive.startAngle, primitive.endAngle)
          case 'ellipse':
            return ellipseLength(primitive.majorRadius, primitive.minorRadius)
          case 'spline': {
            const sampled = sampleCurveObjectCached(document, def, undefined, cache, limit)
            if (sampled.points.length < 2) return undefined
            return polylineLength(sampled.points, false)
          }
        }
      }
      // 显示/面板用采样折线近似；精确长度以内核 createGeoNurbsCurve 返回的 B-Rep 为准。
      const sampled = sampleCurveObjectCached(document, def, undefined, cache, limit)
      if (sampled.points.length < 2) return undefined
      return nurbsPolylineLength(sampled.points)
    }
    case 'trimmed-curve':
    case 'offset-curve': {
      // 显示/面板的长度按源链采样折线近似；精确值以内核 trim/offset 的 B-Rep 为准。
      const sampled = sampleCurveObjectCached(document, def, undefined, cache, limit)
      if (sampled.points.length < 2) return undefined
      return polylineLength(sampled.points, false)
    }
    default:
      return undefined
  }
}

/**
 * 闭合曲线的绘制顶点：`points` 已含重复首点（圆/椭圆/闭合样条）时不重复追加，
 * 否则补一条回边。视图层与屏幕拾取共用同一份，避免两处口径漂移。
 */
export function closedCurveVertices(points, closed) {
  if (!Array.isArray(points) || points.length === 0) return []
  if (closed !== true) return points
  const first = points[0]
  const last = points[points.length - 1]
  if (first === undefined || last === undefined) return points
  // 采样首尾是同一角度（0 与 2π），浮点 sin/cos 会差 ~1e-16；用远小于文档
  // 容差（1e-6）的阈值判重，避免画出一条零长回边。
  if (distance(first, last) <= 1e-9) return points
  return [...points, first]
}

/* ── 三角网格（P176/M5b）：小端 base64 ↔ TypedArray、包围盒与体积 ── */

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_LOOKUP = new Uint8Array(128).fill(255)
for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(index)] = index
}

/**
 * base64 → 字节。非法字符/长度返回 `undefined`，与 `bio-geo` 的解码器同口径。
 *
 * 客户端不 import `bio-geo`（它是 TS 包，和浏览器插件的加载方式不同），但格式
 * 必须与服务端一致：标准字母表、可选 padding、允许缺 padding 的短写。这里返回
 * `undefined` 而不是抛异常，坏文档只会让这一个对象不画，不会让整片视口空白。
 */
export function decodeBase64Bytes(text) {
  if (typeof text !== 'string') return undefined
  if (text.length === 0) return new Uint8Array(0)

  let padding = 0
  if (text.endsWith('==')) padding = 2
  else if (text.endsWith('=')) padding = 1
  if (padding > 0 && text.length % 4 !== 0) return undefined
  const cleanLength = text.length - padding
  if (cleanLength % 4 === 1) return undefined

  const remainder = cleanLength % 4
  const bytes = new Uint8Array(
    Math.floor(cleanLength / 4) * 3 + (remainder === 2 ? 1 : remainder === 3 ? 2 : 0),
  )
  let buffer = 0
  let bits = 0
  let output = 0
  for (let index = 0; index < cleanLength; index += 1) {
    const code = text.charCodeAt(index)
    const value = code < 128 ? BASE64_LOOKUP[code] : 255
    if (value === 255) return undefined
    buffer = (buffer << 6) | value
    bits += 6
    if (bits >= 8) {
      bits -= 8
      bytes[output] = (buffer >> bits) & 0xff
      output += 1
    }
  }
  return bytes
}

/** 字节 → base64（标准字母表，带 `=` padding）。 */
export function encodeBase64Bytes(bytes) {
  if (!(bytes instanceof Uint8Array)) return ''
  const chunks = []
  let chunk = []
  const flush = () => {
    if (chunk.length === 0) return
    chunks.push(String.fromCharCode(...chunk))
    chunk = []
  }
  for (let index = 0; index < bytes.length; index += 3) {
    const b0 = bytes[index]
    const b1 = bytes[index + 1]
    const b2 = bytes[index + 2]
    chunk.push(BASE64_ALPHABET.charCodeAt(b0 >> 2))
    if (b1 === undefined) {
      chunk.push(BASE64_ALPHABET.charCodeAt((b0 & 0x03) << 4), 61, 61)
    } else {
      chunk.push(BASE64_ALPHABET.charCodeAt(((b0 & 0x03) << 4) | (b1 >> 4)))
      if (b2 === undefined) {
        chunk.push(BASE64_ALPHABET.charCodeAt((b1 & 0x0f) << 2), 61)
      } else {
        chunk.push(BASE64_ALPHABET.charCodeAt(((b1 & 0x0f) << 2) | (b2 >> 6)))
        chunk.push(BASE64_ALPHABET.charCodeAt(b2 & 0x3f))
      }
    }
    if (chunk.length >= 8192) flush()
  }
  flush()
  return chunks.join('')
}

function decodeFloat32LE(bytes) {
  const count = Math.floor(bytes.byteLength / 4)
  const values = new Float32Array(count)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let index = 0; index < count; index += 1) {
    values[index] = view.getFloat32(index * 4, true)
  }
  return values
}

function decodeUint32LE(bytes) {
  const count = Math.floor(bytes.byteLength / 4)
  const values = new Uint32Array(count)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let index = 0; index < count; index += 1) {
    values[index] = view.getUint32(index * 4, true)
  }
  return values
}

function encodeFloat32LE(values) {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < values.length; index += 1) {
    view.setFloat32(index * 4, values[index] ?? 0, true)
  }
  return bytes
}

function encodeUint32LE(values) {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < values.length; index += 1) {
    view.setUint32(index * 4, values[index] ?? 0, true)
  }
  return bytes
}

/**
 * 文档网格 → TypedArray。base64 非法/缺字段时返回 `null`（画不了就跳过）。
 *
 * 注意端序：文档固定小端；浏览器 TypedArray 的端序是实现相关的，所以这里
 * 一律经 `DataView` 逐元素读写，不直接把字节 buffer 当 Float32Array 用。
 */
export function decodeMeshGeometry(def) {
  if (!isRecord(def)) return null
  if (typeof def.positionsBase64 !== 'string' || typeof def.indicesBase64 !== 'string') return null
  const positionBytes = decodeBase64Bytes(def.positionsBase64)
  if (positionBytes === undefined || positionBytes.byteLength % 4 !== 0) return null
  const indexBytes = decodeBase64Bytes(def.indicesBase64)
  if (indexBytes === undefined || indexBytes.byteLength % 4 !== 0) return null
  const geometry = {
    positions: decodeFloat32LE(positionBytes),
    indices: decodeUint32LE(indexBytes),
  }
  if (def.normalsBase64 !== undefined) {
    if (typeof def.normalsBase64 !== 'string') return null
    const normalBytes = decodeBase64Bytes(def.normalsBase64)
    if (normalBytes === undefined || normalBytes.byteLength % 4 !== 0) return null
    geometry.normals = decodeFloat32LE(normalBytes)
  }
  return geometry
}

/**
 * TypedArray → 文档字段（小端 base64）+ 计数。
 *
 * 长度不是 3 的倍数时不截断也不修：写闸门（服务端）会拒绝，客户端不能把坏数据
 * “顺手修好”。返回 `null` 表示不是可编码的数组（对话框/导入路径据此给原文）。
 */
export function encodeMeshGeometry(positions, indices, normals) {
  if (!(positions instanceof Float32Array) || !(indices instanceof Uint32Array)) return null
  if (positions.length % 3 !== 0 || indices.length % 3 !== 0) return null
  const encoded = {
    positionsBase64: encodeBase64Bytes(encodeFloat32LE(positions)),
    indicesBase64: encodeBase64Bytes(encodeUint32LE(indices)),
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
  }
  if (normals !== undefined) {
    if (!(normals instanceof Float32Array) || normals.length !== positions.length) return null
    encoded.normalsBase64 = encodeBase64Bytes(encodeFloat32LE(normals))
  }
  return encoded
}

/** FNV-1a 32 位：只用于缓存键，不用于数据完整性判断（键里同时带长度）。 */
function hashText(text) {
  let hash = 2166136261
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

/**
 * 四边拓扑 → 文档字段（P288，小端 base64）。
 *
 * 只负责编码：偏移单调/每面 3–6 角/索引越界由服务端写闸门判，客户端不在这里
 * “修好”坏数据（与 `encodeMeshGeometry` 同一口径）。
 */
export function encodeMeshQuadGeometry(faceOffsets, faceVertices) {
  if (!(faceOffsets instanceof Uint32Array) || !(faceVertices instanceof Uint32Array)) {
    return null
  }
  let quadCount = 0
  const faceCount = Math.max(0, faceOffsets.length - 1)
  for (let face = 0; face < faceCount; face += 1) {
    const start = faceOffsets[face] ?? 0
    const end = faceOffsets[face + 1] ?? start
    if (end - start === 4) quadCount += 1
  }
  return {
    faceOffsetsBase64: encodeBase64Bytes(encodeUint32LE(faceOffsets)),
    faceVerticesBase64: encodeBase64Bytes(encodeUint32LE(faceVertices)),
    faceCount,
    quadCount,
  }
}

/**
 * 文档网格 → 四边拓扑 TypedArray；没有/坏数据返回 `null`。
 *
 * 与 `decodeMeshGeometry` 同端序口径（小端），供属性面板/导出读取 `quad`。
 */
export function decodeMeshQuadGeometry(def) {
  if (!isRecord(def) || !isRecord(def.quad)) return null
  const quad = def.quad
  if (
    typeof quad.faceOffsetsBase64 !== 'string' ||
    typeof quad.faceVerticesBase64 !== 'string'
  ) {
    return null
  }
  const offsetBytes = decodeBase64Bytes(quad.faceOffsetsBase64)
  if (offsetBytes === undefined || offsetBytes.byteLength % 4 !== 0) return null
  const vertexBytes = decodeBase64Bytes(quad.faceVerticesBase64)
  if (vertexBytes === undefined || vertexBytes.byteLength % 4 !== 0) return null
  return {
    faceOffsets: decodeUint32LE(offsetBytes),
    faceVertices: decodeUint32LE(vertexBytes),
    faceCount: Number.isFinite(quad.faceCount) ? quad.faceCount : null,
    quadCount: Number.isFinite(quad.quadCount) ? quad.quadCount : null,
  }
}

/**
 * 文档网格 → 多边形拓扑 TypedArray（优先 `poly`，兼容历史 `quad`）；没有/坏数据返回 `null`。
 */
export function decodeMeshPolyGeometry(def) {
  return decodeMeshPolyTopology(def)
}

/** 64 位 FNV-1a 哈希（与 geom-poly / bio-geo 按小端 Uint32 字节逐字节一致）。 */
export function computeTriCacheHashHex(indices) {
  if (!(indices instanceof Uint32Array)) return undefined
  const bytes = new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength)
  let hash = 0xcbf29ce484222325n
  const prime = 0x0100000001b3n
  const mask = 0xffffffffffffffffn
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= BigInt(bytes[i] ?? 0)
    hash = (hash * prime) & mask
  }
  return hash.toString(16).padStart(16, '0')
}

/** 多边形 CSR 面表（3..=N 边）→ ADR-0069 schema v2 `poly` 字段；可选带 `triCacheHash` 与 `cornerNormalsBase64`。 */
export function encodeMeshPolyGeometry(faceOffsets, faceVertices, indices, cornerNormals) {
  if (!(faceOffsets instanceof Uint32Array) || !(faceVertices instanceof Uint32Array)) {
    return null
  }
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
  const triCacheHash = indices instanceof Uint32Array ? computeTriCacheHashHex(indices) : undefined
  if (
    cornerNormals !== undefined &&
    (!(cornerNormals instanceof Float32Array) || cornerNormals.length !== faceVertices.length * 3)
  ) {
    return null
  }
  return {
    faceOffsetsBase64: encodeBase64Bytes(encodeUint32LE(faceOffsets)),
    faceVerticesBase64: encodeBase64Bytes(encodeUint32LE(faceVertices)),
    faceCount,
    quadCount,
    nGonCount,
    ...(triCacheHash === undefined ? {} : { triCacheHash }),
    ...(cornerNormals === undefined
      ? {}
      : { cornerNormalsBase64: encodeBase64Bytes(encodeFloat32LE(cornerNormals)) }),
  }
}

/**
 * 网格定义签名：几何（base64）变则签名变，改颜色/改名/换图层不变。
 *
 * `geo-mesh-session` 用它判断内核缓存是否仍代表当前文档。带长度与两份 base64
 * 的哈希，避免把“同长不同内容”的网格误判为缓存命中。
 */
export function meshDefinitionSignature(def) {
  if (!isRecord(def)) return null
  if (typeof def.positionsBase64 !== 'string' || typeof def.indicesBase64 !== 'string') return null
  const normals = typeof def.normalsBase64 === 'string' ? def.normalsBase64 : ''
  const parts = [
    'mesh',
    def.positionsBase64.length,
    hashText(def.positionsBase64),
    def.indicesBase64.length,
    hashText(def.indicesBase64),
    normals.length,
    hashText(normals),
  ]
  const rawPoly = isRecord(def.poly) ? def.poly : isRecord(def.quad) ? def.quad : null
  if (
    rawPoly !== null &&
    typeof rawPoly.faceOffsetsBase64 === 'string' &&
    typeof rawPoly.faceVerticesBase64 === 'string'
  ) {
    parts.push(
      rawPoly.faceOffsetsBase64.length,
      hashText(rawPoly.faceOffsetsBase64),
      rawPoly.faceVerticesBase64.length,
      hashText(rawPoly.faceVerticesBase64),
    )
  }
  return parts.join('|')
}

/** 网格包围盒；空/坏网格返回 `undefined`。 */
export function meshBoundsOf(def) {
  const geometry = decodeMeshGeometry(def)
  if (geometry === null || geometry.positions.length < 3) return undefined
  const positions = geometry.positions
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
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

/**
 * 网格体积（m³）：每个三角形 `dot(a, cross(b, c)) / 6` 求和的绝对值。
 *
 * 与 `bio-geo` 的 `meshVolume` 同口径：闭合、朝向一致的网格是精确离散体积
 * （单位立方体 12 三角 → 1）；开放/朝向不一致的网格只是近似。坏索引跳过，
 * 不让一个手改文档把面板变崩。
 */
export function meshVolumeOf(def) {
  const geometry = decodeMeshGeometry(def)
  if (geometry === null) return undefined
  const { positions, indices } = geometry
  if (positions.length % 3 !== 0 || indices.length % 3 !== 0) return undefined
  const vertexCount = positions.length / 3
  let total = 0
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const ia = indices[index]
    const ib = indices[index + 1]
    const ic = indices[index + 2]
    if (ia >= vertexCount || ib >= vertexCount || ic >= vertexCount) continue
    const ax = positions[ia * 3]
    const ay = positions[ia * 3 + 1]
    const az = positions[ia * 3 + 2]
    const bx = positions[ib * 3]
    const by = positions[ib * 3 + 1]
    const bz = positions[ib * 3 + 2]
    const cx = positions[ic * 3]
    const cy = positions[ic * 3 + 1]
    const cz = positions[ic * 3 + 2]
    total +=
      ax * (by * cz - bz * cy) +
      ay * (bz * cx - bx * cz) +
      az * (bx * cy - by * cx)
  }
  return Math.abs(total) / 6
}

/**
 * 网格表面积（m²）：每个三角形面积和（`|cross(b-a, c-a)| / 2`）。
 *
 * 与内核 `/api/mesh/measure` 的 `area` 同口径（三角化后的离散面积）；开放网格
 * 也有定义，所以面板在 measured 未就绪时用它兜底，并保留 `kernelArea` 优先。
 */
export function meshAreaOf(def) {
  const geometry = decodeMeshGeometry(def)
  if (geometry === null) return undefined
  const { positions, indices } = geometry
  if (positions.length % 3 !== 0 || indices.length % 3 !== 0) return undefined
  const vertexCount = positions.length / 3
  let total = 0
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const ia = indices[index]
    const ib = indices[index + 1]
    const ic = indices[index + 2]
    if (ia >= vertexCount || ib >= vertexCount || ic >= vertexCount) continue
    const ax = positions[ia * 3]
    const ay = positions[ia * 3 + 1]
    const az = positions[ia * 3 + 2]
    const abx = positions[ib * 3] - ax
    const aby = positions[ib * 3 + 1] - ay
    const abz = positions[ib * 3 + 2] - az
    const acx = positions[ic * 3] - ax
    const acy = positions[ic * 3 + 1] - ay
    const acz = positions[ic * 3 + 2] - az
    const crossX = aby * acz - abz * acy
    const crossY = abz * acx - abx * acz
    const crossZ = abx * acy - aby * acx
    const area = Math.hypot(crossX, crossY, crossZ) / 2
    if (Number.isFinite(area)) total += area
  }
  return total
}

/** 网格统计（面板属性）：计数优先用文档字段（合法文档与解码一致）。 */
export function meshStatsOf(def) {
  const geometry = decodeMeshGeometry(def)
  if (geometry === null) return undefined
  const vertexCount = Number.isFinite(def.vertexCount)
    ? def.vertexCount
    : Math.floor(geometry.positions.length / 3)
  const triangleCount = Number.isFinite(def.triangleCount)
    ? def.triangleCount
    : Math.floor(geometry.indices.length / 3)
  // P240：边/边界边/非流形边来自客户端拓扑（与 bio-mesh 同口径），面积用
  // 三角形面积和兜底；内核 measure 就绪时面板优先用内核面积（见 describeObject）。
  const topology = buildMeshTopology(geometry.positions, geometry.indices)
  const poly = decodeMeshPolyTopology(def)
  let polyStats
  if (poly !== null) {
    const polyData = buildPolyMeshData(geometry.positions, geometry.indices, poly)
    const rawPoly =
      def.poly !== null && typeof def.poly === 'object'
        ? def.poly
        : def.quad !== null && typeof def.quad === 'object'
          ? def.quad
          : null
    polyStats = {
      faceCount: poly.faceCount,
      triangleFaceCount: poly.triangleFaceCount,
      quadCount: poly.quadCount,
      nGonCount: poly.nGonCount,
      polyEdgeCount: polyData.polyEdges.length,
      hasCornerNormals: poly.cornerNormals instanceof Float32Array,
      ...(typeof rawPoly?.triCacheHash === 'string' ? { triCacheHash: rawPoly.triCacheHash } : {}),
    }
  }
  return {
    vertexCount,
    triangleCount,
    ...(polyStats === undefined ? {} : { poly: polyStats }),
    ...(topology === null
      ? {}
      : {
          edgeCount: topology.edgeCount,
          boundaryEdgeCount: topology.boundaryEdgeCount,
          boundaryLoopCount: topology.boundaryLoopCount,
          nonManifoldEdgeCount: topology.nonManifoldEdgeCount,
          // M3/P250：水密 = 闭合 + 朝向一致；布尔/边界修剪的结果应当为 true，
          // 平面切开的开口壳为 false（面板如实显示，不把“切开了”当“坏了”）。
          manifold: topology.manifold === true,
          watertight: topology.watertight === true,
          // M2/P248：平均边长是减面/重建"实际变成多细"的直观指标；与重网格
          // 对话框的默认目标边长同一口径（去重无向边长取平均）。
          averageEdgeLength: averageEdgeLengthFromTopology(geometry.positions, topology),
        }),
    bounds: meshBoundsOf(def),
    volume: meshVolumeOf(def),
    area: meshAreaOf(def),
  }
}

/** 去重无向边的平均长度（米）；没有有效边/坐标坏时返回 `undefined`。 */
function averageEdgeLengthFromTopology(positions, topology) {
  if (topology === null || !Array.isArray(topology.edges) || topology.edges.length === 0) {
    return undefined
  }
  let total = 0
  for (const edge of topology.edges) {
    const ax = positions[edge.a * 3]
    const ay = positions[edge.a * 3 + 1]
    const az = positions[edge.a * 3 + 2]
    const bx = positions[edge.b * 3]
    const by = positions[edge.b * 3 + 1]
    const bz = positions[edge.b * 3 + 2]
    const length = Math.hypot(bx - ax, by - ay, bz - az)
    if (!Number.isFinite(length)) return undefined
    total += length
  }
  return total / topology.edges.length
}

/**
 * 网格平均边长（米）：去重后的三角形边长度平均值。
 *
 * 重网格对话框用它做 `targetEdgeLength` 的默认值（内核缺省也取输入平均边长，
 * 两处口径一致）；几何解码失败或没有有效边时返回 `undefined`，对话框留空
 * 让用户输入，不猜一个数字。
 */
export function meshAverageEdgeLength(def) {
  const geometry = decodeMeshGeometry(def)
  if (geometry === null) return undefined
  const { positions, indices } = geometry
  const vertexCount = positions.length / 3
  const seen = new Set()
  let total = 0
  let count = 0
  const addEdge = (a, b) => {
    if (a >= vertexCount || b >= vertexCount) return
    const key = a < b ? `${a}:${b}` : `${b}:${a}`
    if (seen.has(key)) return
    seen.add(key)
    const dx = positions[a * 3] - positions[b * 3]
    const dy = positions[a * 3 + 1] - positions[b * 3 + 1]
    const dz = positions[a * 3 + 2] - positions[b * 3 + 2]
    const length = Math.hypot(dx, dy, dz)
    if (!Number.isFinite(length)) return
    total += length
    count += 1
  }
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const a = indices[index]
    const b = indices[index + 1]
    const c = indices[index + 2]
    addEdge(a, b)
    addEdge(b, c)
    addEdge(c, a)
  }
  return count === 0 ? undefined : total / count
}

/**
 * 文档 → 绘制数据。
 *
 * 返回的每个条目都带 `visible` / `locked` / `layerId`（ByLayer 求值后的结果，
 * 有颜色时还有 `color`）：视图层跳过隐藏对象、锁定对象只画不拾取；对象列表
 * 仍然列出它们（可见性是样式，不是删除）。引用缺失的对象直接跳过——服务端
 * 校验保证合法，但 UI 不应因为一份坏文档整片空白。
 *
 * `curves` 覆盖全部八种曲线（含 trimmed/offset），每条输出
 * `segments`（采样折线顶点）与 `closed`；`lines`/`polylines` 保留原字段，
 * 供 P169 的既有消费者与测试继续使用（同一对象在两个数组里引用同一份数据）。
 *
 * @param {object} document
 * @returns {{
 *   points: Array<object>,
 *   lines: Array<object>,
 *   polylines: Array<object>,
 *   curves: Array<object>,
 *   annotations: Array<object>,
 *   surfaces: Array<object>,
 * }}
 */
export function buildDrawData(document, options = {}) {
  const settings = isRecord(options) ? options : {}
  const curveCache = settings.curveCache instanceof Map ? settings.curveCache : undefined
  const curveCacheLimit = Number.isInteger(settings.curveCacheLimit)
    ? settings.curveCacheLimit
    : undefined
  const curveMaxSegments =
    typeof settings.curveMaxSegments === 'function' ? settings.curveMaxSegments : undefined
  const curveCull = typeof settings.curveCull === 'function' ? settings.curveCull : undefined
  // M2-B：B-Rep 显示三角化网格来自客户端调度器（内存缓存，不是文档真值）。
  // 兼容两种形状：resolver 函数（能同时校验指纹）或 id→mesh 的 Map（测试）。
  const brepMesh =
    typeof settings.brepMesh === 'function'
      ? settings.brepMesh
      : settings.brepMesh instanceof Map
        ? (id) => settings.brepMesh.get(id)
        : undefined
  // P2 场景增量：只产出指定 id 的绘制数据。文档上下文（图层样式、块定义展开、
  // 注释引用解析）仍是整份文档，因此单对象结果与全量重建逐字段一致；循环里
  // 只多一次 Set.has，6,700 对象实测 < 0.1 ms。
  const onlyIds = settings.onlyIds instanceof Set ? settings.onlyIds : undefined
  const data = {
    points: [],
    lines: [],
    polylines: [],
    curves: [],
    annotations: [],
    surfaces: [],
    // M1-B2：中性 B-Rep 没有显示网格时按 bbox 线框占位；M2-B 起三角化网格
    // 到达后优先用它（显示缓存，不写文档）。
    breps: [],
    meshes: [],
    // 块实例：definition 只被引用、不直接绘制；每个实例带展开后的图元数组。
    blocks: [],
  }
  if (!isArchDocument(document)) return data

  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    if (onlyIds !== undefined && !onlyIds.has(object.id)) continue
    const style = isRecord(object.style) ? object.style : {}
    const effective = effectiveGeoStyle(document, object)
    const visible = effective.visible
    const locked = effective.locked
    const name = typeof style.name === 'string' ? style.name : ''
    const layerId = typeof object.layerId === 'string' ? object.layerId : ''
    // ByLayer：对象颜色缺省用层色；都没有时不写键，视图层回落到主题色。
    const color = effective.color
    const common = { visible, locked, name, layerId }
    if (color !== undefined) common.color = color

    // 块定义是“局部坐标库”，不放到模型空间；只有实例才绘制。
    if (object.kind === 'block-definition') continue

    if (object.kind === 'block-instance') {
      const expanded = expandBlockInstanceGeometry(document, object)
      const definition = findBlockDefinition(document, object.definitionId)
      data.blocks.push({
        id: object.id,
        kind: 'block-instance',
        definitionId: typeof object.definitionId === 'string' ? object.definitionId : '',
        definitionName: typeof definition?.name === 'string' ? definition.name : '',
        insert: finiteVec3(object.insert, [0, 0, 0]),
        rotation: Number.isFinite(object.rotation) ? object.rotation : 0,
        scale: finiteVec3(object.scale, GEO_BLOCK_DEFAULT_SCALE),
        primitives: expanded.primitives,
        warnings: expanded.warnings,
        ...(expanded.ok ? {} : { missingDefinition: true }),
        ...common,
      })
      continue
    }

    if (object.kind === 'point') {
      const position = vec(object.point)
      if (position === undefined) continue
      data.points.push({ id: object.id, kind: 'point', position, ...common })
      continue
    }

    if (GEO_CURVE_KINDS.includes(object.kind)) {
      // P295：屏幕尺寸 LOD / 子像素剔除；无回调时与旧口径完全一致。
      if (curveCull !== undefined && curveCull(object) === true) continue
      const maxSegments = curveMaxSegments?.(object)
      // 直线/多段线的"采样"就是直接取顶点，缓存只会增加指纹与 Map 开销；
      // 只对真正要算的圆/弧/椭圆/样条/NURBS/trimmed/offset 走缓存。
      const typedShape = curveShapeOf(object)
      // 旧 v5 文档的 `nurbs-curve + primitive` 与 R4 的 typed kind 共用同一条
      // 显示路径：primitive 提示优先（旧文档的线/圆/弧靠它选采样函数）。
      const primitiveKind = curvePrimitiveOf(object)?.kind ?? typedShape?.kind
      const sampled =
        primitiveKind === 'line' || primitiveKind === 'polyline'
          ? sampleCurveObject(document, object, maxSegments)
          : sampleCurveObjectCached(
              document,
              object,
              maxSegments,
              curveCache,
              curveCacheLimit,
            )
      if (sampled.points.length === 0) continue
      const length = curveLengthObject(document, object, curveCache, curveCacheLimit)
      const curveData = {
        id: object.id,
        kind: object.kind,
        // R4：`kind` 就是几何类型；`primitiveKind` 保留旧字段名，值来自 typed
        // shape（或 v5 遗留的 primitive 提示），过滤器/面板/验收共用。
        primitiveKind,
        segments: sampled.points,
        closed: sampled.closed,
        length,
        ...common,
      }
      // 复合曲线分段显示：每段单独给采样与类型，视口可按段着色/高亮。
      if (typedShape?.kind === 'polycurve') {
        curveData.parts = typedShape.segments.map((segment) => {
          const sampledPart = sampleCurveShape(segment, maxSegments)
          return {
            kind: segment.kind,
            segments: sampledPart.points,
            closed: sampledPart.closed,
            length: curveShapeLength(segment) ?? null,
          }
        })
        curveData.partCount = typedShape.segments.length
        curveData.continuity = typedShape.continuity
      }
      // NURBS 控制点显示：控制点模式/属性面板用同一份极点坐标。
      if (typedShape?.kind === 'nurbs-curve') {
        curveData.controlPoints = typedShape.controlPoints.map((point) => [...point])
        curveData.degree = typedShape.degree
        if (Array.isArray(typedShape.weights)) curveData.weights = [...typedShape.weights]
      }
      data.curves.push(curveData)
      continue
    }

    // 注释族（P216/P217）：文档只存引用与参数，绘制线段/标签锚点/显示文字
    // 都在这里按当前点坐标重算；引用缺失的坏对象跳过而不是整片空白。
    if (isAnnotationKind(object.kind)) {
      const resolved = resolveAnnotation(document, object)
      const anchor = annotationLabelAnchor(document, object)
      if (resolved === undefined || anchor === undefined) continue
      const worldHeight = annotationLabelWorldHeight(object)
      data.annotations.push({
        id: object.id,
        kind: object.kind,
        segments: annotationSegments(document, object),
        label: {
          text: annotationLabelText(object, resolved),
          anchor,
          // 文字/引线用文档字高（世界米），尺寸/标高没有 height 字段 → 屏幕像素。
          worldHeight,
          pixels: worldHeight === null ? ANNOTATION_LABEL_PIXELS : null,
          rotation: annotationLabelRotation(object),
        },
        resolved,
        precision: annotationPrecision(object),
        ...common,
      })
      continue
    }

    if (object.kind === 'planar-surface') {
      const geometry = surfaceGeometryOf(document, object)
      if (geometry === null) continue
      // v4：外边界多边形（v3 迁移后也是 4 点闭合折线）；多于 4 点时按扇形三角化。
      const corners = geometry.corners
      if (!Array.isArray(corners) || corners.length < 3) continue
      data.surfaces.push({
        id: object.id,
        kind: 'planar-surface',
        corners,
        triangles: polygonTriangles(corners),
        area: polygonArea(corners),
        ...common,
      })
      continue
    }

    // 多重曲面（P259）：几何是自包含的 BRep 快照，显示网格直接取自文档，
    // 不等内核；拓扑里的边折线也一并给出，边界线不需要再回内核。
    if (object.kind === 'polysurface') {
      const geometry = decodeMeshGeometry(object.mesh)
      if (geometry === null) continue
      const bounds = boundsOfStoredPolySurface(object)
      const faceCount = Array.isArray(object.topology?.faces) ? object.topology.faces.length : 0
      // P261：逐面三角形区间 + 颜色覆盖。区间是面选择/面高亮/逐面上色的唯一来源；
      // P259 旧对象没有 triangleCount 时 ranges.ok=false，面号映射降级为“不可用”。
      const ranges = polySurfaceFaceRanges(object.topology)
      const faces = []
      for (let index = 0; index < faceCount; index += 1) {
        const face = object.topology.faces[index]
        const range = ranges.ok === true ? ranges.ranges[index] : null
        faces.push({
          index,
          area: isRecord(face) && Number.isFinite(face.area) ? face.area : null,
          triangleStart: range === null ? null : range.start,
          triangleEnd: range === null ? null : range.end,
          color: faceColorOf(object, index),
        })
      }
      const edges = []
      if (Array.isArray(object.topology?.edges)) {
        for (const edge of object.topology.edges) {
          // 索引必须与 topology.edges 一一对应：坏边用空折线占位，不能 continue
          // 让后面的边号整体前移（面选择/属性按 edgeIndex 读文档）。
          const flat = []
          if (isRecord(edge) && Array.isArray(edge.points) && edge.points.length >= 2) {
            for (const point of edge.points) {
              const value = vec(point)
              if (value === undefined) continue
              flat.push(value[0], value[1], value[2])
            }
          }
          edges.push({
            points: flat.length >= 6 ? flat : [],
            faceIndices:
              isRecord(edge) && Array.isArray(edge.faceIndices) ? [...edge.faceIndices] : [],
          })
        }
      }
      data.surfaces.push({
        id: object.id,
        kind: 'polysurface',
        positions: geometry.positions,
        indices: geometry.indices,
        ...(geometry.normals === undefined ? {} : { normals: geometry.normals }),
        edges,
        faces,
        faceRangesMapped: ranges.ok === true,
        area: Number.isFinite(object.area) ? object.area : null,
        bounds,
        faceCount,
        meshLoaded: true,
        ...common,
      })
      continue
    }

    // 中性 B-Rep（M1-B2）：导入时只有精确拓扑，没有三角化网格。文档自带
    // mesh（旧文档/写回）或客户端显示缓存（M2-B 三角化到达）有就按普通网格
    // 画；都没有就交给视口的 bbox 线框占位（不阻塞导入）。
    if (object.kind === 'brep') {
      const bounds = boundsOfBrepObject(object)
      if (bounds === null) continue
      const cached = brepMesh === undefined ? null : brepMesh(object.id, object.brep)
      const mesh = cached !== null && cached !== undefined
        ? brepMeshFromCache(cached)
        : brepMeshGeometry(object)
      if (mesh !== null) {
        data.meshes.push({
          id: object.id,
          kind: 'brep',
          // 文档/缓存里 mesh 是普通数组；three 的 BufferAttribute 只接受 TypedArray。
          positions: Float32Array.from(mesh.positions),
          indices: Uint32Array.from(mesh.indices),
          ...(mesh.normals === undefined ? {} : { normals: Float32Array.from(mesh.normals) }),
          bounds,
          triangleCount: Math.floor(mesh.indices.length / 3),
          vertexCount: Math.floor(mesh.positions.length / 3),
          topologyComplete: object.topologyComplete === true,
          ...common,
        })
      } else {
        data.breps.push({
          id: object.id,
          kind: 'brep',
          bounds,
          edges: boundsWireSegments(bounds),
          topologyComplete: object.topologyComplete === true,
          faceCount: Array.isArray(object.brep?.faces) ? object.brep.faces.length : 0,
          ...common,
        })
      }
      continue
    }

    // 生成曲面（含修剪/缝合历史）：显示网格来自内核（P172），文档层只给元数据；
    // 视口按 `kind` 区分"平面三角形"与"内核 mesh"两条绘制路径。
    if (isSurfaceObject(object)) {
      data.surfaces.push({
        id: object.id,
        kind: object.kind,
        profileCount: surfaceProfileCount(document, object),
        ...common,
      })
      continue
    }

    // 三角网格：几何就在文档里（base64），视口直接画，不等内核。
    // base64 解不开时跳过这一个对象，不抛异常、不整片空白。
    if (object.kind === 'mesh') {
      const geometry = decodeMeshGeometry(object)
      if (geometry === null) continue
      const poly = decodeMeshPolyGeometry(object)
      const faceOfTriangle = Array.isArray(object.faceOfTriangle) ? object.faceOfTriangle : undefined
      const stats = meshStatsOf(object)
      data.meshes.push({
        id: object.id,
        kind: 'mesh',
        positions: geometry.positions,
        indices: geometry.indices,
        ...(geometry.normals === undefined ? {} : { normals: geometry.normals }),
        ...(poly === null ? {} : { poly }),
        ...(faceOfTriangle === undefined ? {} : { faceOfTriangle }),
        vertexCount: stats?.vertexCount ?? 0,
        triangleCount: stats?.triangleCount ?? 0,
        ...(stats?.bounds === undefined ? {} : { bounds: stats.bounds }),
        ...common,
      })
    }
  }

  return data
}

/**
 * 可见内容包围盒：点 + 全部曲线，**只统计 ByLayer 可见对象**（隐藏层/
 * `visible:false` 的对象不参与），供“缩放到可见”与视口取景使用。
 *
 * 曲线用采样顶点（圆/弧/椭圆/样条的极值不在引用点上，只看点会漏）。
 * 面暂不纳入——与 bio-geo `visibleDocumentBounds` 口径一致。
 */
export function collectBounds(document) {
  if (!isArchDocument(document)) return null
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  let found = false
  const include = (point) => {
    found = true
    if (point[0] < minX) minX = point[0]
    if (point[1] < minY) minY = point[1]
    if (point[2] < minZ) minZ = point[2]
    if (point[0] > maxX) maxX = point[0]
    if (point[1] > maxY) maxY = point[1]
    if (point[2] > maxZ) maxZ = point[2]
  }
  for (const object of document.objects) {
    if (!isObjectVisible(document, object)) continue
    if (object?.kind === 'point') {
      const point = vec(object.point)
      if (point !== undefined) include(point)
      continue
    }
    if (isRecord(object) && GEO_CURVE_KINDS.includes(object.kind)) {
      for (const point of sampleCurveObject(document, object).points) include(point)
      continue
    }
    if (isRecord(object) && isAnnotationKind(object.kind)) {
      // 注释没有独立几何：取尺寸线两端/引线拐点/文字与标高锚点即可覆盖可见范围。
      for (const segment of annotationSegments(document, object)) {
        include(segment[0])
        include(segment[1])
      }
      const anchor = annotationLabelAnchor(document, object)
      if (anchor !== undefined) include(anchor)
      continue
    }
    if (object?.kind === 'block-instance') {
      const bounds = blockInstanceBounds(document, object)
      if (bounds === null) continue
      include(bounds.min)
      include(bounds.max)
      continue
    }
    if (object?.kind === 'mesh') {
      const bounds = meshBoundsOf(object)
      if (bounds === undefined) continue
      include(bounds.min)
      include(bounds.max)
      continue
    }
    if (object?.kind === 'polysurface') {
      const bounds = boundsOfStoredPolySurface(object)
      if (bounds === null) continue
      include(bounds.min)
      include(bounds.max)
      continue
    }
    if (object?.kind === 'brep') {
      const bounds = boundsOfBrepObject(object)
      if (bounds === null) continue
      include(bounds.min)
      include(bounds.max)
    }
  }
  if (!found) return null
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

/**
 * 单个对象的**折线轮廓**（点/曲线/面/网格）：框选、捕捉候选与选中包围盒共用。
 *
 * - 点：单点、不闭合；
 * - 八种曲线：采样折线 + 闭合标记（圆/椭圆/闭合样条是真闭合）；
 * - 平面面：四个角点、闭合；
 * - 生成曲面：引用点（文档层只有控制点，真正的曲面网格在内核里）；
 * - 网格：包围盒 8 个角点——不逐顶点返回，大网格每次框选都投影全部顶点会卡，
 *   而“窗口/交叉选择”用包围盒判定已经够用（见 geo-select.js 的说明）。
 *
 * 引用缺失/坏字段返回 null：调用方（框选/捕捉）跳过这个对象，不抛异常。
 *
 * @returns {{points: number[][], closed: boolean}|null}
 */
export function objectOutline(document, object) {
  if (!isRecord(object)) return null
  if (object.kind === 'point') {
    const position = vec(object.point)
    return position === undefined ? null : { points: [position], closed: false }
  }
  if (GEO_CURVE_KINDS.includes(object.kind)) {
    const sampled = sampleCurveObject(document, object)
    if (sampled.points.length === 0) return null
    return { points: sampled.points, closed: sampled.closed === true }
  }
  if (isAnnotationKind(object.kind)) {
    // 注释用“线段端点 + 标签锚点”作为折线轮廓：框选/包围盒/捕捉都够用，
    // 不把屏幕精灵的尺寸算进世界包围盒（精灵尺寸依赖相机）。
    const points = []
    for (const segment of annotationSegments(document, object)) {
      points.push(segment[0], segment[1])
    }
    const anchor = annotationLabelAnchor(document, object)
    if (anchor !== undefined) points.push(anchor)
    return points.length === 0 ? null : { points, closed: false }
  }
  if (object.kind === 'planar-surface') {
    const geometry = surfaceGeometryOf(document, object)
    const corners = geometry === null ? null : geometry.corners
    if (!Array.isArray(corners) || corners.length < 3) return null
    return { points: corners, closed: true }
  }
  if (object.kind === 'brep') {
    // 占位/框选都用 bbox 8 角点：M1 没有三角化，不能按真实曲面轮廓判交。
    const bounds = boundsOfBrepObject(object)
    if (bounds === null) return null
    const points = []
    for (const x of [bounds.min[0], bounds.max[0]]) {
      for (const y of [bounds.min[1], bounds.max[1]]) {
        for (const z of [bounds.min[2], bounds.max[2]]) points.push([x, y, z])
      }
    }
    return { points, closed: false }
  }
  if (isSurfaceObject(object)) {
    const geometry = surfaceGeometryOf(document, object)
    if (geometry === null) return null
    const points = surfaceGeometryPoints(geometry)
    return points.length === 0 ? null : { points, closed: false }
  }
  if (object.kind === 'mesh') {
    const bounds = meshBoundsOf(object)
    if (bounds === undefined) return null
    const [minX, minY, minZ] = bounds.min
    const [maxX, maxY, maxZ] = bounds.max
    const points = []
    for (const x of [minX, maxX]) {
      for (const y of [minY, maxY]) {
        for (const z of [minZ, maxZ]) points.push([x, y, z])
      }
    }
    return { points, closed: false }
  }
  if (object.kind === 'block-instance') {
    // 整块作为一个选择单元：把展开图元的所有顶点拼成一条开放折线。
    // 窗口/交叉选择只需“全部顶点/任一交点”，不需要保留图元之间的拓扑。
    const expanded = expandBlockInstanceGeometry(document, object)
    if (!expanded.ok) return null
    const points = []
    for (const primitive of expanded.primitives) {
      if (primitive.kind === 'point') {
        points.push(primitive.position)
        continue
      }
      if (Array.isArray(primitive.corners)) {
        points.push(...primitive.corners)
        continue
      }
      if (Array.isArray(primitive.segments)) {
        for (const segment of primitive.segments) {
          if (Array.isArray(segment) && segment.length === 2 && Array.isArray(segment[0])) {
            points.push(segment[0], segment[1])
          } else if (Array.isArray(segment)) {
            points.push(segment)
          }
        }
        if (Array.isArray(primitive.label?.anchor)) points.push(primitive.label.anchor)
        continue
      }
      if (primitive.positions !== undefined) {
        const positions = primitive.positions
        for (let index = 0; index + 2 < positions.length; index += 3) {
          points.push([positions[index], positions[index + 1], positions[index + 2]])
        }
      }
    }
    return points.length === 0 ? null : { points, closed: false }
  }
  return null
}

/** 采样点的包围盒中心（曲线没有单一"自身坐标"，用极值中心最稳定）。 */
function sampledCenter(points) {
  if (!Array.isArray(points) || points.length === 0) return null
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
  return [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2]
}

/** 对象中心（点：自身；直线：中点；折线/面：顶点平均；新曲线：采样包围盒中心）。 */
export function objectCenter(document, id) {
  const object = findObject(document, id)
  if (object === undefined) return null
  if (object.kind === 'point') return vec(object.point) ?? null
  if (isAnnotationKind(object.kind)) {
    // 注释的“中心”就是标签锚点：`project(id)` 定位到文字附近，验收点击标签
    // 与框选/包围盒都得到直观结果。
    return annotationLabelAnchor(document, object) ?? null
  }
  if (isTypedCurveKind(object.kind) && object.kind !== 'nurbs-curve') {
    const shape = curveShapeOf(object)
    if (shape !== undefined) {
      if (shape.kind === 'line') {
        return [
          (shape.start[0] + shape.end[0]) / 2,
          (shape.start[1] + shape.end[1]) / 2,
          (shape.start[2] + shape.end[2]) / 2,
        ]
      }
      if (shape.kind === 'polyline') return averageOf(shape.vertices)
      if (shape.kind === 'arc' || shape.kind === 'ellipse') return [...shape.center]
      const sampled = sampleCurveShape(shape)
      return sampled.points.length === 0 ? null : sampledCenter(sampled.points)
    }
    return null
  }
  if (object.kind === 'nurbs-curve') {
    const primitive = curvePrimitiveOf(object)
    if (primitive !== undefined) {
      if (primitive.kind === 'line') {
        return [
          (primitive.start[0] + primitive.end[0]) / 2,
          (primitive.start[1] + primitive.end[1]) / 2,
          (primitive.start[2] + primitive.end[2]) / 2,
        ]
      }
      if (primitive.kind === 'polyline') {
        return averageOf(primitive.vertices)
      }
      if (primitive.kind === 'circle') return vec(primitive.center) ?? null
    }
    return sampledCenter(sampleCurveObject(document, object).points)
  }
  if (object.kind === 'trimmed-curve' || object.kind === 'offset-curve') {
    return sampledCenter(sampleCurveObject(document, object).points)
  }
  if (object.kind === 'planar-surface') {
    const geometry = surfaceGeometryOf(document, object)
    const corners = geometry === null ? null : geometry.corners
    if (!Array.isArray(corners) || corners.length === 0) return null
    return averageOf(corners)
  }
  if (object.kind === 'polysurface') {
    const bounds = boundsOfStoredPolySurface(object)
    if (bounds === null) return null
    return [
      (bounds.min[0] + bounds.max[0]) / 2,
      (bounds.min[1] + bounds.max[1]) / 2,
      (bounds.min[2] + bounds.max[2]) / 2,
    ]
  }
  if (object.kind === 'brep') {
    const bounds = boundsOfBrepObject(object)
    if (bounds === null) return null
    return [
      (bounds.min[0] + bounds.max[0]) / 2,
      (bounds.min[1] + bounds.max[1]) / 2,
      (bounds.min[2] + bounds.max[2]) / 2,
    ]
  }
  if (isSurfaceObject(object)) {
    // 生成曲面没有单一"自身坐标"：用引用点（轮廓/截面/路径/边界）的平均中心，
    // 至少保证 `project(id)` 落在曲面的可见区域内。
    const geometry = surfaceGeometryOf(document, object)
    if (geometry === null) return null
    const points = surfaceGeometryPoints(geometry)
    return points.length === 0 ? null : averageOf(points)
  }
  if (object.kind === 'mesh') {
    const bounds = meshBoundsOf(object)
    if (bounds === undefined) return null
    return [
      (bounds.min[0] + bounds.max[0]) / 2,
      (bounds.min[1] + bounds.max[1]) / 2,
      (bounds.min[2] + bounds.max[2]) / 2,
    ]
  }
  if (object.kind === 'block-instance') {
    const bounds = blockInstanceBounds(document, object)
    if (bounds === null) return null
    return [
      (bounds.min[0] + bounds.max[0]) / 2,
      (bounds.min[1] + bounds.max[1]) / 2,
      (bounds.min[2] + bounds.max[2]) / 2,
    ]
  }
  return null
}

function averageOf(points) {
  let x = 0
  let y = 0
  let z = 0
  for (const point of points) {
    x += point[0]
    y += point[1]
    z += point[2]
  }
  const count = points.length
  return [x / count, y / count, z / count]
}

/**
 * 单个对象的属性摘要（面板右半区）。
 *
 * 曲线族字段约定：
 *  - circle：`center` / `radius` / `normal` / `length`；
 *  - arc：`start` / `through` / `end` / `radius` / `sweep`（弧度）/ `length`；
 *  - ellipse：`center` / `majorRadius` / `minorRadius` / `rotation`（弧度）/ `length`；
 *  - spline：`fitPoints` / `fitPointCount` / `closed` / `length`；
 *  - nurbs-curve：`poles` / `poleCount` / `degree` / `periodic` / `rational` /
 *    `weights`（非有理时缺省）/ `length`（采样近似）；
 *  - trimmed-curve：`source` / `start` / `end` / `length`（近似）；
 *  - offset-curve：`source` / `distance` / `length`（近似）。
 *
 * @returns {null | {
 *   id: string, kind: string, kindLabel: string, name: string, visible: boolean,
 *   locked: boolean, layerId: string, layerName: string, group: string, color?: string,
 *   position?: number[], start?: number[], through?: number[], end?: number[],
 *   center?: number[], normal?: number[]|null, radius?: number, sweep?: number,
 *   majorRadius?: number, minorRadius?: number, rotation?: number,
 *   fitPoints?: number[][], fitPointCount?: number, vertices?: number[][],
 *   corners?: number[][], length?: number, area?: number, closed?: boolean,
 *   vertexCount?: number,
 * }}
 */
export function describeObject(document, id, extras = {}) {
  const object = findObject(document, id)
  if (object === undefined) return null
  const style = isRecord(object.style) ? object.style : {}
  const effective = effectiveGeoStyle(document, object)
  const layer = objectLayer(document, object)
  const summary = {
    id: object.id,
    kind: object.kind,
    kindLabel: GEO_KIND_LABELS[object.kind] ?? object.kind,
    name: typeof style.name === 'string' ? style.name : '',
    visible: effective.visible,
    locked: effective.locked,
    layerId: typeof object.layerId === 'string' ? object.layerId : '',
    layerName: typeof layer?.name === 'string' ? layer.name : '',
    // 用户编组：R5 `document.groups` 优先；旧 P212 `style.group` 只在对象
    // **没有文档组归属**时作为兼容虚拟组（映射策略见 geo-groups.js 文件头）。
    group: documentGroupNamesForObject(document, object.id)[0] ?? (typeof style.group === 'string' ? style.group.trim() : ''),
  }
  const docGroupNames = documentGroupNamesForObject(document, object.id)
  if (docGroupNames.length > 1) summary.groups = docGroupNames
  const legacyGroup = typeof style.group === 'string' ? style.group.trim() : ''
  if (legacyGroup !== '' && docGroupNames.length === 0) summary.legacyGroup = legacyGroup
  const userStrings = normalizedUserStrings(object.userStrings)
  if (userStrings !== undefined) summary.userStrings = userStrings
  const userData = normalizedUserData(object.userData)
  if (userData !== undefined) summary.userData = userData
  summary.userStringCount = userStrings === undefined ? 0 : Object.keys(userStrings).length
  summary.userDataCount = userData === undefined ? 0 : userData.length
  if (effective.color !== undefined) summary.color = effective.color
  if (object.kind === 'point') {
    const position = vec(object.point)
    if (position !== undefined) summary.position = position
    return summary
  }
  if (object.kind === 'block-definition') {
    const definitionObjects = Array.isArray(object.objects) ? object.objects : []
    summary.block = true
    summary.blockName = typeof object.name === 'string' ? object.name : ''
    summary.definitionId = object.id
    summary.definitionObjectCount = definitionObjects.length
    summary.instanceCount = blockDefinitionInstanceCount(document, object.id)
    summary.nested = definitionObjects.some((inner) => inner?.kind === 'block-instance')
    summary.nestingDepth = blockDefinitionNestingDepth(document, object.id)
    summary.objectKinds = [...new Set(definitionObjects.map((inner) => inner?.kind).filter(Boolean))]
    // 块定义不在模型空间，不能移动/旋转；面板给明确原因而不是一排「—」。
    summary.transformHint = t('cad3d.model.definitions-are-not-displayed-directly-insert')
    return summary
  }
  if (object.kind === 'block-instance') {
    const definition = findBlockDefinition(document, object.definitionId)
    const definitionObjects = Array.isArray(definition?.objects) ? definition.objects : []
    const expanded = expandBlockInstanceGeometry(document, object)
    summary.block = true
    summary.blockName = typeof definition?.name === 'string' ? definition.name : ''
    summary.definitionId = typeof object.definitionId === 'string' ? object.definitionId : ''
    summary.definitionObjectCount = definitionObjects.length
    summary.nested = definitionObjects.some((inner) => inner?.kind === 'block-instance')
    summary.nestingDepth = blockInstanceNestingDepth(document, object)
    summary.insert = finiteVec3(object.insert, [0, 0, 0])
    summary.rotation = Number.isFinite(object.rotation) ? object.rotation : 0
    summary.scale = finiteVec3(object.scale, GEO_BLOCK_DEFAULT_SCALE)
    summary.primitiveCount = expanded.primitives.length
    if (expanded.warnings.length > 0) summary.blockWarnings = expanded.warnings
    return summary
  }
  if (isAnnotationKind(object.kind)) {
    const resolved = resolveAnnotation(document, object)
    if (resolved !== undefined) {
      summary.annotation = resolved
      summary.measurement = resolved.measurement
      summary.annotationText = annotationLabelText(object, resolved)
      summary.points = resolved.points
      summary.pointCount = resolved.points.length
    }
    summary.precision = annotationPrecision(object)
    if (typeof object.textOverride === 'string') summary.textOverride = object.textOverride
    if (typeof object.text === 'string') summary.text = object.text
    if (typeof object.offset === 'object' && object.offset !== null) {
      summary.offset = [object.offset[0], object.offset[1], object.offset[2]]
    }
    if (object.kind === 'text' || object.kind === 'leader') {
      if (Number.isFinite(object.height)) summary.height = object.height
      if (Number.isFinite(object.rotation)) summary.rotation = object.rotation
    }
    if (object.kind === 'linear-dimension') {
      summary.startRef = object.start
      summary.endRef = object.end
    } else if (object.kind === 'text') {
      summary.positionRef = object.position
    } else if (object.kind === 'leader') {
      summary.pointRefs = Array.isArray(object.points) ? [...object.points] : []
    } else if (object.kind === 'level') {
      summary.positionRef = object.point
    }
    return summary
  }
  if (isTypedCurveKind(object.kind) && object.kind !== 'nurbs-curve') {
    // R4：属性面板按类型给字段（线/弧/椭圆/折线/复合曲线），不再只显示
    // “这是一条 NURBS”。字段名与 `geo-typed-curve.js` 的 shape 同口径。
    const shape = curveShapeOf(object)
    if (shape === undefined) return summary
    summary.curveType = shape.kind
    summary.length = curveShapeLength(shape)
    summary.closed = curveShapeIsClosed(shape)
    if (shape.kind === 'line') {
      summary.start = [...shape.start]
      summary.end = [...shape.end]
      const direction = subtract(shape.end, shape.start)
      summary.angle = Math.atan2(direction[1], direction[0])
      summary.direction = direction
    } else if (shape.kind === 'arc') {
      summary.center = [...shape.center]
      summary.normal = normalizeVector(vec(shape.normal)) ?? null
      summary.radius = shape.radius
      summary.startAngle = shape.startAngle
      summary.endAngle = shape.endAngle
      summary.sweep = shapePositiveSweep(shape.startAngle, shape.endAngle)
      summary.fullCircle = isFullTurnSweep(shape.startAngle, shape.endAngle)
      const ends = curveShapeEndpoints(shape)
      if (ends !== undefined) {
        summary.start = ends.start
        summary.end = ends.end
      }
      if (Array.isArray(shape.xAxis)) summary.xAxis = [...shape.xAxis]
    } else if (shape.kind === 'ellipse') {
      summary.center = [...shape.center]
      summary.normal = normalizeVector(vec(shape.normal)) ?? null
      summary.xAxis = [...shape.xAxis]
      summary.majorRadius = shape.majorRadius
      summary.minorRadius = shape.minorRadius
      summary.startAngle = shape.startAngle
      summary.endAngle = shape.endAngle
      summary.sweep = shapePositiveSweep(shape.startAngle, shape.endAngle)
      summary.fullEllipse = isFullTurnSweep(shape.startAngle, shape.endAngle)
      // 周长 = **整椭圆**周长（数值积分，复合 Simpson 1024 区间）；
      // 椭圆弧的 `length` 是按扫角比例折算的弧长。
      summary.circumference = curveShapeLength({
        ...shape,
        startAngle: 0,
        endAngle: Math.PI * 2,
      })
      const ends = curveShapeEndpoints(shape)
      if (ends !== undefined) {
        summary.start = ends.start
        summary.end = ends.end
      }
    } else if (shape.kind === 'polyline') {
      summary.vertices = shape.vertices.map((point) => [...point])
      summary.vertexCount = shape.vertices.length
      summary.closed = shape.closed === true
    } else if (shape.kind === 'polycurve') {
      summary.segments = shape.segments.map((segment) => cloneCurveShape(segment))
      summary.segmentCount = shape.segments.length
      summary.continuity = shape.continuity
      summary.closed = shape.closed === true
      summary.segmentTypes = curveShapeHistogram(shape.segments)
      summary.segmentKinds = shape.segments.map((segment) => segment.kind)
      if (Array.isArray(shape.segmentDomains)) {
        summary.segmentDomains = shape.segmentDomains.map((entry) => [entry[0], entry[1]])
      }
    }
    summary.controlPointGroups = []
    return summary
  }
  if (object.kind === 'nurbs-curve') {
    const poleCount = Array.isArray(object.controlPoints) ? object.controlPoints.length : 0
    const poles = nurbsPolesOf(document, object) ?? []
    // 极点坐标只读摘要：面板显示数量，调试/验收需要时能拿到点的实际位置。
    summary.poles = poles
    summary.poleCount = poleCount
    if (Number.isInteger(object.degree)) summary.degree = object.degree
    // 节点/重数是面板与验收要看的字段：节点编辑会同时改变极点数量和它们，
    // 摘要里给整份数组，避免面板再自己读一次文档对象。
    summary.knots = Array.isArray(object.knots) ? [...object.knots] : []
    summary.multiplicities = Array.isArray(object.multiplicities)
      ? [...object.multiplicities]
      : []
    summary.periodic = object.periodic === true
    const weights = nurbsWeightsOf(object, poleCount)
    summary.rational = weights !== undefined
    if (weights !== undefined) summary.weights = weights
    summary.controlPointGroups = [
      { label: t('cad3d.panel.poles'), pointCount: poleCount, readOnly: false, kind: 'curve' },
    ]
    // 初等提示：属性面板按 `primitive.kind` 显示“线/折线/圆/弧/椭圆/样条”的
    // 专属参数；提示缺失时只显示 NURBS 字段（自由曲线）。
    const primitive = curvePrimitiveOf(object)
    if (primitive !== undefined) {
      summary.primitive = primitive
      summary.primitiveKind = primitive.kind
      summary.kindLabel =
        {
          line: t('cad3d.panel.line'),
          polyline: t('cad3d.panel.polyline'),
          circle: t('cad3d.panel.circle'),
          arc: t('cad3d.panel.arc'),
          ellipse: t('cad3d.panel.ellipse'),
          spline: t('cad3d.panel.spline'),
        }[primitive.kind] ?? summary.kindLabel
      switch (primitive.kind) {
        case 'line':
          summary.start = [...primitive.start]
          summary.end = [...primitive.end]
          break
        case 'polyline':
          summary.vertices = primitive.vertices.map((point) => [...point])
          summary.vertexCount = primitive.vertices.length
          summary.closed = primitive.closed === true
          break
        case 'circle':
          summary.center = [...primitive.center]
          summary.normal = normalizeVector(vec(primitive.normal)) ?? null
          summary.radius = primitive.radius
          break
        case 'arc': {
          const arc = primitiveArcPoints(primitive)
          if (arc !== undefined) {
            summary.start = arc.start
            summary.through = arc.through
            summary.end = arc.end
            summary.center = [...primitive.center]
            summary.normal = arc.normal
            summary.radius = primitive.radius
            summary.sweep = arc.sweep
          }
          break
        }
        case 'ellipse':
          summary.center = [...primitive.center]
          summary.normal = normalizeVector(vec(primitive.normal)) ?? null
          summary.majorRadius = primitive.majorRadius
          summary.minorRadius = primitive.minorRadius
          summary.rotation = primitive.rotation
          break
        case 'spline':
          summary.fitPoints = primitive.fitPoints.map((point) => [...point])
          summary.fitPointCount = primitive.fitPoints.length
          summary.closed = primitive.closed === true
          break
      }
    }
    summary.length = curveLengthObject(document, object)
    return summary
  }
  if (object.kind === 'trimmed-curve') {
    summary.source = typeof object.source === 'string' ? object.source : ''
    if (Number.isFinite(object.start)) summary.start = object.start
    if (Number.isFinite(object.end)) summary.end = object.end
    summary.length = curveLengthObject(document, object)
    return summary
  }
  if (object.kind === 'offset-curve') {
    summary.source = typeof object.source === 'string' ? object.source : ''
    if (Number.isFinite(object.distance)) summary.distance = object.distance
    summary.length = curveLengthObject(document, object)
    return summary
  }
  if (object.kind === 'mesh') {
    const stats = meshStatsOf(object)
    if (stats !== undefined) {
      summary.vertexCount = stats.vertexCount
      summary.triangleCount = stats.triangleCount
      if (Number.isFinite(stats.edgeCount)) summary.edgeCount = stats.edgeCount
      if (Number.isFinite(stats.boundaryEdgeCount)) {
        summary.boundaryEdgeCount = stats.boundaryEdgeCount
      }
      if (Number.isFinite(stats.boundaryLoopCount)) {
        summary.boundaryLoopCount = stats.boundaryLoopCount
      }
      if (Number.isFinite(stats.nonManifoldEdgeCount)) {
        summary.nonManifoldEdgeCount = stats.nonManifoldEdgeCount
      }
      // M3/P250：水密/流形来自客户端拓扑；面板「水密」行直接读这两个字段。
      if (typeof stats.manifold === 'boolean') summary.manifold = stats.manifold
      if (typeof stats.watertight === 'boolean') summary.watertight = stats.watertight
      if (Number.isFinite(stats.averageEdgeLength)) {
        summary.averageEdgeLength = stats.averageEdgeLength
      }
      if (stats.bounds !== undefined) summary.meshBounds = stats.bounds
      if (stats.poly !== undefined) summary.poly = stats.poly
      // 客户端离散体积/面积：闭合网格上与内核 measure 同值，且不依赖内核是否就绪。
      if (stats.volume !== undefined) summary.volume = stats.volume
      if (stats.area !== undefined) summary.meshArea = stats.area
    }
    // 内核测量（第二参数 `extras.mesh`，来自 geo-mesh-session）：有就覆盖体积/
    // 面积/包围盒/流形；没有时内核专属字段保持缺省，面板显示「—」。
    const meshInfo = isRecord(extras) && isRecord(extras.mesh) ? extras.mesh : undefined
    if (meshInfo !== undefined) {
      const meshId =
        typeof meshInfo.meshId === 'string' && meshInfo.meshId !== '' ? meshInfo.meshId : null
      const error =
        typeof meshInfo.error === 'string' && meshInfo.error.trim() !== ''
          ? meshInfo.error
          : null
      summary.meshStatus =
        error !== null
          ? 'error'
          : meshInfo.loading === true
            ? 'loading'
            : meshId !== null
              ? 'ready'
              : 'idle'
      if (meshId !== null) summary.meshId = meshId
      if (error !== null) summary.meshError = error
      // M5/P253：最近一次只读分析（曲率/拔模/统计/边）缓存，面板据此显示数字；
      // 已由会话 normalize 成纯对象，这里不重复校验。
      if (isRecord(meshInfo.analysis)) summary.analysis = meshInfo.analysis
      const measure = isRecord(meshInfo.measure) ? meshInfo.measure : undefined
      if (measure !== undefined) {
        if (Number.isFinite(measure.volume)) {
          summary.volume = measure.volume
          summary.volumeSource = 'kernel'
        }
        if (Number.isFinite(measure.area)) summary.kernelArea = measure.area
        if (typeof measure.manifold === 'boolean') summary.manifold = measure.manifold
        const bounds = isRecord(measure.bounds) ? measure.bounds : undefined
        if (
          bounds !== undefined &&
          Array.isArray(bounds.min) &&
          Array.isArray(bounds.max)
        ) {
          summary.kernelBounds = { min: [...bounds.min], max: [...bounds.max] }
        }
      }
    }
    return summary
  }
  if (object.kind === 'planar-surface') {
    const geometry = surfaceGeometryOf(document, object)
    const corners = geometry === null ? null : geometry.corners
    if (Array.isArray(corners) && corners.length >= 3) {
      // 四边面给四角；其它多边形给整条边界，客户端/面板按数组渲染。
      summary.corners = corners
      summary.normal = polygonNormal(corners)
      summary.area = polygonArea(corners)
    }
  }
  if (object.kind === 'nurbs-surface') {
    const shape = Array.isArray(object.poles) && Array.isArray(object.poles[0])
      ? { rows: object.poles.length, columns: object.poles[0].length }
      : null
    summary.degreeU = object.degreeU
    summary.degreeV = object.degreeV
    summary.poleRows = shape === null ? 0 : shape.rows
    summary.poleColumns = shape === null ? 0 : shape.columns
    summary.rational = Array.isArray(object.weights) && object.weights.length > 0
    summary.closedU = object.closedU === true
    summary.closedV = object.closedV === true
    summary.poles =
      shape === null
        ? null
        : object.poles.map((row) => row.map((point) => [point[0], point[1], point[2]]))
    summary.profileCount = surfaceProfileCount(document, object)
    const geometry = surfaceGeometryOf(document, object)
    if (geometry !== null) {
      const localBounds = boundsOfPoints(surfaceGeometryPoints(geometry))
      if (localBounds !== null) summary.bounds = localBounds
    }
    // 内核面积/包围盒由曲面会话提供（native sidecar 的未修剪面）；未就绪时
    // 如实保留状态，不拿控制网面积冒充精确面积。
    const surfaceInfo = isRecord(extras) && isRecord(extras.surface) ? extras.surface : undefined
    if (surfaceInfo !== undefined) {
      const surfaceId =
        typeof surfaceInfo.surfaceId === 'string' && surfaceInfo.surfaceId !== ''
          ? surfaceInfo.surfaceId
          : null
      const error =
        typeof surfaceInfo.error === 'string' && surfaceInfo.error.trim() !== ''
          ? surfaceInfo.error
          : null
      summary.surfaceStatus =
        error !== null ? 'error' : surfaceInfo.loading === true ? 'loading' : surfaceId !== null ? 'ready' : 'idle'
      if (surfaceId !== null) summary.surfaceId = surfaceId
      if (error !== null) summary.surfaceError = error
      if (Number.isFinite(surfaceInfo.area)) {
        summary.area = surfaceInfo.area
        summary.areaSource = 'kernel'
      }
      if (Number.isFinite(surfaceInfo.faceCount)) summary.faceCount = surfaceInfo.faceCount
    }
    return summary
  }
  if (object.kind === 'polysurface') {
    summary.area = Number.isFinite(object.area) ? object.area : undefined
    summary.bounds = boundsOfStoredPolySurface(object) ?? undefined
    summary.faceCount = Array.isArray(object.topology?.faces)
      ? object.topology.faces.length
      : 0
    summary.edgeCount = Array.isArray(object.topology?.edges)
      ? object.topology.edges.length
      : 0
    summary.vertexCount = Number.isFinite(object.mesh?.vertexCount) ? object.mesh.vertexCount : 0
    summary.triangleCount = Number.isFinite(object.mesh?.triangleCount)
      ? object.mesh.triangleCount
      : 0
    summary.valid = object.valid === true
    summary.solid = object.topology?.solid === true
    summary.polySurface = true
    // P261：逐面颜色覆盖（验收/调试读；面板从子对象属性区渲染）。
    summary.faceColors =
      object.faceColors !== undefined && isRecord(object.faceColors)
        ? { ...object.faceColors }
        : null
    summary.faceTriangleCounts = Array.isArray(object.topology?.faces)
      ? object.topology.faces.map((face) =>
          Number.isInteger(face?.triangleCount) ? face.triangleCount : null,
        )
      : []
  } else if (object.kind === 'brep') {
    // M1-B2：中性 B-Rep 的计数直接来自拓扑表；面积/体积要内核求值，M1 不给。
    const brep = isRecord(object.brep) ? object.brep : {}
    const count = (value) => (Array.isArray(value) ? value.length : 0)
    summary.faceCount = count(brep.faces)
    summary.edgeCount = count(brep.edges)
    summary.vertexCount = count(brep.vertices)
    summary.trimCount = count(brep.trims)
    summary.loopCount = count(brep.loops)
    summary.surfaceCount = count(brep.surfaces)
    summary.curveCount = count(brep.curves)
    summary.shellCount = count(brep.shells)
    summary.topologyComplete = object.topologyComplete === true
    summary.solid = isRecord(brep.flags) && brep.flags.solid === true
    summary.neutralBrep = true
    const bounds = boundsOfBrepObject(object)
    if (bounds !== null) summary.bounds = bounds
    summary.meshLoaded =
      Array.isArray(object.mesh?.positions) && object.mesh.positions.length >= 9
    summary.triangleCount = summary.meshLoaded
      ? Math.floor((object.mesh.indices?.length ?? 0) / 3)
      : 0
    // M2-B：显示三角化的状态来自客户端调度器（第二参数），不是文档字段。
    // 排队/在飞/失败/预算都如实显示；失败时保留 bbox 占位并给可读原因。
    const brepTessellation = isRecord(extras) && isRecord(extras.brep) ? extras.brep : undefined
    if (brepTessellation !== undefined) {
      const status =
        brepTessellation.status === 'queued' ||
        brepTessellation.status === 'running' ||
        brepTessellation.status === 'done' ||
        brepTessellation.status === 'error'
          ? brepTessellation.status
          : 'idle'
      summary.brepTessellationStatus = status
      // M3：当前画的是粗档还是细档（显示缓存语义，不进文档）。
      summary.brepTessellationTier =
        brepTessellation.tier === 'coarse' || brepTessellation.tier === 'fine'
          ? brepTessellation.tier
          : null
      if (status === 'done' && Number.isFinite(brepTessellation.triangleCount)) {
        summary.meshLoaded = true
        summary.triangleCount = brepTessellation.triangleCount
      }
      if (status === 'done' && Number.isFinite(brepTessellation.vertexCount)) {
        summary.meshVertexCount = brepTessellation.vertexCount
      }
      if (status === 'error' && isRecord(brepTessellation.error)) {
        summary.brepTessellationError =
          typeof brepTessellation.error.message === 'string'
            ? brepTessellation.error.message
            : t('cad3d.model.tessellation-failed')
        summary.brepTessellationErrorCode =
          typeof brepTessellation.error.code === 'string'
            ? brepTessellation.error.code
            : null
      }
    }
    summary.brepDisplay =
      summary.meshLoaded
        ? 'mesh'
        : summary.brepTessellationStatus === 'queued' ||
            summary.brepTessellationStatus === 'running'
          ? 'tessellating'
          : 'bbox-wireframe'
  } else if (isSurfaceObject(object)) {
    summary.profileCount = surfaceProfileCount(document, object)
    const geometry = surfaceGeometryOf(document, object)
    if (geometry !== null) {
      const localBounds = boundsOfPoints(surfaceGeometryPoints(geometry))
      if (localBounds !== null) summary.bounds = localBounds
    }
    // 内核面积/包围盒由 `geo-surface-session.js` 提供（第二参数）：面板不 fetch，
    // 未就绪时如实返回状态，绝不把"0"或模型估计值伪装成内核结果。
    const surfaceInfo = isRecord(extras) && isRecord(extras.surface) ? extras.surface : undefined
    if (surfaceInfo !== undefined) {
      const surfaceId =
        typeof surfaceInfo.surfaceId === 'string' && surfaceInfo.surfaceId !== ''
          ? surfaceInfo.surfaceId
          : null
      const error =
        typeof surfaceInfo.error === 'string' && surfaceInfo.error.trim() !== ''
          ? surfaceInfo.error
          : null
      summary.surfaceStatus =
        error !== null ? 'error' : surfaceInfo.loading === true ? 'loading' : surfaceId !== null ? 'ready' : 'idle'
      if (surfaceId !== null) summary.surfaceId = surfaceId
      if (error !== null) summary.surfaceError = error
      if (Number.isFinite(surfaceInfo.area)) {
        summary.area = surfaceInfo.area
        summary.areaSource = 'kernel'
      }
      const info = isRecord(surfaceInfo.info) ? surfaceInfo.info : undefined
      const kernelBounds = isRecord(info?.bounds) ? info.bounds : undefined
      if (
        kernelBounds !== undefined &&
        Array.isArray(kernelBounds.min) &&
        Array.isArray(kernelBounds.max)
      ) {
        summary.kernelBounds = { min: [...kernelBounds.min], max: [...kernelBounds.max] }
      }
      if (Number.isFinite(surfaceInfo.faceCount)) summary.faceCount = surfaceInfo.faceCount
      // S5/P258：最近一次曲面只读分析（曲率/拔模/断面/统计）。会话已归一化，
      // 这里不重复校验，面板/验收读同一份结果。
      if (isRecord(surfaceInfo.analysis)) summary.surfaceAnalysis = surfaceInfo.analysis
    }
  }
  return summary
}

function surfaceNormalFrom(origin, uPoint, vPoint) {
  const normal = cross(subtract(uPoint, origin), subtract(vPoint, origin))
  const length = lengthOf(normal)
  if (!(length > 0)) return null
  return [normal[0] / length, normal[1] / length, normal[2] / length]
}

/**
 * 选中摘要：数量 + 按类型统计的文案（`2 点 · 1 圆`）。
 *
 * 面板标题与状态栏共用一份实现：类型顺序固定为分组顺序（点 → 曲线 → 面 →
 * 网格），而不是用户点选顺序，避免同一批选择在两处显示不同的排列。不存在的
 * id 跳过（undo/删对象后选择可能短暂落后于文档）。
 *
 * @returns {{count:number, parts:Array<{kind:string,label:string,count:number}>, text:string}}
 */
export function selectionSummary(document, ids) {
  const parts = []
  if (!isArchDocument(document) || !Array.isArray(ids) || ids.length === 0) {
    return { count: 0, parts, text: '' }
  }
  const counts = new Map()
  const seen = new Set()
  let count = 0
  for (const id of ids) {
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue
    seen.add(id)
    const object = findObject(document, id)
    if (object === undefined) continue
    count += 1
    counts.set(object.kind, (counts.get(object.kind) ?? 0) + 1)
  }
  for (const group of GEO_GROUPS) {
    for (const kind of group.kinds) {
      const value = counts.get(kind)
      if (value === undefined || value === 0) continue
      parts.push({ kind, label: GEO_KIND_LABELS[kind] ?? kind, count: value })
    }
  }
  const text = parts.map((part) => `${part.count} ${part.label}`).join(' · ')
  return { count, parts, text }
}

/** 按点 / 曲线 / 注释 / 面 / 网格分组（对象列表用），保持文档内顺序。 */
export function groupObjects(document) {
  const groups = {
    points: [],
    curves: [],
    annotations: [],
    surfaces: [],
    breps: [],
    meshes: [],
  }
  if (!isArchDocument(document)) return groups
  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    if (object.kind === 'point') groups.points.push(object)
    else if (GEO_CURVE_KINDS.includes(object.kind)) groups.curves.push(object)
    else if (isAnnotationKind(object.kind)) groups.annotations.push(object)
    else if (isSurfaceObject(object)) groups.surfaces.push(object)
    else if (object.kind === 'brep') groups.breps.push(object)
    else if (object.kind === 'mesh') groups.meshes.push(object)
  }
  return groups
}

/* ── 屏幕投影与拾取（不依赖 three） ───────────────────────────── */

/**
 * 世界坐标 → 屏幕 CSS 像素。
 *
 * `viewProjection` 是 4×4 **列主序**矩阵（three.js `Matrix4.elements` 的口径），
 * 传数组或 `{elements}` 都可以。相机后方的点返回 null（`w <= 0`），
 * 这样调试钩子不会把"点在脑后"投影成一个假坐标。
 *
 * @param {readonly number[]} point
 * @param {readonly number[]|{elements:number[]}} viewProjection
 * @param {number} width
 * @param {number} height
 * @returns {{x:number, y:number, depth:number}|null}
 */
export function projectPointToScreen(point, viewProjection, width, height) {
  const e = Array.isArray(viewProjection) ? viewProjection : viewProjection?.elements
  if (!Array.isArray(e) || e.length < 16) return null
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  const [x, y, z] = point
  const clipX = e[0] * x + e[4] * y + e[8] * z + e[12]
  const clipY = e[1] * x + e[5] * y + e[9] * z + e[13]
  const clipW = e[3] * x + e[7] * y + e[11] * z + e[15]
  if (!Number.isFinite(clipX) || !Number.isFinite(clipY) || !Number.isFinite(clipW)) return null
  if (!(clipW > 0)) return null
  const ndcX = clipX / clipW
  const ndcY = clipY / clipW
  return {
    x: (ndcX * 0.5 + 0.5) * width,
    y: (0.5 - ndcY * 0.5) * height,
    depth: clipW,
  }
}

function distanceToSegment2D(px, py, ax, ay, bx, by) {
  const dx = bx - ax
  const dy = by - ay
  const lengthSq = dx * dx + dy * dy
  if (lengthSq === 0) return Math.hypot(px - ax, py - ay)
  let t = ((px - ax) * dx + (py - ay) * dy) / lengthSq
  if (t < 0) t = 0
  else if (t > 1) t = 1
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

function pointInTriangle2D(px, py, a, b, c) {
  const sign = (p1, p2, p3) =>
    (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y)
  const d1 = sign({ x: px, y: py }, a, b)
  const d2 = sign({ x: px, y: py }, b, c)
  const d3 = sign({ x: px, y: py }, c, a)
  const hasNegative = d1 < 0 || d2 < 0 || d3 < 0
  const hasPositive = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNegative && hasPositive)
}

/**
 * 屏幕空间拾取（单测与无 three 环境用；真机视口用 Raycaster 后转成同样的
 * `{id, kind, distance}` 再交给 {@link pickByPriority}）。
 *
 * 面的命中用投影后的两个三角形判断；曲线（含圆/弧/椭圆/样条）按采样折线
 * 参与线拾取，与直线/多段线同优先级；三角网格（P176）按投影三角形命中，
 * 排在面之后。优先级固定为点 > 曲线 > 面 > 网格：一个点叠在面上时永远选点。
 *
 * @param {object} document
 * @param {readonly number[]|{elements:number[]}} viewProjection
 * @param {number} width 画布 CSS 宽度
 * @param {number} height 画布 CSS 高度
 * @param {{x:number, y:number}} pointer 画布内 CSS 坐标
 * @param {{pointTolerance?:number, lineTolerance?:number}} [options]
 * @returns {{id:string, kind:string, distance:number}|null}
 */
export function pickInScreenSpace(document, viewProjection, width, height, pointer, options = {}) {
  const pointTolerance = Number.isFinite(options.pointTolerance) ? options.pointTolerance : 8
  const lineTolerance = Number.isFinite(options.lineTolerance) ? options.lineTolerance : 6
  const data = buildDrawData(document)
  const hits = []
  const project = (position) => projectPointToScreen(position, viewProjection, width, height)

  for (const point of data.points) {
    if (!point.visible || point.locked) continue
    const screen = project(point.position)
    if (screen === null) continue
    const d = Math.hypot(pointer.x - screen.x, pointer.y - screen.y)
    if (d <= pointTolerance) hits.push({ id: point.id, kind: 'point', distance: d })
  }

  const considerSegments = (id, kind, vertices) => {
    let best = Infinity
    for (let index = 1; index < vertices.length; index += 1) {
      const a = project(vertices[index - 1])
      const b = project(vertices[index])
      if (a === null || b === null) continue
      const d = distanceToSegment2D(pointer.x, pointer.y, a.x, a.y, b.x, b.y)
      if (d < best) best = d
    }
    if (best <= lineTolerance) hits.push({ id, kind, distance: best })
  }

  for (const curve of data.curves) {
    if (!curve.visible || curve.locked) continue
    considerSegments(curve.id, curve.kind, closedCurveVertices(curve.segments, curve.closed))
  }
  // 注释（P217）：线段按屏幕距离命中；文字/引线/标高的标签再按锚点距离兜底
  // （text 注释没有线段，只能靠标签选中）。
  for (const annotation of data.annotations) {
    if (!annotation.visible || annotation.locked) continue
    // 每段独立判定，不能把 `[[a,b],[c,d]]` 摊平成 a,b,c,d（会多出 b→c）。
    for (const segment of annotation.segments) {
      considerSegments(annotation.id, annotation.kind, segment)
    }
    const anchor = project(annotation.label.anchor)
    if (anchor !== null) {
      const d = Math.hypot(pointer.x - anchor.x, pointer.y - anchor.y)
      if (d <= Math.max(lineTolerance, 12)) {
        hits.push({ id: annotation.id, kind: annotation.kind, distance: d })
      }
    }
  }
  for (const surface of data.surfaces) {
    if (!surface.visible || surface.locked) continue
    // 生成曲面（拉伸/旋转/…）的显示网格在内核里，屏幕空间拾取没有三角形；
    // 真机视口用 Raycaster 命中 mesh，这里跳过它们而不是抛异常。
    if (!Array.isArray(surface.corners) || !Array.isArray(surface.triangles)) continue
    const projected = surface.corners.map(project)
    if (projected.some((corner) => corner === null)) continue
    const inside = surface.triangles.some((triangle) => {
      const a = project(triangle[0])
      const b = project(triangle[1])
      const c = project(triangle[2])
      if (a === null || b === null || c === null) return false
      return pointInTriangle2D(pointer.x, pointer.y, a, b, c)
    })
    if (inside) hits.push({ id: surface.id, kind: 'planar-surface', distance: 0 })
  }
  // 中性 B-Rep（M1-B2）：没有 mesh 时按 bbox 线框拾取；有 mesh 时走下面的
  // 网格三角形路径（kind 仍是 brep）。
  for (const brep of data.breps ?? []) {
    if (!brep.visible || brep.locked) continue
    considerSegments(brep.id, 'brep', brep.edges)
  }
  // 三角网格（P176/M5b）：真机视口用 Raycaster；无 three 的屏幕拾取按投影三角形
  // 判断，保持与面同一套“点在三角形内”的规则，优先级更低（见 GEO_PICK_PRIORITY）。
  for (const mesh of data.meshes) {
    if (!mesh.visible || mesh.locked) continue
    const positions = mesh.positions
    const indices = mesh.indices
    if (!positions || positions.length < 9 || !indices || indices.length < 3) continue
    const projected = []
    let visible = true
    for (let index = 0; index + 2 < positions.length; index += 3) {
      const screen = project([positions[index], positions[index + 1], positions[index + 2]])
      if (screen === null) {
        visible = false
        break
      }
      projected.push(screen)
    }
    if (!visible) continue
    let inside = false
    for (let index = 0; index + 2 < indices.length; index += 3) {
      const a = projected[indices[index]]
      const b = projected[indices[index + 1]]
      const c = projected[indices[index + 2]]
      if (a === undefined || b === undefined || c === undefined) continue
      if (pointInTriangle2D(pointer.x, pointer.y, a, b, c)) {
        inside = true
        break
      }
    }
    if (inside) hits.push({ id: mesh.id, kind: mesh.kind === 'brep' ? 'brep' : 'mesh', distance: 0 })
  }

  return pickByPriority(hits)
}

/**
 * 从候选命中里按优先级选一个：点(0) > 线/曲线(1) > 面(2) > 网格(3)；
 * 同优先级按距离近的赢。视口把 Raycaster 结果整理成同样结构后调用它，
 * 这样"点压线、线压面"的规则只有一份。
 */
export function pickByPriority(hits) {
  if (!Array.isArray(hits) || hits.length === 0) return null
  let best = null
  for (const hit of hits) {
    if (!isRecord(hit) || typeof hit.id !== 'string' || hit.id === '') continue
    const priority =
      GEO_PICK_PRIORITY[hit.kind] === undefined ? Number.POSITIVE_INFINITY : GEO_PICK_PRIORITY[hit.kind]
    const distance = Number.isFinite(hit.distance) ? hit.distance : Number.POSITIVE_INFINITY
    if (best === null || priority < best.priority || (priority === best.priority && distance < best.distance)) {
      best = { priority, distance, hit: { id: hit.id, kind: hit.kind, distance } }
    }
  }
  return best === null ? null : best.hit
}

/** 命中 → 视口对外形状（`point` 等额外字段不往外带，只给调用方判断用的三件套）。 */
function compactHit(hit) {
  return {
    id: hit.id,
    kind: hit.kind,
    distance: Number.isFinite(hit.distance) ? hit.distance : Number.POSITIVE_INFINITY,
  }
}

/** 锁定命中只作为“底下再没有可选项”时的提示来源，带 `locked:true` 交回命令层。 */
function lockedFallback(hit) {
  return hit === null || hit === undefined ? null : { ...compactHit(hit), locked: true }
}

/**
 * 按允许的对象 kind 过滤命中（P310 子对象穿透拾取）。
 *
 * `hits` 必须按射线距离**由近到远**排列（视口直接传 Raycaster 的交点顺序）。
 * 不允许的 kind 直接跳过、继续看下一个命中，而不是让“最近但用不了”的对象
 * 终止这次拾取——这正是子对象命令（Split / Untrim 面等只接受 `poly-face` /
 * `poly-edge`）被 `offset-surface` / `shell-surface` 引用者盖住时，还能点到
 * 底下多重曲面的原因。
 *
 * 口径：
 *  - `kinds` 为空（或全是空串）= **无过滤**，退回既有优先级语义
 *    （点 > 线/曲线 > 面 > 网格），与 `pickByPriority` 逐像素一致；
 *  - 有过滤：允许集合内按距离近者优先（这些对象本来就同级，不存在“点压线”）；
 *  - 锁定对象不可选：先跳过它继续往下找；只有底下再没有可选命中时才回退成
 *    带 `locked:true` 的命中，让命令层给出“图层已锁定”提示（与无过滤一致）；
 *  - 隐藏对象不会出现在 `hits` 里（视口不进拾取层），这里不再判可见性。
 *
 * @param {Array<{id?:string, kind?:string, distance?:number, locked?:boolean}>} hits
 * @param {string[]|null|undefined} [kinds] 允许的对象 kind
 * @returns {{id:string, kind:string, distance:number, locked?:boolean}|null}
 */
export function pickAllowedKinds(hits, kinds) {
  const list = Array.isArray(hits) ? hits : []
  const allowed = Array.isArray(kinds)
    ? [...new Set(kinds.filter((kind) => typeof kind === 'string' && kind !== ''))]
    : []
  if (allowed.length === 0) {
    // 默认语义：未锁定按优先级赢；鼠标底下只有锁定对象时才回退给锁定命中。
    const unlocked = pickByPriority(list.filter((hit) => isRecord(hit) && hit.locked !== true))
    if (unlocked !== null) return unlocked
    return lockedFallback(pickByPriority(list.filter((hit) => isRecord(hit) && hit.locked === true)))
  }
  let lockedHit = null
  for (const hit of list) {
    if (!isRecord(hit) || typeof hit.id !== 'string' || hit.id === '') continue
    if (!allowed.includes(hit.kind)) continue
    if (hit.locked === true) {
      if (lockedHit === null) lockedHit = hit
      continue
    }
    return compactHit(hit)
  }
  return lockedFallback(lockedHit)
}

/* ── 显示格式 ───────────────────────────────────────────────── */

/** 固定小数位（默认 3 位，米制工程习惯），并消掉 `-0.000`。 */
export function formatNumber(value, digits = 3) {
  if (!Number.isFinite(value)) return '—'
  const text = value.toFixed(digits)
  return text === `-${(0).toFixed(digits)}` ? (0).toFixed(digits) : text
}

/** `1.000, 2.000, 0.000`（不带单位，调用方补 X/Y/Z 或 m）。 */
export function formatVec3(vector, digits = 3) {
  if (!Array.isArray(vector) || vector.length < 3) return '—'
  return `${formatNumber(vector[0], digits)}, ${formatNumber(vector[1], digits)}, ${formatNumber(vector[2], digits)}`
}

/** `5.000 m`。 */
export function formatLength(value, digits = 3) {
  return `${formatNumber(value, digits)} m`
}

/** `8.000 m²`。 */
export function formatArea(value, digits = 3) {
  return `${formatNumber(value, digits)} m²`
}

/** `1.000 m³`。 */
export function formatVolume(value, digits = 3) {
  return `${formatNumber(value, digits)} m³`
}

/** 弧度 → 度（面板与对话框都以度显示，文档里存弧度）。 */
export function formatAngleDegrees(radians, digits = 3) {
  if (!Number.isFinite(radians)) return '—'
  return `${formatNumber((radians * 180) / Math.PI, digits)}°`
}
