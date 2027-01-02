/**
 * 项目级**标高表**（`LevelTable`）的语义模型（ADR-0066 M0）。
 *
 * 本文件不碰 DOM、不碰 three、不发请求：浏览器面板（M1）与 Node 测试跑同一份
 * 实现。标高表是项目级共享数据，通过**文档级 `userStrings`** 持久化：
 *
 * ```text
 * ArchDocument.userStrings[LEVEL_STRING_KEY] = serializeLevelTable(value)
 * ```
 *
 * ## 数据契约（M0 冻结）
 *
 * ```json
 * {
 *   "version": 1,
 *   "levels": [
 *     { "id": "L1", "name": "1F", "elevation": 0,    "height": 3000 },
 *     { "id": "L2", "name": "2F", "elevation": 3000, "height": 3000 }
 *   ]
 * }
 * ```
 *
 * - `elevation` / `height` 一律 **mm**；`elevation` 可为负（地下室），
 *   `height` 必须 **> 0**；
 * - `levels` 至少 1 条，按 `elevation` **严格递增**，且**层与层不得重叠**
 *   （下一层底 `>=` 上一层顶；允许留空，例如夹层与设备层之间的缝）；
 * - `id` 非空且唯一；`name` 非空；未知字段一律丢弃（不把 UI 临时字段写进文档）；
 * - 校验函数**从不抛异常**：非法输入返回 `{ ok:false, errors }`，调用方决定是
 *   回退到默认值还是提示用户。
 *
 * ## 高程归属口径
 *
 * `levelAtElevation` 采用**下界含、上界不含**：层 `i` 覆盖
 * `[elevation_i, elevation_i + height_i)`。因此 `z` 正好等于某层顶时归下一层
 * （若表里恰好有下一层），落在层间空缝时返回 `null`——**不猜最近层**。
 */

import { t } from '../i18n.js'
/** 标高表契约版本。 */
export const LEVEL_TABLE_VERSION = 1

/** 文档级 `userStrings` 的持久化键（值为 `serializeLevelTable` 的紧凑 JSON）。 */
export const LEVEL_STRING_KEY = 'bio.arch-mass.levels.v1'

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 校验并归一化标高表。**不抛异常**。
 *
 * @param {unknown} input 任意输入（通常来自 `JSON.parse` 的 `userStrings`）。
 * @returns {{ok:true, value:{version:1, levels:Array<{id:string,name:string,elevation:number,height:number}>}}
 *   | {ok:false, errors:string[]}}
 */
export function normalizeLevelTable(input) {
  /** @type {string[]} */
  const errors = []
  if (!isRecord(input)) {
    return { ok: false, errors: [t('archmass.the-level-table-must-be-an-object')] }
  }
  if (input.version !== LEVEL_TABLE_VERSION) {
    errors.push(t('archmass.version-must-be-0', { 0: LEVEL_TABLE_VERSION }))
  }
  if (!Array.isArray(input.levels)) {
    errors.push(t('archmass.levels-must-be-an-array'))
    return { ok: false, errors }
  }
  if (input.levels.length === 0) {
    errors.push(t('archmass.levels-needs-at-least-1-entry'))
  }

  /** @type {Array<{id:string,name:string,elevation:number,height:number}>} */
  const levels = []
  const seenIds = new Set()
  let previous = null

  for (let index = 0; index < input.levels.length; index += 1) {
    const label = `levels[${index}]`
    const raw = input.levels[index]
    if (!isRecord(raw)) {
      errors.push(t('archmass.0-must-be-an-object', { 0: label }))
      continue
    }

    let valid = true

    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    if (id === '') {
      errors.push(t('archmass.0-id-must-be-a-non-empty-string', { 0: label }))
      valid = false
    } else if (seenIds.has(id)) {
      errors.push(t('archmass.0-id-is-duplicated-1', { 0: label, 1: id }))
      valid = false
    } else {
      seenIds.add(id)
    }

    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    if (name === '') {
      errors.push(t('archmass.0-name-must-be-a-non-empty-string', { 0: label }))
      valid = false
    }

    const elevation = raw.elevation
    if (!isFiniteNumber(elevation)) {
      errors.push(t('archmass.0-elevation-must-be-a-finite-number-mm-may-be', { 0: label }))
      valid = false
    }

    const height = raw.height
    if (!isFiniteNumber(height)) {
      errors.push(t('archmass.0-height-must-be-a-finite-number-mm', { 0: label }))
      valid = false
    } else if (!(height > 0)) {
      errors.push(t('archmass.0-height-must-be-0-mm', { 0: label }))
      valid = false
    }

    if (!valid) {
      // 该层本身已非法：不进入归一化结果，但仍继续收集其它层的错误。
      continue
    }

    if (previous !== null) {
      if (!(elevation > previous.elevation)) {
        errors.push(
          t('archmass.0-elevation-must-be-strictly-greater-than-the', { 0: label, 1: elevation, 2: previous.elevation }),
        )
      } else if (elevation < previous.elevation + previous.height) {
        errors.push(
          t('archmass.0-elevation-overlaps-the-previous-level-1-2', { 0: label, 1: elevation, 2: previous.elevation + previous.height }),
        )
      }
    }

    previous = { elevation, height }
    levels.push({ id, name, elevation, height })
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: { version: LEVEL_TABLE_VERSION, levels } }
}

/**
 * 序列化为**紧凑 JSON**，键序稳定（`version, levels[].id/name/elevation/height`）。
 *
 * 只接受合法层表：非法输入会抛 `TypeError`（这是编程错误，不是用户数据错误；
 * 用户数据请先用 `normalizeLevelTable` 校验）。
 */
export function serializeLevelTable(value) {
  const normalized = normalizeLevelTable(value)
  if (!normalized.ok) {
    throw new TypeError(t('archmass.invalid-leveltable-0', { 0: normalized.errors.join('；') }))
  }
  return JSON.stringify(normalized.value)
}

/**
 * 解析持久化文本。坏 JSON / 坏结构 → `{ ok:false, reason }`，**不抛异常**。
 */
export function parseLevelTable(text) {
  if (typeof text !== 'string') {
    return { ok: false, reason: t('archmass.leveltable-text-must-be-a-string') }
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { ok: false, reason: t('archmass.leveltable-json-parse-failed-0', { 0: String(error) }) }
  }
  const normalized = normalizeLevelTable(parsed)
  if (!normalized.ok) {
    return { ok: false, reason: normalized.errors.join('；') }
  }
  return { ok: true, value: normalized.value }
}

/**
 * 求某个标高落在哪一层。**下界含、上界不含**：
 * 层 `i` 覆盖 `[elevation_i, elevation_i + height_i)`；落空缝返回 `null`。
 *
 * @returns {{id:string,name:string,elevation:number,height:number,index:number,offset:number}|null}
 *   非法层表或非有限 `z` 同样返回 `null`（不猜）。
 */
export function levelAtElevation(table, z) {
  if (!isFiniteNumber(z)) return null
  const normalized = normalizeLevelTable(table)
  if (!normalized.ok) return null
  const levels = normalized.value.levels
  for (let index = 0; index < levels.length; index += 1) {
    const level = levels[index]
    if (z >= level.elevation && z < level.elevation + level.height) {
      return {
        id: level.id,
        name: level.name,
        elevation: level.elevation,
        height: level.height,
        index,
        offset: z - level.elevation,
      }
    }
  }
  return null
}

/**
 * 标高表总高 = **最高层顶 - 最低层底**（mm）。层间空缝也计入总高。
 * 非法层表返回 `null`（不编造 0）。
 */
export function totalHeight(table) {
  const normalized = normalizeLevelTable(table)
  if (!normalized.ok) return null
  const levels = normalized.value.levels
  let bottom = Infinity
  let top = -Infinity
  for (const level of levels) {
    bottom = Math.min(bottom, level.elevation)
    top = Math.max(top, level.elevation + level.height)
  }
  return top - bottom
}
