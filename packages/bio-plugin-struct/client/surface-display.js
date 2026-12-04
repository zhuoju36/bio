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

/**
 * 允许的面显示模式；顺序即视图菜单里的顺序（线框在前 = 默认）。
 *
 * P14：`translucent` 插在 `wire` 与 `filled` 之间——它是"填充面但半透明"，
 * 让用户能同时看见板/墙背后的框架与构件，又保留面的三角形轮廓；线框（只看
 * 轮廓）与填充（不透明）都没有这个能力，所以单独成一档，而不是给填充加
 * 一个开关（模式必须互斥，勾选态才唯一）。
 */
export const SURFACE_DISPLAY_MODES = Object.freeze([
  'wire',
  'translucent',
  'filled',
  'solid',
  'hidden',
])

/** 默认面显示模式：线框，与 P157 之前的外观一致。 */
export const DEFAULT_SURFACE_DISPLAY_MODE = 'wire'

/**
 * 半透模式的面材质参数（视口 `palette.translucentPlate` 用它创建 three 材质，
 * 单元测试直接断言这份参数）。
 *
 * `depthWrite:false`：半透明三角形不写深度，后排面/框架才不会因为"先画的
 * 半透面写了深度"被挡掉；`DoubleSide` 与填充/实体一致（从下方看板也不能消失）。
 * 0.45 与变形图填充面的 0.55 接近但不相同：半透是**几何显示**，要能看见背后
 * 的框架线，但不能淡到像线框。
 */
export const TRANSLUCENT_SURFACE_MATERIAL = Object.freeze({
  transparent: true,
  opacity: 0.45,
  depthWrite: false,
  side: 'double',
})

/**
 * 面构件**背面**的亮度系数（0–1）。
 *
 * 用户裁决（2026-12-05）：板 / 墙 / 壳在三维视图里必须**双面可见**，但背面要
 * 压暗，否则从背面看和正面一模一样，用户分不清板的正反方向。
 *
 * 为什么用 shader 注入而不是"两个网格（FrontSide + BackSide）"：面在结构模型里
 * 可能几十上百块，拆两套网格会让 draw call 翻倍；`gl_FrontFacing` 在同一个
 * draw 里就能区分正反面，代价只是一行 GLSL。
 *
 * 0.62 是"能看出暗一档、但不至于像阴影"的取值：再低会把背面的材质色/应力云图
 * 压得看不清，再高则与正面难以区分。
 */
export const SURFACE_BACK_FACE_DIM = 0.62

/**
 * 背面压暗的 GLSL 片段（`MeshStandardMaterial` 的 `onBeforeCompile` 注入）。
 *
 * 为什么插在 `<opaque_fragment>` 之后：那时 `gl_FragColor` 已经是材质求值后的
 * 线性颜色，乘一个系数不会破坏光照/透明/顶点色（应力云图）的计算；放在
 * tonemapping 之前，背面与正面走同一条色彩管线。
 *
 * 纯字符串函数，Node 单测可以直接断言"包含 gl_FrontFacing 且系数正确"，
 * 不必加载 three。
 */
export function backFaceDimChunk(dim = SURFACE_BACK_FACE_DIM) {
  const value = Number.isFinite(dim) && dim > 0 && dim <= 1 ? dim : SURFACE_BACK_FACE_DIM
  return `if (!gl_FrontFacing) { gl_FragColor.rgb *= ${value.toFixed(3)}; }`
}

/** `value` 是否是合法面显示模式。 */
export function isSurfaceDisplayMode(value) {
  return (
    value === 'wire' ||
    value === 'translucent' ||
    value === 'filled' ||
    value === 'solid' ||
    value === 'hidden'
  )
}

/**
 * 面模式 → 构建路径。非法值一律按默认 `wire` 处理（宁可画轻的轮廓，
 * 也不要因为一条坏偏好凭空建出实体面或让面消失）。
 *
 * P339 用户裁决：`filled` 是**零厚度平面**（不显示板厚），`solid` 才按
 * 实际板厚挤出成棱柱。改之前 `filled` 也走 `plateSolid`（12 个三角形的
 * 棱柱），所以"填充"会莫名其妙显示厚度。
 *
 * @param {unknown} mode
 * @returns {'wire'|'translucent'|'filled'|'solid'|'hidden'}
 */
export function surfaceDisplayPath(mode) {
  return mode === 'translucent' || mode === 'filled' || mode === 'solid' || mode === 'hidden'
    ? mode
    : 'wire'
}

/** 正有限数的一半；其它值按 0。 */
function halfOf(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value / 2 : 0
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
 * @param {{mode?:string, fallbackColor?:readonly number[], thickness?:number}} [options]
 *   `thickness > 0`（面实体模式）时按板厚向两侧挤出成棱柱；缺省/0 = 单层平面。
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

  const thickness =
    typeof settings.thickness === 'number' && Number.isFinite(settings.thickness) && settings.thickness > 0
      ? settings.thickness
      : 0
  if (thickness > 0) {
    // 位移后的角点法向：四边形取对角线叉积，三角形取边叉积（与
    // `geometry.plateSolid` 同一口径）。退化时退回零厚度，不画 NaN。
    const edgeA = [
      vertices[(count === 4 ? 2 : 1)][0] - vertices[0][0],
      vertices[(count === 4 ? 2 : 1)][1] - vertices[0][1],
      vertices[(count === 4 ? 2 : 1)][2] - vertices[0][2],
    ]
    const edgeB = [
      vertices[count === 4 ? 3 : 2][0] - vertices[count === 4 ? 0 : 0][0],
      vertices[count === 4 ? 3 : 2][1] - vertices[count === 4 ? 0 : 0][1],
      vertices[count === 4 ? 3 : 2][2] - vertices[count === 4 ? 0 : 0][2],
    ]
    const normal = [
      edgeA[1] * edgeB[2] - edgeA[2] * edgeB[1],
      edgeA[2] * edgeB[0] - edgeA[0] * edgeB[2],
      edgeA[0] * edgeB[1] - edgeA[1] * edgeB[0],
    ]
    const length = Math.hypot(normal[0], normal[1], normal[2])
    if (length > 1e-12) {
      const half = halfOf(thickness)
      const offset = normal.map((value) => (value / length) * half)
      const positions = new Float32Array(count * 2 * 3)
      const extrudedColors = new Float32Array(count * 2 * 3)
      for (let index = 0; index < count; index += 1) {
        const point = vertices[index]
        const source = index * 3
        // 底层
        positions[source] = point[0] - offset[0]
        positions[source + 1] = point[1] - offset[1]
        positions[source + 2] = point[2] - offset[2]
        // 顶层
        const top = (index + count) * 3
        positions[top] = point[0] + offset[0]
        positions[top + 1] = point[1] + offset[1]
        positions[top + 2] = point[2] + offset[2]
        extrudedColors[source] = colors[source]
        extrudedColors[source + 1] = colors[source + 1]
        extrudedColors[source + 2] = colors[source + 2]
        extrudedColors[top] = colors[source]
        extrudedColors[top + 1] = colors[source + 1]
        extrudedColors[top + 2] = colors[source + 2]
      }
      const indexList = []
      // 底面（反向绕序）/ 顶面（正向绕序）
      for (let index = 1; index < count - 1; index += 1) {
        indexList.push(0, index + 1, index)
        indexList.push(count, count + index, count + index + 1)
      }
      // 侧面
      for (let index = 0; index < count; index += 1) {
        const next = (index + 1) % count
        indexList.push(index, next, count + next)
        indexList.push(index, count + next, count + index)
      }
      return {
        positions,
        colors: extrudedColors,
        indices: new Uint32Array(indexList),
        count,
      }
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
