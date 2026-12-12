/**
 * 建筑单体的**语义描述**（`BuildingSpec`，ADR-0066 M0）。
 *
 * 本文件不碰 DOM、不碰 three、不发请求：浏览器面板（M1）与 Node 测试跑同一份
 * 实现。单体语义按**对象级 `userStrings`** 持久化，一个被标记为建筑体块的对象
 * 一条记录：
 *
 * ```text
 * object.userStrings[BUILDING_STRING_KEY] = serializeBuildingSpec(value)
 * ```
 *
 * ## 数据契约（M0 冻结）
 *
 * ```json
 * {
 *   "version": 1,
 *   "name": "1# 住宅",
 *   "useType": "住宅",
 *   "counted": true,
 *   "grossFactor": 1.0,
 *   "wwr": 0.4,
 *   "enableLevels": true,
 *   "sliceStep": 3000
 * }
 * ```
 *
 * | 字段 | 口径 |
 * |---|---|
 * | `name` | 可选；出现时必须非空（首尾空白会被去掉） |
 * | `useType` | 固定词表，缺省 `未分类`（**不推断**业态） |
 * | `counted` | 可选布尔；`false` = 架空/避难等不计容（M0 只存不参与计算） |
 * | `grossFactor` | 可选有限数且 **> 0**（计容系数，M0 只存） |
 * | `wwr` | 可选有限数且 **0 ≤ wwr ≤ 1**（窗墙比，M0 只存） |
 * | `enableLevels` | 可选布尔；`false` = 该建筑不参与逐层切片 |
 * | `sliceStep` | 可选有限数且 **> 0**（mm，分层切片步长，M0 只存） |
 *
 * 未知字段一律丢弃；校验函数**从不抛异常**，非法输入返回
 * `{ ok:false, errors }`。
 */

/** 对象级 `userStrings` 的持久化键（值为 `serializeBuildingSpec` 的紧凑 JSON）。 */
export const BUILDING_STRING_KEY = 'bio.arch-mass.building.v1'

/** 单体语义契约版本。 */
export const BUILDING_SPEC_VERSION = 1

/** 业态固定词表（顺序固定，供 M1 面板生成下拉框）。 */
export const BUILDING_USE_TYPES = Object.freeze([
  '住宅',
  '办公',
  '商业',
  '酒店',
  '配套',
  '架空',
  '地下',
  '未分类',
])

/** 缺省业态：**不推断**，未知一律归「未分类」。 */
export const DEFAULT_BUILDING_USE_TYPE = '未分类'

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 校验并归一化单体语义。**不抛异常**。
 *
 * @param {unknown} input 任意输入（通常来自 `JSON.parse` 的 `userStrings`）。
 * @returns {{ok:true, value:object} | {ok:false, errors:string[]}}
 */
export function normalizeBuildingSpec(input) {
  /** @type {string[]} */
  const errors = []
  if (!isRecord(input)) {
    return { ok: false, errors: ['单体语义必须是对象'] }
  }
  if (input.version !== BUILDING_SPEC_VERSION) {
    errors.push(`version 必须是 ${BUILDING_SPEC_VERSION}`)
  }

  /** @type {{version:1, name?:string, useType:string, counted?:boolean, grossFactor?:number, wwr?:number, enableLevels?:boolean, sliceStep?:number}} */
  const value = { version: BUILDING_SPEC_VERSION }

  if (input.name !== undefined) {
    if (typeof input.name !== 'string' || input.name.trim() === '') {
      errors.push('name 必须是非空字符串（不写则省略）')
    } else {
      value.name = input.name.trim()
    }
  }

  // useType 固定排在 name 之后（键序稳定：version, name?, useType, ...）。
  value.useType = DEFAULT_BUILDING_USE_TYPE
  if (input.useType !== undefined) {
    if (typeof input.useType !== 'string' || !BUILDING_USE_TYPES.includes(input.useType)) {
      errors.push(`useType 必须是 ${BUILDING_USE_TYPES.join(' / ')} 之一`)
    } else {
      value.useType = input.useType
    }
  }

  if (input.counted !== undefined) {
    if (typeof input.counted !== 'boolean') {
      errors.push('counted 必须是布尔值')
    } else {
      value.counted = input.counted
    }
  }

  if (input.grossFactor !== undefined) {
    if (!isFiniteNumber(input.grossFactor) || !(input.grossFactor > 0)) {
      errors.push('grossFactor 必须是 > 0 的有限数')
    } else {
      value.grossFactor = input.grossFactor
    }
  }

  if (input.wwr !== undefined) {
    if (
      !isFiniteNumber(input.wwr) ||
      input.wwr < 0 ||
      input.wwr > 1
    ) {
      errors.push('wwr 必须是 0–1 的有限数')
    } else {
      value.wwr = input.wwr
    }
  }

  if (input.enableLevels !== undefined) {
    if (typeof input.enableLevels !== 'boolean') {
      errors.push('enableLevels 必须是布尔值')
    } else {
      value.enableLevels = input.enableLevels
    }
  }

  if (input.sliceStep !== undefined) {
    if (!isFiniteNumber(input.sliceStep) || !(input.sliceStep > 0)) {
      errors.push('sliceStep 必须是 > 0 的有限数（mm）')
    } else {
      value.sliceStep = input.sliceStep
    }
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value }
}

/**
 * 序列化为**紧凑 JSON**，键序稳定
 * （`version, name?, useType, counted?, grossFactor?, wwr?, enableLevels?, sliceStep?`）。
 *
 * 只接受合法输入：非法输入会抛 `TypeError`（编程错误；用户数据请先
 * `normalizeBuildingSpec`）。
 */
export function serializeBuildingSpec(value) {
  const normalized = normalizeBuildingSpec(value)
  if (!normalized.ok) {
    throw new TypeError(`BuildingSpec 非法：${normalized.errors.join('；')}`)
  }
  return JSON.stringify(normalized.value)
}

/**
 * 解析持久化文本。坏 JSON / 坏结构 → `{ ok:false, reason }`，**不抛异常**。
 */
export function parseBuildingSpec(text) {
  if (typeof text !== 'string') {
    return { ok: false, reason: 'BuildingSpec 文本必须是字符串' }
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { ok: false, reason: `BuildingSpec JSON 解析失败：${String(error)}` }
  }
  const normalized = normalizeBuildingSpec(parsed)
  if (!normalized.ok) {
    return { ok: false, reason: normalized.errors.join('；') }
  }
  return { ok: true, value: normalized.value }
}
