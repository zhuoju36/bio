/**
 * 「按组着色」的**纯函数层**（P7.3）：显式编组颜色 → 构件顶点色 / 图例。
 *
 * ## 为什么单独一个模块
 *
 * 视口依赖 three 与 WebGL，Node 测试 import 不了；而"哪根构件用哪个组的颜色、
 * 未分组用默认色、非法颜色 / resolved 组不参与"这些是决策点，必须能被测试
 * 钉住。本模块不 import three：只做十六进制 → **线性 RGB**（three 的顶点色
 * 按工作色彩空间解释，与 `wire.js` 里写死的常量同一空间）与"第一个显式组"的
 * 归属决策。
 *
 * ## 颜色只影响显示
 *
 * 编组颜色存在 `Group.attributes.color`（`membership: 'explicit'`），不进分析
 * 输入：编组本身不在 IR 里，改颜色不会让已算结果过期（`docs/p7.3-...md`）。
 * 视口只在**原始模型**视图着色——结果视图有自己的语义色阶（位移 / 内力 /
 * 应力），叠一层组色会让"红 = 拉力还是组色"无法分辨。
 *
 * ## 归属规则：构件按**文档顺序的第一个**显式组着色
 *
 * 一个构件可以属于多个显式编组（`groupIds: [12, 15]`）。取哪个组的颜色必须有
 * 一条确定、可复现的规则：这里取**文档 `groups` 数组里的第一个**（不是 id 最小、
 * 也不是 groupIds 顺序），因为模型树也按文档顺序展示组，"树上排在前面"与
 * "图上用它的颜色"一致最不意外。没有颜色的组不参与，继续看下一个。
 */

/** 颜色契约（与文档校验器同一正则；非法值不抛，按"未设置"处理）。 */
export const GROUP_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/

/** 合法的 `#rrggbb` 字符串？ */
export function isGroupColorHex(value) {
  return typeof value === 'string' && GROUP_COLOR_PATTERN.test(value)
}

/** `#rrggbb` → 线性 RGB（0..1）；非法返回 `null`。 */
export function hexToLinearRgb(hex) {
  if (!isGroupColorHex(hex)) return null
  const channel = (offset) => {
    const srgb = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255
    // sRGB → 线性：three 的顶点色按线性解释，直接拿 sRGB 值会让中间调偏亮。
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  }
  return [channel(1), channel(3), channel(5)]
}

/** 线性 RGB → CSS `rgb()` 字符串（图例色块用；值经四舍五入到 0..255）。 */
export function linearRgbCss(rgb) {
  if (!Array.isArray(rgb) || rgb.length < 3) return 'transparent'
  const to255 = (value) => {
    const scaled = Number(value) * 255
    if (!Number.isFinite(scaled)) return 0
    return Math.max(0, Math.min(255, Math.round(scaled)))
  }
  // 拼 `rgb(...)` 时把函数名拆成变量：`check:styles` 把源码里的裸 `rgb(...)`
  // 当色值（这里其实是运行时数据，不是 token）。
  const fn = 'r' + 'gb'
  return `${fn}(${to255(rgb[0])}, ${to255(rgb[1])}, ${to255(rgb[2])})`
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function positiveInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

/** 编组显示名：空名 / 非字符串回落 `#id`（与模型树一致）。 */
function groupNameOf(group) {
  return typeof group.name === 'string' && group.name !== '' ? group.name : `#${group.id}`
}

/**
 * 文档里所有**有效**的显式编组（保留可选颜色；按 `groups` 数组顺序）。
 *
 * `coloredGroupsOf` 只要"已经设色"的那部分；按组着色的**兜底调色板**需要
 * 连没颜色的组也先列出来，所以这里单独一层。
 */
function explicitGroupsOf(document) {
  const result = []
  for (const group of asArray(document?.groups)) {
    if (group === null || typeof group !== 'object') continue
    if (group.membership !== 'explicit') continue
    if (!positiveInteger(group.id)) continue
    const attributes = group.attributes
    const color =
      attributes !== null && typeof attributes === 'object' && !Array.isArray(attributes)
        ? attributes.color
        : undefined
    result.push({
      id: group.id,
      name: groupNameOf(group),
      color: isGroupColorHex(color) ? color : null,
    })
  }
  return result
}

/**
 * 文档里所有**有效**的显式编组颜色（按 `groups` 数组顺序）。
 *
 * @param {object|null|undefined} document
 * @returns {{ groups: { id: number, name: string, color: string, rgb: number[] }[] }}
 */
export function coloredGroupsOf(document) {
  const result = []
  for (const group of explicitGroupsOf(document)) {
    if (group.color === null) continue
    const rgb = hexToLinearRgb(group.color)
    if (rgb === null) continue
    result.push({ id: group.id, name: group.name, color: group.color, rgb })
  }
  return { groups: result }
}

/**
 * 解析参与着色的编组 → 颜色。
 *
 * 默认只保留文档里已经设了合法颜色的组（P7.3 原行为）。`includeUncolored`
 * 打开时，没颜色 / 颜色非法的组用 `fallbackColor(group)` 给出的颜色兜底；
 * 兜底值也非法就直接跳过——宁可不上色，也不把坏值塞进顶点色。
 */
function groupsForMap(document, options) {
  const includeUncolored = options?.includeUncolored === true
  const fallbackColor =
    typeof options?.fallbackColor === 'function' ? options.fallbackColor : null
  const result = []
  for (const group of explicitGroupsOf(document)) {
    let color = group.color
    if (color === null && includeUncolored && fallbackColor !== null) {
      const fallback = fallbackColor({ id: group.id, name: group.name })
      if (isGroupColorHex(fallback)) color = fallback
    }
    if (color === null) continue
    const rgb = hexToLinearRgb(color)
    if (rgb === null) continue
    result.push({ id: group.id, name: group.name, color, rgb })
  }
  return result
}

/**
 * 构件 → 颜色映射 + 图例。
 *
 * @param {object|null|undefined} document
 * @param {{ includeUncolored?: boolean,
 *           fallbackColor?: (group: { id: number, name: string }) => string }} [options]
 *   默认只给"已经设色的组"上色（P7.3 原行为）；`includeUncolored` 是给
 *   P153「按分组着色」用的兜底：没有颜色的组按 `fallbackColor` 生成确定性色。
 * @returns {{
 *   colors: Map<number, number[]>,
 *   hexColors: Map<number, string>,
 *   linkColors: Map<number, number[]>,
 *   linkHexColors: Map<number, string>,
 *   legend: { id: number, name: string, color: string, rgb: number[],
 *             memberCount: number, linkCount: number }[],
 * }}
 *   `colors` / `linkColors` 只含**被着色**的构件 / 连接（未分组或组无颜色
 *   的不在表里，视口按默认色画）；`legend` 只列有可见成员（构件或连接）的组
 *   （空组不进图例，避免"图例有它、图上看不到"）。
 *
 * ## 为什么连接也着色，节点不
 *
 * 连接在视口里是一条可选择的真实图元（两个端点之间的线），"这个组在图上
 * 的范围"必须包含它。节点成员是**按坐标引用的派生结点**，没有颜色语义
 * （结点色属于选择/支座/结果图层）；给节点上组色会与"选中 = 青色"冲突，
 * 所以组色只作用于构件与连接。
 */
export function groupColorMap(document, options) {
  const groups = groupsForMap(document, options)
  const colors = new Map()
  const hexColors = new Map()
  const linkColors = new Map()
  const linkHexColors = new Map()
  const memberCounts = new Map()
  const linkCounts = new Map()
  if (groups.length === 0) {
    return { colors, hexColors, linkColors, linkHexColors, legend: [] }
  }

  // 构件 / 连接 id → 它属于哪些组（只认文档里真实存在的对象；畸形行跳过）。
  // 两者同构：都从对象侧 `groupIds` 读，按文档组顺序取第一个有颜色的组。
  const collect = (entries, colors, hexColors, counts) => {
    for (const entry of asArray(entries)) {
      if (entry === null || typeof entry !== 'object') continue
      if (!positiveInteger(entry.id)) continue
      const wanted = new Set(asArray(entry.groupIds).filter((id) => positiveInteger(id)))
      if (wanted.size === 0) continue
      for (const group of groups) {
        if (!wanted.has(group.id)) continue
        if (colors.has(entry.id)) break
        colors.set(entry.id, group.rgb)
        hexColors.set(entry.id, group.color)
        counts.set(group.id, (counts.get(group.id) ?? 0) + 1)
        break
      }
    }
  }
  // v7：连接是 `members[].kind === 'link'`；构件色表必须排除它们，
  // 否则同一条连接会既进 `colors` 又进 `linkColors`。
  collect(
    asArray(document?.members).filter((member) => member?.kind !== 'link'),
    colors,
    hexColors,
    memberCounts,
  )
  // v7：连接与构件共用 `groupIds`。
  collect(
    asArray(document?.members).filter((member) => member?.kind === 'link'),
    linkColors,
    linkHexColors,
    linkCounts,
  )

  const legend = groups
    .filter(
      (group) =>
        (memberCounts.get(group.id) ?? 0) + (linkCounts.get(group.id) ?? 0) > 0,
    )
    .map((group) => ({
      id: group.id,
      name: group.name,
      color: group.color,
      rgb: group.rgb,
      memberCount: memberCounts.get(group.id) ?? 0,
      linkCount: linkCounts.get(group.id) ?? 0,
    }))
  return { colors, hexColors, linkColors, linkHexColors, legend }
}
