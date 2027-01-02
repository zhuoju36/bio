/**
 * 框架截面的**二维真实轮廓**（纯几何，不 import three、不碰 DOM）。
 *
 * 视口实体模式不再给每根构件套一个 `BoxGeometry(b,h)`——那会把 H 型钢画成
 * 实心矩形、把圆管画成方块，也看不出槽钢开口朝哪。本模块把文档里的
 * `FrameSectionDef`（`shape` + `params` / `outline`）变成一条闭合外轮廓
 * 加若干条孔洞轮廓，供 `scene.js` 用 `THREE.Shape` + `ExtrudeGeometry`
 * 沿杆轴挤出。三角化交给 three 的成熟实现（Earcut），本模块只负责
 * **截面平面里的拓扑与尺寸**。
 *
 * ## 坐标与原点
 *
 * 截面局部坐标固定为 `x = w（宽 b / bDir）`、`y = v（高 h / hDir）`，单位米；
 * 与文档形状公式的坐标轴一致。形状公式把 `A/Iv/Iw` 算到**形心**，而内核
 * 的杆轴就是形心轴（ADR-0021、`derive.ts` 的“控制点即形心轴”约定），所以
 * 这里把轮廓**平移到形心**再返回：挤出体的形心落在杆轴上，与梁单元的
 * 实际刚度位置对齐。`centroidOffset`（形状公式给出的“形心 − 包围盒中心”）
 * 也随轮廓一起返回，测试可以拿它与 `section-shapes.ts` 的公式逐一对拍。
 *
 * ## 孔洞与凹截面
 *
 * 只返回轮廓数据，不在这里三角化：
 *  - 外轮廓统一成**逆时针**、孔洞统一成**顺时针**（Earcut/Shape 的约定）；
 *  - `ring` / `box` 是真正的孔（内圈），不是“两圈线”；
 *  - `h` / `tee` / `channel` / `angle` / `zed` 是凹多边形，靠轮廓点列表达，
 *    **不用外接矩形近似**。
 *
 * ## 形状支持的边界
 *
 * 支持文档 `SectionShape` 里的 `rect` / `circle` / `ring` / `box` / `h` /
 * `tee` / `channel` / `angle` / `zed` / `polygon`。`composite`（多材料组合
 * 截面）与“只给 `properties`、没有几何参数”的截面无法从文档还原轮廓，
 * 返回 `issue` 交给视口降级显示并报提示——不在这里编一个假轮廓。
 *
 * ## 缓存
 *
 * 同一截面参数在 10 万构件里会重复几十万次，轮廓点列只算一次：模块级
 * `Map` 的键是“形状 + 排序后的参数 + outline”，返回值是不可变对象。缓存
 * 满时整表清空（截面数量通常远小于上限），不做 LRU——这里没有“最久未用”
 * 的语义，清空比维护链表简单且不会误留旧文档的轮廓。
 */

import { t } from './i18n.js'
import { legacySectionOf } from './section-v8.js'

/** 圆 / 圆环的分段数：32 段的面积误差约 0.3%，弦高误差约 0.5%（r=0.2 m 时 ~2.4 mm）。 */
export const SECTION_CIRCLE_SEGMENTS = 32

/** 浮点阈值：远小于任何有工程意义的截面尺寸（米）。 */
const EPS = 1e-12

/** 轮廓缓存上限；超过时整表清空（见文件头）。 */
const PROFILE_CACHE_LIMIT = 512

/** 键 → `{ profile, issue }`。 */
const profileCache = new Map()

/**
 * 截面对象 → 结果（WeakMap）。
 *
 * 100k 构件里同一根文档截面会被查几十万次，先按**对象身份**命中，就不必
 * 每次都拼一遍参数文本。变截面插值出来的截面是每段新对象，WeakMap 不拦，
 * 走下面的字符串缓存；对象被回收时条目自动消失，不会留下旧文档的轮廓。
 */
let profileBySection = new WeakMap()

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 正的有限数；否则 `undefined`（把 `null` / NaN / 0 / 负值统一挡掉）。 */
function positive(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/** 有限数；否则 `undefined`（`0` 是合法角度/尺寸，不能当缺失）。 */
function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 排序后的 params 文本：键顺序不同不能让同一截面算出两份轮廓。 */
function canonicalParams(params) {
  if (!isRecord(params)) return ''
  return Object.keys(params)
    .sort()
    .map((key) => {
      const value = params[key]
      return `${key}:${typeof value}:${String(value)}`
    })
    .join(',')
}

/** `outline` 的规范化文本（只用于缓存键；非法点列原样进字符串，计算时再拦）。 */
function canonicalOutline(outline) {
  if (!Array.isArray(outline)) return ''
  return outline
    .map((point) =>
      Array.isArray(point) ? `${String(point[0])},${String(point[1])}` : String(point),
    )
    .join(';')
}

/**
 * 截面定义 → 缓存键。
 *
 * @param {unknown} section
 * @returns {string|null} 没有 `shape` 时为 `null`（调用方不做缓存）
 */
export function sectionProfileKey(section) {
  const normalized = legacySectionOf(section)
  if (!isRecord(normalized) || typeof normalized.shape !== 'string') return null
  return `${normalized.shape}|${canonicalParams(normalized.params)}|${canonicalOutline(normalized.outline)}`
}

/** 多边形有向面积的两倍（逆时针为正）。 */
function signedDoubleArea(points) {
  let sum = 0
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index]
    const next = points[(index + 1) % points.length]
    sum += point[0] * next[1] - next[0] * point[1]
  }
  return sum
}

/**
 * 环的面积与形心（**与点序无关**：分子分母同时反号）。
 *
 * @param {readonly (readonly [number, number])[]} points
 * @returns {{area:number, cx:number, cy:number}|null} 退化环（面积 0）为 `null`
 */
function ringInfo(points) {
  const twice = signedDoubleArea(points)
  const areaSigned = twice / 2
  if (!(Math.abs(areaSigned) > EPS)) return null
  let cxSum = 0
  let cySum = 0
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index]
    const next = points[(index + 1) % points.length]
    const cross = point[0] * next[1] - next[0] * point[1]
    cxSum += (point[0] + next[0]) * cross
    cySum += (point[1] + next[1]) * cross
  }
  return {
    area: Math.abs(areaSigned),
    cx: cxSum / (6 * areaSigned),
    cy: cySum / (6 * areaSigned),
  }
}

/**
 * 把环统一成指定朝向。
 *
 * 外轮廓必须是逆时针（Earcut 的“实体在左”约定），孔洞必须是顺时针，
 * 否则 `ShapeUtils.triangulateShape` 会把孔洞当实体、把外轮廓挖掉。
 *
 * @param {readonly (readonly [number, number])[]} points
 * @param {boolean} clockwise
 * @returns {(readonly [number, number])[]} 新数组（不修改入参）
 */
function normalizeWinding(points, clockwise) {
  const isClockwise = signedDoubleArea(points) < 0
  const copy = points.map((point) => [point[0], point[1]])
  return isClockwise === clockwise ? copy : copy.reverse()
}

/** 平移一条环（返回新点列）。 */
function translateRing(points, dx, dy) {
  return points.map((point) => [point[0] + dx, point[1] + dy])
}

/** 一组环的轴对齐包围盒（空集为 `null`）。 */
function ringsBounds(rings) {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const ring of rings) {
    for (const point of ring) {
      minX = Math.min(minX, point[0])
      maxX = Math.max(maxX, point[0])
      minY = Math.min(minY, point[1])
      maxY = Math.max(maxY, point[1])
    }
  }
  if (!(minX <= maxX && minY <= maxY)) return null
  return { minX, maxX, minY, maxY }
}

/** 圆（`segments` 段内接正多边形，半径 `radius`，圆心在原点，逆时针）。 */
function circleRing(radius, segments = SECTION_CIRCLE_SEGMENTS) {
  const points = []
  for (let index = 0; index < segments; index += 1) {
    const angle = (Math.PI * 2 * index) / segments
    points.push([radius * Math.cos(angle), radius * Math.sin(angle)])
  }
  return points
}

/** 以原点为中心的矩形环（逆时针）。 */
function rectRing(width, height) {
  const halfWidth = width / 2
  const halfHeight = height / 2
  return [
    [-halfWidth, -halfHeight],
    [halfWidth, -halfHeight],
    [halfWidth, halfHeight],
    [-halfWidth, halfHeight],
  ]
}

/** 读取必需尺寸；缺失/非正时返回 `null`。 */
function requireDims(params, keys) {
  if (!isRecord(params)) return null
  const values = {}
  for (const key of keys) {
    const value = positive(params[key])
    if (value === undefined) return null
    values[key] = value
  }
  return values
}

/** 构造一个“参数非法”issue（可读、可检索）。 */
function invalidIssue(shape, detail) {
  return { code: 'invalid-params', shape, detail }
}

/** 计算 rect 轮廓。 */
function buildRect(params) {
  const dims = requireDims(params, ['b', 'h'])
  if (dims === null) return { error: invalidIssue('rect', t('struct.auto.8140ce76de')) }
  return { outline: rectRing(dims.b, dims.h), holes: [] }
}

/** 计算 circle 轮廓。 */
function buildCircle(params) {
  const dims = requireDims(params, ['d'])
  if (dims === null) return { error: invalidIssue('circle', t('struct.auto.2451ff95b6')) }
  return { outline: circleRing(dims.d / 2), holes: [] }
}

/** 计算 ring（圆管）轮廓：外圆 + 内圆孔。 */
function buildRing(params) {
  const dims = requireDims(params, ['d', 't'])
  if (dims === null) return { error: invalidIssue('ring', t('struct.auto.a231096434')) }
  const innerDiameter = dims.d - 2 * dims.t
  if (!(innerDiameter > 0)) {
    return { error: invalidIssue('ring', t('struct.auto.683d20af95', { p0: innerDiameter.toFixed(6) })) }
  }
  return {
    outline: circleRing(dims.d / 2),
    holes: [circleRing(innerDiameter / 2)],
  }
}

/** 计算 box（箱形）轮廓：外矩形 + 内矩形孔。 */
function buildBox(params) {
  const dims = requireDims(params, ['b', 'h', 't'])
  if (dims === null) return { error: invalidIssue('box', t('struct.auto.bc5db7269d')) }
  const innerWidth = dims.b - 2 * dims.t
  const innerHeight = dims.h - 2 * dims.t
  if (!(innerWidth > 0) || !(innerHeight > 0)) {
    return {
      error: invalidIssue(
        'box',
        t('struct.auto.5a10943c6b', { p0: innerWidth.toFixed(6), p1: innerHeight.toFixed(6) }),
      ),
    }
  }
  return {
    outline: rectRing(dims.b, dims.h),
    holes: [rectRing(innerWidth, innerHeight)],
  }
}

/** 计算 H 型钢轮廓（可不等翼缘；翼缘居中对齐）。 */
function buildH(params) {
  const dims = requireDims(params, ['h', 'b', 'tw', 'tf'])
  if (dims === null) return { error: invalidIssue('h', t('struct.auto.44e3d7e194')) }
  const bottomWidth = positive(params.bb) ?? dims.b
  const bottomThickness = positive(params.tb) ?? dims.tf
  const webHeight = dims.h - dims.tf - bottomThickness
  if (!(webHeight > 0)) {
    return {
      error: invalidIssue(
        'h',
        t('struct.auto.e771d4e120', { p0: webHeight.toFixed(6) }),
      ),
    }
  }
  if (dims.b < dims.tw || bottomWidth < dims.tw) {
    return {
      error: invalidIssue('h', t('struct.auto.a8550c03b5', { p0: dims.b, p1: bottomWidth, p2: dims.tw })),
    }
  }
  return {
    outline: [
      [-bottomWidth / 2, 0],
      [bottomWidth / 2, 0],
      [bottomWidth / 2, bottomThickness],
      [dims.tw / 2, bottomThickness],
      [dims.tw / 2, dims.h - dims.tf],
      [dims.b / 2, dims.h - dims.tf],
      [dims.b / 2, dims.h],
      [-dims.b / 2, dims.h],
      [-dims.b / 2, dims.h - dims.tf],
      [-dims.tw / 2, dims.h - dims.tf],
      [-dims.tw / 2, bottomThickness],
      [-bottomWidth / 2, bottomThickness],
    ],
    holes: [],
  }
}

/** 计算 T 形轮廓（翼缘在上）。 */
function buildTee(params) {
  const dims = requireDims(params, ['bf', 'tf', 'h', 'tw'])
  if (dims === null) return { error: invalidIssue('tee', t('struct.auto.8c782901f7')) }
  const webHeight = dims.h - dims.tf
  if (!(webHeight > 0)) {
    return {
      error: invalidIssue('tee', t('struct.auto.f3561377e1', { p0: webHeight.toFixed(6) })),
    }
  }
  if (dims.bf < dims.tw) {
    return { error: invalidIssue('tee', t('struct.auto.7eabebf01e', { p0: dims.bf, p1: dims.tw })) }
  }
  return {
    outline: [
      [-dims.bf / 2, dims.h],
      [dims.bf / 2, dims.h],
      [dims.bf / 2, webHeight],
      [dims.tw / 2, webHeight],
      [dims.tw / 2, 0],
      [-dims.tw / 2, 0],
      [-dims.tw / 2, webHeight],
      [-dims.bf / 2, webHeight],
    ],
    holes: [],
  }
}

/** 计算槽钢轮廓（腹板在左、翼缘向 +x）。 */
function buildChannel(params) {
  const dims = requireDims(params, ['h', 'b', 'tw', 'tf'])
  if (dims === null) return { error: invalidIssue('channel', t('struct.auto.44e3d7e194')) }
  const webHeight = dims.h - 2 * dims.tf
  if (!(webHeight > 0)) {
    return {
      error: invalidIssue('channel', t('struct.auto.e68a68a2e1', { p0: webHeight.toFixed(6) })),
    }
  }
  if (dims.b < dims.tw) {
    return {
      error: invalidIssue('channel', t('struct.auto.3b43825da5', { p0: dims.b, p1: dims.tw })),
    }
  }
  return {
    outline: [
      [0, 0],
      [dims.b, 0],
      [dims.b, dims.tf],
      [dims.tw, dims.tf],
      [dims.tw, dims.h - dims.tf],
      [dims.b, dims.h - dims.tf],
      [dims.b, dims.h],
      [0, dims.h],
    ],
    holes: [],
  }
}

/** 计算角钢轮廓（原点在两肢外角，与文档公式同坐标）。 */
function buildAngle(params) {
  const dims = requireDims(params, ['a', 'b', 't'])
  if (dims === null) return { error: invalidIssue('angle', t('struct.auto.ab45692f0d')) }
  if (dims.a < dims.t || dims.b < dims.t) {
    return {
      error: invalidIssue(
        'angle',
        t('struct.auto.2255e002d3', { p0: dims.a, p1: dims.b, p2: dims.t }),
      ),
    }
  }
  return {
    outline: [
      [0, 0],
      [dims.b, 0],
      [dims.b, dims.t],
      [dims.t, dims.t],
      [dims.t, dims.a],
      [0, dims.a],
    ],
    holes: [],
  }
}

/** 计算 Z 形轮廓（腹板居中，上翼缘向 +x、下翼缘向 −x）。 */
function buildZed(params) {
  const dims = requireDims(params, ['h', 'b', 'tw', 'tf'])
  if (dims === null) return { error: invalidIssue('zed', t('struct.auto.44e3d7e194')) }
  const webHeight = dims.h - 2 * dims.tf
  if (!(webHeight > 0)) {
    return {
      error: invalidIssue('zed', t('struct.auto.e68a68a2e1', { p0: webHeight.toFixed(6) })),
    }
  }
  if (dims.b < dims.tw) {
    return { error: invalidIssue('zed', t('struct.auto.3b43825da5', { p0: dims.b, p1: dims.tw })) }
  }
  const halfWeb = dims.tw / 2
  const top = dims.h / 2
  const bottom = -dims.h / 2
  const topFlangeBottom = top - dims.tf
  const bottomFlangeTop = bottom + dims.tf
  return {
    outline: [
      [-halfWeb, bottomFlangeTop],
      [halfWeb - dims.b, bottomFlangeTop],
      [halfWeb - dims.b, bottom],
      [halfWeb, bottom],
      [halfWeb, bottomFlangeTop],
      [halfWeb, topFlangeBottom],
      [dims.b - halfWeb, topFlangeBottom],
      [dims.b - halfWeb, top],
      [-halfWeb, top],
    ],
    holes: [],
  }
}

/** 计算任意多边形轮廓（点列在 `FrameSectionDef.outline`）。 */
function buildPolygon(section) {
  const outline = section.outline
  if (!Array.isArray(outline) || outline.length < 3) {
    return { error: invalidIssue('polygon', t('struct.auto.01970a35b2')) }
  }
  const points = []
  for (const point of outline) {
    if (
      !Array.isArray(point) ||
      point.length !== 2 ||
      typeof point[0] !== 'number' ||
      typeof point[1] !== 'number' ||
      !Number.isFinite(point[0]) ||
      !Number.isFinite(point[1])
    ) {
      return { error: invalidIssue('polygon', t('struct.auto.bf9cd2dc2c')) }
    }
    points.push([point[0], point[1]])
  }
  if (!(Math.abs(signedDoubleArea(points)) / 2 > EPS)) {
    return { error: invalidIssue('polygon', t('struct.auto.9c9964bcc3')) }
  }
  return { outline: points, holes: [] }
}

/**
 * 把原始环组装成可渲染轮廓：定向 → 求区域形心 → 平移到形心。
 *
 * @returns {{profile:object|null, issue:object|null}}
 */
function finishProfile(shape, raw, key) {
  const outer = normalizeWinding(raw.outline, false)
  const holes = raw.holes.map((ring) => normalizeWinding(ring, true))
  const outerInfo = ringInfo(outer)
  if (outerInfo === null) {
    return { profile: null, issue: invalidIssue(shape, t('struct.auto.124842ecab')) }
  }
  let area = outerInfo.area
  let firstX = outerInfo.area * outerInfo.cx
  let firstY = outerInfo.area * outerInfo.cy
  const rawBounds = ringsBounds([outer, ...holes])
  for (const hole of holes) {
    const holeInfo = ringInfo(hole)
    if (holeInfo === null) {
      return { profile: null, issue: invalidIssue(shape, t('struct.auto.e174dc02c7')) }
    }
    area -= holeInfo.area
    firstX -= holeInfo.area * holeInfo.cx
    firstY -= holeInfo.area * holeInfo.cy
  }
  if (!(area > EPS)) {
    return { profile: null, issue: invalidIssue(shape, t('struct.auto.68440245ad')) }
  }
  const centroidX = firstX / area
  const centroidY = firstY / area
  const translatedOutline = translateRing(outer, -centroidX, -centroidY)
  const translatedHoles = holes.map((ring) => translateRing(ring, -centroidX, -centroidY))
  const bounds = ringsBounds([translatedOutline, ...translatedHoles])
  if (bounds === null) {
    return { profile: null, issue: invalidIssue(shape, t('struct.auto.94efe75332')) }
  }
  const centroidOffset =
    rawBounds === null
      ? [0, 0]
      : [
          centroidX - (rawBounds.minX + rawBounds.maxX) / 2,
          centroidY - (rawBounds.minY + rawBounds.maxY) / 2,
        ]
  return {
    profile: {
      shape,
      key: key ?? `${shape}|`,
      /** 外轮廓（逆时针、形心在原点、米）。 */
      outline: translatedOutline,
      /** 孔洞（顺时针、形心在原点、米）；`box` / `ring` 各一条。 */
      holes: translatedHoles,
      /** 净面积（m²，已扣孔洞）。 */
      area,
      /** 原始坐标下的形心（米）——与形状公式同一坐标系，测试对拍用。 */
      centroid: [centroidX, centroidY],
      /** 原始坐标下“形心 − 包围盒中心”（米）；与 `section-shapes.ts` 的 `centroidOffset` 同口径。 */
      centroidOffset,
      /** 平移后包围盒（米）。 */
      bounds,
      width: bounds.maxX - bounds.minX,
      height: bounds.maxY - bounds.minY,
      pointCount: translatedOutline.length,
      holeCount: translatedHoles.length,
    },
    issue: null,
  }
}

/** 按形状分派原始轮廓。 */
function rawProfile(section, shape) {
  switch (shape) {
    case 'rect':
      return buildRect(section.params)
    case 'circle':
      return buildCircle(section.params)
    case 'ring':
      return buildRing(section.params)
    case 'box':
      return buildBox(section.params)
    case 'h':
      return buildH(section.params)
    case 'tee':
      return buildTee(section.params)
    case 'channel':
      return buildChannel(section.params)
    case 'angle':
      return buildAngle(section.params)
    case 'zed':
      return buildZed(section.params)
    case 'polygon':
      return buildPolygon(section)
    case 'composite':
      return {
        error: {
          code: 'unsupported-shape',
          shape,
          detail: t('struct.auto.4b7dcb6ea4'),
        },
      }
    default:
      return {
        error: { code: 'unsupported-shape', shape, detail: t('struct.auto.d149c852d1') },
      }
  }
}

/**
 * 清空截面轮廓缓存（P339）。
 *
 * 正常编辑会换掉整份文档快照（新对象、新参数 → 新 key），缓存自然命中新值。
 * 但宿主 / AI 改写时若**原地修改**了同一个截面对象，`profileBySection` 的
 * WeakMap 会一直返回旧轮廓。文档变更时显式清一次，保证实体模式不会画出
 * 旧截面；代价只是下一帧按截面重新算一次点列（唯一截面数量远小于构件数）。
 */
export function clearSectionProfileCaches() {
  profileCache.clear()
  // WeakMap 不能 clear；把"按对象身份"的命中表换成新的即可（模块级变量）。
  // eslint-disable-next-line no-global-assign
  profileBySection = new WeakMap()
}

/**
 * 文档截面 → 二维轮廓。
 *
 * 面对坏文档**不抛异常**：缺字段 / NaN / 自相矛盾尺寸 / 未知形状一律返回
 * `issue`，由视口降级显示并在画布角提示——只读打开一份坏文档时，用户要看的是
 * “哪里画不出来”，而不是一个崩掉的画布。
 *
 * @param {unknown} section `FrameSectionDef`（形状 + params / outline）
 * @returns {{profile: object|null, issue: {code:string, shape:string|null, detail:string}|null}}
 */
export function buildSectionProfile(section) {
  if (!isRecord(section)) {
    return {
      profile: null,
      issue: { code: 'missing-section', shape: null, detail: t('struct.auto.c59ef54578') },
    }
  }
  section = legacySectionOf(section)
  const shape = typeof section.shape === 'string' ? section.shape : null
  if (shape === null) {
    return {
      profile: null,
      issue: {
        code: 'missing-shape',
        shape: null,
        detail: t('struct.auto.406cea9766'),
      },
    }
  }
  const byIdentity = profileBySection.get(section)
  if (byIdentity !== undefined) return byIdentity
  const key = sectionProfileKey(section)
  const cached = profileCache.get(key)
  if (cached !== undefined) {
    profileBySection.set(section, cached)
    return cached
  }
  const raw = rawProfile(section, shape)
  const result =
    raw.error !== undefined
      ? { profile: null, issue: raw.error }
      : finishProfile(shape, raw, key)
  if (profileCache.size >= PROFILE_CACHE_LIMIT) profileCache.clear()
  profileCache.set(key, result)
  profileBySection.set(section, result)
  return result
}

/**
 * 兜底矩形轮廓：拿不到文档截面几何时，视口仍按一个**有尺寸**的盒子画
 * （与 P290 之前的行为一致），而不是消失。
 *
 * 这是“降级显示”，不是“近似”——调用方必须同时拿到 `issue` 提示用户。
 *
 * @param {number} b 宽（米）
 * @param {number} h 高（米）
 * @returns {object|null} 尺寸非法时 `null`
 */
export function rectProfile(b, h) {
  const width = positive(b)
  const height = positive(h)
  if (width === undefined || height === undefined) return null
  const key = `rect-fallback|b:${width}|h:${height}`
  const cached = profileCache.get(key)
  if (cached !== undefined) return cached.profile
  const result = finishProfile(
    'rect',
    { outline: rectRing(width, height), holes: [] },
    key,
  )
  if (profileCache.size >= PROFILE_CACHE_LIMIT) profileCache.clear()
  profileCache.set(key, result)
  return result.profile
}

/**
 * 截面名义宽 / 高（米）：视口在“没有文档 / 只有截面名”时仍需要 b、h 来画
 * 荷载箭头与兜底盒子。与形状公式同一套尺寸键：
 *
 * | 形状 | b（u 向） | h（v 向） |
 * |---|---|---|
 * | rect / box / channel / zed | `params.b` | `params.h` |
 * | circle / ring | `params.d` | `params.d` |
 * | h | `max(params.b, params.bb)` | `params.h` |
 * | tee | `params.bf` | `params.h` |
 * | angle | `params.b` | `params.a` |
 * | polygon | outline 的 x 跨度 | outline 的 y 跨度 |
 *
 * @param {unknown} section
 * @returns {{b:number, h:number}|null}
 */
export function nominalSectionSize(section) {
  if (!isRecord(section)) return null
  section = legacySectionOf(section)
  const params = isRecord(section.params) ? section.params : {}
  const shape = typeof section.shape === 'string' ? section.shape : null
  const b = positive(params.b)
  const h = positive(params.h)
  switch (shape) {
    case 'rect':
    case 'box':
    case 'channel':
      return b !== undefined && h !== undefined ? { b, h } : null
    case 'zed': {
      // `params.b` 是**翼缘宽**（自腹板外表面量起）；上下翼缘反向伸出，
      // 截面总宽是 2b−tw，不是 b。荷载箭头贴表面、兜底盒子都得用总宽。
      const tw = positive(params.tw)
      if (b === undefined || h === undefined) return null
      return { b: tw === undefined ? b : 2 * b - tw, h }
    }
    case 'circle':
    case 'ring': {
      const d = positive(params.d)
      return d === undefined ? null : { b: d, h: d }
    }
    case 'h': {
      const bb = positive(params.bb) ?? b
      return b !== undefined && h !== undefined ? { b: Math.max(b, bb), h } : null
    }
    case 'tee': {
      const bf = positive(params.bf)
      return bf !== undefined && h !== undefined ? { b: bf, h } : null
    }
    case 'angle': {
      const a = positive(params.a)
      return b !== undefined && a !== undefined ? { b, h: a } : null
    }
    case 'polygon': {
      const outline = section.outline
      if (!Array.isArray(outline) || outline.length < 3) return null
      const bounds = ringsBounds([
        outline.filter(
          (point) =>
            Array.isArray(point) &&
            point.length === 2 &&
            typeof point[0] === 'number' &&
            typeof point[1] === 'number' &&
            Number.isFinite(point[0]) &&
            Number.isFinite(point[1]),
        ),
      ])
      if (bounds === null) return null
      const width = bounds.maxX - bounds.minX
      const height = bounds.maxY - bounds.minY
      return width > 0 && height > 0 ? { b: width, h: height } : null
    }
    default:
      // 未知形状 / 显式 properties：只有同时给了 b、h 才当作尺寸（旧行为）。
      return b !== undefined && h !== undefined ? { b, h } : null
  }
}

/** 从截面表里按 id 取定义（非正整数 id 不匹配）。 */
function sectionById(sections, id) {
  if (!Array.isArray(sections)) return undefined
  const key = typeof id === 'string' && id !== '' ? id : Number.isInteger(id) && id > 0 ? String(id) : undefined
  if (key === undefined) return undefined
  return sections.find(
    (section) => section !== null && typeof section === 'object' && String(section.id) === key,
  )
}

/** 同形状、同参数键的两截面做尺寸线性插值；条件不满足返回 `null`。 */
function interpolateSection(a, b, localT) {
  if (!isRecord(a) || !isRecord(b)) return null
  if (a.shape !== b.shape) return null
  // 组合 / 多边形的构成不在 params（在 parts / outline），插 params 只会得到一个
  // “有形状名、没构成”的空壳；显式 properties 是权威值，也不按尺寸插值。
  if (a.shape === 'composite' || a.shape === 'polygon') return null
  if (a.properties !== undefined || b.properties !== undefined) return null
  if (!isRecord(a.params) || !isRecord(b.params)) return null
  const keysA = Object.keys(a.params).sort()
  const keysB = Object.keys(b.params).sort()
  if (keysA.length !== keysB.length || keysA.some((key, index) => key !== keysB[index])) {
    return null
  }
  const params = {}
  for (const key of keysA) {
    const start = finite(a.params[key])
    const end = finite(b.params[key])
    if (start === undefined || end === undefined) return null
    params[key] = start + (end - start) * localT
  }
  return {
    ...a,
    name: `${String(a.name ?? '')} → ${String(b.name ?? '')}`,
    params,
  }
}

/**
 * 变截面构件在归一化位置 `at`（0=i、1=j）处的截面。
 *
 * 规则与派生 **`planTaperedMember` 同一口径**：
 *  - `stepped`：取 `at` 所在区间的**下侧桩号**截面；
 *  - `linear`：两端同形状且 params 键一致时按尺寸线性插值；否则退回下侧
 *    桩号截面（派生在这种情况下改为插值特性，形状无法可靠还原——视口按
 *    阶梯近似并在画布上说明）；组合 / 多边形不插值。
 *
 * 返回的 `section` 可能带“a → b”的合成名称，只用于显示，不回写文档。
 *
 * @param {unknown} taper `MemberTaper`（`{kind, stations}`）
 * @param {readonly object[]} [sections] 文档 `frameSections`
 * @param {number} at 归一化位置（越界夹到 [0,1]）
 * @returns {object|null} 找不到桩号 / 截面时 `null`
 */
export function taperSectionAt(taper, sections, at) {
  if (!isRecord(taper) || !Array.isArray(taper.stations) || taper.stations.length < 2) {
    return null
  }
  const stations = taper.stations.filter(
    (station) =>
      isRecord(station) &&
      typeof station.at === 'number' &&
      Number.isFinite(station.at) &&
      ((typeof station.sectionId === 'number' && Number.isInteger(station.sectionId)) ||
        (typeof station.sectionId === 'string' && station.sectionId !== '')),
  )
  if (stations.length < 2) return null
  const t = Number.isFinite(at) ? Math.min(1, Math.max(0, at)) : 0
  let lower = stations[0]
  let upper = stations[stations.length - 1]
  for (let index = 0; index + 1 < stations.length; index += 1) {
    const start = stations[index]
    const end = stations[index + 1]
    if (t >= start.at && t <= end.at) {
      lower = start
      upper = end
      break
    }
  }
  const a = sectionById(sections, lower.sectionId)
  const b = sectionById(sections, upper.sectionId)
  if (a === undefined || b === undefined) return null
  if (taper.kind !== 'linear') return legacySectionOf(a)
  const span = upper.at - lower.at
  const localT = span > 0 ? (t - lower.at) / span : 0
  return interpolateSection(legacySectionOf(a), legacySectionOf(b), localT) ?? legacySectionOf(a)
}
