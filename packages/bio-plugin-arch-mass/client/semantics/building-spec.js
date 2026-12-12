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
 *   "wwrByOrientation": { "north": 0.3, "south": 0.5 },
 *   "facades": [{ "orientation": "S", "from": 0, "to": 6000, "wwr": 0.45 }],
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
 * | `wwr` | 可选有限数且 **0 ≤ wwr ≤ 1**（整栋窗墙比，M0 只存） |
 * | `wwrByOrientation` | 可选 `{north?, east?, south?, west?}`，每个值 0 ≤ wwr ≤ 1（M2 按朝向） |
 * | `facades` | 可选**立面分段**数组（M2）：`{orientation:'N'\|'E'\|'S'\|'W', from, to, wwr, area?}` |
 * | `enableLevels` | 可选布尔；`false` = 该建筑不参与逐层切片 |
 * | `sliceStep` | 可选有限数且 **> 0**（mm，分层切片步长，M0 只存） |
 *
 * ## 立面分段口径（M2 增补，向后兼容）
 *
 * - `wwrByOrientation` 是**按朝向的整面窗墙比**（不带高度区间），方向词表固定为
 *   小写 `north / east / south / west`；
 * - `facades` 是**带高度区间的立面分段**：`orientation` 用单字母大写
 *   `N / E / S / W`，`from` / `to` 是**标高区间（mm）**，必须
 *   `0 ≤ from < to`；`wwr` 0–1；可选 `area` 是人工测量的立面投影面积（m²，
 *   ≥ 0），不填就由三角网格法向分类计算；
 * - **同一朝向**的分段区间不得重叠（可以相邻/留空；相邻即 `from === 上一段.to`
 *   合法）；不同朝向之间互不影响；
 * - `wwr` / `wwrByOrientation` / `facades` **三者共存**：`wwr` 仍是整栋缺省值，
 *   另外两个字段为空时下游回退到 `wwr`；
 * - 任一字段非法（越界、坏朝向、区间重叠、`from >= to`）→ **整条 spec 拒绝**，
 *   不静默丢坏值。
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

/** 按朝向窗墙比的方向词表（顺序固定；小写，与 `facades` 的单字母不同）。 */
export const WWR_ORIENTATIONS = Object.freeze(['north', 'east', 'south', 'west'])

/** 立面分段的朝向词表（单字母大写，顺序 = 北/东/南/西）。 */
export const FACADE_ORIENTATIONS = Object.freeze(['N', 'E', 'S', 'W'])

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function isWwr(value) {
  return isFiniteNumber(value) && value >= 0 && value <= 1
}

/**
 * 归一化按朝向窗墙比：方向词表固定、值 0–1；未知方向拒绝（不猜同义词）。
 * 返回 `null` 表示"整块非法"（错误已进 `errors`）。
 */
function normalizeWwrByOrientation(input, errors) {
  if (!isRecord(input)) {
    errors.push('wwrByOrientation 必须是对象 {north?, east?, south?, west?}')
    return null
  }
  /** @type {{north?:number,east?:number,south?:number,west?:number}} */
  const out = {}
  let valid = true
  for (const key of Object.keys(input)) {
    if (!WWR_ORIENTATIONS.includes(key)) {
      errors.push(
        `wwrByOrientation 的朝向「${key}」不合法：必须是 ${WWR_ORIENTATIONS.join(' / ')} 之一`,
      )
      valid = false
      continue
    }
    const value = input[key]
    if (!isWwr(value)) {
      errors.push(`wwrByOrientation.${key} 必须是 0–1 的有限数`)
      valid = false
      continue
    }
    out[key] = value
  }
  // 固定键序 north / east / south / west，保证序列化稳定。
  const ordered = {}
  for (const key of WWR_ORIENTATIONS) {
    if (out[key] !== undefined) ordered[key] = out[key]
  }
  return valid ? ordered : null
}

/**
 * 归一化立面分段：朝向词表、`0 ≤ from < to`、`wwr` 0–1、可选 `area ≥ 0`，
 * **同朝向区间不得重叠**。输出按（朝向顺序 N/E/S/W，`from` 升序）排序，
 * 保证同一组分段换输入顺序时序列化结果不变。
 */
function normalizeFacades(input, errors) {
  if (!Array.isArray(input)) {
    errors.push('facades 必须是数组')
    return null
  }
  /** @type {Array<{orientation:string,from:number,to:number,wwr:number,area?:number}>} */
  const parsed = []
  let valid = true
  for (let index = 0; index < input.length; index += 1) {
    const label = `facades[${index}]`
    const raw = input[index]
    if (!isRecord(raw)) {
      errors.push(`${label} 必须是对象`)
      valid = false
      continue
    }
    const orientation = raw.orientation
    if (typeof orientation !== 'string' || !FACADE_ORIENTATIONS.includes(orientation)) {
      errors.push(`${label}.orientation 必须是 ${FACADE_ORIENTATIONS.join(' / ')} 之一`)
      valid = false
      continue
    }
    const from = raw.from
    if (!isFiniteNumber(from) || from < 0) {
      errors.push(`${label}.from 必须是 ≥ 0 的有限数（mm）`)
      valid = false
      continue
    }
    const to = raw.to
    if (!isFiniteNumber(to)) {
      errors.push(`${label}.to 必须是有限数（mm）`)
      valid = false
      continue
    }
    if (!(to > from)) {
      errors.push(`${label}.to 必须大于 from（收到 from=${from}，to=${to}）`)
      valid = false
      continue
    }
    if (!isWwr(raw.wwr)) {
      errors.push(`${label}.wwr 必须是 0–1 的有限数`)
      valid = false
      continue
    }
    /** @type {{orientation:string,from:number,to:number,wwr:number,area?:number}} */
    const facade = { orientation, from, to, wwr: raw.wwr }
    if (raw.area !== undefined) {
      if (!isFiniteNumber(raw.area) || raw.area < 0) {
        errors.push(`${label}.area 必须是 ≥ 0 的有限数（m²，人工测量值）`)
        valid = false
        continue
      }
      facade.area = raw.area
    }
    parsed.push(facade)
  }

  // 同朝向按 from 排序后检查区间重叠：`from < 上一段.to` 即重叠。
  const byOrientation = new Map(FACADE_ORIENTATIONS.map((orientation) => [orientation, []]))
  for (const facade of parsed) byOrientation.get(facade.orientation).push(facade)
  for (const [orientation, list] of byOrientation) {
    list.sort((left, right) => left.from - right.from)
    for (let index = 1; index < list.length; index += 1) {
      if (list[index].from < list[index - 1].to) {
        errors.push(
          `facades 朝向 ${orientation} 的区间重叠：` +
            `[${list[index - 1].from}, ${list[index - 1].to}] 与 ` +
            `[${list[index].from}, ${list[index].to}]（mm）`,
        )
        valid = false
      }
    }
  }
  if (!valid) return null
  const ordered = []
  for (const orientation of FACADE_ORIENTATIONS) {
    for (const facade of byOrientation.get(orientation)) ordered.push(facade)
  }
  return ordered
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

  /** @type {{version:1, name?:string, useType:string, counted?:boolean, grossFactor?:number, wwr?:number, wwrByOrientation?:object, facades?:object[], enableLevels?:boolean, sliceStep?:number}} */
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

  if (input.wwrByOrientation !== undefined) {
    const byOrientation = normalizeWwrByOrientation(input.wwrByOrientation, errors)
    if (byOrientation !== null) value.wwrByOrientation = byOrientation
  }

  if (input.facades !== undefined) {
    const facades = normalizeFacades(input.facades, errors)
    if (facades !== null) value.facades = facades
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
 * （`version, name?, useType, counted?, grossFactor?, wwr?, wwrByOrientation?,
 * facades?, enableLevels?, sliceStep?`）。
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
