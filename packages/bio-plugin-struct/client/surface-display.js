/**
 * 面（板 / 墙 / 壳）的**独立显示模式**与"变形后的填充面"纯函数。
 *
 * 为什么面要有自己的模式：用户裁决（P157）——框架与面是两类对象，
 * "框架画点线还是实体"和"面画线框、填充还是隐藏"回答的是不同问题。
 * 一个 `displayMode` 同时控制两者会出现"想看实体框架、又只想看板轮廓"
 * 这种无法表达的诉求。所以面模式独立成 `surfaceDisplayMode`，**默认
 * `wire`** 以保持 P156 之前的外观（面只有轮廓线）。
 *
 * 本模块不 import three：视口把 {@link surfaceMeshData} 的结果包成
 * `BufferGeometry`；Node 单测可以直接钉住顶点位置 / 顶点色（尤其是
 * "变形面与框架用同一份 range / mode 着色"这一条）。
 */
import { vertexColorsForValues } from './deformation-contour.js'

/** 允许的面显示模式；顺序即视图菜单里的顺序（线框在前 = 默认）。 */
export const SURFACE_DISPLAY_MODES = Object.freeze(['wire', 'filled', 'hidden'])

/** 默认面显示模式：线框，与 P157 之前的外观一致。 */
export const DEFAULT_SURFACE_DISPLAY_MODE = 'wire'

/** `value` 是否是合法面显示模式。 */
export function isSurfaceDisplayMode(value) {
  return value === 'wire' || value === 'filled' || value === 'hidden'
}

/**
 * 面模式 → 构建路径。非法值一律按默认 `wire` 处理（宁可画轻的轮廓，
 * 也不要因为一条坏偏好凭空建出实体面或让面消失）。
 *
 * @param {unknown} mode
 * @returns {'wire'|'filled'|'hidden'}
 */
export function surfaceDisplayPath(mode) {
  return mode === 'filled' || mode === 'hidden' ? mode : 'wire'
}

/** 有限三元组 → 新数组；坏值返回 `null`（不把 NaN 写进 GPU 缓冲）。 */
function vec3Of(value) {
  if (!Array.isArray(value) || value.length < 3) return null
  const [x, y, z] = value
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
  return [x, y, z]
}

/** 退化范围 / 无结果时的填充色（线性 RGB，与 `palette.deformed` 的橙色同源）。 */
export const DEFORMED_SURFACE_FALLBACK_COLOR = Object.freeze([1, 0.7058823529, 0.3294117647])

/**
 * 变形后的填充面数据：3 或 4 个**位移后**角点 + 每个角点各自的云图值。
 *
 * 与框架同源的两条硬约束：
 *  - 顶点位置 = 角点位移 × 放大倍数（调用方已算好，这里不重复 scale）；
 *  - 顶点色 = `vertexColorsForValues(values, range, { mode })`——和框架变形线
 *    用的是同一个纯函数、同一份 `range` / `mode`，所以"同一工况下面与框架
 *    颜色含义一致"是被单元测试钉住的，而不是靠视觉近似。
 *
 * `range` 为 `null`（无可用数值 / 全 0 但调用方决定不画色阶）时退回纯橙
 * 填充，和线框模式"没有云图值就画整条橙线"的约定一致：不拿默认色冒充
 * 数值映射。
 *
 * 角点数只认 3 / 4：四边形拆两个三角形，三角形本身一个。超过 4 的角点
 * （当前数据层没有）直接判无效，避免"假装支持"。
 *
 * @param {readonly number[][]} points 变形后的角点（米，3 或 4 个）
 * @param {readonly number[]|null|undefined} values 每个角点的云图值（与 points 等长）
 * @param {{min?:number,max?:number,degenerate?:boolean,mode?:string}|null} range 云图范围
 * @param {{mode?:string, fallbackColor?:readonly number[]}} [options]
 * @returns {{positions:Float32Array, colors:Float32Array, indices:Uint32Array, count:number}|null}
 *   非法输入（不是 3/4 个有限角点、值数量不匹配）返回 `null`
 */
export function surfaceMeshData(points, values, range, options = {}) {
  const corners = Array.isArray(points) ? points : []
  const count = corners.length
  if (count !== 3 && count !== 4) return null
  const vertices = []
  for (let index = 0; index < count; index += 1) {
    const vertex = vec3Of(corners[index])
    if (vertex === null) return null
    vertices.push(vertex)
  }

  const settings = options !== null && typeof options === 'object' ? options : {}
  const hasRange = range !== null && typeof range === 'object'
  let colors
  if (hasRange) {
    const list = Array.isArray(values) ? values.slice(0, count) : []
    // 角点值与角点数量不等：宁可不画这张面，也不能把别的结点的值张冠李戴。
    if (list.length !== count) return null
    colors = vertexColorsForValues(list, range, { mode: settings.mode })
  } else {
    const fallback =
      Array.isArray(settings.fallbackColor) && settings.fallbackColor.length >= 3
        ? settings.fallbackColor
        : DEFORMED_SURFACE_FALLBACK_COLOR
    colors = new Float32Array(count * 3)
    for (let index = 0; index < count; index += 1) {
      colors[index * 3] = fallback[0]
      colors[index * 3 + 1] = fallback[1]
      colors[index * 3 + 2] = fallback[2]
    }
  }

  const positions = new Float32Array(count * 3)
  for (let index = 0; index < count; index += 1) {
    positions[index * 3] = vertices[index][0]
    positions[index * 3 + 1] = vertices[index][1]
    positions[index * 3 + 2] = vertices[index][2]
  }
  const indices =
    count === 4
      ? new Uint32Array([0, 1, 2, 0, 2, 3])
      : new Uint32Array([0, 1, 2])
  return { positions, colors, indices, count }
}
