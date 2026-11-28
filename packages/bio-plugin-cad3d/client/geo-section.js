/**
 * 剖切平面（M7）**纯函数层**：由工作平面（CPlane）推导演示用的剖切状态。
 *
 * 分工与边界：
 *  - 这里只做数学，不 import three、不碰 DOM；`geo-viewport.js` 把
 *    `{normal, constant}` 转成 `THREE.Plane`，命令层负责对话框与状态栏。
 *  - 剖切面**始终来自当前工作平面**：原点 = 平面原点沿未翻转法向平移 offset，
 *    法向沿用平面法向（flip 时取反）。这样用户在 Front/Right 下剖切时，切口
 *    与世界坐标轴无关，切的是“当前工作平面那一刀”。
 *  - `constant` 是 three.js `THREE.Plane` 的口径：`distance = normal·point + constant`，
 *    负侧被裁掉。翻转只改法向（同时重算 constant），**不移动平面**。
 *  - 对畸形输入（null / NaN / 零长法向）返回缺省状态，不抛异常：这些函数会被
 *    对话框、状态栏与调试钩子高频调用。
 *
 * 坐标系与 `geo-cplane.js` 一致：Z 向上、右手系。
 */

import { normalizeCPlane } from './geo-cplane.js'

/**
 * 对话框允许的 offset 硬范围（米）。需求按 ±50 m 界定，不随文档大小变化；
 * `sectionOffsetLimits` 只是“切得到模型”的参考范围，不改变这个输入范围。
 */
export const SECTION_OFFSET_LIMIT = 50

/** -0 归一成 0，避免状态栏/断言里出现 `-0`。 */
function cleanNumber(value) {
  return Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : value
}

function readVec(value) {
  if (Array.isArray(value)) {
    if (value.length < 3) return null
    const [x, y, z] = value
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    return [x, y, z]
  }
  if (value !== null && typeof value === 'object') {
    const { x, y, z } = value
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    return [x, y, z]
  }
  return null
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/**
 * 缺省剖切状态：关闭、法向 +Z、原点在原点、offset 0。
 *
 * 关闭时仍保留 origin/normal/offset/flipped，用户再次打开对话框时能接着上次
 * 的参数改，而不是每次都回到 0。
 *
 * @returns {{enabled:boolean, origin:[number,number,number], normal:[number,number,number], constant:number, offset:number, flipped:boolean}}
 */
export function createSectionState() {
  return {
    enabled: false,
    origin: [0, 0, 0],
    normal: [0, 0, 1],
    constant: 0,
    offset: 0,
    flipped: false,
  }
}

/**
 * 由工作平面 + offset + flip 构造剖切面。
 *
 * offset 沿**未翻转**的平面法向平移：翻转只改变保留哪一侧，不改变切口位置。
 * `normal` 始终单位化；`constant = -(normal · origin)`，与 three.js 的
 * `Plane` 一致（负侧被裁掉）。
 *
 * @param {unknown} cplane 工作平面（缺省/畸形时按 World XY 处理）
 * @param {unknown} offset 沿法向的偏移（米，非有限值按 0 处理）
 * @param {unknown} flipped 是否翻转保留侧
 * @returns {{enabled:true, origin:[number,number,number], normal:[number,number,number], constant:number, offset:number, flipped:boolean}}
 */
export function sectionPlaneFromCPlane(cplane, offset, flipped) {
  const plane = normalizeCPlane(cplane)
  const safeOffset = Number.isFinite(offset) ? offset : 0
  const baseNormal = plane.normal
  const origin = [
    cleanNumber(plane.origin[0] + baseNormal[0] * safeOffset),
    cleanNumber(plane.origin[1] + baseNormal[1] * safeOffset),
    cleanNumber(plane.origin[2] + baseNormal[2] * safeOffset),
  ]
  const isFlipped = flipped === true
  const normal = isFlipped
    ? [cleanNumber(-baseNormal[0]), cleanNumber(-baseNormal[1]), cleanNumber(-baseNormal[2])]
    : [cleanNumber(baseNormal[0]), cleanNumber(baseNormal[1]), cleanNumber(baseNormal[2])]
  return {
    enabled: true,
    origin,
    normal,
    constant: cleanNumber(-dot(normal, origin)),
    offset: cleanNumber(safeOffset),
    flipped: isFlipped,
  }
}

/**
 * 模型包围盒给出的“有效 offset 参考范围”。
 *
 * offset 是相对工作平面原点的位移；把包围盒半对角线当作模型尺度，超过它的
 * 偏移整刀都切在模型之外（画面全空或全保留），所以用它做对话框提示与剖切面
 * 可视化的尺寸参考。结果截到 ±{@link SECTION_OFFSET_LIMIT} m，空/畸形包围盒
 * 直接给满量程——**不**把“没有模型”说成“只能切 0”。
 *
 * 注意：这是 UI 参考范围，不改变对话框的 −50..50 m 校验口径。
 *
 * @param {{min?:unknown, max?:unknown}|null|undefined} bounds
 * @returns {{min:number, max:number}}
 */
export function sectionOffsetLimits(bounds) {
  const full = { min: -SECTION_OFFSET_LIMIT, max: SECTION_OFFSET_LIMIT }
  if (bounds === null || typeof bounds !== 'object') return full
  const min = readVec(bounds.min)
  const max = readVec(bounds.max)
  if (min === null || max === null) return full
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]]
  if (size.some((value) => !Number.isFinite(value) || value < 0)) return full
  const diagonal = Math.hypot(size[0], size[1], size[2])
  if (!Number.isFinite(diagonal)) return full
  // 半对角线：中心在包围盒中心的模型沿任一方向最远约这么远。下限 0.5 m 让
  // 退化到点的模型仍有一个可操作的窄范围，而不是 min=max=0。
  const limit = Math.min(SECTION_OFFSET_LIMIT, Math.max(0.5, diagonal / 2))
  const rounded = Number(limit.toFixed(3))
  return { min: cleanNumber(-rounded), max: cleanNumber(rounded) }
}

/**
 * 状态栏文案：「剖切：关」/「剖切：开（0.50 m）」。
 *
 * 只报 enabled 与 offset；法向/翻转属于对话框内容，状态栏保持一行可读。
 *
 * @param {unknown} state
 * @returns {string}
 */
export function formatSectionState(state) {
  if (state === null || typeof state !== 'object' || state.enabled !== true) return '剖切：关'
  const offset = Number.isFinite(state.offset) ? state.offset : 0
  return `剖切：开（${offset.toFixed(2)} m）`
}
