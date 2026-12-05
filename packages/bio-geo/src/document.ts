/**
 * 文档的构造、解析与克隆。解析只在**全量校验通过**后返回深拷贝：
 * 存储层和内核都依赖“拿到的文档一定合法”这个前提，因此这里不做静默修复。
 *
 * 版本迁移只发生在 `parseArchDocument`：
 *  - v1（无图层）读入时补一个默认图层（不升版本，交给后续步骤）；
 *  - P176 之前保存的 v2 文档没有 `counters.mesh`，打开时补 0（纯扩展字段，
 *    不升版本）；P216 之前保存的 v2 文档没有 `counters.annotation`，同样补 0；
 *  - v1/v2 → v3：把曲线的点引用解析成坐标（P231）；
 *  - v3 → v4：把曲面的点引用数组转成闭合/开放折线曲线对象（P233）。
 * 因此写出（`serializeArchDocument`）永远是完整的 v4。
 */

import type {
  ArchDocument,
  GeoArcDef,
  GeoBlockDefinitionDef,
  GeoBlockInstanceDef,
  GeoCircleDef,
  GeoCurvePrimitive,
  GeoEllipseDef,
  GeoExtrudeSurfaceDef,
  GeoJoinedSurfaceDef,
  GeoLineDef,
  GeoLeaderDef,
  GeoLevelDef,
  GeoLinearDimensionDef,
  GeoLayerId,
  GeoLoftSurfaceDef,
  GeoMeshDef,
  GeoNurbsCurveDef,
  GeoNurbsSurfaceDef,
  GeoObjectDef,
  GeoOffsetCurveDef,
  GeoOffsetSurfaceDef,
  GeoPatchSurfaceDef,
  GeoPlanarSurfaceDef,
  GeoPolylineDef,
  GeoPolySurfaceDef,
  GeoRevolveSurfaceDef,
  GeoShellSurfaceDef,
  GeoSplineDef,
  GeoStyle,
  GeoSurfaceOptions,
  GeoSweepSurfaceDef,
  GeoTextDef,
  GeoTrimmedCurveDef,
  GeoTrimmedSurfaceDef,
  LayerDef,
  Vec3,
} from './types.ts'
import { ARCH_DOCUMENT_VERSION, isAnnotationKind, isBlockKind, isSurfaceKind } from './types.ts'
import { hasGeoErrors, validateArchDocument } from './validation.ts'
import type { GeoIssue } from './validation.ts'

/** 米制默认容差：1e-6 m = 1 μm，远小于建筑构件精度、又能躲开浮点噪声。 */
const DEFAULT_TOLERANCE = 1e-6

/** 默认图层的 id：v1 迁移与空文档共用，保证两条路径得到同一份“最小合法文档”。 */
const DEFAULT_LAYER_ID: GeoLayerId = 'ly-1'

function defaultLayer(): LayerDef {
  return { id: DEFAULT_LAYER_ID, name: '默认图层', visible: true, locked: false, order: 0 }
}

export function emptyArchDocument(): ArchDocument {
  return {
    format: 'bio-arch',
    version: ARCH_DOCUMENT_VERSION,
    units: 'm',
    tolerance: DEFAULT_TOLERANCE,
    layers: [defaultLayer()],
    currentLayerId: DEFAULT_LAYER_ID,
    counters: { point: 0, curve: 0, surface: 0, mesh: 0, annotation: 0, block: 0, layer: 1 },
    objects: [],
  }
}

/**
 * 用校验器做类型守卫。校验器只看结构，因此“无 error”与 `ArchDocument`
 * 的字段约束等价；这样就不需要在解析路径里写 `as ArchDocument`。
 */
export function isArchDocument(value: unknown): value is ArchDocument {
  return !hasGeoErrors(validateArchDocument(value))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * v1 → v2：补默认图层、所有对象归入 `ly-1`、`counters.layer = 1`。
 *
 * 其余字段原样透传（包括缺失/畸形字段），交给校验器逐条报错——迁移只做
 * “补结构”，不做静默修复；v1 里本来就坏的对象不该因为迁移而看起来正常。
 * 保留原 point/curve/surface 计数，id 才能继续往后编。
 */
function migrateV1Document(value: Record<string, unknown>): unknown {
  const objectsValue = value['objects']
  const objects = Array.isArray(objectsValue)
    ? objectsValue.map((object) =>
        isRecord(object) ? { ...object, layerId: DEFAULT_LAYER_ID } : object,
      )
    : objectsValue
  const countersValue = value['counters']
  const counters = isRecord(countersValue)
    ? { ...countersValue, layer: 1, mesh: 0, annotation: 0, block: 0 }
    : countersValue
  return {
    ...value,
    version: 2,
    layers: [defaultLayer()],
    currentLayerId: DEFAULT_LAYER_ID,
    counters,
    objects,
  }
}

/**
 * 新文档缺失的计数器兜底：`mesh`（P176）、`annotation`（P216）、`block`（P237）。
 *
 * 老文档缺这些扩展字段时打开补 0，不升版本、不改校验器：写闸门看到的仍是完整
 * `GeoCounters`，直接调用 `validateArchDocument` 对缺字段报 `geo-counters-invalid`
 * ——这样“能打开老文件”与“新代码不能漏写计数器”两个目标同时成立。三个字段都
 * 齐全时原样返回，不制造副本。
 */
function withNewCounterDefaults(value: unknown): unknown {
  if (!isRecord(value)) return value
  const counters = value['counters']
  if (!isRecord(counters)) return value
  const missingMesh = counters['mesh'] === undefined
  const missingAnnotation = counters['annotation'] === undefined
  const missingBlock = counters['block'] === undefined
  if (!missingMesh && !missingAnnotation && !missingBlock) return value
  return {
    ...value,
    counters: {
      ...counters,
      ...(missingMesh ? { mesh: 0 } : {}),
      ...(missingAnnotation ? { annotation: 0 } : {}),
      ...(missingBlock ? { block: 0 } : {}),
    },
  }
}

function versionIssue(version: unknown): GeoIssue {
  return {
    code: 'geo-version-unsupported',
    message:
      `不支持的文档版本：${String(version)}（只支持 1 / 2 / 3 / ${ARCH_DOCUMENT_VERSION}；` +
      'v1/v2/v3 会迁移为 v4）',
    severity: 'error',
    path: 'version',
  }
}

/** v1/v2 曲线里“点引用 → 坐标”的字段表；trimmed/offset 的 source 是曲线，不在此列。 */
const CURVE_POINT_FIELDS: Readonly<Record<string, readonly string[]>> = {
  line: ['start', 'end'],
  polyline: ['points'],
  circle: ['center'],
  arc: ['start', 'through', 'end'],
  ellipse: ['center'],
  spline: ['fitPoints'],
  'nurbs-curve': ['controlPoints'],
}

function isFinitePoint(value: unknown): value is Vec3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  )
}

/**
 * v2 → v3：把曲线的点引用解析成坐标（P231）。
 *
 * 只做**数据搬运**：点对象一律保留（可能被曲面/注释引用；即使孤立也不删，
 * 否则撤销/外部引用会对不上 id）。解析不出来的点不让迁移“静默丢几何”——
 * 返回 `geo-migrate-missing-point`，带对象 id 与字段路径。
 *
 * 对已经是坐标的字段原样保留（幂等），这样同一份数据重复迁移不会出错，也允许
 * v2 头部 + v3 曲线字段的过渡文件被打开。
 */
function migrateCurvesToV3(value: Record<string, unknown>): {
  value: unknown
  issues: GeoIssue[]
} {
  const objectsValue = value['objects']
  if (!Array.isArray(objectsValue)) return { value, issues: [] }

  const pointById = new Map<string, Vec3>()
  const kindById = new Map<string, string>()
  for (const raw of objectsValue) {
    if (!isRecord(raw)) continue
    const id = raw['id']
    const kind = raw['kind']
    if (typeof id !== 'string' || typeof kind !== 'string') continue
    if (!kindById.has(id)) kindById.set(id, kind)
    const point = raw['point']
    if (kind === 'point' && isFinitePoint(point) && !pointById.has(id)) {
      pointById.set(id, point)
    }
  }

  const issues: GeoIssue[] = []
  const objects = objectsValue.map((raw, objectIndex) => {
    if (!isRecord(raw)) return raw
    const kind = raw['kind']
    if (typeof kind !== 'string') return raw
    const fields = CURVE_POINT_FIELDS[kind]
    if (fields === undefined) return raw
    const objectId = typeof raw['id'] === 'string' ? raw['id'] : undefined
    const next: Record<string, unknown> = { ...raw }
    for (const field of fields) {
      const current = raw[field]
      const path = `objects[${objectIndex}].${field}`
      if (Array.isArray(current)) {
        // 已经是坐标数组（或坐标数组的数组，仅 points/fitPoints/controlPoints 一层）。
        if (isFinitePoint(current)) {
          next[field] = [current[0], current[1], current[2]]
          continue
        }
        const migrated = current.map((entry, entryIndex) => {
          if (isFinitePoint(entry)) return [entry[0], entry[1], entry[2]]
          if (typeof entry !== 'string') return entry
          const point = pointById.get(entry)
          if (point !== undefined) return point
          issues.push(migrateMissingPoint(objectId, entry, kindById.get(entry), `${path}[${entryIndex}]`, 'curve'))
          return entry
        })
        next[field] = migrated
        continue
      }
      if (typeof current !== 'string') continue
      const point = pointById.get(current)
      if (point !== undefined) {
        next[field] = point
        continue
      }
      issues.push(migrateMissingPoint(objectId, current, kindById.get(current), path, 'curve'))
    }
    return next
  })

  if (issues.length > 0) return { value, issues }
  // 只标到 v3：曲面迁移可能随后失败；v4 由 `migrateSurfacesToV4` 统一落定。
  return { value: { ...value, version: 3, objects }, issues }
}

/**
 * 迁移缺点的可读错误：v2→v3（曲线）与 v3→v4（曲面）共用同一错误码。
 *
 * `stage` 决定文案例：曲线迁移失败说"曲线需要坐标"，曲面迁移失败说"曲面需要
 * 曲线"，这样用户不用猜是哪一步没解析出来。
 */
function migrateMissingPoint(
  objectId: string | undefined,
  ref: string,
  refKind: string | undefined,
  path: string,
  stage: 'curve' | 'surface',
): GeoIssue {
  const reason =
    refKind === undefined
      ? `引用的点 ${ref} 在文档中不存在`
      : `引用的 ${ref} 是 ${refKind}，不是 point`
  const subject = stage === 'curve' ? '曲线' : '曲面'
  const step = stage === 'curve' ? 'v2 → v3' : 'v3 → v4'
  const need = stage === 'curve' ? 'v3 曲线需要坐标' : 'v4 曲面需要引用曲线'
  return {
    code: 'geo-migrate-missing-point',
    message:
      `${step} 迁移失败：${subject} ${objectId ?? '(无 id)'} 的 ` +
      `${path.split('.').slice(1).join('.')} ${reason}；${need}，无法解析的引用不能静默丢弃`,
    severity: 'error',
    path,
    ...(objectId === undefined ? {} : { objectId }),
  }
}


/** 去掉相邻重合点：v3 允许扫掠路径相邻点重合，而 polyline 校验禁止重复点。 */
function dropConsecutiveDuplicates(points: readonly Vec3[]): Vec3[] {
  const result: Vec3[] = []
  for (const point of points) {
    const last = result[result.length - 1]
    if (
      last !== undefined &&
      last[0] === point[0] &&
      last[1] === point[1] &&
      last[2] === point[2]
    ) {
      continue
    }
    result.push([point[0], point[1], point[2]])
  }
  return result
}

/** 把旧点 id 数组解析成坐标；任一引用缺失就整条曲面不迁移并报可读错误。 */
function resolveLegacyPointList(
  refs: readonly unknown[],
  objectId: string | undefined,
  path: string,
  pointById: ReadonlyMap<string, Vec3>,
  kindById: ReadonlyMap<string, string>,
  issues: GeoIssue[],
): Vec3[] | undefined {
  const points: Vec3[] = []
  for (let index = 0; index < refs.length; index += 1) {
    const ref = refs[index]
    const entryPath = `${path}[${index}]`
    if (typeof ref !== 'string' || ref.length === 0) {
      issues.push({
        code: 'geo-migrate-missing-point',
        message:
          `v3 → v4 迁移失败：曲面 ${objectId ?? '(无 id)'} 的 ${entryPath} 不是点 id 字符串` +
          `（实际是 ${String(ref)}）；v4 曲面需要引用曲线，无法解析的引用不能静默丢弃`,
        severity: 'error',
        path: entryPath,
        ...(objectId === undefined ? {} : { objectId }),
      })
      return undefined
    }
    const point = pointById.get(ref)
    if (point === undefined) {
      issues.push(migrateMissingPoint(objectId, ref, kindById.get(ref), entryPath, 'surface'))
      return undefined
    }
    points.push([point[0], point[1], point[2]])
  }
  return points
}

/**
 * v3 → v4：曲面的点引用数组 → 折线曲线对象（P233）。
 *
 * 规则（父任务契约）：
 * - planar 的 `origin/u/v` 生成 4 角闭合 polyline（origin、u、u+v−origin、v）；
 * - extrude/revolve 的 profile、sweep 的 profile → 闭合 polyline；
 * - loft 的每个截面、patch 的每条边界 → 各自的 polyline（loft 闭合 / patch 开放）；
 * - sweep 的 path → 开放 polyline（新字段名 `rail`）。
 *
 * **点对象一律保留**（可能被注释或其它对象引用；删除会让撤销/外部引用对不上 id）。
 * 新曲线沿用曲面所在图层、不带 style：迁移不替用户改颜色/名称，曲线可见性跟随
 * 图层即可。`counters.curve` 按实际新建数量增加（同时避开已有 `cv-N` 的编号）。
 *
 * 已经是 v4 形状（曲线 id 字符串/数组）的曲面原样返回（幂等）。任何点解析失败都
 * 让整份迁移失败并给出 `geo-migrate-missing-point`（带对象 id 与字段路径）。
 */
function migrateSurfacesToV4(value: Record<string, unknown>): {
  value: unknown
  issues: GeoIssue[]
} {
  const objectsValue = value['objects']
  if (!Array.isArray(objectsValue)) return { value, issues: [] }

  const pointById = new Map<string, Vec3>()
  const kindById = new Map<string, string>()
  let maxCurveNumber = 0
  for (const raw of objectsValue) {
    if (!isRecord(raw)) continue
    const id = raw['id']
    const kind = raw['kind']
    if (typeof id !== 'string' || typeof kind !== 'string') continue
    if (!kindById.has(id)) kindById.set(id, kind)
    const point = raw['point']
    if (kind === 'point' && isFinitePoint(point) && !pointById.has(id)) {
      pointById.set(id, [point[0], point[1], point[2]])
    }
    if (id.startsWith('cv-')) {
      const number = Number(id.slice(3))
      if (Number.isInteger(number) && number > maxCurveNumber) maxCurveNumber = number
    }
  }

  const countersValue = value['counters']
  const counterCurve =
    isRecord(countersValue) &&
    typeof countersValue['curve'] === 'number' &&
    Number.isInteger(countersValue['curve'])
      ? countersValue['curve']
      : 0
  let curveCounter = Math.max(counterCurve, maxCurveNumber)
  const created: Record<string, unknown>[] = []
  const issues: GeoIssue[] = []

  const createCurve = (points: readonly Vec3[], closed: boolean, layerId: GeoLayerId): string => {
    curveCounter += 1
    const id = `cv-${curveCounter}`
    created.push({
      kind: 'polyline',
      id,
      layerId,
      points: dropConsecutiveDuplicates(points),
      closed,
    })
    return id
  }

  const objects = objectsValue.map((raw, objectIndex) => {
    if (!isRecord(raw)) return raw
    const kind = raw['kind']
    if (typeof kind !== 'string') return raw
    const objectId = typeof raw['id'] === 'string' ? raw['id'] : undefined
    const layerId =
      typeof raw['layerId'] === 'string' && raw['layerId'] !== ''
        ? raw['layerId']
        : DEFAULT_LAYER_ID

    switch (kind) {
      case 'planar-surface': {
        if (Array.isArray(raw['boundaries'])) return raw
        const origin = resolveLegacyPointList(
          [raw['origin']],
          objectId,
          `objects[${objectIndex}].origin`,
          pointById,
          kindById,
          issues,
        )
        const u = resolveLegacyPointList(
          [raw['u']],
          objectId,
          `objects[${objectIndex}].u`,
          pointById,
          kindById,
          issues,
        )
        const v = resolveLegacyPointList(
          [raw['v']],
          objectId,
          `objects[${objectIndex}].v`,
          pointById,
          kindById,
          issues,
        )
        const originPoint = origin?.[0]
        const uPoint = u?.[0]
        const vPoint = v?.[0]
        if (originPoint === undefined || uPoint === undefined || vPoint === undefined) return raw
        const diagonal: Vec3 = [
          uPoint[0] + vPoint[0] - originPoint[0],
          uPoint[1] + vPoint[1] - originPoint[1],
          uPoint[2] + vPoint[2] - originPoint[2],
        ]
        const boundary = createCurve([originPoint, uPoint, diagonal, vPoint], true, layerId)
        const next: Record<string, unknown> = { ...raw, boundaries: [boundary] }
        delete next['origin']
        delete next['u']
        delete next['v']
        return next
      }
      case 'extrude-surface':
      case 'revolve-surface': {
        if (typeof raw['profile'] === 'string') return raw
        const profileValue = raw['profile']
        if (!Array.isArray(profileValue)) return raw
        const points = resolveLegacyPointList(
          profileValue,
          objectId,
          `objects[${objectIndex}].profile`,
          pointById,
          kindById,
          issues,
        )
        if (points === undefined) return raw
        return { ...raw, profile: createCurve(points, true, layerId) }
      }
      case 'loft-surface': {
        const sectionsValue = raw['sections']
        if (!Array.isArray(sectionsValue) || sectionsValue.length === 0) return raw
        if (typeof sectionsValue[0] === 'string') return raw
        const sectionIds: string[] = []
        for (let index = 0; index < sectionsValue.length; index += 1) {
          const section = sectionsValue[index]
          if (!Array.isArray(section)) return raw
          const points = resolveLegacyPointList(
            section,
            objectId,
            `objects[${objectIndex}].sections[${index}]`,
            pointById,
            kindById,
            issues,
          )
          if (points === undefined) return raw
          sectionIds.push(createCurve(points, true, layerId))
        }
        return { ...raw, sections: sectionIds }
      }
      case 'sweep-surface': {
        if (typeof raw['rail'] === 'string' && typeof raw['profile'] === 'string') return raw
        const profileValue = raw['profile']
        const pathValue = raw['path']
        if (!Array.isArray(profileValue) || !Array.isArray(pathValue)) return raw
        const profilePoints = resolveLegacyPointList(
          profileValue,
          objectId,
          `objects[${objectIndex}].profile`,
          pointById,
          kindById,
          issues,
        )
        const railPoints = resolveLegacyPointList(
          pathValue,
          objectId,
          `objects[${objectIndex}].path`,
          pointById,
          kindById,
          issues,
        )
        if (profilePoints === undefined || railPoints === undefined) return raw
        const profile = createCurve(profilePoints, true, layerId)
        const rail = createCurve(railPoints, false, layerId)
        const next: Record<string, unknown> = { ...raw, profile, rail }
        delete next['path']
        return next
      }
      case 'patch-surface': {
        const boundariesValue = raw['boundaries']
        if (!Array.isArray(boundariesValue) || boundariesValue.length === 0) return raw
        if (typeof boundariesValue[0] === 'string') return raw
        const boundaryIds: string[] = []
        for (let index = 0; index < boundariesValue.length; index += 1) {
          const boundary = boundariesValue[index]
          if (!Array.isArray(boundary)) return raw
          const points = resolveLegacyPointList(
            boundary,
            objectId,
            `objects[${objectIndex}].boundaries[${index}]`,
            pointById,
            kindById,
            issues,
          )
          if (points === undefined) return raw
          boundaryIds.push(createCurve(points, false, layerId))
        }
        return { ...raw, boundaries: boundaryIds }
      }
      default:
        return raw
    }
  })

  if (issues.length > 0) return { value, issues }
  const nextCounters =
    created.length > 0 && isRecord(countersValue)
      ? { ...countersValue, curve: curveCounter }
      : countersValue
  return {
    value: {
      ...value,
      version: ARCH_DOCUMENT_VERSION,
      counters: nextCounters,
      objects: [...objects, ...created],
    },
    issues,
  }
}

export function parseArchDocument(
  value: unknown,
): { ok: true; document: ArchDocument } | { ok: false; issues: GeoIssue[] } {
  /*
   * 版本判断必须先于校验：校验器只认识 v4，若把 v1/v2/v3 直接喂进去，用户拿到的
   * 会是一串结构错误，而真正该做的是迁移。除 1/2/3/4 以外的版本一律拒绝。
   */
  if (isRecord(value)) {
    const version = value['version']
    if (
      version !== undefined &&
      version !== 1 &&
      version !== 2 &&
      version !== 3 &&
      version !== ARCH_DOCUMENT_VERSION
    ) {
      return { ok: false, issues: [versionIssue(version)] }
    }
  }
  const layered = isRecord(value) && value['version'] === 1 ? migrateV1Document(value) : value
  const countersPatched = withNewCounterDefaults(layered)
  let candidate = countersPatched
  if (
    isRecord(countersPatched) &&
    (countersPatched['version'] === 1 || countersPatched['version'] === 2)
  ) {
    const migrated = migrateCurvesToV3(countersPatched)
    if (migrated.issues.length > 0) return { ok: false, issues: migrated.issues }
    candidate = migrated.value
  }
  if (
    isRecord(candidate) &&
    (candidate['version'] === 1 || candidate['version'] === 2 || candidate['version'] === 3)
  ) {
    const migrated = migrateSurfacesToV4(candidate)
    if (migrated.issues.length > 0) return { ok: false, issues: migrated.issues }
    candidate = migrated.value
  }
  const issues = validateArchDocument(candidate)
  if (hasGeoErrors(issues)) return { ok: false, issues }
  if (!isArchDocument(candidate)) {
    // 理论上不可达；保留兜底是为了不在类型守卫失效时把坏数据放进来。
    return {
      ok: false,
      issues: [
        { code: 'geo-document-invalid', message: '文档结构不是 ArchDocument', severity: 'error' },
      ],
    }
  }
  return { ok: true, document: cloneArchDocument(candidate) }
}

function cloneStyle(style: GeoStyle): GeoStyle {
  const cloned: GeoStyle = {}
  // 逐字段复制：undefined 的可选字段不落键，避免空对象污染序列化结果。
  if (style.name !== undefined) cloned.name = style.name
  if (style.color !== undefined) cloned.color = style.color
  if (style.visible !== undefined) cloned.visible = style.visible
  if (style.locked !== undefined) cloned.locked = style.locked
  if (style.group !== undefined) cloned.group = style.group
  return cloned
}

function cloneVec(point: Vec3): Vec3 {
  return [point[0], point[1], point[2]]
}

/** 点引用数组（一层）深拷贝：不能与文档共享同一个可变数组。 */
/** 曲面生成选项：值是标量，浅拷贝即可（缺省不落键，保持“有无”语义）。 */
function cloneOptions(options: GeoSurfaceOptions): GeoSurfaceOptions {
  return { ...options }
}

function cloneRefs(refs: readonly string[]): string[] {
  return [...refs]
}

/**
 * 初等曲线提示的深拷贝。
 *
 * 提示虽然是派生数据，但 `vertices`/`fitPoints` 是数组：撤销快照、块定义复制
 * 与保存都拿 `cloneGeoObject` 的结果，共享可变数组会让"改一个顶点"污染上一版
 * 历史（与极点数组同一条理由）。
 */
function cloneCurvePrimitive(primitive: GeoCurvePrimitive): GeoCurvePrimitive {
  switch (primitive.kind) {
    case 'line':
      return { kind: 'line', start: cloneVec(primitive.start), end: cloneVec(primitive.end) }
    case 'polyline':
      return {
        kind: 'polyline',
        vertices: primitive.vertices.map(cloneVec),
        closed: primitive.closed,
      }
    case 'circle':
      return {
        kind: 'circle',
        center: cloneVec(primitive.center),
        normal: cloneVec(primitive.normal),
        radius: primitive.radius,
      }
    case 'arc':
      return {
        kind: 'arc',
        center: cloneVec(primitive.center),
        normal: cloneVec(primitive.normal),
        radius: primitive.radius,
        startAngle: primitive.startAngle,
        endAngle: primitive.endAngle,
      }
    case 'ellipse':
      return {
        kind: 'ellipse',
        center: cloneVec(primitive.center),
        normal: cloneVec(primitive.normal),
        majorRadius: primitive.majorRadius,
        minorRadius: primitive.minorRadius,
        rotation: primitive.rotation,
      }
    case 'spline':
      return {
        kind: 'spline',
        fitPoints: primitive.fitPoints.map(cloneVec),
        closed: primitive.closed,
      }
  }
}

function cloneLayer(layer: LayerDef): LayerDef {
  const cloned: LayerDef = {
    id: layer.id,
    name: layer.name,
    visible: layer.visible,
    locked: layer.locked,
    order: layer.order,
  }
  if (layer.color !== undefined) cloned.color = layer.color
  if (layer.parentId !== undefined) cloned.parentId = layer.parentId
  return cloned
}

/**
 * 单个对象定义的深拷贝。存储层造块定义、炸开块实例、复制几何都会用到；
 * 单独导出而不是让调用方走整份文档的 `cloneArchDocument`，避免“为了复制一条
 * 线先复制整份文档”的浪费。
 */
export function cloneGeoObject(object: GeoObjectDef): GeoObjectDef {
  const style = object.style === undefined ? undefined : cloneStyle(object.style)
  const layerId = object.layerId
  switch (object.kind) {
    case 'point': {
      const point: Vec3 = [object.point[0], object.point[1], object.point[2]]
      return style === undefined
        ? { kind: 'point', id: object.id, layerId, point }
        : { kind: 'point', id: object.id, layerId, point, style }
    }
    case 'line': {
      // P231/v3：曲线自带坐标，深拷贝必须把每个 Vec3 也复制成新数组。
      const base: GeoLineDef = {
        kind: 'line',
        id: object.id,
        layerId,
        start: cloneVec(object.start),
        end: cloneVec(object.end),
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'polyline': {
      const base: GeoPolylineDef = {
        kind: 'polyline',
        id: object.id,
        layerId,
        points: object.points.map(cloneVec),
        closed: object.closed,
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'circle': {
      const base: GeoCircleDef = {
        kind: 'circle',
        id: object.id,
        layerId,
        center: cloneVec(object.center),
        normal: cloneVec(object.normal),
        radius: object.radius,
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'arc': {
      const base: GeoArcDef = {
        kind: 'arc',
        id: object.id,
        layerId,
        start: cloneVec(object.start),
        through: cloneVec(object.through),
        end: cloneVec(object.end),
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'ellipse': {
      const base: GeoEllipseDef = {
        kind: 'ellipse',
        id: object.id,
        layerId,
        center: cloneVec(object.center),
        normal: cloneVec(object.normal),
        majorRadius: object.majorRadius,
        minorRadius: object.minorRadius,
        rotation: object.rotation,
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'spline': {
      const base: GeoSplineDef = {
        kind: 'spline',
        id: object.id,
        layerId,
        fitPoints: object.fitPoints.map(cloneVec),
        closed: object.closed,
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'trimmed-curve': {
      const base: GeoTrimmedCurveDef = {
        kind: 'trimmed-curve',
        id: object.id,
        layerId,
        source: object.source,
        start: object.start,
        end: object.end,
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'offset-curve': {
      const base: GeoOffsetCurveDef = {
        kind: 'offset-curve',
        id: object.id,
        layerId,
        source: object.source,
        distance: object.distance,
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'nurbs-curve': {
      const base: GeoNurbsCurveDef = {
        kind: 'nurbs-curve',
        id: object.id,
        layerId,
        degree: object.degree,
        controlPoints: object.controlPoints.map(cloneVec),
        knots: [...object.knots],
        multiplicities: [...object.multiplicities],
        periodic: object.periodic,
      }
      // weights 的“有无”是语义（缺省 = 非有理），不能补成空数组。
      if (object.weights !== undefined) base.weights = [...object.weights]
      // 初等曲线提示是派生数据，但克隆必须深拷贝：撤销快照/块定义复制不能与
      // 上一版共享同一个 vertices/fitPoints 数组。
      if (object.primitive !== undefined) base.primitive = cloneCurvePrimitive(object.primitive)
      return style === undefined ? base : { ...base, style }
    }
    case 'nurbs-surface': {
      // 极点/权是嵌套数组：必须逐行深拷贝，否则撤销快照、块定义复制与保存会
      // 共享同一份可变数组（拖一个极点会污染上一版历史）。
      const base: GeoNurbsSurfaceDef = {
        kind: 'nurbs-surface',
        id: object.id,
        layerId,
        degreeU: object.degreeU,
        degreeV: object.degreeV,
        poles: object.poles.map((row) => row.map(cloneVec)),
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
      return style === undefined ? base : { ...base, style }
    }
    case 'planar-surface': {
      const base: GeoPlanarSurfaceDef = {
        kind: 'planar-surface',
        id: object.id,
        layerId,
        boundaries: cloneRefs(object.boundaries),
      }
      if (object.options !== undefined) base.options = cloneOptions(object.options)
      return style === undefined ? base : { ...base, style }
    }
    case 'extrude-surface': {
      const base: GeoExtrudeSurfaceDef = {
        kind: 'extrude-surface',
        id: object.id,
        layerId,
        profile: object.profile,
        vector: cloneVec(object.vector),
      }
      if (object.options !== undefined) base.options = cloneOptions(object.options)
      return style === undefined ? base : { ...base, style }
    }
    case 'revolve-surface': {
      const base: GeoRevolveSurfaceDef = {
        kind: 'revolve-surface',
        id: object.id,
        layerId,
        profile: object.profile,
        axisOrigin: cloneVec(object.axisOrigin),
        axisDirection: cloneVec(object.axisDirection),
        angle: object.angle,
      }
      if (object.options !== undefined) base.options = cloneOptions(object.options)
      return style === undefined ? base : { ...base, style }
    }
    case 'loft-surface': {
      const base: GeoLoftSurfaceDef = {
        kind: 'loft-surface',
        id: object.id,
        layerId,
        sections: cloneRefs(object.sections),
      }
      if (object.options !== undefined) base.options = cloneOptions(object.options)
      return style === undefined ? base : { ...base, style }
    }
    case 'sweep-surface': {
      const base: GeoSweepSurfaceDef = {
        kind: 'sweep-surface',
        id: object.id,
        layerId,
        rail: object.rail,
        profile: object.profile,
      }
      if (object.options !== undefined) base.options = cloneOptions(object.options)
      return style === undefined ? base : { ...base, style }
    }
    case 'patch-surface': {
      const base: GeoPatchSurfaceDef = {
        kind: 'patch-surface',
        id: object.id,
        layerId,
        boundaries: cloneRefs(object.boundaries),
      }
      if (object.options !== undefined) base.options = cloneOptions(object.options)
      return style === undefined ? base : { ...base, style }
    }
    case 'trimmed-surface': {
      const base: GeoTrimmedSurfaceDef = {
        kind: 'trimmed-surface',
        id: object.id,
        layerId,
        source: object.source,
        cutters: cloneRefs(object.cutters),
        keep: object.keep,
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'joined-surface': {
      const base: GeoJoinedSurfaceDef = {
        kind: 'joined-surface',
        id: object.id,
        layerId,
        sources: cloneRefs(object.sources),
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'offset-surface': {
      const base: GeoOffsetSurfaceDef = {
        kind: 'offset-surface',
        id: object.id,
        layerId,
        source: object.source,
        distance: object.distance,
      }
      if (object.options !== undefined) base.options = cloneOptions(object.options)
      return style === undefined ? base : { ...base, style }
    }
    case 'shell-surface': {
      const base: GeoShellSurfaceDef = {
        kind: 'shell-surface',
        id: object.id,
        layerId,
        source: object.source,
        thickness: object.thickness,
      }
      if (object.options !== undefined) base.options = cloneOptions(object.options)
      return style === undefined ? base : { ...base, style }
    }
    case 'polysurface': {
      // BRep/网格 base64 是不可变字符串；拓扑里的点/面索引要深拷贝，否则
      // 块定义复制/文档快照会共享同一份数组（后续原地修改会串味）。
      const topology: GeoPolySurfaceDef['topology'] = {
        solid: object.topology.solid,
        faces: object.topology.faces.map((face) => ({
          area: face.area,
          ...(face.triangleCount === undefined ? {} : { triangleCount: face.triangleCount }),
        })),
        edges: object.topology.edges.map((edge) => ({
          points: edge.points.map(cloneVec),
          faceIndices: [...edge.faceIndices],
        })),
      }
      const mesh: GeoPolySurfaceDef['mesh'] =
        object.mesh.normalsBase64 === undefined
          ? {
              positionsBase64: object.mesh.positionsBase64,
              indicesBase64: object.mesh.indicesBase64,
              triangleCount: object.mesh.triangleCount,
              vertexCount: object.mesh.vertexCount,
            }
          : {
              positionsBase64: object.mesh.positionsBase64,
              indicesBase64: object.mesh.indicesBase64,
              normalsBase64: object.mesh.normalsBase64,
              triangleCount: object.mesh.triangleCount,
              vertexCount: object.mesh.vertexCount,
            }
      const base: GeoPolySurfaceDef = {
        kind: 'polysurface',
        id: object.id,
        layerId,
        sources: [...object.sources],
        brepBase64: object.brepBase64,
        topology,
        mesh,
        area: object.area,
        bounds: { min: cloneVec(object.bounds.min), max: cloneVec(object.bounds.max) },
        valid: object.valid,
        ...(object.faceColors === undefined
          ? {}
          : { faceColors: { ...object.faceColors } }),
        // P266 面级编辑溯源：每步的 faces 是数组，必须深拷贝（否则撤销栈/
        // 块定义复制会共享同一份可变数组）。
        ...(object.editHistory === undefined
          ? {}
          : {
              editHistory: object.editHistory.map((step) => ({
                op: step.op,
                sourceId: step.sourceId,
                ...(step.faces === undefined ? {} : { faces: [...step.faces] }),
              })),
            }),
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'linear-dimension': {
      const base: GeoLinearDimensionDef = {
        kind: 'linear-dimension',
        id: object.id,
        layerId,
        start: object.start,
        end: object.end,
        offset: cloneVec(object.offset),
      }
      // 可选字段的“有无”语义要保留：没有 textOverride 就不落键。
      if (object.textOverride !== undefined) base.textOverride = object.textOverride
      if (object.precision !== undefined) base.precision = object.precision
      return style === undefined ? base : { ...base, style }
    }
    case 'text': {
      const base: GeoTextDef = {
        kind: 'text',
        id: object.id,
        layerId,
        position: object.position,
        text: object.text,
        height: object.height,
      }
      if (object.rotation !== undefined) base.rotation = object.rotation
      return style === undefined ? base : { ...base, style }
    }
    case 'leader': {
      const base: GeoLeaderDef = {
        kind: 'leader',
        id: object.id,
        layerId,
        points: cloneRefs(object.points),
        text: object.text,
        height: object.height,
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'level': {
      const base: GeoLevelDef = {
        kind: 'level',
        id: object.id,
        layerId,
        point: object.point,
      }
      if (object.textOverride !== undefined) base.textOverride = object.textOverride
      if (object.precision !== undefined) base.precision = object.precision
      return style === undefined ? base : { ...base, style }
    }
    case 'mesh': {
      // base64 是不可变字符串，直接复制引用即可；normals / quad 的“有无”语义要保留。
      const base: GeoMeshDef = {
        kind: 'mesh',
        id: object.id,
        layerId,
        positionsBase64: object.positionsBase64,
        indicesBase64: object.indicesBase64,
        triangleCount: object.triangleCount,
        vertexCount: object.vertexCount,
      }
      if (object.normalsBase64 !== undefined) base.normalsBase64 = object.normalsBase64
      if (object.quad !== undefined) {
        // 四边拓扑是标量 + 不可变字符串，浅拷贝即独立（不需要复制字节）。
        base.quad = {
          faceOffsetsBase64: object.quad.faceOffsetsBase64,
          faceVerticesBase64: object.quad.faceVerticesBase64,
          faceCount: object.quad.faceCount,
          quadCount: object.quad.quadCount,
        }
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'block-definition': {
      // 内嵌几何必须逐层深拷贝：文档对象不可变，历史快照之间不能共享可变数组。
      const base: GeoBlockDefinitionDef = {
        kind: 'block-definition',
        id: object.id,
        layerId,
        name: object.name,
        objects: object.objects.map(cloneGeoObject),
      }
      return style === undefined ? base : { ...base, style }
    }
    case 'block-instance': {
      const base: GeoBlockInstanceDef = {
        kind: 'block-instance',
        id: object.id,
        layerId,
        definitionId: object.definitionId,
        insert: cloneVec(object.insert),
      }
      // 可选字段的“有无”语义要保留：缺省 = 0 旋转 / 1 缩放，不能补成显式值。
      if (object.rotation !== undefined) base.rotation = object.rotation
      if (object.scale !== undefined) base.scale = cloneVec(object.scale)
      return style === undefined ? base : { ...base, style }
    }
  }
}

/**
 * 深拷贝。存储层的历史快照也走这里：保留可选字段的“有无”语义，
 * 且不会像 JSON 往返那样把 `Infinity` / `NaN` 悄悄变成 `null`。
 */
export function cloneArchDocument(document: ArchDocument): ArchDocument {
  return {
    format: document.format,
    version: document.version,
    units: document.units,
    tolerance: document.tolerance,
    layers: document.layers.map(cloneLayer),
    currentLayerId: document.currentLayerId,
    objects: document.objects.map(cloneGeoObject),
    counters: {
      point: document.counters.point,
      curve: document.counters.curve,
      surface: document.counters.surface,
      mesh: document.counters.mesh,
      annotation: document.counters.annotation ?? 0,
      block: document.counters.block,
      layer: document.counters.layer,
    },
  }
}

export function serializeArchDocument(document: ArchDocument): string {
  return JSON.stringify(document, null, 2)
}

export function documentStats(document: ArchDocument): {
  points: number
  curves: number
  surfaces: number
  meshes: number
  /** 注释对象数（尺寸/文字/引线/标高合计，P216）。 */
  annotations: number
  /** 块定义 + 块实例数（P237/B1）。 */
  blocks: number
  objects: number
  layers: number
} {
  let points = 0
  let curves = 0
  let surfaces = 0
  let meshes = 0
  let annotations = 0
  let blocks = 0
  for (const object of document.objects) {
    if (object.kind === 'point') points += 1
    else if (object.kind === 'mesh') meshes += 1
    else if (isBlockKind(object.kind)) blocks += 1
    else if (isAnnotationKind(object.kind)) annotations += 1
    else if (isSurfaceKind(object.kind)) surfaces += 1
    else curves += 1
  }
  return {
    points,
    curves,
    surfaces,
    meshes,
    annotations,
    blocks,
    objects: document.objects.length,
    layers: document.layers.length,
  }
}
