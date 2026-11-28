/**
 * 文档校验：把任意外部输入（文件、HTTP、LLM）转成一条条可操作的错误，
 * **绝不抛异常**。校验是存储层写操作的唯一闸门，因此宁可多报几条，
 * 也不能在畸形输入上中断、更不能静默修复。
 */

import type { GeoLayerId, GeoObjectId, GeoObjectKind, Vec3 } from './types.ts'

/**
 * 错误码词表。前四个 `geo-layer-last/current/in-use/not-found` 只由存储层的写闸门
 * 产生（校验器看不到“当前层被删”“最后一层”这种操作上下文）；其余图层码由校验器
 * 产生。两处共用同一套词汇，HTTP 客户端不需要按层翻译错误码。
 */
export const GEO_ISSUE_CODES = [
  'geo-document-invalid',
  'geo-format-unsupported',
  'geo-version-unsupported',
  'geo-units-unsupported',
  'geo-tolerance-invalid',
  'geo-objects-invalid',
  'geo-counters-invalid',
  'geo-layer-invalid',
  'geo-layer-name-duplicate',
  'geo-layer-ref-missing',
  'geo-layer-cycle',
  'geo-layer-last',
  'geo-layer-current',
  'geo-layer-in-use',
  'geo-layer-not-found',
  'geo-object-kind-unknown',
  'geo-duplicate-id',
  'geo-id-invalid',
  'geo-point-invalid',
  'geo-style-invalid',
  'geo-ref-missing',
  'geo-ref-kind-invalid',
  'geo-line-degenerate',
  'geo-polyline-too-short',
  'geo-polyline-duplicate-point',
  'geo-surface-degenerate',
  'geo-circle-invalid',
  'geo-arc-invalid',
  'geo-ellipse-invalid',
  'geo-spline-invalid',
] as const

export type GeoIssueCode = (typeof GEO_ISSUE_CODES)[number]

export interface GeoIssue {
  code: GeoIssueCode
  message: string
  severity: 'error' | 'warning'
  path?: string
  objectId?: GeoObjectId
}

const ID_PATTERN = /^(pt|cv|sf)-[1-9]\d*$/
const LAYER_ID_PATTERN = /^ly-[1-9]\d*$/
/** 图层颜色只接受 `#RRGGBB`（不含 alpha）：主题 alpha 由渲染层决定，不写进文档。 */
const LAYER_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/
const LAYER_NAME_MAX_LENGTH = 64
/** 名称里的控制字符（含换行/制表）会破坏面板与导出格式，一律拒绝。 */
const LAYER_NAME_CONTROL_PATTERN = /[\u0000-\u001F\u007F]/

/** 所有曲线（含圆/弧/椭圆/样条）共用 `cv-` 前缀；面是 `sf-`，点是 `pt-`。 */
const KIND_PREFIX: Record<GeoObjectKind, 'pt' | 'cv' | 'sf'> = {
  point: 'pt',
  line: 'cv',
  polyline: 'cv',
  circle: 'cv',
  arc: 'cv',
  ellipse: 'cv',
  spline: 'cv',
  'planar-surface': 'sf',
}

const GEO_OBJECT_KINDS = [
  'point',
  'line',
  'polyline',
  'planar-surface',
  'circle',
  'arc',
  'ellipse',
  'spline',
] as const

const COUNTER_KEYS = ['point', 'curve', 'surface', 'layer'] as const

/** 文档自身容差非法时，退化判定仍需要一个可用值，否则会跟着一起抛错。 */
const FALLBACK_TOLERANCE = 1e-6

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isVec3(value: unknown): value is Vec3 {
  return Array.isArray(value) && value.length === 3 && value.every((entry) => isFiniteNumber(entry))
}

function isGeoObjectKind(value: unknown): value is GeoObjectKind {
  return typeof value === 'string' && GEO_OBJECT_KINDS.some((kind) => kind === value)
}

function pushIssue(
  issues: GeoIssue[],
  code: GeoIssueCode,
  message: string,
  path?: string,
  objectId?: GeoObjectId,
): void {
  const issue: GeoIssue = { code, message, severity: 'error' }
  if (path !== undefined) issue.path = path
  if (objectId !== undefined) issue.objectId = objectId
  issues.push(issue)
}

function validateStyle(
  value: unknown,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
): void {
  if (value === undefined) return
  if (!isRecord(value)) {
    pushIssue(issues, 'geo-style-invalid', 'style 必须是对象', path, objectId)
    return
  }
  for (const key of ['name', 'color', 'group'] as const) {
    const field = value[key]
    if (field !== undefined && typeof field !== 'string') {
      pushIssue(issues, 'geo-style-invalid', `style.${key} 必须是字符串`, `${path}.${key}`, objectId)
    }
  }
  for (const key of ['visible', 'locked'] as const) {
    const field = value[key]
    if (field !== undefined && typeof field !== 'boolean') {
      pushIssue(issues, 'geo-style-invalid', `style.${key} 必须是布尔值`, `${path}.${key}`, objectId)
    }
  }
}

function validateCounters(value: Record<string, unknown>, issues: GeoIssue[]): void {
  for (const key of COUNTER_KEYS) {
    const entry = value[key]
    if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < 0) {
      pushIssue(issues, 'geo-counters-invalid', `counters.${key} 必须是大于等于 0 的整数`, `counters.${key}`)
    }
  }
}

interface RefCheck {
  ref: GeoObjectId
  path: string
  objectId: GeoObjectId | undefined
}

interface LineCheck {
  start: GeoObjectId
  end: GeoObjectId
  path: string
  objectId: GeoObjectId | undefined
}

interface ArcCheck {
  start: GeoObjectId
  through: GeoObjectId
  end: GeoObjectId
  path: string
  objectId: GeoObjectId | undefined
}

interface SurfaceCheck {
  origin: GeoObjectId
  u: GeoObjectId
  v: GeoObjectId
  path: string
  objectId: GeoObjectId | undefined
}

interface ObjectCollection {
  /** 第一次出现的 id → kind；重复 id 保留首个定义，避免引用解析结果随输入顺序漂移。 */
  kinds: Map<GeoObjectId, GeoObjectKind>
  points: Map<GeoObjectId, Vec3>
  refChecks: RefCheck[]
  lineChecks: LineCheck[]
  arcChecks: ArcCheck[]
  surfaceChecks: SurfaceCheck[]
}

function emptyCollection(): ObjectCollection {
  return {
    kinds: new Map(),
    points: new Map(),
    refChecks: [],
    lineChecks: [],
    arcChecks: [],
    surfaceChecks: [],
  }
}

/** 引用字段缺失或非字符串时按“引用缺失”报错；存在性在第二轮统一判断。 */
function readRef(
  value: unknown,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
): GeoObjectId | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    pushIssue(issues, 'geo-ref-missing', '引用必须是几何对象 id 字符串', path, objectId)
    return undefined
  }
  return value
}

/**
 * 法向是“方向”而不是“长度”：文档允许非单位向量，但零向量/近零向量
 * 定不出平面，必须在写闸门拒掉。`tolerance` 用文档容差，查询时再归一化。
 */
function readNormal(
  value: unknown,
  path: string,
  code: GeoIssueCode,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
  tolerance: number,
  label: string,
): Vec3 | undefined {
  if (!isVec3(value)) {
    pushIssue(issues, code, `${path} 必须是三个有限数字组成的向量`, path, objectId)
    return undefined
  }
  const normalLength = Math.hypot(value[0], value[1], value[2])
  if (!(normalLength > tolerance)) {
    pushIssue(
      issues,
      code,
      `${label} 的法向长度 ${normalLength} 不大于容差 ${tolerance}，定不出平面`,
      path,
      objectId,
    )
    return undefined
  }
  return value
}

/** 半径/半轴：必须有限且严格大于容差；`NaN`、`Infinity` 与 0 一样不可用。 */
function readPositiveLength(
  value: unknown,
  path: string,
  code: GeoIssueCode,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
  tolerance: number,
  label: string,
): number | undefined {
  if (!isFiniteNumber(value)) {
    pushIssue(issues, code, `${path} 必须是有限数字`, path, objectId)
    return undefined
  }
  if (!(value > tolerance)) {
    pushIssue(
      issues,
      code,
      `${label} ${value} 必须大于容差 ${tolerance}`,
      path,
      objectId,
    )
    return undefined
  }
  return value
}

interface LayerCollection {
  ids: Set<GeoLayerId>
}

/**
 * 图层校验：字段形状、名称唯一（不区分大小写）、父引用存在且无环。
 *
 * 与对象校验一样**绝不抛异常**：`layers` 可能是任意脏数据，逐条报问题后继续，
 * 让只读打开坏文档时能看到“哪一层坏了”，而不是 TypeError。
 */
function collectLayers(value: unknown, issues: GeoIssue[]): LayerCollection {
  const ids = new Set<GeoLayerId>()
  if (value === undefined) {
    pushIssue(issues, 'geo-document-invalid', '缺少 layers 字段', 'layers')
    return { ids }
  }
  if (!Array.isArray(value)) {
    pushIssue(issues, 'geo-layer-invalid', 'layers 必须是数组', 'layers')
    return { ids }
  }
  if (value.length === 0) {
    // 空图层面板没有“新建对象去哪层”的答案，文档必须至少有一层。
    pushIssue(issues, 'geo-layer-invalid', 'layers 不能为空；文档至少需要一个图层', 'layers')
    return { ids }
  }

  const nameOwners = new Map<string, string>()
  const parentOf = new Map<GeoLayerId, GeoLayerId>()
  const paths = new Map<GeoLayerId, string>()

  for (let index = 0; index < value.length; index += 1) {
    const path = `layers[${index}]`
    const raw: unknown = value[index]
    if (!isRecord(raw)) {
      pushIssue(issues, 'geo-layer-invalid', '图层必须是对象', path)
      continue
    }

    const idValue = raw['id']
    let id: GeoLayerId | undefined
    if (typeof idValue !== 'string' || !LAYER_ID_PATTERN.test(idValue)) {
      pushIssue(issues, 'geo-layer-invalid', '图层 id 必须形如 ly-1', `${path}.id`)
    } else {
      id = idValue
      if (ids.has(idValue)) {
        pushIssue(issues, 'geo-layer-invalid', `图层 id ${idValue} 在文档内重复`, `${path}.id`)
      } else {
        ids.add(idValue)
        paths.set(idValue, path)
      }
    }

    const nameValue = raw['name']
    if (typeof nameValue !== 'string' || nameValue.length === 0) {
      pushIssue(issues, 'geo-layer-invalid', '图层 name 必须是非空字符串', `${path}.name`)
    } else if (nameValue.length > LAYER_NAME_MAX_LENGTH) {
      pushIssue(
        issues,
        'geo-layer-invalid',
        `图层 name 最长 ${LAYER_NAME_MAX_LENGTH} 字符，实际 ${nameValue.length}`,
        `${path}.name`,
      )
    } else if (LAYER_NAME_CONTROL_PATTERN.test(nameValue)) {
      pushIssue(issues, 'geo-layer-invalid', '图层 name 不能包含控制字符（换行/制表等）', `${path}.name`)
    } else if (nameValue.trim().length === 0) {
      pushIssue(issues, 'geo-layer-invalid', '图层 name 不能只有空白字符', `${path}.name`)
    } else {
      const nameKey = nameValue.toLowerCase()
      const owner = nameOwners.get(nameKey)
      if (owner !== undefined) {
        const detail =
          owner === nameValue
            ? `图层名称 ${nameValue} 在文档内重复`
            : `图层名称 ${nameValue} 与 ${owner} 重复（不区分大小写）`
        pushIssue(issues, 'geo-layer-name-duplicate', detail, `${path}.name`)
      } else {
        nameOwners.set(nameKey, nameValue)
      }
    }

    const colorValue = raw['color']
    if (
      colorValue !== undefined &&
      (typeof colorValue !== 'string' || !LAYER_COLOR_PATTERN.test(colorValue))
    ) {
      pushIssue(
        issues,
        'geo-layer-invalid',
        `图层 color 必须是 #RRGGBB（6 位十六进制），实际是 ${String(colorValue)}`,
        `${path}.color`,
      )
    }

    for (const key of ['visible', 'locked'] as const) {
      if (typeof raw[key] !== 'boolean') {
        pushIssue(issues, 'geo-layer-invalid', `图层 ${key} 必须是布尔值`, `${path}.${key}`)
      }
    }

    const orderValue = raw['order']
    if (typeof orderValue !== 'number' || !Number.isInteger(orderValue)) {
      pushIssue(issues, 'geo-layer-invalid', '图层 order 必须是有限整数', `${path}.order`)
    }

    const parentValue = raw['parentId']
    if (parentValue !== undefined) {
      if (typeof parentValue !== 'string' || !LAYER_ID_PATTERN.test(parentValue)) {
        pushIssue(issues, 'geo-layer-invalid', '图层 parentId 必须形如 ly-1', `${path}.parentId`)
      } else if (id !== undefined) {
        if (parentValue === id) {
          pushIssue(issues, 'geo-layer-cycle', `图层 ${id} 不能把自己作为父图层`, `${path}.parentId`)
        } else {
          parentOf.set(id, parentValue)
        }
      }
    }
  }

  // 父引用存在性：不存在就无法得到一棵面板树。
  for (const [id, parentId] of parentOf) {
    if (!ids.has(parentId)) {
      pushIssue(
        issues,
        'geo-layer-ref-missing',
        `图层 ${id} 的父图层 ${parentId} 在文档中不存在`,
        `${paths.get(id) ?? 'layers'}.parentId`,
      )
    }
  }

  // 环检测：从每层向上走，`checked` 保证同一个环只报一次（而不是每个环内节点各报一条）。
  const checked = new Set<GeoLayerId>()
  for (const id of ids) {
    let current: GeoLayerId | undefined = id
    const trail = new Set<GeoLayerId>()
    while (current !== undefined) {
      if (trail.has(current)) {
        pushIssue(
          issues,
          'geo-layer-cycle',
          `图层父子关系成环：${[...trail].join(' → ')} → ${current}`,
          paths.get(current),
        )
        break
      }
      if (checked.has(current)) break
      trail.add(current)
      current = parentOf.get(current)
    }
    for (const visited of trail) checked.add(visited)
  }

  return { ids }
}

function collectObjects(
  value: readonly unknown[],
  tolerance: number,
  issues: GeoIssue[],
  layerIds: ReadonlySet<GeoLayerId>,
): ObjectCollection {
  const collection = emptyCollection()
  const seenIds = new Set<GeoObjectId>()

  for (let index = 0; index < value.length; index += 1) {
    const path = `objects[${index}]`
    const raw: unknown = value[index]
    if (!isRecord(raw)) {
      pushIssue(issues, 'geo-objects-invalid', '对象必须是对象', path)
      continue
    }

    const kindValue = raw['kind']
    const kind = isGeoObjectKind(kindValue) ? kindValue : undefined
    if (kind === undefined) {
      pushIssue(
        issues,
        'geo-object-kind-unknown',
        `未知对象类型：${String(kindValue)}（支持 point / line / polyline / planar-surface / circle / arc / ellipse / spline）`,
        `${path}.kind`,
      )
    }

    const idValue = raw['id']
    let id: GeoObjectId | undefined
    if (typeof idValue !== 'string' || !ID_PATTERN.test(idValue)) {
      pushIssue(issues, 'geo-id-invalid', 'id 必须形如 pt-1 / cv-1 / sf-1', `${path}.id`)
    } else {
      id = idValue
      if (seenIds.has(idValue)) {
        pushIssue(issues, 'geo-duplicate-id', `id ${idValue} 在文档内重复`, `${path}.id`, id)
      } else {
        seenIds.add(idValue)
      }
      if (kind !== undefined) {
        const expectedPrefix = KIND_PREFIX[kind]
        if (!idValue.startsWith(`${expectedPrefix}-`)) {
          pushIssue(
            issues,
            'geo-id-invalid',
            `${kind} 的 id 前缀必须是 ${expectedPrefix}-，实际是 ${idValue}`,
            `${path}.id`,
            id,
          )
        }
        if (!collection.kinds.has(idValue)) collection.kinds.set(idValue, kind)
      }
    }

    validateStyle(raw['style'], `${path}.style`, issues, id)

    /*
     * 对象归属图层：v2 起必填。缺字段与“引用不存在的层”分开报——前者是写代码/迁移
     * 漏了字段，后者是删层时没迁对象，修法完全不同。
     */
    const layerIdValue = raw['layerId']
    if (typeof layerIdValue !== 'string' || layerIdValue === '') {
      pushIssue(
        issues,
        'geo-layer-invalid',
        '对象缺少 layerId（每个对象必须归属一个图层）',
        `${path}.layerId`,
        id,
      )
    } else if (!LAYER_ID_PATTERN.test(layerIdValue)) {
      pushIssue(
        issues,
        'geo-layer-invalid',
        `对象 layerId 必须形如 ly-1，实际是 ${layerIdValue}`,
        `${path}.layerId`,
        id,
      )
    } else if (!layerIds.has(layerIdValue)) {
      pushIssue(
        issues,
        'geo-layer-ref-missing',
        `对象引用的图层 ${layerIdValue} 在文档中不存在`,
        `${path}.layerId`,
        id,
      )
    }

    if (kind === undefined) continue

    switch (kind) {
      case 'point': {
        const pointValue = raw['point']
        if (!isVec3(pointValue)) {
          pushIssue(
            issues,
            'geo-point-invalid',
            'point 必须是三个有限数字组成的坐标',
            `${path}.point`,
            id,
          )
        } else if (id !== undefined && !collection.points.has(id)) {
          collection.points.set(id, pointValue)
        }
        break
      }
      case 'line': {
        const start = readRef(raw['start'], `${path}.start`, issues, id)
        const end = readRef(raw['end'], `${path}.end`, issues, id)
        if (start !== undefined) collection.refChecks.push({ ref: start, path: `${path}.start`, objectId: id })
        if (end !== undefined) collection.refChecks.push({ ref: end, path: `${path}.end`, objectId: id })
        if (start !== undefined && end !== undefined) {
          collection.lineChecks.push({ start, end, path, objectId: id })
        }
        break
      }
      case 'polyline': {
        const pointsValue = raw['points']
        const closedValue = raw['closed']
        if (typeof closedValue !== 'boolean') {
          pushIssue(issues, 'geo-objects-invalid', 'polyline.closed 必须是布尔值', `${path}.closed`, id)
        }
        if (!Array.isArray(pointsValue)) {
          pushIssue(issues, 'geo-objects-invalid', 'polyline.points 必须是点引用数组', `${path}.points`, id)
        } else {
          if (pointsValue.length < 2) {
            pushIssue(
              issues,
              'geo-polyline-too-short',
              '折线至少需要 2 个点（开放折线）',
              `${path}.points`,
              id,
            )
          } else if (closedValue === true && pointsValue.length < 3) {
            // M1a 允许 2 点闭合折线，但“闭合”意味着首尾相接，2 点只会原路折返，
            // 没有周长之外的面/边界语义，M2 起收紧为至少 3 点。
            pushIssue(
              issues,
              'geo-polyline-too-short',
              '闭合折线至少需要 3 个点（首尾自动闭合，不要在 points 里重复第一个点）',
              `${path}.points`,
              id,
            )
          }
          const seenRefs = new Set<GeoObjectId>()
          for (let pointIndex = 0; pointIndex < pointsValue.length; pointIndex += 1) {
            const ref = readRef(
              pointsValue[pointIndex],
              `${path}.points[${pointIndex}]`,
              issues,
              id,
            )
            if (ref === undefined) continue
            collection.refChecks.push({
              ref,
              path: `${path}.points[${pointIndex}]`,
              objectId: id,
            })
            if (seenRefs.has(ref)) {
              pushIssue(
                issues,
                'geo-polyline-duplicate-point',
                `折线点 ${ref} 重复（closed 时首尾自动闭合，不要在 points 里重复第一个点）`,
                `${path}.points[${pointIndex}]`,
                id,
              )
            } else {
              seenRefs.add(ref)
            }
          }
        }
        break
      }
      case 'circle': {
        const center = readRef(raw['center'], `${path}.center`, issues, id)
        if (center !== undefined) {
          collection.refChecks.push({ ref: center, path: `${path}.center`, objectId: id })
        }
        readNormal(raw['normal'], `${path}.normal`, 'geo-circle-invalid', issues, id, tolerance, 'circle')
        readPositiveLength(
          raw['radius'],
          `${path}.radius`,
          'geo-circle-invalid',
          issues,
          id,
          tolerance,
          'circle.radius',
        )
        break
      }
      case 'arc': {
        const start = readRef(raw['start'], `${path}.start`, issues, id)
        const through = readRef(raw['through'], `${path}.through`, issues, id)
        const end = readRef(raw['end'], `${path}.end`, issues, id)
        if (start !== undefined) collection.refChecks.push({ ref: start, path: `${path}.start`, objectId: id })
        if (through !== undefined) {
          collection.refChecks.push({ ref: through, path: `${path}.through`, objectId: id })
        }
        if (end !== undefined) collection.refChecks.push({ ref: end, path: `${path}.end`, objectId: id })
        if (start !== undefined && through !== undefined && end !== undefined) {
          if (start === through || start === end || through === end) {
            pushIssue(
              issues,
              'geo-arc-invalid',
              '三点弧的 start / through / end 不能引用同一个点',
              `${path}`,
              id,
            )
          } else {
            // 共线判定需要坐标，留到第二轮；这里只收齐引用。
            collection.arcChecks.push({ start, through, end, path, objectId: id })
          }
        }
        break
      }
      case 'ellipse': {
        const center = readRef(raw['center'], `${path}.center`, issues, id)
        if (center !== undefined) {
          collection.refChecks.push({ ref: center, path: `${path}.center`, objectId: id })
        }
        readNormal(raw['normal'], `${path}.normal`, 'geo-ellipse-invalid', issues, id, tolerance, 'ellipse')
        const major = readPositiveLength(
          raw['majorRadius'],
          `${path}.majorRadius`,
          'geo-ellipse-invalid',
          issues,
          id,
          tolerance,
          'ellipse.majorRadius',
        )
        const minor = readPositiveLength(
          raw['minorRadius'],
          `${path}.minorRadius`,
          'geo-ellipse-invalid',
          issues,
          id,
          tolerance,
          'ellipse.minorRadius',
        )
        if (major !== undefined && minor !== undefined && major < minor) {
          pushIssue(
            issues,
            'geo-ellipse-invalid',
            `ellipse.majorRadius (${major}) 必须大于等于 minorRadius (${minor})；长短轴写反了`,
            `${path}.majorRadius`,
            id,
          )
        }
        if (!isFiniteNumber(raw['rotation'])) {
          pushIssue(
            issues,
            'geo-ellipse-invalid',
            'ellipse.rotation 必须是有限数字（绕法向的弧度）',
            `${path}.rotation`,
            id,
          )
        }
        break
      }
      case 'spline': {
        const fitValue = raw['fitPoints']
        const closedValue = raw['closed']
        if (typeof closedValue !== 'boolean') {
          pushIssue(issues, 'geo-spline-invalid', 'spline.closed 必须是布尔值', `${path}.closed`, id)
        }
        if (!Array.isArray(fitValue)) {
          pushIssue(issues, 'geo-spline-invalid', 'spline.fitPoints 必须是点引用数组', `${path}.fitPoints`, id)
        } else {
          if (fitValue.length < 2) {
            pushIssue(
              issues,
              'geo-spline-invalid',
              '样条至少需要 2 个拟合点（闭合样条至少 3 个）',
              `${path}.fitPoints`,
              id,
            )
          } else if (closedValue === true && fitValue.length < 3) {
            pushIssue(
              issues,
              'geo-spline-invalid',
              '闭合样条至少需要 3 个拟合点（首尾自动相接，不要在 fitPoints 里重复第一个点）',
              `${path}.fitPoints`,
              id,
            )
          }
          const seenRefs = new Set<GeoObjectId>()
          for (let pointIndex = 0; pointIndex < fitValue.length; pointIndex += 1) {
            const ref = readRef(
              fitValue[pointIndex],
              `${path}.fitPoints[${pointIndex}]`,
              issues,
              id,
            )
            if (ref === undefined) continue
            collection.refChecks.push({
              ref,
              path: `${path}.fitPoints[${pointIndex}]`,
              objectId: id,
            })
            if (seenRefs.has(ref)) {
              pushIssue(
                issues,
                'geo-spline-invalid',
                `样条拟合点 ${ref} 重复（closed 时首尾自动相接，不要在 fitPoints 里重复第一个点）`,
                `${path}.fitPoints[${pointIndex}]`,
                id,
              )
            } else {
              seenRefs.add(ref)
            }
          }
        }
        break
      }
      case 'planar-surface': {
        const origin = readRef(raw['origin'], `${path}.origin`, issues, id)
        const u = readRef(raw['u'], `${path}.u`, issues, id)
        const v = readRef(raw['v'], `${path}.v`, issues, id)
        if (origin !== undefined) collection.refChecks.push({ ref: origin, path: `${path}.origin`, objectId: id })
        if (u !== undefined) collection.refChecks.push({ ref: u, path: `${path}.u`, objectId: id })
        if (v !== undefined) collection.refChecks.push({ ref: v, path: `${path}.v`, objectId: id })
        if (origin !== undefined && u !== undefined && v !== undefined) {
          collection.surfaceChecks.push({ origin, u, v, path, objectId: id })
        }
        break
      }
    }
  }

  return collection
}

function validateRefs(collection: ObjectCollection, issues: GeoIssue[]): void {
  for (const check of collection.refChecks) {
    const kind = collection.kinds.get(check.ref)
    if (kind === undefined) {
      pushIssue(issues, 'geo-ref-missing', `引用 ${check.ref} 在文档中不存在`, check.path, check.objectId)
    } else if (kind !== 'point') {
      pushIssue(
        issues,
        'geo-ref-kind-invalid',
        `引用 ${check.ref} 是 ${kind}，这里只能引用 point`,
        check.path,
        check.objectId,
      )
    }
  }
}

function vectorBetween(from: Vec3, to: Vec3): Vec3 {
  return [to[0] - from[0], to[1] - from[1], to[2] - from[2]]
}

function crossLength(a: Vec3, b: Vec3): number {
  return Math.hypot(
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  )
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function validateGeometry(collection: ObjectCollection, tolerance: number, issues: GeoIssue[]): void {
  for (const check of collection.lineChecks) {
    if (check.start === check.end) {
      pushIssue(issues, 'geo-line-degenerate', '线的起点和终点不能是同一个点', check.path, check.objectId)
      continue
    }
    const start = collection.points.get(check.start)
    const end = collection.points.get(check.end)
    if (start === undefined || end === undefined) continue
    const length = distance(start, end)
    if (length <= tolerance) {
      pushIssue(
        issues,
        'geo-line-degenerate',
        `线的两个端点距离 ${length} 不大于容差 ${tolerance}，会退化为一个点`,
        check.path,
        check.objectId,
      )
    }
  }

  for (const check of collection.arcChecks) {
    const start = collection.points.get(check.start)
    const through = collection.points.get(check.through)
    const end = collection.points.get(check.end)
    if (start === undefined || through === undefined || end === undefined) continue
    const cross = crossLength(vectorBetween(start, through), vectorBetween(start, end))
    // 边长做尺度化：1 μm 的弧与 100 m 的弧不能用同一个绝对面积阈值判退化。
    const scale = Math.max(distance(start, through), distance(through, end), distance(start, end), 1)
    const threshold = tolerance * scale
    if (!(cross > threshold)) {
      pushIssue(
        issues,
        'geo-arc-invalid',
        `三点弧的三点共线或距离不足（|(through−start)×(end−start)| = ${cross} ≤ ${threshold}）`,
        check.path,
        check.objectId,
      )
    }
  }

  for (const check of collection.surfaceChecks) {
    if (check.origin === check.u || check.origin === check.v) {
      pushIssue(
        issues,
        'geo-surface-degenerate',
        '面的 u/v 不能与 origin 是同一个点',
        check.path,
        check.objectId,
      )
      continue
    }
    const origin = collection.points.get(check.origin)
    const uPoint = collection.points.get(check.u)
    const vPoint = collection.points.get(check.v)
    if (origin === undefined || uPoint === undefined || vPoint === undefined) continue
    const area = crossLength(vectorBetween(origin, uPoint), vectorBetween(origin, vPoint))
    if (!(area > tolerance)) {
      pushIssue(
        issues,
        'geo-surface-degenerate',
        `面的 u/v 共线或长度不足（|u×v| = ${area} ≤ 容差 ${tolerance}）`,
        check.path,
        check.objectId,
      )
    }
  }
}

function validateDocument(value: unknown): GeoIssue[] {
  const issues: GeoIssue[] = []
  if (!isRecord(value)) {
    pushIssue(issues, 'geo-document-invalid', '文档必须是对象')
    return issues
  }

  const format = value['format']
  if (format === undefined) {
    pushIssue(issues, 'geo-document-invalid', '缺少 format 字段', 'format')
  } else if (format !== 'bio-arch') {
    pushIssue(issues, 'geo-format-unsupported', `不支持的文档格式：${String(format)}（只支持 bio-arch）`, 'format')
  }

  const version = value['version']
  if (version === undefined) {
    pushIssue(issues, 'geo-document-invalid', '缺少 version 字段', 'version')
  } else if (version !== 2) {
    pushIssue(
      issues,
      'geo-version-unsupported',
      `不支持的文档版本：${String(version)}（只支持 2；v1 文档请经 parseArchDocument 迁移）`,
      'version',
    )
    // 版本不是 2 时 v2 的图层/对象归属结构都不适用，继续检查只会产生
    // “缺少 layers / layerId”的噪声，掩盖真正该做的事（迁移或升级客户端）。
    return issues
  }

  const units = value['units']
  if (units === undefined) {
    pushIssue(issues, 'geo-document-invalid', '缺少 units 字段', 'units')
  } else if (units !== 'm') {
    pushIssue(issues, 'geo-units-unsupported', `不支持的单位：${String(units)}（只支持 m）`, 'units')
  }

  let tolerance = FALLBACK_TOLERANCE
  const toleranceValue = value['tolerance']
  if (toleranceValue === undefined) {
    pushIssue(issues, 'geo-document-invalid', '缺少 tolerance 字段', 'tolerance')
  } else if (
    typeof toleranceValue !== 'number' ||
    !Number.isFinite(toleranceValue) ||
    toleranceValue <= 0
  ) {
    pushIssue(issues, 'geo-tolerance-invalid', 'tolerance 必须是有限且大于 0 的米制容差', 'tolerance')
  } else {
    tolerance = toleranceValue
  }

  const layers = collectLayers(value['layers'], issues)

  const currentLayerValue = value['currentLayerId']
  if (typeof currentLayerValue !== 'string' || currentLayerValue === '') {
    pushIssue(
      issues,
      'geo-layer-invalid',
      '缺少 currentLayerId（新建对象进入的图层，必须是图层 id 字符串）',
      'currentLayerId',
    )
  } else if (!LAYER_ID_PATTERN.test(currentLayerValue)) {
    pushIssue(
      issues,
      'geo-layer-invalid',
      `currentLayerId 必须形如 ly-1，实际是 ${currentLayerValue}`,
      'currentLayerId',
    )
  } else if (!layers.ids.has(currentLayerValue)) {
    pushIssue(
      issues,
      'geo-layer-ref-missing',
      `currentLayerId ${currentLayerValue} 在 layers 中不存在`,
      'currentLayerId',
    )
  }

  const countersValue = value['counters']
  if (countersValue === undefined) {
    pushIssue(issues, 'geo-document-invalid', '缺少 counters 字段', 'counters')
  } else if (!isRecord(countersValue)) {
    pushIssue(issues, 'geo-counters-invalid', 'counters 必须是对象', 'counters')
  } else {
    validateCounters(countersValue, issues)
  }

  const objectsValue = value['objects']
  let collection = emptyCollection()
  if (objectsValue === undefined) {
    pushIssue(issues, 'geo-document-invalid', '缺少 objects 字段', 'objects')
  } else if (!Array.isArray(objectsValue)) {
    pushIssue(issues, 'geo-objects-invalid', 'objects 必须是数组', 'objects')
  } else {
    collection = collectObjects(objectsValue, tolerance, issues, layers.ids)
  }

  validateRefs(collection, issues)
  validateGeometry(collection, tolerance, issues)
  return issues
}

/**
 * 校验任意输入；**不抛异常**。畸形到连字段访问都会抛错时（如恶意 Proxy），
 * 退化为一条 `geo-document-invalid`，而不是让调用方崩溃。
 */
export function validateArchDocument(value: unknown): GeoIssue[] {
  try {
    return validateDocument(value)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return [
      {
        code: 'geo-document-invalid',
        message: `文档校验遇到无法读取的输入：${detail}`,
        severity: 'error',
      },
    ]
  }
}

export function hasGeoErrors(issues: readonly GeoIssue[]): boolean {
  return issues.some((issue) => issue.severity === 'error')
}
