/**
 * 非结果视图的**模型着色**纯函数层（P153）。
 *
 * ## 为什么单独一个模块
 *
 * 视口依赖 three / WebGL，Node 测试 import 不了；而"按材料 / 按截面 / 按对象
 * 类型 / 按分组怎么归属、每种模式给哪些对象上色、图例按什么顺序"是决策点，
 * 必须能被测试钉住。本模块不 import three、不碰 DOM，只接受文档与几何快照。
 *
 * ## 颜色从哪来（本期的边界）
 *
 *  - 显式编组：`Group.attributes.color`（已有字段）。没有颜色的组按 id 生成
 *    确定性颜色——否则演示工程的三个无色组"按组着色"等于没效果。
 *  - 材料 / 截面：**文档 schema 没有颜色字段**。按 id 走固定调色板生成；
 *    若将来定义上出现合法的十六进制 `color`，优先用它（不新增 schema、不改
 *    校验/迁移，这里只读可选字段）。
 *  - 对象类型：固定色（框架构件 / 面构件 / 体块 / 连接）。
 *
 * 所有颜色都只用于显示，不进分析 IR，也不参与 `inputHash`；切换着色方式
 * 不触发求解。
 *
 * ## 确定性
 *
 * `paletteForKey()` 用 FNV-1a 哈希 + 固定 HSL 调色板 + 质数步长的 id 偏移：
 * 同一个 (kind, id) 永远得到同一种颜色，相邻 id 也不会撞到同一格。没有随机
 * 数、没有时间因素。
 *
 * ## 几何过滤
 *
 * 只给**真实存在**的构件上色：`/api/state` 的 `geometry.members` 是派生单元
 * 行（一块板可能派生多个单元），用 id 集合去重；文档里有、几何里没有的对象
 * 不上色，图例也只数真实对象。传 `null` 表示"没有几何可对照"，此时按文档
 * 里的构件算（单测用）。
 */
import {
  groupColorMap,
  hexToLinearRgb,
  isGroupColorHex,
} from './group-color.js'
import { t } from './i18n.js'
import { memberEndPointsOf } from './joints.js'
import { memberReferenceMaterialId } from './section-v8.js'

/** 支持的着色方式；顺序与设置下拉一致。 */
export const COLOR_MODES = Object.freeze(['default', 'material', 'section', 'type', 'group'])

/** 构件几何维度白名单（与文档层 `MEMBER_KINDS` 同口径）。 */
const MEMBER_KINDS = Object.freeze(['frame', 'surface', 'solid'])

/** 对象类型图例的固定顺序；连接单独一档。 */
const TYPE_KEYS = Object.freeze(['frame', 'surface', 'solid', 'link'])

/**
 * 按对象类型着色的固定颜色（HSL：色相 / 饱和度% / 亮度%）。
 *
 * 用数值而不是十六进制字面量，是为了让 `pnpm run check:styles` 把颜色值
 * 当作运行时数据；这些颜色与调色板一样最终转成十六进制再进线性 RGB。
 */
const TYPE_STYLES = Object.freeze({
  frame: Object.freeze([205, 62, 58]),
  surface: Object.freeze([150, 45, 50]),
  solid: Object.freeze([36, 62, 58]),
  link: Object.freeze([272, 42, 64]),
})

/**
 * **无结果视图的默认类型色**（P334）。
 *
 * 与「按类型」着色开关（`TYPE_STYLES`，只分 frame/surface/solid/link）不同：
 * 这里把一维构件按几何方向再细分柱 / 梁 / 支撑，用户打开原始结构就能一眼
 * 分清竖向、水平和斜向构件。它**不是**一个新增的着色开关，只在
 * `colorMode === 'default'` 且结果视图为 `none`（原始结构/无结果）时兜底；
 * 用户显式选了材料/截面/类型/组，或切到任何结果视图，都不使用这套颜色。
 *
 * 颜色仍是固定 HSL（check:styles 视作运行时数据），转成线性 RGB 后进顶点色。
 */
const DEFAULT_TYPE_STYLES = Object.freeze({
  column: Object.freeze([205, 62, 58]),
  beam: Object.freeze([25, 68, 60]),
  brace: Object.freeze([330, 58, 64]),
  frame: Object.freeze([272, 42, 64]),
  surface: Object.freeze([150, 45, 50]),
  solid: Object.freeze([36, 62, 58]),
  link: Object.freeze([190, 45, 62]),
})

/** 默认类型色的显示顺序（测试/诊断用；界面不画图例）。 */
const DEFAULT_TYPE_KEYS = Object.freeze([
  'column',
  'beam',
  'brace',
  'frame',
  'surface',
  'solid',
  'link',
])

/**
 * 固定 HSL 调色板（12 格）。色相分散、饱和度/亮度都落在深色画布上可辨的
 * 区间；**不要**改成随机色或随时间变化。
 */
const PALETTE = Object.freeze([
  Object.freeze([205, 62, 58]),
  Object.freeze([25, 68, 60]),
  Object.freeze([150, 48, 50]),
  Object.freeze([272, 45, 64]),
  Object.freeze([45, 70, 58]),
  Object.freeze([330, 58, 64]),
  Object.freeze([185, 55, 52]),
  Object.freeze([95, 45, 48]),
  Object.freeze([240, 52, 62]),
  Object.freeze([10, 62, 58]),
  Object.freeze([165, 42, 56]),
  Object.freeze([300, 48, 58]),
])

/** 与 12 互质：相邻 id 至少隔 5 格，不会出现"两根相邻材料的颜色一样"。 */
const PALETTE_STRIDE = 5

/** 着色方式白名单判断（非法值一律当作 `default`）。 */
export function isColorMode(value) {
  return typeof value === 'string' && COLOR_MODES.includes(value)
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function positiveInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 稳定 32 位 FNV-1a；只用来选调色板格，不承担密码学用途。 */
function fnv1a(text) {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

/** HSL（0..360 / 0..100 / 0..100）→ 小写十六进制字符串。 */
function hslToHex(hue, saturation, lightness) {
  const h = ((hue % 360) + 360) % 360
  const s = Math.max(0, Math.min(100, saturation)) / 100
  const l = Math.max(0, Math.min(100, lightness)) / 100
  const chroma = (1 - Math.abs(2 * l - 1)) * s
  const sector = h / 60
  const x = chroma * (1 - Math.abs((sector % 2) - 1))
  let red = 0
  let green = 0
  let blue = 0
  if (sector < 1) {
    red = chroma
    green = x
  } else if (sector < 2) {
    red = x
    green = chroma
  } else if (sector < 3) {
    green = chroma
    blue = x
  } else if (sector < 4) {
    green = x
    blue = chroma
  } else if (sector < 5) {
    red = x
    blue = chroma
  } else {
    red = chroma
    blue = x
  }
  const m = l - chroma / 2
  const channel = (value) =>
    Math.max(0, Math.min(255, Math.round((value + m) * 255)))
      .toString(16)
      .padStart(2, '0')
  return `#${channel(red)}${channel(green)}${channel(blue)}`
}

/**
 * 某个 (kind, id) 的确定性颜色。
 *
 * @param {'material'|'section'|'group'|'type'|string} kind
 * @param {number} id 正整数；非法值按 0 处理（仍返回稳定颜色）
 * @returns {{ color: string, rgb: number[] }} `rgb` 是线性 RGB（0..1）
 */
export function paletteForKey(kind, id) {
  // v8 的定义 id 是字符串（`mat-1` / `sec-1`）：取尾部数字参与色板偏移，
  // 保持"相邻 id 不撞色"；非数字字符串用 FNV 哈希兜底。
  const numeric = positiveInteger(id)
    ? id
    : Number.parseInt(String(id).replace(/^[^0-9-]*/, ''), 10)
  const safeId = Number.isInteger(numeric) && numeric >= 0 ? numeric : fnv1a(String(id)) % 4096
  const base = fnv1a(String(kind)) % PALETTE.length
  const index = (base + safeId * PALETTE_STRIDE) % PALETTE.length
  const style = PALETTE[index] ?? PALETTE[0]
  const color = hslToHex(style[0], style[1], style[2])
  return { color, rgb: hexToLinearRgb(color) ?? [0, 0, 0] }
}

/** 对象类型的固定颜色。 */
function typeColor(kind) {
  const style = TYPE_STYLES[kind] ?? TYPE_STYLES.frame
  const color = hslToHex(style[0], style[1], style[2])
  return { color, rgb: hexToLinearRgb(color) ?? [0, 0, 0] }
}

/** 定义上可选的 `color`（未来字段）：合法就用，否则交给调色板。 */
function definitionColor(definition, kind, id) {
  const explicit = isObject(definition) ? definition.color : undefined
  if (isGroupColorHex(explicit)) {
    return { color: explicit, rgb: hexToLinearRgb(explicit) ?? [0, 0, 0] }
  }
  return paletteForKey(kind, id)
}

/** 定义名（缺失 / 空串给可读回退，不返回空标签）。 */
function nameOf(definition, fallbackKey, id) {
  const name = isObject(definition) ? definition.name : undefined
  if (typeof name === 'string' && name.trim() !== '') return name
  return t(fallbackKey, { id })
}

/** 截面名带「框架截面 / 面截面」前缀；缺定义时直接用带 id 的回退名。 */
function sectionNameOf(definition, prefixKey, fallbackKey, id) {
  const name = isObject(definition) ? definition.name : undefined
  if (typeof name === 'string' && name.trim() !== '') return t(prefixKey, { name })
  return t(fallbackKey, { id })
}

function indexDefinitions(entries) {
  const map = new Map()
  for (const entry of asArray(entries)) {
    if (!isObject(entry)) continue
    const id = typeof entry.id === 'string' && entry.id !== '' ? entry.id : positiveInteger(entry.id) ? String(entry.id) : undefined
    if (id === undefined) continue
    if (!map.has(id)) map.set(id, entry)
  }
  return map
}

/**
 * 真实存在的构件（几何提供 id 集合时取交集）。
 *
 * @returns {{ members: object[], ids: Set<number> }}
 */
function visibleMembersOf(document, geometry) {
  const members = []
  for (const member of asArray(document?.members)) {
    // v7 的连接也是 member，但颜色走 `linkColors`；这里只收构件 / 面 / 体块。
    if (!isObject(member) || member.kind === 'link' || !positiveInteger(member.id)) continue
    members.push(member)
  }
  if (geometry === null || geometry === undefined) {
    return { members, ids: new Set(members.map((member) => member.id)) }
  }
  if (typeof geometry !== 'object' || !Array.isArray(geometry.members)) {
    return { members, ids: new Set(members.map((member) => member.id)) }
  }
  const present = new Set()
  for (const member of geometry.members) {
    if (!isObject(member) || !positiveInteger(member.id)) continue
    present.add(member.id)
  }
  const filtered = members.filter((member) => present.has(member.id))
  return { members: filtered, ids: new Set(filtered.map((member) => member.id)) }
}

/** 真实存在的连接：v7 里是 `members[].kind === 'link'`。 */
function visibleLinksOf(document) {
  const links = []
  for (const member of asArray(document?.members)) {
    if (!isObject(member) || member.kind !== 'link' || !positiveInteger(member.id)) continue
    links.push(member)
  }
  return links
}

function emptyMap(mode) {
  return {
    colors: new Map(),
    linkColors: new Map(),
    legend: [],
    mode,
    label: t(`struct.view.colorMode.${mode}`),
    unmatchedMemberCount: 0,
  }
}

function legendEntry(key, name, color, rgb, memberCount, linkCount) {
  return linkCount === undefined
    ? { key, name, color, rgb, memberCount }
    : { key, name, color, rgb, memberCount, linkCount }
}

/** 按材料着色：v8 从截面 parts 取参考材料；v7 夹具仍可读 `member.materialId`。 */
function materialMap(document, visible) {
  const definitions = indexDefinitions(document?.materials)
  const buckets = new Map()
  let unmatched = 0
  const materialIdOfMember = (member) => {
    const legacy = positiveInteger(member.materialId) ? String(member.materialId) : undefined
    return legacy ?? memberReferenceMaterialId(document, member)
  }
  for (const member of visible.members) {
    const id = materialIdOfMember(member)
    if (typeof id !== 'string' || id === '') {
      unmatched += 1
      continue
    }
    const key = `material:${id}`
    const bucket = buckets.get(key)
    if (bucket === undefined) {
      const definition = definitions.get(id)
      const color = definitionColor(definition, 'material', id)
      buckets.set(key, {
        key,
        name: nameOf(definition, 'struct.color.material-fallback', id),
        color: color.color,
        rgb: color.rgb,
        memberCount: 0,
        linkCount: 0,
      })
    }
    const entry = buckets.get(key)
    if (entry !== undefined) entry.memberCount += 1
  }
  // 定义顺序优先；文档里引用了但定义集合没有的 id 按首次出现追加。
  const ordered = []
  const seen = new Set()
  for (const definition of asArray(document?.materials)) {
    if (!isObject(definition)) continue
    const id =
      typeof definition.id === 'string' && definition.id !== ''
        ? definition.id
        : positiveInteger(definition.id)
          ? String(definition.id)
          : undefined
    if (id === undefined) continue
    const key = `material:${id}`
    const entry = buckets.get(key)
    if (entry === undefined || seen.has(key)) continue
    seen.add(key)
    ordered.push(entry)
  }
  for (const entry of buckets.values()) {
    if (!seen.has(entry.key)) ordered.push(entry)
  }

  const colors = new Map()
  for (const member of visible.members) {
    const id = materialIdOfMember(member)
    if (typeof id !== 'string' || id === '') continue
    const entry = buckets.get(`material:${id}`)
    if (entry !== undefined) colors.set(member.id, entry.rgb)
  }
  return {
    colors,
    linkColors: new Map(),
    legend: ordered,
    unmatchedMemberCount: unmatched,
  }
}

/** 按截面着色：框架 / 面 / 体块截面共用 id 空间，但图例分前缀。 */
function sectionMap(document, visible) {
  const frameSections = indexDefinitions(document?.frameSections)
  const surfaceSections = indexDefinitions(document?.surfaceSections)
  const solidSections = indexDefinitions(document?.solidSections)
  const buckets = new Map()
  let unmatched = 0
  const sectionOf = (member) => {
    const id =
      typeof member.sectionId === 'string' && member.sectionId !== ''
        ? member.sectionId
        : positiveInteger(member.sectionId)
          ? String(member.sectionId)
          : undefined
    if (id === undefined) return undefined
    if (member.kind === 'surface') return { id, kind: 'surface-section', definition: surfaceSections.get(id) ?? frameSections.get(id) }
    if (member.kind === 'solid') {
      // v8 体块引用 SolidSection；v7 夹具的体块常直接引用框架截面（旧字段）。
      // 定义缺失时回退到框架 / 面集合，保持"缺失定义给 id 回退名"的行为。
      const solid = solidSections.get(id)
      if (solid !== undefined) return { id, kind: 'solid-section', definition: solid }
      const fallbackFrame = frameSections.get(id)
      if (fallbackFrame !== undefined) return { id, kind: 'frame-section', definition: fallbackFrame }
      return { id, kind: 'frame-section', definition: undefined }
    }
    return { id, kind: 'frame-section', definition: frameSections.get(id) ?? surfaceSections.get(id) }
  }
  for (const member of visible.members) {
    const found = sectionOf(member)
    if (found === undefined) {
      unmatched += 1
      continue
    }
    const key = `${found.kind}:${found.id}`
    if (!buckets.has(key)) {
      const color = definitionColor(found.definition, 'section', found.id)
      buckets.set(key, {
        key,
        name:
          found.kind === 'surface-section'
            ? sectionNameOf(found.definition, 'struct.color.surface-section-name', 'struct.color.surface-section-fallback', found.id)
            : found.kind === 'solid-section'
              ? sectionNameOf(found.definition, 'struct.color.solid-section-name', 'struct.color.solid-section-fallback', found.id)
              : sectionNameOf(found.definition, 'struct.color.frame-section-name', 'struct.color.frame-section-fallback', found.id),
        color: color.color,
        rgb: color.rgb,
        memberCount: 0,
        linkCount: 0,
      })
    }
    const entry = buckets.get(key)
    if (entry !== undefined) entry.memberCount += 1
  }

  const ordered = []
  const seen = new Set()
  for (const [definitions, kind] of [
    [asArray(document?.frameSections), 'frame-section'],
    [asArray(document?.surfaceSections), 'surface-section'],
    [asArray(document?.solidSections), 'solid-section'],
  ]) {
    for (const definition of definitions) {
      if (!isObject(definition)) continue
      const id =
        typeof definition.id === 'string' && definition.id !== ''
          ? definition.id
          : positiveInteger(definition.id)
            ? String(definition.id)
            : undefined
      if (id === undefined) continue
      const key = `${kind}:${id}`
      const entry = buckets.get(key)
      if (entry === undefined || seen.has(key)) continue
      seen.add(key)
      ordered.push(entry)
    }
  }
  for (const entry of buckets.values()) {
    if (!seen.has(entry.key)) ordered.push(entry)
  }

  const colors = new Map()
  for (const member of visible.members) {
    const found = sectionOf(member)
    if (found === undefined) continue
    const entry = buckets.get(`${found.kind}:${found.id}`)
    if (entry !== undefined) colors.set(member.id, entry.rgb)
  }
  return {
    colors,
    linkColors: new Map(),
    legend: ordered,
    unmatchedMemberCount: unmatched,
  }
}

/** 按对象类型着色：构件 kind + 连接。 */
function typeMap(document, visible, links) {
  const counts = new Map(TYPE_KEYS.map((key) => [key, 0]))
  let unmatched = 0
  const colors = new Map()
  for (const member of visible.members) {
    if (!MEMBER_KINDS.includes(member.kind)) {
      unmatched += 1
      continue
    }
    colors.set(member.id, typeColor(member.kind).rgb)
    counts.set(member.kind, (counts.get(member.kind) ?? 0) + 1)
  }
  const linkColors = new Map()
  for (const link of links) {
    linkColors.set(link.id, typeColor('link').rgb)
    counts.set('link', (counts.get('link') ?? 0) + 1)
  }
  const legend = []
  for (const key of TYPE_KEYS) {
    const count = counts.get(key) ?? 0
    if (count === 0) continue
    const color = typeColor(key)
    legend.push(
      legendEntry(
        `type:${key}`,
        t(`struct.color.type.${key}`),
        color.color,
        color.rgb,
        key === 'link' ? 0 : count,
        key === 'link' ? count : 0,
      ),
    )
  }
  return { colors, linkColors, legend, unmatchedMemberCount: unmatched }
}

/** 按分组着色：复用 `groupColorMap` 的归属规则；无色组用调色板兜底。 */
function groupMap(document, visible) {
  // 只把可见构件交给 groupColorMap：图例计数必须与画布上的真实对象一致。
  // 连接没有派生行（v7 也是 `members[]`），按旧 `document.links` 的口径
  // 全量传入，由 groupColorMap 按 kind 拆成构件色 / 连接色两张表。
  const links = asArray(document?.members).filter((member) => member?.kind === 'link')
  const filtered = {
    ...(isObject(document) ? document : {}),
    members: [...visible.members, ...links],
  }
  const map = groupColorMap(filtered, {
    includeUncolored: true,
    fallbackColor: (group) => paletteForKey('group', group.id).color,
  })
  const legend = map.legend.map((entry) =>
    legendEntry(
      `group:${entry.id}`,
      entry.name,
      entry.color,
      entry.rgb ?? hexToLinearRgb(entry.color) ?? [0, 0, 0],
      entry.memberCount,
      entry.linkCount,
    ),
  )
  return {
    colors: map.colors,
    linkColors: map.linkColors,
    legend,
    unmatchedMemberCount: Math.max(0, visible.members.length - map.colors.size),
  }
}


/** 默认类型色的颜色对象。 */
function defaultTypeColor(kind) {
  const style = DEFAULT_TYPE_STYLES[kind] ?? DEFAULT_TYPE_STYLES.frame
  const color = hslToHex(style[0], style[1], style[2])
  return { color, rgb: hexToLinearRgb(color) ?? [0, 0, 0] }
}

/** 构件的两端：v7 由 `member.joints` 首末 joint 给出。 */
function memberEndsOf(document, member) {
  const ends = memberEndPointsOf(document, member)
  return ends === undefined ? null : [ends.i, ends.j]
}

/**
 * 一维构件在默认类型色里的类别。
 *
 * 判据只看几何方向（不猜结构角色）：|Δz|/L ≥ 0.8 为柱、≤ 0.2 为梁，
 * 其余为支撑。零长/坏坐标退回 `frame`，不抛异常。
 */
function defaultFrameKind(document, member) {
  const ends = memberEndsOf(document, member)
  if (ends === null) return 'frame'
  const [a, b] = ends
  const dx = Number(b[0]) - Number(a[0])
  const dy = Number(b[1]) - Number(a[1])
  const dz = Number(b[2]) - Number(a[2])
  const length = Math.hypot(dx, dy, dz)
  if (!Number.isFinite(length) || length <= 1e-9) return 'frame'
  const verticalRatio = Math.abs(dz) / length
  if (verticalRatio >= 0.8) return 'column'
  if (verticalRatio <= 0.2) return 'beam'
  return 'brace'
}

/** 构件→默认类型色类别（面/体块按 kind，一维再按方向细分）。 */
function defaultTypeKeyOf(document, member) {
  if (member?.kind === 'surface') return 'surface'
  if (member?.kind === 'solid') return 'solid'
  if (member?.kind === 'frame') return defaultFrameKind(document, member)
  return 'frame'
}

/**
 * 无结果（原始结构）视图的默认类型着色（P334）。
 *
 * 只在 `colorMode === 'default'` 且 `resultView === 'none'` 时由视口调用；
 * 显式着色开关与结果视图优先，不会与「按材料/截面/类型/组」冲突。
 *
 * @param {object|null|undefined} document 结构文档
 * @param {object|null} [geometry] `/api/state` 的几何快照；null = 不做真实对象过滤
 * @returns {{colors: Map<number, number[]>, linkColors: Map<number, number[]>,
 *            legend: {key:string,name:string,color:string,rgb:number[],memberCount:number,
 *                     linkCount?:number}[], mode:string, label:string,
 *            unmatchedMemberCount:number}}
 */
export function defaultTypeColorMap(document, geometry = null) {
  const visible = visibleMembersOf(document, geometry)
  const links = visibleLinksOf(document)
  const counts = new Map(DEFAULT_TYPE_KEYS.map((key) => [key, 0]))
  const colors = new Map()
  let unmatched = 0
  for (const member of visible.members) {
    const kind = defaultTypeKeyOf(document, member)
    if (kind === 'frame' && member.kind !== undefined && member.kind !== 'frame') {
      // 未知 kind（例如未来新增构件类型）：不上色，交给视口默认材质。
      unmatched += 1
      continue
    }
    colors.set(member.id, defaultTypeColor(kind).rgb)
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  const linkColors = new Map()
  for (const link of links) {
    linkColors.set(link.id, defaultTypeColor('link').rgb)
    counts.set('link', (counts.get('link') ?? 0) + 1)
  }
  const legend = []
  for (const key of DEFAULT_TYPE_KEYS) {
    const count = counts.get(key) ?? 0
    if (count === 0) continue
    const color = defaultTypeColor(key)
    // 显示名用「竖向/水平/斜向构件」而不是梁/柱/支撑：基础结构包是通用层，
    // 角色词属于多高层等特化包（i18n 目录测试会拦截）。
    const labelKey =
      key === 'column' ? 'vertical' : key === 'beam' ? 'horizontal' : key === 'brace' ? 'diagonal' : key
    legend.push(
      legendEntry(
        `default-type:${key}`,
        t(`struct.color.type.${labelKey}`),
        color.color,
        color.rgb,
        key === 'link' ? 0 : count,
        key === 'link' ? count : 0,
      ),
    )
  }
  return {
    colors,
    linkColors,
    legend,
    mode: 'default',
    label: t('struct.view.colorMode.default'),
    unmatchedMemberCount: unmatched,
  }
}

/**
 * 当前着色方式的构件 / 连接颜色与图例。
 *
 * @param {object|null|undefined} document 结构文档（`/api/struct/state` 的 `document`）
 * @param {string} mode `COLOR_MODES` 之一；非法值按 `default`
 * @param {object|null} [geometry] `/api/state` 的几何快照；`null` = 不做真实对象过滤
 * @returns {{
 *   colors: Map<number, number[]>,
 *   linkColors: Map<number, number[]>,
 *   legend: { key: string, name: string, color: string, rgb: number[],
 *             memberCount: number, linkCount?: number }[],
 *   mode: string,
 *   label: string,
 *   unmatchedMemberCount: number,
 * }}
 */
export function modelColorMap(document, mode, geometry = null) {
  const resolved = isColorMode(mode) ? mode : 'default'
  if (resolved === 'default') return emptyMap(resolved)
  const visible = visibleMembersOf(document, geometry)
  const links = visibleLinksOf(document)
  const result =
    resolved === 'material'
      ? materialMap(document, visible)
      : resolved === 'section'
        ? sectionMap(document, visible)
        : resolved === 'type'
          ? typeMap(document, visible, links)
          : groupMap(document, visible)
  return {
    ...result,
    legend: result.legend.filter(
      (entry) => entry.memberCount + (entry.linkCount ?? 0) > 0,
    ),
    mode: resolved,
    label: t(`struct.view.colorMode.${resolved}`),
  }
}
