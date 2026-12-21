/**
 * 线框（点线）显示模式的**纯几何构造**：不 import three、也不碰 DOM。
 *
 * 与 `geometry.js` 同一分层理由：视口要画的东西先算成 `Float32Array`，
 * Node 测试才能在无 WebGL 的环境里钉住"顶点数、颜色、轮廓闭合、拾取阈值"
 * 这些**决策点**；真机外观仍然只能靠截图验收。
 *
 * ## 为什么不是"每根构件一个 Mesh"
 *
 * 用户裁决默认视图是点和线。每根构件建一个实体 `Mesh` 会带来
 * 10 万次 draw call 与 10 万份几何——10 万构件的模型根本打不开。所以线框
 * 模式的构件是**一个** `LineSegments`（每根 2 个顶点）、节点是**一个**
 * `Points`、板是**一个带索引的** `LineSegments`（每块 4 个顶点，闭合靠
 * 索引而不是重复顶点）。本文件只产出数组，批次对象由 `scene.js` 装配。
 *
 * ## 数组布局（与 three 的 BufferAttribute 一一对应）
 *
 * ```
 * 构件 positions / colors: [x0,y0,z0, x1,y1,z1, x2,...]  第 i 根的顶点 = 2i、2i+1
 * 节点 positions / colors: [x,y,z, ...]                   每个节点一个顶点
 * 板   positions: 每块 4 个顶点（角点数）；
 *      indices: 每块四对 (i, i+1 mod 4)，末段回到第 0 点
 * ```
 *
 * ## 颜色是**线性**空间
 *
 * three 的顶点色按工作色彩空间（线性）解释。这里的常量是下方注释里那些
 * sRGB 十六进制经 sRGB→线性换算后的值，写死成数字是为了不把 three 拖进
 * 纯函数层（`geometry.js` 的 `colorScale` 也返回线性值）。
 *
 * ## 面对畸形输入不抛异常
 *
 * 缺字段、`null`、`NaN` 坐标、零长构件一律跳过并计入 `skipped`：视口不能
 * 因为一条坏构件整屏白掉（与 `geometry.js` 的契约一致）。
 */
import { colorScale, distance, isVec3 } from './geometry.js'
import { resultColorColor } from './result-color.js'
import {
  perpendicularUnit,
  rotationArcPoint,
  rotationArcTangent,
  supportDofSymbols,
} from './support-symbols.js'

/** 节点屏幕尺寸（CSS px，`sizeAttenuation: false` 时与距离无关）。 */
export const WIRE_NODE_PIXELS = 5
/** 选中节点的屏幕尺寸（更大更亮，任务要求）。 */
export const WIRE_NODE_SELECTED_PIXELS = 9
/** 拾取阈值：线段约 6px，节点略大（节点是 5px 的小点，半径两侧都要容差）。 */
export const WIRE_LINE_PICK_PIXELS = 6
export const WIRE_NODE_PICK_PIXELS = 9

/**
 * 线框配色（线性 RGB 0..1）。
 *
 * 通用层按**几何维度**配色（ADR-0028）：一维构件（frame）一色、面
 * （surface）一色。选中一律青色（与实体模式的 `palette.selected` 同一色相），
 * 未激活压到近黑。梁 / 柱分色属于多高层特化，通用视口不再区分。
 *
 * sRGB 对照：frame #8fb8d8、selected #4cc2ff、
 * inactive #2c3947、plate #6f93b5、node #9fc8e8、support #8a97a3。
 */
export const WIRE_STYLE = Object.freeze({
  frame: Object.freeze([0.275, 0.479, 0.687]),
  selected: Object.freeze([0.072, 0.54, 1]),
  inactive: Object.freeze([0.025, 0.041, 0.063]),
  plate: Object.freeze([0.159, 0.292, 0.462]),
  plateSelected: Object.freeze([0.072, 0.54, 1]),
  /** 只导荷面（behavior='none'）的轮廓色：中性灰，区别于壳/板的蓝色。 */
  loadOnly: Object.freeze([0.254, 0.279, 0.305]),
  node: Object.freeze([0.347, 0.578, 0.807]),
  nodeSelected: Object.freeze([0.2, 0.72, 1]),
  support: Object.freeze([0.254, 0.31, 0.366]),
  // 逐自由度符号的轴色：与实体模式 `palette.axisX/Y/Z` 同一工程约定
  // （x 红 / y 绿 / z 蓝），线框与实体对同一自由度是同一个颜色。
  axisX: Object.freeze([1, 0.353, 0.353]),
  axisY: Object.freeze([0.302, 0.824, 0.353]),
  axisZ: Object.freeze([0.353, 0.608, 1]),
  spring: Object.freeze([0.478, 0.545, 0.608]),
})

/** 构件是否可作为一个线段画出（与 `buildMemberMesh` 的零长判据一致）。 */
function isWireSegment(member) {
  if (member === null || typeof member !== 'object') return false
  if (!isVec3(member.from) || !isVec3(member.to)) return false
  return distance(member.from, member.to) > 1e-6
}

/** 有限数字 id；缺失/NaN 统一成 -1（拾取时据此返回 null）。 */
function idOf(value) {
  return Number.isFinite(value) ? value : -1
}

/** 任意可迭代 id 集合 → `Set<number>`；畸形输入得到空集合。 */
function toIdSet(value) {
  if (value instanceof Set) return value
  const set = new Set()
  if (value !== null && value !== undefined && typeof value === 'object' && Symbol.iterator in value) {
    for (const item of value) {
      const id = Number(item)
      if (Number.isFinite(id)) set.add(id)
    }
  }
  return set
}

/**
 * 遍历"能画出来"的构件，顺序与几何数组完全一致。
 *
 * 三个导出函数（`wireMemberGeometry` / `writeWireMemberColors`）共用它，
 * 保证"就地改色"写到的顶点就是几何里那根构件的顶点——两份实现一旦分叉，
 * 选中高亮就会串到别的构件上。
 *
 * @param {readonly object[]} members
 * @param {(member: object, vertexIndex: number) => void} visit
 * @returns {number} 有效构件数
 */
function visitWireMembers(members, visit) {
  const list = Array.isArray(members) ? members : []
  let index = 0
  for (const member of list) {
    if (!isWireSegment(member)) continue
    visit(member, index)
    index += 1
  }
  return index
}

/** 颜色上下文：把 options 归一化一次，避免在每根构件上重复判断。 */
function memberColorContext(options) {
  const source = options !== null && typeof options === 'object' ? options : {}
  const cloud =
    source.cloud !== null && typeof source.cloud === 'object' && source.cloud.map instanceof Map
      ? source.cloud
      : null
  // 多选优先：给了 `selectedIds` 就不再认单个 `selectedId`，否则"单选旧值"
  // 会把一套多选里的第一根也漏高亮/多高亮（取决于两份数据谁旧）。
  const hasSet =
    source.selectedIds !== null &&
    source.selectedIds !== undefined &&
    typeof source.selectedIds === 'object' &&
    Symbol.iterator in source.selectedIds
  return {
    selected: hasSet ? toIdSet(source.selectedIds) : null,
    selectedId: Number.isFinite(source.selectedId) ? source.selectedId : null,
    inactive: toIdSet(source.inactiveIds),
    kindOf: typeof source.kindOf === 'function' ? source.kindOf : null,
    cloud,
    // 按组着色（P7.3）：构件 id → 线性 RGB。只在**原始模型**视图由视口传入；
    // 结果视图有自己的语义色阶，两者不叠加（见 group-color.js 文件头）。
    groupColors:
      source.groupColors !== null &&
      source.groupColors !== undefined &&
      typeof source.groupColors.get === 'function'
        ? source.groupColors
        : null,
  }
}

/** 该构件是否被选中（多选集合优先，单选 id 兼容）。 */
function isSelectedMember(id, context) {
  if (context.selected !== null) return context.selected.has(id)
  return context.selectedId !== null && id === context.selectedId
}

/** 构件颜色（线性 RGB）；云图有该构件的数据时优先于柱/梁分色。 */
function colorOfMember(member, context) {
  const id = idOf(member.id)
  if (context.inactive.has(id) || member.inactive === true) return WIRE_STYLE.inactive
  if (isSelectedMember(id, context)) return WIRE_STYLE.selected

  if (context.cloud !== null) {
    const value = context.cloud.map.get(id)
    // 单个数值 = 构件级标量；两端数值 = 沿构件长度渐变（接口先留好，
    // 当前 `/api/solve` 的 `memberUtilization` 只有构件级标量）。
    if (Array.isArray(value) && value.length >= 2) {
      const start = Number(value[0])
      const end = Number(value[1])
      if (Number.isFinite(start) && Number.isFinite(end)) {
        return {
          start: resultColorColor(start, context.cloud),
          end: resultColorColor(end, context.cloud),
        }
      }
    } else if (Number.isFinite(value)) {
      return resultColorColor(value, context.cloud)
    }
  }

  // 按组着色：优先级在云图之后、维度默认色之前——选中 / 未激活 / 云图仍然是
  // 更强的视觉信号（"我选中的那根"不能被组色盖掉）。
  if (context.groupColors !== null) {
    const groupColor = context.groupColors.get(id)
    if (Array.isArray(groupColor) && groupColor.length >= 3) return groupColor
  }

  const kind = context.kindOf === null ? member.kind : context.kindOf(member)
  return kind === 'surface' ? WIRE_STYLE.plate : WIRE_STYLE.frame
}

/** 把一根构件的两个顶点色写进数组；返回是否写入。 */
function writeMemberColor(target, vertexIndex, member, context) {
  const offset = vertexIndex * 6
  if (offset + 6 > target.length) return false
  const color = colorOfMember(member, context)
  if (Array.isArray(color.start) && Array.isArray(color.end)) {
    target[offset] = color.start[0]
    target[offset + 1] = color.start[1]
    target[offset + 2] = color.start[2]
    target[offset + 3] = color.end[0]
    target[offset + 4] = color.end[1]
    target[offset + 5] = color.end[2]
    return true
  }
  const [r, g, b] = color
  target[offset] = r
  target[offset + 1] = g
  target[offset + 2] = b
  target[offset + 3] = r
  target[offset + 4] = g
  target[offset + 5] = b
  return true
}

/**
 * 构件 → 线段顶点数组 + 顶点色数组（一个 `LineSegments` 的原料）。
 *
 * @param {readonly {
 *   id?:number, from:number[], to:number[], kind?:string, inactive?:boolean
 * }[]} members
 * @param {{
 *   selectedId?:number|null,
 *   inactiveIds?:Iterable<number>,
 *   kindOf?:(member:object) => string,
 *   cloud?:{map:Map<number, number|number[]>, min:number, max:number}|null,
 *   groupColors?:Map<number, number[]>|null,
 * }} [options]
 * @returns {{
 *   positions:Float32Array, colors:Float32Array, ids:Float64Array,
 *   count:number, skipped:number,
 * }} `count` = 有效线段数（顶点数 = 2 × count）；`ids[i]` 是第 i 段所属构件 id。
 */
export function wireMemberGeometry(members, options = {}) {
  const list = Array.isArray(members) ? members : []
  const context = memberColorContext(options)
  let count = 0
  visitWireMembers(list, () => {
    count += 1
  })

  const positions = new Float32Array(count * 6)
  const colors = new Float32Array(count * 6)
  const ids = new Float64Array(count)
  visitWireMembers(list, (member, vertexIndex) => {
    const offset = vertexIndex * 6
    const from = member.from
    const to = member.to
    positions[offset] = from[0]
    positions[offset + 1] = from[1]
    positions[offset + 2] = from[2]
    positions[offset + 3] = to[0]
    positions[offset + 4] = to[1]
    positions[offset + 5] = to[2]
    ids[vertexIndex] = idOf(member.id)
    writeMemberColor(colors, vertexIndex, member, context)
  })

  return { positions, colors, ids, count, skipped: list.length - count }
}

/**
 * 就地重写构件顶点色（**不重建几何**，选中高亮用）。
 *
 * 选中变化时只改 `BufferAttribute.array` 再置 `needsUpdate`：10 万构件也
 * 不会重新分配 GPU 缓冲，更不会重算位置。
 *
 * @param {Float32Array} target `geometry.attributes.color.array`
 * @param {readonly object[]} members 与建几何时**同一份**数组
 * @param {Parameters<typeof wireMemberGeometry>[1]} [options]
 * @returns {number} 写入的构件数
 */
export function writeWireMemberColors(target, members, options = {}) {
  if (!(target instanceof Float32Array)) return 0
  const context = memberColorContext(options)
  let written = 0
  visitWireMembers(members, (member, vertexIndex) => {
    if (writeMemberColor(target, vertexIndex, member, context)) written += 1
  })
  return written
}

/**
 * 节点 → `Points` 的顶点数组 + 顶点色。
 *
 * @param {readonly {id:number, coords:number[]}[]} nodes
 * @param {{selectedIds?:Iterable<number>}} [options] 选中构件两端的节点 id
 * @returns {{
 *   positions:Float32Array, colors:Float32Array, ids:Float64Array,
 *   count:number, skipped:number,
 * }} `ids[i]` 是第 i 个顶点的节点 id（拾取时用它找回节点）。
 */
export function wireNodeGeometry(nodes, options = {}) {
  const list = Array.isArray(nodes) ? nodes : []
  const source = options !== null && typeof options === 'object' ? options : {}
  const selected = toIdSet(source.selectedIds)
  const valid = []
  for (const node of list) {
    if (node === null || typeof node !== 'object') continue
    if (!isVec3(node.coords)) continue
    valid.push(node)
  }

  const positions = new Float32Array(valid.length * 3)
  const colors = new Float32Array(valid.length * 3)
  const ids = new Float64Array(valid.length)
  for (let index = 0; index < valid.length; index += 1) {
    const node = valid[index]
    const offset = index * 3
    positions[offset] = node.coords[0]
    positions[offset + 1] = node.coords[1]
    positions[offset + 2] = node.coords[2]
    const color = selected.has(idOf(node.id)) ? WIRE_STYLE.nodeSelected : WIRE_STYLE.node
    colors[offset] = color[0]
    colors[offset + 1] = color[1]
    colors[offset + 2] = color[2]
    ids[index] = idOf(node.id)
  }
  return { positions, colors, ids, count: valid.length, skipped: list.length - valid.length }
}

/** 板轮廓颜色上下文：把 options 归一化一次（与构件颜色同一优先级口径）。 */
function plateColorContext(options) {
  const source = options !== null && typeof options === 'object' ? options : {}
  const hasSet =
    source.selectedIds !== null &&
    source.selectedIds !== undefined &&
    typeof source.selectedIds === 'object' &&
    Symbol.iterator in source.selectedIds
  const selectedSet = hasSet ? toIdSet(source.selectedIds) : null
  const selectedId = Number.isFinite(source.selectedId) ? source.selectedId : null
  const inactive = toIdSet(source.inactiveIds)
  // 按组着色（P7.3）：面构件的轮廓色同样按组取色；只导荷面固定用灰色，
  // 优先级为 未激活 > 选中 > 只导荷灰 > 组色 > 维度默认色。
  const groupColors =
    source.groupColors !== null &&
    source.groupColors !== undefined &&
    typeof source.groupColors.get === 'function'
      ? source.groupColors
      : null
  return { selectedIds: selectedSet, selectedId, inactive, groupColors }
}

/** 单块板的轮廓色（与 `wirePlateOutlineGeometry` 建几何时的判断逐条一致）。 */
function colorOfPlate(id, plate, context) {
  const dim = plate.inactive === true || context.inactive.has(id)
  const selected =
    context.selectedIds !== null
      ? context.selectedIds.has(id)
      : context.selectedId !== null && id === context.selectedId
  const groupColor =
    !dim && !selected && context.groupColors !== null
      ? context.groupColors.get(id)
      : undefined
  return dim
    ? WIRE_STYLE.inactive
    : selected
      ? WIRE_STYLE.plateSelected
      : plate.loadOnly === true
        ? WIRE_STYLE.loadOnly
        : Array.isArray(groupColor) && groupColor.length >= 3
          ? groupColor
          : WIRE_STYLE.plate
}

/**
 * 遍历"能画出轮廓"的板，顺序与顶点数组完全一致。
 *
 * `wirePlateOutlineGeometry` 与 `writeWirePlateColors` 共用它，保证就地改色
 * 写入的顶点与建几何时的顶点一一对应；两块板之间 3/4 角点数可以混排，累计
 * 顶点数按每块实际角点数推进。
 *
 * @param {readonly object[]} plates
 * @param {ReturnType<typeof plateColorContext>} context
 * @param {(plate: {
 *   id:number, points:number[][], base:number, color:number[]
 * }) => void} visit
 * @returns {{plateCount:number, vertexCount:number, skipped:number}}
 */
function visitWirePlates(plates, context, visit) {
  const list = Array.isArray(plates) ? plates : []
  let plateCount = 0
  let vertexCount = 0
  let skipped = 0
  for (const plate of list) {
    const corners = Array.isArray(plate?.corners) ? plate.corners : null
    // 面构件 3 角点（三角面）/ 4 角点（四角面）：轮廓边数随角点数变化。
    if (corners === null || (corners.length !== 3 && corners.length !== 4)) {
      skipped += 1
      continue
    }
    if (!corners.every((point) => isVec3(point))) {
      skipped += 1
      continue
    }
    const id = idOf(plate.id)
    visit({
      id,
      points: corners,
      base: vertexCount,
      color: colorOfPlate(id, plate, context),
    })
    vertexCount += corners.length
    plateCount += 1
  }
  return { plateCount, vertexCount, skipped }
}

/**
 * 板/墙角点 → 闭合外轮廓（一个带索引的 `LineSegments`）。
 *
 * 用索引而不是 `LineLoop`：一块板一个 `LineLoop` 就是一次 draw call，
 * 1000 块板就是 1000 次；索引版把所有板装进一个对象，仍然只画线。
 * 每块板只放**角点数**个顶点（矩形 = 4），闭合边由索引补上。
 *
 * @param {readonly {id?:number, corners:number[][], inactive?:boolean}[]} plates
 * @param {{selectedId?:number|null, selectedIds?:Iterable<number>,
 *          inactiveIds?:Iterable<number>, groupColors?:Map<number, number[]>|null}} [options]
 * @returns {{
 *   positions:Float32Array, colors:Float32Array, indices:Uint32Array,
 *   segmentIds:Float64Array, plateCount:number, skipped:number,
 * }} `segmentIds[i]` 是第 i 段（每块板按角点数）所属板的成员 id。
 */
export function wirePlateOutlineGeometry(plates, options = {}) {
  const context = plateColorContext(options)

  const positions = []
  const colors = []
  const indices = []
  const segmentIds = []
  const stats = visitWirePlates(plates, context, ({ id, points, base, color }) => {
    for (const point of points) {
      positions.push(point[0], point[1], point[2])
      colors.push(color[0], color[1], color[2])
    }
    for (let index = 0; index < points.length; index += 1) {
      // 闭合：最后一段回到第 0 个角点。
      indices.push(base + index, base + ((index + 1) % points.length))
      segmentIds.push(id)
    }
  })

  return {
    positions: new Float32Array(positions),
    colors: new Float32Array(colors),
    indices: new Uint32Array(indices),
    segmentIds: new Float64Array(segmentIds),
    plateCount: stats.plateCount,
    skipped: stats.skipped,
  }
}

/**
 * 就地重写板轮廓的顶点色（**不重建几何**，选中高亮用）。
 *
 * 板轮廓批次是带索引的一个 `LineSegments`：每块板只占角点数个顶点，选中
 * 变化只改 `geometry.attributes.color.array` 再置 `needsUpdate`。7 万块板
 * 的模型不必在每次选择变化时重新分配 position/index/几何。
 *
 * 颜色口径与 `wirePlateOutlineGeometry` 完全一致（未激活 > 选中 > 只导荷灰 >
 * 组色 > 默认板色；`selectedIds` 优先于旧的 `selectedId`；3/4 角点混排）。
 *
 * @param {Float32Array} target `geometry.attributes.color.array`
 * @param {readonly object[]} plates 与建几何时**同一份**描述符数组
 * @param {Parameters<typeof wirePlateOutlineGeometry>[1]} [options]
 * @returns {number} 写入的板数（缺目标数组 / 目标容量不足时少写或不写）
 */
export function writeWirePlateColors(target, plates, options = {}) {
  if (!(target instanceof Float32Array)) return 0
  const context = plateColorContext(options)
  let written = 0
  visitWirePlates(plates, context, ({ points, base, color }) => {
    const first = base * 3
    const end = (base + points.length) * 3
    if (end > target.length) return
    for (let offset = first; offset < end; offset += 3) {
      target[offset] = color[0]
      target[offset + 1] = color[1]
      target[offset + 2] = color[2]
    }
    written += 1
  })
  return written
}

/**
 * 支座基座标记的几何尺度：节点下方一个小方块 + 两条斜腿（全是线）。
 *
 * 底座正方形边长 = `SUPPORT_SQUARE × unit`。塔高取半对角线（`half × √2`），
 * 使斜腿（底角 → 节点）与底面的夹角为 45°；用户 2026-12-21 裁决"四棱锥的高
 * 小一点，斜边与底面夹角 45°"。旧值 1.2u 会让四条棱看起来像瘦高锥。
 */
const SUPPORT_SQUARE = 0.5

/** 线框里逐自由度符号的轴色（与实体 `palette.axisX/Y/Z` 同色）。 */
export function wireSupportColor(colorKey) {
  return WIRE_STYLE[colorKey] ?? WIRE_STYLE.support
}

/**
 * 支座 → 极简线标记（一个 `LineSegments` 装全部支座）。
 *
 * 每处支座先画一个**小基座**（水平小方块 4 段 + 两条斜腿 2 段），再按
 * {@link supportDofSymbols} 的逐自由度符号补简化线：
 *  - 平动固定：一支直线 + 端部横挡（2 段），轴色；
 *  - 转动固定：一段弧线（约 20 段）+ 端部两小段箭头，轴色；
 *  - 弹簧自由度：一条锯齿（8 段），`WIRE_STYLE.spring`。
 *
 * 无约束自由度不画；掩码为 0 的弹簧支座只有基座 + 锯齿。没有 `support`
 * （或字段畸形）的记录仍然只有基座 6 段。
 *
 * @param {readonly {joint:number, support?:object, csys?:object}[]} restraints
 * @param {Map<number, number[]>} coordsByNodeId
 * @param {number} unit 符号尺度（米）
 * @returns {{positions:Float32Array, colors:Float32Array, count:number, skipped:number,
 *   symbols: {translation:number, rotation:number, spring:number}}}
 *   `count` = 线段数（顶点数 = 2 × count）。
 */
export function wireSupportGeometry(restraints, coordsByNodeId, unit) {
  const list = Array.isArray(restraints) ? restraints : []
  const getCoords =
    coordsByNodeId !== null && typeof coordsByNodeId?.get === 'function'
      ? (id) => coordsByNodeId.get(id)
      : () => undefined
  const scale = Number.isFinite(unit) && unit > 0 ? unit : 0.3
  const half = scale * SUPPORT_SQUARE * 0.5
  // 底面半对角线 = half × √2；45° 要求高 = 半对角线。
  const height = half * Math.SQRT2
  const baseColor = WIRE_STYLE.support

  const points = []
  const colors = []
  const symbolCounts = { translation: 0, rotation: 0, spring: 0 }
  let count = 0
  let skipped = 0
  for (const restraint of list) {
    // 身份是 joint id（派生结点编号 == joint id，ADR-0056/0057）。
    const coords = getCoords(restraint?.joint)
    if (!isVec3(coords)) {
      skipped += 1
      continue
    }
    const [x, y, z] = coords
    const base = z - height
    const corners = [
      [x - half, y - half, base],
      [x + half, y - half, base],
      [x + half, y + half, base],
      [x - half, y + half, base],
    ]
    const pushSegment = (a, b, color = baseColor) => {
      points.push(a[0], a[1], a[2], b[0], b[1], b[2])
      colors.push(color[0], color[1], color[2], color[0], color[1], color[2])
      count += 1
    }
    for (let index = 0; index < 4; index += 1) {
      pushSegment(corners[index], corners[(index + 1) % 4])
    }
    // 两条对角斜腿收向节点：远端支座的轮廓才看得出"撑在节点上"。
    pushSegment(corners[0], [x, y, z])
    pushSegment(corners[2], [x, y, z])

    const built = supportDofSymbols(restraint, coords, scale)
    for (const symbol of built.symbols) {
      symbolCounts[symbol.kind] += 1
      const color = wireSupportColor(symbol.colorKey)
      const origin = symbol.origin
      if (symbol.kind === 'translation') {
        const tip = [
          origin[0] + symbol.direction[0] * symbol.length,
          origin[1] + symbol.direction[1] * symbol.length,
          origin[2] + symbol.direction[2] * symbol.length,
        ]
        pushSegment(origin, tip, color)
        // 端部挡块：横跨箭头方向的一小段，读作"顶住约束面"。
        const side = perpendicularUnit(symbol.direction)
        const halfStop = 0.14 * scale
        pushSegment(
          [tip[0] - side[0] * halfStop, tip[1] - side[1] * halfStop, tip[2] - side[2] * halfStop],
          [tip[0] + side[0] * halfStop, tip[1] + side[1] * halfStop, tip[2] + side[2] * halfStop],
          color,
        )
        continue
      }
      if (symbol.kind === 'rotation') {
        const segments = 22
        let previous = rotationArcPoint(symbol, symbol.startAngle)
        for (let index = 1; index <= segments; index += 1) {
          const theta = symbol.startAngle + (symbol.arc * index) / segments
          const next = rotationArcPoint(symbol, theta)
          pushSegment(previous, next, color)
          previous = next
        }
        // 端部箭头：两小段，从弧终点回折出箭头形状。
        const end = symbol.head.position
        const tangent = rotationArcTangent(symbol, symbol.startAngle + symbol.arc)
        const side = perpendicularUnit(tangent)
        const headLength = 0.22 * scale
        for (const sign of [-1, 1]) {
          pushSegment(
            end,
            [
              end[0] - tangent[0] * headLength + side[0] * headLength * 0.5 * sign,
              end[1] - tangent[1] * headLength + side[1] * headLength * 0.5 * sign,
              end[2] - tangent[2] * headLength + side[2] * headLength * 0.5 * sign,
            ],
            color,
          )
        }
        continue
      }
      if (symbol.kind === 'spring') {
        const side = perpendicularUnit(symbol.direction)
        const segments = 8
        let previous = origin
        for (let index = 1; index <= segments; index += 1) {
          const t = index / segments
          const lateral = index === segments ? 0 : (index % 2 === 1 ? 1 : -1) * symbol.radius
          const next = [
            origin[0] + symbol.direction[0] * symbol.length * t + side[0] * lateral,
            origin[1] + symbol.direction[1] * symbol.length * t + side[1] * lateral,
            origin[2] + symbol.direction[2] * symbol.length * t + side[2] * lateral,
          ]
          pushSegment(previous, next, color)
          previous = next
        }
      }
    }
  }

  return {
    positions: new Float32Array(points),
    colors: new Float32Array(colors),
    count,
    skipped,
    symbols: symbolCounts,
  }
}

/**
 * 一串折线（每条 `[x,y,z]` 点的数组）→ `LineSegments` 的顶点数组。
 *
 * 变形图（Hermite 曲线）每根构件 24 段；逐根建 `Line` 是 10 万次 draw call，
 * 所以线框模式把全部曲线压进一个 `LineSegments`。
 *
 * @param {readonly (readonly number[])[][]} polylines
 * @returns {Float32Array} 每段 2 个顶点、共 6 个数
 */
export function polylineSegments(polylines) {
  const list = Array.isArray(polylines) ? polylines : []
  const output = []
  for (const polyline of list) {
    if (!Array.isArray(polyline) || polyline.length < 2) continue
    for (let index = 0; index < polyline.length - 1; index += 1) {
      const a = polyline[index]
      const b = polyline[index + 1]
      if (!isVec3(a) || !isVec3(b)) continue
      output.push(a[0], a[1], a[2], b[0], b[1], b[2])
    }
  }
  return new Float32Array(output)
}

/**
 * 扁平坐标数组（如 `internalForceFlag().curve`）→ 线段顶点数组。
 *
 * @param {readonly (Float32Array|number[])[]} curves 每条按 xyz 三连排列
 * @returns {Float32Array}
 */
export function curveSegments(curves) {
  const list = Array.isArray(curves) ? curves : []
  const output = []
  for (const curve of list) {
    if (curve === null || curve === undefined) continue
    const length = Number.isFinite(curve.length) ? curve.length : 0
    const points = Math.floor(length / 3)
    for (let index = 0; index < points - 1; index += 1) {
      const a = index * 3
      const b = (index + 1) * 3
      output.push(curve[a], curve[a + 1], curve[a + 2], curve[b], curve[b + 1], curve[b + 2])
    }
  }
  return new Float32Array(output)
}

/**
 * 透视投影像素 → 世界单位的比例：`2·d·tan(fov/2) / 视口高度`。
 *
 * 拾取阈值必须按屏幕像素折算，否则近处点不中、远处点一片：`Raycaster`
 * 的 `Line/Points.threshold` 是**世界长度**，与距离无关。
 *
 * @param {number} distance 相机到场景中心的距离（米）
 * @param {number} fovDeg 竖直视场角（度）
 * @param {number} viewportHeightPixels 视口高度（CSS px）
 * @returns {number} 1 px 对应的世界长度
 */
export function worldPerPixel(distance, fovDeg, viewportHeightPixels) {
  const d = Number.isFinite(distance) && distance > 0 ? distance : 0
  const fov = Math.min(179, Math.max(1, Number.isFinite(fovDeg) ? fovDeg : 45)) * (Math.PI / 180)
  const height =
    Number.isFinite(viewportHeightPixels) && viewportHeightPixels > 0 ? viewportHeightPixels : 1
  return (2 * d * Math.tan(fov / 2)) / height
}

/** `pixels` 个屏幕像素在 `distance` 处对应的世界长度。 */
export function pickThreshold(pixels, distance, fovDeg, viewportHeightPixels) {
  const size = Number.isFinite(pixels) && pixels > 0 ? pixels : 1
  return size * worldPerPixel(distance, fovDeg, viewportHeightPixels)
}

/**
 * 线框模式的拾取阈值（世界单位）。
 *
 * 节点阈值比线段大：节点是 5px 的圆点，点中它比点中一条线更难；而节点
 * 拾取**优先于**构件，阈值大一点才符合"点节点就选节点"的直觉。
 *
 * @param {{
 *   distance:number, fovDeg:number, viewportHeightPixels:number,
 *   linePixels?:number, nodePixels?:number
 * }} options
 * @returns {{line:number, node:number}}
 */
export function wirePickThresholds(options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {}
  const linePixels = Number.isFinite(source.linePixels) ? source.linePixels : WIRE_LINE_PICK_PIXELS
  const nodePixels = Number.isFinite(source.nodePixels) ? source.nodePixels : WIRE_NODE_PICK_PIXELS
  const line = pickThreshold(linePixels, source.distance, source.fovDeg, source.viewportHeightPixels)
  const node = pickThreshold(nodePixels, source.distance, source.fovDeg, source.viewportHeightPixels)
  return { line, node }
}
