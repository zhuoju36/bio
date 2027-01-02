/**
 * 结构体系构成图 —— 纯 JS 生成核心。
 *
 * 这个模块**不碰 DOM、不碰网络、不碰宿主**：输入一份结构文档 JSON、编组选择和
 * 视角参数，输出所选图面的图元、SVG 字符串、DXF 字符串与统计数据。浏览器里的
 * 对话框与 Node 单测共用同一份实现。
 *
 * 版面与投影沿用现有样张的口径：
 *
 *  - 默认 A3 竖版 297 × 420 mm，白底黑线；图纸规格/方向可选（A4–A0、竖版/横版）；
 *  - 正交轴测：方位角 40°、俯角 35.3°，Z 保持竖向；
 *  - 每组在原始标高投影后按选中顺序（自下而上 A/B/C…）**爆炸展开**，默认
 *    层间间距 30 m（投影单位）；视图自上而下堆叠；
 *  - 仅读取 `membership === 'explicit'` 的编组，只绘制 `kind === 'frame'`
 *    的构件；非框架/无效构件明确提示并跳过；组间重叠成员归属层序靠下的编组；
 *  - 中心线与真实截面外轮廓两种表达；外轮廓按局部水平/竖向轴取方，每杆 12 条
 *    盒体棱线，不做消隐；
 *  - 全部颜色用命名色 `black`/`white`（导出文件不依赖应用主题）。
 *
 * 注意：本文件里的中文是**图纸文案**（工程图本身固定为中文），不是应用 UI 文案；
 * 应用 UI 的文案在 `messages.js` 里走 i18n。
 */

import { t } from './i18n.js'

/** A3 竖版；单位 mm。保留旧常量，默认图纸与既有调用不受影响。 */
export const A3_PAGE = Object.freeze({ widthMm: 297, heightMm: 420 })

/** 常用 ISO A 系列图纸规格（竖版尺寸，单位 mm）。 */
export const PAPER_SIZES = Object.freeze({
  A4: Object.freeze({ widthMm: 210, heightMm: 297 }),
  A3: A3_PAGE,
  A2: Object.freeze({ widthMm: 420, heightMm: 594 }),
  A1: Object.freeze({ widthMm: 594, heightMm: 841 }),
  A0: Object.freeze({ widthMm: 841, heightMm: 1189 }),
})

/** 图纸规格选项（从常用小图到施工图大图）。 */
export const PAGE_SIZE_CHOICES = Object.freeze(['A4', 'A3', 'A2', 'A1', 'A0'])

/** 图纸方向：`portrait` = 竖版，`landscape` = 横版。 */
export const ORIENTATION = Object.freeze({
  portrait: 'portrait',
  landscape: 'landscape',
})
export const ORIENTATION_CHOICES = Object.freeze([
  ORIENTATION.portrait,
  ORIENTATION.landscape,
])

export const DEFAULT_PAGE_SIZE = 'A3'
export const DEFAULT_ORIENTATION = ORIENTATION.portrait

/** 图纸规格名（缺省/未知回退 A3）。 */
export function normalizePageSize(value) {
  const text = typeof value === 'string' ? value.trim().toUpperCase() : ''
  return Object.hasOwn(PAPER_SIZES, text) ? text : DEFAULT_PAGE_SIZE
}

/** 图纸方向（接受竖版/横版中英文别名；未知回退竖版）。 */
export function normalizeOrientation(value) {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (text === 'landscape' || text === '横版' || text === '横向') return ORIENTATION.landscape
  return ORIENTATION.portrait
}

/** 按规格与方向给出实际页面尺寸（横版交换宽高）。 */
export function pageForPaper(size, orientation = ORIENTATION.portrait) {
  const normalizedSize = normalizePageSize(size)
  const normalizedOrientation = normalizeOrientation(orientation)
  const base = PAPER_SIZES[normalizedSize]
  return Object.freeze({
    size: normalizedSize,
    orientation: normalizedOrientation,
    widthMm:
      normalizedOrientation === ORIENTATION.landscape ? base.heightMm : base.widthMm,
    heightMm:
      normalizedOrientation === ORIENTATION.landscape ? base.widthMm : base.heightMm,
  })
}

/** 从构建选项里取出页面：`pageSize`（或 `paperSize`） + `orientation`。 */
export function normalizePage(input = {}) {
  const source = input !== null && typeof input === 'object' ? input : {}
  return pageForPaper(
    source.pageSize ?? source.paperSize ?? DEFAULT_PAGE_SIZE,
    source.orientation ?? DEFAULT_ORIENTATION,
  )
}

/** 图纸文字（`A3 竖版` / `A3 横版`）；保持旧版默认文案。 */
export function pageLabel(page) {
  const normalized = page !== null && typeof page === 'object' ? page : A3_PAGE
  const size = normalizePageSize(normalized.size)
  const orientation = normalizeOrientation(normalized.orientation)
  return `${size} ${orientation === ORIENTATION.landscape ? '横版' : '竖版'}`
}

/**
 * 以对应方向的 A3 为基准的版面缩放系数。
 *
 * 标题/表格/备注等字号与最小间距按此比例缩放，几何图形仍按实际可用区域
 * 自适应缩放。A3 竖/横版均为 1，保证既有 A3 版面坐标与线宽不变。
 */
export function pageScaleOf(page) {
  const normalized = page !== null && typeof page === 'object' ? page : A3_PAGE
  const orientation = normalizeOrientation(normalized.orientation)
  const width = Number(normalized.widthMm)
  const height = Number(normalized.heightMm)
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return 1
  }
  const referenceWidth = orientation === ORIENTATION.landscape ? 420 : 297
  const referenceHeight = orientation === ORIENTATION.landscape ? 297 : 420
  return Math.min(width / referenceWidth, height / referenceHeight)
}

/** 默认相机（样张口径）。 */
export const DEFAULT_AZIMUTH = 40
export const DEFAULT_ELEVATION = 35.3
export const DEFAULT_SPACING = 30

/** 默认的非编组参数。 */
export const DEFAULT_DRAWING_NAME = '结构体系构成图'
export const DEFAULT_DRAWING_NO = 'S-COMP-01'
export const DEFAULT_PNG_DPI = 200
export const PNG_DPI_CHOICES = Object.freeze([150, 200, 300])

/** 表达方式。 */
export const EXPRESSION = Object.freeze({
  centerline: 'centerline',
  outline: 'outline',
})

export const DEFAULT_VIEW = Object.freeze({
  azimuth: DEFAULT_AZIMUTH,
  elevation: DEFAULT_ELEVATION,
  spacing: DEFAULT_SPACING,
})

/* ─────────────────────────── 数值/文案小工具 ─────────────────────────── */

function finiteNumber(value, fallback) {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    return fallback
  }
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) ? number : fallback
}

/** 把任意输入收敛到合法视角；界面参数校验失败时不生成“半张图”。 */
export function normalizeView(input = {}) {
  const source = input !== null && typeof input === 'object' ? input : {}
  return {
    azimuth: clamp(finiteNumber(source.azimuth, DEFAULT_AZIMUTH), 0, 360),
    elevation: clamp(finiteNumber(source.elevation, DEFAULT_ELEVATION), 0, 89),
    spacing: clamp(finiteNumber(source.spacing, DEFAULT_SPACING), 0, 1000),
  }
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

export function normalizeExpression(value) {
  return value === EXPRESSION.outline ? EXPRESSION.outline : EXPRESSION.centerline
}

export function formatAngle(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return '0'
  return String(Number(number.toFixed(1)))
}

export function formatInteger(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return '0'
  return Math.round(number).toLocaleString('en-US')
}

/** 长度以 km 显示（≥1 km）或 m（<1 km），保留一位小数/整数。 */
export function formatLength(totalMeters) {
  const meters = Number(totalMeters)
  if (!Number.isFinite(meters) || meters <= 0) return '0 m'
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`
  return `${formatInteger(meters)} m`
}

function cleanText(value, fallback = '') {
  const text = typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value)
  const cleaned = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return cleaned === '' ? fallback : cleaned
}

function cleanTitle(value, fallback) {
  return cleanText(value, fallback).slice(0, 80)
}

/** ISO 日期（YYYY-MM-DD）；不合法时回退到当前本地日期。 */
export function cleanDate(value, now = new Date()) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  return todayDate(now)
}

export function todayDate(now = new Date()) {
  const date = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date()
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function replaceDxfUnsafe(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ')
}

/* ─────────────────────────── 文字排版估算 ─────────────────────────── */

function isWideCharacter(code) {
  return (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xffef)
  )
}

function characterWidth(ch) {
  const code = ch.codePointAt(0) ?? 0
  if (ch === ' ') return 0.34
  if (isWideCharacter(code)) return 1
  if (ch >= 'A' && ch <= 'Z') return 0.64
  if (ch >= 'a' && ch <= 'z') return 0.52
  if (ch >= '0' && ch <= '9') return 0.56
  if (code >= 0x2000 && code <= 0x206f) return 0.6
  return 0.55
}

/** 估算单行文字宽度（mm）。CJK 记 1em；保存给排版与测试用。 */
export function estimateTextWidth(text, fontSize) {
  const size = Number(fontSize)
  if (!Number.isFinite(size) || size <= 0) return 0
  let units = 0
  for (const ch of String(text ?? '')) units += characterWidth(ch)
  return units * size
}

/**
 * 在给定宽度内放下一段文字：先缩小字号（不低于 minSize），仍放不下就截断并加
 * 省略号。返回 `{ text, size }`，调用方必须使用返回的字号。
 */
export function fitText(text, maxWidth, fontSize, minSize = fontSize * 0.75) {
  const clean = String(text ?? '')
  const size = Number(fontSize)
  const limit = Number(maxWidth)
  if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(limit) || limit <= 0) {
    return { text: '', size: Number.isFinite(size) && size > 0 ? size : 0 }
  }
  if (estimateTextWidth(clean, size) <= limit) return { text: clean, size }

  const floor = Math.max(0.1, Math.min(size, Number.isFinite(minSize) ? minSize : size * 0.75))
  const rawWidth = estimateTextWidth(clean, size)
  if (rawWidth > 0) {
    const shrunk = clamp((limit / rawWidth) * size, floor, size)
    if (estimateTextWidth(clean, shrunk) <= limit) return { text: clean, size: shrunk }
  }
  const chars = [...clean]
  const ellipsis = '…'
  while (chars.length > 0) {
    const candidate = chars.join('') + ellipsis
    if (estimateTextWidth(candidate, floor) <= limit) return { text: candidate, size: floor }
    chars.pop()
  }
  return { text: '', size: floor }
}

/**
 * 按估算宽度自动换行（备注用）。不丢字；对没有空格的 CJK 也逐字可断。
 */
export function wrapText(text, maxWidth, fontSize) {
  const clean = cleanText(text)
  const limit = Number(maxWidth)
  const size = Number(fontSize)
  if (clean === '' || !Number.isFinite(limit) || limit <= 0 || !Number.isFinite(size) || size <= 0) {
    return clean === '' ? [] : [clean]
  }
  const lines = []
  let line = ''
  let lineWidth = 0
  const breakCharacters = /[\s，。；、：,;:]/
  for (const ch of clean) {
    const width = characterWidth(ch) * size
    if (line !== '' && lineWidth + width > limit) {
      let cut = -1
      for (let index = line.length - 1; index >= 0; index -= 1) {
        if (breakCharacters.test(line[index])) {
          cut = index
          break
        }
      }
      if (cut >= 0 && cut < line.length - 1) {
        const carry = line.slice(cut + 1)
        lines.push(line.slice(0, cut + 1).trimEnd())
        line = carry + ch
      } else {
        lines.push(line.trimEnd())
        line = ch === ' ' ? '' : ch
      }
      lineWidth = estimateTextWidth(line, size)
    } else {
      line += ch
      lineWidth += width
    }
  }
  if (line.trim() !== '') lines.push(line.trimEnd())
  return lines
}

/* ─────────────────────────── 正交投影与相机 ─────────────────────────── */

/**
 * 正交轴测投影。
 *
 * 方位角 `az` 从 Y 轴起算（样张口径）：X 轴在屏幕上向右下、Y 轴向左下；俯角
 * `el` 是相机离水平面的角度。Z 始终是屏幕竖向：
 *
 *   u = x·sin(az) − y·cos(az)
 *   v = z·cos(el) − (x·cos(az) + y·sin(az))·sin(el)   // v 向上
 *
 * 返回 `[u, v]`；页面绘制时把 v 映射到向下的 y。
 */
export function projectPoint(point, view = {}) {
  const source = normalizeView(view)
  const x = finiteNumber(point?.[0], 0)
  const y = finiteNumber(point?.[1], 0)
  const z = finiteNumber(point?.[2], 0)
  const azimuth = (source.azimuth * Math.PI) / 180
  const elevation = (source.elevation * Math.PI) / 180
  return [
    x * Math.sin(azimuth) - y * Math.cos(azimuth),
    z * Math.cos(elevation) - (x * Math.cos(azimuth) + y * Math.sin(azimuth)) * Math.sin(elevation),
  ]
}

/** 三条全局轴的屏幕方向（单位向量；用于轴三角）。 */
export function cameraAxes(view = {}) {
  const source = normalizeView(view)
  const axes = [
    ['X', [1, 0, 0]],
    ['Y', [0, 1, 0]],
    ['Z', [0, 0, 1]],
  ]
  return axes.map(([name, vector]) => {
    const [u, v] = projectPoint(vector, source)
    const length = Math.hypot(u, v)
    return {
      name,
      u: length > 1e-9 ? u / length : 0,
      v: length > 1e-9 ? v / length : 0,
    }
  })
}

/* ─────────────────────────── 文档解析 ─────────────────────────── */

function unitScaleOf(document) {
  const units = String(document?.units ?? '').toLowerCase()
  return units === 'mm' ? 0.001 : 1
}

function groupKey(value) {
  return value === null || value === undefined ? '' : String(value)
}

function resolveJointCoords(ref, jointById, unitScale) {
  let coords = null
  if (Array.isArray(ref)) {
    coords = ref
  } else if (ref !== null && typeof ref === 'object') {
    if (Array.isArray(ref.coords)) coords = ref.coords
    else if (ref.id !== undefined) {
      const joint = jointById.get(groupKey(ref.id))
      if (joint !== undefined && Array.isArray(joint.coords)) coords = joint.coords
    }
  } else if (ref !== undefined && ref !== null) {
    const joint = jointById.get(groupKey(ref))
    if (joint !== undefined && Array.isArray(joint.coords)) coords = joint.coords
  }
  if (!Array.isArray(coords) || coords.length < 3) return null
  const x = finiteNumber(coords[0], NaN)
  const y = finiteNumber(coords[1], NaN)
  const z = finiteNumber(coords[2], NaN)
  if (![x, y, z].every(Number.isFinite)) return null
  return [x * unitScale, y * unitScale, z * unitScale]
}

function sectionBoxFor(sectionId, sectionById, cache, unitScale) {
  const key = groupKey(sectionId)
  if (cache.has(key)) return cache.get(key)

  const section = sectionById.get(key)
  const name = cleanText(section?.name, key === '' ? '未定义截面' : key)
  let width = 0
  let height = 0
  let shape = ''
  let fallback = false
  let reason = ''

  const parts = Array.isArray(section?.parts) ? section.parts : []
  const part = parts[0] ?? null
  if (part === null) {
    fallback = true
    reason = section === undefined ? 'missing-section' : 'missing-part'
    width = 0.2
    height = 0.2
  } else {
    shape = typeof part.shape === 'string' ? part.shape : ''
    let rawWidth = NaN
    let rawHeight = NaN
    if (shape === 'I') {
      // v10：上下翼缘可以不同宽；外轮廓包络取两者较大值，不能丢掉下翼缘。
      const topWidth = finiteNumber(part.flangeWidth ?? part.width, NaN)
      const bottomWidth = finiteNumber(part.bottomFlangeWidth, NaN)
      if (Number.isFinite(topWidth) && topWidth > 0 && Number.isFinite(bottomWidth) && bottomWidth > 0) {
        rawWidth = Math.max(topWidth, bottomWidth)
      } else if (Number.isFinite(topWidth) && topWidth > 0) {
        rawWidth = topWidth
      } else if (Number.isFinite(bottomWidth) && bottomWidth > 0) {
        rawWidth = bottomWidth
      }
      rawHeight = finiteNumber(part.height, NaN)
    } else if (shape === 'tee' || shape === 'channel' || shape === 'zed') {
      rawWidth = finiteNumber(part.flangeWidth ?? part.width, NaN)
      rawHeight = finiteNumber(part.height, NaN)
    } else if (shape === 'circle-tube') {
      const rawOuter = finiteNumber(
        part.outer ?? part.diameter ?? part.outerDiameter ?? part.outer_diameter ?? part.d,
        NaN,
      )
      rawWidth = rawOuter
      rawHeight = rawOuter
    } else if (shape === 'rect-tube') {
      rawWidth = finiteNumber(part.outer ?? part.width, NaN)
      rawHeight = finiteNumber(part.height ?? part.outer, NaN)
    } else if (shape === 'angle') {
      rawWidth = finiteNumber(part.legB ?? part.width, NaN)
      rawHeight = finiteNumber(part.legA ?? part.height, NaN)
    } else {
      rawWidth = finiteNumber(part.width, NaN)
      rawHeight = finiteNumber(part.height, NaN)
    }
    if (Number.isFinite(rawWidth) && rawWidth > 0) width = rawWidth * unitScale
    if (Number.isFinite(rawHeight) && rawHeight > 0) height = rawHeight * unitScale
    if (!(width > 0) && !(height > 0)) {
      const rawDiameter = finiteNumber(
        part.outer ?? part.diameter ?? part.outerDiameter ?? part.outer_diameter ?? part.d,
        NaN,
      )
      if (Number.isFinite(rawDiameter) && rawDiameter > 0) {
        width = rawDiameter * unitScale
        height = width
        fallback = true
        reason = 'diameter-fallback'
      } else {
        width = 0.2
        height = 0.2
        fallback = true
        reason = 'missing-size'
      }
    } else if (!(width > 0)) {
      width = height
      fallback = true
      reason = reason || 'missing-width'
    } else if (!(height > 0)) {
      height = width
      fallback = true
      reason = reason || 'missing-height'
    }
    if (shape !== 'box' && shape !== 'rect-tube') {
      fallback = true
      reason = reason || 'non-box'
    }
  }

  const box = {
    name,
    width,
    height,
    shape,
    fallback,
    reason: fallback ? reason || 'fallback' : '',
  }
  cache.set(key, box)
  return box
}

/**
 * 列出**显式编组**（`membership === 'explicit'`）。楼层等 `resolved` 编组不列。
 * 每个条目带总构件数/框架数/非框架数，供对话框显示并决定是否禁用。
 */
export function listExplicitGroups(document) {
  const groups = Array.isArray(document?.groups) ? document.groups : []
  const members = Array.isArray(document?.members) ? document.members : []
  const counts = new Map()
  for (const member of members) {
    if (member === null || typeof member !== 'object') continue
    const ids = Array.isArray(member.groupIds) ? member.groupIds : []
    const kind = cleanText(member.kind, 'unknown')
    for (const id of ids) {
      const key = groupKey(id)
      if (key === '') continue
      let count = counts.get(key)
      if (count === undefined) {
        count = { total: 0, frame: 0, kinds: {} }
        counts.set(key, count)
      }
      count.total += 1
      if (kind === 'frame') count.frame += 1
      else count.kinds[kind] = (count.kinds[kind] || 0) + 1
    }
  }

  const result = []
  const seen = new Set()
  for (const group of groups) {
    if (group === null || typeof group !== 'object') continue
    if (group.membership !== 'explicit') continue
    const key = groupKey(group.id)
    if (seen.has(key)) continue
    seen.add(key)
    const count = counts.get(key) ?? { total: 0, frame: 0, kinds: {} }
    result.push({
      id: group.id,
      key,
      name: cleanText(group.name, '未命名编组'),
      membership: 'explicit',
      memberCount: count.total,
      frameCount: count.frame,
      nonFrameCount: count.total - count.frame,
      nonFrameKinds: { ...count.kinds },
      disabled: count.frame === 0,
      hasNonFrame: count.total - count.frame > 0,
    })
  }
  return result
}

/** A/B/C…（26 之后 AA/AB）。 */
export function layerLabel(index) {
  let number = Math.max(0, Math.trunc(Number(index) || 0))
  let label = ''
  do {
    label = String.fromCharCode(65 + (number % 26)) + label
    number = Math.floor(number / 26) - 1
  } while (number >= 0)
  return label
}

/**
 * 准备选中编组：解析成员、按 `groupOrder`（自下而上）去重、跳过非框架与无效构件。
 *
 * 重叠成员归属**层序靠下**（数组中更靠前）的编组；组间去重与跳过都会写进
 * `diagnostics` 并进入统计，图上的编组标签/构件数与实际绘制一致。
 */
export function prepareLayers(document, groupOrder, options = {}) {
  const diagnostics = []
  const layers = []
  const expression = normalizeExpression(options.expression)
  const overlapOwnerLabel = cleanText(
    options.overlapOwnerLabel,
    t('drawings.composition.overlap-default-label'),
  )
  const requestedIds = Array.isArray(groupOrder) ? groupOrder : []

  if (document === null || typeof document !== 'object') {
    return {
      ok: false,
      error: t('drawings.composition.error.no-document'),
      layers,
      diagnostics,
      totals: emptyTotals(requestedIds.length),
      projectName: t('drawings.composition.project-untitled'),
    }
  }

  const groups = Array.isArray(document.groups) ? document.groups : []
  const members = Array.isArray(document.members) ? document.members : []
  const joints = Array.isArray(document.joints) ? document.joints : []
  const sections = Array.isArray(document.frameSections) ? document.frameSections : []
  const projectName = cleanText(document.name, t('drawings.composition.project-untitled'))
  const unitScale = unitScaleOf(document)

  const groupById = new Map()
  for (const group of groups) {
    if (group !== null && typeof group === 'object') groupById.set(groupKey(group.id), group)
  }
  const jointById = new Map()
  for (const joint of joints) {
    if (joint !== null && typeof joint === 'object') jointById.set(groupKey(joint.id), joint)
  }
  const sectionById = new Map()
  for (const section of sections) {
    if (section !== null && typeof section === 'object') sectionById.set(groupKey(section.id), section)
  }

  const membersByGroup = new Map()
  for (let index = 0; index < members.length; index += 1) {
    const member = members[index]
    if (member === null || typeof member !== 'object') continue
    const ids = Array.isArray(member.groupIds) ? member.groupIds : []
    for (const id of ids) {
      const key = groupKey(id)
      if (key === '') continue
      let list = membersByGroup.get(key)
      if (list === undefined) {
        list = []
        membersByGroup.set(key, list)
      }
      list.push({ member, index })
    }
  }

  const sectionCache = new Map()
  const drawnMemberIds = new Set()
  const fallbackSectionMap = new Map()
  const totals = emptyTotals(requestedIds.length)
  totals.totalMembers = members.length
  totals.totalGroups = groups.length
  totals.projectName = projectName

  const requestedSeen = new Set()
  for (const rawId of requestedIds) {
    if (rawId === null || rawId === undefined || rawId === '') continue
    const key = groupKey(rawId)
    if (requestedSeen.has(key)) continue
    requestedSeen.add(key)

    const group = groupById.get(key)
    if (group === undefined) {
      const message = t('drawings.composition.diagnostic.missing-group', { id: key })
      diagnostics.push({ type: 'missing-group', severity: 'warn', groupId: rawId, message })
      continue
    }
    if (group.membership !== 'explicit') {
      const name = cleanText(group.name, t('drawings.composition.group-untitled'))
      diagnostics.push({
        type: 'not-explicit',
        severity: 'warn',
        groupId: group.id,
        message: t('drawings.composition.diagnostic.not-explicit', { name }),
      })
      continue
    }

    const entries = membersByGroup.get(key) ?? []
    const groupName = cleanText(group.name, t('drawings.composition.group-untitled'))
    const groupStats = {
      groupId: group.id,
      name: groupName,
      candidateCount: entries.length,
      drawnCount: 0,
      nonFrameSkipped: 0,
      duplicateDropped: 0,
      invalidDropped: 0,
      lengthM: 0,
      zMin: null,
      zMax: null,
      nonFrameKinds: {},
      sectionCounts: new Map(),
      fallbackSections: new Map(),
    }
    const localSeen = new Set()
    const invalidIds = []
    const drawnMembers = []

    for (const entry of entries) {
      const member = entry.member
      const memberKey = member.id !== undefined && member.id !== null ? groupKey(member.id) : `#${entry.index}`
      if (localSeen.has(memberKey)) continue
      localSeen.add(memberKey)

      const kind = cleanText(member.kind, 'unknown')
      if (kind !== 'frame') {
        groupStats.nonFrameSkipped += 1
        groupStats.nonFrameKinds[kind] = (groupStats.nonFrameKinds[kind] || 0) + 1
        continue
      }
      if (drawnMemberIds.has(memberKey)) {
        groupStats.duplicateDropped += 1
        continue
      }

      const jointRefs = Array.isArray(member.joints) ? member.joints : []
      const a = resolveJointCoords(jointRefs[0], jointById, unitScale)
      const b = resolveJointCoords(jointRefs[1], jointById, unitScale)
      if (a === null || b === null) {
        groupStats.invalidDropped += 1
        if (invalidIds.length < 4) invalidIds.push(memberKey)
        continue
      }
      const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
      if (!Number.isFinite(length) || !(length > 1e-9)) {
        groupStats.invalidDropped += 1
        if (invalidIds.length < 4) invalidIds.push(memberKey)
        continue
      }

      const box = sectionBoxFor(member.sectionId, sectionById, sectionCache, unitScale)
      drawnMemberIds.add(memberKey)
      groupStats.drawnCount += 1
      groupStats.lengthM += length
      const zA = a[2]
      const zB = b[2]
      groupStats.zMin = groupStats.zMin === null ? Math.min(zA, zB) : Math.min(groupStats.zMin, zA, zB)
      groupStats.zMax = groupStats.zMax === null ? Math.max(zA, zB) : Math.max(groupStats.zMax, zA, zB)
      const sectionKey = groupKey(member.sectionId)
      let sectionCount = groupStats.sectionCounts.get(sectionKey)
      if (sectionCount === undefined) {
        sectionCount = { sectionId: sectionKey, name: box.name, count: 0 }
        groupStats.sectionCounts.set(sectionKey, sectionCount)
      }
      sectionCount.count += 1
      if (box.fallback) {
        groupStats.fallbackSections.set(box.name, box.reason)
        if (!fallbackSectionMap.has(box.name)) fallbackSectionMap.set(box.name, box.reason)
      }
      drawnMembers.push({
        id: memberKey,
        a,
        b,
        width: box.width,
        height: box.height,
        sectionName: box.name,
        sectionFallback: box.fallback,
        sectionShape: box.shape,
        length,
      })
    }

    totals.nonFrameSkipped += groupStats.nonFrameSkipped
    totals.duplicateMembers += groupStats.duplicateDropped
    totals.invalidMembers += groupStats.invalidDropped
    totals.totalLengthM += groupStats.lengthM

    if (groupStats.drawnCount === 0) {
      totals.emptyGroups += 1
      let detail = ''
      if (groupStats.nonFrameSkipped > 0) {
        detail = t('drawings.composition.empty-detail.non-frame', {
          count: groupStats.nonFrameSkipped,
        })
      } else if (groupStats.duplicateDropped > 0) {
        detail = t('drawings.composition.empty-detail.duplicate', {
          count: groupStats.duplicateDropped,
        })
      } else if (groupStats.invalidDropped > 0) {
        detail = t('drawings.composition.empty-detail.invalid', {
          count: groupStats.invalidDropped,
        })
      } else if (groupStats.candidateCount === 0) {
        detail = t('drawings.composition.empty-detail.no-members')
      }
      diagnostics.push({
        type: 'empty-group',
        severity: 'warn',
        groupId: group.id,
        message: t('drawings.composition.diagnostic.empty-group', { name: groupName, detail }),
      })
      continue
    }

    if (groupStats.nonFrameSkipped > 0) {
      const kinds = Object.keys(groupStats.nonFrameKinds).sort()
      diagnostics.push({
        type: 'non-frame',
        severity: 'warn',
        groupId: group.id,
        message: t('drawings.composition.diagnostic.non-frame', {
          name: groupName,
          count: groupStats.nonFrameSkipped,
          kinds: kinds.join('、') || t('drawings.composition.kinds-unknown'),
        }),
      })
    }
    if (groupStats.duplicateDropped > 0) {
      diagnostics.push({
        type: 'overlap',
        severity: 'info',
        groupId: group.id,
        message: t('drawings.composition.diagnostic.overlap', {
          name: groupName,
          count: groupStats.duplicateDropped,
          owner: overlapOwnerLabel,
        }),
      })
    }
    if (groupStats.invalidDropped > 0) {
      diagnostics.push({
        type: 'invalid-members',
        severity: 'warn',
        groupId: group.id,
        message: t('drawings.composition.diagnostic.invalid-members', {
          name: groupName,
          count: groupStats.invalidDropped,
          examples:
            invalidIds.length > 0
              ? t('drawings.composition.diagnostic.invalid-members-examples', {
                  ids: invalidIds.join('、'),
                })
              : '',
        }),
      })
    }

    const label = layerLabel(layers.length)
    layers.push({
      groupId: group.id,
      name: groupName,
      label,
      members: drawnMembers,
      stats: {
        groupId: group.id,
        name: groupName,
        candidateCount: groupStats.candidateCount,
        drawnCount: groupStats.drawnCount,
        nonFrameSkipped: groupStats.nonFrameSkipped,
        duplicateDropped: groupStats.duplicateDropped,
        invalidDropped: groupStats.invalidDropped,
        lengthM: groupStats.lengthM,
        zMin: groupStats.zMin,
        zMax: groupStats.zMax,
        nonFrameKinds: { ...groupStats.nonFrameKinds },
        sectionCounts: [...groupStats.sectionCounts.values()].map((item) => ({ ...item })),
        fallbackSections: [...groupStats.fallbackSections.keys()],
      },
    })
  }

  totals.drawnGroups = layers.length
  totals.drawnMembers = layers.reduce((sum, layer) => sum + layer.stats.drawnCount, 0)
  totals.fallbackSections = [...fallbackSectionMap.entries()].map(([name, reason]) => ({ name, reason }))
  totals.fallbackSectionCount = totals.fallbackSections.length

  let error = null
  if (layers.length === 0) {
    if (requestedIds.length === 0) error = t('drawings.composition.error.no-selection')
    else if (diagnostics.length > 0) error = diagnostics[0].message
    else error = t('drawings.composition.error.no-drawable-frames')
  }

  return {
    ok: layers.length > 0,
    error,
    layers,
    diagnostics,
    totals,
    projectName,
    expression,
  }
}

function emptyTotals(requestedGroups) {
  return {
    requestedGroups,
    drawnGroups: 0,
    totalGroups: 0,
    totalMembers: 0,
    drawnMembers: 0,
    emptyGroups: 0,
    duplicateMembers: 0,
    nonFrameSkipped: 0,
    invalidMembers: 0,
    totalLengthM: 0,
    fallbackSections: [],
    fallbackSectionCount: 0,
    projectName: '',
  }
}

/* ─────────────────────────── 外轮廓盒体棱线 ─────────────────────────── */

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function normalizeVector(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2])
  if (!(length > 1e-9)) return null
  return [vector[0] / length, vector[1] / length, vector[2] / length]
}

/**
 * 一根框架构件的 12 条方箱棱线（3D，单位同文档）。
 *
 * 模型没有绕杆轴的转角，这里按“局部水平轴 + 局部竖向轴”取方：
 * 水平轴 = Z × 杆轴（退化时取全局 X），局部竖向轴 = 杆轴 × 水平轴。竖杆的
 * 两个局部轴都在水平面；斜杆的竖向轴保持在竖直平面内。`width` 沿水平轴、
 * `height` 沿局部竖向轴。不做任何消隐。
 *
 * @returns {Array<[[number,number,number],[number,number,number]]>} 12 条棱线
 */
export function boxEdges3D(a, b, width, height) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 3 || b.length < 3) return []
  const direction = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  if (!(Math.hypot(direction[0], direction[1], direction[2]) > 1e-9)) return []
  let horizontal = normalizeVector(cross([0, 0, 1], direction))
  if (horizontal === null) horizontal = [1, 0, 0]
  let vertical = normalizeVector(cross(direction, horizontal))
  if (vertical === null) vertical = [0, 1, 0]
  const halfWidth = Math.max(0, finiteNumber(width, 0)) / 2
  const halfHeight = Math.max(0, finiteNumber(height, 0)) / 2

  // corner index = alongAxis * 4 + horizontalSign * 2 + verticalSign
  const corners = []
  for (const base of [a, b]) {
    for (const horizontalSign of [-1, 1]) {
      for (const verticalSign of [-1, 1]) {
        corners.push([
          base[0] + horizontal[0] * halfWidth * horizontalSign + vertical[0] * halfHeight * verticalSign,
          base[1] + horizontal[1] * halfWidth * horizontalSign + vertical[1] * halfHeight * verticalSign,
          base[2] + horizontal[2] * halfWidth * horizontalSign + vertical[2] * halfHeight * verticalSign,
        ])
      }
    }
  }
  const at = (axis, horizontalIndex, verticalIndex) =>
    corners[axis * 4 + horizontalIndex * 2 + verticalIndex]
  const edges = []
  // 沿杆轴的 4 条
  for (let hIndex = 0; hIndex < 2; hIndex += 1) {
    for (let vIndex = 0; vIndex < 2; vIndex += 1) {
      edges.push([at(0, hIndex, vIndex), at(1, hIndex, vIndex)])
    }
  }
  // 两端面的横向 4 条 + 竖向 4 条
  for (const axis of [0, 1]) {
    for (const verticalIndex of [0, 1]) {
      edges.push([at(axis, 0, verticalIndex), at(axis, 1, verticalIndex)])
    }
    for (const horizontalIndex of [0, 1]) {
      edges.push([at(axis, horizontalIndex, 0), at(axis, horizontalIndex, 1)])
    }
  }
  return edges
}

/* ─────────────────────────── 版面 ─────────────────────────── */

const FRAME_LINE_WIDTH = 0.6
const RULE_LINE_WIDTH = 0.25
const TABLE_LINE_WIDTH = 0.18
const NOTE_LINE_WIDTH = 0.18
const NOTE_FONT = 2.1
const NOTE_LINE_HEIGHT = 5.2

const CENTERLINE_WIDTHS = [0.45, 0.3, 0.2, 0.15, 0.12, 0.1]
const OUTLINE_WIDTHS = [0.25, 0.18, 0.13, 0.1, 0.08, 0.06]

function groupLineWidth(expression, index) {
  const widths = expression === EXPRESSION.outline ? OUTLINE_WIDTHS : CENTERLINE_WIDTHS
  return widths[Math.min(index, widths.length - 1)]
}

function majorSectionsOf(groupStats) {
  const sorted = [...groupStats.sectionCounts].sort((left, right) => {
    if (right.count !== left.count) return right.count - left.count
    return String(left.sectionId).localeCompare(String(right.sectionId), undefined, {
      numeric: true,
    })
  })
  return sorted
    .slice(0, 2)
    .map((section) => section.name)
    .join('；')
}

function elevationRangeOf(groupStats) {
  if (groupStats.zMin === null || groupStats.zMax === null) return '—'
  const min = Number(groupStats.zMin).toFixed(1)
  const max = Number(groupStats.zMax).toFixed(1)
  return min === max ? min : `${min}–${max}`
}

function noteParagraphs(stats) {
  const requested = stats.requestedGroups
  const drawnGroups = stats.drawnGroups
  const selection =
    requested === drawnGroups
      ? `选中的 ${requested} 个编组（${formatInteger(stats.drawnMembers)} 根；模型共 ${formatInteger(stats.totalMembers)} 个构件）`
      : `选中的 ${requested} 个编组（实际绘制 ${drawnGroups} 个编组、${formatInteger(stats.drawnMembers)} 根；模型共 ${formatInteger(stats.totalMembers)} 个构件）`
  const paragraphs = [
    `注：仅绘制${selection}；未选编组及非编组构件不显示。层间位移为制图表达，不代表真实标高或安装顺序。`,
  ]

  const parts = ['当前版本仅绘制框架构件']
  if (stats.nonFrameSkipped > 0) {
    parts.push(`已跳过 ${formatInteger(stats.nonFrameSkipped)} 个非框架构件`)
  }
  if (stats.invalidMembers > 0) {
    parts.push(`已跳过 ${formatInteger(stats.invalidMembers)} 个无效构件`)
  }
  if (stats.emptyGroups > 0) {
    parts.push(`${stats.emptyGroups} 个编组无框架构件，未绘制`)
  }
  if (stats.duplicateMembers > 0) {
    parts.push(`组间重叠 ${formatInteger(stats.duplicateMembers)} 根已归属层序靠下的编组`)
  }
  if (stats.expression === EXPRESSION.outline) {
    parts.push('构件按方箱截面外轮廓绘制（未消隐）')
    parts.push('模型未提供杆件绕轴转角，按水平/竖向局部轴取方')
    if (stats.fallbackSectionCount > 0) {
      parts.push(`非箱形/缺尺寸截面 ${stats.fallbackSectionCount} 种按外接矩形示意`)
    }
  } else {
    parts.push('构件按中心线绘制，线宽按编组区分，未表达截面轮廓与节点连接')
  }
  parts.push('本图示意、不按比例、不用于施工')
  paragraphs.push(`${parts.join('；')}。`)
  return paragraphs
}

/**
 * 把准备后的图层排到所选图面上。
 *
 * @returns 图元集合（lineLayers/circles/texts）+ 统计 + 版面元信息。
 */
export function layoutComposition(prepared, options = {}) {
  const layers = Array.isArray(prepared?.layers) ? prepared.layers : []
  const totals = prepared?.totals ?? emptyTotals(0)
  const view = normalizeView(options)
  const expression = normalizeExpression(options.expression ?? prepared?.expression)
  const title = cleanTitle(options.title, DEFAULT_DRAWING_NAME)
  const drawingNo = cleanTitle(options.drawingNo, DEFAULT_DRAWING_NO)
  const date = cleanDate(options.date, options.now instanceof Date ? options.now : new Date())
  const projectName = cleanText(
    options.projectName ?? totals.projectName,
    t('drawings.composition.project-untitled'),
  )
  const page = normalizePage(options)
  const pageScale = pageScaleOf(page)
  const mm = (value) => value * pageScale
  const pageWidth = page.widthMm
  const pageHeight = page.heightMm
  const footerBottom = pageHeight - mm(12)
  const tableLeft = mm(12)
  const noteLeft = mm(12)
  const titleBlockLeft = pageWidth - mm(117)
  const titleBlockRight = pageWidth - mm(12)
  const tableRight = titleBlockLeft - mm(5)

  if (layers.length === 0) {
    return {
      ok: false,
      error: prepared?.error ?? t('drawings.composition.error.no-drawable-frames'),
      page,
      meta: { title, drawingNo, date, projectName, expression, view, page },
      stats: null,
    }
  }

  /* ── 投影：每组保持同一全局 u 原点；v 方向按组爆炸堆叠 ── */
  const projected = layers.map((layer) => {
    const lines = []
    let uMin = Infinity
    let uMax = -Infinity
    let vMin = Infinity
    let vMax = -Infinity
    const addLine = (from, to) => {
      const [u1, v1] = projectPoint(from, view)
      const [u2, v2] = projectPoint(to, view)
      lines.push([u1, v1, u2, v2])
      uMin = Math.min(uMin, u1, u2)
      uMax = Math.max(uMax, u1, u2)
      vMin = Math.min(vMin, v1, v2)
      vMax = Math.max(vMax, v1, v2)
    }
    for (const member of layer.members) {
      if (expression === EXPRESSION.outline) {
        for (const [from, to] of boxEdges3D(member.a, member.b, member.width, member.height)) {
          addLine(from, to)
        }
      } else {
        addLine(member.a, member.b)
      }
    }
    return { layer, lines, bbox: { uMin, uMax, vMin, vMax } }
  })

  const valid = projected.filter(
    (item) =>
      Number.isFinite(item.bbox.uMin) &&
      Number.isFinite(item.bbox.uMax) &&
      Number.isFinite(item.bbox.vMin) &&
      Number.isFinite(item.bbox.vMax),
  )
  if (valid.length === 0) {
    return {
      ok: false,
      error: t('drawings.composition.error.no-drawable-frames'),
      page,
      meta: { title, drawingNo, date, projectName, expression, view, page },
      stats: null,
    }
  }

  const validLayers = valid.map((item) => item.layer)
  const validTotals = {
    ...totals,
    drawnMembers: validLayers.reduce((sum, layer) => sum + layer.stats.drawnCount, 0),
    totalLengthM: validLayers.reduce((sum, layer) => sum + layer.stats.lengthM, 0),
  }

  const count = validLayers.length
  // 3 组时保持样张的 44 mm 行区；8 组起按 6.5 mm/行向下扩展，但最多上移 128 mm，
  // 超高数量时继续压缩行高而不是把画图区挤没。
  const rowsHeight = count <= 7 ? mm(44) : Math.min(count * mm(6.5), mm(128))
  const tableTop = footerBottom - mm(18) - rowsHeight
  const rowHeight = rowsHeight / count
  const rowFont = Math.min(mm(2.2), Math.max(mm(1.0), rowHeight * 0.42))

  const stats = {
    ...validTotals,
    projectName,
    title,
    drawingNo,
    date,
    expression,
    azimuth: view.azimuth,
    elevation: view.elevation,
    spacing: view.spacing,
    tableTop,
    rowHeight,
    noteLines: 0,
    scale: 0,
    layers: [],
  }

  const noteLines = noteParagraphs(stats).flatMap((paragraph) =>
    wrapText(paragraph, pageWidth - mm(24), mm(NOTE_FONT)),
  )
  stats.noteLines = noteLines.length
  const noteBottom = tableTop - mm(4)
  const noteTop = noteBottom - Math.max(0, noteLines.length - 1) * mm(NOTE_LINE_HEIGHT)
  const drawingRight = pageWidth - mm(12) - mm(94)
  const region = {
    x: mm(32),
    y: mm(34),
    width: drawingRight - mm(32),
    height: Math.max(mm(30), noteTop - mm(5.8) - mm(34)),
  }

  const globalUMin = Math.min(...valid.map((item) => item.bbox.uMin))
  const globalUMax = Math.max(...valid.map((item) => item.bbox.uMax))
  const globalUSpan = Math.max(globalUMax - globalUMin, 1e-6)
  const totalHeightModel = valid.reduce(
    (sum, item) => sum + (item.bbox.vMax - item.bbox.vMin),
    0,
  ) + Math.max(0, valid.length - 1) * view.spacing
  const scale = Math.max(
    1e-6,
    Math.min(region.width / globalUSpan, region.height / Math.max(totalHeightModel, 1e-6)),
  )
  const contentWidth = globalUSpan * scale
  const contentHeight = totalHeightModel * scale
  const xStart = region.x + (region.width - contentWidth) / 2
  const firstBandBottom = region.y + (region.height + contentHeight) / 2

  const lineLayers = [
    { name: 'FRAME', width: mm(FRAME_LINE_WIDTH), cap: 'butt', lines: [] },
    { name: 'RULE', width: mm(RULE_LINE_WIDTH), cap: 'butt', lines: [] },
    { name: 'TABLE', width: mm(TABLE_LINE_WIDTH), cap: 'butt', lines: [] },
    { name: 'NOTE', width: mm(NOTE_LINE_WIDTH), cap: 'butt', lines: [] },
  ]
  const circles = []
  const texts = []

  const pushText = (x, y, text, size, options = {}) => {
    const item = {
      x,
      y,
      text: String(text ?? ''),
      size,
      bold: options.bold === true,
      anchor: options.anchor ?? 'start',
      dominantBaseline: options.dominantBaseline ?? 'alphabetic',
      layer: 'TEXT',
    }
    texts.push(item)
    return item
  }
  const addText = (x, y, text, size, options = {}) => pushText(x, y, text, mm(size), options)
  const addFitText = (x, y, text, maxWidth, size, options = {}) => {
    const fitted = fitText(
      text,
      maxWidth,
      mm(size),
      mm(options.minSize ?? size * 0.75),
    )
    return pushText(x, y, fitted.text, fitted.size, options)
  }
  const addNoteLine = (x1, y1, x2, y2) => {
    lineLayers[3].lines.push([x1, y1, x2, y2])
  }

  /* ── 图框、页眉与图签线 ── */
  lineLayers[0].lines.push(
    [mm(8), mm(8), pageWidth - mm(8), mm(8)],
    [pageWidth - mm(8), mm(8), pageWidth - mm(8), pageHeight - mm(8)],
    [pageWidth - mm(8), pageHeight - mm(8), mm(8), pageHeight - mm(8)],
    [mm(8), pageHeight - mm(8), mm(8), mm(8)],
  )
  lineLayers[1].lines.push([mm(12), mm(31.5), pageWidth - mm(12), mm(31.5)])

  const extraWidth = pageWidth - mm(297)
  addFitText(mm(16), mm(22), title, mm(250) + extraWidth, 7.2, { bold: true, minSize: 5 })
  const subtitle = `${projectName} · 钢结构编组分层轴测示意${expression === EXPRESSION.outline ? '（真实截面外轮廓）' : '（中心线）'}`
  addFitText(mm(16), mm(28), subtitle, mm(235) + extraWidth, 3, { minSize: 2.2 })
  addFitText(
    pageWidth - mm(13),
    mm(17.8),
    `${pageLabel(page)} · 黑白工程线稿`,
    mm(120),
    2.8,
    { anchor: 'end', minSize: 2.2 },
  )
  addFitText(pageWidth - mm(13), mm(23.4), date, mm(120), 2.4, { anchor: 'end', minSize: 2 })
  addFitText(
    pageWidth - mm(13),
    mm(28.8),
    `方位角 ${formatAngle(view.azimuth)}° / 俯角 ${formatAngle(view.elevation)}°`,
    mm(120),
    2,
    { anchor: 'end', minSize: 1.7 },
  )

  /* ── 统计表（动态支持 4 组及以上） ── */
  const tableBottom = footerBottom
  lineLayers[2].lines.push(
    [tableLeft, tableTop, tableRight, tableTop],
    [tableRight, tableTop, tableRight, tableBottom],
    [tableRight, tableBottom, tableLeft, tableBottom],
    [tableLeft, tableBottom, tableLeft, tableTop],
    [tableLeft, tableTop + mm(10), tableRight, tableTop + mm(10)],
    [tableLeft, tableTop + mm(18), tableRight, tableTop + mm(18)],
  )
  for (let index = 1; index <= count; index += 1) {
    if (index === count) continue
    const y = tableTop + mm(18) + rowHeight * index
    lineLayers[2].lines.push([tableLeft, y, tableRight, y])
  }
  for (const offset of [10, 56, 70, 90]) {
    const x = tableLeft + mm(offset)
    lineLayers[2].lines.push([x, tableTop + mm(18), x, tableBottom])
  }

  const orderLabel =
    count > 1 ? `${validLayers[0].label}→${validLayers[count - 1].label}` : validLayers[0].label
  const tableHeading = `编组统计（层序自下而上 ${orderLabel}；选中共 ${formatInteger(validTotals.drawnMembers)} 根，中心线总长约 ${formatLength(validTotals.totalLengthM)}）`
  const colNumberX = tableLeft + mm(1.5)
  const colGroupX = tableLeft + mm(11.5)
  const colCountX = tableLeft + mm(57.5)
  const colElevationX = tableLeft + mm(71.5)
  const colSectionX = tableLeft + mm(91.5)
  const colSectionWidth = Math.max(mm(24), tableRight - colSectionX - mm(1.5))
  addFitText(
    tableLeft + mm(2),
    tableTop + mm(6.8),
    tableHeading,
    tableRight - mm(17),
    2.8,
    { bold: true, minSize: 2.1 },
  )
  const headerY = tableTop + mm(15.1)
  addFitText(colNumberX, headerY, '编号', mm(7.5), 2.2, { bold: true, minSize: 1.8 })
  addFitText(colGroupX, headerY, '编组', mm(43), 2.2, { bold: true, minSize: 1.8 })
  addFitText(colCountX, headerY, '构件数', mm(12), 2.2, { bold: true, minSize: 1.8 })
  addFitText(colElevationX, headerY, '原标高(m)', mm(17.5), 2.2, { bold: true, minSize: 1.8 })
  addFitText(colSectionX, headerY, '主要截面', colSectionWidth, 2.2, {
    bold: true,
    minSize: 1.8,
  })

  validLayers.forEach((layer, index) => {
    const top = tableTop + mm(18) + rowHeight * index
    const baseline = top + rowHeight / 2 + rowFont * 0.35
    addFitText(colNumberX, baseline, layer.label, mm(7.5), Math.max(rowFont, mm(2.4)), {
      minSize: 1.8,
    })
    addFitText(colGroupX, baseline, layer.name, mm(43), rowFont, { minSize: 1.4 })
    addFitText(colCountX, baseline, formatInteger(layer.stats.drawnCount), mm(12), rowFont, {
      minSize: 1.4,
    })
    addFitText(colElevationX, baseline, elevationRangeOf(layer.stats), mm(17.5), rowFont, {
      minSize: 1.4,
    })
    addFitText(colSectionX, baseline, majorSectionsOf(layer.stats), colSectionWidth, Math.min(rowFont, mm(2.0)), {
      minSize: 1.3,
    })
  })

  /* ── 标题栏 ── */
  const titleBlockTop = footerBottom - mm(62)
  const titleBlockBottom = footerBottom
  const titleBlockRows = 6
  const titleBlockRowHeight = (titleBlockBottom - titleBlockTop) / titleBlockRows
  lineLayers[2].lines.push(
    [titleBlockLeft, titleBlockTop, titleBlockRight, titleBlockTop],
    [titleBlockRight, titleBlockTop, titleBlockRight, titleBlockBottom],
    [titleBlockRight, titleBlockBottom, titleBlockLeft, titleBlockBottom],
    [titleBlockLeft, titleBlockBottom, titleBlockLeft, titleBlockTop],
    [titleBlockLeft + mm(24), titleBlockTop, titleBlockLeft + mm(24), titleBlockBottom],
  )
  for (let index = 1; index < titleBlockRows; index += 1) {
    const y = titleBlockTop + titleBlockRowHeight * index
    lineLayers[2].lines.push([titleBlockLeft, y, titleBlockRight, y])
  }
  const titleBlockDisplayName = /分层轴测/.test(title)
    ? title
    : `${title}${expression === EXPRESSION.outline ? '（分层轴测 · 外轮廓）' : '（分层轴测示意）'}`
  const titleBlockRowsData = [
    ['工程名称', projectName],
    ['图名', titleBlockDisplayName],
    ['图号', drawingNo],
    ['比例', '示意，不按比例'],
    ['日期', date],
    ['绘制', 'BiO 自动生成'],
  ]
  titleBlockRowsData.forEach(([label, value], index) => {
    const top = titleBlockTop + titleBlockRowHeight * index
    const labelBaseline = top + titleBlockRowHeight / 2 + mm(0.7)
    const valueBaseline = top + titleBlockRowHeight / 2 + mm(0.8)
    addFitText(titleBlockLeft + mm(1.5), labelBaseline, label, mm(20), 2, { minSize: 1.6 })
    addFitText(titleBlockLeft + mm(25.5), valueBaseline, value, mm(78), 2.3, { minSize: 1.6 })
  })

  /* ── 层几何、括号标签、轴三角 ── */
  let bandBottom = firstBandBottom
  const layerMeta = []
  let geometryIndex = 0
  for (const item of projected) {
    if (!valid.includes(item)) continue
    const { layer, lines, bbox } = item
    const { vMin, vMax } = bbox
    const xOf = (u) => xStart + (u - globalUMin) * scale
    const yOf = (v) => bandBottom - (v - vMin) * scale
    const pageLines = lines.map(([u1, v1, u2, v2]) => [xOf(u1), yOf(v1), xOf(u2), yOf(v2)])
    const bandTop = bandBottom - (vMax - vMin) * scale
    const labelLetter = layer.label
    const width = mm(groupLineWidth(expression, geometryIndex))
    lineLayers.push({
      name: `${labelLetter}-FRAME`,
      width,
      cap: 'round',
      lines: pageLines,
    })

    const center = (bandTop + bandBottom) / 2
    addNoteLine(drawingRight + mm(2), bandTop, drawingRight + mm(6), bandTop)
    addNoteLine(drawingRight + mm(2), bandBottom, drawingRight + mm(6), bandBottom)
    addNoteLine(drawingRight + mm(6), bandTop, drawingRight + mm(6), bandBottom)
    addNoteLine(drawingRight + mm(6), center, drawingRight + mm(11.5), center)
    circles.push({ cx: drawingRight + mm(15), cy: center, r: mm(3.5), layer: 'NOTE' })
    addText(drawingRight + mm(15), center, labelLetter, 3, {
      anchor: 'middle',
      dominantBaseline: 'central',
    })
    const labelSize = count <= 4 ? 3 : 2.6
    addFitText(
      drawingRight + mm(21.5),
      center,
      `${labelLetter}  ${layer.name}  ·  ${formatInteger(layer.stats.drawnCount)} 根`,
      pageWidth - mm(12) - (drawingRight + mm(21.5)),
      labelSize,
      { dominantBaseline: 'central', minSize: 1.8 },
    )

    layerMeta.push({
      ...layer.stats,
      label: layer.label,
      bbox: { top: bandTop, bottom: bandBottom },
    })
    geometryIndex += 1
    bandBottom = bandTop - view.spacing * scale
  }
  stats.layers = layerMeta
  stats.scale = scale

  // 轴三角（固定在图面右上，不随几何缩放）。
  const axisOrigin = { x: pageWidth - mm(29), y: mm(52) }
  const axisLength = mm(8)
  for (const axis of cameraAxes(view)) {
    const dx = axis.u
    const dy = -axis.v
    const tipX = axisOrigin.x + dx * axisLength
    const tipY = axisOrigin.y + dy * axisLength
    addNoteLine(axisOrigin.x, axisOrigin.y, tipX, tipY)
    const baseX = tipX - dx * mm(1.7)
    const baseY = tipY - dy * mm(1.7)
    const perpX = -dy * mm(0.6)
    const perpY = dx * mm(0.6)
    addNoteLine(tipX, tipY, baseX + perpX, baseY + perpY)
    addNoteLine(tipX, tipY, baseX - perpX, baseY - perpY)
    addText(tipX + dx * mm(3.2), tipY + dy * mm(3.2), axis.name, 2, {
      anchor: 'middle',
      dominantBaseline: 'central',
    })
  }
  addText(axisOrigin.x, mm(64), '轴测示意', 2, {
    anchor: 'middle',
    dominantBaseline: 'central',
  })

  /* ── 备注（换行后向上占用图面；表格上移时一起上移） ── */
  noteLines.forEach((line, index) => {
    addText(noteLeft, noteTop + index * mm(NOTE_LINE_HEIGHT), line, NOTE_FONT)
  })

  return {
    ok: true,
    lineLayers,
    circles,
    texts,
    stats,
    page,
    meta: {
      title,
      drawingNo,
      date,
      projectName,
      expression,
      view,
      scale,
      tableTop,
      rowHeight,
      noteLines,
      page,
    },
  }
}

/* ─────────────────────────── SVG ─────────────────────────── */

function formatNumber(value, digits = 2) {
  const number = Number(value)
  if (!Number.isFinite(number)) return '0'
  const fixed = number.toFixed(digits)
  if (!fixed.includes('.')) return fixed
  const trimmed = fixed.replace(/\.?0+$/, '')
  return trimmed === '' ? '0' : trimmed
}

function svgPathData(lines) {
  const parts = []
  for (const line of lines) {
    parts.push(
      `M${formatNumber(line[0])} ${formatNumber(line[1])}L${formatNumber(line[2])} ${formatNumber(line[3])}`,
    )
  }
  return parts.join('')
}

/**
 * 生成整页 SVG（含图框/表格/标题栏/备注）；页面尺寸取 `layout.page`。
 */
export function renderSvg(layout) {
  const meta = layout.meta
  const page = layout.page ?? meta?.page ?? A3_PAGE
  const pageWidth = Number(page.widthMm) > 0 ? Number(page.widthMm) : A3_PAGE.widthMm
  const pageHeight = Number(page.heightMm) > 0 ? Number(page.heightMm) : A3_PAGE.heightMm
  const pageText = pageLabel(page)
  const titleText =
    typeof meta.svgTitle === 'string' && meta.svgTitle !== ''
      ? meta.svgTitle
      : `${meta.title}${meta.expression === EXPRESSION.outline ? '（真实截面外轮廓）' : '（中心线）'}`
  const desc =
    typeof meta.svgDescription === 'string' && meta.svgDescription !== ''
      ? meta.svgDescription
      : `${meta.projectName} 结构体系构成图，${meta.expression === EXPRESSION.outline ? '真实截面外轮廓' : '中心线'}，方位角 ${formatAngle(meta.view.azimuth)}°、俯角 ${formatAngle(meta.view.elevation)}°，${pageText}黑白线稿，示意不按比例。`
  const parts = []
  parts.push('<?xml version="1.0" encoding="UTF-8"?>')
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" class="bio-drawings-svg" width="${formatNumber(pageWidth, 3)}mm" height="${formatNumber(pageHeight, 3)}mm" viewBox="0 0 ${formatNumber(pageWidth, 3)} ${formatNumber(pageHeight, 3)}" role="img" aria-labelledby="bio-drawings-title bio-drawings-desc">`,
  )
  parts.push(`<title id="bio-drawings-title">${escapeXml(titleText)}</title>`)
  parts.push(`<desc id="bio-drawings-desc">${escapeXml(desc)}</desc>`)
  parts.push(
    `<rect x="0" y="0" width="${formatNumber(pageWidth, 3)}" height="${formatNumber(pageHeight, 3)}" fill="white"/>`,
  )
  parts.push(
    '<style>.bio-drawings-svg text { font-family: "WenQuanYi Zen Hei", "SimSun", "Songti SC", "Microsoft YaHei", sans-serif; fill: black; }</style>',
  )
  for (const layer of layout.lineLayers) {
    if (layer.lines.length === 0) continue
    parts.push(
      `<path id="layer-${escapeXml(layer.name)}" d="${svgPathData(layer.lines)}" fill="none" stroke="black" stroke-width="${formatNumber(layer.width, 2)}" stroke-linecap="${layer.cap ?? 'butt'}" stroke-linejoin="round"/>`,
    )
  }
  const noteLineWidth =
    layout.lineLayers.find((layer) => layer.name === 'NOTE')?.width ??
    pageScaleOf(page) * NOTE_LINE_WIDTH
  for (const circle of layout.circles) {
    parts.push(
      `<circle cx="${formatNumber(circle.cx)}" cy="${formatNumber(circle.cy)}" r="${formatNumber(circle.r)}" fill="white" stroke="black" stroke-width="${formatNumber(noteLineWidth, 2)}"/>`,
    )
  }
  for (const text of layout.texts) {
    const attributes = [
      `x="${formatNumber(text.x)}"`,
      `y="${formatNumber(text.y)}"`,
      `font-size="${formatNumber(text.size, 2)}"`,
    ]
    if (text.bold) attributes.push('font-weight="bold"')
    if (text.anchor === 'middle') attributes.push('text-anchor="middle"')
    else if (text.anchor === 'end') attributes.push('text-anchor="end"')
    if (text.dominantBaseline === 'central') attributes.push('dominant-baseline="central"')
    parts.push(`<text ${attributes.join(' ')}>${escapeXml(text.text)}</text>`)
  }
  parts.push('</svg>')
  return parts.join('\n')
}

/* ─────────────────────────── DXF ─────────────────────────── */

const DXF_LINEWEIGHTS = [
  0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120,
  140, 158, 200, 211,
]

function dxfLineweight(widthMm) {
  const target = Math.max(0, Math.round(finiteNumber(widthMm, 0.18) * 100))
  let best = DXF_LINEWEIGHTS[0]
  for (const candidate of DXF_LINEWEIGHTS) {
    if (Math.abs(candidate - target) < Math.abs(best - target)) best = candidate
  }
  return best
}

function dxfNumber(value, digits = 4) {
  const number = Number(value)
  if (!Number.isFinite(number)) return '0.0'
  return number.toFixed(digits).replace(/\.?0+$/, '') || '0'
}

/**
 * 生成 DXF R2000（AC1015）字符串：模型空间里是所选页面坐标（mm，Y 轴向上）。
 *
 * 图层：FRAME / RULE / TABLE / NOTE / TEXT 与各组的 `A-FRAME`…（图层线宽
 * 随表达方式区分）。文字用 CN TrueType 样式，保证中文标题/标签可读。
 */
export function renderDxf(layout) {
  const lines = []
  const push = (code, value) => {
    lines.push(String(code))
    lines.push(String(value))
  }
  let nextHandle = 0x1000
  const newHandle = () => {
    const handle = nextHandle.toString(16).toUpperCase()
    nextHandle += 1
    return handle
  }
  const page = layout.page ?? layout.meta?.page ?? A3_PAGE
  const pageWidth = Number(page.widthMm) > 0 ? Number(page.widthMm) : A3_PAGE.widthMm
  const pageHeight = Number(page.heightMm) > 0 ? Number(page.heightMm) : A3_PAGE.heightMm
  const y = (value) => pageHeight - Number(value)

  const lineLayers = layout.lineLayers.map((layer) => ({
    name: layer.name,
    width: layer.width,
    lines: layer.lines,
  }))
  const layerByName = new Map(lineLayers.map((layer) => [layer.name, layer]))
  const baseLayerWidth = (name, fallback) => layerByName.get(name)?.width ?? fallback
  const layerRecords = [
    { name: '0', lineweight: -3 },
    { name: 'FRAME', lineweight: dxfLineweight(baseLayerWidth('FRAME', FRAME_LINE_WIDTH)) },
    { name: 'RULE', lineweight: dxfLineweight(baseLayerWidth('RULE', RULE_LINE_WIDTH)) },
    { name: 'TABLE', lineweight: dxfLineweight(baseLayerWidth('TABLE', TABLE_LINE_WIDTH)) },
    { name: 'NOTE', lineweight: dxfLineweight(baseLayerWidth('NOTE', NOTE_LINE_WIDTH)) },
    ...lineLayers
      .filter((layer) => !['FRAME', 'RULE', 'TABLE', 'NOTE'].includes(layer.name))
      .map((layer) => ({ name: layer.name, lineweight: dxfLineweight(layer.width) })),
    { name: 'TEXT', lineweight: dxfLineweight(baseLayerWidth('NOTE', NOTE_LINE_WIDTH)) },
  ]
  const seenLayerNames = new Set()
  const uniqueLayerRecords = []
  for (const record of layerRecords) {
    if (seenLayerNames.has(record.name)) continue
    seenLayerNames.add(record.name)
    uniqueLayerRecords.push(record)
  }

  // 表格/块句柄预留（0x10–0x7FF），实体句柄从 0x1000 起。
  const TABLE_HANDLES = {
    VPORT: '10',
    LTYPE: '11',
    LAYER: '12',
    STYLE: '13',
    VIEW: '14',
    UCS: '15',
    APPID: '16',
    DIMSTYLE: '17',
    BLOCK_RECORD: '18',
  }
  let tableRecordHandle = 0x20
  const nextTableRecordHandle = () => {
    const handle = tableRecordHandle.toString(16).toUpperCase()
    tableRecordHandle += 1
    return handle
  }
  const MODEL_SPACE_BLOCK_RECORD = '800'
  const PAPER_SPACE_BLOCK_RECORD = '801'
  const MODEL_SPACE_BLOCK = '802'
  const MODEL_SPACE_ENDBLK = '803'
  const PAPER_SPACE_BLOCK = '804'
  const PAPER_SPACE_ENDBLK = '805'

  /* ── HEADER ── */
  push(0, 'SECTION')
  push(2, 'HEADER')
  push(9, '$ACADVER')
  push(1, 'AC1015')
  push(9, '$HANDSEED')
  push(5, '__HANDSEED__')
  push(9, '$INSBASE')
  push(10, '0.0')
  push(20, '0.0')
  push(30, '0.0')
  push(9, '$INSUNITS')
  push(70, 4)
  push(9, '$MEASUREMENT')
  push(70, 1)
  push(9, '$EXTMIN')
  push(10, '0.0')
  push(20, '0.0')
  push(30, '0.0')
  push(9, '$EXTMAX')
  push(10, pageWidth.toFixed(1))
  push(20, pageHeight.toFixed(1))
  push(30, '0.0')
  push(0, 'ENDSEC')

  /* ── CLASSES ── */
  push(0, 'SECTION')
  push(2, 'CLASSES')
  push(0, 'ENDSEC')

  /* ── TABLES ── */
  push(0, 'SECTION')
  push(2, 'TABLES')

  // VPORT
  push(0, 'TABLE')
  push(2, 'VPORT')
  push(5, TABLE_HANDLES.VPORT)
  push(330, '0')
  push(100, 'AcDbSymbolTable')
  push(70, 1)
  push(0, 'VPORT')
  push(5, nextTableRecordHandle())
  push(330, TABLE_HANDLES.VPORT)
  push(100, 'AcDbSymbolTableRecord')
  push(100, 'AcDbViewportTableRecord')
  push(2, '*Active')
  push(70, 0)
  for (const [code, value] of [
    [10, '0.0'],
    [20, '0.0'],
    [11, '1.0'],
    [21, '1.0'],
    [12, '0.0'],
    [22, '0.0'],
    [13, '0.0'],
    [23, '0.0'],
    [14, '148.5'],
    [24, '210.0'],
    [15, '148.5'],
    [25, '210.0'],
    [16, '0.0'],
    [26, '0.0'],
    [36, '1.0'],
    [17, '0.0'],
    [27, '0.0'],
    [37, '0.0'],
    [40, '1000.0'],
    [41, '1.0'],
    [42, '50.0'],
    [43, '0.0'],
    [44, '0.0'],
    [50, '0.0'],
    [51, '0.0'],
    [71, '0'],
    [72, '1000'],
    [73, '1'],
    [74, '3'],
    [75, '0'],
    [76, '0'],
    [77, '0'],
    [78, '0'],
    [281, '0'],
    [65, '0'],
    [146, '0.0'],
  ]) {
    push(code, value)
  }
  push(0, 'ENDTAB')

  // LTYPE
  push(0, 'TABLE')
  push(2, 'LTYPE')
  push(5, TABLE_HANDLES.LTYPE)
  push(330, '0')
  push(100, 'AcDbSymbolTable')
  push(70, 3)
  for (const name of ['ByBlock', 'ByLayer', 'Continuous']) {
    push(0, 'LTYPE')
    push(5, nextTableRecordHandle())
    push(330, TABLE_HANDLES.LTYPE)
    push(100, 'AcDbSymbolTableRecord')
    push(100, 'AcDbLinetypeTableRecord')
    push(2, name)
    push(70, 0)
    push(3, '')
    push(72, 65)
    push(73, 0)
    push(40, '0.0')
  }
  push(0, 'ENDTAB')

  // LAYER
  push(0, 'TABLE')
  push(2, 'LAYER')
  push(5, TABLE_HANDLES.LAYER)
  push(330, '0')
  push(100, 'AcDbSymbolTable')
  push(70, uniqueLayerRecords.length)
  for (const record of uniqueLayerRecords) {
    push(0, 'LAYER')
    push(5, nextTableRecordHandle())
    push(330, TABLE_HANDLES.LAYER)
    push(100, 'AcDbSymbolTableRecord')
    push(100, 'AcDbLayerTableRecord')
    push(2, record.name)
    push(70, 0)
    push(62, 7)
    push(6, 'Continuous')
    push(370, record.lineweight)
  }
  push(0, 'ENDTAB')

  // STYLE
  push(0, 'TABLE')
  push(2, 'STYLE')
  push(5, TABLE_HANDLES.STYLE)
  push(330, '0')
  push(100, 'AcDbSymbolTable')
  push(70, 2)
  for (const style of [
    { name: 'Standard', font: 'txt' },
    { name: 'CN', font: 'simsun.ttc' },
  ]) {
    push(0, 'STYLE')
    push(5, nextTableRecordHandle())
    push(330, TABLE_HANDLES.STYLE)
    push(100, 'AcDbSymbolTableRecord')
    push(100, 'AcDbTextStyleTableRecord')
    push(2, style.name)
    push(70, 0)
    push(40, '0.0')
    push(41, '1.0')
    push(50, '0.0')
    push(71, '0')
    push(42, '2.5')
    push(3, style.font)
    push(4, '')
  }
  push(0, 'ENDTAB')

  // VIEW / UCS
  for (const table of ['VIEW', 'UCS']) {
    push(0, 'TABLE')
    push(2, table)
    push(5, TABLE_HANDLES[table])
    push(330, '0')
    push(100, 'AcDbSymbolTable')
    push(70, 0)
    push(0, 'ENDTAB')
  }

  // APPID
  push(0, 'TABLE')
  push(2, 'APPID')
  push(5, TABLE_HANDLES.APPID)
  push(330, '0')
  push(100, 'AcDbSymbolTable')
  push(70, 1)
  push(0, 'APPID')
  push(5, nextTableRecordHandle())
  push(330, TABLE_HANDLES.APPID)
  push(100, 'AcDbSymbolTableRecord')
  push(100, 'AcDbRegAppTableRecord')
  push(2, 'ACAD')
  push(70, 0)
  push(0, 'ENDTAB')

  // DIMSTYLE
  push(0, 'TABLE')
  push(2, 'DIMSTYLE')
  push(5, TABLE_HANDLES.DIMSTYLE)
  push(330, '0')
  push(100, 'AcDbSymbolTable')
  push(70, 1)
  push(100, 'AcDbDimStyleTable')
  push(0, 'DIMSTYLE')
  push(105, nextTableRecordHandle())
  push(330, TABLE_HANDLES.DIMSTYLE)
  push(100, 'AcDbSymbolTableRecord')
  push(100, 'AcDbDimStyleTableRecord')
  push(2, 'Standard')
  push(70, 0)
  for (const [code, value] of [
    [3, ''],
    [4, ''],
    [40, '1.0'],
    [41, '2.5'],
    [42, '0.625'],
    [43, '3.75'],
    [44, '1.25'],
    [45, '0.0'],
    [46, '0.0'],
    [47, '0.0'],
    [48, '0.0'],
    [140, '2.5'],
    [141, '2.5'],
    [142, '0.0'],
    [143, '0.03937007874'],
    [144, '1.0'],
    [145, '0.0'],
    [146, '1.0'],
    [147, '0.625'],
    [148, '0.0'],
    [71, '0'],
    [72, '0'],
    [73, '0'],
    [74, '0'],
    [75, '0'],
    [76, '0'],
    [77, '1'],
    [78, '8'],
    [79, '3'],
    [170, '0'],
    [171, '3'],
    [172, '1'],
    [173, '0'],
    [174, '0'],
    [175, '0'],
    [176, '0'],
    [177, '0'],
    [178, '0'],
    [179, '2'],
    [271, '2'],
    [272, '2'],
    [273, '2'],
    [274, '3'],
    [275, '0'],
    [276, '0'],
    [277, '2'],
    [278, '44'],
    [279, '0'],
    [280, '0'],
    [281, '0'],
    [282, '0'],
    [283, '0'],
    [284, '8'],
    [285, '0'],
    [286, '0'],
    [288, '0'],
    [289, '3'],
    [371, '-2'],
    [372, '-2'],
  ]) {
    push(code, value)
  }
  push(0, 'ENDTAB')

  // BLOCK_RECORD
  push(0, 'TABLE')
  push(2, 'BLOCK_RECORD')
  push(5, TABLE_HANDLES.BLOCK_RECORD)
  push(330, '0')
  push(100, 'AcDbSymbolTable')
  push(70, 2)
  for (const [name, handle] of [
    ['*Model_Space', MODEL_SPACE_BLOCK_RECORD],
    ['*Paper_Space', PAPER_SPACE_BLOCK_RECORD],
  ]) {
    push(0, 'BLOCK_RECORD')
    push(5, handle)
    push(330, TABLE_HANDLES.BLOCK_RECORD)
    push(100, 'AcDbSymbolTableRecord')
    push(100, 'AcDbBlockTableRecord')
    push(2, name)
    push(340, '0')
  }
  push(0, 'ENDTAB')
  push(0, 'ENDSEC')

  /* ── BLOCKS ── */
  push(0, 'SECTION')
  push(2, 'BLOCKS')
  for (const block of [
    { name: '*Model_Space', record: MODEL_SPACE_BLOCK_RECORD, begin: MODEL_SPACE_BLOCK, end: MODEL_SPACE_ENDBLK },
    { name: '*Paper_Space', record: PAPER_SPACE_BLOCK_RECORD, begin: PAPER_SPACE_BLOCK, end: PAPER_SPACE_ENDBLK },
  ]) {
    push(0, 'BLOCK')
    push(5, block.begin)
    push(330, block.record)
    push(100, 'AcDbEntity')
    push(8, '0')
    push(100, 'AcDbBlockBegin')
    push(2, block.name)
    push(70, 0)
    push(10, '0.0')
    push(20, '0.0')
    push(30, '0.0')
    push(3, block.name)
    push(1, '')
    push(0, 'ENDBLK')
    push(5, block.end)
    push(330, block.record)
    push(100, 'AcDbEntity')
    push(8, '0')
    push(100, 'AcDbBlockEnd')
  }
  push(0, 'ENDSEC')

  /* ── ENTITIES ── */
  push(0, 'SECTION')
  push(2, 'ENTITIES')
  for (const layer of lineLayers) {
    for (const line of layer.lines) {
      push(0, 'LINE')
      push(5, newHandle())
      push(330, MODEL_SPACE_BLOCK_RECORD)
      push(100, 'AcDbEntity')
      push(8, layer.name)
      push(100, 'AcDbLine')
      push(10, dxfNumber(line[0]))
      push(20, dxfNumber(y(line[1])))
      push(30, '0.0')
      push(11, dxfNumber(line[2]))
      push(21, dxfNumber(y(line[3])))
      push(31, '0.0')
    }
  }
  for (const circle of layout.circles) {
    push(0, 'CIRCLE')
    push(5, newHandle())
    push(330, MODEL_SPACE_BLOCK_RECORD)
    push(100, 'AcDbEntity')
    push(8, circle.layer ?? 'NOTE')
    push(100, 'AcDbCircle')
    push(10, dxfNumber(circle.cx))
    push(20, dxfNumber(y(circle.cy)))
    push(30, '0.0')
    push(40, dxfNumber(circle.r))
  }
  for (const text of layout.texts) {
    const content = replaceDxfUnsafe(text.text)
    const anchor = text.anchor ?? 'start'
    const width = estimateTextWidth(content, text.size)
    const insertionX =
      anchor === 'middle' ? text.x - width / 2 : anchor === 'end' ? text.x - width : text.x
    const verticalAdjust = text.dominantBaseline === 'central' ? text.size * 0.35 : 0
    push(0, 'TEXT')
    push(5, newHandle())
    push(330, MODEL_SPACE_BLOCK_RECORD)
    push(100, 'AcDbEntity')
    push(8, 'TEXT')
    push(100, 'AcDbText')
    push(10, dxfNumber(insertionX))
    push(20, dxfNumber(y(text.y + verticalAdjust)))
    push(30, '0.0')
    push(40, dxfNumber(text.size))
    push(1, content)
    push(7, /[^\x00-\x7f]/.test(content) ? 'CN' : 'Standard')
    push(100, 'AcDbText')
  }
  push(0, 'ENDSEC')

  /* ── OBJECTS ── */
  push(0, 'SECTION')
  push(2, 'OBJECTS')
  push(0, 'ENDSEC')
  push(0, 'EOF')

  const handseed = nextHandle.toString(16).toUpperCase()
  return lines.join('\n').replace('__HANDSEED__', handseed) + '\n'
}

/* ─────────────────────────── 入口 ─────────────────────────── */

/**
 * 生成一张结构体系构成图。
 *
 * @param {{
 *   document: object,
 *   groupOrder?: Array<string|number>, // 自下而上
 *   groupIds?: Array<string|number>,
 *   expression?: 'centerline'|'outline',
 *   azimuth?: number,
 *   elevation?: number,
 *   spacing?: number,
 *   pageSize?: 'A4'|'A3'|'A2'|'A1'|'A0',
 *   orientation?: 'portrait'|'landscape',
 *   title?: string,
 *   drawingNo?: string,
 *   date?: string,
 *   projectName?: string,
 *   now?: Date,
 * }} input
 * @returns {{ok:true, svg:string, dxf:string, stats:object, diagnostics:Array, layout:object}
 *   | {ok:false, error:string, diagnostics:Array, stats?:null}}
 */
export function buildSystemComposition(input = {}) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const document = source.document ?? null
  const groupOrder = Array.isArray(source.groupOrder)
    ? source.groupOrder
    : Array.isArray(source.groupIds)
      ? source.groupIds
      : []

  if (document === null || typeof document !== 'object') {
    return {
      ok: false,
      error: t('drawings.composition.error.no-document'),
      diagnostics: [],
      stats: null,
    }
  }
  if (groupOrder.length === 0) {
    return {
      ok: false,
      error: '请至少选择一个编组。',
      diagnostics: [],
      stats: null,
    }
  }

  const prepared = prepareLayers(document, groupOrder, {
    expression: source.expression,
  })
  if (prepared.ok !== true) {
    return {
      ok: false,
      error: prepared.error ?? '没有可绘制的框架构件。',
      diagnostics: prepared.diagnostics,
      stats: null,
    }
  }
  const layout = layoutComposition(prepared, {
    ...source,
    document,
    expression: source.expression,
    projectName: source.projectName ?? prepared.projectName,
  })
  if (layout.ok !== true) {
    return {
      ok: false,
      error: layout.error ?? '没有可绘制的框架构件。',
      diagnostics: prepared.diagnostics,
      stats: null,
    }
  }
  return {
    ok: true,
    page: layout.page,
    svg: renderSvg(layout),
    dxf: renderDxf(layout),
    stats: layout.stats,
    diagnostics: prepared.diagnostics,
    layout,
    prepared,
  }
}
