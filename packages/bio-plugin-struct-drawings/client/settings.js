/**
 * 结构制图的非编组参数记忆（localStorage，可选）。
 *
 * 只记视角/表达方式/间距/图纸规格/方向/PNG DPI/图名/图号；**不记编组选择**（每次打开默认
 * 全部不选），也不记日期（每次默认当前日期）。读写失败（隐私模式、配额）时
 * 静默回退到默认值，不影响绘图。
 */

import {
  DEFAULT_AZIMUTH,
  DEFAULT_DRAWING_NAME,
  DEFAULT_DRAWING_NO,
  DEFAULT_ELEVATION,
  DEFAULT_ORIENTATION,
  DEFAULT_PAGE_SIZE,
  DEFAULT_PNG_DPI,
  DEFAULT_SPACING,
  EXPRESSION,
  normalizeOrientation,
  normalizePageSize,
  PNG_DPI_CHOICES,
} from './composition.js'
import { THREE_VIEW_DRAWING_NAME, THREE_VIEW_DRAWING_NO } from './three-view.js'

export const SETTINGS_KEY = 'bio.struct-drawings.settings.v1'
export const THREE_VIEW_SETTINGS_KEY = 'bio.struct-drawings.three-view-settings.v1'

export const DEFAULT_SETTINGS = Object.freeze({
  expression: EXPRESSION.centerline,
  azimuth: DEFAULT_AZIMUTH,
  elevation: DEFAULT_ELEVATION,
  spacing: DEFAULT_SPACING,
  pngDpi: DEFAULT_PNG_DPI,
  pageSize: DEFAULT_PAGE_SIZE,
  orientation: DEFAULT_ORIENTATION,
  title: DEFAULT_DRAWING_NAME,
  drawingNo: DEFAULT_DRAWING_NO,
})

export const DEFAULT_THREE_VIEW_SETTINGS = Object.freeze({
  expression: EXPRESSION.centerline,
  pngDpi: DEFAULT_PNG_DPI,
  pageSize: DEFAULT_PAGE_SIZE,
  orientation: DEFAULT_ORIENTATION,
  title: THREE_VIEW_DRAWING_NAME,
  drawingNo: THREE_VIEW_DRAWING_NO,
})

function numberInRange(value, fallback, min, max) {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    return fallback
  }
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, number))
}

function titleText(value, fallback, maxLength) {
  if (typeof value !== 'string') return fallback
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return cleaned === '' ? fallback : cleaned.slice(0, maxLength)
}

/** 把任意已解析对象收敛为合法设置。 */
export function normalizeSettings(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const pngDpi = Number(source.pngDpi)
  return {
    expression: source.expression === EXPRESSION.outline ? EXPRESSION.outline : EXPRESSION.centerline,
    azimuth: numberInRange(source.azimuth, DEFAULT_AZIMUTH, 0, 360),
    elevation: numberInRange(source.elevation, DEFAULT_ELEVATION, 0, 89),
    spacing: numberInRange(source.spacing, DEFAULT_SPACING, 0, 1000),
    pngDpi: PNG_DPI_CHOICES.includes(pngDpi) ? pngDpi : DEFAULT_PNG_DPI,
    pageSize: normalizePageSize(source.pageSize),
    orientation: normalizeOrientation(source.orientation),
    title: titleText(source.title, DEFAULT_DRAWING_NAME, 80),
    drawingNo: titleText(source.drawingNo, DEFAULT_DRAWING_NO, 40),
  }
}

function storageApiOf(storage) {
  if (storage !== undefined) return storage
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/** 读取设置；没有存储/无记录/解析失败都返回默认值。 */
export function loadSettings(storage) {
  const store = storageApiOf(storage)
  if (store === null || typeof store !== 'object' || typeof store.getItem !== 'function') {
    return { ...DEFAULT_SETTINGS }
  }
  try {
    const text = store.getItem(SETTINGS_KEY)
    if (typeof text !== 'string' || text.trim() === '') return { ...DEFAULT_SETTINGS }
    return normalizeSettings(JSON.parse(text))
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

/** 保存设置；失败返回 false（调用方无需因此打断生成）。 */
export function saveSettings(storage, settings) {
  const store = storageApiOf(storage)
  if (store === null || typeof store !== 'object' || typeof store.setItem !== 'function') {
    return false
  }
  try {
    store.setItem(SETTINGS_KEY, JSON.stringify(normalizeSettings(settings)))
    return true
  } catch {
    return false
  }
}

/** 把三视图设置收敛为合法值；三视图没有方位角/俯角/层间距。 */
export function normalizeThreeViewSettings(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const pngDpi = Number(source.pngDpi)
  return {
    expression: source.expression === EXPRESSION.outline ? EXPRESSION.outline : EXPRESSION.centerline,
    pngDpi: PNG_DPI_CHOICES.includes(pngDpi) ? pngDpi : DEFAULT_PNG_DPI,
    pageSize: normalizePageSize(source.pageSize),
    orientation: normalizeOrientation(source.orientation),
    title: titleText(source.title, THREE_VIEW_DRAWING_NAME, 80),
    drawingNo: titleText(source.drawingNo, THREE_VIEW_DRAWING_NO, 40),
  }
}

/** 读取三视图设置；与体系构成图的设置分开存储，互不覆盖。 */
export function loadThreeViewSettings(storage) {
  const store = storageApiOf(storage)
  if (store === null || typeof store !== 'object' || typeof store.getItem !== 'function') {
    return { ...DEFAULT_THREE_VIEW_SETTINGS }
  }
  try {
    const text = store.getItem(THREE_VIEW_SETTINGS_KEY)
    if (typeof text !== 'string' || text.trim() === '') return { ...DEFAULT_THREE_VIEW_SETTINGS }
    return normalizeThreeViewSettings(JSON.parse(text))
  } catch {
    return { ...DEFAULT_THREE_VIEW_SETTINGS }
  }
}

/** 保存三视图设置；失败返回 false（调用方无需因此打断生成）。 */
export function saveThreeViewSettings(storage, settings) {
  const store = storageApiOf(storage)
  if (store === null || typeof store !== 'object' || typeof store.setItem !== 'function') {
    return false
  }
  try {
    store.setItem(THREE_VIEW_SETTINGS_KEY, JSON.stringify(normalizeThreeViewSettings(settings)))
    return true
  } catch {
    return false
  }
}
