/**
 * 截面形状的**轮廓几何**：把形状参数变成一组闭合轮廓，供对话框画 SVG 预览。
 *
 * 这是纯模块：不碰 DOM、不碰 three、不做力学计算。它**只**回答
 * "这个形状在截面平面里长什么样"，`A/Iu/Iv/J` 仍由
 * `@building-in-one/bio-struct-analysis` 的 `SectionShapeSpec.compute()` 唯一给出
 * （对话框的数值预览直接调它）。轮廓面积与 `compute().A` 的一致性由
 * `test/section-outline.test.js` 用注册表对拍，防止两份几何漂移成
 * "画的是 300×600、算的是 300×500"。
 *
 * ## 坐标约定（与 `section-shapes.ts` 文件头一致）
 *
 *  - `x` 沿 **b（宽）方向**、`y` 沿 **h（高）方向**，单位**米**；
 *  - `x → y` 逆时针（右手系）；
 *  - **形心在原点**：每个形状先按自身公式生成，再整体平移到面积形心；
 *  - 外围轮廓逆时针、空腔轮廓顺时针；调用方按 SVG `fill-rule="evenodd"`
 *    填充即可（方向对 evenodd 不重要，写成相反方向是为了让带符号面积相减
 *    也能直接得到净面积）。
 *
 * ## 近似口径（预览近似，不是精确几何）
 *
 *  - **圆用 64 边形**：半径方向的弓高约 `r·(π/64)²/2 ≈ 0.0012·r`，
 *    面积相对误差约 0.16%（< 0.5%）。它只用于画预览，**不**参与 `A` 的计算；
 *  - 薄壁形状忽略圆角；`polygon` 的壁厚 `t` 不影响轮廓（轮廓始终按点列画）；
 *  - `composite` 把每个分区的轮廓按 `offset`（分区**形心**相对参考点）摆放，
 *    再按**几何面积**求整体形心。`compute()` 的复合形心按模量比 `n` 加权，
 *    与这里的几何形心可能不同——预览没有材料表，不假装知道 `E`。
 *
 * ## 失败口径
 *
 * 参数非法（NaN / 负数 / 0 / 缺键）、空腔退化（内径或内净尺寸 ≤ 0）、
 * 轮廓自交到画不出来时**返回 `null`，不抛异常**——用户正在输入框里打字，
 * 中间态必须能安静地显示成"暂不预览"。`sectionOutlineReason()` 给出同一次
 * 判定的**稳定 ASCII 原因码**（如 `ring-inner-non-positive`、`composite-needs-2-parts`），
 * 只用于诊断与测试；界面占位文案由调用方 i18n，本模块不持有任何界面文案。
 */

import { partShapeParams } from './section-summary.js'

/** 圆周近似段数；选择理由见文件头"近似口径"。 */
const CIRCLE_SEGMENTS = 64

/** 判定退化几何的相对阈值。 */
const EPSILON = 1e-12

/** 正的有限数守卫。 */
function isPositiveNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/** 取必填正数参数；缺失/非正/非有限返回 undefined（调用方统一报 null）。 */
function positiveParam(params, key) {
  const value = params[key]
  return isPositiveNumber(value) ? value : undefined
}

/** 取可选正数参数：没给 = undefined；给了但非法 = null（与"没给"区分）。 */
function optionalParam(params, key) {
  const value = params[key]
  if (value === undefined) return undefined
  return isPositiveNumber(value) ? value : null
}

/**
 * 失败结果：`reason` 是稳定的 ASCII 原因码，可带 ASCII 细节（`键=值`）。
 *
 * **不放中文**：这个模块是纯几何层，界面文案（占位/提示）由调用方 i18n；
 * 原因码只服务诊断与测试，任何语言都能在没有 catalog 的 Node 测试里断言。
 */
function failure(reason, detail) {
  if (detail === undefined) return { ok: false, reason }
  const fields = Object.entries(detail)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(',')
  return { ok: false, reason: fields === '' ? reason : `${reason} (${fields})` }
}

function success(contours) {
  return { ok: true, contours }
}

/** 逆时针圆/多边形轮廓（首尾不重复；调用方按闭合处理）。 */
function circleContour(radius, clockwise = false) {
  const points = []
  const direction = clockwise ? -1 : 1
  for (let index = 0; index < CIRCLE_SEGMENTS; index++) {
    const angle = (direction * 2 * Math.PI * index) / CIRCLE_SEGMENTS
    points.push([radius * Math.cos(angle), radius * Math.sin(angle)])
  }
  return points
}

/** 以原点为中心的矩形轮廓；空腔用 `clockwise: true`。 */
function rectangleContour(width, height, clockwise = false) {
  const halfWidth = width / 2
  const halfHeight = height / 2
  const points = [
    [-halfWidth, -halfHeight],
    [halfWidth, -halfHeight],
    [halfWidth, halfHeight],
    [-halfWidth, halfHeight],
  ]
  return clockwise ? points.reverse() : points
}

/** 有符号面积（shoelace，正 = 逆时针）。 */
function signedArea(points) {
  let doubleArea = 0
  for (let index = 0; index < points.length; index++) {
    const point = points[index]
    const next = points[(index + 1) % points.length]
    doubleArea += point[0] * next[1] - next[0] * point[1]
  }
  return doubleArea / 2
}

/** 单条轮廓的有符号面积与形心（形心 = 一阶矩 / 面积）。 */
function contourCentroid(points) {
  let doubleArea = 0
  let sumX = 0
  let sumY = 0
  for (let index = 0; index < points.length; index++) {
    const point = points[index]
    const next = points[(index + 1) % points.length]
    const cross = point[0] * next[1] - next[0] * point[1]
    doubleArea += cross
    sumX += (point[0] + next[0]) * cross
    sumY += (point[1] + next[1]) * cross
  }
  const area = doubleArea / 2
  if (Math.abs(area) <= EPSILON) return { area: 0, x: 0, y: 0 }
  return { area, x: sumX / (6 * area), y: sumY / (6 * area) }
}

/** 一组轮廓的带符号面积、整体形心与包围盒；退化时返回 null。 */
function contoursStats(contours) {
  let area = 0
  let momentX = 0
  let momentY = 0
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const contour of contours) {
    if (!Array.isArray(contour) || contour.length < 3) return null
    for (const point of contour) {
      if (
        !Array.isArray(point) ||
        point.length !== 2 ||
        !Number.isFinite(point[0]) ||
        !Number.isFinite(point[1])
      ) {
        return null
      }
      minX = Math.min(minX, point[0])
      maxX = Math.max(maxX, point[0])
      minY = Math.min(minY, point[1])
      maxY = Math.max(maxY, point[1])
    }
    const centroid = contourCentroid(contour)
    area += centroid.area
    momentX += centroid.area * centroid.x
    momentY += centroid.area * centroid.y
  }
  if (!(area > EPSILON)) return null
  if (!(maxX > minX) || !(maxY > minY)) return null
  return {
    area,
    centroidX: momentX / area,
    centroidY: momentY / area,
    width: maxX - minX,
    height: maxY - minY,
  }
}

/** 把一组轮廓整体平移。 */
function translateContours(contours, dx, dy) {
  return contours.map((contour) => contour.map(([x, y]) => [x + dx, y + dy]))
}

/* ─────────────────────────── 各形状的原始轮廓 ─────────────────────────── */

function rectContours(params) {
  const b = positiveParam(params, 'b')
  const h = positiveParam(params, 'h')
  if (b === undefined || h === undefined) return failure('rect-params:b,h')
  return success([rectangleContour(b, h)])
}

function circleContours(params) {
  const d = positiveParam(params, 'd')
  if (d === undefined) return failure('circle-params:d')
  return success([circleContour(d / 2)])
}

function ringContours(params) {
  const d = positiveParam(params, 'd')
  const t = positiveParam(params, 't')
  if (d === undefined || t === undefined) return failure('ring-params:d,t')
  const innerDiameter = d - 2 * t
  if (innerDiameter <= 0) {
    return failure('ring-inner-non-positive', { innerDiameter })
  }
  return success([circleContour(d / 2), circleContour(innerDiameter / 2, true)])
}

function hContours(params) {
  const h = positiveParam(params, 'h')
  const b = positiveParam(params, 'b')
  const tw = positiveParam(params, 'tw')
  const tf = positiveParam(params, 'tf')
  if (h === undefined || b === undefined || tw === undefined || tf === undefined) {
    return failure('h-params:h,b,tw,tf')
  }
  const bb = optionalParam(params, 'bb')
  const tb = optionalParam(params, 'tb')
  if (bb === null || tb === null) return failure('h-params:bb,tb')
  const bottomWidth = bb ?? b
  const bottomThickness = tb ?? tf
  const webHeight = h - tf - bottomThickness
  if (webHeight <= 0) {
    return failure('h-web-non-positive', { webHeight })
  }
  if (b < tw || bottomWidth < tw) {
    return failure('h-flange-narrower-than-web')
  }
  // 逆时针：下翼缘 → 腹板右侧 → 上翼缘 → 腹板左侧（与 section-shapes.ts 的
  // y 自底边起算一致；形心平移在 finish 里统一做）。
  return success([
    [
      [-bottomWidth / 2, 0],
      [bottomWidth / 2, 0],
      [bottomWidth / 2, bottomThickness],
      [tw / 2, bottomThickness],
      [tw / 2, h - tf],
      [b / 2, h - tf],
      [b / 2, h],
      [-b / 2, h],
      [-b / 2, h - tf],
      [-tw / 2, h - tf],
      [-tw / 2, bottomThickness],
      [-bottomWidth / 2, bottomThickness],
    ],
  ])
}

function boxContours(params) {
  const b = positiveParam(params, 'b')
  const h = positiveParam(params, 'h')
  const t = positiveParam(params, 't')
  if (b === undefined || h === undefined || t === undefined) {
    return failure('box-params:b,h,t')
  }
  const innerWidth = b - 2 * t
  const innerHeight = h - 2 * t
  if (innerWidth <= 0 || innerHeight <= 0) {
    return failure('box-inner-non-positive', { innerWidth, innerHeight })
  }
  return success([
    rectangleContour(b, h),
    rectangleContour(innerWidth, innerHeight, true),
  ])
}

function teeContours(params) {
  const bf = positiveParam(params, 'bf')
  const tf = positiveParam(params, 'tf')
  const h = positiveParam(params, 'h')
  const tw = positiveParam(params, 'tw')
  if (bf === undefined || tf === undefined || h === undefined || tw === undefined) {
    return failure('tee-params:bf,tf,h,tw')
  }
  const webHeight = h - tf
  if (webHeight <= 0) return failure('tee-web-non-positive', { webHeight })
  if (bf < tw) return failure('tee-flange-narrower-than-web')
  return success([
    [
      [-tw / 2, 0],
      [tw / 2, 0],
      [tw / 2, webHeight],
      [bf / 2, webHeight],
      [bf / 2, h],
      [-bf / 2, h],
      [-bf / 2, webHeight],
      [-tw / 2, webHeight],
    ],
  ])
}

function channelContours(params) {
  const h = positiveParam(params, 'h')
  const b = positiveParam(params, 'b')
  const tw = positiveParam(params, 'tw')
  const tf = positiveParam(params, 'tf')
  if (h === undefined || b === undefined || tw === undefined || tf === undefined) {
    return failure('channel-params:h,b,tw,tf')
  }
  const webHeight = h - 2 * tf
  if (webHeight <= 0) return failure('channel-web-non-positive', { webHeight })
  if (b < tw) return failure('channel-flange-narrower-than-web')
  // 与 section-shapes.ts 的轮廓一致：腹板在左（x ∈ [0, tw]），翼缘向 +x 伸出。
  return success([
    [
      [0, 0],
      [b, 0],
      [b, tf],
      [tw, tf],
      [tw, h - tf],
      [b, h - tf],
      [b, h],
      [0, h],
    ],
  ])
}

function angleContours(params) {
  const a = positiveParam(params, 'a')
  const b = positiveParam(params, 'b')
  const t = positiveParam(params, 't')
  if (a === undefined || b === undefined || t === undefined) {
    return failure('angle-params:a,b,t')
  }
  if (a < t || b < t) return failure('angle-leg-smaller-than-thickness')
  return success([
    [
      [0, 0],
      [b, 0],
      [b, t],
      [t, t],
      [t, a],
      [0, a],
    ],
  ])
}

function zedContours(params) {
  const h = positiveParam(params, 'h')
  const b = positiveParam(params, 'b')
  const tw = positiveParam(params, 'tw')
  const tf = positiveParam(params, 'tf')
  if (h === undefined || b === undefined || tw === undefined || tf === undefined) {
    return failure('zed-params:h,b,tw,tf')
  }
  const webHeight = h - 2 * tf
  if (webHeight <= 0) return failure('zed-web-non-positive', { webHeight })
  if (b < tw) return failure('zed-flange-narrower-than-web')
  // 与 section-shapes.ts 一致：上翼缘向 +x、下翼缘向 −x，腹板居中。
  // 注意**包围盒宽 = 2b − tw**（b 是"自腹板外表面量起"的翼缘宽），不是 b。
  return success([
    [
      [tw / 2 - b, -h / 2],
      [tw / 2, -h / 2],
      [tw / 2, webHeight / 2],
      [b - tw / 2, webHeight / 2],
      [b - tw / 2, h / 2],
      [-tw / 2, h / 2],
      [-tw / 2, -webHeight / 2],
      [tw / 2 - b, -webHeight / 2],
    ],
  ])
}

function polygonContours(params, outline) {
  // `t` 不影响轮廓，但给了非法值时 `compute()` 会失败；预览同步返回 null，
  // 避免"画得出来、算不出来"的分裂状态。
  const thickness = optionalParam(params, 't')
  if (thickness === null) return failure('polygon-thickness-invalid')
  if (!Array.isArray(outline) || outline.length < 3) {
    return failure('polygon-needs-3-points')
  }
  const points = []
  for (const [index, point] of outline.entries()) {
    if (
      !Array.isArray(point) ||
      point.length !== 2 ||
      !Number.isFinite(point[0]) ||
      !Number.isFinite(point[1])
    ) {
      return failure('polygon-point-invalid', { index })
    }
    points.push([point[0], point[1]])
  }
  // 与 section-shapes.ts 的 polygonGeometry 一样先把方向统一成逆时针；
  // 重复的收尾点会让"面积"不受影响，但保留会让轮廓点数虚高，这里去掉。
  if (
    points.length > 3 &&
    points[0][0] === points[points.length - 1][0] &&
    points[0][1] === points[points.length - 1][1]
  ) {
    points.pop()
  }
  if (Math.abs(signedArea(points)) <= EPSILON) {
    return failure('polygon-zero-area')
  }
  if (signedArea(points) < 0) points.reverse()
  return success([points])
}

function compositeContours(params, parts) {
  if (!Array.isArray(parts) || parts.length < 2) {
    const actual = Array.isArray(parts) ? parts.length : parts
    return failure('composite-needs-2-parts', { actual })
  }
  const contours = []
  for (const [index, part] of parts.entries()) {
    const label = `part#${index + 1}`
    if (typeof part !== 'object' || part === null || Array.isArray(part)) {
      return failure('composite-part-invalid', { label })
    }
    if (part.shape === 'composite') {
      return failure('composite-nested', { label })
    }
    if (typeof part.params !== 'object' || part.params === null || Array.isArray(part.params)) {
      return failure('composite-part-params', { label })
    }
    const built = buildOutline(part.shape, part.params, part.outline)
    if (!built.ok) return failure('composite-part-outline', { label, partShape: part.shape, reason: built.reason })
    const offset = part.offset ?? [0, 0]
    if (
      !Array.isArray(offset) ||
      offset.length !== 2 ||
      !Number.isFinite(offset[0]) ||
      !Number.isFinite(offset[1])
    ) {
      return failure('composite-part-offset-invalid', { label })
    }
    contours.push(...translateContours(built.contours, offset[0], offset[1]))
  }
  return success(contours)
}

/* ─────────────────────────── 入口 ─────────────────────────── */

/**
 * 第三个位置的几何来源可以是裸点列/分区数组，也可以直接给 `SectionDef`
 * （它有 `outline` / `parts` 字段）。对话框与测试两种调用方式都自然。
 */
function geometryOf(shape, extra) {
  if (extra === null || typeof extra !== 'object' || Array.isArray(extra)) return extra
  if (shape === 'polygon') return extra.outline
  if (shape === 'composite') return extra.parts
  return extra
}

function buildOutline(shape, params, extra) {
  if (typeof shape !== 'string' || shape === '') {
    return failure('shape-not-string')
  }
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    return failure('params-not-object')
  }
  const geometry = geometryOf(shape, extra)
  switch (shape) {
    case 'rect':
      return rectContours(params)
    case 'circle':
      return circleContours(params)
    case 'ring':
      return ringContours(params)
    case 'h':
      return hContours(params)
    case 'box':
      return boxContours(params)
    case 'tee':
      return teeContours(params)
    case 'channel':
      return channelContours(params)
    case 'angle':
      return angleContours(params)
    case 'zed':
      return zedContours(params)
    case 'polygon':
      return polygonContours(params, geometry)
    case 'composite':
      return compositeContours(params, geometry)
    default:
      return failure('unknown-shape', { shape })
  }
}

/**
 * 算一个截面形状的轮廓。
 *
 * @param {string} shape 形状标识（`rect` / `circle` / … / `composite`）
 * @param {Record<string, number>} params 形状参数（米）
 * @param {readonly (readonly [number, number])[] | readonly object[] | object} [extra]
 *   第三个位置只服务"参数表之外几何"的两种形状：`polygon` 传轮廓点列
 *   （`SectionDef.outline`），`composite` 传分区（`SectionDef.parts`）。
 *   也可以直接传一个 `SectionDef`（有 `outline` / `parts` 字段），本函数按
 *   形状取对应字段——与 `SectionComputeContext` 的拆分口径一致。
 * @returns {{ contours: number[][][], width: number, height: number } | null}
 *   轮廓（米，形心在原点）与包围盒宽高；参数非法/缺必填/空腔退化时 `null`。
 */
export function sectionOutline(shape, params, extra) {
  const built = buildOutline(shape, params, extra)
  if (!built.ok) return null
  const stats = contoursStats(built.contours)
  if (stats === null) return null
  const contours = translateContours(built.contours, -stats.centroidX, -stats.centroidY)
  return { contours, width: stats.width, height: stats.height }
}

/**
 * 与 {@link sectionOutline} 同一次判定的**稳定原因码**；成功时为 `null`。
 *
 * 原因码是 ASCII（可带 `键=值` 细节），界面占位文案走调用方 i18n——
 * 这个模块不能持有界面文案，否则 Node 里的纯数值测试要连带 catalog。
 * 例如 `composite` 缺 `SectionDef.parts` 时返回 `composite-needs-2-parts`，
 * 告诉调用方缺的是分区而不是尺寸。
 */
export function sectionOutlineReason(shape, params, extra) {
  const built = buildOutline(shape, params, extra)
  if (!built.ok) return built.reason
  if (contoursStats(built.contours) === null) return 'outline-degenerate'
  return null
}

/* ───────────────────────── v8 截面 parts 轮廓 ───────────────────────── */

/**
 * 一个 v8 `part` 的轮廓（**局部坐标**，已把 shape 自身形心移到原点，再叠加
 * `part.offset`）。
 *
 * 形状公式与 {@link sectionOutline} 共用同一套 v7 形状函数；v8 的 part 只是把
 * 字段名固定下来（`rect.width` / `I.flangeWidth`…）。映射表在
 * `section-summary.js` 的 `partShapeParams`，本模块不另写一份字段知识。
 *
 * `rebar-layer` 没有对应的形状公式：按 `positions` 画钢筋圆（半径 = 直径/2）。
 * 坐标相对**钢筋重心**（与 partGeometry 的口径一致），再叠加 `offset`。
 *
 * @param {object} part v8 `SectionPart`
 * @returns {{contours:number[][][], width:number, height:number} | null}
 *   非法 / 形状未知 / 注册表缺公式时 `null`（不抛异常：用户正在输入中间态）。
 */
export function sectionPartOutline(part) {
  if (part === null || typeof part !== 'object') return null
  const offset = Array.isArray(part.offset) && part.offset.length === 2 ? part.offset : [0, 0]
  if (!Number.isFinite(offset[0]) || !Number.isFinite(offset[1])) return null
  if (part.shape === 'general') {
    // 通用截面没有可反推的轮廓；用等面积圆只作预览占位，A/I/J 的权威值
    // 仍来自 part 的显式特性。不能把这个圆当成真实几何去做规范验算。
    if (!isPositiveNumber(part.A)) return null
    const contours = translateContours(
      [circleContour(Math.sqrt(part.A / Math.PI))],
      offset[0],
      offset[1],
    )
    const stats = contoursStats(contours)
    if (stats === null) return null
    return { contours, width: stats.width, height: stats.height }
  }
  if (part.shape === 'rebar-layer') {
    if (!isPositiveNumber(part.barDiameter) || !Array.isArray(part.positions)) return null
    if (part.positions.length === 0) return null
    let sy = 0
    let sz = 0
    for (const position of part.positions) {
      if (!Array.isArray(position) || position.length !== 2) return null
      if (!Number.isFinite(position[0]) || !Number.isFinite(position[1])) return null
      sy += position[0]
      sz += position[1]
    }
    const yBar = sy / part.positions.length
    const zBar = sz / part.positions.length
    const contours = part.positions.map((position) =>
      circleContour(part.barDiameter / 2).map(([x, y]) => [
        x + position[0] - yBar + offset[0],
        y + position[1] - zBar + offset[1],
      ]),
    )
    const stats = contoursStats(contours)
    if (stats === null) return null
    return { contours, width: stats.width, height: stats.height }
  }
  const mapped = partShapeParams(part)
  if (mapped === undefined) return null
  const outline = sectionOutline(mapped.shape, mapped.params)
  if (outline === null) return null
  const contours = translateContours(outline.contours, offset[0], offset[1])
  const stats = contoursStats(contours)
  if (stats === null) return null
  return { contours, width: stats.width, height: stats.height }
}

/**
 * 一整条 v8 截面的轮廓（组合截面按 part 逐个画，含各自 `offset`）。
 *
 * 与 {@link sectionOutline} 一样，返回的轮廓已把**整体形心**移到原点；调用方
 * 直接塞进固定 viewBox 即可。任一部分几何不成立 → `null`（整体不预览）。
 *
 * @param {readonly object[]} parts
 * @returns {{contours:number[][][], width:number, height:number} | null}
 */
export function sectionPartsOutline(parts) {
  if (!Array.isArray(parts) || parts.length === 0) return null
  const contours = []
  for (const part of parts) {
    const outline = sectionPartOutline(part)
    if (outline === null) return null
    contours.push(...outline.contours)
  }
  const stats = contoursStats(contours)
  if (stats === null) return null
  return {
    contours: translateContours(contours, -stats.centroidX, -stats.centroidY),
    width: stats.width,
    height: stats.height,
  }
}
