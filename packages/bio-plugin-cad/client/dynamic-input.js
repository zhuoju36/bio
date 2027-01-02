import { t } from './i18n.js'
/**
 * ADR-0068 M3：画布动态输入 HUD 的纯逻辑。
 *
 * 这里只做**格式化 / 可见性判定 / 定位 / 偏好读写**，不碰 DOM 与视口状态：
 *  - 长度与角度使用世界坐标（y 向上），角度按 AutoCAD 口径归一到 0–360°；
 *  - 输入回显只负责把命令坞当前文本变成 `输入 …`；
 *  - 气泡位置在画布可视区域内夹取，优先放在光标右下，越界时翻到左上；
 *  - localStorage 只是可选偏好：没有环境或读写抛错时静默退化为默认开启。
 *
 * 视口（`viewport.js`）只负责把当前会话/指针状态喂进来，并把结果写进
 * `data-role="cad-dynamic-input"` 的轻量只读气泡（不参与主画布像素）。
 */

/** 动态输入开关的 localStorage 键（普通浏览器持久化；测试/无环境可跳过）。 */
export const DYNAMIC_INPUT_PREFERENCE_KEY = 'bio.cad.dynamicInput'

/** 命令坞输入变化事件：detail = { providerId, text }。 */
export const COMMAND_INPUT_EVENT = 'bio:draft-command-input'

/** 气泡的稳定 data-role（验收与测试定位用）。 */
export const DYNAMIC_INPUT_ROLE = 'cad-dynamic-input'

const RAD_TO_DEG = 180 / Math.PI
const LENGTH_DECIMALS = 1
const ANGLE_DECIMALS = 1

/** 只接受有限的二维点。 */
function pointOf(value) {
  if (!Array.isArray(value) || value.length < 2) return null
  const [x, y] = value
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return [x, y]
}

/** 长度文本：固定 1 位小数，负零归零。 */
export function formatLength(distance) {
  if (typeof distance !== 'number' || !Number.isFinite(distance)) return null
  const value = Math.abs(distance) < 0.05 ? 0 : distance
  return value.toFixed(LENGTH_DECIMALS)
}

/** 角度文本（度）：归一到 0–360°，固定 1 位小数。 */
export function formatAngleDegrees(angle) {
  if (typeof angle !== 'number' || !Number.isFinite(angle)) return null
  let normalized = angle % 360
  if (normalized < 0) normalized += 360
  let rounded = Number(normalized.toFixed(ANGLE_DECIMALS))
  if (rounded >= 360) rounded = 0
  return rounded.toFixed(ANGLE_DECIMALS)
}

/**
 * 从参考点到光标的世界坐标测量。
 *
 * @returns `{ distance, angle }`（angle 为度，0–360°）；点无效时返回 null。
 */
export function measureReference(reference, cursor) {
  const from = pointOf(reference)
  const to = pointOf(cursor)
  if (from === null || to === null) return null
  const dx = to[0] - from[0]
  const dy = to[1] - from[1]
  return {
    distance: Math.hypot(dx, dy),
    angle: Math.atan2(dy, dx) * RAD_TO_DEG,
  }
}

/** 光标旁的长度/角度文本，例如 `长 1234.5 · 角 45.0°`；点无效时返回 null。 */
export function formatMeasurement(reference, cursor) {
  const measured = measureReference(reference, cursor)
  if (measured === null) return null
  return t("cad.dynamic.length-p0-angle-p1", { p0: String(formatLength(measured.distance)), p1: String(formatAngleDegrees(measured.angle)) })
}

/** 当前输入回显，例如 `输入 5000`；空白不显示。 */
export function formatDraftEcho(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (trimmed === '') return null
  return t("cad.dynamic.enter-p0", { p0: String(trimmed) })
}

/**
 * 气泡全文（多行）：第一行是长度/角度，第二行是输入回显；缺哪项就不显示哪行。
 * 两项都没有时返回空串（视口据此隐藏气泡）。
 */
export function buildDynamicInputText({ reference = null, cursor = null, draft = '' } = {}) {
  const lines = []
  const measurement = formatMeasurement(reference, cursor)
  if (measurement !== null) lines.push(measurement)
  const echo = formatDraftEcho(draft)
  if (echo !== null) lines.push(echo)
  return lines.join('\n')
}

/**
 * HUD 可见性：开关打开 + 指针在画布内 + 模型空间 + 命令提示处于活动态。
 * 提示是否活动由视口决定（布局空间的提示不算活动，因为空间条件已挡住）。
 */
export function shouldShowDynamicInput({ enabled, inside, space, promptActive } = {}) {
  return enabled === true && inside === true && space === 'model' && promptActive === true
}

/**
 * 气泡定位（相对画布左上角的 CSS 像素）。
 *
 * 默认放在光标右下；右侧/底部放不下时翻到另一侧；最后始终夹在可视区域内。
 * 气泡尺寸由调用方量取，测试/无布局环境传 0 也能得到确定结果。
 */
export function placeDynamicInput({
  pointerX,
  pointerY,
  bubbleWidth = 0,
  bubbleHeight = 0,
  viewportWidth,
  viewportHeight,
  gap = 14,
  margin = 8,
} = {}) {
  const canvasWidth = Number.isFinite(viewportWidth) ? Math.max(viewportWidth, 0) : 0
  const canvasHeight = Number.isFinite(viewportHeight) ? Math.max(viewportHeight, 0) : 0
  const width = Number.isFinite(bubbleWidth) ? Math.max(bubbleWidth, 0) : 0
  const height = Number.isFinite(bubbleHeight) ? Math.max(bubbleHeight, 0) : 0
  const x = Number.isFinite(pointerX) ? pointerX : 0
  const y = Number.isFinite(pointerY) ? pointerY : 0

  let left = x + gap
  let top = y + gap
  if (left + width > canvasWidth - margin) left = x - gap - width
  if (top + height > canvasHeight - margin) top = y - gap - height

  const maxLeft = Math.max(margin, canvasWidth - width - margin)
  const maxTop = Math.max(margin, canvasHeight - height - margin)
  left = Math.min(Math.max(left, margin), maxLeft)
  top = Math.min(Math.max(top, margin), maxTop)
  return { left: Math.round(left), top: Math.round(top) }
}

/** 读取偏好：默认开启；只有明确存了关闭值才关闭；读写失败同样退化为开启。 */
export function readDynamicInputPreference(storage) {
  try {
    if (storage === null || storage === undefined || typeof storage.getItem !== 'function') {
      return true
    }
    const raw = storage.getItem(DYNAMIC_INPUT_PREFERENCE_KEY)
    if (raw === 'off' || raw === 'false' || raw === '0') return false
    return true
  } catch {
    return true
  }
}

/** 保存偏好（best-effort）；storage 不可用或抛错时返回 false，不影响本次会话。 */
export function writeDynamicInputPreference(storage, enabled) {
  try {
    if (storage === null || storage === undefined || typeof storage.setItem !== 'function') {
      return false
    }
    storage.setItem(DYNAMIC_INPUT_PREFERENCE_KEY, enabled === true ? 'on' : 'off')
    return true
  } catch {
    return false
  }
}
