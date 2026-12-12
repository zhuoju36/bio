/**
 * Rhino 式命令行逐步提示的**纯解析与通用工具**（P360+）。
 *
 * 供 `geo-transform-prompt.js`、`geo-brep-prompt.js`、`geo-annotation-prompt.js`
 * 等命令行会话共用：取消/重选词根、数字/坐标/方向解析、数值格式化。
 * 零 DOM / 零 three 依赖，可在 Node 单测直接断言。
 */

import { formatNumber } from './geo-model.js'
import { cplaneToWorld } from './geo-cplane.js'

export const PROMPT_CANCEL_TOKENS = Object.freeze(['x', 'esc', 'cancel', '取消', '退出'])
export const PROMPT_RESELECT_TOKENS = Object.freeze([
  'select',
  'sel',
  '选择',
  '重选',
  '重新选择',
])

export function isPromptCancelToken(text) {
  const token = String(text ?? '').trim().toLowerCase()
  return PROMPT_CANCEL_TOKENS.includes(token)
}

export function isPromptReselectToken(text) {
  const token = String(text ?? '').trim().toLowerCase()
  return PROMPT_RESELECT_TOKENS.includes(token)
}

/** 格式化数字（去尾部零），仅作提示展示。 */
export function formatPromptScalar(value) {
  if (!Number.isFinite(value)) return '—'
  if (Math.abs(value) < 1e-12) return '0'
  return formatNumber(Number(value.toFixed(6)))
}

/** 格式化 3D 点/向量 `x,y,z`。 */
export function formatPromptPoint(point) {
  if (!Array.isArray(point) || point.length < 3) return '0,0,0'
  return `${formatPromptScalar(point[0])},${formatPromptScalar(point[1])},${formatPromptScalar(point[2])}`
}

/** 解析单个有限实数。 */
export function parsePromptNumber(text) {
  const raw = String(text ?? '').trim()
  if (raw === '') return { ok: false, message: '请输入数字。' }
  const value = Number(raw)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `无效数字「${raw}」。` }
  }
  return { ok: true, value }
}

/**
 * 解析命令行点输入：
 * - `x,y,z` 或 `x y z`（世界坐标）
 * - `x,y`（若有 `cplane`，落到工作平面；否则 `z = 0`）
 * - `@dx,dy[,dz]` 或 `r dx,dy[,dz]`（相对 `basePoint` 的增量）
 * - `@dist<deg` 或 `<deg` / `dist<deg`（相对 `basePoint` 的工作平面极坐标）
 * - 关键字 `origin` / `原点` / `0` → `[0, 0, 0]`
 */
export function parsePromptPoint(text, options = {}) {
  const raw = String(text ?? '').trim()
  if (raw === '') return { ok: false, message: '请输入坐标或点击视口拾取点。' }
  const lower = raw.toLowerCase()
  if (lower === 'origin' || lower === '原点' || lower === 'o') {
    return { ok: true, point: [0, 0, 0], relative: false }
  }
  const base = Array.isArray(options.basePoint) && options.basePoint.length >= 3
    ? options.basePoint
    : [0, 0, 0]
  const cplane = options.cplane ?? null

  const relative = raw.startsWith('@') || /^r\s+/i.test(raw)
  const body = raw.startsWith('@')
    ? raw.slice(1).trim()
    : /^r\s+/i.test(raw)
      ? raw.replace(/^r\s+/i, '').trim()
      : raw

  // 极坐标 `dist<deg`（如 `@5<45`）
  const polarMatch = /^([+-]?\d+(?:\.\d+)?)\s*<\s*([+-]?\d+(?:\.\d+)?)$/.exec(body)
  if (polarMatch) {
    const dist = Number(polarMatch[1])
    const deg = Number(polarMatch[2])
    if (!Number.isFinite(dist) || !Number.isFinite(deg)) {
      return { ok: false, message: `无效极坐标「${raw}」。` }
    }
    const rad = (deg * Math.PI) / 180
    const du = dist * Math.cos(rad)
    const dv = dist * Math.sin(rad)
    if (relative) {
      if (cplane !== null) {
        const xAxis = Array.isArray(cplane.xAxis) ? cplane.xAxis : [1, 0, 0]
        const yAxis = Array.isArray(cplane.yAxis) ? cplane.yAxis : [0, 1, 0]
        return {
          ok: true,
          point: [
            base[0] + xAxis[0] * du + yAxis[0] * dv,
            base[1] + xAxis[1] * du + yAxis[1] * dv,
            base[2] + xAxis[2] * du + yAxis[2] * dv,
          ],
          relative: true,
        }
      }
      return { ok: true, point: [base[0] + du, base[1] + dv, base[2]], relative: true }
    }
    const world = cplane !== null ? cplaneToWorld(cplane, du, dv) : [du, dv, 0]
    return { ok: true, point: world, relative: false }
  }

  // `w x,y,z` 强制世界坐标前缀
  const worldPrefix = /^w(?:\s+|(?=[+-]?\d))/i.test(body) && !relative
  const coordBody = worldPrefix ? body.replace(/^w\s*/i, '').trim() : body
  const parts = coordBody.includes(',')
    ? coordBody.split(',').map((item) => item.trim())
    : coordBody.split(/\s+/).filter(Boolean)

  if (parts.length < 2 || parts.length > 3) {
    return {
      ok: false,
      message: `无法解析点坐标「${raw}」（格式：x,y,z、x,y、@dx,dy,dz 或 @距离<角度）。`,
    }
  }
  const nums = parts.map(Number)
  if (nums.some((n) => !Number.isFinite(n))) {
    return { ok: false, message: `坐标分量必须是有效数字「${raw}」。` }
  }

  if (relative) {
    const dx = nums[0]
    const dy = nums[1]
    const dz = nums[2] ?? 0
    return {
      ok: true,
      point: [base[0] + dx, base[1] + dy, base[2] + dz],
      relative: true,
    }
  }

  if (nums.length === 2 && !worldPrefix && cplane !== null) {
    return { ok: true, point: cplaneToWorld(cplane, nums[0], nums[1]), relative: false }
  }
  return { ok: true, point: [nums[0], nums[1], nums[2] ?? 0], relative: false }
}

/** 解析方向关键字或 `dx,dy,dz` 向量。 */
export function parsePromptDirection(text, cplane = null) {
  const raw = String(text ?? '').trim()
  if (raw === '') return { ok: false, message: '请输入方向（X / Y / Z / CPlane 或 dx,dy,dz）。' }
  const lower = raw.toLowerCase()
  if (lower === 'x') return { ok: true, key: 'x', direction: [1, 0, 0], label: '世界 X' }
  if (lower === 'y') return { ok: true, key: 'y', direction: [0, 1, 0], label: '世界 Y' }
  if (lower === 'z') return { ok: true, key: 'z', direction: [0, 0, 1], label: '世界 Z' }
  if (lower === 'cplane' || lower === 'cp' || lower === '法向' || lower === 'n') {
    const normal = Array.isArray(cplane?.normal) ? cplane.normal : [0, 0, 1]
    const len = Math.hypot(normal[0], normal[1], normal[2])
    const dir = len > 1e-12 ? [normal[0] / len, normal[1] / len, normal[2] / len] : [0, 0, 1]
    return { ok: true, key: 'cplane', direction: dir, label: 'CPlane 法向' }
  }
  const parts = raw.includes(',')
    ? raw.split(',').map((item) => item.trim())
    : raw.split(/\s+/).filter(Boolean)
  if (parts.length !== 3) {
    return { ok: false, message: `无效方向「${raw}」（支持 x / y / z / cplane 或 dx,dy,dz）。` }
  }
  const vec = parts.map(Number)
  if (vec.some((n) => !Number.isFinite(n))) {
    return { ok: false, message: `方向向量分量必须是数字「${raw}」。` }
  }
  const len = Math.hypot(vec[0], vec[1], vec[2])
  if (!(len > 1e-12)) {
    return { ok: false, message: '方向向量不能为零向量。' }
  }
  return {
    ok: true,
    key: 'custom',
    direction: [vec[0] / len, vec[1] / len, vec[2] / len],
    label: `(${formatPromptPoint(vec)})`,
  }
}
